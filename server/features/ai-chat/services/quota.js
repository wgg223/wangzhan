/**
 * AI 聊天配额：双维度限额（次数 ai_quota + Token 伴随表 ai_token_quota）+ 每日重置 + 管理员/自有 API 豁免
 * 注：不修改 ai_quota 表结构（零 ALTER TABLE）；若检测到历史脏数据把 Token 误写入 ai_quota.total_used，自动迁移至 ai_token_quota 并修复计数。
 */
const { queryOne } = require('../../../core/db/database');
const { getSettings } = require('../../../core/utils/settings');
const { isAdminRole } = require('../../../core/security/auth');

const ensuredDbs = new WeakSet();

// 本地时区日期（YYYY-MM-DD）：每日配额按服务器本地零点重置，避免 UTC 日期导致东八区用户早 8 点才重置
function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// 幂等建表：确保旧库也拥有 ai_token_quota 伴随表（按 db 实例缓存，避免重复 DDL）
function ensureTokenQuotaTable(db) {
  if (!db || ensuredDbs.has(db)) return;
  db.run(`CREATE TABLE IF NOT EXISTS ai_token_quota (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE,
    daily_token_limit INTEGER DEFAULT 0,
    daily_tokens_used INTEGER DEFAULT 0,
    total_token_limit INTEGER DEFAULT 0,
    total_tokens_used INTEGER DEFAULT 0,
    cached_tokens_total INTEGER DEFAULT 0,
    last_reset_date TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
  ensuredDbs.add(db);
}

// 获取次数配额行（不存在则按设置默认值自动创建）
function getQuotaRow(db, userId) {
  const settings = getSettings(db);
  let row = queryOne(db, 'SELECT * FROM ai_quota WHERE user_id = ?', [userId]);
  if (!row) {
    db.run('INSERT INTO ai_quota (user_id, daily_limit, total_limit, last_reset_date) VALUES (?, ?, ?, ?)',
      [userId,
        parseInt(settings.ai_default_daily_limit, 10) || 50,
        parseInt(settings.ai_default_total_limit, 10) || 1000,
        todayStr()]);
    row = queryOne(db, 'SELECT * FROM ai_quota WHERE user_id = ?', [userId]);
  }
  // 跨天重置
  if (row.last_reset_date !== todayStr()) {
    db.run('UPDATE ai_quota SET daily_used = 0, last_reset_date = ? WHERE id = ?', [todayStr(), row.id]);
    row.daily_used = 0;
    row.last_reset_date = todayStr();
  }
  return row;
}

// 获取 Token 配额行（首次创建时自动检测并自愈历史误写入 ai_quota.total_used 的 Token 数据）
function getTokenQuotaRow(db, userId) {
  ensureTokenQuotaTable(db);
  const settings = getSettings(db);
  let tRow = queryOne(db, 'SELECT * FROM ai_token_quota WHERE user_id = ?', [userId]);
  if (!tRow) {
    let seedTotalTokens = 0;
    const countRow = queryOne(db, 'SELECT * FROM ai_quota WHERE user_id = ?', [userId]);
    if (countRow && countRow.total_used > Math.max(countRow.daily_used || 0, 20)) {
      const msgRow = queryOne(
        db,
        `SELECT COUNT(*) AS c FROM ai_messages m
         JOIN ai_conversations c ON c.id = m.conversation_id
         WHERE c.user_id = ? AND m.role = 'assistant'`,
        [userId]
      );
      const actualCount = (msgRow && Number(msgRow.c)) || 0;
      if (countRow.total_used > actualCount * 5) {
        seedTotalTokens = Number(countRow.total_used) || 0;
        const repairedCount = Math.max(actualCount, Number(countRow.daily_used) || 0);
        db.run('UPDATE ai_quota SET total_used = ? WHERE id = ?', [repairedCount, countRow.id]);
      }
    }
    const defaultDailyTok = Math.max(parseInt(settings.ai_default_daily_token_limit, 10) || 0, 0);
    const defaultTotalTok = Math.max(parseInt(settings.ai_default_total_token_limit, 10) || 0, 0);
    db.run(
      `INSERT OR IGNORE INTO ai_token_quota
       (user_id, daily_token_limit, daily_tokens_used, total_token_limit, total_tokens_used, cached_tokens_total, last_reset_date)
       VALUES (?, ?, 0, ?, ?, 0, ?)`,
      [userId, defaultDailyTok, defaultTotalTok, seedTotalTokens, todayStr()]
    );
    tRow = queryOne(db, 'SELECT * FROM ai_token_quota WHERE user_id = ?', [userId]);
  }
  // 跨天重置
  if (tRow && tRow.last_reset_date !== todayStr()) {
    db.run('UPDATE ai_token_quota SET daily_tokens_used = 0, last_reset_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [todayStr(), tRow.id]);
    tRow.daily_tokens_used = 0;
    tRow.last_reset_date = todayStr();
  }
  return tRow;
}

// 进程内按用户记录在途 AI 生成请求，防止并发流式请求绕过每日/总量限额
const inFlightByUser = new Map();

function getInFlightCount(userId) {
  return inFlightByUser.get(userId) || 0;
}

function acquireInFlight(userId) {
  inFlightByUser.set(userId, getInFlightCount(userId) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = getInFlightCount(userId) - 1;
    if (next <= 0) inFlightByUser.delete(userId);
    else inFlightByUser.set(userId, next);
  };
}

/**
 * 检查配额是否可用（双维度：次数 + Token）
 * 豁免：管理员，或本次走用户自己的 API（ownApi=true，自填模型）——不限额、不消费
 * @returns {{ok: boolean, unlimited: boolean, quota: Object, reason?: string}}
 */
function checkQuota(db, user, opts = {}) {
  const tRow = user && user.id ? getTokenQuotaRow(db, user.id) : null;
  const tokFields = {
    dailyTokenLimit: tRow ? (Number(tRow.daily_token_limit) || 0) : 0,
    dailyTokensUsed: tRow ? (Number(tRow.daily_tokens_used) || 0) : 0,
    totalTokenLimit: tRow ? (Number(tRow.total_token_limit) || 0) : 0,
    totalTokensUsed: tRow ? (Number(tRow.total_tokens_used) || 0) : 0,
    cachedTokensTotal: tRow ? (Number(tRow.cached_tokens_total) || 0) : 0
  };
  tokFields.remainingTokens = tokFields.dailyTokenLimit > 0
    ? Math.max(0, tokFields.dailyTokenLimit - tokFields.dailyTokensUsed)
    : null;

  if (isAdminRole(user) || opts.ownApi) {
    return {
      ok: true,
      unlimited: true,
      quota: Object.assign({ dailyLimit: 0, dailyUsed: 0, remaining: 0, totalLimit: 0, totalUsed: 0 }, tokFields)
    };
  }
  const row = getQuotaRow(db, user.id);
  const inFlight = getInFlightCount(user.id);
  const effectiveDaily = row.daily_used + inFlight;
  const effectiveTotal = row.total_used + inFlight;
  const quota = Object.assign({
    dailyLimit: row.daily_limit,
    dailyUsed: row.daily_used,
    totalLimit: row.total_limit,
    totalUsed: row.total_used,
    remaining: Math.max(0, row.daily_limit - effectiveDaily)
  }, tokFields);

  if (effectiveDaily >= row.daily_limit) {
    return {
      ok: false,
      unlimited: false,
      quota,
      reason: inFlight > 0 && row.daily_used < row.daily_limit
        ? '您有正在进行的对话请求已占满今日剩余配额，请等待当前回复完成'
        : '今日对话次数已用完，请明天再试或联系管理员提高限额'
    };
  }
  if (effectiveTotal >= row.total_limit) {
    return { ok: false, unlimited: false, quota, reason: '累计对话次数已达上限，请联系管理员' };
  }
  if (tokFields.dailyTokenLimit > 0 && tokFields.dailyTokensUsed >= tokFields.dailyTokenLimit) {
    return {
      ok: false,
      unlimited: false,
      quota,
      reason: '今日 Token 消耗已达上限，请明天再试、切换省流模式或使用自有 API'
    };
  }
  if (tokFields.totalTokenLimit > 0 && tokFields.totalTokensUsed >= tokFields.totalTokenLimit) {
    return {
      ok: false,
      unlimited: false,
      quota,
      reason: '累计 Token 消耗已达上限，请联系管理员或使用自有 API'
    };
  }
  return { ok: true, unlimited: false, quota };
}

/**
 * 原子检查并占用一个在途配额名额，返回带幂等 release() 的结果对象
 */
function acquireQuotaSlot(db, user, opts = {}) {
  const res = checkQuota(db, user, opts);
  if (!res.ok) return { ...res, release: () => {} };
  if (res.unlimited) return { ...res, release: () => {} };
  const release = acquireInFlight(user.id);
  return { ...res, release };
}

/**
 * 消费配额：次数只写入 ai_quota（修复此前 total_used 混入 Token 的单位 bug）；
 * Token 与缓存命中写入 ai_token_quota 伴随表。
 * 管理员或走用户自己的 API（ownApi=true）时不消费。
 */
function consumeQuota(db, user, { tokens = 0, cachedTokens = 0, count = true, ownApi = false } = {}) {
  if (isAdminRole(user) || ownApi) return;
  const row = getQuotaRow(db, user.id);
  const countDelta = count ? 1 : 0;
  if (countDelta > 0) {
    db.run('UPDATE ai_quota SET daily_used = daily_used + ?, total_used = total_used + ? WHERE id = ?',
      [countDelta, countDelta, row.id]);
  }
  const tokDelta = Math.max(0, parseInt(tokens, 10) || 0);
  const cacheDelta = Math.max(0, parseInt(cachedTokens, 10) || 0);
  if (tokDelta > 0 || cacheDelta > 0) {
    const tRow = getTokenQuotaRow(db, user.id);
    if (tRow) {
      db.run(
        `UPDATE ai_token_quota
         SET daily_tokens_used = daily_tokens_used + ?,
             total_tokens_used = total_tokens_used + ?,
             cached_tokens_total = cached_tokens_total + ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [tokDelta, tokDelta, cacheDelta, tRow.id]
      );
    }
  }
}

module.exports = {
  ensureTokenQuotaTable,
  getQuotaRow,
  getTokenQuotaRow,
  checkQuota,
  acquireQuotaSlot,
  getInFlightCount,
  consumeQuota,
  todayStr
};
