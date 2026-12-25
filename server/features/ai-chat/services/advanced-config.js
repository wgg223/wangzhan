/**
 * 会话高级功能配置读写（伴生表 ai_conv_advanced_config，零 ALTER TABLE）
 */
const { queryOne, saveDatabase } = require('../../../core/db/database');

const DEFAULT_ENABLED_TOOLS = ['search_chat_history', 'random_draw', 'web_search', 'read_webpage'];
const VALID_TOOLS_MODES = ['off', 'auto', 'required'];

function ensureAdvancedConfigTable(db) {
  if (!db) return;
  db.run(`CREATE TABLE IF NOT EXISTS ai_conv_advanced_config (
    conversation_id INTEGER PRIMARY KEY,
    auto_illust_enabled INTEGER DEFAULT 0,
    auto_illust_count INTEGER DEFAULT 2,
    auto_illust_style TEXT DEFAULT 'anime',
    ui_template_enabled INTEGER DEFAULT 0,
    ui_template_ids TEXT DEFAULT '[]',
    tools_mode TEXT DEFAULT 'off',
    enabled_tools TEXT DEFAULT '["search_chat_history","random_draw","web_search","read_webpage"]',
    reply_tool_compat INTEGER DEFAULT 0,
    memory_citation_enabled INTEGER DEFAULT 1,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
  )`);
}

function parseJsonArray(raw, fallback) {
  if (Array.isArray(raw)) return raw;
  try {
    const arr = JSON.parse(String(raw || '[]'));
    return Array.isArray(arr) ? arr : fallback;
  } catch (e) {
    return fallback;
  }
}

function getConvAdvancedConfig(db, convId) {
  const defaults = {
    conversation_id: convId,
    auto_illust_enabled: 0,
    auto_illust_count: 2,
    auto_illust_style: 'anime',
    ui_template_enabled: 0,
    ui_template_ids: [],
    tools_mode: 'off',
    enabled_tools: DEFAULT_ENABLED_TOOLS.slice(),
    reply_tool_compat: 0,
    memory_citation_enabled: 1
  };
  if (!db || !convId) return defaults;
  try {
    ensureAdvancedConfigTable(db);
    const row = queryOne(db, 'SELECT * FROM ai_conv_advanced_config WHERE conversation_id = ?', [convId]);
    if (!row) return defaults;
    return {
      conversation_id: convId,
      auto_illust_enabled: row.auto_illust_enabled ? 1 : 0,
      auto_illust_count: Math.min(Math.max(parseInt(row.auto_illust_count, 10) || 2, 1), 3),
      auto_illust_style: String(row.auto_illust_style || 'anime'),
      ui_template_enabled: row.ui_template_enabled ? 1 : 0,
      ui_template_ids: parseJsonArray(row.ui_template_ids, []),
      tools_mode: VALID_TOOLS_MODES.includes(row.tools_mode) ? row.tools_mode : 'off',
      enabled_tools: parseJsonArray(row.enabled_tools, DEFAULT_ENABLED_TOOLS.slice()),
      reply_tool_compat: row.reply_tool_compat ? 1 : 0,
      memory_citation_enabled: row.memory_citation_enabled === 0 ? 0 : 1
    };
  } catch (e) {
    return defaults;
  }
}

function saveConvAdvancedConfig(db, convId, patch = {}) {
  const cur = getConvAdvancedConfig(db, convId);
  const next = {
    auto_illust_enabled: patch.auto_illust_enabled !== undefined ? (patch.auto_illust_enabled ? 1 : 0) : cur.auto_illust_enabled,
    auto_illust_count: patch.auto_illust_count !== undefined
      ? Math.min(Math.max(parseInt(patch.auto_illust_count, 10) || 2, 1), 3)
      : cur.auto_illust_count,
    auto_illust_style: patch.auto_illust_style !== undefined ? String(patch.auto_illust_style || 'anime').slice(0, 40) : cur.auto_illust_style,
    ui_template_enabled: patch.ui_template_enabled !== undefined ? (patch.ui_template_enabled ? 1 : 0) : cur.ui_template_enabled,
    ui_template_ids: patch.ui_template_ids !== undefined
      ? parseJsonArray(patch.ui_template_ids, []).map(v => String(v).trim()).filter(Boolean).slice(0, 6)
      : cur.ui_template_ids,
    tools_mode: patch.tools_mode !== undefined && VALID_TOOLS_MODES.includes(patch.tools_mode) ? patch.tools_mode : cur.tools_mode,
    enabled_tools: patch.enabled_tools !== undefined
      ? parseJsonArray(patch.enabled_tools, []).map(v => String(v).trim()).filter(v => DEFAULT_ENABLED_TOOLS.includes(v))
      : cur.enabled_tools,
    reply_tool_compat: patch.reply_tool_compat !== undefined ? (patch.reply_tool_compat ? 1 : 0) : cur.reply_tool_compat,
    memory_citation_enabled: patch.memory_citation_enabled !== undefined ? (patch.memory_citation_enabled ? 1 : 0) : cur.memory_citation_enabled
  };

  ensureAdvancedConfigTable(db);
  const exist = queryOne(db, 'SELECT conversation_id FROM ai_conv_advanced_config WHERE conversation_id = ?', [convId]);
  if (exist) {
    db.run(`UPDATE ai_conv_advanced_config SET auto_illust_enabled = ?, auto_illust_count = ?, auto_illust_style = ?,
      ui_template_enabled = ?, ui_template_ids = ?, tools_mode = ?, enabled_tools = ?,
      reply_tool_compat = ?, memory_citation_enabled = ?, updated_at = CURRENT_TIMESTAMP WHERE conversation_id = ?`,
    [next.auto_illust_enabled, next.auto_illust_count, next.auto_illust_style, next.ui_template_enabled,
      JSON.stringify(next.ui_template_ids), next.tools_mode, JSON.stringify(next.enabled_tools),
      next.reply_tool_compat, next.memory_citation_enabled, convId]);
  } else {
    db.run(`INSERT INTO ai_conv_advanced_config (conversation_id, auto_illust_enabled, auto_illust_count, auto_illust_style,
      ui_template_enabled, ui_template_ids, tools_mode, enabled_tools, reply_tool_compat, memory_citation_enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [convId, next.auto_illust_enabled, next.auto_illust_count, next.auto_illust_style, next.ui_template_enabled,
      JSON.stringify(next.ui_template_ids), next.tools_mode, JSON.stringify(next.enabled_tools),
      next.reply_tool_compat, next.memory_citation_enabled]);
  }
  saveDatabase();
  return getConvAdvancedConfig(db, convId);
}

module.exports = {
  DEFAULT_ENABLED_TOOLS,
  VALID_TOOLS_MODES,
  getConvAdvancedConfig,
  saveConvAdvancedConfig
};
