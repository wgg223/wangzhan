/**
 * 消息内嵌动态 UI 状态卡服务（内置 4 套模板 + 用户自定义模板 + 角色卡内置模板 + 双模式变量分析）
 * 支持协议：
 *   1. <ui_state id="tplKey">{JSON}</ui_state>
 *   2. <ui_template_updates>{JSON 对象/数组或中文键值}</ui_template_updates>
 */
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');

const MAX_HTML_TEMPLATE_LEN = 260000;

const BUILTIN_TEMPLATES = [
  {
    template_key: 'rpg_status_bag',
    name: 'RPG 属性与背包卡',
    description: '适用于奇幻/冒险/跑团：生命、精力、金币、装备与快捷行动。',
    schema: {
      hp: 'number (如 85)', maxHp: 'number (如 100)',
      mp: 'number (如 40)', maxMp: 'number (如 60)',
      gold: 'number', location: 'string',
      status: 'string', items: 'string[] (随身物品)', actions: 'string[] (建议行动)'
    },
    defaultVars: {
      hp: 100, maxHp: 100, mp: 50, maxMp: 50, gold: 120,
      location: '初始营地', status: '状态良好',
      items: ['短剑', '回复药水 x2'], actions: ['查看四周环境', '检查随身行囊']
    }
  },
  {
    template_key: 'bond_schedule',
    name: '羁绊好感与日程卡',
    description: '适用于日常/恋爱/养成：好感度、信任度、当前衣着、心声与互动选项。',
    schema: {
      affection: '0-100', trust: '0-100', mood: 'string',
      outfit: 'string', time: 'string', thought: 'string (角色内心独白)',
      actions: 'string[]'
    },
    defaultVars: {
      affection: 35, trust: 40, mood: '平静好奇',
      outfit: '日常便装', time: '午后 14:30', thought: '似乎有些在意你的下一步举动…',
      actions: ['温和地开启话题', '递上一杯热饮']
    }
  },
  {
    template_key: 'mystery_clues',
    name: '悬疑调查线索板',
    description: '适用于推理/克苏鲁/刑侦：当前目标、已发现线索、嫌疑人态度。',
    schema: {
      objective: 'string', sanity: '0-100', clues: 'string[]',
      suspects: 'string[]', actions: 'string[]'
    },
    defaultVars: {
      objective: '查明大厅失踪事件', sanity: 90,
      clues: ['门锁内部完好', '壁炉旁残留灰烬'], suspects: ['管家（神色紧张）'],
      actions: ['勘察壁炉灰烬', '单独询问管家']
    }
  },
  {
    template_key: 'generic_kv',
    name: '通用动态状态仪表盘',
    description: '自适应任意 JSON 键值与进度条（支持 key: number/max 形式）。',
    schema: {
      fields: 'object (任意键值对，支持 "好感": "60/100" 或普通文本)',
      actions: 'string[]'
    },
    defaultVars: {
      fields: { '当前地点': '未知区域', '进度': '1/5' },
      actions: ['继续推进剧情']
    }
  }
];

const seededDbs = new WeakSet();

function parseVarsSafe(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(String(raw || '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

function parseSchemaForStorage(raw) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return '{}';
    // 支持纯中文规则文本（如 RP-Hub genesis_atlas_v1 的 schema_json）
    if (trimmed[0] === '{' || trimmed[0] === '[') {
      try { return JSON.stringify(JSON.parse(trimmed)); } catch (e) { return trimmed.slice(0, 64000); }
    }
    return trimmed.slice(0, 64000);
  }
  return JSON.stringify(raw || {}).slice(0, 64000);
}

function deepMergeVars(prev, patch) {
  const out = Object.assign({}, prev && typeof prev === 'object' ? prev : {});
  if (!patch || typeof patch !== 'object') return out;
  Object.keys(patch).forEach(k => {
    const nv = patch[k];
    const ov = out[k];
    if (nv && typeof nv === 'object' && !Array.isArray(nv) && ov && typeof ov === 'object' && !Array.isArray(ov)) {
      out[k] = deepMergeVars(ov, nv);
    } else if (nv !== undefined) {
      out[k] = nv;
    }
  });
  return out;
}

function ensureBuiltinUiTemplates(db) {
  if (!db || seededDbs.has(db)) return;
  db.run(`CREATE TABLE IF NOT EXISTS ai_ui_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    template_key TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    is_builtin INTEGER DEFAULT 0,
    schema_json TEXT DEFAULT '{}',
    default_vars_json TEXT DEFAULT '{}',
    html_template TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS ai_conv_ui_state (
    conversation_id INTEGER NOT NULL,
    branch_id INTEGER NOT NULL DEFAULT 0,
    template_key TEXT NOT NULL,
    vars_json TEXT DEFAULT '{}',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (conversation_id, branch_id, template_key),
    FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
  )`);

  for (const tpl of BUILTIN_TEMPLATES) {
    const exist = queryOne(db, 'SELECT id FROM ai_ui_templates WHERE template_key = ? AND is_builtin = 1', [tpl.template_key]);
    if (!exist) {
      db.run(`INSERT INTO ai_ui_templates (user_id, template_key, name, description, is_builtin, schema_json, default_vars_json, html_template)
        VALUES (NULL, ?, ?, ?, 1, ?, ?, '')`,
      [tpl.template_key, tpl.name, tpl.description, JSON.stringify(tpl.schema), JSON.stringify(tpl.defaultVars)]);
    }
  }
  seededDbs.add(db);
}

function listUiTemplates(db, userId) {
  ensureBuiltinUiTemplates(db);
  return queryAll(db,
    'SELECT * FROM ai_ui_templates WHERE is_builtin = 1 OR user_id = ? ORDER BY is_builtin DESC, id ASC',
    [userId || 0]
  );
}

/**
 * 合并用户全局模板 + 当前角色卡内置 UI 模板（source: 'card'）
 */
function listEffectiveUiTemplates(db, userId, roleId) {
  const base = listUiTemplates(db, userId).map(t => Object.assign({}, t, { source: t.is_builtin ? 'builtin' : 'user' }));
  if (!db || !roleId) return base;
  try {
    const roleMedia = require('./role-media');
    const ext = roleMedia.getRoleMediaExt(db, roleId);
    const cardTpls = Array.isArray(ext && ext.card_ui_templates) ? ext.card_ui_templates : [];
    const seen = new Set(base.map(t => t.template_key));
    cardTpls.forEach((ct, idx) => {
      if (!ct || !ct.template_key) return;
      const item = {
        id: 'card_' + roleId + '_' + idx,
        user_id: null,
        role_id: roleId,
        template_key: ct.template_key,
        name: ct.name || ct.template_key,
        description: ct.description || '',
        placement: ct.placement || 'bottom',
        is_builtin: 0,
        schema_json: typeof ct.schema_json === 'string' ? ct.schema_json : JSON.stringify(ct.schema_json || {}),
        default_vars_json: typeof ct.default_vars_json === 'string' ? ct.default_vars_json : JSON.stringify(ct.default_vars_json || {}),
        html_template: String(ct.html_template || '').slice(0, MAX_HTML_TEMPLATE_LEN),
        enabled: ct.enabled === 0 ? 0 : 1,
        source: 'card'
      };
      if (seen.has(item.template_key)) {
        const i = base.findIndex(x => x.template_key === item.template_key);
        if (i >= 0) base[i] = item;
      } else {
        base.push(item);
        seen.add(item.template_key);
      }
    });
  } catch (e) { /* 角色媒体表未就绪时忽略 */ }
  return base;
}

function saveUserUiTemplate(db, userId, payload = {}) {
  ensureBuiltinUiTemplates(db);
  const id = parseInt(payload.id, 10) || 0;
  const name = String(payload.name || '').trim().slice(0, 80);
  if (!name) throw Object.assign(new Error('模板名称不能为空'), { status: 400 });
  const rawKey = String(payload.template_key || ('custom_' + Date.now())).trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  const description = String(payload.description || '').trim().slice(0, 200);
  const schemaStr = parseSchemaForStorage(payload.schema_json);
  const defaultVars = parseVarsSafe(payload.default_vars_json);
  const htmlTemplate = String(payload.html_template || '').slice(0, MAX_HTML_TEMPLATE_LEN);

  if (id) {
    const exist = queryOne(db, 'SELECT id FROM ai_ui_templates WHERE id = ? AND user_id = ? AND is_builtin = 0', [id, userId]);
    if (!exist) throw Object.assign(new Error('模板不存在或不可修改'), { status: 404 });
    db.run('UPDATE ai_ui_templates SET name = ?, description = ?, schema_json = ?, default_vars_json = ?, html_template = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [name, description, schemaStr, JSON.stringify(defaultVars), htmlTemplate, id]);
    saveDatabase();
    return queryOne(db, 'SELECT * FROM ai_ui_templates WHERE id = ?', [id]);
  }
  db.run(`INSERT INTO ai_ui_templates (user_id, template_key, name, description, is_builtin, schema_json, default_vars_json, html_template)
    VALUES (?, ?, ?, ?, 0, ?, ?, ?)`,
  [userId, rawKey, name, description, schemaStr, JSON.stringify(defaultVars), htmlTemplate]);
  saveDatabase();
  return queryOne(db, 'SELECT * FROM ai_ui_templates WHERE id = last_insert_rowid()');
}

function deleteUserUiTemplate(db, userId, id) {
  ensureBuiltinUiTemplates(db);
  const exist = queryOne(db, 'SELECT id FROM ai_ui_templates WHERE id = ? AND user_id = ? AND is_builtin = 0', [id, userId]);
  if (!exist) return false;
  db.run('DELETE FROM ai_ui_templates WHERE id = ?', [id]);
  saveDatabase();
  return true;
}

function getConvUiStates(db, convId, branchId = 0) {
  ensureBuiltinUiTemplates(db);
  const rows = queryAll(db, 'SELECT template_key, vars_json, updated_at FROM ai_conv_ui_state WHERE conversation_id = ? AND branch_id = ?', [convId, branchId || 0]);
  const out = {};
  rows.forEach(r => {
    out[r.template_key] = parseVarsSafe(r.vars_json);
  });
  return out;
}

function resolveActiveTemplatesForConv(db, conv, userId, templateKeys) {
  const all = listEffectiveUiTemplates(db, userId, conv && conv.role_id);
  const keys = Array.isArray(templateKeys) ? templateKeys.filter(Boolean) : [];
  if (keys.length) return all.filter(t => keys.includes(t.template_key) && t.enabled !== 0);
  // 未显式指定时自动选用当前角色卡内置的启用模板
  return all.filter(t => t.source === 'card' && t.enabled !== 0);
}

function buildUiTemplateSystemInstruction(db, conv, userId, templateKeys, opts = {}) {
  const selected = resolveActiveTemplatesForConv(db, conv, userId, templateKeys);
  if (!selected.length) return '';
  const curStates = getConvUiStates(db, conv.id, conv.current_branch_id || 0);
  const mode = opts.mode || 'main';
  const injectContext = opts.injectContext !== false;

  const specs = selected.map(t => {
    const curVars = curStates[t.template_key] || parseVarsSafe(t.default_vars_json);
    const schemaText = typeof t.schema_json === 'string' ? t.schema_json : JSON.stringify(t.schema_json || {});
    const parts = [`- 模板 ID「${t.template_key}」（${t.name}）`];
    if (schemaText && schemaText !== '{}') parts.push(`  字段说明: ${schemaText}`);
    if (injectContext) parts.push(`  当前状态 JSON: ${JSON.stringify(curVars)}`);
    return parts.join('\n');
  }).join('\n');

  if (mode === 'sidecar') {
    if (!injectContext) return '';
    return '【当前剧情状态参考（由后台变量分析器维护，请勿在正文输出状态标签）】\n' + specs;
  }

  return (
    '【动态状态卡输出规范】每次回复末尾，请在正文之后附带 `<ui_state id="模板ID">{JSON增量或完整字段}</ui_state>` 或 `<ui_template_updates>{"模板ID":{...}}</ui_template_updates>` 块以同步剧情状态，不要在正文里解释该标签：\n' +
    specs
  );
}

const ensuredUiExtra = new WeakSet();
function ensureUiTemplateExtraTables(db) {
  if (!db || ensuredUiExtra.has(db)) return;
  try {
    db.run(`CREATE TABLE IF NOT EXISTS ai_message_ui_snapshots (
      message_id INTEGER PRIMARY KEY,
      conversation_id INTEGER NOT NULL,
      branch_id INTEGER DEFAULT 0,
      template_key TEXT NOT NULL,
      vars_json TEXT DEFAULT '{}',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (message_id) REFERENCES ai_messages(id) ON DELETE CASCADE
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS ai_ui_template_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER NOT NULL,
      message_id INTEGER,
      template_key TEXT DEFAULT '',
      mode TEXT DEFAULT 'main',
      status TEXT DEFAULT 'ok',
      summary TEXT DEFAULT '',
      error_reason TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
    )`);
  } catch (e) { /* ignore */ }
  ensuredUiExtra.add(db);
}

function normalizeUpdatePayload(parsed, activeTemplates, updates, errors) {
  const activeList = Array.isArray(activeTemplates) ? activeTemplates : [];
  const defaultKey = (activeList.find(t => t.source === 'card') || activeList[0] || {}).template_key || 'status';
  const activeKeySet = new Set(activeList.map(t => t.template_key));

  const pushOne = (key, vars) => {
    const finalKey = String(key || defaultKey).trim() || defaultKey;
    if (vars && typeof vars === 'object' && !Array.isArray(vars)) {
      updates.push({ template_key: finalKey, vars });
    }
  };

  if (Array.isArray(parsed)) {
    parsed.forEach(item => {
      if (!item || typeof item !== 'object') return;
      const k = item.template_key || item.templateId || item.template_id || item.id || defaultKey;
      const v = item.updates || item.vars || item.variables || item.state || item.data;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        pushOne(k, v);
      } else {
        const copy = Object.assign({}, item);
        delete copy.template_key; delete copy.templateId; delete copy.template_id; delete copy.id;
        pushOne(k, copy);
      }
    });
    return;
  }

  if (!parsed || typeof parsed !== 'object') {
    errors.push({ template_key: defaultKey, reason: 'JSON 根节点必须是对象或数组' });
    return;
  }

  // RP-Hub 标准：{ templateId, updates } 或 { id, vars }
  if ((parsed.templateId || parsed.template_id || parsed.template_key) && (parsed.updates || parsed.vars || parsed.variables || parsed.state)) {
    pushOne(parsed.templateId || parsed.template_id || parsed.template_key, parsed.updates || parsed.vars || parsed.variables || parsed.state);
    return;
  }

  // { updates: [...] | {...} }
  if (parsed.updates && typeof parsed.updates === 'object') {
    if (Array.isArray(parsed.updates)) {
      normalizeUpdatePayload(parsed.updates, activeTemplates, updates, errors);
      return;
    }
    pushOne(defaultKey, parsed.updates);
    return;
  }

  // 按模板 ID 映射的对象：{ genesis_atlas_v1: { 时代: '...' } }
  const keys = Object.keys(parsed);
  const allAreTemplateKeys = keys.length > 0 && keys.every(k =>
    (activeKeySet.has(k) || /^[a-zA-Z0-9_-]{3,}$/.test(k)) &&
    parsed[k] && typeof parsed[k] === 'object' && !Array.isArray(parsed[k])
  );
  if (allAreTemplateKeys && activeKeySet.size > 0 && keys.some(k => activeKeySet.has(k))) {
    keys.forEach(k => pushOne(k, parsed[k]));
    return;
  }

  // 裸中文/自定义键值对象（如 { "时代": "初潮纪", "纪年": "第1季末", ... }）
  pushOne(defaultKey, parsed);
}

/**
 * 从 AI 回复中提取 <ui_state id="..."> 和 RP-Hub <ui_template_updates> 块
 */
function extractUiStateBlocks(text, activeTemplates = []) {
  const src = String(text == null ? '' : text);
  const lower = src.toLowerCase();
  if (lower.indexOf('<ui_state') === -1 && lower.indexOf('<ui_template_updates') === -1) {
    return { updates: [], errors: [], cleanText: src };
  }
  const updates = [];
  const errors = [];

  let cleanText = src.replace(/<ui_state\s+id=["']?([a-zA-Z0-9_-]+)["']?\s*>([\s\S]*?)<\/ui_state>/gi, (_, tplKey, rawJson) => {
    const cleaned = String(rawJson || '').replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
    try {
      const parsed = JSON.parse(cleaned);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        updates.push({ template_key: tplKey, vars: parsed });
      } else {
        errors.push({ template_key: tplKey, reason: 'JSON 根节点必须是对象' });
      }
    } catch (e) {
      errors.push({ template_key: tplKey, reason: e.message || 'JSON 解析失败' });
    }
    return '';
  });

  cleanText = cleanText.replace(/<ui_template_updates\b[^>]*>([\s\S]*?)<\/ui_template_updates\s*>/gi, (_, rawJson) => {
    const cleaned = String(rawJson || '').replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
    try {
      const parsed = JSON.parse(cleaned);
      normalizeUpdatePayload(parsed, activeTemplates, updates, errors);
    } catch (e) {
      errors.push({ template_key: (activeTemplates[0] && activeTemplates[0].template_key) || 'ui_template', reason: e.message || 'JSON 解析失败' });
    }
    return '';
  });

  // 清除末尾未闭合的残留标签
  cleanText = cleanText
    .replace(/<ui_state\b[\s\S]*$/i, '')
    .replace(/<ui_template_updates\b[\s\S]*$/i, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { updates, errors, cleanText };
}

function saveMessageUiSnapshot(db, messageId, convId, branchId, templateKey, vars) {
  if (!db || !messageId || !templateKey) return;
  ensureUiTemplateExtraTables(db);
  db.run(`INSERT OR REPLACE INTO ai_message_ui_snapshots (message_id, conversation_id, branch_id, template_key, vars_json, updated_at)
    VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
  [messageId, convId, branchId || 0, templateKey, JSON.stringify(vars || {})]);
}

function getMessageUiSnapshots(db, convId, branchId = 0) {
  if (!db || !convId) return {};
  ensureUiTemplateExtraTables(db);
  const rows = queryAll(db,
    'SELECT message_id, template_key, vars_json, updated_at FROM ai_message_ui_snapshots WHERE conversation_id = ? AND branch_id = ? ORDER BY message_id ASC',
    [convId, branchId || 0]
  );
  const out = {};
  rows.forEach(r => {
    out[r.message_id] = {
      template_key: r.template_key,
      vars: parseVarsSafe(r.vars_json),
      updated_at: r.updated_at
    };
  });
  return out;
}

function logUiTemplateEvent(db, convId, messageId, templateKey, mode, status, summary, errorReason) {
  if (!db || !convId) return;
  ensureUiTemplateExtraTables(db);
  db.run(`INSERT INTO ai_ui_template_logs (conversation_id, message_id, template_key, mode, status, summary, error_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?)`,
  [convId, messageId || null, String(templateKey || ''), String(mode || 'main'), String(status || 'ok'),
    String(summary || '').slice(0, 300), String(errorReason || '').slice(0, 500)]);
}

function getPendingUiCorrectionPrompt(db, convId) {
  if (!db || !convId) return '';
  ensureUiTemplateExtraTables(db);
  const lastErr = queryOne(db, "SELECT * FROM ai_ui_template_logs WHERE conversation_id = ? AND status = 'error' ORDER BY id DESC LIMIT 1", [convId]);
  if (!lastErr) return '';
  const lastOk = queryOne(db, "SELECT id FROM ai_ui_template_logs WHERE conversation_id = ? AND status = 'ok' AND id > ? LIMIT 1", [convId, lastErr.id]);
  if (lastOk) return '';
  return `【状态卡格式纠错】上一轮输出的 <ui_state id="${lastErr.template_key || 'status'}"> 块解析失败（原因：${lastErr.error_reason}）。本轮请严格输出合法 JSON 对象，不要包含注释或多余逗号。`;
}

function mergeAndSaveConvUiState(db, convId, branchId, updates) {
  if (!Array.isArray(updates) || !updates.length) return getConvUiStates(db, convId, branchId);
  ensureBuiltinUiTemplates(db);
  const bId = branchId || 0;
  for (const up of updates) {
    if (!up || !up.template_key || !up.vars) continue;
    const exist = queryOne(db, 'SELECT vars_json FROM ai_conv_ui_state WHERE conversation_id = ? AND branch_id = ? AND template_key = ?',
      [convId, bId, up.template_key]);
    let merged = up.vars;
    if (exist) {
      merged = deepMergeVars(parseVarsSafe(exist.vars_json), up.vars);
      db.run('UPDATE ai_conv_ui_state SET vars_json = ?, updated_at = CURRENT_TIMESTAMP WHERE conversation_id = ? AND branch_id = ? AND template_key = ?',
        [JSON.stringify(merged), convId, bId, up.template_key]);
    } else {
      db.run('INSERT INTO ai_conv_ui_state (conversation_id, branch_id, template_key, vars_json) VALUES (?, ?, ?, ?)',
        [convId, bId, up.template_key, JSON.stringify(merged)]);
    }
  }
  saveDatabase();
  return getConvUiStates(db, convId, bId);
}

/**
 * 手动覆写或重置某个模板在当前分支的状态 JSON
 */
function setConvUiState(db, convId, branchId, templateKey, vars, meta = {}) {
  ensureBuiltinUiTemplates(db);
  const bId = branchId || 0;
  const cleanVars = parseVarsSafe(vars);
  const exist = queryOne(db, 'SELECT template_key FROM ai_conv_ui_state WHERE conversation_id = ? AND branch_id = ? AND template_key = ?',
    [convId, bId, templateKey]);
  if (exist) {
    db.run('UPDATE ai_conv_ui_state SET vars_json = ?, updated_at = CURRENT_TIMESTAMP WHERE conversation_id = ? AND branch_id = ? AND template_key = ?',
      [JSON.stringify(cleanVars), convId, bId, templateKey]);
  } else {
    db.run('INSERT INTO ai_conv_ui_state (conversation_id, branch_id, template_key, vars_json) VALUES (?, ?, ?, ?)',
      [convId, bId, templateKey, JSON.stringify(cleanVars)]);
  }
  logUiTemplateEvent(db, convId, meta.messageId || null, templateKey, meta.mode || 'manual', 'ok',
    meta.summary || Object.keys(cleanVars).join(', '), '');
  saveDatabase();
  return getConvUiStates(db, convId, bId);
}

function copyUiStatesToBranch(db, convId, fromBranchId, toBranchId, upToMsgId) {
  if (!db || !convId) return;
  ensureBuiltinUiTemplates(db);
  ensureUiTemplateExtraTables(db);
  const srcStates = queryAll(db, 'SELECT template_key, vars_json FROM ai_conv_ui_state WHERE conversation_id = ? AND branch_id = ?',
    [convId, fromBranchId || 0]);
  const stateMap = new Map();
  srcStates.forEach(r => stateMap.set(r.template_key, r.vars_json));

  // 若分叉目标楼层严格早于当前分支最新消息，优先以该楼层历史快照恢复状态；若从最新楼层分叉，则保留当前（含手动编辑）状态
  if (upToMsgId) {
    const latestRow = queryOne(db, 'SELECT MAX(id) AS max_id FROM ai_messages WHERE conversation_id = ? AND branch_id = ?', [convId, fromBranchId || 0]);
    const isHistoricalFork = latestRow && latestRow.max_id && Number(upToMsgId) < Number(latestRow.max_id);
    if (isHistoricalFork) {
      const snap = queryOne(db, 'SELECT template_key, vars_json FROM ai_message_ui_snapshots WHERE conversation_id = ? AND branch_id = ? AND message_id <= ? ORDER BY message_id DESC LIMIT 1',
        [convId, fromBranchId || 0, upToMsgId]);
      if (snap && snap.template_key) stateMap.set(snap.template_key, snap.vars_json);
    }
  }
  for (const [k, v] of stateMap.entries()) {
    db.run('INSERT OR REPLACE INTO ai_conv_ui_state (conversation_id, branch_id, template_key, vars_json) VALUES (?, ?, ?, ?)',
      [convId, toBranchId, k, v]);
  }
}

function deleteBranchUiStates(db, convId, branchId) {
  if (!db || !convId) return;
  ensureBuiltinUiTemplates(db);
  ensureUiTemplateExtraTables(db);
  db.run('DELETE FROM ai_conv_ui_state WHERE conversation_id = ? AND branch_id = ?', [convId, branchId || 0]);
  db.run('DELETE FROM ai_message_ui_snapshots WHERE conversation_id = ? AND branch_id = ?', [convId, branchId || 0]);
}

/**
 * 独立副模型变量分析（sidecar 模式）：
 *   优先使用 ai_conv_advanced_config.ui_analysis_model_key → 用户 ui_template 槽位 → summary 槽位 → chat 模型
 */
async function analyzeUiTemplatesSidecar(db, user, conv, messageId, opts = {}) {
  const { getConvAdvancedConfig } = require('./advanced-config');
  const { resolveSlotModel, callChatCompletion } = require('./provider');
  const adv = getConvAdvancedConfig(db, conv.id);
  const activeTemplates = resolveActiveTemplatesForConv(db, conv, user.id, adv.ui_template_ids);
  if (!activeTemplates.length) return { ok: false, error: '未启用任何 UI 状态卡模板', updates: [], uiStates: getConvUiStates(db, conv.id, conv.current_branch_id || 0) };

  const branchId = conv.current_branch_id || 0;
  const depth = Math.min(Math.max(parseInt(opts.depth || adv.ui_analysis_depth, 10) || 4, 1), 20);
  const msgLimit = depth * 2;
  const params = [conv.id, branchId];
  let whereExtra = '';
  if (messageId) { whereExtra = ' AND id <= ?'; params.push(messageId); }
  const history = queryAll(db,
    `SELECT id, role, content FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND role IN ('user','assistant') AND status = 'done'${whereExtra} ORDER BY id DESC LIMIT ?`,
    [...params, msgLimit]
  ).reverse();
  if (!history.length) return { ok: false, error: '没有可供分析的对话记录', updates: [], uiStates: getConvUiStates(db, conv.id, branchId) };

  const targetMsg = history[history.length - 1];
  // 优先尝试直接从目标消息中提取现成的 <ui_state>/<ui_template_updates>
  const direct = extractUiStateBlocks(targetMsg.content || '', activeTemplates);
  if (direct.updates.length && !opts.forceLlm) {
    const uiStates = mergeAndSaveConvUiState(db, conv.id, branchId, direct.updates);
    direct.updates.forEach(up => {
      saveMessageUiSnapshot(db, messageId || targetMsg.id, conv.id, branchId, up.template_key, uiStates[up.template_key] || up.vars);
      logUiTemplateEvent(db, conv.id, messageId || targetMsg.id, up.template_key, 'sidecar-extract', 'ok', Object.keys(up.vars || {}).join(', '), '');
    });
    saveDatabase();
    return { ok: true, mode: 'extract', updates: direct.updates, uiStates };
  }

  const curStates = getConvUiStates(db, conv.id, branchId);
  const tplSpecText = activeTemplates.map(t => {
    const curVars = curStates[t.template_key] || parseVarsSafe(t.default_vars_json);
    return `模板ID: ${t.template_key}（${t.name}）\n字段规则: ${t.schema_json}\n当前状态JSON: ${JSON.stringify(curVars)}`;
  }).join('\n\n');

  const transcript = history.map(m => `[${m.role === 'user' ? '用户' : '助手'}]\n${String(m.content || '').slice(0, 4000)}`).join('\n\n---\n\n');
  const promptMessages = [
    {
      role: 'system',
      content: '你是剧情状态变量分析器。根据最近对话与当前状态，严格输出 JSON 对象（不要输出 Markdown 解释）。格式为：{"template_key":{"字段":值}}。只更新剧情中明确发生变化的字段，保持其余字段简洁准确。'
    },
    {
      role: 'user',
      content: `${tplSpecText}\n\n【最近对话】\n${transcript}\n\n请输出更新后的 JSON：`
    }
  ];

  const overrideModel = String(opts.modelKey || adv.ui_analysis_model_key || '').trim();
  const modelInfo = overrideModel
    ? resolveSlotModel(db, user.id, 'chat', overrideModel)
    : resolveSlotModel(db, user.id, 'ui_template', conv.model);

  const callFn = typeof opts.callChatCompletionFn === 'function' ? opts.callChatCompletionFn : callChatCompletion;
  const resp = await callFn(modelInfo, promptMessages, { stream: false, genParams: { temperature: 0.1, max_tokens: 4096 } });
  const rawReply = String((resp && (resp.content || resp.text)) || '').trim();

  let updates = [];
  const errors = [];
  const blockRes = extractUiStateBlocks(rawReply, activeTemplates);
  if (blockRes.updates.length) {
    updates = blockRes.updates;
  } else {
    const jsonMatch = rawReply.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim().match(/[\{\[][\s\S]*[\}\]]/);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        normalizeUpdatePayload(parsed, activeTemplates, updates, errors);
      } catch (e) {
        errors.push({ template_key: activeTemplates[0].template_key, reason: e.message || '副模型 JSON 解析失败' });
      }
    } else {
      errors.push({ template_key: activeTemplates[0].template_key, reason: '副模型未返回有效 JSON' });
    }
  }

  if (!updates.length) {
    const errReason = (errors[0] && errors[0].reason) || '未提取到任何变量更新';
    logUiTemplateEvent(db, conv.id, messageId || targetMsg.id, activeTemplates[0].template_key, 'sidecar', 'error', '', errReason);
    saveDatabase();
    return { ok: false, error: errReason, updates: [], uiStates: curStates };
  }

  const uiStates = mergeAndSaveConvUiState(db, conv.id, branchId, updates);
  updates.forEach(up => {
    saveMessageUiSnapshot(db, messageId || targetMsg.id, conv.id, branchId, up.template_key, uiStates[up.template_key] || up.vars);
    logUiTemplateEvent(db, conv.id, messageId || targetMsg.id, up.template_key, 'sidecar', 'ok', Object.keys(up.vars || {}).join(', '), '');
  });
  saveDatabase();
  return { ok: true, mode: 'sidecar', model: modelInfo ? modelInfo.model_key : '', updates, uiStates };
}

module.exports = {
  MAX_HTML_TEMPLATE_LEN,
  BUILTIN_TEMPLATES,
  ensureBuiltinUiTemplates,
  ensureUiTemplateExtraTables,
  listUiTemplates,
  listEffectiveUiTemplates,
  resolveActiveTemplatesForConv,
  saveUserUiTemplate,
  deleteUserUiTemplate,
  getConvUiStates,
  buildUiTemplateSystemInstruction,
  extractUiStateBlocks,
  mergeAndSaveConvUiState,
  setConvUiState,
  saveMessageUiSnapshot,
  getMessageUiSnapshots,
  copyUiStatesToBranch,
  deleteBranchUiStates,
  logUiTemplateEvent,
  getPendingUiCorrectionPrompt,
  deepMergeVars,
  analyzeUiTemplatesSidecar
};
