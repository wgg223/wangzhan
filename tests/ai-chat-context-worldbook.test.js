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

test('RP-Hub parity: deep noise cleaning, consecutive role merging (multimodal-safe), protected budget trimming, and large context defaults', () => {
  // 1) cleanHistoryMessageForContext 同时剥离 think/thinking/cot/[M12]/ui_template_updates/ui_state
  const dirty = [
    '<think>内部思考</think>',
    '<thinking>第二段思考</thinking>',
    '<cot>推理草稿</cot>',
    '正式正文[M12]继续推进。[M3]',
    '<ui_template_updates>{"hp":99}</ui_template_updates>',
    '<ui_state>{"day":2}</ui_state>',
    '尾段保留内容'
  ].join('\n');
  const cleaned = contextSvc.cleanHistoryMessageForContext(dirty);
  assert.ok(!cleaned.includes('内部思考') && !cleaned.includes('第二段思考') && !cleaned.includes('推理草稿'));
  assert.ok(!cleaned.includes('[M12]') && !cleaned.includes('[M3]'));
  assert.ok(!cleaned.includes('ui_template_updates') && !cleaned.includes('ui_state'));
  assert.ok(cleaned.includes('正式正文') && cleaned.includes('尾段保留内容'));

  // 2) mergeConsecutiveRoleMessages 合并相邻同角色、保留 _worldInfoEntries、遵守 _preventContextMerge、兼容多模态数组
  const wiA = { id: 1, name: 'A' };
  const wiB = { id: 2, name: 'B' };
  const merged = contextSvc.mergeConsecutiveRoleMessages([
    { role: 'system', content: 'SYS' },
    { role: 'user', content: 'U1', _floor: 1, _worldInfoEntries: [wiA] },
    { role: 'user', content: [{ type: 'text', text: 'U2' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } }], _floor: 2, _worldInfoEntries: [wiB] },
    { role: 'assistant', content: 'A1', _floor: 3, _preventContextMerge: true },
    { role: 'assistant', content: 'A2', _floor: 4 }
  ]);
  assert.equal(merged.length, 4);
  assert.equal(merged[1].role, 'user');
  assert.ok(Array.isArray(merged[1].content));
  assert.equal(merged[1].content[0].text, 'U1\n\nU2');
  assert.equal(merged[1].content[1].type, 'image_url');
  assert.equal(merged[1]._worldInfoEntries.length, 2);
  assert.equal(merged[2].content, 'A1');
  assert.equal(merged[3].content, 'A2');

  // 3) trimMessagesToBudget 优先裁剪普通历史，完整保留受保护的开场白与 @Depth 注入消息
  const longHistory = '这是一段很长的普通对话历史。'.repeat(80);
  const trimmed = contextSvc.trimMessagesToBudget([
    { role: 'system', content: 'SYS' },
    { role: 'assistant', content: 'OPENING_PROTECTED', _protected: true },
    { role: 'user', content: longHistory },
    { role: 'assistant', content: longHistory },
    { role: 'user', content: 'AT_DEPTH_PROTECTED', _protected: true },
    { role: 'user', content: 'CURRENT_INPUT' }
  ], 180);
  assert.ok(trimmed.some(m => m.content === 'OPENING_PROTECTED'), 'protected opening survives');
  assert.ok(trimmed.some(m => m.content === 'AT_DEPTH_PROTECTED'), 'protected @depth survives');
  assert.equal(trimmed[0].content, 'SYS');
  assert.equal(trimmed[trimmed.length - 1].content, 'CURRENT_INPUT');

  // 4) 大模型默认工作窗口充分释放且不产生连续同角色消息（含开场白双保险）
  const db = createTestDb();
  db.run("INSERT INTO ai_roles (id, name, system_prompt, greeting, user_id) VALUES (6, 'OpeningRole', 'sys', '欢迎来到起点', 1)");
  db.run('UPDATE ai_conversations SET role_id = 6 WHERE id = 1');
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, status) VALUES (1, 0, 'user', '第一句', 'done')");
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, status) VALUES (1, 0, 'user', '第二句连续', 'done')");
  const conv = queryOne(db, 'SELECT * FROM ai_conversations WHERE id = 1');
  const detailed = contextSvc.buildContextDetailed(db, conv, '第三句', {
    modelInfo: { model_key: 'gemini-2.5-pro', provider: 'google', max_tokens: 4096 }
  });
  assert.ok(detailed.contextProfile.contextSize >= 200000, 'gemini working window expanded');
  assert.ok(detailed.messages.some(m => m.role === 'assistant' && String(m.content).includes('欢迎来到起点')), 'opening greeting fallback injected');
  for (let i = 1; i < detailed.messages.length; i++) {
    const prevRole = detailed.messages[i - 1].role;
    const curRole = detailed.messages[i].role;
    if (prevRole === 'user' || prevRole === 'assistant') {
      assert.notEqual(curRole, prevRole, 'no consecutive same-role messages after merge');
    }
  }
});
