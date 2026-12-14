/**
 * 数据库查询辅助函数
 * 兼容 better-sqlite3 和 sql.js 两种驱动
 *
 * 优化：better-sqlite3 模式下缓存 prepared statement，
 *       相同 SQL 直接复用已编译语句，避免重复解析开销。
 *       缓存上限 500 条（LRU 淘汰），防止 SQL 模板爆炸时内存失控。
 */

let useNativeSql = false;

// better-sqlite3 prepared statement 缓存（Map<sql, Statement>）
// 使用 Map 的天然插入顺序：最近访问的条目删除后重新插入即移到末尾，
// 超限时删除最早的条目（FIFO 近似 LRU），无需额外链表。
const stmtCache = new Map();
const STMT_CACHE_MAX = 1000;

/**
 * 获取缓存的 prepared statement（仅 better-sqlite3 模式使用）
 * @param {Object} dbInstance - better-sqlite3 数据库实例
 * @param {string} sql - SQL 查询语句
 * @returns {Object} prepared statement
 */
function getCachedStmt(dbInstance, sql) {
  let stmt = stmtCache.get(sql);
  if (stmt) {
    // 移到末尾（最近使用）
    stmtCache.delete(sql);
    stmtCache.set(sql, stmt);
    return stmt;
  }
  // 缓存未命中：编译新语句
  stmt = dbInstance.prepare(sql);
  if (stmtCache.size >= STMT_CACHE_MAX) {
    // 淘汰最早的条目
    const oldestKey = stmtCache.keys().next().value;
    stmtCache.delete(oldestKey);
  }
  stmtCache.set(sql, stmt);
  return stmt;
}

/**
 * 清空 prepared statement 缓存（数据库关闭/重建时调用）
 */
function clearStmtCache() {
  stmtCache.clear();
}

function setUseNativeSql(value) {
  useNativeSql = value;
  if (!value) {
    clearStmtCache(); // 切换到 sql.js 模式时清空缓存
  }
}

/**
 * 查询单条记录
 * @param {Object} dbInstance - 数据库实例
 * @param {string} sql - SQL 查询语句
 * @param {Array} params - 查询参数
 * @returns {Object|null} 查询结果对象或 null
 */
function queryOne(dbInstance, sql, params = []) {
  try {
    if (useNativeSql) {
      return getCachedStmt(dbInstance, sql).get(params) || null;
    } else {
      const stmt = dbInstance.prepare(sql);
      try {
        if (params.length > 0) {
          stmt.bind(params);
        }
        if (stmt.step()) {
          const columns = stmt.getColumnNames();
          const values = stmt.get();
          const result = {};
          columns.forEach((col, index) => {
            result[col] = values[index];
          });
          return result;
        }
        return null;
      } finally {
        stmt.free(); // 异常路径也释放，防 WASM 内存泄漏
      }
    }
  } catch (err) {
    console.error('查询单条记录失败:', err.message, 'SQL:', sql);
    return null;
  }
}

/**
 * 查询多条记录
 * @param {Object} dbInstance - 数据库实例
 * @param {string} sql - SQL 查询语句
 * @param {Array} params - 查询参数
 * @returns {Array} 查询结果数组
 */
function queryAll(dbInstance, sql, params = []) {
  try {
    if (useNativeSql) {
      return getCachedStmt(dbInstance, sql).all(params);
    } else {
      const stmt = dbInstance.prepare(sql);
      try {
        if (params.length > 0) {
          stmt.bind(params);
        }
        const results = [];
        while (stmt.step()) {
          const columns = stmt.getColumnNames();
          const values = stmt.get();
          const row = {};
          columns.forEach((col, index) => {
            row[col] = values[index];
          });
          results.push(row);
        }
        return results;
      } finally {
        stmt.free(); // 异常路径也释放，防 WASM 内存泄漏
      }
    }
  } catch (err) {
    console.error('查询多条记录失败:', err.message, 'SQL:', sql);
    return [];
  }
}

/**
 * 执行写操作（INSERT/UPDATE/DELETE），使用缓存的 prepared statement
 * @param {Object} dbInstance - 数据库实例
 * @param {string} sql - SQL 语句
 * @param {Array} params - 参数
 * @returns {Object} better-sqlite3 的 RunResult 或 sql.js 的变更结果
 */
function runStmt(dbInstance, sql, params = []) {
  try {
    const res = useNativeSql
      ? getCachedStmt(dbInstance, sql).run(params)
      : dbInstance.run(sql, params);
    if (/\b(user_permissions|permissions)\b/i.test(sql) && /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)) {
      try { require('../middlewares/auth').invalidateUserPermCache(); } catch (e) { /* 启动初期忽略 */ }
    }
    return res;
  } catch (err) {
    // duplicate column name 是迁移正常噪音，静默
    if (err.message && err.message.includes('duplicate column name')) {
      return null;
    }
    console.error('执行写操作失败:', err.message, 'SQL:', sql);
    throw err;
  }
}

/**
 * 生成唯一用户 ID
 * @param {Object} db - 数据库实例
 * @returns {string} 8位唯一ID
 */
function generateUid(db) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let uid;
  let attempts = 0;
  do {
    uid = '';
    for (let i = 0; i < 8; i++) {
      uid += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    const existing = queryOne(db, 'SELECT id FROM users WHERE uid = ?', [uid]);
    if (!existing) return uid;
    attempts++;
  } while (attempts < 100);
  return uid + Date.now().toString(36).slice(-4).toUpperCase();
}

/**
 * 为新用户授予默认权限（注册 / 后台创建 / 批量导入 / OAuth 登录统一入口）
 * 默认集（3 项基础访问，与未登录直查主页与文章保持一致）：
 *   - homepage.access / articles.access / articles.detail.access
 * 其余子模块（社区 / 小说 / 图片分享 / AI / 表格等）默认隔离，需经申请或授权后访问。
 * @param {Object} db - 数据库实例
 * @param {number} userId - 用户ID
 * @param {number} grantedBy - 授权者ID
 */
function grantDefaultPermissions(db, userId, grantedBy) {
  const defaultPerms = [
    'homepage.access', 'articles.access', 'articles.detail.access'
  ];
  // 使用事务包裹批量插入，减少 WAL 检查点开销
  if (useNativeSql && db.transaction) {
    const insertMany = db.transaction(() => {
      defaultPerms.forEach(perm => {
        runStmt(db, 'INSERT OR IGNORE INTO user_permissions (user_id, perm_key, granted_by) VALUES (?, ?, ?)',
          [userId, perm, grantedBy]);
      });
    });
    insertMany();
  } else {
    defaultPerms.forEach(perm => {
      db.run('INSERT OR IGNORE INTO user_permissions (user_id, perm_key, granted_by) VALUES (?, ?, ?)',
        [userId, perm, grantedBy]);
    });
  }
  try { require('../middlewares/auth').invalidateUserPermCache(userId); } catch (e) { /* 启动初期忽略 */ }
}

/**
 * 管理员最小权限集：自动创建 / 晋升管理员时授予（严格最小化原则）
 * - 基础访问（与普通用户一致）：homepage.access / articles.access / articles.detail.access
 * - permissions.approve：权限审批职责（仅默认拥有审批权，访问后台「我的审批」处理下级申请）
 * 注意：原默认授予的 users.manage 与 site_stats.view 等其余管理权限不再自动授予，
 *       均需管理员本人在权限申请通道自行申请并走审批链。
 */
function grantAdminDefaultPermissions(db, userId, grantedBy) {
  const adminDefaultPerms = [
    'homepage.access', 'articles.access', 'articles.detail.access',
    'permissions.approve'
  ];
  // 使用事务包裹批量插入
  if (useNativeSql && db.transaction) {
    const insertMany = db.transaction(() => {
      adminDefaultPerms.forEach(perm => {
        runStmt(db, 'INSERT OR IGNORE INTO user_permissions (user_id, perm_key, granted_by) VALUES (?, ?, ?)',
          [userId, perm, grantedBy]);
      });
    });
    insertMany();
  } else {
    adminDefaultPerms.forEach(perm => {
      db.run('INSERT OR IGNORE INTO user_permissions (user_id, perm_key, granted_by) VALUES (?, ?, ?)',
        [userId, perm, grantedBy]);
    });
  }
  try { require('../middlewares/auth').invalidateUserPermCache(userId); } catch (e) { /* 启动初期忽略 */ }
}

module.exports = {
  setUseNativeSql,
  queryOne,
  queryAll,
  runStmt,
  clearStmtCache,
  generateUid,
  grantDefaultPermissions,
  grantAdminDefaultPermissions
};
