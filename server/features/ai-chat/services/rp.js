/**
 * RP 角色扮演增强服务（零 ALTER TABLE，全部使用伴随表）
 * - 玩家人设（Personas）：多套可切换人设，支持默认与按会话绑定
 * - 会话扩展配置：persona_id / prefill / hud_enabled / hud_prompt / vn_mode / group_muted
 * - 消息标记：hidden_from_ai（对 AI 隐藏）
 * - 世界书时序：sticky / cooldown / delay / exclude_recursion + 运行时轮次状态
 * - 群聊自然点名（natural）：@提及 / 正文提及 / 轮换避重 / 跳过静音
 */
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');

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
  db.run(`CREATE TABLE IF NOT EXISTS ai_conv_folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    color TEXT DEFAULT '',
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
  db.run('CREATE INDEX IF NOT EXISTS idx_ai_conv_folders_user ON ai_conv_folders(user_id)');
  db.run(`CREATE TABLE IF NOT EXISTS ai_conv_folder_items (
    conversation_id INTEGER PRIMARY KEY,
    folder_id INTEGER NOT NULL,
    FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (folder_id) REFERENCES ai_conv_folders(id) ON DELETE CASCADE
  )`);
  db.run('CREATE INDEX IF NOT EXISTS idx_ai_conv_folder_items_folder ON ai_conv_folder_items(folder_id)');
  db.run(`CREATE TABLE IF NOT EXISTS ai_default_world_book_timing (
    default_entry_id INTEGER PRIMARY KEY,
    sticky INTEGER DEFAULT 0,
    cooldown INTEGER DEFAULT 0,
    delay INTEGER DEFAULT 0,
    exclude_recursion INTEGER DEFAULT 0,
    FOREIGN KEY (default_entry_id) REFERENCES ai_default_world_book(id) ON DELETE CASCADE
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS ai_user_visual_prefs (
    user_id INTEGER PRIMARY KEY,
    user_avatar TEXT DEFAULT '',
    bg_mode TEXT DEFAULT 'none',
    bg_url TEXT DEFAULT '',
    bg_opacity INTEGER DEFAULT 24,
    bg_blur INTEGER DEFAULT 8,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS ai_user_layout_prefs (
    user_id INTEGER PRIMARY KEY,
    layout_json TEXT DEFAULT '{}',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS ai_user_image_prefs (
    user_id INTEGER PRIMARY KEY,
    provider_key TEXT DEFAULT '',
    model TEXT DEFAULT '',
    size TEXT DEFAULT '1024x1024',
    style TEXT DEFAULT '',
    negative_prompt TEXT DEFAULT '',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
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

function savePersona(db, userId, payload = {}, maxPersonasOverride) {
  ensureRpTables(db);
  const maxPersonas = Math.min(Math.max(parseInt(maxPersonasOverride, 10) || MAX_PERSONAS_PER_USER, 1), 100);
  const id = parseInt(payload.id, 10) || 0;
  const name = String(payload.name || '').trim().slice(0, 60);
  if (!name) throw Object.assign(new Error('人设名称不能为空'), { status: 400 });
  const avatar = sanitizeMediaUrl(payload.avatar);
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
  if ((cntRow && cntRow.c) >= maxPersonas) {
    throw Object.assign(new Error('最多创建 ' + maxPersonas + ' 套玩家人设'), { status: 400 });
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

// ============ 默认世界书时序伴随表 ============

function getDefaultWorldBookTimingMap(db) {
  ensureRpTables(db);
  const map = new Map();
  let rows = [];
  try {
    rows = queryAll(db, 'SELECT default_entry_id, sticky, cooldown, delay, exclude_recursion FROM ai_default_world_book_timing') || [];
  } catch (e) { return map; }
  rows.forEach(r => {
    map.set(r.default_entry_id, {
      sticky: Math.max(0, parseInt(r.sticky, 10) || 0),
      cooldown: Math.max(0, parseInt(r.cooldown, 10) || 0),
      delay: Math.max(0, parseInt(r.delay, 10) || 0),
      exclude_recursion: r.exclude_recursion ? 1 : 0
    });
  });
  return map;
}

function saveDefaultWorldBookTiming(db, defaultEntryId, timing = {}) {
  ensureRpTables(db);
  const id = parseInt(defaultEntryId, 10) || 0;
  if (!id) return;
  const sticky = Math.min(Math.max(parseInt(timing.sticky, 10) || 0, 0), 50);
  const cooldown = Math.min(Math.max(parseInt(timing.cooldown, 10) || 0, 0), 50);
  const delay = Math.min(Math.max(parseInt(timing.delay, 10) || 0, 0), 100);
  const excludeRec = timing.exclude_recursion === true || timing.exclude_recursion === 1 || timing.exclude_recursion === '1' || timing.exclude_recursion === 'on' ? 1 : 0;

  const exist = queryOne(db, 'SELECT default_entry_id FROM ai_default_world_book_timing WHERE default_entry_id = ?', [id]);
  if (exist) {
    db.run(
      'UPDATE ai_default_world_book_timing SET sticky = ?, cooldown = ?, delay = ?, exclude_recursion = ? WHERE default_entry_id = ?',
      [sticky, cooldown, delay, excludeRec, id]
    );
  } else {
    db.run(
      'INSERT INTO ai_default_world_book_timing (default_entry_id, sticky, cooldown, delay, exclude_recursion) VALUES (?, ?, ?, ?, ?)',
      [id, sticky, cooldown, delay, excludeRec]
    );
  }
}

// ============ 会话文件夹（Folders） ============

function listConvFolders(db, userId) {
  ensureRpTables(db);
  const folders = queryAll(
    db,
    'SELECT id, user_id, name, color, sort_order, created_at FROM ai_conv_folders WHERE user_id = ? ORDER BY sort_order ASC, id ASC',
    [userId]
  ) || [];
  const items = queryAll(
    db,
    `SELECT fi.conversation_id, fi.folder_id
     FROM ai_conv_folder_items fi
     JOIN ai_conv_folders f ON f.id = fi.folder_id
     WHERE f.user_id = ?`,
    [userId]
  ) || [];
  const map = {};
  items.forEach(it => { map[it.conversation_id] = it.folder_id; });
  return { folders, map };
}

function saveConvFolder(db, userId, payload = {}) {
  ensureRpTables(db);
  const id = parseInt(payload.id, 10) || 0;
  const name = String(payload.name || '').trim().slice(0, 40);
  if (!name) throw Object.assign(new Error('文件夹名称不能为空'), { status: 400 });
  const rawColor = String(payload.color || '').trim();
  const color = /^#[0-9a-fA-F]{3,8}$/.test(rawColor) ? rawColor : '';

  if (id) {
    const exist = queryOne(db, 'SELECT id FROM ai_conv_folders WHERE id = ? AND user_id = ?', [id, userId]);
    if (!exist) throw Object.assign(new Error('文件夹不存在'), { status: 404 });
    db.run('UPDATE ai_conv_folders SET name = ?, color = ? WHERE id = ?', [name, color, id]);
    saveDatabase();
    return queryOne(db, 'SELECT id, user_id, name, color, sort_order, created_at FROM ai_conv_folders WHERE id = ?', [id]);
  }
  const cntRow = queryOne(db, 'SELECT COUNT(*) AS c FROM ai_conv_folders WHERE user_id = ?', [userId]);
  if ((cntRow && cntRow.c) >= 30) {
    throw Object.assign(new Error('最多创建 30 个会话文件夹'), { status: 400 });
  }
  db.run('INSERT INTO ai_conv_folders (user_id, name, color, sort_order) VALUES (?, ?, ?, ?)', [userId, name, color, (cntRow && cntRow.c) || 0]);
  const created = queryOne(db, 'SELECT id, user_id, name, color, sort_order, created_at FROM ai_conv_folders WHERE id = last_insert_rowid()');
  saveDatabase();
  return created;
}

function deleteConvFolder(db, userId, folderId) {
  ensureRpTables(db);
  const id = parseInt(folderId, 10) || 0;
  const exist = queryOne(db, 'SELECT id FROM ai_conv_folders WHERE id = ? AND user_id = ?', [id, userId]);
  if (!exist) return false;
  db.run('DELETE FROM ai_conv_folder_items WHERE folder_id = ?', [id]);
  db.run('DELETE FROM ai_conv_folders WHERE id = ? AND user_id = ?', [id, userId]);
  saveDatabase();
  return true;
}

function assignConvFolder(db, userId, convId, folderId) {
  ensureRpTables(db);
  const cid = parseInt(convId, 10) || 0;
  const fid = parseInt(folderId, 10) || 0;
  const conv = queryOne(db, 'SELECT id FROM ai_conversations WHERE id = ? AND user_id = ?', [cid, userId]);
  if (!conv) throw Object.assign(new Error('会话不存在'), { status: 404 });
  if (!fid) {
    db.run('DELETE FROM ai_conv_folder_items WHERE conversation_id = ?', [cid]);
    saveDatabase();
    return null;
  }
  const folder = queryOne(db, 'SELECT id FROM ai_conv_folders WHERE id = ? AND user_id = ?', [fid, userId]);
  if (!folder) throw Object.assign(new Error('文件夹不存在'), { status: 404 });
  db.run(
    `INSERT INTO ai_conv_folder_items (conversation_id, folder_id)
     VALUES (?, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET folder_id = excluded.folder_id`,
    [cid, fid]
  );
  saveDatabase();
  return fid;
}

// ============ 用户视觉偏好（自定义头像 / 聊天背景） ============

function sanitizeMediaUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(s)) {
    return s.length <= 400000 ? s : '';
  }
  const clipped = s.slice(0, 500);
  if (/^\/(uploads|assets)\//i.test(clipped) || /^https?:\/\//i.test(clipped)) {
    return clipped.replace(/["'()\\\r\n]/g, '');
  }
  return '';
}

function getUserVisualPrefs(db, userId) {
  ensureRpTables(db);
  const row = queryOne(
    db,
    'SELECT user_avatar, bg_mode, bg_url, bg_opacity, bg_blur FROM ai_user_visual_prefs WHERE user_id = ?',
    [userId]
  );
  if (!row) {
    return { user_avatar: '', bg_mode: 'none', bg_url: '', bg_opacity: 24, bg_blur: 8 };
  }
  const mode = ['none', 'role', 'custom'].includes(row.bg_mode) ? row.bg_mode : 'none';
  return {
    user_avatar: sanitizeMediaUrl(row.user_avatar),
    bg_mode: mode,
    bg_url: sanitizeMediaUrl(row.bg_url),
    bg_opacity: Math.min(Math.max(parseInt(row.bg_opacity, 10) || 24, 5), 85),
    bg_blur: Math.min(Math.max(row.bg_blur != null ? (parseInt(row.bg_blur, 10) || 0) : 8, 0), 24)
  };
}

function saveUserVisualPrefs(db, userId, patch = {}) {
  ensureRpTables(db);
  const cur = getUserVisualPrefs(db, userId);
  const userAvatar = patch.user_avatar !== undefined ? sanitizeMediaUrl(patch.user_avatar) : cur.user_avatar;
  const bgMode = patch.bg_mode !== undefined && ['none', 'role', 'custom'].includes(patch.bg_mode)
    ? patch.bg_mode
    : cur.bg_mode;
  const bgUrl = patch.bg_url !== undefined ? sanitizeMediaUrl(patch.bg_url) : cur.bg_url;
  const bgOpacity = patch.bg_opacity !== undefined
    ? Math.min(Math.max(parseInt(patch.bg_opacity, 10) || 24, 5), 85)
    : cur.bg_opacity;
  const bgBlur = patch.bg_blur !== undefined
    ? Math.min(Math.max(parseInt(patch.bg_blur, 10) || 0, 0), 24)
    : cur.bg_blur;

  db.run(
    `INSERT INTO ai_user_visual_prefs (user_id, user_avatar, bg_mode, bg_url, bg_opacity, bg_blur, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id) DO UPDATE SET
       user_avatar = excluded.user_avatar,
       bg_mode = excluded.bg_mode,
       bg_url = excluded.bg_url,
       bg_opacity = excluded.bg_opacity,
       bg_blur = excluded.bg_blur,
       updated_at = CURRENT_TIMESTAMP`,
    [userId, userAvatar, bgMode, bgUrl, bgOpacity, bgBlur]
  );
  saveDatabase();
  return getUserVisualPrefs(db, userId);
}

// ============ 用户自定义布局偏好（Layout Studio） ============

function getUserLayoutPrefs(db, userId) {
  ensureRpTables(db);
  const row = queryOne(db, 'SELECT layout_json FROM ai_user_layout_prefs WHERE user_id = ?', [userId]);
  if (!row || !row.layout_json) return {};
  try {
    const parsed = JSON.parse(row.layout_json);
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
  } catch (e) {
    return {};
  }
}

function saveUserLayoutPrefs(db, userId, layoutObj) {
  ensureRpTables(db);
  if (!layoutObj || typeof layoutObj !== 'object' || Array.isArray(layoutObj)) {
    throw Object.assign(new Error('布局数据格式无效'), { status: 400 });
  }
  const serialized = JSON.stringify(layoutObj);
  if (serialized.length > 65536) {
    throw Object.assign(new Error('布局配置超出 64KB 上限'), { status: 400 });
  }
  db.run(
    `INSERT INTO ai_user_layout_prefs (user_id, layout_json, updated_at)
     VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id) DO UPDATE SET
       layout_json = excluded.layout_json,
       updated_at = CURRENT_TIMESTAMP`,
    [userId, serialized]
  );
  saveDatabase();
  return getUserLayoutPrefs(db, userId);
}

// ============ 用户聊天内联生图偏好（与 /ai-image 共享服务商与 Key） ============

function getUserImagePrefs(db, userId) {
  ensureRpTables(db);
  const row = queryOne(
    db,
    'SELECT provider_key, model, size, style, negative_prompt FROM ai_user_image_prefs WHERE user_id = ?',
    [userId]
  );
  if (!row) {
    return { provider_key: '', model: '', size: '1024x1024', style: '', negative_prompt: '' };
  }
  const sz = /^\d{1,4}[x*]\d{1,4}$/.test(String(row.size || '').trim()) ? String(row.size).trim() : '1024x1024';
  return {
    provider_key: String(row.provider_key || '').trim().slice(0, 80),
    model: String(row.model || '').trim().slice(0, 200),
    size: sz,
    style: String(row.style || '').trim().slice(0, 80),
    negative_prompt: String(row.negative_prompt || '').trim().slice(0, 500)
  };
}

function saveUserImagePrefs(db, userId, patch = {}) {
  ensureRpTables(db);
  const cur = getUserImagePrefs(db, userId);
  const providerKey = patch.provider_key !== undefined ? String(patch.provider_key || '').trim().slice(0, 80) : cur.provider_key;
  const model = patch.model !== undefined ? String(patch.model || '').trim().slice(0, 200) : cur.model;
  const rawSize = patch.size !== undefined ? String(patch.size || '').trim() : cur.size;
  const size = /^\d{1,4}[x*]\d{1,4}$/.test(rawSize) ? rawSize : '1024x1024';
  const style = patch.style !== undefined ? String(patch.style || '').trim().slice(0, 80) : cur.style;
  const negativePrompt = patch.negative_prompt !== undefined ? String(patch.negative_prompt || '').trim().slice(0, 500) : cur.negative_prompt;

  db.run(
    `INSERT INTO ai_user_image_prefs (user_id, provider_key, model, size, style, negative_prompt, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id) DO UPDATE SET
       provider_key = excluded.provider_key,
       model = excluded.model,
       size = excluded.size,
       style = excluded.style,
       negative_prompt = excluded.negative_prompt,
       updated_at = CURRENT_TIMESTAMP`,
    [userId, providerKey, model, size, style, negativePrompt]
  );
  saveDatabase();
  return getUserImagePrefs(db, userId);
}

module.exports = {
  ensureRpTables,
  sanitizeMediaUrl,
  getUserVisualPrefs,
  saveUserVisualPrefs,
  getUserLayoutPrefs,
  saveUserLayoutPrefs,
  getUserImagePrefs,
  saveUserImagePrefs,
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
  getDefaultWorldBookTimingMap,
  saveDefaultWorldBookTiming,
  getWorldBookStateMap,
  recordWorldBookTriggers,
  pickNaturalGroupSpeakers,
  listConvFolders,
  saveConvFolder,
  deleteConvFolder,
  assignConvFolder,
  DEFAULT_HUD_INSTRUCTION
};
