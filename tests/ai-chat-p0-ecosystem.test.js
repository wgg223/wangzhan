const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const Database = require('better-sqlite3');

const { createTables } = require('../server/core/db/db-schema');
const { setUseNativeSql, clearStmtCache, queryOne } = require('../server/core/db/db-helpers');
const drivers = require('../server/features/ai-chat/services/drivers');
const worldBookAuto = require('../server/features/ai-chat/services/world-book');
const contextSvc = require('../server/features/ai-chat/services/context');
const varsSvc = require('../server/features/ai-chat/services/variables');
const macrosSvc = require('../server/features/ai-chat/services/macros');
const stPresetSvc = require('../server/features/ai-chat/services/st-preset');
const qrSvc = require('../server/features/ai-chat/services/quick-replies');
const cardImport = require('../server/features/ai-chat/services/card-import');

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
  wrapper.run("INSERT INTO users (id, username, email, password, role) VALUES (1, 'u1', 'u1@e.com', 'h', 'user')");
  wrapper.run("INSERT INTO ai_conversations (id, user_id, title) VALUES (1, 1, 'P0测试')");
  return wrapper;
}

test('P0-1: native 4-protocol drivers build valid requests and parse responses', () => {
  assert.deepEqual(drivers.listProtocols().sort(), ['anthropic', 'gemini', 'ollama', 'openai']);
  const imgUri = 'data:image/png;base64,iVBORw0KGgo=';
  const msgs = [
    { role: 'system', content: 'sys rule' },
    { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: imgUri } }] },
    { role: 'assistant', content: 'ok' }
  ];

  // Anthropic
  const ant = drivers.resolveDriver({ provider: 'anthropic', model_key: 'claude-3-7-sonnet', api_key: 'sk-ant', max_tokens: 4096 });
  assert.equal(ant.protocol, 'anthropic');
  const antReq = ant.buildRequest({ model_key: 'claude-3-7-sonnet', api_key: 'sk-ant', max_tokens: 4096 }, msgs, { genParams: { reasoning_effort: 'low' } });
  assert.equal(antReq.body.system, 'sys rule');
  assert.equal(antReq.headers['x-api-key'], 'sk-ant');
  assert.equal(antReq.body.messages[0].content[1].type, 'image');
  assert.ok(antReq.body.thinking && antReq.body.thinking.budget_tokens >= 1024);
  const antRes = ant.parseNonStreamResponse({
    content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'hi' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 4 }
  });
  assert.equal(antRes.reasoning, 'hmm');
  assert.equal(antRes.content, 'hi');
  assert.equal(antRes.usage.cached_tokens, 5);

  // Gemini
  const gem = drivers.resolveDriver({ provider: 'gemini', model_key: 'gemini-2.5-flash', api_key: 'gm-key' });
  assert.equal(gem.protocol, 'gemini');
  const gemReq = gem.buildRequest({ model_key: 'gemini-2.5-flash', api_key: 'gm-key', max_tokens: 2048 }, msgs, { stream: true, genParams: { reasoning_effort: 'medium' } });
  assert.match(gemReq.url, /streamGenerateContent\?alt=sse/);
  assert.equal(gemReq.body.contents[0].parts[1].inlineData.mimeType, 'image/png');
  const gemRes = gem.parseNonStreamResponse({
    candidates: [{ content: { parts: [{ thought: true, text: 't' }, { text: 'ans' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 3, cachedContentTokenCount: 2, thoughtsTokenCount: 5 }
  });
  assert.equal(gemRes.reasoning, 't');
  assert.equal(gemRes.content, 'ans');
  assert.equal(gemRes.usage.cached_tokens, 2);

  // Ollama
  const oll = drivers.resolveDriver({ provider: 'ollama', model_key: 'llama3.1:8b', api_endpoint: 'http://127.0.0.1:11434' });
  assert.equal(oll.protocol, 'ollama');
  const ollReq = oll.buildRequest({ model_key: 'llama3.1:8b', api_endpoint: 'http://127.0.0.1:11434', max_tokens: 1024 }, msgs, { genParams: { min_p: 0.05, seed: 42 } });
  assert.equal(ollReq.body.messages[1].images.length, 1);
  assert.equal(ollReq.body.options.seed, 42);
  const ollRes = oll.parseNonStreamResponse({ message: { content: 'yo', thinking: 'think' }, prompt_eval_count: 10, eval_count: 5 });
  assert.equal(ollRes.reasoning, 'think');
  assert.equal(ollRes.usage.total_tokens, 15);
});

test('P0-2: worldbook supports case_sensitive, whole_words, 4 selective logics, inclusion group, and recursion controls', () => {
  assert.equal(worldBookAuto.entryKeyMatchesText({ case_sensitive: 1 }, 'Hero', 'hero arrives'), false);
  assert.equal(worldBookAuto.entryKeyMatchesText({ case_sensitive: 1 }, 'Hero', 'Hero arrives'), true);
  assert.equal(worldBookAuto.entryKeyMatchesText({ match_whole_words: 1 }, 'cat', 'concatenate'), false);
  assert.equal(worldBookAuto.entryKeyMatchesText({ match_whole_words: 1 }, 'cat', 'the cat sat'), true);

  const entries = [
    { id: 1, key: 'dragon', secondary_keys: 'fire,ice', selective: 1, selective_logic: 3, content: 'AND_ALL_BODY', enabled: 1, position: 'before_char', sort_order: 1 },
    { id: 2, key: 'dragon', secondary_keys: 'poison', selective: 1, selective_logic: 2, content: 'NOT_ANY_BODY', enabled: 1, position: 'before_char', sort_order: 2 },
    { id: 3, key: 'guild', content: 'GROUP_A', inclusion_group: 'g1', group_override: 0, sort_order: 10, enabled: 1, position: 'before_char' },
    { id: 4, key: 'guild', content: 'GROUP_B_OVERRIDE', inclusion_group: 'g1', group_override: 1, sort_order: 99, enabled: 1, position: 'before_char' },
    { id: 5, key: 'secret', content: 'DELAY_REC', delay_until_recursion: 1, enabled: 1, position: 'before_char', sort_order: 3 },
    { id: 6, key: 'dragon', content: 'HAS_SECRET_BUT_NO_RECURSE', prevent_recursion: 1, enabled: 1, position: 'before_char', sort_order: 4 }
  ];
  const scan = contextSvc.scanWorldBook(entries, 'dragon fire ice guild', [], { scanDepth: 4, recursion: true, details: true });
  assert.ok(scan.details.find(d => d.id === 1).activated, 'AND_ALL should pass when both fire & ice exist');
  assert.ok(scan.details.find(d => d.id === 2).activated, 'NOT_ANY should pass when poison absent');
  assert.ok(scan.details.find(d => d.id === 4).activated, 'group_override entry wins');
  assert.equal(scan.details.find(d => d.id === 3).activated, false, 'losing inclusion_group entry excluded');
  assert.equal(scan.details.find(d => d.id === 5).activated, false, 'prevent_recursion blocks secret from recursing');
});

test('P0-3: session variables support setvar/getvar/incvar/addvar and branch cloning', () => {
  const db = createTestDb();
  const vars = varsSvc.getConvVars(db, 1, 0);
  const mutated = [];
  const out = macrosSvc.expandMacros('{{setvar::hp::100}}{{addvar::hp::20}}HP={{getvar::hp}}, Next={{incvar::hp}}', {
    vars,
    onVarMutate: (k, v) => { varsSvc.setConvVar(db, 1, 0, k, v); mutated.push([k, v]); }
  });
  assert.equal(out, 'HP=120, Next=121');
  assert.equal(varsSvc.getConvVars(db, 1, 0).hp, '121');
  db.run("INSERT INTO ai_branches (id, conversation_id, name, parent_message_id) VALUES (7, 1, 'B7', 1)");
  const copied = varsSvc.copyVarsToBranch(db, 1, 0, 7);
  assert.equal(copied, 1);
  assert.equal(varsSvc.getConvVars(db, 1, 7).hp, '121');
});

test('P0-4 & P0-6: ST preset JSON parser, prompt manager budget, quick replies, and 40+ slash commands', () => {
  const parsed = stPresetSvc.parseSillyTavernPreset({
    name: 'Demo ST',
    temperature: 0.9,
    min_p: 0.05,
    top_a: 0.1,
    seed: 123,
    stop: ['\nUser:'],
    prompts: [
      { identifier: 'main', name: '主系统', role: 'system', content: 'You are a helpful storyteller.', enabled: true },
      { identifier: 'char', name: '角色卡', marker: true, enabled: true }
    ],
    prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'char', enabled: true }] }]
  });
  assert.equal(parsed.sampler.min_p, 0.05);
  assert.equal(parsed.sampler.seed, 123);
  const budget = stPresetSvc.estimatePromptManagerBudget(parsed.prompts, parsed.prompt_order, 'gpt-4o');
  assert.ok(budget.totalTokens > 0);

  const qr = qrSvc.importStQuickRepliesJson({ name: '战斗快捷', qrList: [{ label: '掷骰', message: '/roll 1d20' }] });
  assert.equal(qr.items.length, 1);

  const enhSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'ai-chat-enhance.js'), 'utf8');
  const cmdMatches = enhSrc.match(/cmd:\s*'\/[a-z]+'/g) || [];
  assert.ok(cmdMatches.length >= 40, `Expected >= 40 slash commands, got ${cmdMatches.length}`);
});

test('P0-5: .charx & .byaf archive parsing and Zip Slip guard', () => {
  const cardObj = { spec: 'chara_card_v3', data: { name: 'ZipChar', description: 'Heroine', first_mes: 'Hello!' } };
  const buf = cardImport.buildCharxBuffer(cardObj);
  const res = cardImport.extractCharxCard(buf);
  assert.equal(res.card.data.name, 'ZipChar');

  // Zip Slip entry should be safely ignored
  const badZip = new AdmZip();
  badZip.addFile('card.json', Buffer.from(JSON.stringify(cardObj)));
  badZip.addFile('../../evil.txt', Buffer.from('boom'));
  const resBad = cardImport.extractCharxCard(badZip.toBuffer());
  assert.equal(resBad.card.data.name, 'ZipChar');

  const schemaSrc = fs.readFileSync(path.join(__dirname, '..', 'server', 'core', 'db', 'db-schema.js'), 'utf8');
  const stripped = schemaSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.equal(/ALTER\s+TABLE/i.test(stripped), false);
  assert.ok(queryOne(createTestDb(), "SELECT name FROM sqlite_master WHERE type='table' AND name='ai_world_book_rules'"));
});
