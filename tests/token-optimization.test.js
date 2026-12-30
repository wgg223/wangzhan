const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const ejs = require('ejs');

// 隔离临时目录：绝不触碰工作区真实 SQLite 数据库
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wangzhan-token-opt-'));
const testPublicDir = path.join(tmpRoot, 'public');
const testUploadsDir = path.join(testPublicDir, 'uploads');
const testBackupDir = path.join(tmpRoot, 'backups');
const testDataDir = path.join(tmpRoot, 'data');
const testDbPath = path.join(tmpRoot, 'test.sqlite');

fs.mkdirSync(testUploadsDir, { recursive: true });
fs.mkdirSync(testBackupDir, { recursive: true });
fs.mkdirSync(testDataDir, { recursive: true });

const appRootPath = require.resolve('../server/core/infra/app-root');
require.cache[appRootPath] = {
  id: appRootPath,
  filename: appRootPath,
  loaded: true,
  exports: {
    projectRoot: tmpRoot,
    publicDir: testPublicDir,
    uploadsDir: testUploadsDir,
    backupDir: testBackupDir,
    databasePath: testDbPath,
    dataDir: testDataDir,
    officeDocsDir: path.join(testDataDir, 'office-docs')
  }
};

const { initDatabase, closeDatabase, queryOne } = require('../server/core/db/database');
const { createTables } = require('../server/core/db/db-schema');
const { createIndexes } = require('../server/core/db/db-indexes');
const { grantDefaultPermissions } = require('../server/core/db/db-helpers');
const quota = require('../server/features/ai-chat/services/quota');
const context = require('../server/features/ai-chat/services/context');
const provider = require('../server/features/ai-chat/services/provider');
const uiPrefs = require('../server/features/ai-chat/services/ui-prefs');
const { upsertSettings } = require('../server/core/utils/settings');
const aiChatRouter = require('../server/features/ai-chat/ai-chat.routes');
const adminAiChatRouter = require('../server/features/admin/routes/ai-chat');

let db;
let server;
let baseUrl;
let activeUser = null;
const TEST_CSRF = 'token-opt-csrf-9876';

function requestJson(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(baseUrl + urlPath, {
      method,
      headers: {
        'X-CSRF-Token': TEST_CSRF,
        'X-Requested-With': 'XMLHttpRequest',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {})
      }
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch { /* non-json */ }
        resolve({ status: res.statusCode, json, raw });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test.before(async () => {
  db = await initDatabase();
  createTables(db);
  createIndexes(db);

  db.run("INSERT OR IGNORE INTO permissions (perm_key, perm_name, description, category) VALUES ('aichat.use', 'AI 聊天', 'AI 对话', 'ai')");
  db.run("INSERT OR IGNORE INTO permissions (perm_key, perm_name, description, category) VALUES ('aichat.manage', 'AI 管理', 'AI 后台管理', 'ai')");
  db.run("INSERT INTO users (username, password, nickname, role) VALUES ('u_tok', 'hash', 'UserTok', 'user')");
  db.run("INSERT INTO users (username, password, nickname, role) VALUES ('u_legacy', 'hash', 'LegacyUser', 'user')");
  db.run("INSERT INTO users (username, password, nickname, role) VALUES ('u_admin', 'hash', 'AdminTok', 'admin')");
  const uTok = queryOne(db, "SELECT id, username, nickname, role FROM users WHERE username = 'u_tok'");
  const uAdmin = queryOne(db, "SELECT id, username, nickname, role FROM users WHERE username = 'u_admin'");
  grantDefaultPermissions(db, uTok.id);
  grantDefaultPermissions(db, uAdmin.id);
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key) VALUES (?, 'aichat.use')", [uTok.id]);
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key) VALUES (?, 'aichat.use')", [uAdmin.id]);
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key) VALUES (?, 'aichat.manage')", [uAdmin.id]);
  db.run("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('ai_enabled', '1')");
  db.run("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('ai_context_size', '16000')");
  db.run("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('ai_history_window', '3000')");
  db.run("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('ai_default_token_mode', 'balanced')");
  activeUser = uTok;

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((req, res, next) => {
    req.db = db;
    req.session = { user: activeUser, doubleSubmitToken: TEST_CSRF };
    req.cookies = { 'csrf-token': TEST_CSRF };
    res.locals.csrfToken = TEST_CSRF;
    res.locals.settings = { site_name: '测试站' };
    next();
  });
  app.use('/', aiChatRouter);
  app.use('/admin', adminAiChatRouter);

  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => { server.once('listening', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) {
    await new Promise(resolve => { server.close(resolve); });
  }
  closeDatabase();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('quota separates count from tokens and enforces token limits cleanly', () => {
  const user = queryOne(db, "SELECT id, username, role FROM users WHERE username = 'u_tok'");
  // 消耗 5000 tokens（其中 1200 缓存命中），次数仅应 +1，不会误触发 total_limit=1000
  quota.consumeQuota(db, user, { tokens: 5000, cachedTokens: 1200, count: true });
  const cRow = queryOne(db, 'SELECT * FROM ai_quota WHERE user_id = ?', [user.id]);
  const tRow = queryOne(db, 'SELECT * FROM ai_token_quota WHERE user_id = ?', [user.id]);
  assert.equal(cRow.daily_used, 1);
  assert.equal(cRow.total_used, 1);
  assert.equal(tRow.daily_tokens_used, 5000);
  assert.equal(tRow.total_tokens_used, 5000);
  assert.equal(tRow.cached_tokens_total, 1200);

  // 未设 Token 上限时仍可继续请求
  let res = quota.checkQuota(db, user);
  assert.equal(res.ok, true);
  assert.equal(res.quota.dailyTokensUsed, 5000);

  // 设置 daily_token_limit = 4000 → 精准拦截
  db.run('UPDATE ai_token_quota SET daily_token_limit = 4000 WHERE user_id = ?', [user.id]);
  res = quota.checkQuota(db, user);
  assert.equal(res.ok, false);
  assert.match(res.reason, /Token/);

  // 恢复每日上限，测试累计上限
  db.run('UPDATE ai_token_quota SET daily_token_limit = 0, total_token_limit = 4500 WHERE user_id = ?', [user.id]);
  res = quota.checkQuota(db, user);
  assert.equal(res.ok, false);
  assert.match(res.reason, /累计 Token/);

  // 还原不限，避免影响后续路由测试
  db.run('UPDATE ai_token_quota SET daily_token_limit = 0, total_token_limit = 0 WHERE user_id = ?', [user.id]);
});

test('quota self-heals legacy dirty ai_quota.total_used into ai_token_quota', () => {
  const legacy = queryOne(db, "SELECT id, username, role FROM users WHERE username = 'u_legacy'");
  db.run(
    "INSERT INTO ai_quota (user_id, daily_limit, daily_used, total_limit, total_used, last_reset_date) VALUES (?, 50, 2, 1000, 15000, ?)",
    [legacy.id, quota.todayStr()]
  );
  // 真实 assistant 消息仅 2 条，旧逻辑把 15000 tokens 错写进了 total_used
  const tRow = quota.getTokenQuotaRow(db, legacy.id);
  const repaired = queryOne(db, 'SELECT * FROM ai_quota WHERE user_id = ?', [legacy.id]);
  assert.equal(tRow.total_tokens_used, 15000);
  assert.equal(repaired.total_used, 2);
});

test('context strips <think> blocks and economy mode tightens budgets', () => {
  const raw = '<think>这是一大段很长的内部推理过程，不应该在下一轮重复发送计费。</think>\n\n最终结论：一切正常。';
  const stripped = context.stripThinkBlocks(raw);
  assert.equal(stripped, '最终结论：一切正常。');

  const unclosed = '正文前段<think>未闭合思考块';
  assert.equal(context.stripThinkBlocks(unclosed), '正文前段');

  const user = queryOne(db, "SELECT id FROM users WHERE username = 'u_tok'");
  db.run("INSERT INTO ai_conversations (user_id, title, model) VALUES (?, '省流测试', '')", [user.id]);
  const conv = queryOne(db, 'SELECT * FROM ai_conversations WHERE user_id = ? ORDER BY id DESC LIMIT 1', [user.id]);
  db.run(
    "INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, input_tokens, output_tokens, model, status) VALUES (?, 0, 'user', '请分析', 10, 0, 0, '', 'done')",
    [conv.id]
  );
  db.run(
    "INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, input_tokens, output_tokens, model, status) VALUES (?, 0, 'assistant', ?, 500, 200, 300, 'test-model', 'done')",
    [conv.id, raw]
  );

  const built = context.buildContext(db, conv, '继续', { tokenMode: 'balanced' });
  const joined = built.map(m => (typeof m.content === 'string' ? m.content : '')).join('\n');
  assert.ok(!joined.includes('内部推理过程'), 'historical <think> block must be stripped from context');
  assert.ok(joined.includes('最终结论：一切正常。'), 'final answer must be kept');

  const eco = context.getTokenModeConfig('economy', { ai_context_size: '16000', ai_history_window: '3000' });
  const bal = context.getTokenModeConfig('balanced', { ai_context_size: '16000', ai_history_window: '3000' });
  const full = context.getTokenModeConfig('full', { ai_context_size: '16000', ai_history_window: '3000' });
  assert.ok(eco.historyWindow < bal.historyWindow);
  assert.ok(full.historyWindow > bal.historyWindow);
  assert.equal(eco.allowAutoContinue, false);
  assert.equal(eco.maxOutputTokens, 1024);
});

test('provider normalizeUsage and resolveUtilityModel work properly', () => {
  const norm = provider.normalizeUsage({
    prompt_tokens: 1000,
    completion_tokens: 300,
    prompt_tokens_details: { cached_tokens: 600 },
    completion_tokens_details: { reasoning_tokens: 120 }
  });
  assert.equal(norm.total_tokens, 1300);
  assert.equal(norm.cached_tokens, 600);
  assert.equal(norm.reasoning_tokens, 120);

  // 配置全局轻量辅助模型
  db.run("INSERT INTO ai_models (name, model_key, provider, api_endpoint, is_enabled, is_default, user_id) VALUES ('主模型', 'main-pro', 'openai', 'https://example.com/v1', 1, 1, NULL)");
  db.run("INSERT INTO ai_models (name, model_key, provider, api_endpoint, is_enabled, is_default, user_id) VALUES ('轻量模型', 'mini-fast', 'openai', 'https://example.com/v1', 1, 0, NULL)");
  upsertSettings(db, { ai_utility_model: 'mini-fast' });

  const uTok = queryOne(db, "SELECT id FROM users WHERE username = 'u_tok'");
  const siteUtil = provider.resolveUtilityModel(db, uTok.id, 'main-pro');
  assert.equal(siteUtil.model_key, 'mini-fast');

  // 用户自有模型绝不悄悄切到站内辅助模型
  db.run("INSERT INTO ai_models (name, model_key, provider, api_endpoint, is_enabled, is_default, user_id) VALUES ('我的模型', 'my-own-key', 'openai', 'https://example.com/v1', 1, 0, ?)", [uTok.id]);
  const ownUtil = provider.resolveUtilityModel(db, uTok.id, 'my-own-key');
  assert.equal(ownUtil.model_key, 'my-own-key');
  assert.equal(ownUtil.is_own, true);
});

test('frontend token-stats, context-preview?mode, and admin token stats/quota APIs', async () => {
  const uTok = queryOne(db, "SELECT id, username, nickname, role FROM users WHERE username = 'u_tok'");
  const uAdmin = queryOne(db, "SELECT id, username, nickname, role FROM users WHERE username = 'u_admin'");
  const conv = queryOne(db, 'SELECT * FROM ai_conversations WHERE user_id = ? ORDER BY id DESC LIMIT 1', [uTok.id]);

  activeUser = uTok;
  const statsRes = await requestJson('GET', `/ai-chat/api/token-stats?conversation_id=${conv.id}&mode=economy`);
  assert.equal(statsRes.status, 200);
  assert.equal(statsRes.json.data.tokenMode, 'economy');
  assert.ok(statsRes.json.data.conversation.totalTokens > 0);
  assert.equal(statsRes.json.data.quota.cachedTokensTotal, 1200);

  const prevRes = await requestJson('GET', `/ai-chat/api/conversations/${conv.id}/context-preview?mode=economy`);
  assert.equal(prevRes.status, 200);
  assert.equal(prevRes.json.data.tokenMode, 'economy');
  assert.equal(prevRes.json.data.budgetSize, 9600);

  activeUser = uAdmin;
  const adminStats = await requestJson('GET', '/admin/ai-chat/stats');
  assert.equal(adminStats.status, 200);
  assert.ok(adminStats.json.data.tokenStats.totalTokens >= 500);
  assert.ok(adminStats.json.data.tokenStats.totalCachedTokens >= 1200);
  assert.ok(adminStats.json.data.tokenStats.byModel.some(m => m.model === 'test-model'));

  const qList = await requestJson('GET', '/admin/ai-chat/quota');
  assert.equal(qList.status, 200);
  const tokRow = qList.json.data.find(r => r.user_id === uTok.id);
  assert.ok(tokRow);
  assert.equal(tokRow.daily_tokens_used, 5000);

  const qUpd = await requestJson('POST', '/admin/ai-chat/quota/update', {
    user_id: uTok.id,
    daily_limit: 80,
    total_limit: 2000,
    daily_token_limit: 50000,
    total_token_limit: 500000
  });
  assert.equal(qUpd.status, 200);
  const updated = queryOne(db, 'SELECT * FROM ai_token_quota WHERE user_id = ?', [uTok.id]);
  assert.equal(updated.daily_token_limit, 50000);
  assert.equal(updated.total_token_limit, 500000);
});

test('frontend and admin EJS views render with all new token panel IDs', () => {
  const fePath = path.join(__dirname, '..', 'views', 'frontend', 'ai-chat.ejs');
  const feHtml = ejs.render(fs.readFileSync(fePath, 'utf8'), {
    settings: { site_name: '测试站' },
    csrfToken: TEST_CSRF,
    user: { id: 1, username: 'alice', nickname: 'Alice', role: 'admin', avatar: '/images/default-avatar.png' },
    canPickPrompt: true,
    canShareLink: true,
    canExport: true,
    canGenerateImage: true,
    prompts: [],
    uiSettings: uiPrefs.DEFAULTS,
    mainSiteUrl: '/',
    jsJson: (v) => JSON.stringify(v).replace(/</g, '\\u003c')
  }, { filename: fePath });
  for (const id of ['acConvTokens', 'acTokenModeBtn', 'acTokenModal', 'acTmCtxBar', 'acTmConvCached', 'acTmModes', 'acTmCompressBtn', 'ai-chat-help.js', 'acHelpExpandAll', 'acHelpSearchClear']) {
    assert.ok(feHtml.includes(id), `frontend ai-chat.ejs missing "${id}"`);
  }

  const admPath = path.join(__dirname, '..', 'views', 'admin', 'ai-chat.ejs');
  const admHtml = ejs.render(fs.readFileSync(admPath, 'utf8'), {
    user: { id: 1, username: 'admin', role: 'super_admin' },
    settings: {},
    aiSettings: { ai_default_daily_token_limit: '50000', ai_default_total_token_limit: '500000', ai_default_token_mode: 'economy' },
    models: [],
    roles: [],
    roleCategories: [],
    defaultWorldBook: [],
    docs: [],
    quotaRows: [],
    presets: [],
    promptTemplates: [],
    providers: [],
    isSuperAdmin: true,
    hasEmbeddings: false,
    userPermissions: [],
    jsJson: (v) => JSON.stringify(v).replace(/</g, '\\u003c')
  }, { filename: admPath });
  for (const id of ['s_ai_default_daily_token_limit', 's_ai_default_total_token_limit', 's_ai_default_token_mode', 's_ai_utility_model', 'tokenStatsWrap']) {
    assert.ok(admHtml.includes(id), `admin ai-chat.ejs missing "${id}"`);
  }
});

test('ai-chat-help.js exposes rich, deduplicated Q&A with troubleshooting coverage', () => {
  const vm = require('node:vm');
  const helpPath = path.join(__dirname, '..', 'public', 'js', 'ai-chat-help.js');
  const code = fs.readFileSync(helpPath, 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(code, sandbox, { filename: helpPath });
  const help = sandbox.window.AiChatHelp;
  assert.ok(help && Array.isArray(help.ITEMS), 'AiChatHelp.ITEMS should be an array');
  assert.ok(help.ITEMS.length >= 55, `expected >= 55 Q&A items, got ${help.ITEMS.length}`);

  const seenQ = new Set();
  const catCounts = {};
  for (const item of help.ITEMS) {
    assert.ok(item.cat && item.q && item.a, 'each Q&A item must have cat, q, a');
    assert.ok(!seenQ.has(item.q), `duplicate question found: ${item.q}`);
    seenQ.add(item.q);
    catCounts[item.cat] = (catCounts[item.cat] || 0) + 1;
  }

  for (const requiredCat of ['Token 与省流', '多模态与预览', '效率与快捷键', '角色卡广场', '故障排查']) {
    assert.ok((catCounts[requiredCat] || 0) > 0, `missing category: ${requiredCat}`);
  }
  assert.ok(catCounts['故障排查'] >= 10, `expected >= 10 troubleshooting items, got ${catCounts['故障排查']}`);
  const errItems = help.ITEMS.filter(i => i.isError);
  assert.ok(errItems.length >= 10, `expected >= 10 isError items, got ${errItems.length}`);
  assert.ok(help.ITEMS.filter(i => i.isNew).length >= 10, 'expected >= 10 isNew items');
});
