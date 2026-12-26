/**
 * Quick Replies 快捷回复组服务（兼容 SillyTavern Quick Replies JSON 导入）
 */
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');

const ensured = new WeakSet();
function ensureQuickReplyTable(db) {
  if (!db || ensured.has(db)) return;
  try {
    db.run(`CREATE TABLE IF NOT EXISTS ai_quick_replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      set_name TEXT NOT NULL,
      scope TEXT DEFAULT 'global',
      role_id INTEGER DEFAULT 0,
      items_json TEXT DEFAULT '[]',
      enabled INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);
  } catch (e) { /* ignore */ }
  ensured.add(db);
}

function normalizeItems(raw) {
  const arr = Array.isArray(raw) ? raw : [];
  return arr.slice(0, 60).map((it, idx) => {
    if (!it || typeof it !== 'object') return null;
    const label = String(it.label || it.title || it.name || ('快捷 ' + (idx + 1))).trim().slice(0, 40);
    const message = String(it.message || it.content || it.command || '').trim().slice(0, 4000);
    if (!message) return null;
    return {
      id: String(it.id || ('qr_' + idx)).slice(0, 40),
      label,
      message,
      icon: String(it.icon || '').slice(0, 8),
      autoSend: it.autoSend !== false
    };
  }).filter(Boolean);
}

function importStQuickRepliesJson(raw) {
  const src = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!src || typeof src !== 'object') throw new Error('无效的 Quick Replies JSON');
  const setName = String(src.name || src.set_name || '导入快捷回复').trim().slice(0, 80);
  const qrList = Array.isArray(src.qrList) ? src.qrList : (Array.isArray(src.items) ? src.items : []);
  const items = normalizeItems(qrList.map(q => ({
    label: q.label || q.title || q.message,
    message: q.message || q.command || '',
    icon: q.icon || '',
    autoSend: !q.preventAutoExecute
  })));
  return { set_name: setName, items };
}

function listQuickReplies(db, userId, roleId = 0) {
  ensureQuickReplyTable(db);
  const rId = parseInt(roleId, 10) || 0;
  return queryAll(db, `
    SELECT * FROM ai_quick_replies
    WHERE user_id = ? AND (scope = 'global' OR (? > 0 AND role_id = ?))
    ORDER BY sort_order ASC, id ASC
  `, [userId, rId, rId]).map(r => {
    let items = [];
    try { items = JSON.parse(r.items_json || '[]'); } catch (e) { items = []; }
    return Object.assign({}, r, { items });
  });
}

function saveQuickReplySet(db, userId, payload = {}) {
  ensureQuickReplyTable(db);
  const id = parseInt(payload.id, 10) || 0;
  const setName = String(payload.set_name || payload.name || '快捷回复').trim().slice(0, 80);
  const scope = payload.scope === 'character' ? 'character' : 'global';
  const roleId = scope === 'character' ? (parseInt(payload.role_id, 10) || 0) : 0;
  const items = normalizeItems(payload.items);
  const enabled = payload.enabled === 0 || payload.enabled === false ? 0 : 1;
  if (id) {
    const exist = queryOne(db, 'SELECT id FROM ai_quick_replies WHERE id = ? AND user_id = ?', [id, userId]);
    if (!exist) throw Object.assign(new Error('快捷回复组不存在'), { status: 404 });
    db.run('UPDATE ai_quick_replies SET set_name = ?, scope = ?, role_id = ?, items_json = ?, enabled = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [setName, scope, roleId, JSON.stringify(items), enabled, id]);
    saveDatabase();
    return Object.assign({}, queryOne(db, 'SELECT * FROM ai_quick_replies WHERE id = ?', [id]), { items });
  }
  db.run('INSERT INTO ai_quick_replies (user_id, set_name, scope, role_id, items_json, enabled) VALUES (?, ?, ?, ?, ?, ?)',
    [userId, setName, scope, roleId, JSON.stringify(items), enabled]);
  const ins = queryOne(db, 'SELECT * FROM ai_quick_replies WHERE id = last_insert_rowid()');
  saveDatabase();
  return Object.assign({}, ins, { items });
}

function deleteQuickReplySet(db, userId, id) {
  ensureQuickReplyTable(db);
  db.run('DELETE FROM ai_quick_replies WHERE id = ? AND user_id = ?', [parseInt(id, 10) || 0, userId]);
  saveDatabase();
  return true;
}

module.exports = {
  ensureQuickReplyTable,
  normalizeItems,
  importStQuickRepliesJson,
  listQuickReplies,
  saveQuickReplySet,
  deleteQuickReplySet
};
