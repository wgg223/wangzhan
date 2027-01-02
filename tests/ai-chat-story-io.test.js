const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

// 隔离临时目录
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wangzhan-story-io-'));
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
const storyIo = require('../server/features/ai-chat/services/story-io');
const aiChatRouter = require('../server/features/ai-chat/ai-chat.routes');

const TEST_CSRF = 'story-io-csrf-token';
let db;
let server;
let baseUrl;
let activeUser;

function req(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = {
      Cookie: `csrf-token=${TEST_CSRF}`,
      'X-CSRF-Token': TEST_CSRF,
      'CSRF-Token': TEST_CSRF
    };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const r = http.request(`${baseUrl}${urlPath}`, { method, headers }, res => {
      let raw = '';
      res.on('data', c => { raw += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch (e) { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, raw, json });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

test.before(async () => {
  db = await initDatabase();
  createTables(db);
  createIndexes(db);
  db.run("INSERT OR IGNORE INTO permissions (perm_key, perm_name, description, category) VALUES ('aichat.use', 'AI 聊天', 'AI 对话', 'ai')");
  db.run("INSERT OR IGNORE INTO permissions (perm_key, perm_name, description, category) VALUES ('aichat.export', 'AI聊天导出', '导出角色与对话', 'ai')");
  db.run("INSERT INTO users (username, password, nickname, role) VALUES ('alice', 'h', 'Alice', 'user')");
  db.run("INSERT INTO users (username, password, nickname, role) VALUES ('bob', 'h', 'Bob', 'user')");
  activeUser = queryOne(db, "SELECT id, username, nickname, role FROM users WHERE username = 'alice'");
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key) VALUES (?, 'aichat.use')", [activeUser.id]);
  const bob = queryOne(db, "SELECT id FROM users WHERE username = 'bob'");

  // 创建他人私有角色（严禁泄露到 Alice 的导出中）
  db.run("INSERT INTO ai_roles (name, system_prompt, is_official, user_id) VALUES ('BOB_PRIVATE_SECRET_ROLE', 'sec', 0, ?)", [bob.id]);
  db.run("INSERT INTO ai_roles (name, system_prompt, is_official, user_id) VALUES ('艾露莎', 'knight', 0, ?)", [activeUser.id]);

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((reqObj, resObj, next) => {
    reqObj.db = db;
    reqObj.session = { user: activeUser, doubleSubmitToken: TEST_CSRF };
    reqObj.cookies = { 'csrf-token': TEST_CSRF };
    resObj.locals.csrfToken = TEST_CSRF;
    resObj.locals.settings = { site_name: '测试站' };
    next();
  });
  app.use('/', aiChatRouter);
  await new Promise(resolve => {
    server = app.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

test.after(() => {
  if (server) server.close();
  closeDatabase();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('security: export enforces aichat.export permission and prevents private role leakage', async () => {
  const role = queryOne(db, "SELECT id FROM ai_roles WHERE name = '艾露莎'");
  db.run("INSERT INTO ai_conversations (user_id, role_id, title, current_branch_id) VALUES (?, ?, '中文剧情测试', 0)", [activeUser.id, role.id]);
  const conv = queryOne(db, 'SELECT * FROM ai_conversations ORDER BY id DESC LIMIT 1');
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, reasoning, status) VALUES (?, 0, 'user', '你好骑士', '', 'done')", [conv.id]);
  const secretRole = queryOne(db, "SELECT id FROM ai_roles WHERE name = 'BOB_PRIVATE_SECRET_ROLE'");
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, speaker_role_id, reasoning, status) VALUES (?, 0, 'assistant', '你好旅人', ?, '内部思考', 'done')", [conv.id, secretRole.id]);

  // 无 aichat.export 权限时，全部导出格式均返回 403
  db.run("DELETE FROM user_permissions WHERE user_id = ? AND perm_key = 'aichat.export'", [activeUser.id]);
  for (const fmt of ['json', 'jsonl', 'st_jsonl', 'md', 'txt']) {
    const res = await req('GET', `/ai-chat/api/conversations/${conv.id}/export?format=${fmt}`);
    assert.equal(res.status, 403, `format=${fmt} must require aichat.export`);
  }

  // 授予 aichat.export 后可导出，且 RFC 5987 文件名头正确、绝不泄露他人私有角色名
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key) VALUES (?, 'aichat.export')", [activeUser.id]);
  const jsonlRes = await req('GET', `/ai-chat/api/conversations/${conv.id}/export?format=jsonl`);
  assert.equal(jsonlRes.status, 200);
  assert.match(String(jsonlRes.headers['content-disposition'] || ''), /filename\*=UTF-8''/);
  assert.equal(jsonlRes.raw.includes('BOB_PRIVATE_SECRET_ROLE'), false, 'must NOT leak other user private role name');

  // 限额检查：超消息数上限 / 超分支数上限 / 空内容均返回 400
  assert.throws(() => storyIo.parseStoryImport({ raw_text: '   ' }), /空/);
  const tooManyMsgs = Array.from({ length: storyIo.MAX_IMPORT_MESSAGES + 1 }, (_, i) => JSON.stringify({ role: 'user', content: `m${i}` })).join('\n');
  assert.throws(() => storyIo.parseStoryImport({ raw_text: tooManyMsgs }), /上限/);
  const manyBranches = Array.from({ length: storyIo.MAX_IMPORT_BRANCHES + 1 }, (_, i) => ({ id: `b${i}`, name: `B${i}` }));
  const tooManyBrText = [
    JSON.stringify({ type: 'rp-hub-branch-chat', version: 1, branches: manyBranches }),
    ...manyBranches.map(b => JSON.stringify({ branchId: b.id, messages: [{ role: 'user', content: 'hi' }] }))
  ].join('\n');
  assert.throws(() => storyIo.parseStoryImport({ raw_text: tooManyBrText }), /分支数量/);
});

test('RP-Hub v1 .jsonl multi-branch, single-branch, SillyTavern .jsonl, and JSON v2 round-trip', async () => {
  const role = queryOne(db, "SELECT id FROM ai_roles WHERE name = '艾露莎'");
  db.run("INSERT INTO ai_conversations (user_id, role_id, title, current_branch_id) VALUES (?, ?, '多分支远征', 0)", [activeUser.id, role.id]);
  const conv = queryOne(db, 'SELECT * FROM ai_conversations ORDER BY id DESC LIMIT 1');

  // 主线 3 条消息
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, status) VALUES (?, 0, 'assistant', '开场：黎明到来', 'done')", [conv.id]);
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, status) VALUES (?, 0, 'user', '向北出发', 'done')", [conv.id]);
  const forkPoint = queryOne(db, 'SELECT id FROM ai_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1', [conv.id]);
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, reasoning, status) VALUES (?, 0, 'assistant', '主线结局：抵达北境', '主线推理', 'done')", [conv.id]);

  // 2 个子分支
  db.run("INSERT INTO ai_branches (conversation_id, name, parent_message_id) VALUES (?, '秘境支线', ?)", [conv.id, forkPoint.id]);
  const br1 = queryOne(db, 'SELECT id FROM ai_branches WHERE conversation_id = ? ORDER BY id DESC LIMIT 1', [conv.id]);
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, reasoning, status) VALUES (?, ?, 'assistant', '支线A：发现古代遗迹', '支线A推理', 'done')", [conv.id, br1.id]);

  db.run("INSERT INTO ai_branches (conversation_id, name, parent_message_id) VALUES (?, '港口支线', ?)", [conv.id, forkPoint.id]);
  const br2 = queryOne(db, 'SELECT id FROM ai_branches WHERE conversation_id = ? ORDER BY id DESC LIMIT 1', [conv.id]);
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, status) VALUES (?, ?, 'assistant', '支线B：乘船出海', 'done')", [conv.id, br2.id]);
  db.run('UPDATE ai_conversations SET current_branch_id = ? WHERE id = ?', [br1.id, conv.id]);

  // 导出 RP-Hub v1 .jsonl
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key) VALUES (?, 'aichat.export')", [activeUser.id]);
  const expJsonl = await req('GET', `/ai-chat/api/conversations/${conv.id}/export?format=jsonl`);
  assert.equal(expJsonl.status, 200);
  const lines = expJsonl.raw.trim().split('\n').map(l => JSON.parse(l));
  assert.equal(lines[0].type, 'rp-hub-branch-chat');
  assert.equal(lines[0].version, 1);
  assert.equal(lines[0].branches.length, 3);
  assert.equal(lines[0].activeBranchId, `branch-${br1.id}`);
  assert.equal(lines[2].messages.length, 3, 'branch 1 must include shared prefix + tail');
  assert.equal(lines[2].messages[2].reasoning, '支线A推理');

  // 将导出的 RP-Hub v1 .jsonl 导入为新会话，校验分支、增量消息、活跃分支、思维链全部无损还原
  const impRes = await req('POST', '/ai-chat/api/conversations/import', {
    raw_text: expJsonl.raw,
    filename: '多分支远征_全部分支_chat.jsonl'
  });
  assert.equal(impRes.status, 200);
  assert.equal(impRes.json.meta.format, 'rp_hub_jsonl');
  assert.equal(impRes.json.meta.branchCount, 3);
  const newConv = impRes.json.data;
  const newBranches = queryAll(db, 'SELECT * FROM ai_branches WHERE conversation_id = ? ORDER BY id ASC', [newConv.id]);
  assert.equal(newBranches.length, 2);
  assert.equal(newConv.current_branch_id, newBranches[0].id);
  const newMainMsgs = queryAll(db, 'SELECT * FROM ai_messages WHERE conversation_id = ? AND branch_id = 0 ORDER BY id ASC', [newConv.id]);
  const newBr1Msgs = queryAll(db, 'SELECT * FROM ai_messages WHERE conversation_id = ? AND branch_id = ? ORDER BY id ASC', [newConv.id, newBranches[0].id]);
  assert.equal(newMainMsgs.length, 3);
  assert.equal(newBr1Msgs.length, 1, 'branch should store only post-fork delta messages');
  assert.equal(newBr1Msgs[0].content, '支线A：发现古代遗迹');
  assert.equal(newBr1Msgs[0].reasoning, '支线A推理');

  // SillyTavern .jsonl 导出与导入往返
  const expSt = await req('GET', `/ai-chat/api/conversations/${conv.id}/export?format=st_jsonl`);
  assert.equal(expSt.status, 200);
  const stImp = await req('POST', '/ai-chat/api/conversations/import', { raw_text: expSt.raw, filename: 'st_story.jsonl' });
  assert.equal(stImp.status, 200);
  assert.equal(stImp.json.meta.format, 'st_jsonl');
  assert.equal(stImp.json.meta.messageCount, 3);

  // 本站 v2 JSON 多分支导出与导入往返
  const expJson = await req('GET', `/ai-chat/api/conversations/${conv.id}/export?format=json`);
  assert.equal(expJson.status, 200);
  const parsedJson = JSON.parse(expJson.raw);
  assert.equal(parsedJson.version, 2);
  assert.equal(parsedJson.branches.length, 3);
  const jsonImp = await req('POST', '/ai-chat/api/conversations/import', { raw_text: expJson.raw, filename: 'v2.json' });
  assert.equal(jsonImp.status, 200);
  assert.equal(jsonImp.json.meta.format, 'json_branches');
  assert.equal(jsonImp.json.meta.branchCount, 3);
});
