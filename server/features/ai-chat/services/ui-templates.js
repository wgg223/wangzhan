/**
 * 消息内嵌动态 UI 状态卡服务（内置 4 套精品模板 + 用户自定义 JSON Schema & 沙盒 HTML 模板）
 */
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');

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

function saveUserUiTemplate(db, userId, payload = {}) {
  ensureBuiltinUiTemplates(db);
  const id = parseInt(payload.id, 10) || 0;
  const name = String(payload.name || '').trim().slice(0, 80);
  if (!name) throw Object.assign(new Error('模板名称不能为空'), { status: 400 });
  const rawKey = String(payload.template_key || ('custom_' + Date.now())).trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  const description = String(payload.description || '').trim().slice(0, 200);
  const schemaObj = typeof payload.schema_json === 'string' ? JSON.parse(payload.schema_json || '{}') : (payload.schema_json || {});
  const defaultVars = typeof payload.default_vars_json === 'string' ? JSON.parse(payload.default_vars_json || '{}') : (payload.default_vars_json || {});
  const htmlTemplate = String(payload.html_template || '').slice(0, 24000);

  if (id) {
    const exist = queryOne(db, 'SELECT id FROM ai_ui_templates WHERE id = ? AND user_id = ? AND is_builtin = 0', [id, userId]);
    if (!exist) throw Object.assign(new Error('模板不存在或不可修改'), { status: 404 });
    db.run('UPDATE ai_ui_templates SET name = ?, description = ?, schema_json = ?, default_vars_json = ?, html_template = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [name, description, JSON.stringify(schemaObj), JSON.stringify(defaultVars), htmlTemplate, id]);
    saveDatabase();
    return queryOne(db, 'SELECT * FROM ai_ui_templates WHERE id = ?', [id]);
  }
  db.run(`INSERT INTO ai_ui_templates (user_id, template_key, name, description, is_builtin, schema_json, default_vars_json, html_template)
    VALUES (?, ?, ?, ?, 0, ?, ?, ?)`,
  [userId, rawKey, name, description, JSON.stringify(schemaObj), JSON.stringify(defaultVars), htmlTemplate]);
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
    try { out[r.template_key] = JSON.parse(r.vars_json || '{}'); } catch (e) { out[r.template_key] = {}; }
  });
  return out;
}

function buildUiTemplateSystemInstruction(db, conv, userId, templateKeys) {
  const keys = Array.isArray(templateKeys) ? templateKeys.filter(Boolean) : [];
  if (!keys.length) return '';
  const all = listUiTemplates(db, userId);
  const selected = all.filter(t => keys.includes(t.template_key));
  if (!selected.length) return '';
  const curStates = getConvUiStates(db, conv.id, conv.current_branch_id || 0);

  const specs = selected.map(t => {
    const curVars = curStates[t.template_key] || JSON.parse(t.default_vars_json || '{}');
    return `- 模板 ID「${t.template_key}」（${t.name}）\n  字段 Schema: ${t.schema_json}\n  当前状态 JSON: ${JSON.stringify(curVars)}`;
  }).join('\n');

  return (
    '【动态状态卡输出规范】每次回复末尾，请在正文之后附带 `<ui_state id="模板ID">{JSON增量或完整字段}</ui_state>` 块以同步剧情状态，不要在正文里解释该标签：\n' +
    specs
  );
}

/**
 * 从 AI 回复中提取 <ui_state id="...">...</ui_state> 并返回清理后的正文与增量列表
 */
function extractUiStateBlocks(text) {
  const src = String(text == null ? '' : text);
  if (src.toLowerCase().indexOf('<ui_state') === -1) {
    return { updates: [], cleanText: src };
  }
  const updates = [];
  const cleanText = src
    .replace(/<ui_state\s+id=["']?([a-zA-Z0-9_-]+)["']?\s*>([\s\S]*?)<\/ui_state>/gi, (_, tplKey, rawJson) => {
      const cleaned = String(rawJson || '').replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
      try {
        const parsed = JSON.parse(cleaned);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          updates.push({ template_key: tplKey, vars: parsed });
        }
      } catch (e) { /* 忽略格式错误的状态块 */ }
      return '';
    })
    .replace(/<ui_state[\s\S]*$/i, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { updates, cleanText };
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
      try {
        const prev = JSON.parse(exist.vars_json || '{}');
        merged = Object.assign({}, prev, up.vars);
      } catch (e) { /* use new */ }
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

module.exports = {
  BUILTIN_TEMPLATES,
  ensureBuiltinUiTemplates,
  listUiTemplates,
  saveUserUiTemplate,
  deleteUserUiTemplate,
  getConvUiStates,
  buildUiTemplateSystemInstruction,
  extractUiStateBlocks,
  mergeAndSaveConvUiState
};
