/**
 * 消息翻译管线（走工具/总结槽位模型，译文落入伴随表 ai_message_translations，绝不污染原文与导出）
 */
const { queryOne, saveDatabase } = require('../../../core/db/database');
const { callChatCompletion, resolveSlotModel } = require('./provider');

const ensured = new WeakSet();
function ensureTranslateTable(db) {
  if (!db || ensured.has(db)) return;
  try {
    db.run(`CREATE TABLE IF NOT EXISTS ai_message_translations (
      message_id INTEGER PRIMARY KEY,
      target_lang TEXT DEFAULT 'zh-CN',
      translated_text TEXT DEFAULT '',
      model TEXT DEFAULT '',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (message_id) REFERENCES ai_messages(id) ON DELETE CASCADE
    )`);
  } catch (e) { /* ignore */ }
  ensured.add(db);
}

const LANG_NAMES = {
  'zh-CN': '简体中文',
  'zh-TW': '繁体中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  fr: 'Français',
  de: 'Deutsch',
  es: 'Español'
};

async function translateText(db, userId, convModel, text, targetLang = 'zh-CN') {
  const src = String(text || '').trim();
  if (!src) throw Object.assign(new Error('待翻译内容为空'), { status: 400 });
  const langLabel = LANG_NAMES[targetLang] || targetLang || '简体中文';
  const modelInfo = resolveSlotModel(db, userId, 'summary', convModel || '');
  const res = await callChatCompletion(modelInfo, [
    { role: 'system', content: `你是专业文学翻译器。请将用户提供的文本自然准确地翻译为「${langLabel}」，严格保留换行、对话引号与专有名词，只输出译文，不要解释或加前后缀。` },
    { role: 'user', content: src.slice(0, 12000) }
  ], { stream: false, timeout: 45000, genParams: { temperature: 0.2, max_tokens: 4096 } });
  return { translated_text: String(res.content || '').trim(), target_lang: targetLang, model: modelInfo.model_key };
}

async function translateMessage(db, userId, conv, msg, targetLang = 'zh-CN', force = false) {
  ensureTranslateTable(db);
  if (!force) {
    const cached = queryOne(db, 'SELECT * FROM ai_message_translations WHERE message_id = ? AND target_lang = ?', [msg.id, targetLang]);
    if (cached && cached.translated_text) {
      return {
        message_id: msg.id,
        target_lang: cached.target_lang,
        translated_text: cached.translated_text,
        model: cached.model,
        cached: true
      };
    }
  }
  const out = await translateText(db, userId, conv.model, msg.content, targetLang);
  db.run(`INSERT OR REPLACE INTO ai_message_translations (message_id, target_lang, translated_text, model, updated_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`,
  [msg.id, targetLang, out.translated_text, out.model]);
  saveDatabase();
  return Object.assign({ message_id: msg.id, cached: false }, out);
}

function getMessageTranslation(db, messageId) {
  ensureTranslateTable(db);
  return queryOne(db, 'SELECT * FROM ai_message_translations WHERE message_id = ?', [messageId]) || null;
}

module.exports = {
  LANG_NAMES,
  ensureTranslateTable,
  translateText,
  translateMessage,
  getMessageTranslation
};
