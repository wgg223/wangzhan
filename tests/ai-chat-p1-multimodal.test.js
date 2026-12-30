const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const { createTables } = require('../server/core/db/db-schema');
const { setUseNativeSql, clearStmtCache } = require('../server/core/db/db-helpers');
const tokenizer = require('../server/features/ai-chat/services/tokenizer');
const ttsSvc = require('../server/features/ai-chat/services/tts');
const roleMedia = require('../server/features/ai-chat/services/role-media');
const trSvc = require('../server/features/ai-chat/services/translate');
const stPresetSvc = require('../server/features/ai-chat/services/st-preset');
const contextProfileSvc = require('../server/features/ai-chat/services/context-profile');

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
  wrapper.run("INSERT INTO ai_roles (id, name, system_prompt, user_id) VALUES (2, 'Alice', 'hi', 1)");
  wrapper.run("INSERT INTO ai_presets (id, user_id, name) VALUES (3, 1, 'Custom')");
  return wrapper;
}

test('P1-5: exact BPE tokenizer via gpt-tokenizer matches within expected bounds', () => {
  assert.equal(tokenizer.isExactTokenizerAvailable(), true);
  const en = tokenizer.countTokens('Hello, world! This is a test of exact BPE tokenization.', 'gpt-4o');
  assert.ok(en >= 10 && en <= 18, `Unexpected token count: ${en}`);
  const zh = tokenizer.countTokens('你好世界，这是精确分词测试。', 'gpt-4o');
  assert.ok(zh >= 6 && zh <= 16, `Unexpected CJK token count: ${zh}`);
});

test('P1-1: TTS config persists safely and falls back to browser when unconfigured', async () => {
  const db = createTestDb();
  const res = await ttsSvc.synthesizeSpeech(db, 1, '你好');
  assert.equal(res.fallback, 'browser');
  const saved = ttsSvc.saveUserTtsConfig(db, 1, { driver: 'edge', endpoint: 'https://example.com', voice_id: 'zh-CN-XiaoxiaoNeural', enabled: 1 });
  assert.equal(saved.driver, 'edge');
  assert.equal(saved.enabled, 1);
});

test('P1-2: role expression sprites persist and emotion detection prefers explicit tag', () => {
  const db = createTestDb();
  const list = roleMedia.saveRoleExpression(db, 2, { emotion_key: 'happy', label: '开心', image_url: '/uploads/ai-avatars/alice-happy.png' });
  assert.equal(list.length, 1);
  assert.equal(roleMedia.detectMessageEmotion('[mood:shy] 我有点不好意思'), 'shy');
  assert.equal(roleMedia.detectMessageEmotion('她开心得笑起来了'), 'happy');
  assert.equal(roleMedia.detectMessageEmotion('普通句子'), 'neutral');
});

test('P1-3 & P1-4 & P1-6: translation table, extended sampler params, and vision capability detection', () => {
  const db = createTestDb();
  db.run("INSERT INTO ai_conversations (id, user_id, title) VALUES (1, 1, 'c')");
  db.run("INSERT INTO ai_messages (id, conversation_id, branch_id, role, content, status) VALUES (10, 1, 0, 'assistant', 'Original text', 'done')");
  trSvc.ensureTranslateTable(db);
  db.run("INSERT INTO ai_message_translations (message_id, target_lang, translated_text, model) VALUES (10, 'zh-CN', '译文', 'm')");
  assert.equal(trSvc.getMessageTranslation(db, 10).translated_text, '译文');

  const ext = stPresetSvc.savePresetSamplerExt(db, 3, { top_a: 0.15, min_p: 0.05, repetition_penalty: 1.08, seed: 7, stop: ['END'] });
  assert.equal(ext.top_a, 0.15);
  assert.equal(ext.seed, 7);

  assert.equal(contextProfileSvc.inferSupportsVision('gpt-4o', 'openai'), true);
  assert.equal(contextProfileSvc.inferSupportsVision('gemini-2.5-pro', 'gemini'), true);
  assert.equal(contextProfileSvc.inferSupportsVision('deepseek-r1', 'deepseek'), false);
});
