/**
 * AI 聊天配额：每日/总量限额 + 每日重置 + 管理员豁免
 */
const { queryOne } = require('../../config/database');
const { getSettings } = require('../../utils/settings');
const { isAdminRole } = require('../../middlewares/auth');

// 本地时区日期（YYYY-MM-DD）：每日配额按服务器本地零点重置，避免 UTC 日期导致东八区用户早 8 点才重置
function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// 获取配额行（不存在则按设置默认值自动创建）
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
 * 检查配额是否可用
 * 豁免：管理员，或本次走用户自己的 API（ownApi=true，自填模型）——不限额、不计数
 * @returns {{ok: boolean, unlimited: boolean, quota: Object, reason?: string}}
 */
function checkQuota(db, user, opts = {}) {
  if (isAdminRole(user) || opts.ownApi) {
    return { ok: true, unlimited: true, quota: { dailyLimit: 0, dailyUsed: 0, remaining: 0, totalLimit: 0, totalUsed: 0 } };
  }
  const row = getQuotaRow(db, user.id);
  const inFlight = getInFlightCount(user.id);
  const effectiveDaily = row.daily_used + inFlight;
  const effectiveTotal = row.total_used + inFlight;
  const quota = {
    dailyLimit: row.daily_limit,
    dailyUsed: row.daily_used,
    totalLimit: row.total_limit,
    totalUsed: row.total_used,
    remaining: Math.max(0, row.daily_limit - effectiveDaily)
  };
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
 * 消费配额：成功计入次数 + token 消耗；失败只计次数
 * 管理员或走用户自己的 API（ownApi=true）时不消费
 */
function consumeQuota(db, user, { tokens = 0, count = true, ownApi = false } = {}) {
  if (isAdminRole(user) || ownApi) return;
  const row = getQuotaRow(db, user.id);
  db.run('UPDATE ai_quota SET daily_used = daily_used + ?, total_used = total_used + ? WHERE id = ?',
    [count ? 1 : 0, tokens, row.id]);
}

module.exports = { getQuotaRow, checkQuota, acquireQuotaSlot, getInFlightCount, consumeQuota, todayStr };
