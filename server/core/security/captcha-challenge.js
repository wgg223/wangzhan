/**
 * 统一安全验证挑战与通行证服务
 * 职责：
 *   1. 管理 5 类多元化图形验证码挑战的生成、指纹绑定、单次消费与限错销毁；
 *   2. 执行人机行为轨迹分析（耗时、拖拽速度波动、点选间隔）；
 *   3. 基于客户端近期风险频次动态附加轻量级 PoW（SHA-256 前导零工作量证明）；
 *   4. 签发与校验 HMAC-SHA256 限流通行证（rl_pass Cookie / X-RateLimit-Pass 头）；
 *   5. 提供表单隐形蜜罐与提交耗时校验工具，以及一次性认证/评论验证凭证。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { CAPTCHA_TYPES, generateChallengeByType } = require('../infra/captcha');
const { getSettings } = require('../utils/settings');
const { logActivity } = require('../infra/activity');

const MAX_STORE_SIZE = 10000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const TOKEN_TTL_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const RISK_WINDOW_MS = 15 * 60 * 1000;
const FORM_GUARD_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const FORM_GUARD_MIN_MS = 300;

// 挑战、一次性表单凭证、IP 风险追踪存储
const challengeStore = new Map();
const verifiedTokenStore = new Map();
const riskTracker = new Map();

// 派生 HMAC 密钥（主站与 AI 微服务共享同一 SESSION_SECRET）
let cachedHmacKey = null;
function deriveKey(rawSecret) {
  return crypto.createHash('sha256').update('security-challenge:' + rawSecret).digest();
}

function getHmacKey() {
  if (cachedHmacKey) return cachedHmacKey;
  if (process.env.SESSION_SECRET) {
    cachedHmacKey = deriveKey(process.env.SESSION_SECRET);
    return cachedHmacKey;
  }
  // 开发模式兜底：同一进程内稳定，避免重启外报错
  cachedHmacKey = deriveKey('dev-captcha-secret:' + process.cwd());
  return cachedHmacKey;
}

// 异步尝试加载 .session_secret（无阻塞、不触发 no-sync），适配独立脚本测试场景
if (!process.env.SESSION_SECRET) {
  const secretPath = path.join(__dirname, '../../../.session_secret');
  fs.promises.readFile(secretPath, 'utf8')
    .then((val) => {
      const trimmed = String(val || '').trim();
      if (trimmed.length >= 16) {
        cachedHmacKey = deriveKey(trimmed);
      }
    })
    .catch(() => { /* 无持久化密钥文件时沿用默认键 */ });
}

// 定时清理过期条目，避免内存持续增长
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [id, entry] of challengeStore.entries()) {
    if (entry.expiresAt <= now || entry.consumed) {
      challengeStore.delete(id);
    }
  }
  for (const [token, entry] of verifiedTokenStore.entries()) {
    if (entry.expiresAt <= now) {
      verifiedTokenStore.delete(token);
    }
  }
  for (const [ip, rec] of riskTracker.entries()) {
    if (now - rec.windowStart > RISK_WINDOW_MS) {
      riskTracker.delete(ip);
    }
  }
}, 2 * 60 * 1000);
if (cleanupTimer.unref) cleanupTimer.unref();

function evictOldestIfNeeded(map) {
  if (map.size < MAX_STORE_SIZE) return;
  const oldest = map.keys().next().value;
  if (oldest !== undefined) map.delete(oldest);
}

/**
 * 读取站点安全验证配置（全部读自现有 settings 表）
 * @param {Object|null} db
 */
function getSecurityConfig(db) {
  let settings = {};
  if (db) {
    try {
      settings = getSettings(db) || {};
    } catch (e) {
      settings = {};
    }
  }

  const rawTypes = String(settings.captcha_types || '')
    .split(',')
    .map((s) => s.trim())
    .filter((t) => CAPTCHA_TYPES.includes(t));
  const enabledTypes = rawTypes.length > 0 ? rawTypes : CAPTCHA_TYPES.slice();

  const rawMinutes = parseInt(settings.rate_limit_pass_minutes || '5', 10);
  const passTtlMinutes = Number.isFinite(rawMinutes)
    ? Math.min(60, Math.max(1, rawMinutes))
    : 5;

  return {
    rateLimitMode: settings.rate_limit_mode === 'block' ? 'block' : 'captcha',
    enabledTypes,
    passTtlMinutes,
    behaviorCheckEnabled: settings.captcha_behavior_check !== '0',
    powEnabled: settings.captcha_pow_enabled !== '0',
    honeypotEnabled: settings.captcha_honeypot_enabled !== '0'
  };
}

/**
 * 计算请求客户端指纹（IP + UA），防止跨环境复用挑战
 */
function getClientFingerprint(req) {
  const ip = String((req && req.ip) || '');
  const ua = String((req && req.headers && req.headers['user-agent']) || '').slice(0, 200);
  return crypto.createHash('sha256').update(ip + '|' + ua).digest('hex').slice(0, 24);
}

function getIpHash(ip) {
  return crypto.createHash('sha256').update(String(ip || '')).digest('hex').slice(0, 16);
}

function recordRiskEvent(ip, weight) {
  const key = String(ip || 'unknown');
  const now = Date.now();
  let rec = riskTracker.get(key);
  if (!rec || now - rec.windowStart > RISK_WINDOW_MS) {
    rec = { score: 0, windowStart: now };
  }
  rec.score += weight || 1;
  riskTracker.set(key, rec);
  return rec.score;
}

function getRiskScore(ip) {
  const key = String(ip || 'unknown');
  const rec = riskTracker.get(key);
  if (!rec) return 0;
  if (Date.now() - rec.windowStart > RISK_WINDOW_MS) {
    riskTracker.delete(key);
    return 0;
  }
  return rec.score;
}

/**
 * 判断二进制哈希是否满足前导 zeroBits 个比特为 0
 */
function hasLeadingZeroBits(buf, zeroBits) {
  const fullBytes = Math.floor(zeroBits / 8);
  const remBits = zeroBits % 8;
  for (let i = 0; i < fullBytes; i++) {
    if (buf[i] !== 0) return false;
  }
  if (remBits > 0) {
    const mask = 0xff << (8 - remBits);
    if ((buf[fullBytes] & mask) !== 0) return false;
  }
  return true;
}

function verifyPow(challengeId, pow, nonce) {
  if (!pow) return true;
  if (nonce === undefined || nonce === null || String(nonce).length > 32) return false;
  const digest = crypto
    .createHash('sha256')
    .update(`${challengeId}:${pow.salt}:${String(nonce)}`)
    .digest();
  return hasLeadingZeroBits(digest, pow.difficulty);
}

/**
 * 人机行为轨迹分析：识别 0ms 瞬时提交与恒定匀速机械拖动
 */
function evaluateBehavior(type, behavior, config) {
  if (!config.behaviorCheckEnabled) return { ok: true };
  if (!behavior || typeof behavior !== 'object') {
    return { ok: false, reason: '缺少行为验证数据，请手动操作完成验证' };
  }

  const durationMs = Number(behavior.durationMs);
  if (!Number.isFinite(durationMs) || durationMs < 200 || durationMs > CHALLENGE_TTL_MS) {
    return { ok: false, reason: '操作速度异常，请重新拖动或输入完成验证' };
  }

  // 键盘无障碍操作允许放行（仍需满足最小耗时）
  if (behavior.keyboard === true && durationMs >= 250) {
    return { ok: true };
  }

  if (type === 'slider' || type === 'rotate') {
    const trail = Array.isArray(behavior.trail) ? behavior.trail : [];
    if (trail.length < 4) {
      return { ok: false, reason: '操作轨迹过短，请平滑拖动滑块完成验证' };
    }
    const firstT = Number(trail[0] && trail[0][2]);
    const lastT = Number(trail[trail.length - 1] && trail[trail.length - 1][2]);
    if (!Number.isFinite(firstT) || !Number.isFinite(lastT) || lastT - firstT < 120) {
      return { ok: false, reason: '检测到异常快速拖动，请重试' };
    }
  } else if (type === 'click_order') {
    const clicks = Array.isArray(behavior.clicks) ? behavior.clicks : [];
    if (clicks.length < 3) {
      return { ok: false, reason: '请按提示依次点击目标文字' };
    }
    for (let i = 1; i < clicks.length; i++) {
      if (Number(clicks[i]) - Number(clicks[i - 1]) < 40) {
        return { ok: false, reason: '点击频率异常，请正常依次点选' };
      }
    }
  }

  return { ok: true };
}

/**
 * 创建多元化安全验证挑战（返回前端安全载荷，绝不含答案 secret）
 */
function createChallenge(req, options) {
  const opts = options || {};
  const db = opts.db || (req && req.db) || null;
  const config = getSecurityConfig(db);
  const purpose = opts.purpose || 'rate_limit';
  const scope = opts.scope || 'global';
  const ip = (req && req.ip) || '';
  const riskScore = getRiskScore(ip);

  let chosenType = opts.preferredType && config.enabledTypes.includes(opts.preferredType)
    ? opts.preferredType
    : null;

  if (!chosenType) {
    // 高风险时优先选用交互式拼图/点选/旋转，提升抗 OCR 强度
    const interactive = config.enabledTypes.filter((t) => t !== 'text');
    const pool = riskScore >= 3 && interactive.length > 0 ? interactive : config.enabledTypes;
    chosenType = pool[crypto.randomInt(0, pool.length)];
  }

  const generated = generateChallengeByType(chosenType);
  const id = crypto.randomBytes(12).toString('hex');
  const now = Date.now();
  const expiresAt = now + CHALLENGE_TTL_MS;

  let pow = null;
  if (config.powEnabled && (opts.forcePow || riskScore >= 2)) {
    pow = {
      salt: crypto.randomBytes(8).toString('hex'),
      difficulty: riskScore >= 5 ? 14 : 12
    };
  }

  evictOldestIfNeeded(challengeStore);
  challengeStore.set(id, {
    id,
    type: generated.type,
    purpose,
    scope,
    secret: generated.secret,
    clientFp: getClientFingerprint(req),
    createdAt: now,
    expiresAt,
    attempts: 0,
    consumed: false,
    pow
  });

  return {
    id,
    type: generated.type,
    purpose,
    scope,
    prompt: generated.prompt,
    width: generated.width || null,
    height: generated.height || null,
    size: generated.size || null,
    pieceSize: generated.pieceSize || null,
    pad: generated.pad || 0,
    y: generated.y !== undefined ? generated.y : null,
    svg: generated.svg || null,
    bgSvg: generated.bgSvg || null,
    pieceSvg: generated.pieceSvg || null,
    targets: generated.targets || null,
    initialAngle: generated.initialAngle !== undefined ? generated.initialAngle : null,
    pow,
    enabledTypes: config.enabledTypes,
    expiresAt
  };
}

function checkTypeAnswer(type, secret, answer) {
  if (!secret || answer === undefined || answer === null) return false;

  if (type === 'text' || type === 'visual_math') {
    const val = typeof answer === 'object' ? answer.text : answer;
    if (!val) return false;
    return String(val).trim().toUpperCase() === String(secret.answer).trim().toUpperCase();
  }

  if (type === 'slider') {
    const x = Number(typeof answer === 'object' ? answer.x : answer);
    if (!Number.isFinite(x)) return false;
    return Math.abs(x - secret.targetX) <= secret.tolerance;
  }

  if (type === 'click_order') {
    const pts = answer && Array.isArray(answer.points) ? answer.points : [];
    const expected = Array.isArray(secret.points) ? secret.points : [];
    if (pts.length !== expected.length) return false;
    for (let i = 0; i < expected.length; i++) {
      const px = Number(pts[i] && pts[i].x);
      const py = Number(pts[i] && pts[i].y);
      if (!Number.isFinite(px) || !Number.isFinite(py)) return false;
      const dx = px - expected[i].x;
      const dy = py - expected[i].y;
      if (dx * dx + dy * dy > expected[i].r * expected[i].r) return false;
    }
    return true;
  }

  if (type === 'rotate') {
    const delta = Number(typeof answer === 'object' ? answer.angle : answer);
    if (!Number.isFinite(delta)) return false;
    const finalAngle = (((secret.initialAngle + delta) % 360) + 360) % 360;
    const dist = Math.min(finalAngle, 360 - finalAngle);
    return dist <= secret.tolerance;
  }

  return false;
}

/**
 * 核验安全挑战提交（答案 + 客户端指纹 + PoW + 行为轨迹）
 */
function verifyChallenge(req, payload) {
  const data = payload || {};
  const challengeId = String(data.challengeId || '');
  const record = challengeId ? challengeStore.get(challengeId) : null;
  const db = (req && req.db) || null;
  const config = getSecurityConfig(db);
  const ip = (req && req.ip) || '';

  if (!record || record.consumed || record.expiresAt <= Date.now()) {
    if (challengeId) challengeStore.delete(challengeId);
    return { ok: false, expired: true, error: '验证码已过期，请刷新后重试' };
  }

  if (record.clientFp !== getClientFingerprint(req)) {
    return { ok: false, expired: true, error: '验证环境已变更，请重新获取验证码' };
  }

  record.attempts += 1;
  if (record.attempts > MAX_ATTEMPTS) {
    challengeStore.delete(challengeId);
    recordRiskEvent(ip, 1);
    return { ok: false, expired: true, error: '尝试次数过多，已为您刷新验证码' };
  }

  // 1. PoW 工作量证明校验
  if (!verifyPow(challengeId, record.pow, data.powNonce)) {
    recordRiskEvent(ip, 1);
    return {
      ok: false,
      expired: record.attempts >= MAX_ATTEMPTS,
      remainingAttempts: Math.max(0, MAX_ATTEMPTS - record.attempts),
      error: '安全环境校验未通过，请重试'
    };
  }

  // 2. 人机行为轨迹校验
  const behaviorRes = evaluateBehavior(record.type, data.behavior, config);
  if (!behaviorRes.ok) {
    recordRiskEvent(ip, 1);
    if (record.attempts >= MAX_ATTEMPTS) challengeStore.delete(challengeId);
    return {
      ok: false,
      expired: record.attempts >= MAX_ATTEMPTS,
      remainingAttempts: Math.max(0, MAX_ATTEMPTS - record.attempts),
      error: behaviorRes.reason
    };
  }

  // 3. 挑战答案校验
  const answerOk = checkTypeAnswer(record.type, record.secret, data.answer);
  if (!answerOk) {
    recordRiskEvent(ip, 1);
    const exhausted = record.attempts >= MAX_ATTEMPTS;
    if (exhausted) challengeStore.delete(challengeId);
    return {
      ok: false,
      expired: exhausted,
      remainingAttempts: Math.max(0, MAX_ATTEMPTS - record.attempts),
      error: exhausted ? '验证未通过，已刷新新题目' : '验证未通过，请再试一次'
    };
  }

  // 通过：立即单次消费销毁
  record.consumed = true;
  challengeStore.delete(challengeId);

  return {
    ok: true,
    type: record.type,
    purpose: record.purpose,
    scope: record.scope
  };
}

/**
 * 签发限流通行证（HMAC-SHA256 签名，写入 HttpOnly rl_pass Cookie 并返回 token）
 */
function issueRateLimitPass(req, res, scope, db) {
  const config = getSecurityConfig(db);
  const ttlMs = config.passTtlMinutes * 60 * 1000;
  const now = Date.now();
  const payloadObj = {
    ipHash: getIpHash(req && req.ip),
    scope: scope || 'global',
    iat: now,
    exp: now + ttlMs,
    jti: crypto.randomBytes(6).toString('hex')
  };
  const encoded = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto.createHmac('sha256', getHmacKey()).update(encoded).digest('base64url');
  const token = `${encoded}.${sig}`;

  if (res && typeof res.cookie === 'function') {
    res.cookie('rl_pass', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: Boolean(req && req.secure),
      path: '/',
      domain: process.env.SESSION_COOKIE_DOMAIN || undefined,
      maxAge: ttlMs
    });
  }

  return token;
}

/**
 * 校验限流通行证（支持 Cookie 与 X-RateLimit-Pass 请求头）
 */
function verifyRateLimitPass(req, scope) {
  if (!req) return false;
  const rawToken = (req.cookies && req.cookies.rl_pass)
    || (req.headers && req.headers['x-ratelimit-pass'])
    || '';
  if (!rawToken || typeof rawToken !== 'string') return false;

  const dotIdx = rawToken.indexOf('.');
  if (dotIdx <= 0) return false;
  const encoded = rawToken.slice(0, dotIdx);
  const sig = rawToken.slice(dotIdx + 1);
  if (!encoded || !sig) return false;

  try {
    const expectedSig = crypto.createHmac('sha256', getHmacKey()).update(encoded).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;

    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload || typeof payload.exp !== 'number' || payload.exp <= Date.now()) return false;
    if (payload.ipHash !== getIpHash(req.ip)) return false;
    if (scope && payload.scope !== scope && payload.scope !== 'global' && payload.scope !== '*') {
      return false;
    }
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * 签发一次性表单验证凭证（用于登录/注册/找回密码/评论提交）
 */
function issueVerifiedToken(req, purpose) {
  const token = crypto.randomBytes(16).toString('hex');
  evictOldestIfNeeded(verifiedTokenStore);
  verifiedTokenStore.set(token, {
    purpose: purpose || 'auth',
    clientFp: getClientFingerprint(req),
    expiresAt: Date.now() + TOKEN_TTL_MS
  });
  return token;
}

/**
 * 消费一次性表单验证凭证
 */
function consumeVerifiedToken(req, token, purpose) {
  if (!token || typeof token !== 'string') return false;
  const entry = verifiedTokenStore.get(token);
  if (!entry) return false;
  verifiedTokenStore.delete(token);
  if (entry.expiresAt <= Date.now()) return false;
  if (entry.clientFp !== getClientFingerprint(req)) return false;
  if (purpose && entry.purpose !== purpose) return false;
  return true;
}

/**
 * 生成签名表单时间戳令牌（用于表单耗时校验，防自动提交脚本）
 */
function createFormGuardToken() {
  const ts = String(Date.now());
  const sig = crypto.createHmac('sha256', getHmacKey()).update('fts:' + ts).digest('base64url').slice(0, 16);
  return `${ts}.${sig}`;
}

/**
 * 校验隐形蜜罐字段与表单提交耗时
 */
function verifyFormGuard(req, db) {
  const config = getSecurityConfig(db);
  if (!config.honeypotEnabled) return { ok: true };

  const body = (req && req.body) || {};
  const hpVal = String(body.website_url || body._hp_field || '').trim();
  if (hpVal.length > 0) {
    recordRiskEvent(req && req.ip, 2);
    try {
      if (db) {
        logActivity(db, {
          user_id: (req.session && req.session.user && req.session.user.id) || 0,
          username: body.username || (req.session && req.session.user && req.session.user.username) || '匿名',
          action: 'security_honeypot',
          target_type: 'security',
          detail: '触发隐形蜜罐字段拦截，路径：' + String((req && req.originalUrl) || ''),
          ip: (req && req.ip) || ''
        });
      }
    } catch (e) { /* ignore */ }
    return { ok: false, reason: '安全校验未通过，请刷新页面后重试' };
  }

  const rawFts = String(body._fts || '').trim();
  if (rawFts) {
    const parts = rawFts.split('.');
    if (parts.length === 2) {
      const ts = parseInt(parts[0], 10);
      const sig = parts[1];
      const expected = crypto.createHmac('sha256', getHmacKey()).update('fts:' + parts[0]).digest('base64url').slice(0, 16);
      const a = Buffer.from(sig);
      const b = Buffer.from(expected);
      if (a.length === b.length && crypto.timingSafeEqual(a, b) && Number.isFinite(ts)) {
        const elapsed = Date.now() - ts;
        if (elapsed < FORM_GUARD_MIN_MS) {
          recordRiskEvent(req && req.ip, 2);
          return { ok: false, reason: '提交过快，请稍候再试' };
        }
        if (elapsed > FORM_GUARD_MAX_AGE_MS) {
          return { ok: false, reason: '页面已超时，请刷新后重试' };
        }
      }
    }
  }

  return { ok: true };
}

module.exports = {
  getSecurityConfig,
  getClientFingerprint,
  recordRiskEvent,
  getRiskScore,
  evaluateBehavior,
  verifyPow,
  createChallenge,
  verifyChallenge,
  issueRateLimitPass,
  verifyRateLimitPass,
  issueVerifiedToken,
  consumeVerifiedToken,
  createFormGuardToken,
  verifyFormGuard
};
