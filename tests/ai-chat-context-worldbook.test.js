const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const { createTables } = require('../server/core/db/db-schema');
const { setUseNativeSql, queryOne, clearStmtCache } = require('../server/core/db/db-helpers');
const contextProfileSvc = require('../server/features/ai-chat/services/context-profile');
const worldBookAuto = require('../server/features/ai-chat/services/world-book');
const characters = require('../server/features/ai-chat/services/characters');
const contextSvc = require('../server/features/ai-chat/services/context');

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
  wrapper.run("INSERT INTO users (id, username, email, password, role) VALUES (1, 'tester', 't@example.com', 'hash', 'user')");
  wrapper.run("INSERT INTO ai_conversations (id, user_id, title, model) VALUES (1, 1, '测试会话', 'gemini-2.5-pro')");
  return wrapper;
}

test('db-schema.js has zero ALTER TABLE statements (ignoring comments)', () => {
  const schemaSrc = fs.readFileSync(path.join(__dirname, '..', 'server', 'core', 'db', 'db-schema.js'), 'utf8');
  const stripped = schemaSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  assert.equal(/ALTER\s+TABLE/i.test(stripped), false, 'db-schema.js must remain zero ALTER TABLE');
});

test('inferModelContextSpec & resolveContextProfile scale dynamically and cap safely', () => {
  const db = createTestDb();
  const conv = queryOne(db, 'SELECT * FROM ai_conversations WHERE id = 1');

  const geminiSpec = contextProfileSvc.inferModelContextSpec('gemini-2.5-pro', 'google', 16000);
  assert.equal(geminiSpec.hardLimit, 1000000);
  assert.equal(geminiSpec.supportsReasoning, true);
  assert.equal(geminiSpec.supportsSystemInChat, false);

  const claudeSpec = contextProfileSvc.inferModelContextSpec('claude-3.7-sonnet', 'anthropic', 16000);
  assert.equal(claudeSpec.hardLimit, 200000);
  assert.equal(claudeSpec.supportsSystemInChat, false);

  const deepseekSpec = contextProfileSvc.inferModelContextSpec('deepseek-r1', 'deepseek', 16000);
  assert.equal(deepseekSpec.hardLimit, 128000);
  assert.equal(deepseekSpec.supportsReasoning, true);

  const localSpec = contextProfileSvc.inferModelContextSpec('llama3-8b', 'ollama', 16000);
  assert.equal(localSpec.hardLimit, 32768);

  // 大上下文模型默认不截断（msgTokenLimit === 0）
  const pGemini = contextProfileSvc.resolveContextProfile(db, conv, { model_key: 'gemini-2.5-pro', provider: 'google', max_tokens: 8192 }, {});
  assert.equal(pGemini.msgTokenLimit, 0);
  assert.equal(pGemini.atDepthRole, 'user');
  assert.ok(pGemini.contextSize >= 64000);

  // 会话覆写超配时严格安全封顶于 hardLimit - reservedOutput
  db.run("INSERT INTO ai_models (id, name, model_key, provider, max_tokens, user_id) VALUES (9, 'Mini', 'custom-8k', 'openai', 2048, 1)");
  contextProfileSvc.saveModelProfile(db, 9, { context_window: 8000, max_output_tokens: 2000 });
  contextProfileSvc.saveConvPresetState(db, 1, {
    preset_key: 'auto',
    context_override: { budget_mode: 'fixed', context_window: 999999, reasoning_effort: 'high' }
  });
  const pCapped = contextProfileSvc.resolveContextProfile(db, conv, { id: 9, model_key: 'custom-8k', provider: 'openai', max_tokens: 2048 }, {});
  assert.equal(pCapped.cappedByModel, true);
  assert.equal(pCapped.contextSize, 8000 - Math.min(2000, Math.floor(8000 * 0.25)));
  assert.ok(pCapped.msgTokenLimit > 0, 'small context model should apply msg truncation');
});

test('large lorebook guardrail stops 848-entry false-positive autoSecondary explosion', () => {
  const entries = [];
  for (let i = 0; i < 848; i++) {
    entries.push({
      id: `e_${i}`,
      name: i < 8 ? `S0${i + 1}｜常驻｜核心法则` : `A-${i}｜词条`,
      key: i < 8 ? '' : `触发词${i}`,
      content: i < 8 ? '世界观总纲，所有角色遵循此法则。' : `这是关于「神域${i}」与「法则${i}」的局部世界设定，属于本世界的某一段历史。`,
      constant: i < 8 ? 1 : 0,
      selective: 0,
      position: i < 8 ? 'system_top' : 'in_chat',
      depth: 2,
      sort_order: i,
      enabled: 1
    });
  }
  const res = worldBookAuto.enhanceEntries(entries);
  assert.equal(res.guardedLargeBook, true);
  assert.equal(res.autoSecondaryCount, 0, 'large lorebook must not inject auto secondary keys');
  assert.equal(res.autoConstantCount, 0, 'conservative autoConstant must not promote conditional entries with keys');
});

test('worldbook regex keys, per-entry scan_depth, two-stage constant priority, and depth=0 placement', () => {
  const entries = [
    { id: 1, name: 'RegexEntry', key: '/dragon\\s+(fire|ice)/i', use_regex: 1, content: 'REGEX_HIT_BODY', constant: 0, position: 'global_note', sort_order: 10, enabled: 1 },
    { id: 2, name: 'ShortDepth', key: 'ancient_key', scan_depth: 1, content: 'SHORT_DEPTH_BODY', constant: 0, position: 'before_char', sort_order: 20, enabled: 1 },
    { id: 3, name: 'ConstantRule', key: 'const', content: 'CONST_RULE_BODY', constant: 1, position: 'system_top', sort_order: 999, enabled: 1 },
    { id: 4, name: 'LowPriorityEarly', key: 'early_word', content: 'X'.repeat(500), constant: 0, position: 'before_char', sort_order: 1, enabled: 1 }
  ];

  // 预算有限时 constant 必须优先于低 order 普通触发词
  const scan = contextSvc.scanWorldBook(entries, 'dragon fire appears', [
    { role: 'user', content: 'ancient_key early_word' },
    { role: 'assistant', content: 'ok' }
  ], { scanDepth: 6, budgetTokens: 60, details: true });

  assert.ok(scan.byPosition.system_top && scan.byPosition.system_top.some(e => e.id === 3), 'constant entry wins budget');
  assert.ok(scan.byPosition.global_note && scan.byPosition.global_note.some(e => e.id === 1), 'regex key matches');
  assert.ok(!scan.details.find(d => d.id === 2).activated, 'per-entry scan_depth=1 ignores older message');

  // normalizeWorldBook 支持 ST 数字位置与 round-trip 导出
  const norm = characters.normalizeWorldBook({
    name: 'TestBook',
    entries: [{ uid: 42, keys: ['alpha'], comment: 'Note', content: 'hi', position: 2, use_regex: true, scan_depth: 3, use_probability: false }]
  });
  assert.equal(norm.entries[0].position, 'global_note');
  assert.equal(norm.entries[0].use_regex, 1);
  assert.equal(norm.entries[0].scan_depth, 3);
  assert.equal(norm.entries[0].use_probability, 0);

  // buildContext: 验证 depth=0 严格位于末尾，不再被塞到顶部；user_top / assistant_top 位置精准
  const db = createTestDb();
  const wb = JSON.stringify({
    name: 'LiveBook',
    entries: [
      { uid: 'd0', comment: 'TailRule', keys: ['测试'], content: 'DEPTH_ZERO_TAIL', position: 'in_chat', depth: 0, constant: 1, order: 1 },
      { uid: 'ut', comment: 'UserPre', keys: ['测试'], content: 'USER_TOP_HERE', position: 'user_top', constant: 1, order: 2 },
      { uid: 'at', comment: 'AsstPre', keys: ['测试'], content: 'ASST_TOP_HERE', position: 'assistant_top', constant: 1, order: 3 },
      { uid: 'gn', comment: 'GlobNote', keys: ['测试'], content: 'GLOBAL_NOTE_HERE', position: 'global_note', constant: 1, order: 4 }
    ]
  });
  db.run("INSERT INTO ai_roles (id, name, system_prompt, world_book, user_id) VALUES (5, 'LiveRole', 'sys', ?, 1)", [wb]);
  db.run('UPDATE ai_conversations SET role_id = 5 WHERE id = 1');
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, status) VALUES (1, 0, 'user', 'hello', 'done')");
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, status) VALUES (1, 0, 'assistant', 'world', 'done')");

  const conv = queryOne(db, 'SELECT * FROM ai_conversations WHERE id = 1');
  const detailed = contextSvc.buildContextDetailed(db, conv, '测试一下', { modelInfo: { model_key: 'claude-3.7-sonnet', provider: 'anthropic', max_tokens: 4096 } });
  const msgs = detailed.messages;
  assert.ok(msgs[0].content.includes('GLOBAL_NOTE_HERE'), 'global_note injected in system; got=' + msgs[0].content + ' stats=' + JSON.stringify(detailed.worldBookStats));
  const lastMsg = msgs[msgs.length - 1];
  assert.ok(lastMsg.content.includes('DEPTH_ZERO_TAIL'), 'depth=0 MUST be at very end');
  assert.equal(lastMsg.role, 'user', 'claude at_depth role defaults to user');
  assert.ok(msgs.some(m => m.role === 'user' && String(m.content).includes('USER_TOP_HERE') && String(m.content).includes('测试一下')), 'user_top prepended to latest user msg');
  assert.ok(msgs.some(m => m.role === 'assistant' && String(m.content).includes('ASST_TOP_HERE') && String(m.content).includes('world')), 'assistant_top prepended to latest assistant msg');

  // 覆盖表可单独停用角色卡实时条目
  db.run("INSERT INTO ai_conv_wb_overrides (conversation_id, role_id, entry_uid, enabled) VALUES (1, 5, 'gn', 0)");
  const detailedAfterOff = contextSvc.buildContextDetailed(db, conv, '测试一下', { modelInfo: { model_key: 'claude-3.7-sonnet', provider: 'anthropic', max_tokens: 4096 } });
  assert.equal(detailedAfterOff.messages[0].content.includes('GLOBAL_NOTE_HERE'), false, 'override disables live role worldbook entry');

  // inspectWorldBook 返回匹配楼层与完整 profile
  const diag = contextSvc.inspectWorldBook(db, conv, '测试一下', { modelInfo: { model_key: 'claude-3.7-sonnet', provider: 'anthropic', max_tokens: 4096 } });
  assert.equal(diag.roleCount, 3);
  assert.ok(diag.contextProfile.contextSize > 16000);
});
