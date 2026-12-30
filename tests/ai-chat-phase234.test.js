const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const { createTables } = require('../server/core/db/db-schema');
const { setUseNativeSql, queryOne, clearStmtCache } = require('../server/core/db/db-helpers');
const memorySvc = require('../server/features/ai-chat/services/memory');
const uiTplSvc = require('../server/features/ai-chat/services/ui-templates');

function createTestDb() {
  setUseNativeSql(true);
  clearStmtCache();
  const raw = new Database(':memory:');
  const wrapper = {
    run(sql, params = []) {
      const stmt = raw.prepare(sql);
      return Array.isArray(params) && params.length ? stmt.run(...params) : stmt.run();
    },
    get(sql, params = []) {
      const stmt = raw.prepare(sql);
      return Array.isArray(params) && params.length ? stmt.get(...params) : stmt.get();
    },
    all(sql, params = []) {
      const stmt = raw.prepare(sql);
      return Array.isArray(params) && params.length ? stmt.all(...params) : stmt.all();
    },
    prepare: (sql) => raw.prepare(sql),
    exec: (sql) => raw.exec(sql)
  };
  createTables(wrapper);
  wrapper.run("INSERT INTO users (id, username, email, password, role) VALUES (1, 'u1', 'u1@example.com', 'hash', 'user')");
  wrapper.run("INSERT INTO ai_conversations (id, user_id, title) VALUES (1, 1, '分支测试')");
  wrapper.run("INSERT INTO ai_messages (id, conversation_id, branch_id, role, content, status) VALUES (10, 1, 0, 'user', 'hi', 'done')");
  wrapper.run("INSERT INTO ai_messages (id, conversation_id, branch_id, role, content, status) VALUES (11, 1, 0, 'assistant', 'hello', 'done')");
  wrapper.run("INSERT INTO ai_branches (id, conversation_id, name, parent_message_id) VALUES (2, 1, '平行线', 11)");
  return wrapper;
}

test('Phase 2: memory branch isolation via ai_memory_branches and copyMemoriesToBranch', () => {
  const db = createTestDb();
  // 主线第 1 轮记忆
  db.run("INSERT INTO ai_memories (id, conversation_id, type, content, status, round_index, source_start_msg) VALUES (100, 1, 'round', '主线总结A', 'done', 1, 10)");
  // 拷贝至分支 2
  const copied = memorySvc.copyMemoriesToBranch(db, 1, 0, 2, 11);
  assert.equal(copied, 1);

  // 分支 2 新增独占第 2 轮记忆（不硬编码 id，避免与 copyMemoriesToBranch 自增 ID 冲突）
  db.run("INSERT INTO ai_memories (conversation_id, type, content, status, round_index, source_start_msg) VALUES (1, 'round', '分支2独占总结B', 'done', 2, 20)");
  const br2Mem = queryOne(db, "SELECT id FROM ai_memories WHERE content = '分支2独占总结B'");
  db.run('INSERT INTO ai_memory_branches (memory_id, branch_id) VALUES (?, 2)', [br2Mem.id]);

  const mainMems = memorySvc.getRoundMemories(db, 1, 0);
  const br2Mems = memorySvc.getRoundMemories(db, 1, 2);
  assert.equal(mainMems.length, 1);
  assert.equal(mainMems[0].content, '主线总结A');
  assert.equal(br2Mems.length, 2);
  assert.equal(br2Mems[1].content, '分支2独占总结B');
});

test('Phase 2: ui-templates extracts parse errors, logs events, saves snapshot, and builds correction prompt', () => {
  const db = createTestDb();
  const parsed = uiTplSvc.extractUiStateBlocks('正文内容\n<ui_state id="rpg_status_bag">{invalid json}</ui_state>');
  assert.equal(parsed.updates.length, 0);
  assert.equal(parsed.errors.length, 1);
  assert.equal(parsed.cleanText, '正文内容');

  uiTplSvc.logUiTemplateEvent(db, 1, 11, 'rpg_status_bag', 'main', 'error', '', parsed.errors[0].reason);
  const corr = uiTplSvc.getPendingUiCorrectionPrompt(db, 1);
  assert.match(corr, /rpg_status_bag/);

  // 成功一次后不再重复注入纠错提示
  uiTplSvc.saveMessageUiSnapshot(db, 11, 1, 0, 'rpg_status_bag', { hp: 90 });
  const snap = queryOne(db, 'SELECT vars_json FROM ai_message_ui_snapshots WHERE message_id = 11');
  assert.equal(JSON.parse(snap.vars_json).hp, 90);
  uiTplSvc.logUiTemplateEvent(db, 1, 11, 'rpg_status_bag', 'main', 'ok', 'hp', '');
  assert.equal(uiTplSvc.getPendingUiCorrectionPrompt(db, 1), '');
});

test('Phase 3 & 4: SVG branch graph, 3D deck view, usage audit, and worldbook simulator assets wired', () => {
  const root = path.join(__dirname, '..');
  const htmlCard = fs.readFileSync(path.join(root, 'public', 'js', 'ai-chat-html-card.js'), 'utf8');
  const workshop = fs.readFileSync(path.join(root, 'public', 'js', 'ai-chat-workshop.js'), 'utf8');
  const routes = fs.readFileSync(path.join(root, 'server', 'features', 'ai-chat', 'ai-chat.routes.js'), 'utf8');
  const ejs = fs.readFileSync(path.join(root, 'views', 'frontend', 'ai-chat.ejs'), 'utf8');

  assert.match(htmlCard, /ac-svg-branch-wrap/);
  assert.match(htmlCard, /ac-svg-branch-edge/);
  assert.match(workshop, /\/ai-chat\/api\/world-book\/simulate/);
  assert.match(routes, /\/ai-chat\/api\/usage\/audit/);
  assert.match(routes, /\/ai-chat\/api\/world-book\/simulate/);
  assert.match(routes, /\/ai-chat\/api\/messages\/:id\/illust-reroll/);
  assert.match(ejs, /acRoleViewToggle/);
  assert.match(ejs, /acCwSimInput/);
  assert.match(ejs, /acTmAuditBtn/);
  assert.match(ejs, /acWorldSourceTabs/);
  assert.match(ejs, /acWorldUseRegex/);
});
