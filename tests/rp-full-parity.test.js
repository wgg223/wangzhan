'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const os = require('os');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const realDbPath = path.join(ROOT, 'database.sqlite');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-parity-isolated-'));
fs.mkdirSync(path.join(tmpRoot, 'public', 'uploads'), { recursive: true });
fs.mkdirSync(path.join(tmpRoot, 'backups'), { recursive: true });
fs.mkdirSync(path.join(tmpRoot, 'data'), { recursive: true });
const appRootPath = require.resolve('../server/core/infra/app-root');
require.cache[appRootPath] = {
  id: appRootPath,
  filename: appRootPath,
  loaded: true,
  exports: {
    projectRoot: tmpRoot,
    publicDir: path.join(tmpRoot, 'public'),
    uploadsDir: path.join(tmpRoot, 'public', 'uploads'),
    backupDir: path.join(tmpRoot, 'backups'),
    databasePath: path.join(tmpRoot, 'test.sqlite'),
    dataDir: path.join(tmpRoot, 'data'),
    logsDir: path.join(tmpRoot, 'logs'),
    resolveFromRoot: (...parts) => path.join(tmpRoot, ...parts)
  }
};
const { clearStmtCache } = require('../server/core/db/db-helpers');

test.after(() => {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) { /* ignore */ }
});
const roleMedia = require('../server/features/ai-chat/services/role-media');
const uiTemplates = require('../server/features/ai-chat/services/ui-templates');
const dwLore = require('../server/features/ai-chat/services/dw-lore');
const advConfig = require('../server/features/ai-chat/services/advanced-config');
const memorySvc = require('../server/features/ai-chat/services/memory');
const providerSvc = require('../server/features/ai-chat/services/provider');

function createTempDb() {
  clearStmtCache();
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT, role TEXT DEFAULT 'user');
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE ai_conversations (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, title TEXT, model TEXT, role_id INTEGER, current_branch_id INTEGER DEFAULT 0, memory_mode TEXT DEFAULT 'summary', updated_at DATETIME DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE ai_branches (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER, name TEXT, parent_message_id INTEGER);
    CREATE TABLE ai_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER, branch_id INTEGER DEFAULT 0, role TEXT, content TEXT, tokens INTEGER DEFAULT 0, model TEXT DEFAULT '', status TEXT DEFAULT 'done', error TEXT DEFAULT '', is_active INTEGER DEFAULT 1, speaker_role_id INTEGER, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE ai_memories (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER, type TEXT, content TEXT, embedding TEXT, status TEXT DEFAULT 'done', round_index INTEGER, emb_model TEXT DEFAULT '', user_input TEXT DEFAULT '', source_start_msg INTEGER, source_end_msg INTEGER, group_start INTEGER, group_end INTEGER, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE ai_user_model_slots (user_id INTEGER PRIMARY KEY, chat_model TEXT DEFAULT '', summary_model TEXT DEFAULT '', workshop_model TEXT DEFAULT '', embedding_provider TEXT DEFAULT '', embedding_endpoint TEXT DEFAULT '', embedding_api_key TEXT DEFAULT '', embedding_model TEXT DEFAULT '', tavily_api_key TEXT DEFAULT '', updated_at DATETIME DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO users (id, username, role) VALUES (1, 'tester', 'super_admin');
    INSERT INTO ai_conversations (id, user_id, title, model, role_id, current_branch_id) VALUES (1, 1, '测试会话', 'gpt-4o-mini', NULL, 0);
  `);
  // 兼容业务代码调用 db.run(sql, params) 形式（与 db-helpers.js 保持一致）
  db.run = function (sql, params) {
    if (Array.isArray(params)) return this.prepare(sql).run(...params);
    return this.exec(sql);
  };
  return db;
}

test('Security Redline: zero allow-same-origin in ai-chat sandbox iframes & zero ALTER TABLE in db-schema.js', () => {
  const filesToCheck = [
    'public/js/ai-chat-html-card.js',
    'public/js/ai-chat-ui-cards.js',
    'public/js/ai-chat-artifacts.js',
    'views/frontend/ai-chat.ejs'
  ];
  for (const rel of filesToCheck) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(/setAttribute\(['"]sandbox['"],[^)]*allow-same-origin/i.test(content), false, `${rel} must never enable allow-same-origin`);
    assert.equal(/sandbox=['"][^'"]*allow-same-origin/i.test(content), false, `${rel} must never enable allow-same-origin`);
  }
  const schemaSrc = fs.readFileSync(path.join(ROOT, 'server/core/db/db-schema.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  assert.equal(/ALTER\s+TABLE/i.test(schemaSrc), false, 'db-schema.js must contain zero executable ALTER TABLE statements');
});

test('Role 127 (genesis_atlas_v1) loads intact with initialVariableState & plain-text schema', () => {
  if (fs.existsSync(realDbPath)) {
    const realDb = new Database(realDbPath, { readonly: true });
    const row = realDb.prepare('SELECT card_ui_templates_json, card_regex_json FROM ai_role_media_ext WHERE role_id = 127').get();
    realDb.close();
    if (row && row.card_ui_templates_json) {
      const rawTpls = JSON.parse(row.card_ui_templates_json || '[]');
      const norm = roleMedia.normalizeCardUiTemplates(rawTpls);
      assert.ok(norm.length >= 1);
      assert.equal(norm[0].template_key, 'genesis_atlas_v1');
      assert.ok(norm[0].html_template.length > 90000, '95KB genesis_atlas_v1 HTML must not be truncated');
      assert.ok(norm[0].schema_json.length > 500, 'Chinese schema rules must be preserved');
      const rawRxs = JSON.parse(row.card_regex_json || '[]');
      const normRxs = roleMedia.normalizeCardRegexScripts(rawRxs);
      assert.ok(normRxs.length >= 20, 'Role 127 regex scripts should load intact');
      return;
    }
  }
  const norm = roleMedia.normalizeCardUiTemplates([{
    id: 'genesis_atlas_v1',
    name: '星舆地球仪',
    schema: '时代：纪元名称\n纪年：当前时间',
    initialVariableState: { 时代: '初潮纪', 纪年: '第1季末' },
    html_template: '<div><i data-k="时代">{{时代}}</i></div>'.repeat(2000)
  }]);
  assert.equal(norm[0].template_key, 'genesis_atlas_v1');
  assert.ok(norm[0].html_template.length > 60000);
  assert.equal(JSON.parse(norm[0].default_vars_json)['时代'], '初潮纪');
});

test('UI templates dual protocol (<ui_state> & <ui_template_updates>) + sidecar & manual override', async () => {
  const db = createTempDb();
  const active = [{ template_key: 'genesis_atlas_v1', source: 'card' }];
  const sample = '正文内容。\n<ui_template_updates>{"时代":"初潮纪","纪年":"第1季末","焦点":"岩原·G1166"}</ui_template_updates>';
  const ext1 = uiTemplates.extractUiStateBlocks(sample, active);
  assert.equal(ext1.cleanText, '正文内容。');
  assert.equal(ext1.updates.length, 1);
  assert.equal(ext1.updates[0].template_key, 'genesis_atlas_v1');
  assert.equal(ext1.updates[0].vars['时代'], '初潮纪');

  const sample2 = '叙事\n<ui_state id="rpg_status_bag">{"hp":82,"location":"峡谷"}</ui_state>';
  const ext2 = uiTemplates.extractUiStateBlocks(sample2, []);
  assert.equal(ext2.updates[0].template_key, 'rpg_status_bag');
  assert.equal(ext2.updates[0].vars.hp, 82);

  db.run("INSERT INTO ai_messages (id, conversation_id, branch_id, role, content) VALUES (1, 1, 0, 'user', '探索峡谷')");
  db.run("INSERT INTO ai_messages (id, conversation_id, branch_id, role, content) VALUES (2, 1, 0, 'assistant', '发现初生生命')");
  advConfig.saveConvAdvancedConfig(db, 1, { ui_template_enabled: 1, ui_template_ids: ['rpg_status_bag'], ui_analysis_mode: 'sidecar', ui_analysis_depth: 6, style_filter_enabled: 1 });
  const cfg = advConfig.getConvAdvancedConfig(db, 1);
  assert.equal(cfg.ui_analysis_mode, 'sidecar');
  assert.equal(cfg.ui_analysis_depth, 6);

  const sideRes = await uiTemplates.analyzeUiTemplatesSidecar(db, { id: 1 }, { id: 1, user_id: 1, current_branch_id: 0, model: 'test' }, 2, {
    callChatCompletionFn: async () => ({ content: '{"rpg_status_bag":{"hp":77,"location":"赤岩峡谷"}}' })
  });
  assert.equal(sideRes.ok, true);
  assert.equal(sideRes.uiStates.rpg_status_bag.hp, 77);

  const manual = uiTemplates.setConvUiState(db, 1, 0, 'rpg_status_bag', { hp: 99, location: '圣殿' });
  assert.equal(manual.rpg_status_bag.hp, 99);

  uiTemplates.copyUiStatesToBranch(db, 1, 0, 2, 2);
  const b2 = uiTemplates.getConvUiStates(db, 1, 2);
  assert.equal(b2.rpg_status_bag.hp, 99);

  uiTemplates.deleteBranchUiStates(db, 1, 2);
  assert.deepEqual(uiTemplates.getConvUiStates(db, 1, 2), {});
  db.close();
});

test('<dw_lore> dynamic worldbook parse, update, delete, lineage & branch isolation', () => {
  const db = createTempDb();
  const msgs = [
    { id: 1, role: 'user', content: '选择第一份生命的落点：赤岩峡谷' },
    {
      id: 2,
      role: 'assistant',
      content: '页岩暗槽中出现了初生生命。\n<dw_lore>\n{"type":"生命","name":"岩膜菌","aliases":["灰暗薄影"],"habitat":"页岩暗槽","status":"存续","content":"贴附矿屑的原始生物"}\n{"type":"事件","name":"首次繁衍","content":"断裂成独立数片"}\n</dw_lore>'
    },
    {
      id: 3,
      role: 'assistant',
      content: '<dw_lore>\n{"type":"生命","name":"裂片藻","ancestor":"岩膜菌","habitat":"浅湾","status":"存续","content":"由岩膜菌分化而来"}\n{"type":"update","cat":"生命","name":"岩膜菌","content":"耐寒性增强"}\n{"type":"delete","cat":"事件","name":"首次繁衍"}\n</dw_lore>'
    }
  ];
  const snap = dwLore.syncBranchDwLore(db, 1, 0, msgs);
  assert.equal(snap.errors, 0);
  assert.equal(snap.entries.length, 2);
  assert.equal(snap.species.length, 2);
  const child = snap.species.find(s => s.name === '裂片藻');
  assert.deepEqual(child.parents, ['岩膜菌']);
  const parentEntry = snap.entries.find(e => e.name === '岩膜菌');
  assert.ok(parentEntry.content.includes('耐寒性增强'));
  assert.equal(snap.changesByMsgId['2'].count, 2);
  assert.equal(snap.changesByMsgId['3'].count, 3);

  dwLore.copyDwLoreToBranch(db, 1, 0, 5);
  assert.equal(dwLore.getBranchDwLoreEntries(db, 1, 5).length, 2);
  dwLore.deleteBranchDwLore(db, 1, 5);
  assert.equal(dwLore.getBranchDwLoreEntries(db, 1, 5).length, 0);
  assert.equal(dwLore.getBranchDwLoreEntries(db, 1, 0).length, 2);
  db.close();
});

test('Virtual host bridge srcdoc & UI card interpolation + AI cliché styleFilter', () => {
  const ctxHtml = { window: null, document: { documentElement: { getAttribute: () => 'dark' }, getElementById: () => null }, addEventListener: () => {} };
  ctxHtml.window = ctxHtml;
  ctxHtml.globalThis = ctxHtml;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/js/ai-chat-html-card.js'), 'utf8'), ctxHtml);
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/js/ai-chat-ui-cards.js'), 'utf8'), ctxHtml);
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/js/ai-chat-rp.js'), 'utf8'), ctxHtml);

  const srcdoc = ctxHtml.AiChatHtmlCard.buildSandboxedSrcdoc(
    '<script>var app=window.parent.document.querySelector("#app");var u=window.parent.RPHubUtils.parseCot("<think>x</think>ok");</script>',
    'tok_test',
    true,
    { chatIndex: 2 }
  );
  assert.ok(srcdoc.includes('window.__acVirtualParent.document'));
  assert.ok(srcdoc.includes('ac-host-snapshot'));
  assert.ok(srcdoc.includes('ac-card-worldbook-sync'));

  const interp = ctxHtml.AiChatUiCards.interpolateTemplateVars(
    '<i data-k="时代">{{时代}}</i><i data-k="推荐" data-list>{{推荐}}</i>',
    { 时代: '初潮纪', 推荐: [{ t: '凝视' }] }
  );
  assert.ok(interp.includes('初潮纪'));
  assert.ok(interp.includes('凝视'));

  const styleRes = ctxHtml.AiChatRP.analyzeStyleCliches('他嘴角上扬，露出不容置疑的一抹弧度，指节泛白。', '微微一震');
  assert.ok(styleRes.count >= 4, `Expected >=4 cliché hits, got ${styleRes.count}`);
});

test('5th model slot rejects embedding models & memory round edit/delete/compression ratio work', () => {
  const db = createTempDb();
  const s1 = providerSvc.saveUserModelSlots(db, 1, { ui_template_model: 'text-embedding-3-small' });
  assert.equal(s1.ui_template_model, '', 'Embedding model must not be accepted in ui_template slot');
  const s2 = providerSvc.saveUserModelSlots(db, 1, { ui_template_model: 'gemini-2.5-flash' });
  assert.equal(s2.ui_template_model, 'gemini-2.5-flash');

  db.run("INSERT INTO ai_messages (id, conversation_id, branch_id, role, content, status) VALUES (1, 1, 0, 'user', 'hi', 'done')");
  db.run("INSERT INTO ai_messages (id, conversation_id, branch_id, role, content, status) VALUES (2, 1, 0, 'assistant', 'hello world', 'done')");
  const conv = { id: 1, user_id: 1, current_branch_id: 0, memory_mode: 'summary' };
  const upd = memorySvc.updateRoundMemory(db, conv, 1, '第一轮测试摘要内容');
  assert.equal(upd.summary, '第一轮测试摘要内容');
  const st = memorySvc.getMemoryStatus(db, conv);
  assert.equal(st.summariesDone, 1);
  assert.ok(Array.isArray(st.rounds) && st.rounds.length === 1);
  const del = memorySvc.deleteRoundMemory(db, conv, 1);
  assert.equal(del.deleted, true);
  assert.equal(memorySvc.getMemoryStatus(db, conv).summariesDone, 0);
  db.close();
});

test('HTTP guard: batch-export requires aichat.export (403 without, 200 with) & batch-import succeeds', async () => {
  const express = require('express');
  const { initDatabase, closeDatabase, queryOne } = require('../server/core/db/database');
  const db = await initDatabase();
  db.run("INSERT OR IGNORE INTO permissions (perm_key, perm_name, description, category) VALUES ('aichat.use', 'AI 聊天', 'AI 对话', 'ai')");
  db.run("INSERT OR IGNORE INTO permissions (perm_key, perm_name, description, category) VALUES ('aichat.export', 'AI聊天导出', '导出配置', 'ai')");
  db.run("INSERT OR IGNORE INTO users (username, password, nickname, role) VALUES ('rp_norm', 'h', 'Norm', 'user')");
  const user = queryOne(db, "SELECT id, username, nickname, role FROM users WHERE username = 'rp_norm'");
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key) VALUES (?, 'aichat.use')", [user.id]);
  db.run("INSERT INTO ai_presets (user_id, name, is_global) VALUES (?, 'PresetA', 0)", [user.id]);

  const TEST_CSRF = 'test-csrf-token';
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.db = db;
    req.session = { user, doubleSubmitToken: TEST_CSRF };
    req.cookies = { 'csrf-token': TEST_CSRF };
    res.locals.csrfToken = TEST_CSRF;
    next();
  });
  const aiChatRoutes = require('../server/features/ai-chat/ai-chat.routes');
  app.use('/', aiChatRoutes);

  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => { resolve(s); });
  });
  const port = server.address().port;
  try {
    const r403 = await fetch(`http://127.0.0.1:${port}/ai-chat/api/batch-export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': TEST_CSRF },
      body: JSON.stringify({ type: 'presets' })
    });
    assert.equal(r403.status, 403, 'Expected 403 without aichat.export');

    db.run("INSERT INTO user_permissions (user_id, perm_key) VALUES (?, 'aichat.export')", [user.id]);
    const r200 = await fetch(`http://127.0.0.1:${port}/ai-chat/api/batch-export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': TEST_CSRF },
      body: JSON.stringify({ type: 'presets' })
    });
    assert.equal(r200.status, 200, 'Expected 200 with aichat.export');
    const pack = await r200.json();
    assert.equal(pack.format, 'wangzhan-ai-pack-v1');
    assert.equal(pack.items.length, 1);
    assert.equal(pack.items[0].name, 'PresetA');

    const rImp = await fetch(`http://127.0.0.1:${port}/ai-chat/api/batch-import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': TEST_CSRF },
      body: JSON.stringify({ type: 'regex', items: [{ name: 'R1', find_regex: 'abc', replace_string: 'xyz', placement: 'display' }] })
    });
    assert.equal(rImp.status, 200);
    const impJson = await rImp.json();
    assert.equal(impJson.imported, 1);
  } finally {
    await new Promise(resolve => { server.close(resolve); });
    closeDatabase();
  }
});
