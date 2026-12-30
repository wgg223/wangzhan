const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const ejs = require('ejs');

// 隔离测试目录：确保不触碰真实数据库或上传目录
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wangzhan-aichat-rphub-'));
const testPublicDir = path.join(tmpRoot, 'public');
const testUploadsDir = path.join(testPublicDir, 'uploads');
const testBackupDir = path.join(tmpRoot, 'backups');
const testDbPath = path.join(tmpRoot, 'test.sqlite');

fs.mkdirSync(testUploadsDir, { recursive: true });
fs.mkdirSync(testBackupDir, { recursive: true });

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
    dataDir: path.join(tmpRoot, 'data'),
    officeDocsDir: path.join(tmpRoot, 'data', 'office-docs')
  }
};

const { initDatabase, closeDatabase, queryAll, queryOne } = require('../server/core/db/database');
const { grantDefaultPermissions } = require('../server/core/db/db-helpers');
const { insertDefaultDataIfNeeded } = require('../server/core/db/db-seed');
const {
  normalizeApiBaseUrl,
  getUserModelSlots,
  saveUserModelSlots,
  resolveSlotModel,
  resolveUserOrGlobalEmbeddings
} = require('../server/features/ai-chat/services/provider');
const { buildRecallBlock, getRoundMemoryDetail } = require('../server/features/ai-chat/services/memory');
const {
  isPrivateOrBlockedIp,
  assertPublicWebUrl,
  execSearchChatHistory,
  execRandomDraw
} = require('../server/features/ai-chat/services/tools');
const {
  ensureBuiltinUiTemplates,
  listUiTemplates,
  extractUiStateBlocks,
  mergeAndSaveConvUiState,
  getConvUiStates
} = require('../server/features/ai-chat/services/ui-templates');
const { parseIllustAnchors, buildAutoIllustInstruction } = require('../server/features/ai-chat/services/auto-illust');
const { computeCardDiff } = require('../server/features/ai-chat/services/workshop');
const {
  createTransferPack,
  findPackByCode,
  readPackPayload,
  importTransferPack,
  cleanupExpiredTransferPacks
} = require('../server/features/ai-chat/services/transfer-pack');
const { getConvAdvancedConfig, saveConvAdvancedConfig } = require('../server/features/ai-chat/services/advanced-config');
const aiChatRouter = require('../server/features/ai-chat/ai-chat.routes');

let db;
let server;
let baseUrl;
let activeSessionUser = null;

function createTestServer() {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use((req, res, next) => {
    req.db = db;
    req.headers['x-csrf-token'] = 'test-csrf';
    req.cookies = { csrf_token: 'test-csrf' };
    req.session = {
      user: activeSessionUser,
      doubleSubmitToken: 'test-csrf'
    };
    res.locals = { settings: {} };
    next();
  });
  app.use(aiChatRouter);
  return app;
}

async function apiJson(method, urlPath, body, user) {
  activeSessionUser = user || null;
  const resp = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-CSRF-Token': 'test-csrf',
      Cookie: 'csrf_token=test-csrf'
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await resp.json();
  return { status: resp.status, data };
}

test.before(async () => {
  db = await initDatabase();
  insertDefaultDataIfNeeded(db);

  db.run("INSERT INTO users (id, uid, username, email, password, role, status) VALUES (20, 'U20', 'rp_tester', '', 'h', 'user', 'active')");
  db.run("INSERT INTO users (id, uid, username, email, password, role, status) VALUES (21, 'U21', 'rp_receiver', '', 'h', 'user', 'active')");
  grantDefaultPermissions(db, 20, 20);
  grantDefaultPermissions(db, 21, 20);
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key, granted_by) VALUES (20, 'aichat.use', 20)");
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key, granted_by) VALUES (21, 'aichat.use', 20)");

  // 添加用户模型供四槽位路由验证
  db.run("INSERT INTO ai_models (name, model_key, provider, api_endpoint, is_enabled, user_id) VALUES ('ChatM', 'chat-m', 'openai', 'https://api.openai.com/v1', 1, 20)");
  db.run("INSERT INTO ai_models (name, model_key, provider, api_endpoint, is_enabled, user_id) VALUES ('SumM', 'sum-m', 'openai', 'https://api.openai.com/v1', 1, 20)");
  db.run("INSERT INTO ai_models (name, model_key, provider, api_endpoint, is_enabled, user_id) VALUES ('WorkM', 'work-m', 'openai', 'https://api.openai.com/v1', 1, 20)");

  server = http.createServer(createTestServer());
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) {
    await new Promise(resolve => { server.close(resolve); });
  }
  try {
    await closeDatabase();
  } catch (e) { /* ignore */ }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('1. URL 智能归一化、四槽位模型路由与用户向量优先', async () => {
  assert.equal(normalizeApiBaseUrl('https://api.openai.com'), 'https://api.openai.com/v1');
  assert.equal(normalizeApiBaseUrl('https://api.openai.com/v1/chat/completions'), 'https://api.openai.com/v1');
  assert.equal(normalizeApiBaseUrl('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1');
  assert.equal(normalizeApiBaseUrl('http://localhost:11434/v1/embeddings'), 'http://localhost:11434/v1');

  const user = queryOne(db, 'SELECT id, username, role FROM users WHERE id = 20');
  const saveRes = await apiJson('POST', '/ai-chat/api/model-slots', {
    chat_model: 'chat-m',
    summary_model: 'sum-m',
    workshop_model: 'work-m',
    embedding_endpoint: 'https://api.siliconflow.cn/v1/embeddings',
    embedding_model: 'BAAI/bge-m3',
    embedding_api_key: 'sk-emb-secret',
    tavily_api_key: 'tvly-user-secret'
  }, user);
  assert.equal(saveRes.status, 200);
  assert.equal(saveRes.data.data.has_embedding_key, true);
  assert.equal(saveRes.data.data.has_tavily_key, true);
  assert.equal(saveRes.data.data.embedding_endpoint, 'https://api.siliconflow.cn/v1');

  // 不得在接口返回中泄露明文密钥
  assert.equal(JSON.stringify(saveRes.data).includes('sk-emb-secret'), false);
  assert.equal(JSON.stringify(saveRes.data).includes('tvly-user-secret'), false);

  const slots = getUserModelSlots(db, 20);
  assert.equal(slots.summary_model, 'sum-m');
  assert.equal(resolveSlotModel(db, 20, 'summary', '').model_key, 'sum-m');
  assert.equal(resolveSlotModel(db, 20, 'workshop', '').model_key, 'work-m');
  const emb = resolveUserOrGlobalEmbeddings(db, 20);
  assert.equal(emb.model_key, 'BAAI/bge-m3');
  assert.equal(emb.is_own, true);

  // 空配置调用 saveUserModelSlots 保留加密密钥
  saveUserModelSlots(db, 20, { workshop_model: 'chat-m' });
  assert.equal(getUserModelSlots(db, 20).has_tavily_key, true);
});

test('2. 记忆 v3 [M#] 溯源块构建与单轮详情查询', async () => {
  const block = buildRecallBlock([{ roundIndex: 4, summary: '约定在钟楼见面。' }], { citationEnabled: true });
  assert.match(block, /\[M4\] 第4轮：约定在钟楼见面/);
  assert.match(block, /记忆引用说明/);

  db.run("INSERT INTO ai_conversations (id, user_id, title) VALUES (100, 20, '记忆测试会话')");
  db.run("INSERT INTO ai_memories (conversation_id, type, content, status, round_index, user_input, source_start_msg) VALUES (100, 'round', '约定在钟楼见面。', 'done', 4, '几点见面？', 1001)");

  const detail = getRoundMemoryDetail(db, 100, 4);
  assert.equal(detail.roundIndex, 4);
  assert.equal(detail.sourceStartMsgId, 1001);

  const user = queryOne(db, 'SELECT id, username, role FROM users WHERE id = 20');
  const resp = await apiJson('GET', '/ai-chat/api/conversations/100/memories/round/4', undefined, user);
  assert.equal(resp.status, 200);
  assert.equal(resp.data.data.summary, '约定在钟楼见面。');
});

test('3. 主动工具调用：历史原文检索（过滤隐藏消息）、真随机抽签与 SSRF 拦截', async () => {
  assert.equal(isPrivateOrBlockedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrBlockedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrBlockedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrBlockedIp('192.168.1.10'), true);
  assert.equal(isPrivateOrBlockedIp('8.8.8.8'), false);
  await assert.rejects(() => assertPublicWebUrl('http://127.0.0.1:3000/admin'), /内网|私有/);
  await assert.rejects(() => assertPublicWebUrl('http://169.254.169.254/latest/meta-data/'), /私有/);

  db.run("INSERT INTO ai_messages (id, conversation_id, branch_id, role, content, is_active) VALUES (2001, 100, 0, 'user', '我把青铜钥匙藏在了抽屉里', 1)");
  db.run("INSERT INTO ai_messages (id, conversation_id, branch_id, role, content, is_active) VALUES (2002, 100, 0, 'assistant', '隐藏消息中的青铜钥匙', 1)");
  db.run('INSERT OR REPLACE INTO ai_message_flags (message_id, hidden_from_ai) VALUES (2002, 1)');

  const conv = queryOne(db, 'SELECT * FROM ai_conversations WHERE id = 100');
  const searchOut = execSearchChatHistory(db, conv, { keywords: ['青铜钥匙'], limit: 5 });
  assert.equal(searchOut.matches.length, 1);
  assert.match(searchOut.matches[0].snippet, /抽屉/);

  const randInt = execRandomDraw({ mode: 'integer', min: 10, max: 20 });
  assert.ok(randInt.value >= 10 && randInt.value <= 20);
  const randPick = execRandomDraw({ mode: 'pick', candidates: ['红剑', '蓝盾', '红剑'], count: 2 });
  assert.equal(randPick.poolSize, 2);
  assert.equal(randPick.picked.length, 2);
});

test('4. 动态 UI 状态卡模板、增量合并与段间插图锚点解析', () => {
  ensureBuiltinUiTemplates(db);
  const tpls = listUiTemplates(db, 20);
  assert.ok(tpls.length >= 4, '应自动播种 4 套内置 UI 状态卡模板');

  const parsed = extractUiStateBlocks('她轻轻推开木门。\n<ui_state id="rpg_status_bag">{"hp": 80, "location": "钟楼"}</ui_state>');
  assert.equal(parsed.cleanText, '她轻轻推开木门。');
  assert.equal(parsed.updates.length, 1);

  mergeAndSaveConvUiState(db, 100, 0, [{ template_key: 'rpg_status_bag', vars: { hp: 100, maxHp: 100, gold: 50 } }]);
  const merged = mergeAndSaveConvUiState(db, 100, 0, parsed.updates);
  assert.equal(merged.rpg_status_bag.hp, 80);
  assert.equal(merged.rpg_status_bag.gold, 50);
  assert.equal(getConvUiStates(db, 100, 0).rpg_status_bag.location, '钟楼');

  const adv = saveConvAdvancedConfig(db, 100, { auto_illust_enabled: 1, auto_illust_count: 2, auto_illust_style: 'watercolor' });
  assert.equal(adv.auto_illust_enabled, 1);
  assert.equal(getConvAdvancedConfig(db, 100).auto_illust_style, 'watercolor');

  const inst = buildAutoIllustInstruction(2, 'watercolor');
  assert.match(inst, /水彩绘本柔光/);
  const anchors = parseIllustAnchors('第一段 [illust: girl holding lantern, rain] 第二段 [illust: clocktower night sky]', 3);
  assert.equal(anchors.length, 2);
  assert.equal(anchors[0].tags, 'girl holding lantern, rain');
});

test('5. 角色卡工坊 Diff 计算 & 16 位提取码快照打包（自动排除 hub 卡 + SHA-256 去重合并 + 过期清理）', async () => {
  const diffs = computeCardDiff(
    { name: '艾琳', scenario: '森林木屋', tags: ['奇幻'] },
    { name: '艾琳', scenario: '蒸汽朋克浮空城', tags: ['奇幻', '蒸汽朋克'] }
  );
  assert.equal(diffs.length, 2);
  assert.equal(diffs[0].field, 'scenario');

  // 造一张自建卡与一张从广场导入的 hub 卡
  db.run("INSERT INTO ai_roles (id, name, system_prompt, description, source_type, user_id) VALUES (301, '自建炼金师', '你是炼金师', '旧书店主人', 'self', 20)");
  db.run("INSERT INTO ai_roles (id, name, system_prompt, description, source_type, user_id) VALUES (302, '广场禁止外溢卡', '保密设定', '来自广场', 'hub', 20)");

  const sender = queryOne(db, 'SELECT id, username, role FROM users WHERE id = 20');
  const receiver = queryOne(db, 'SELECT id, username, role FROM users WHERE id = 21');

  const packRes = createTransferPack(db, sender, { title: '测试迁移包' });
  assert.match(packRes.pack_code, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(packRes.manifest.rolesCount, 1, 'hub 广场卡必须被强制过滤');

  const found = findPackByCode(db, packRes.pack_code);
  assert.ok(found);
  const payload = readPackPayload(found);
  assert.equal(payload.roles.some(r => r.card.data.name === '广场禁止外溢卡'), false);

  // 接收者首次合并导入 -> 导入 1 张卡 + 1 个会话
  const imp1 = importTransferPack(db, receiver, payload, { conflictMode: 'skip' });
  assert.equal(imp1.rolesImported, 1);
  assert.equal(imp1.convsImported, 1);

  // 接收者二次合并相同包 -> SHA-256 去重全部跳过
  const imp2 = importTransferPack(db, receiver, payload, { conflictMode: 'skip' });
  assert.equal(imp2.rolesImported, 0);
  assert.equal(imp2.rolesSkipped, 1);
  assert.equal(imp2.convsSkipped, 1);

  // 验证未持 aichat.export 权限时不可下载离线快照文件（403）
  const dlResp = await apiJson('GET', `/ai-chat/api/transfer/download?code=${encodeURIComponent(packRes.pack_code)}`, undefined, sender);
  assert.equal(dlResp.status, 403);

  // 模拟到期并触发清理
  db.run("UPDATE ai_transfer_packs SET expires_at = datetime('now', '-1 day') WHERE pack_code = ?", [packRes.pack_code]);
  const cleaned = cleanupExpiredTransferPacks(db);
  assert.ok(cleaned >= 1);
  assert.equal(findPackByCode(db, packRes.pack_code), null);
});

test('6. 小说工坊发布权限门控（novels.create）与 EJS 模板编译检查', async () => {
  const user = queryOne(db, 'SELECT id, username, role FROM users WHERE id = 20');
  db.run("INSERT INTO ai_novel_projects (id, user_id, title) VALUES (501, 20, '未授权发布测试')");
  const pubDenied = await apiJson('POST', '/ai-chat/api/workshop/novels/publish', { project_id: 501 }, user);
  assert.equal(pubDenied.status, 403);

  const templates = [
    path.join(__dirname, '..', 'views', 'frontend', 'ai-chat.ejs'),
    path.join(__dirname, '..', 'views', 'frontend', 'characters.ejs'),
    path.join(__dirname, '..', 'views', 'admin', 'ai-chat.ejs')
  ];
  for (const tpl of templates) {
    const src = fs.readFileSync(tpl, 'utf8');
    assert.doesNotThrow(() => ejs.compile(src, { filename: tpl }), `模板编译失败: ${tpl}`);
  }
});
