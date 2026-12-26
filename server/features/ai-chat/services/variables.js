/**
 * 会话级变量系统（setvar / getvar / incvar / decvar / addvar，按分支隔离）
 * 零 ALTER TABLE：落入伴随表 ai_conv_vars
 */
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');

const ensured = new WeakSet();
function ensureVarsTable(db) {
  if (!db || ensured.has(db)) return;
  try {
    db.run(`CREATE TABLE IF NOT EXISTS ai_conv_vars (
      conversation_id INTEGER NOT NULL,
      branch_id INTEGER NOT NULL DEFAULT 0,
      var_key TEXT NOT NULL,
      var_value TEXT DEFAULT '',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (conversation_id, branch_id, var_key),
      FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
    )`);
  } catch (e) { /* ignore */ }
  ensured.add(db);
}

function cleanKey(k) {
  return String(k || '').trim().slice(0, 80);
}

function getConvVars(db, convId, branchId = 0) {
  if (!db || !convId) return {};
  ensureVarsTable(db);
  const rows = queryAll(db, 'SELECT var_key, var_value FROM ai_conv_vars WHERE conversation_id = ? AND branch_id = ? ORDER BY var_key ASC',
    [convId, parseInt(branchId, 10) || 0]);
  const map = {};
  rows.forEach(r => { map[r.var_key] = r.var_value == null ? '' : String(r.var_value); });
  return map;
}

function setConvVar(db, convId, branchId, key, value) {
  const k = cleanKey(key);
  if (!db || !convId || !k) return '';
  ensureVarsTable(db);
  const bId = parseInt(branchId, 10) || 0;
  const v = String(value == null ? '' : value).slice(0, 4000);
  const exist = queryOne(db, 'SELECT var_key FROM ai_conv_vars WHERE conversation_id = ? AND branch_id = ? AND var_key = ?', [convId, bId, k]);
  if (exist) {
    db.run('UPDATE ai_conv_vars SET var_value = ?, updated_at = CURRENT_TIMESTAMP WHERE conversation_id = ? AND branch_id = ? AND var_key = ?', [v, convId, bId, k]);
  } else {
    db.run('INSERT INTO ai_conv_vars (conversation_id, branch_id, var_key, var_value) VALUES (?, ?, ?, ?)', [convId, bId, k, v]);
  }
  saveDatabase();
  return v;
}

function deleteConvVar(db, convId, branchId, key) {
  const k = cleanKey(key);
  if (!db || !convId || !k) return false;
  ensureVarsTable(db);
  db.run('DELETE FROM ai_conv_vars WHERE conversation_id = ? AND branch_id = ? AND var_key = ?', [convId, parseInt(branchId, 10) || 0, k]);
  saveDatabase();
  return true;
}

function clearConvVars(db, convId, branchId) {
  if (!db || !convId) return;
  ensureVarsTable(db);
  db.run('DELETE FROM ai_conv_vars WHERE conversation_id = ? AND branch_id = ?', [convId, parseInt(branchId, 10) || 0]);
  saveDatabase();
}

function copyVarsToBranch(db, convId, fromBranchId, toBranchId) {
  if (!db || !convId || !toBranchId) return 0;
  ensureVarsTable(db);
  const rows = queryAll(db, 'SELECT var_key, var_value FROM ai_conv_vars WHERE conversation_id = ? AND branch_id = ?',
    [convId, parseInt(fromBranchId, 10) || 0]);
  rows.forEach(r => {
    db.run('INSERT OR REPLACE INTO ai_conv_vars (conversation_id, branch_id, var_key, var_value) VALUES (?, ?, ?, ?)',
      [convId, parseInt(toBranchId, 10) || 0, r.var_key, r.var_value]);
  });
  return rows.length;
}

/**
 * 在文本中执行变量宏替换（兼容 ST 双冒号格式）
 *   {{setvar::k::v}} -> 写入并返回空串
 *   {{getvar::k}} -> 读取
 *   {{incvar::k}} / {{decvar::k}} / {{addvar::k::delta}} -> 数值运算
 */
function applyVarMacros(text, varsMap, onMutate) {
  const src = String(text == null ? '' : text);
  if (src.indexOf('var::') === -1 && src.toLowerCase().indexOf('var::') === -1) return src;
  const vars = (varsMap && typeof varsMap === 'object') ? varsMap : {};
  const mutate = (k, v) => {
    vars[k] = String(v);
    if (typeof onMutate === 'function') onMutate(k, vars[k]);
  };
  return src.replace(/\{\{(setvar|addvar|incvar|decvar|getvar)::([^:{}]+)(?:::([^{}]*))?\}\}/gi, (_, opRaw, k, arg) => {
    const op = String(opRaw || '').toLowerCase();
    const ck = cleanKey(k);
    if (!ck) return '';
    if (op === 'setvar') {
      mutate(ck, String(arg == null ? '' : arg));
      return '';
    }
    if (op === 'addvar') {
      const cur = Number(vars[ck]);
      const d = Number(arg);
      mutate(ck, (Number.isFinite(cur) ? cur : 0) + (Number.isFinite(d) ? d : 0));
      return '';
    }
    if (op === 'incvar') {
      const cur = Number(vars[ck]);
      const next = (Number.isFinite(cur) ? cur : 0) + 1;
      mutate(ck, next);
      return String(next);
    }
    if (op === 'decvar') {
      const cur = Number(vars[ck]);
      const next = (Number.isFinite(cur) ? cur : 0) - 1;
      mutate(ck, next);
      return String(next);
    }
    return Object.prototype.hasOwnProperty.call(vars, ck) ? String(vars[ck]) : '';
  });
}

module.exports = {
  ensureVarsTable,
  getConvVars,
  setConvVar,
  deleteConvVar,
  clearConvVars,
  copyVarsToBranch,
  applyVarMacros
};
