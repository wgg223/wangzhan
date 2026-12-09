/**
 * 统一安全验证路由（挂载于全局限流器之前）
 *   GET  /security/challenge/new    —— 生成或切换多元化安全验证挑战
 *   POST /security/challenge/verify —— 提交答案 + 行为轨迹 + PoW 校验
 *   GET  /security/challenge/page   —— 独立验证页入口
 */
const express = require('express');
const router = express.Router();

const {
  createRateLimiter,
  resetRateLimitForRequest
} = require('../middlewares/rate-limiter');
const {
  createChallenge,
  verifyChallenge,
  issueRateLimitPass,
  issueVerifiedToken,
  getSecurityConfig
} = require('../services/captcha-challenge');
const { resolveBeianInfo } = require('../utils/beian');
const { getSettings } = require('../utils/settings');
const { logActivity } = require('../config/activity');

// 挑战接口自身采用独立宽松防洪保护，不触发二次验证码死锁
const challengeFloodGuard = createRateLimiter({
  scope: 'security_challenge_flood',
  windowMs: 60 * 1000,
  max: 90,
  challengeOnLimit: false,
  message: '验证请求过于频繁，请稍后再试'
});

function getSafeReturnTo(raw) {
  const s = String(raw || '/');
  if (s.length > 0 && s.length <= 1000 && s.startsWith('/') && !s.startsWith('//') && !s.includes('\\')) {
    return s;
  }
  return '/';
}

// 生成/切换挑战
router.get('/new', challengeFloodGuard, (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const preferredType = typeof req.query.type === 'string' ? req.query.type.trim() : null;
  const purpose = ['rate_limit', 'auth', 'comment'].includes(req.query.purpose)
    ? req.query.purpose
    : 'rate_limit';
  const scope = String(req.query.scope || 'global').slice(0, 64);

  const challenge = createChallenge(req, {
    preferredType,
    purpose,
    scope,
    db: req.db
  });

  res.json({
    ok: true,
    challenge
  });
});

// 校验挑战答案 + 行为轨迹 + PoW
router.post('/verify', challengeFloodGuard, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const body = req.body || {};
  const result = verifyChallenge(req, {
    challengeId: body.challengeId,
    answer: body.answer,
    behavior: body.behavior,
    powNonce: body.powNonce
  });

  if (!result.ok) {
    let nextChallenge = null;
    if (result.expired) {
      nextChallenge = createChallenge(req, {
        purpose: ['rate_limit', 'auth', 'comment'].includes(body.purpose) ? body.purpose : 'rate_limit',
        scope: String(body.scope || 'global').slice(0, 64),
        db: req.db
      });
    }
    return res.json({
      ok: false,
      error: result.error || '验证失败，请重试',
      expired: Boolean(result.expired),
      remainingAttempts: result.remainingAttempts || 0,
      nextChallenge
    });
  }

  if (result.purpose === 'auth' || result.purpose === 'comment') {
    const captchaToken = issueVerifiedToken(req, result.purpose);
    return res.json({
      ok: true,
      purpose: result.purpose,
      captchaToken
    });
  }

  // 限流验证通过：重置对应限流器及全局限流计数，下发签名 rl_pass 通行证
  resetRateLimitForRequest(result.scope, req);
  const passToken = issueRateLimitPass(req, res, result.scope, req.db);
  const config = getSecurityConfig(req.db);

  try {
    if (req.db) {
      logActivity(req.db, {
        user_id: (req.session && req.session.user && req.session.user.id) || 0,
        username: (req.session && req.session.user && req.session.user.username) || '访客',
        action: 'captcha',
        target_type: 'captcha',
        target_title: result.type,
        detail: `通过安全验证（${result.type}，作用域：${result.scope}），放行访问`,
        ip: req.ip
      });
    }
  } catch (e) { /* ignore */ }

  return res.json({
    ok: true,
    purpose: 'rate_limit',
    scope: result.scope,
    passToken,
    passTtlMinutes: config.passTtlMinutes,
    redirectUrl: getSafeReturnTo(body.returnTo)
  });
});

// 独立人机验证页面入口
router.get('/page', challengeFloodGuard, (req, res) => {
  const settings = (res.locals && res.locals.settings) || (req.db ? getSettings(req.db) : {}) || {};
  const beian = (res.locals && res.locals.beian) || resolveBeianInfo(settings);
  const scope = String(req.query.scope || 'global').slice(0, 64);
  const returnTo = getSafeReturnTo(req.query.returnTo || '/');
  const challenge = createChallenge(req, {
    purpose: 'rate_limit',
    scope,
    db: req.db
  });

  res.render('security/rate-limit-challenge', {
    layout: false,
    challenge,
    returnTo,
    message: '请完成下方安全验证后继续访问',
    siteName: settings.site_name || '网站安全验证',
    settings,
    beian,
    csrfToken: (res.locals && res.locals.csrfToken) || (req.session && req.session.doubleSubmitToken) || ''
  });
});

module.exports = router;
