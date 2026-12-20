/**
 * RP 角色扮演增强服务（零 ALTER TABLE，全部使用伴随表）
 * - 玩家人设（Personas）：多套可切换人设，支持默认与按会话绑定
 * - 会话扩展配置：persona_id / prefill / hud_enabled / hud_prompt / vn_mode / group_muted
 * - 消息标记：hidden_from_ai（对 AI 隐藏）
 * - 世界书时序：sticky / cooldown / delay / exclude_recursion + 运行时轮次状态
 * - 群聊自然点名（natural）：@提及 / 正文提及 / 轮换避重 / 跳过静音
 */
const { queryAll, queryOne, saveDatabase } = require('../../config/database');

const ensuredDbs = new WeakSet();
const MAX_PERSONAS_PER_USER = 30;

const DEFAULT_HUD_INSTRUCTION =
  '【剧情状态栏指令】每次回复末尾，请严格附加以下格式的简短状态块（数值随剧情合理变化，不要额外解释该块）：\n' +
  '<status>\n时间: 当前时间\n地点: 当前地点\n心情: 角色情绪\n好感度: 50/100\n当前状态: 简短状态\n</status>';

function ensureRpTables(db) {
  if (!db || ensuredDbs.has(db)) return;
  db.run(`CREATE TABLE IF NOT EXISTS ai_user_personas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    avatar TEXT DEFAULT '',
    description TEXT DEFAULT '',
    is_default INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS ai_conv_rp_config (
    conversation_id INTEGER PRIMARY KEY,
    persona_id INTEGER,
    prefill TEXT DEFAULT '',
    hud_enabled INTEGER DEFAULT 0,
    hud_prompt TEXT DEFAULT '',
    vn_mode INTEGER DEFAULT 0,
    group_muted TEXT DEFAULT '[]',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS ai_message_flags (
    message_id INTEGER PRIMARY KEY,
    hidden_from_ai INTEGER DEFAULT 0,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (message_id) REFERENCES ai_messages(id) ON DELETE CASCADE
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS ai_world_book_timing (
    entry_id INTEGER PRIMARY KEY,
    sticky INTEGER DEFAULT 0,
    cooldown INTEGER DEFAULT 0,
    delay INTEGER DEFAULT 0,
    exclude_recursion INTEGER DEFAULT 0,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (entry_id) REFERENCES ai_world_book(id) ON DELETE CASCADE
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS ai_world_book_state (
    conversation_id INTEGER NOT NULL,
    entry_id INTEGER NOT NULL,
    last_triggered_turn INTEGER DEFAULT -999,
    PRIMARY KEY (conversation_id, entry_id),
    FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
  )`);
  ensuredDbs.add(db);
}

// ============ 玩家人设（Personas） ============

function listPersonas(db, userId) {
  ensureRpTables(db);
  return queryAll(
    db,
    'SELECT id, user_id, name, avatar, description, is_default, created_at, updated_at FROM ai_user_personas WHERE user_id = ? ORDER BY is_default DESC, id DESC',
    [userId]
  );
}

function savePersona(db, userId, payload = {}) {
  ensureRpTables(db);
  const id = parseInt(payload.id, 10) || 0;
  const name = String(payload.name || '').trim().slice(0, 60);
  if (!name) throw Object.assign(new Error('人设名称不能为空'), { status: 400 });
  const rawAvatar = String(payload.avatar || '').trim().slice(0, 500);
  const avatar = (!rawAvatar || /^(https?:\/\/|\/)/i.test(rawAvatar)) ? rawAvatar : '';
  const description = String(payload.description || '').trim().slice(0, 2000);
  const isDefault = payload.is_default === true || payload.is_default === 1 || payload.is_default === '1' ? 1 : 0;

  if (id) {
    const exist = queryOne(db, 'SELECT id FROM ai_user_personas WHERE id = ? AND user_id = ?', [id, userId]);
    if (!exist) throw Object.assign(new Error('人设不存在'), { status: 404 });
    if (isDefault) db.run('UPDATE ai_user_personas SET is_default = 0 WHERE user_id = ?', [userId]);
    db.run(
      'UPDATE ai_user_personas SET name = ?, avatar = ?, description = ?, is_default = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [name, avatar, description, isDefault, id]
    );
    saveDatabase();
    return queryOne(db, 'SELECT * FROM ai_user_personas WHERE id = ?', [id]);
  }

  const cntRow = queryOne(db, 'SELECT COUNT(*) AS c FROM ai_user_personas WHERE user_id = ?', [userId]);
  if ((cntRow && cntRow.c) >= MAX_PERSONAS_PER_USER) {
    throw Object.assign(new Error('最多创建 ' + MAX_PERSONAS_PER_USER + ' 套玩家人设'), { status: 400 });
  }
  if (isDefault) db.run('UPDATE ai_user_personas SET is_default = 0 WHERE user_id = ?', [userId]);
  db.run(
    'INSERT INTO ai_user_personas (user_id, name, avatar, description, is_default) VALUES (?, ?, ?, ?, ?)',
    [userId, name, avatar, description, isDefault]
  );
  const created = queryOne(db, 'SELECT * FROM ai_user_personas WHERE id = last_insert_rowid()');
  saveDatabase();
  return created;
}

function deletePersona(db, userId, personaId) {
  ensureRpTables(db);
  const id = parseInt(personaId, 10) || 0;
  const exist = queryOne(db, 'SELECT id FROM ai_user_personas WHERE id = ? AND user_id = ?', [id, userId]);
  if (!exist) return false;
  db.run('UPDATE ai_conv_rp_config SET persona_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE persona_id = ?', [id]);
  db.run('DELETE FROM ai_user_personas WHERE id = ? AND user_id = ?', [id, userId]);
  saveDatabase();
  return true;
}

function resolvePersona(db, userId, convId) {
  ensureRpTables(db);
  let persona = null;
  if (convId) {
    const cfg = queryOne(db, 'SELECT persona_id FROM ai_conv_rp_config WHERE conversation_id = ?', [convId]);
    if (cfg && cfg.persona_id) {
      persona = queryOne(db, 'SELECT id, name, avatar, description FROM ai_user_personas WHERE id = ? AND user_id = ?', [cfg.persona_id, userId]);
    }
  }
  if (!persona) {
    persona = queryOne(db, 'SELECT id, name, avatar, description FROM ai_user_personas WHERE user_id = ? AND is_default = 1 ORDER BY id DESC LIMIT 1', [userId]);
  }
  if (persona) {
    return {
      id: persona.id,
      name: persona.name || '用户',
      avatar: persona.avatar || '',
      description: persona.description || ''
    };
  }
  const userRow = queryOne(db, 'SELECT username, nickname, avatar FROM users WHERE id = ?', [userId]);
  return {
    id: null,
    name: (userRow && (userRow.nickname || userRow.username)) || '用户',
    avatar: (userRow && userRow.avatar) || '',
    description: ''
  };
}

// ============ 会话 RP 配置 ============

function parseMutedList(raw) {
  if (Array.isArray(raw)) {
    return Array.from(new Set(raw.map(v => parseInt(v, 10)).filter(n => n > 0)));
  }
  try {
    const arr = JSON.parse(raw || '[]');
    if (Array.isArray(arr)) return Array.from(new Set(arr.map(v => parseInt(v, 10)).filter(n => n > 0)));
  } catch (e) { /* ignore */ }
  return [];
}

function getConvRpConfig(db, convId) {
  ensureRpTables(db);
  const row = queryOne(db, 'SELECT * FROM ai_conv_rp_config WHERE conversation_id = ?', [convId]);
  if (!row) {
    return {
      conversation_id: convId,
      persona_id: null,
      prefill: '',
      hud_enabled: 0,
      hud_prompt: '',
      vn_mode: 0,
      group_muted: []
    };
  }
  return {
    conversation_id: row.conversation_id,
    persona_id: row.persona_id || null,
    prefill: String(row.prefill || ''),
    hud_enabled: row.hud_enabled ? 1 : 0,
    hud_prompt: String(row.hud_prompt || ''),
    vn_mode: row.vn_mode ? 1 : 0,
    group_muted: parseMutedList(row.group_muted)
  };
}

function saveConvRpConfig(db, convId, patch = {}) {
  ensureRpTables(db);
  const cur = getConvRpConfig(db, convId);
  const personaId = patch.persona_id !== undefined
    ? (parseInt(patch.persona_id, 10) || null)
    : cur.persona_id;
  const prefill = patch.prefill !== undefined
    ? String(patch.prefill || '').slice(0, 1000)
    : cur.prefill;
  const hudEnabled = patch.hud_enabled !== undefined
    ? (patch.hud_enabled === true || patch.hud_enabled === 1 || patch.hud_enabled === '1' ? 1 : 0)
    : cur.hud_enabled;
  const hudPrompt = patch.hud_prompt !== undefined
    ? String(patch.hud_prompt || '').trim().slice(0, 1000)
    : cur.hud_prompt;
  const vnMode = patch.vn_mode !== undefined
    ? (patch.vn_mode === true || patch.vn_mode === 1 || patch.vn_mode === '1' ? 1 : 0)
    : cur.vn_mode;
  const groupMuted = patch.group_muted !== undefined
    ? parseMutedList(patch.group_muted)
    : cur.group_muted;

  const exist = queryOne(db, 'SELECT conversation_id FROM ai_conv_rp_config WHERE conversation_id = ?', [convId]);
  if (exist) {
    db.run(
      `UPDATE ai_conv_rp_config
       SET persona_id = ?, prefill = ?, hud_enabled = ?, hud_prompt = ?, vn_mode = ?, group_muted = ?, updated_at = CURRENT_TIMESTAMP
       WHERE conversation_id = ?`,
      [personaId, prefill, hudEnabled, hudPrompt, vnMode, JSON.stringify(groupMuted), convId]
    );
  } else {
    db.run(
      `INSERT INTO ai_conv_rp_config (conversation_id, persona_id, prefill, hud_enabled, hud_prompt, vn_mode, group_muted)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [convId, personaId, prefill, hudEnabled, hudPrompt, vnMode, JSON.stringify(groupMuted)]
    );
  }
  saveDatabase();
  return getConvRpConfig(db, convId);
}

// ============ 消息标记（对 AI 隐藏） ============

function setMessageHidden(db, messageId, hidden) {
  ensureRpTables(db);
  const val = hidden ? 1 : 0;
  const exist = queryOne(db, 'SELECT message_id FROM ai_message_flags WHERE message_id = ?', [messageId]);
  if (exist) {
    db.run('UPDATE ai_message_flags SET hidden_from_ai = ?, updated_at = CURRENT_TIMESTAMP WHERE message_id = ?', [val, messageId]);
  } else {
    db.run('INSERT INTO ai_message_flags (message_id, hidden_from_ai) VALUES (?, ?)', [messageId, val]);
  }
  saveDatabase();
  return val;
}

function getHiddenMessageSet(db, convId) {
  ensureRpTables(db);
  const rows = queryAll(
    db,
    `SELECT f.message_id FROM ai_message_flags f
     JOIN ai_messages m ON m.id = f.message_id
     WHERE m.conversation_id = ? AND f.hidden_from_ai = 1`,
    [convId]
  );
  return new Set(rows.map(r => r.message_id));
}

// ============ 世界书时序（Sticky / Cooldown / Delay / Exclude Recursion） ============

function getWorldBookTimingMap(db, convId) {
  ensureRpTables(db);
  const rows = queryAll(
    db,
    `SELECT t.entry_id, t.sticky, t.cooldown, t.delay, t.exclude_recursion
     FROM ai_world_book_timing t
     JOIN ai_world_book w ON w.id = t.entry_id
     WHERE w.conversation_id = ?`,
    [convId]
  );
  const map = new Map();
  rows.forEach(r => {
    map.set(r.entry_id, {
      sticky: Math.max(0, parseInt(r.sticky, 10) || 0),
      cooldown: Math.max(0, parseInt(r.cooldown, 10) || 0),
      delay: Math.max(0, parseInt(r.delay, 10) || 0),
      exclude_recursion: r.exclude_recursion ? 1 : 0
    });
  });
  return map;
}

function saveWorldBookTiming(db, entryId, timing = {}) {
  ensureRpTables(db);
  const id = parseInt(entryId, 10) || 0;
  if (!id) return;
  const sticky = Math.min(Math.max(parseInt(timing.sticky, 10) || 0, 0), 50);
  const cooldown = Math.min(Math.max(parseInt(timing.cooldown, 10) || 0, 0), 50);
  const delay = Math.min(Math.max(parseInt(timing.delay, 10) || 0, 0), 100);
  const excludeRec = timing.exclude_recursion === true || timing.exclude_recursion === 1 || timing.exclude_recursion === '1' ? 1 : 0;

  const exist = queryOne(db, 'SELECT entry_id FROM ai_world_book_timing WHERE entry_id = ?', [id]);
  if (exist) {
    db.run(
      'UPDATE ai_world_book_timing SET sticky = ?, cooldown = ?, delay = ?, exclude_recursion = ?, updated_at = CURRENT_TIMESTAMP WHERE entry_id = ?',
      [sticky, cooldown, delay, excludeRec, id]
    );
  } else {
    db.run(
      'INSERT INTO ai_world_book_timing (entry_id, sticky, cooldown, delay, exclude_recursion) VALUES (?, ?, ?, ?, ?)',
      [id, sticky, cooldown, delay, excludeRec]
    );
  }
}

function getWorldBookStateMap(db, convId) {
  ensureRpTables(db);
  const rows = queryAll(db, 'SELECT entry_id, last_triggered_turn FROM ai_world_book_state WHERE conversation_id = ?', [convId]);
  const map = new Map();
  rows.forEach(r => map.set(r.entry_id, Number(r.last_triggered_turn)));
  return map;
}

function recordWorldBookTriggers(db, convId, entryIds, currentTurn) {
  ensureRpTables(db);
  if (!Array.isArray(entryIds) || !entryIds.length) return;
  const turn = Math.max(0, parseInt(currentTurn, 10) || 0);
  entryIds.forEach(eid => {
    const id = parseInt(eid, 10);
    if (!id) return;
    db.run(
      `INSERT INTO ai_world_book_state (conversation_id, entry_id, last_triggered_turn)
       VALUES (?, ?, ?)
       ON CONFLICT(conversation_id, entry_id) DO UPDATE SET last_triggered_turn = excluded.last_triggered_turn`,
      [convId, id, turn]
    );
  });
}

// ============ 群聊自然点名（Natural Mode） ============

function pickNaturalGroupSpeakers(members, mutedIds, userMsg, lastSpeakerRoleId) {
  const mutedSet = new Set((mutedIds || []).map(v => parseInt(v, 10)));
  const active = (members || []).filter(m => m && !mutedSet.has(m.id));
  if (!active.length) return [];

  const text = String(userMsg || '');
  const lower = text.toLowerCase();

  // 1) 显式 @角色名（按出现顺序，最多 2 位）
  const atMatches = [];
  active.forEach(m => {
    const name = String(m.name || '').trim();
    if (!name) return;
    const idx = lower.indexOf('@' + name.toLowerCase());
    if (idx !== -1) atMatches.push({ m, idx });
  });
  if (atMatches.length) {
    atMatches.sort((a, b) => a.idx - b.idx);
    return atMatches.slice(0, 2).map(x => x.m);
  }

  // 2) 正文中直接提及角色名（最多 1 位，选最先提及者；忽略 1 字过短名称防误触发）
  const nameMatches = [];
  active.forEach(m => {
    const name = String(m.name || '').trim();
    if (name.length < 2) return;
    const idx = lower.indexOf(name.toLowerCase());
    if (idx !== -1) nameMatches.push({ m, idx });
  });
  if (nameMatches.length) {
    nameMatches.sort((a, b) => a.idx - b.idx);
    return [nameMatches[0].m];
  }

  // 3) 无人提及时挑 1 位（尽量避免与上一轮同一人连发）
  const others = active.filter(m => !lastSpeakerRoleId || m.id !== lastSpeakerRoleId);
  const pool = others.length ? others : active;
  return [pool[Math.floor(Math.random() * pool.length)]];
}

module.exports = {
  ensureRpTables,
  listPersonas,
  savePersona,
  deletePersona,
  resolvePersona,
  getConvRpConfig,
  saveConvRpConfig,
  setMessageHidden,
  getHiddenMessageSet,
  getWorldBookTimingMap,
  saveWorldBookTiming,
  getWorldBookStateMap,
  recordWorldBookTriggers,
  pickNaturalGroupSpeakers,
  DEFAULT_HUD_INSTRUCTION
};
