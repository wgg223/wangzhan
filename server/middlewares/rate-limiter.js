/**
 * 内存版限流中间件（Rate Limiter）
 * 作用：基于内存 Map 实现滑动窗口计数限流，防止暴力破解、接口滥用。
 * 特性：
 *   - 触发限流时不再冷冰冰拒绝报错，默认推送多元化图形验证码挑战：
 *     - 页面导航请求（Accept: text/html）：渲染全屏人机验证页，通过后自动跳回原页面；
 *     - AJAX / Fetch / API 请求：返回 429 + X-RateLimit-Challenge: 1 挑战载荷，前端无感弹窗验证后自动重放；
 *   - 支持通过后台基础设置切换「推送图形验证码（默认）」或「直接拒绝 429」模式；
 *   - 验证通过后签发短期签名通行证（rl_pass）并精准重置对应限流窗口；
 *   - 每 1 分钟分批清理过期窗口，避免内存膨胀与事件循环阻塞。
 */

const MAX_ENTRIES_PER_LIMITER = 50000;
const CLEANUP_INTERVAL_MS = 60 * 1000;
const CLEANUP_BATCH_SIZE = 3000;
const MAX_PASS_WINDOW_RESETS = 2;

const { alertAdminsOnce } = require('../services/notify');
const {
  getSecurityConfig,
  createChallenge,
  verifyRateLimitPass,
  recordRiskEvent
} = require('../services/captcha-challenge');
const { resolveBeianInfo } = require('../utils/beian');
const { getSettings } = require('../utils/settings');

// 全局限流器注册表：scope -> { rateLimits, keyGenerator }
const limiterRegistry = new Map();
// 记录每个 rl_pass 在有效期内已使用的窗口重置次数（防单一通行证无限绕过）
const passResetCounts = new Map();
let autoScopeSeq = 0;

function getSafeReturnTo(rawUrl) {
  const s = String(rawUrl || '/');
  if (s.length > 0 && s.length <= 1000 && s.startsWith('/') && !s.startsWith('//') && !s.includes('\\')) {
    return s;
  }
  return '/';
}

/**
 * 构造限流告警回调：触发限流时通知全部管理员（同一类限流 10 分钟内只告警一次）
 */
function createLimitReporter(label) {
  return function (req, info) {
    if (!req || !req.db) return;
    try {
      const requestPath = String(req.originalUrl || req.path || '/').split('?')[0];
      const windowMinutes = Math.max(1, Math.round((info.windowMs || 60000) / 60000));
      alertAdminsOnce(req.db, 'rate-limit:' + label, 10 * 60 * 1000, {
        title: '限流告警：' + label + '触发',
        content: 'IP ' + (req.ip || '未知') + ' 在 ' + windowMinutes + ' 分钟内请求达到 ' +
          info.count + ' 次（上限 ' + info.max + ' 次），已触发限流验证。路径：' + requestPath,
        targetType: 'server_alert',
        emailDetails: [
          { label: '限流器', value: label },
          { label: '触发 IP', value: req.ip || '未知' },
          { label: '请求路径', value: requestPath },
          { label: '请求方法', value: req.method || '' },
          { label: '窗口计数', value: info.count + ' / ' + info.max },
          { label: 'User-Agent', value: req.headers && req.headers['user-agent'] ? req.headers['user-agent'] : '' }
        ],
        emailActionPath: '/admin/activity-logs',
        emailActionText: '查看安全日志'
      });
    } catch (err) {
      // 告警失败不影响限流响应
    }
  };
}

/**
 * 判断当前请求是否为浏览器 HTML 页面导航
 */
function isHtmlNavigation(req) {
  if (!req || req.method !== 'GET') return false;
  if (req.xhr || String((req.headers && req.headers['x-requested-with']) || '').toLowerCase() === 'xmlhttprequest') {
    return false;
  }
  const p = String(req.path || '');
  if (p.startsWith('/api/') || p.includes('/api/')) return false;
  const accept = String((req.headers && req.headers.accept) || '');
  return accept.includes('text/html');
}

/**
 * 统一处理限流/风控拦截：按配置与请求类型推送图形验证码或返回 429
 */
function handleRateLimitExceeded(req, res, info) {
  const opts = info || {};
  const scope = opts.scope || 'global';
  const message = opts.message || '请求过于频繁，请完成安全验证后继续访问';
  const db = (req && req.db) || null;
  const config = getSecurityConfig(db);

  recordRiskEvent(req && req.ip, 1);

  if (opts.challengeOnLimit === false || config.rateLimitMode === 'block') {
    return res.status(429).json({ error: message, code: 'RATE_LIMITED' });
  }

  const challenge = createChallenge(req, {
    purpose: opts.purpose || 'rate_limit',
    scope,
    forcePow: Boolean(opts.forcePow),
    db
  });

  if (isHtmlNavigation(req)) {
    const settings = (res.locals && res.locals.settings) || (db ? getSettings(db) : {}) || {};
    const beian = (res.locals && res.locals.beian) || resolveBeianInfo(settings);
    const csrfToken = (res.locals && res.locals.csrfToken)
      || (req.session && req.session.doubleSubmitToken)
      || '';
    const returnTo = getSafeReturnTo(req.originalUrl || req.url);

    try {
      return res.status(429).render('security/rate-limit-challenge', {
        layout: false,
        challenge,
        returnTo,
        message,
        siteName: settings.site_name || '网站安全验证',
        settings,
        beian,
        csrfToken,
        cdn: (res.locals && res.locals.cdn) || undefined
      });
    } catch (renderErr) {
      // 模板渲染异常时降级 JSON，确保不崩坏请求
    }
  }

  res.setHeader('X-RateLimit-Challenge', '1');
  res.setHeader('Cache-Control', 'no-store');
  return res.status(429).json({
    error: message,
    code: 'RATE_LIMIT_CAPTCHA',
    captchaRequired: true,
    scope,
    challenge,
    verifyUrl: '/security/challenge/verify'
  });
}

/**
 * 在验证通过后重置对应限流器及全局限流器的计数窗口
 */
function resetRateLimitForRequest(scope, req) {
  if (!req) return;
  const targetScopes = new Set(['global']);
  if (scope) targetScopes.add(scope);

  for (const [regScope, limiter] of limiterRegistry.entries()) {
    // 清理目标 scope、global，以及所有以当前 IP 为键的限流记录
    try {
      const key = limiter.keyGenerator(req);
      if (targetScopes.has(regScope) || scope === '*' || String(key).includes(String(req.ip || ''))) {
        limiter.rateLimits.delete(key);
      }
    } catch (e) {
      // 个别依赖 session.user 的限流器在未登录时可能抛错，安全忽略
    }
  }
}

/**
 * 尝试消费一次 rl_pass 宽限额度（若存在有效通行证则放行并重置当前窗口）
 */
function tryConsumePassForEntry(req, scope, entry, now) {
  if (!verifyRateLimitPass(req, scope)) return false;
  const rawToken = (req.cookies && req.cookies.rl_pass)
    || (req.headers && req.headers['x-ratelimit-pass'])
    || '';
  const tokenKey = rawToken.slice(0, 48);
  const used = passResetCounts.get(tokenKey) || 0;
  if (used >= MAX_PASS_WINDOW_RESETS) {
    return false;
  }
  if (passResetCounts.size > 10000) {
    const oldest = passResetCounts.keys().next().value;
    if (oldest !== undefined) passResetCounts.delete(oldest);
  }
  passResetCounts.set(tokenKey, used + 1);
  if (entry) {
    // eslint-disable-next-line no-param-reassign
    entry.count = 1;
    // eslint-disable-next-line no-param-reassign
    entry.resetTime = now;
  }
  return true;
}

/**
 * 创建限流中间件
 */
function createRateLimiter(options) {
  autoScopeSeq += 1;
  const {
    windowMs = 15 * 60 * 1000,
    max = 100,
    keyGenerator = (req) => req.ip,
    message = '请求过于频繁，请完成安全验证后继续访问',
    skipFailedRequests = false,
    skipSuccessfulRequests = false,
    onExceeded = null,
    scope = `limiter_${autoScopeSeq}`,
    challengeOnLimit = true
  } = options;

  const rateLimits = new Map();
  limiterRegistry.set(scope, { rateLimits, keyGenerator });

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    let deletedCount = 0;

    for (const [key, entry] of rateLimits) {
      if (now - entry.resetTime > entry.windowMs) {
        rateLimits.delete(key);
        deletedCount++;
      }
      if (deletedCount >= CLEANUP_BATCH_SIZE) break;
    }

    if (rateLimits.size > MAX_ENTRIES_PER_LIMITER) {
      const entriesToDelete = rateLimits.size - MAX_ENTRIES_PER_LIMITER;
      let deleted = 0;
      for (const key of rateLimits.keys()) {
        if (deleted >= entriesToDelete) break;
        rateLimits.delete(key);
        deleted++;
      }
    }
  }, CLEANUP_INTERVAL_MS);

  if (cleanupTimer.unref) {
    cleanupTimer.unref();
  }

  const middleware = (req, res, next) => {
    const key = keyGenerator(req);
    const now = Date.now();
    let entry = rateLimits.get(key);

    if (!entry || now - entry.resetTime > windowMs) {
      entry = { count: 0, resetTime: now, windowMs };
      rateLimits.set(key, entry);
    }

    entry.count++;

    res.setHeader('X-RateLimit-Limit', max);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, max - entry.count));
    res.setHeader('X-RateLimit-Reset', Math.ceil((entry.resetTime + windowMs) / 1000));

    if (entry.count > max) {
      if (challengeOnLimit && tryConsumePassForEntry(req, scope, entry, now)) {
        res.setHeader('X-RateLimit-Remaining', Math.max(0, max - entry.count));
        return next();
      }

      if (typeof onExceeded === 'function') {
        try {
          onExceeded(req, { key, scope, count: entry.count, max, windowMs, message });
        } catch (err) {
          // 告警回调异常不能影响响应
        }
      }

      return handleRateLimitExceeded(req, res, {
        scope,
        message,
        count: entry.count,
        max,
        windowMs,
        challengeOnLimit
      });
    }

    if (skipFailedRequests || skipSuccessfulRequests) {
      const originalEnd = res.end;

      res.end = function (chunk, encoding) {
        const statusCode = this.statusCode;
        if (skipFailedRequests && statusCode >= 400) {
          entry.count = Math.max(0, entry.count - 1);
        }
        if (skipSuccessfulRequests && statusCode < 400) {
          entry.count = Math.max(0, entry.count - 1);
        }
        originalEnd.call(this, chunk, encoding);
      };
    }

    next();
  };

  middleware._rateLimits = rateLimits;
  middleware._cleanupTimer = cleanupTimer;
  middleware._scope = scope;

  return middleware;
}

// 全局限流：所有路由共用，每分钟最多 600 次
const globalLimiter = createRateLimiter({
  scope: 'global',
  windowMs: 60 * 1000,
  max: 600,
  message: '当前访问较为频繁，请完成安全验证后继续访问',
  onExceeded: createLimitReporter('全站')
});

// 登录限流：每分钟最多 20 次尝试
const loginLimiter = createRateLimiter({
  scope: 'login',
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: (req) => 'login:' + req.ip,
  message: '登录尝试次数过多，请完成安全验证后继续',
  onExceeded: createLimitReporter('登录')
});

// API 限流：API 路由专用，每分钟最多 1000 次
const apiLimiter = createRateLimiter({
  scope: 'api',
  windowMs: 60 * 1000,
  max: 1000,
  message: 'API 请求过于频繁，请完成安全验证后继续',
  onExceeded: createLimitReporter('API')
});

module.exports = {
  createRateLimiter,
  globalLimiter,
  loginLimiter,
  apiLimiter,
  handleRateLimitExceeded,
  resetRateLimitForRequest
};
