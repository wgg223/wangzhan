const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const ejs = require('ejs');

// 隔离临时目录：避免触碰工作区真实 SQLite 数据库或上传目录
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wangzhan-aichat-upgrade-'));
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
const uiPrefs = require('../server/features/ai-chat/services/ui-prefs');
const { buildContext, estimateMessageTokens, trimMessagesToBudget } = require('../server/features/ai-chat/services/context');
const { applyPromptRegex } = require('../server/features/ai-chat/services/regex');
const { normalizeError } = require('../server/features/ai-chat/services/utils');
const aiChatRouter = require('../server/features/ai-chat/ai-chat.routes');

let db;
let server;
let baseUrl;
let activeUser = null;
const TEST_CSRF = 'aichat-test-csrf-token-1234';

// 合法 1x1 透明 PNG 二进制
const VALID_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const VALID_PNG_DATA_URL = 'data:image/png;base64,' + VALID_PNG_BASE64;
const FAKE_PNG_DATA_URL = 'data:image/png;base64,' + Buffer.from('NOT_A_REAL_PNG_FILE_CONTENT_123456').toString('base64');

function requestJson(method, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(baseUrl + urlPath, {
      method,
      headers: {
        'X-CSRF-Token': TEST_CSRF,
        'X-Requested-With': 'XMLHttpRequest',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
        ...headers
      }
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(raw.toString('utf8')); } catch { /* binary */ }
        resolve({ status: res.statusCode, headers: res.headers, raw, json });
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

  // 初始化基础权限与两个测试用户
  db.run("INSERT OR IGNORE INTO permissions (perm_key, perm_name, description, category) VALUES ('aichat.use', 'AI 聊天', 'AI 对话', 'ai')");
  db.run("INSERT INTO users (username, password, nickname, role) VALUES ('alice', 'hash', 'Alice', 'user')");
  db.run("INSERT INTO users (username, password, nickname, role) VALUES ('bob', 'hash', 'Bob', 'user')");
  const alice = queryOne(db, "SELECT id, username, nickname, role FROM users WHERE username = 'alice'");
  const bob = queryOne(db, "SELECT id, username, nickname, role FROM users WHERE username = 'bob'");
  grantDefaultPermissions(db, alice.id);
  grantDefaultPermissions(db, bob.id);
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key) VALUES (?, 'aichat.use')", [alice.id]);
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key) VALUES (?, 'aichat.use')", [bob.id]);
  db.run("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('ai_enabled', '1')");
  db.run("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('ai_daily_limit', '100')");
  activeUser = alice;

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use((req, res, next) => {
    req.db = db;
    req.session = {
      user: activeUser,
      doubleSubmitToken: TEST_CSRF
    };
    req.cookies = { 'csrf-token': TEST_CSRF };
    res.locals.csrfToken = TEST_CSRF;
    res.locals.settings = { site_name: '测试站' };
    next();
  });
  app.use('/', aiChatRouter);

  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => { server.once('listening', resolve); });
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  if (server) {
    await new Promise(resolve => { server.close(resolve); });
  }
  closeDatabase();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('ui-prefs defaults to editorial/none and preserves legacy presets', () => {
  assert.equal(uiPrefs.DEFAULTS.bubble, 'editorial');
  assert.equal(uiPrefs.DEFAULTS.background, 'none');
  const normGlass = uiPrefs.sanitize({ bubble: 'glass', background: 'aurora' });
  assert.equal(normGlass.bubble, 'glass');
  const normWechat = uiPrefs.sanitize({ bubble: 'wechat' });
  assert.equal(normWechat.bubble, 'wechat');
  const normUnknown = uiPrefs.sanitize({ bubble: 'nonexistent' });
  assert.equal(normUnknown.bubble, 'editorial');
});

test('conversations pin & bootstrap orders pinned conversations first', async () => {
  const c1 = await requestJson('POST', '/ai-chat/api/conversations', { title: '普通会话A' });
  assert.equal(c1.status, 200);
  const c2 = await requestJson('POST', '/ai-chat/api/conversations', { title: '普通会话B' });
  assert.equal(c2.status, 200);

  const pinRes = await requestJson('POST', '/ai-chat/api/conversations/pin', { id: c1.json.data.id, pinned: true });
  assert.equal(pinRes.status, 200);
  assert.equal(pinRes.json.data.status, 'pinned');

  const boot = await requestJson('GET', '/ai-chat/api/bootstrap');
  assert.equal(boot.status, 200);
  const convs = boot.json.data.conversations;
  assert.ok(convs.length >= 2);
  assert.equal(convs[0].id, c1.json.data.id);
  assert.equal(convs[0].status, 'pinned');

  // 取消置顶
  const unpinRes = await requestJson('POST', '/ai-chat/api/conversations/pin', { id: c1.json.data.id, pinned: false });
  assert.equal(unpinRes.status, 200);
  assert.equal(unpinRes.json.data.status, 'active');
});

test('messages pin & messages list returns is_pinned and quoted_message_id', async () => {
  const convRes = await requestJson('POST', '/ai-chat/api/conversations', { title: '收藏测试会话' });
  const convId = convRes.json.data.id;
  db.run(
    "INSERT INTO ai_messages (conversation_id, branch_id, role, content, status) VALUES (?, 0, 'user', '第一条问题', 'done')",
    [convId]
  );
  const firstMsg = queryOne(db, 'SELECT id FROM ai_messages WHERE conversation_id = ? ORDER BY id ASC LIMIT 1', [convId]);
  db.run(
    "INSERT INTO ai_messages (conversation_id, branch_id, role, content, quoted_message_id, status) VALUES (?, 0, 'assistant', '带引用的回答', ?, 'done')",
    [convId, firstMsg.id]
  );
  const secondMsg = queryOne(db, 'SELECT id FROM ai_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1', [convId]);

  const pinRes = await requestJson('POST', '/ai-chat/api/messages/pin', { message_id: secondMsg.id, pinned: true });
  assert.equal(pinRes.status, 200);
  assert.equal(pinRes.json.data.is_pinned, 1);

  const listRes = await requestJson('GET', `/ai-chat/api/conversations/${convId}/messages`);
  assert.equal(listRes.status, 200);
  const found = listRes.json.data.messages.find(m => m.id === secondMsg.id);
  assert.ok(found);
  assert.equal(found.is_pinned, 1);
  assert.equal(found.quoted_message_id, firstMsg.id);
});

test('attachments magic-byte validation and owner isolation', async () => {
  const alice = queryOne(db, "SELECT id, username, nickname, role FROM users WHERE username = 'alice'");
  const bob = queryOne(db, "SELECT id, username, nickname, role FROM users WHERE username = 'bob'");
  activeUser = alice;

  // 伪造 PNG 被魔数校验拦截
  const bad = await requestJson('POST', '/ai-chat/api/attachments', {
    dataUrl: FAKE_PNG_DATA_URL,
    name: 'fake.png'
  });
  assert.equal(bad.status, 400);

  // 合法 PNG 上传成功
  const ok = await requestJson('POST', '/ai-chat/api/attachments', {
    dataUrl: VALID_PNG_DATA_URL,
    name: 'dot.png'
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.success, true);
  assert.match(ok.json.data.filename, /^[a-f0-9-]+\.png$/i);

  // 所有者可读取且带 nosniff
  const ownGet = await requestJson('GET', `/ai-chat/api/attachments/${ok.json.data.filename}`);
  assert.equal(ownGet.status, 200);
  assert.equal(ownGet.headers['x-content-type-options'], 'nosniff');

  // 非所有者无法读取
  activeUser = bob;
  const otherGet = await requestJson('GET', `/ai-chat/api/attachments/${ok.json.data.filename}`);
  assert.equal(otherGet.status, 404);

  // 路径穿越被拒绝
  const travGet = await requestJson('GET', '/ai-chat/api/attachments/..%2F..%2Fsecret.png');
  assert.ok(travGet.status === 400 || travGet.status === 404);

  activeUser = alice;
});

test('multimodal context builder, token estimator, regex safety, and error hint', () => {
  const conv = queryOne(db, 'SELECT * FROM ai_conversations ORDER BY id DESC LIMIT 1');

  const built = buildContext(db, conv, '帮我看看这张图', {
    quotedMessage: { role: 'assistant', content: '上一条关键结论' },
    textFiles: [{ name: 'demo.js', content: 'console.log("hi");' }],
    imageDataUris: [{ dataUri: VALID_PNG_DATA_URL }]
  });

  const last = built[built.length - 1];
  assert.equal(last.role, 'user');
  assert.ok(Array.isArray(last.content), 'multimodal content should be an array');
  assert.equal(last.content[0].type, 'text');
  assert.match(last.content[0].text, /上一条关键结论/);
  assert.match(last.content[0].text, /demo\.js/);
  assert.equal(last.content[1].type, 'image_url');
  assert.equal(last.content[1].image_url.url, VALID_PNG_DATA_URL);

  // Token 估算包含图片开销
  const mmTokens = estimateMessageTokens(last.content);
  assert.ok(mmTokens >= 256, `expected >=256 tokens for image part, got ${mmTokens}`);
  const trimmed = trimMessagesToBudget([last], 1000);
  assert.equal(trimmed.length, 1);

  // prompt 正则仅修改 text 分片，保持 image_url 原样
  const replaced = applyPromptRegex(built, [{
    find_regex: 'demo\\.js',
    replace_string: 'app.js',
    flags: 'g',
    placement: 'prompt',
    enabled: 1
  }]);
  const rLast = replaced[replaced.length - 1];
  assert.ok(Array.isArray(rLast.content));
  assert.match(rLast.content[0].text, /app\.js/);
  assert.equal(rLast.content[1].image_url.url, VALID_PNG_DATA_URL);

  // 多模态错误提示友好中文转化（Axios 错误结构）
  const errMsg = normalizeError({
    response: { status: 400, data: { error: { message: 'invalid content: image_url is not supported by this model' } } }
  });
  assert.match(errMsg, /图片|多模态|视觉/);
});

test('views/frontend/ai-chat.ejs renders cleanly with all flagship DOM IDs', () => {
  const viewPath = path.join(__dirname, '..', 'views', 'frontend', 'ai-chat.ejs');
  const template = fs.readFileSync(viewPath, 'utf8');
  const html = ejs.render(template, {
    settings: { site_name: '测试工作台' },
    csrfToken: TEST_CSRF,
    user: { id: 1, username: 'alice', nickname: 'Alice', role: 'admin', avatar: '/images/default-avatar.png' },
    canPickPrompt: true,
    canShareLink: true,
    canExport: true,
    canGenerateImage: true,
    prompts: [{ id: 1, title: '写作助手', excerpt: '帮我润色' }],
    uiSettings: uiPrefs.DEFAULTS,
    mainSiteUrl: '/',
    jsJson: (v) => JSON.stringify(v).replace(/</g, '\\u003c')
  }, { filename: viewPath });

  const requiredIds = [
    'acApp', 'acSidebar', 'acSidebarCollapse', 'acSidebarExpand', 'acSidebarBackdrop',
    'acMyModelsModal', 'acOpenMyModelsFromPicker', 'acAppearanceBtn', 'acCmdOpenBtn',
    'acInChatSearch', 'acInChatSearchBtn', 'acPinnedBtn', 'acPinnedModal',
    'acScrollBottom', 'acQuoteBar', 'acAttachBar', 'acAttachBtn', 'acAttachInput',
    'acVoiceBtn', 'acMoreToolsBtn', 'acMorePopover', 'acSlashMenu',
    'acArtifactDrawer', 'acDropOverlay', 'acCmdPalette', 'acImgLightbox',
    'acEmptyGreeting', 'acStarterGrid', 'ai-chat-artifacts.js', 'ai-chat-enhance.js'
  ];
  for (const id of requiredIds) {
    assert.ok(html.includes(id), `rendered ai-chat.ejs missing "${id}"`);
  }
});
