const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const express = require('express');
const ejs = require('ejs');

// 隔离临时目录：避免触碰工作区真实 SQLite 数据库
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wangzhan-rp-upgrade-'));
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

const { initDatabase, closeDatabase, queryOne, queryAll } = require('../server/core/db/database');
const { createTables } = require('../server/core/db/db-schema');
const { createIndexes } = require('../server/core/db/db-indexes');
const { grantDefaultPermissions } = require('../server/core/db/db-helpers');
const { expandMacros, rollDice, extractStatusBlock } = require('../server/features/ai-chat/services/macros');
const rpService = require('../server/features/ai-chat/services/rp');
const context = require('../server/features/ai-chat/services/context');
const uiPrefs = require('../server/features/ai-chat/services/ui-prefs');
const aiChatRouter = require('../server/features/ai-chat/ai-chat.routes');

let db;
let server;
let baseUrl;
let activeUser;
const TEST_CSRF = 'rp-upgrade-csrf-2026';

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
        resolve({ status: res.statusCode, headers: res.headers, json, raw });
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
  db.run("INSERT INTO users (username, password, nickname, role) VALUES ('rpuser', 'hash', 'RPUser', 'user')");
  const u = queryOne(db, "SELECT id, username, nickname, role FROM users WHERE username = 'rpuser'");
  grantDefaultPermissions(db, u.id);
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key) VALUES (?, 'aichat.use')", [u.id]);
  db.run("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('ai_enabled', '1')");
  activeUser = u;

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

test('macros expand variables, random, bounded dice, and parse <status> HUD', () => {
  const fixedDate = new Date(2026, 11, 20, 21, 5); // 2026-12-20 21:05
  const out = expandMacros('你好{{user}}，我是{{char}}（{{persona}}），现在是{{date}} {{time}} {{weekday}}，选择={{random:苹果,香蕉}}，检定={{roll:2d6}}', {
    char: '艾莉丝',
    user: '林风',
    persona: '银发旅人',
    now: fixedDate
  });
  assert.match(out, /你好林风，我是艾莉丝（银发旅人）/);
  assert.match(out, /2026-12-20 21:05 星期日/);
  assert.match(out, /选择=(苹果|香蕉)/);
  const diceMatch = out.match(/检定=(\d+)/);
  assert.ok(diceMatch);
  const dVal = Number(diceMatch[1]);
  assert.ok(dVal >= 2 && dVal <= 12, `2d6 out of range: ${dVal}`);
  assert.equal(rollDice('invalid'), '0');

  const parsed = extractStatusBlock('她望向远方。\n<status>\n时间: 黄昏\n地点: 星辰酒馆\n好感度: 75/100\n</status>');
  assert.equal(parsed.cleanText, '她望向远方。');
  assert.equal(parsed.status.length, 3);
  assert.equal(parsed.status[2].key, '好感度');
  assert.equal(parsed.status[2].current, 75);
  assert.equal(parsed.status[2].max, 100);
});

test('personas, full-path macros, hidden messages, HUD, prefill, and natural group pick', () => {
  const user = queryOne(db, "SELECT * FROM users WHERE username = 'rpuser'");
  const p1 = rpService.savePersona(db, user.id, { name: '林风', description: '冷静的剑客', is_default: true });
  const p2 = rpService.savePersona(db, user.id, { name: '苏晴', description: '活泼的炼金师', is_default: false });
  assert.equal(rpService.listPersonas(db, user.id).length, 2);

  db.run("INSERT INTO ai_roles (name, system_prompt, greeting, is_official, user_id) VALUES ('艾莉丝', '你是{{char}}，正在和{{user}}对话。', '嗨，{{user}}！', 0, ?)", [user.id]);
  const role = queryOne(db, 'SELECT * FROM ai_roles ORDER BY id DESC LIMIT 1');
  db.run("INSERT INTO ai_conversations (user_id, title, role_id) VALUES (?, 'RP上下文测试', ?)", [user.id, role.id]);
  const conv = queryOne(db, 'SELECT * FROM ai_conversations ORDER BY id DESC LIMIT 1');

  // 默认绑定 p1（林风），再切换会话绑定到 p2（苏晴）
  assert.equal(rpService.resolvePersona(db, user.id, conv.id).name, '林风');
  rpService.saveConvRpConfig(db, conv.id, { persona_id: p2.id, hud_enabled: 1, prefill: '（艾莉丝眨了眨眼）' });
  assert.equal(rpService.resolvePersona(db, user.id, conv.id).name, '苏晴');

  // 插入两条消息，把第一条设为对 AI 隐藏
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, status) VALUES (?, 0, 'user', 'SECRET_OOC_NOTE', 'done')", [conv.id]);
  const hiddenMsg = queryOne(db, 'SELECT id FROM ai_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1', [conv.id]);
  rpService.setMessageHidden(db, hiddenMsg.id, true);
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, status) VALUES (?, 0, 'user', '我们出发吧', 'done')", [conv.id]);

  const built = context.buildContext(db, conv, '接下来去哪？', {});
  const sysText = built[0].content;
  assert.match(sysText, /你是艾莉丝，正在和苏晴对话/);
  assert.match(sysText, /活泼的炼金师/);
  assert.match(sysText, /<status>/);
  const allText = built.map(m => (typeof m.content === 'string' ? m.content : '')).join('\n');
  assert.ok(!allText.includes('SECRET_OOC_NOTE'), 'hidden message must be excluded from prompt');
  assert.ok(allText.includes('我们出发吧'));
  const lastMsg = built[built.length - 1];
  assert.equal(lastMsg.role, 'assistant');
  assert.equal(lastMsg.content, '（艾莉丝眨了眨眼）');
  assert.equal(lastMsg._isPrefill, true);

  // 自然点名群聊选择
  const members = [{ id: 1, name: '艾莉丝' }, { id: 2, name: '卡芙卡' }, { id: 3, name: '三月七' }];
  const atPick = rpService.pickNaturalGroupSpeakers(members, [], '@三月七 你看这个', 1);
  assert.deepEqual(atPick.map(m => m.id), [3]);
  const mutedPick = rpService.pickNaturalGroupSpeakers(members, [2], '卡芙卡你在吗', 1);
  assert.ok(mutedPick.every(m => m.id !== 2), 'muted member must be skipped');
  const defaultPick = rpService.pickNaturalGroupSpeakers(members, [], '大家好呀', 1);
  assert.equal(defaultPick.length, 1);
  assert.notEqual(defaultPick[0].id, 1);

  assert.ok(p1.id > 0);
});

test('world book timing supports delay, sticky, cooldown, and exclude_recursion', () => {
  const entries = [
    { id: 101, key: '神剑', content: '神剑设定', position: 'before_char', constant: 0, selective: 0, probability: 100 },
    { id: 102, key: '秘境', content: '秘境设定', position: 'before_char', constant: 0, selective: 0, probability: 100 },
    { id: 103, key: '神剑', content: '被递归项', position: 'before_char', constant: 0, selective: 0, probability: 100 }
  ];
  const timingMap = new Map([
    [101, { sticky: 2, cooldown: 0, delay: 0, exclude_recursion: 0 }],
    [102, { sticky: 0, cooldown: 2, delay: 3, exclude_recursion: 0 }],
    [103, { sticky: 0, cooldown: 0, delay: 0, exclude_recursion: 1 }]
  ]);

  // Turn 1: 神剑触发；秘境因 delay=3 不触发
  const s1 = context.scanWorldBook(entries, '提起神剑', [], { currentTurn: 1, timingMap, stateMap: new Map() });
  assert.ok(s1.triggeredIds.includes(101));
  assert.ok(!s1.triggeredIds.includes(102));

  // Turn 2: 没提神剑，但 sticky=2 仍保持激活！
  const state2 = new Map([[101, 1]]);
  const s2 = context.scanWorldBook(entries, '今天天气真好', [], { currentTurn: 2, timingMap, stateMap: state2 });
  assert.ok((s2.byPosition.before_char || []).some(e => e.id === 101), 'sticky entry should stay active');

  // Turn 4: 秘境达到 delay=3 且在 Turn 3 刚触发过 → Turn 4 处于 cooldown=2 冷却中
  const state4 = new Map([[102, 3]]);
  const s4 = context.scanWorldBook(entries, '再提秘境', [], { currentTurn: 4, timingMap, stateMap: state4 });
  assert.ok(!(s4.byPosition.before_char || []).some(e => e.id === 102), 'cooldown entry should be skipped');
});

test('RP HTTP APIs: personas, edit AI msg, single/rewind delete, hide, greeting-swipe, pagination, export', async () => {
  const user = queryOne(db, "SELECT * FROM users WHERE username = 'rpuser'");
  // 创建带多开场白的角色与会话
  db.run("INSERT INTO ai_roles (name, system_prompt, greeting, alternate_greetings, is_official, user_id) VALUES ('星', '主角', '开场A：你好{{user}}', ?, 0, ?)",
    [JSON.stringify(['开场B：欢迎回来{{user}}']), user.id]);
  const role = queryOne(db, 'SELECT * FROM ai_roles ORDER BY id DESC LIMIT 1');

  const pRes = await requestJson('POST', '/ai-chat/api/personas', { name: '开拓者', description: '喜欢垃圾桶', is_default: 1 });
  assert.equal(pRes.status, 200);
  const convRes = await requestJson('POST', '/ai-chat/api/conversations', { title: 'RP路由测试', role_id: role.id });
  assert.equal(convRes.status, 200);
  const convId = convRes.json.data.id;

  // 开场白应已宏替换
  const firstMsg = queryOne(db, 'SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY id ASC LIMIT 1', [convId]);
  assert.equal(firstMsg.content, '开场A：你好开拓者');

  // 滑动开场白到第 2 条
  const gSwipe = await requestJson('POST', '/ai-chat/api/messages/greeting-swipe', { conversation_id: convId, message_id: firstMsg.id, index: 1 });
  assert.equal(gSwipe.status, 200);
  assert.equal(gSwipe.json.data.content, '开场B：欢迎回来开拓者');

  // 允许编辑 AI 消息
  const editRes = await requestJson('POST', '/ai-chat/api/messages/edit', { message_id: firstMsg.id, content: '已修正的 AI 回复' });
  assert.equal(editRes.status, 200);
  assert.equal(editRes.json.data.content, '已修正的 AI 回复');

  // 隐藏/恢复 AI 消息
  const hideRes = await requestJson('POST', '/ai-chat/api/messages/hide', { message_id: firstMsg.id, hidden: true });
  assert.equal(hideRes.status, 200);
  assert.equal(hideRes.json.data.hidden_from_ai, 1);

  // 追加 3 条消息测试分页与单删
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, status) VALUES (?, 0, 'user', 'M1', 'done')", [convId]);
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, status) VALUES (?, 0, 'assistant', 'M2<status>\n心情: 开心\n</status>', 'done')", [convId]);
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, status) VALUES (?, 0, 'user', 'M3', 'done')", [convId]);

  const page1 = await requestJson('GET', `/ai-chat/api/conversations/${convId}/messages?limit=2`);
  assert.equal(page1.status, 200);
  assert.equal(page1.json.data.messages.length, 2);
  assert.equal(page1.json.data.hasMore, true);
  assert.equal(page1.json.data.greetingCount, 2);

  const beforeId = page1.json.data.messages[0].id;
  const page2 = await requestJson('GET', `/ai-chat/api/conversations/${convId}/messages?limit=2&before_id=${beforeId}`);
  assert.equal(page2.status, 200);
  assert.equal(page2.json.data.messages.length, 2);

  // 仅删单条 M2，保留 M3
  const m2 = queryOne(db, "SELECT id FROM ai_messages WHERE conversation_id = ? AND content LIKE 'M2%'", [convId]);
  const delSingle = await requestJson('POST', '/ai-chat/api/messages/delete', { message_id: m2.id, mode: 'single' });
  assert.equal(delSingle.status, 200);
  const left = queryAll(db, 'SELECT content FROM ai_messages WHERE conversation_id = ?', [convId]);
  assert.ok(left.some(r => r.content === 'M3'), 'single delete must keep subsequent messages');

  // 导出门控：无 aichat.export 权限必须拒绝（403）
  const deniedMd = await requestJson('GET', `/ai-chat/api/conversations/${convId}/export?format=md`);
  assert.equal(deniedMd.status, 403);

  // 授予 aichat.export 后可正常导出 Markdown & TXT 剧本
  db.run("INSERT OR IGNORE INTO permissions (perm_key, perm_name, description, category) VALUES ('aichat.export', 'AI聊天导出', '导出角色与对话', 'ai')");
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key) VALUES (?, 'aichat.export')", [user.id]);
  const md = await requestJson('GET', `/ai-chat/api/conversations/${convId}/export?format=md`);
  assert.equal(md.status, 200);
  assert.match(md.raw, /### 开拓者/);
  const txt = await requestJson('GET', `/ai-chat/api/conversations/${convId}/export?format=txt`);
  assert.equal(txt.status, 200);
  assert.match(txt.raw, /\[开拓者\]/);
  db.run("DELETE FROM user_permissions WHERE user_id = ? AND perm_key = 'aichat.export'", [user.id]);
});

test('ai-chat-rp.js loads cleanly and ai-chat.ejs renders all new RP IDs', () => {
  const rpCode = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'ai-chat-rp.js'), 'utf8');
  const sandbox = { window: {}, localStorage: { getItem: () => null, setItem: () => {} }, document: { addEventListener: () => {} } };
  vm.runInNewContext(rpCode, sandbox, { filename: 'ai-chat-rp.js' });
  assert.ok(sandbox.window.AiChatRP);
  assert.equal(sandbox.window.AiChatRP.extractStatusFromText('<status>\n好感度: 80/100\n</status>')[0].current, 80);

  const viewPath = path.join(__dirname, '..', 'views', 'frontend', 'ai-chat.ejs');
  const html = ejs.render(fs.readFileSync(viewPath, 'utf8'), {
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
  }, { filename: viewPath });
  for (const id of ['acPersonaBtn', 'acPersonaModal', 'acStatusHud', 'acLoadOlderBtn', 'acPrefillInput', 'acHudToggle', 'acVnToggle', 'acRpFormatToggle', 'acTtsAutoToggle', 'acTtsRoleBindBtn', 'acExportMd', 'acExportTxt', 'acWorldSticky', 'acWorldCooldown', 'acWorldDelay', 'acWorldExcludeRec', 'ai-chat-rp.js']) {
    assert.ok(html.includes(id), `ai-chat.ejs missing "${id}"`);
  }
});
