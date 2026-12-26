/**
 * SillyTavern 预设 JSON 解析与逐条预算 PromptManager 服务
 */
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');
const { countTokens } = require('./tokenizer');

const ensured = new WeakSet();
function ensureStPresetTables(db) {
  if (!db || ensured.has(db)) return;
  try {
    db.run(`CREATE TABLE IF NOT EXISTS ai_st_presets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      name TEXT NOT NULL,
      prompts_json TEXT DEFAULT '[]',
      prompt_order_json TEXT DEFAULT '[]',
      sampler_json TEXT DEFAULT '{}',
      is_global INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS ai_preset_sampler_ext (
      preset_id INTEGER PRIMARY KEY,
      top_a REAL DEFAULT 0,
      min_p REAL DEFAULT 0,
      repetition_penalty REAL DEFAULT 1.0,
      seed INTEGER,
      stop_json TEXT DEFAULT '[]',
      sampler_order_json TEXT DEFAULT '[]',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (preset_id) REFERENCES ai_presets(id) ON DELETE CASCADE
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS ai_conv_sampler_ext (
      conversation_id INTEGER PRIMARY KEY,
      top_a REAL DEFAULT 0,
      min_p REAL DEFAULT 0,
      repetition_penalty REAL DEFAULT 1.0,
      seed INTEGER,
      stop_json TEXT DEFAULT '[]',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
    )`);
  } catch (e) { /* ignore */ }
  ensured.add(db);
}

/**
 * 解析 SillyTavern Chat Completion Preset JSON（无损提取 prompts / prompt_order / 扩展采样参数）
 */
function parseSillyTavernPreset(raw, fallbackName = '导入的 ST 预设') {
  const src = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!src || typeof src !== 'object') throw new Error('无效的 ST 预设 JSON');
  const rawPrompts = Array.isArray(src.prompts) ? src.prompts : [];
  const prompts = rawPrompts.slice(0, 100).map((p, idx) => ({
    identifier: String(p.identifier || ('p_' + idx)).slice(0, 80),
    name: String(p.name || p.identifier || ('条目 ' + (idx + 1))).slice(0, 100),
    role: ['system', 'user', 'assistant'].includes(p.role) ? p.role : 'system',
    content: String(p.content || '').slice(0, 32000),
    enabled: p.enabled !== false,
    marker: Boolean(p.marker),
    injection_position: parseInt(p.injection_position, 10) || 0,
    injection_depth: Math.max(0, parseInt(p.injection_depth, 10) || 4),
    token_budget: Math.max(0, parseInt(p.token_budget, 10) || 0)
  }));

  // prompt_order 兼容 ST [{ character_id: 100001, order: [{ identifier, enabled }] }] 与扁平数组
  let orderList = [];
  if (Array.isArray(src.prompt_order)) {
    const firstObj = src.prompt_order.find(x => x && Array.isArray(x.order) && (x.character_id === 100001 || x.character_id === 100000)) ||
      src.prompt_order.find(x => x && Array.isArray(x.order));
    if (firstObj) {
      orderList = firstObj.order.map(o => ({ identifier: String(o.identifier || ''), enabled: o.enabled !== false })).filter(o => o.identifier);
    } else {
      orderList = src.prompt_order
        .filter(o => o && typeof o === 'object' && o.identifier)
        .map(o => ({ identifier: String(o.identifier), enabled: o.enabled !== false }));
    }
  }
  if (!orderList.length) {
    orderList = prompts.map(p => ({ identifier: p.identifier, enabled: p.enabled }));
  }

  const sampler = {};
  if (src.temperature != null) sampler.temperature = Number(src.temperature);
  if (src.top_p != null) sampler.top_p = Number(src.top_p);
  if (src.top_k != null) sampler.top_k = parseInt(src.top_k, 10) || 0;
  if (src.top_a != null) sampler.top_a = Number(src.top_a);
  if (src.min_p != null) sampler.min_p = Number(src.min_p);
  if (src.repetition_penalty != null) sampler.repetition_penalty = Number(src.repetition_penalty);
  if (src.frequency_penalty != null) sampler.frequency_penalty = Number(src.frequency_penalty);
  if (src.presence_penalty != null) sampler.presence_penalty = Number(src.presence_penalty);
  if (src.openai_max_tokens != null) sampler.max_tokens = parseInt(src.openai_max_tokens, 10) || 0;
  if (src.openai_max_context != null) sampler.context_window = parseInt(src.openai_max_context, 10) || 0;
  if (Number.isInteger(src.seed) && src.seed >= 0) sampler.seed = src.seed;
  if (Array.isArray(src.stop)) sampler.stop = src.stop.map(String).slice(0, 8);
  if (Array.isArray(src.samplers_order || src.sampler_order)) sampler.sampler_order = src.samplers_order || src.sampler_order;

  return {
    name: String(src.name || fallbackName).trim().slice(0, 100) || fallbackName,
    prompts,
    prompt_order: orderList,
    sampler
  };
}

function estimatePromptManagerBudget(prompts, promptOrder, modelKey) {
  const byId = new Map((Array.isArray(prompts) ? prompts : []).map(p => [p.identifier, p]));
  const order = Array.isArray(promptOrder) && promptOrder.length
    ? promptOrder
    : (Array.isArray(prompts) ? prompts.map(p => ({ identifier: p.identifier, enabled: p.enabled })) : []);
  let totalTokens = 0;
  const items = order.map(o => {
    const p = byId.get(o.identifier);
    if (!p) return null;
    const enabled = o.enabled !== false && p.enabled !== false;
    const tokens = p.marker ? 0 : countTokens(p.content || '', modelKey);
    const effective = (p.token_budget > 0 && tokens > p.token_budget) ? p.token_budget : tokens;
    if (enabled) totalTokens += effective;
    return {
      identifier: p.identifier,
      name: p.name,
      role: p.role,
      marker: p.marker,
      enabled,
      tokens,
      token_budget: p.token_budget || 0,
      effective_tokens: enabled ? effective : 0
    };
  }).filter(Boolean);
  return { totalTokens, items };
}

function listStPresets(db, userId) {
  ensureStPresetTables(db);
  return queryAll(db, 'SELECT * FROM ai_st_presets WHERE is_global = 1 OR user_id = ? ORDER BY is_global DESC, id DESC', [userId || 0])
    .map(hydratePresetRow);
}

function hydratePresetRow(r) {
  if (!r) return null;
  let prompts = [], prompt_order = [], sampler = {};
  try { prompts = JSON.parse(r.prompts_json || '[]'); } catch (e) { /* ignore */ }
  try { prompt_order = JSON.parse(r.prompt_order_json || '[]'); } catch (e) { /* ignore */ }
  try { sampler = JSON.parse(r.sampler_json || '{}'); } catch (e) { /* ignore */ }
  return { id: r.id, user_id: r.user_id, name: r.name, prompts, prompt_order, sampler, is_global: r.is_global ? 1 : 0, updated_at: r.updated_at };
}

function saveStPreset(db, userId, payload = {}) {
  ensureStPresetTables(db);
  const id = parseInt(payload.id, 10) || 0;
  const name = String(payload.name || '').trim().slice(0, 100);
  if (!name) throw Object.assign(new Error('预设名称不能为空'), { status: 400 });
  const prompts = Array.isArray(payload.prompts) ? payload.prompts : [];
  const promptOrder = Array.isArray(payload.prompt_order) ? payload.prompt_order : [];
  const sampler = payload.sampler && typeof payload.sampler === 'object' ? payload.sampler : {};
  if (id) {
    const exist = queryOne(db, 'SELECT id FROM ai_st_presets WHERE id = ? AND user_id = ?', [id, userId]);
    if (!exist) throw Object.assign(new Error('预设不存在或无权修改'), { status: 404 });
    db.run('UPDATE ai_st_presets SET name = ?, prompts_json = ?, prompt_order_json = ?, sampler_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [name, JSON.stringify(prompts), JSON.stringify(promptOrder), JSON.stringify(sampler), id]);
    saveDatabase();
    return hydratePresetRow(queryOne(db, 'SELECT * FROM ai_st_presets WHERE id = ?', [id]));
  }
  db.run('INSERT INTO ai_st_presets (user_id, name, prompts_json, prompt_order_json, sampler_json, is_global) VALUES (?, ?, ?, ?, ?, 0)',
    [userId, name, JSON.stringify(prompts), JSON.stringify(promptOrder), JSON.stringify(sampler)]);
  const ins = queryOne(db, 'SELECT * FROM ai_st_presets WHERE id = last_insert_rowid()');
  saveDatabase();
  return hydratePresetRow(ins);
}

function deleteStPreset(db, userId, id) {
  ensureStPresetTables(db);
  db.run('DELETE FROM ai_st_presets WHERE id = ? AND user_id = ?', [parseInt(id, 10) || 0, userId]);
  saveDatabase();
  return true;
}

function getPresetSamplerExt(db, presetId) {
  ensureStPresetTables(db);
  const row = queryOne(db, 'SELECT * FROM ai_preset_sampler_ext WHERE preset_id = ?', [parseInt(presetId, 10) || 0]);
  if (!row) return null;
  let stop = [], sampler_order = [];
  try { stop = JSON.parse(row.stop_json || '[]'); } catch (e) { /* ignore */ }
  try { sampler_order = JSON.parse(row.sampler_order_json || '[]'); } catch (e) { /* ignore */ }
  return {
    preset_id: row.preset_id,
    top_a: Number(row.top_a) || 0,
    min_p: Number(row.min_p) || 0,
    repetition_penalty: Number(row.repetition_penalty) || 1.0,
    seed: row.seed != null ? parseInt(row.seed, 10) : null,
    stop,
    sampler_order
  };
}

function normalizeStopList(raw) {
  if (Array.isArray(raw)) {
    return raw.map(s => String(s || '').trim()).filter(Boolean).slice(0, 8);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw.split(/[,，]/).map(s => s.trim()).filter(Boolean).slice(0, 8);
  }
  return [];
}

function getConvSamplerExt(db, convId) {
  ensureStPresetTables(db);
  const cid = parseInt(convId, 10) || 0;
  if (!cid) return { conversation_id: 0, top_a: 0, min_p: 0, repetition_penalty: 1.0, seed: null, stop: [] };
  const row = queryOne(db, 'SELECT * FROM ai_conv_sampler_ext WHERE conversation_id = ?', [cid]);
  if (!row) return { conversation_id: cid, top_a: 0, min_p: 0, repetition_penalty: 1.0, seed: null, stop: [] };
  let stop = [];
  try { stop = JSON.parse(row.stop_json || '[]'); } catch (e) { stop = []; }
  return {
    conversation_id: row.conversation_id,
    top_a: Number(row.top_a) || 0,
    min_p: Number(row.min_p) || 0,
    repetition_penalty: Number(row.repetition_penalty) || 1.0,
    seed: row.seed != null ? parseInt(row.seed, 10) : null,
    stop: Array.isArray(stop) ? stop : []
  };
}

function saveConvSamplerExt(db, convId, patch = {}) {
  ensureStPresetTables(db);
  const cid = parseInt(convId, 10) || 0;
  if (!cid) return null;
  const topA = (patch.top_a !== '' && patch.top_a != null && Number.isFinite(Number(patch.top_a)))
    ? Math.max(0, Math.min(1, Number(patch.top_a)))
    : 0;
  const minP = (patch.min_p !== '' && patch.min_p != null && Number.isFinite(Number(patch.min_p)))
    ? Math.max(0, Math.min(1, Number(patch.min_p)))
    : 0;
  const repPen = (patch.repetition_penalty !== '' && patch.repetition_penalty != null && Number.isFinite(Number(patch.repetition_penalty)))
    ? Math.max(0.5, Math.min(2, Number(patch.repetition_penalty)))
    : 1.0;
  const seed = (patch.seed !== null && patch.seed !== undefined && patch.seed !== '' && Number.isInteger(Number(patch.seed)))
    ? parseInt(patch.seed, 10)
    : null;
  const stop = normalizeStopList(patch.stop);
  db.run(`INSERT OR REPLACE INTO ai_conv_sampler_ext (conversation_id, top_a, min_p, repetition_penalty, seed, stop_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
  [cid, topA, minP, repPen, seed, JSON.stringify(stop)]);
  saveDatabase();
  return getConvSamplerExt(db, cid);
}

function savePresetSamplerExt(db, presetId, patch = {}) {
  ensureStPresetTables(db);
  const pid = parseInt(presetId, 10) || 0;
  if (!pid) return null;
  const topA = (patch.top_a !== '' && patch.top_a != null && Number.isFinite(Number(patch.top_a)))
    ? Math.max(0, Math.min(1, Number(patch.top_a)))
    : 0;
  const minP = (patch.min_p !== '' && patch.min_p != null && Number.isFinite(Number(patch.min_p)))
    ? Math.max(0, Math.min(1, Number(patch.min_p)))
    : 0;
  const repPen = (patch.repetition_penalty !== '' && patch.repetition_penalty != null && Number.isFinite(Number(patch.repetition_penalty)))
    ? Math.max(0.5, Math.min(2, Number(patch.repetition_penalty)))
    : 1.0;
  const seed = (patch.seed !== null && patch.seed !== undefined && patch.seed !== '' && Number.isInteger(Number(patch.seed)))
    ? parseInt(patch.seed, 10)
    : null;
  const stop = normalizeStopList(patch.stop);
  const order = Array.isArray(patch.sampler_order) ? patch.sampler_order : [];
  db.run(`INSERT OR REPLACE INTO ai_preset_sampler_ext (preset_id, top_a, min_p, repetition_penalty, seed, stop_json, sampler_order_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
  [pid, topA, minP, repPen, seed, JSON.stringify(stop), JSON.stringify(order)]);
  saveDatabase();
  return getPresetSamplerExt(db, pid);
}

module.exports = {
  ensureStPresetTables,
  parseSillyTavernPreset,
  estimatePromptManagerBudget,
  listStPresets,
  saveStPreset,
  deleteStPreset,
  getPresetSamplerExt,
  savePresetSamplerExt,
  getConvSamplerExt,
  saveConvSamplerExt,
  normalizeStopList
};
