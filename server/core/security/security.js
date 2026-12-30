/**
 * 安全中间件 —— CSRF 双提交 Cookie 与 Origin/Referer 来源校验
 */

const crypto = require('crypto');

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];

// ==================== 安全事件告警 ====================

/**
 * 上报安全事件给全部管理员（同一类事件 10 分钟内只告警一次，避免被刷屏）
 */
function reportSecurityEvent(req, throttleKey, title, detail, reason) {
  if (!req || !req.db) return;
  try {
    const { alertAdminsOnce } = require('../infra/notify');
    alertAdminsOnce(req.db, throttleKey, 10 * 60 * 1000, {
      title,
      content: detail,
      targetType: 'security_alert',
      emailDetails: [
        { label: '原因', value: reason || '' },
        { label: '来源 IP', value: req.ip || '未知' },
        { label: '请求路径', value: String(req.originalUrl || req.path || '/').split('?')[0] },
        { label: '请求方法', value: req.method || '' },
        { label: 'User-Agent', value: req.headers && req.headers['user-agent'] ? req.headers['user-agent'] : '' }
      ],
      emailActionPath: '/admin/activity-logs',
      emailActionText: '查看安全日志'
    });
  } catch (err) {
    // 告警失败不影响安全拦截本身
  }
}

// ==================== 双提交 Cookie 模式 ====================

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

function doubleSubmitCookie(req, res, next) {
  if (!req.session) {
    return next();
  }

  if (!req.session.doubleSubmitToken) {
    req.session.doubleSubmitToken = generateToken();
  }

  res.locals.csrfToken = req.session.doubleSubmitToken;

  if (SAFE_METHODS.includes(req.method)) {
    return next();
  }

  const submittedToken = req.headers['x-csrf-token']
    || req.headers['csrf-token']
    || req.headers['x-xsrf-token']
    || req.body?._csrf;

  const expected = req.session.doubleSubmitToken;
  let tokenValid = false;
  if (submittedToken && expected) {
    const submittedBuf = Buffer.from(String(submittedToken));
    const expectedBuf = Buffer.from(String(expected));
    if (submittedBuf.length === expectedBuf.length) {
      tokenValid = crypto.timingSafeEqual(submittedBuf, expectedBuf);
    }
  }

  if (!tokenValid) {
    reportSecurityEvent(
      req,
      'security:csrf',
      '安全告警：CSRF 校验失败',
      'IP ' + (req.ip || '未知') + ' 提交的请求未通过 CSRF 校验，已拦截。路径：' +
        String(req.originalUrl || req.path || '/').split('?')[0],
      'CSRF token 缺失或不匹配'
    );
    const isJsonRequest = (req.headers['content-type'] || '').includes('application/json') ||
      String(req.headers.accept || '').includes('application/json');
    if (isJsonRequest || req.xhr) {
      return res.status(403).json({
        error: 'CSRF 验证失败',
        code: 'CSRF_INVALID'
      });
    }
    return res.status(403).render('frontend/error', {
      message: '安全验证失败',
      error: '请求无效，请刷新页面后重试',
      user: req.session.user || null,
      settings: res.locals.settings || {}
    });
  }

  next();
}

// ==================== Origin/Referer 验证 ====================

function validateOrigin(req, res, next) {
  if (SAFE_METHODS.includes(req.method)) {
    return next();
  }

  const origin = req.headers['origin'];
  const referer = req.headers['referer'];

  if (!origin && !referer) {
    if (req.path.startsWith('/api/')) {
      return next();
    }
    if (req.method === 'POST' && req.headers['content-type']?.includes('application/x-www-form-urlencoded')) {
      reportSecurityEvent(
        req,
        'security:origin',
        '安全告警：请求缺少来源',
        'IP ' + (req.ip || '未知') + ' 的表单请求既无 Origin 也无 Referer，已拦截。路径：' +
          String(req.originalUrl || req.path || '/').split('?')[0],
        '缺少 Origin / Referer'
      );
      return res.status(403).json({
        error: '请求来源验证失败',
        code: 'ORIGIN_CHECK_FAILED'
      });
    }
    return next();
  }

  const source = origin || referer;
  let sourceHost = '';
  try {
    sourceHost = new URL(source).hostname;
  } catch (e) {
    reportSecurityEvent(
      req,
      'security:origin',
      '安全告警：请求来源格式异常',
      'IP ' + (req.ip || '未知') + ' 的请求来源无法解析，已拦截。路径：' +
        String(req.originalUrl || req.path || '/').split('?')[0],
      'Origin / Referer 格式无效'
    );
    return res.status(403).json({
      error: '请求来源格式无效',
      code: 'INVALID_ORIGIN'
    });
  }

  const allowedHosts = [req.hostname, 'localhost', '127.0.0.1'];
  if (process.env.SITE_URL) {
    try {
      const siteHost = new URL(process.env.SITE_URL).hostname;
      if (!allowedHosts.includes(siteHost)) {
        allowedHosts.push(siteHost);
      }
    } catch (e) { /* ignore */ }
  }

  if (!allowedHosts.includes(sourceHost)) {
    reportSecurityEvent(
      req,
      'security:origin',
      '安全告警：请求来源不匹配',
      'IP ' + (req.ip || '未知') + ' 的请求来源 ' + sourceHost + ' 不在允许列表（' +
        allowedHosts.join(', ') + '）中，已拦截。路径：' +
        String(req.originalUrl || req.path || '/').split('?')[0],
      'Origin / Referer 域名不匹配'
    );

    const acceptHeader = req.headers.accept || '';
    const isJsonRequest = req.headers['content-type']?.includes('application/json');
    if (isJsonRequest || acceptHeader.includes('application/json') || req.xhr) {
      return res.status(403).json({
        error: '请求来源不合法',
        code: 'ORIGIN_MISMATCH'
      });
    }
    return res.status(403).render('frontend/error', {
      message: '安全验证失败',
      error: '请求来源不合法，请通过正常途径访问',
      user: req.session.user || null,
      settings: res.locals.settings || {}
    });
  }

  next();
}

module.exports = {
  doubleSubmitCookie,
  validateOrigin,
  generateToken
};
