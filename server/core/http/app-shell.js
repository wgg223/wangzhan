/**
 * 共享 Express 启动壳原语（Core 层，零业务依赖）
 * 供主站 server/peripheral/bootstrap/app.js 与 AI 微服务 server/peripheral/adapters/ai-service.js 共用，
 * 消除重复代码与安全响应头漂移（例如 media-src / Permissions-Policy）。
 */
const express = require('express');
const { avatarOf, DEFAULT_AVATAR_URL } = require('../utils/sanitize-avatar');

const PUBLIC_STATIC_PREFIXES = ['/css/', '/js/', '/fonts/', '/vendor/', '/pwa/', '/assets/'];
const PUBLIC_STATIC_FILES = new Set(['/favicon.ico', '/favicon.png', '/robots.txt', '/manifest.json', '/sw.js']);

const DEFAULT_LARGE_BODY_PATHS = [
  '/api/spreadsheet',
  '/admin/spreadsheets',
  '/ai-canvas',
  '/ai-chat',
  '/admin/ai-chat',
  '/admin/articles/save',
  '/admin/pages/save',
  '/articles/save',
  '/api/v1/articles'
];

const OFFICE_EVAL_PREFIXES = ['/office', '/spreadsheet', '/admin/spreadsheets', '/share'];

function isOfficeEvalPath(p) {
  const pathStr = String(p || '');
  return OFFICE_EVAL_PREFIXES.some(prefix => pathStr === prefix || pathStr.startsWith(prefix + '/'));
}

function isPublicStaticPath(p) {
  return PUBLIC_STATIC_PREFIXES.some(prefix => p.startsWith(prefix)) || PUBLIC_STATIC_FILES.has(p);
}

function createStaticServeOptions() {
  return {
    maxAge: '30d',
    etag: true,
    lastModified: true,
    setHeaders: (res, filePath) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (filePath.includes('/uploads/') || filePath.includes('\\uploads\\')) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        return;
      }
      if (filePath.endsWith('.css')) {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      } else if (filePath.endsWith('.js')) {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      } else if (filePath.match(/\.(jpg|jpeg|png|gif|ico|svg|webp)$/)) {
        res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
      } else if (filePath.match(/\.(woff|woff2|ttf|eot)$/)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    }
  };
}

function createSiteBaseUrlMiddleware(opts = {}) {
  const envKey = opts.envKey || 'SITE_URL';
  const allowedHosts = String(process.env.ALLOWED_HOSTS || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);

  return (req, res, next) => {
    let baseUrl = process.env[envKey] || '';
    if (!baseUrl) {
      const rawHost = String(req.get('host') || '').trim();
      const hostOnly = rawHost.split(':')[0].toLowerCase();
      const safeHost = (/^[a-zA-Z0-9._:-]+$/.test(rawHost) &&
        (!allowedHosts.length || allowedHosts.includes(hostOnly) || allowedHosts.includes(rawHost.toLowerCase())))
        ? rawHost
        : (allowedHosts[0] || 'localhost');
      baseUrl = `${req.protocol}://${safeHost}`;
    }
    baseUrl = baseUrl.replace(/\/+$/, '');
    req.siteBaseUrl = baseUrl;
    res.locals.siteBaseUrl = baseUrl;
    next();
  };
}

function createSecurityHeadersMiddleware({ cdnConfig } = {}) {
  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('X-Download-Options', 'noopen');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    const cdnCspSrc = (cdnConfig && cdnConfig.enabled && cdnConfig.getOrigin()) ? ' ' + cdnConfig.getOrigin() : '';
    const isHttpsRequest = Boolean(
      req.secure || req.protocol === 'https' || String(process.env.SITE_URL || '').startsWith('https://')
    );
    const needEval = isOfficeEvalPath(req.path);
    res.setHeader('Content-Security-Policy', [
      isHttpsRequest ? 'upgrade-insecure-requests' : '',
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline'${needEval ? " 'unsafe-eval'" : ''} cdnjs.cloudflare.com cdn.tailwindcss.com unpkg.com cdn.jsdelivr.net cdn.bootcdn.net registry.npmmirror.com static.cloudflareinsights.com blob:` + cdnCspSrc,
      "style-src 'self' 'unsafe-inline' cdnjs.cloudflare.com cdn.tailwindcss.com unpkg.com cdn.jsdelivr.net cdn.bootcdn.net registry.npmmirror.com" + cdnCspSrc,
      "img-src 'self' data: blob: https:",
      "media-src 'self' data: blob: https:",
      "font-src 'self' data: cdnjs.cloudflare.com cdn.jsdelivr.net unpkg.com at.alicdn.com" + cdnCspSrc,
      "connect-src 'self' https: ws: wss:",
      "worker-src 'self' blob:" + cdnCspSrc,
      "frame-src 'self' https:",
      "frame-ancestors 'self'",
      "form-action 'self'",
      "base-uri 'self'"
    ].filter(Boolean).join('; '));

    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    }
    next();
  };
}

function createBodyParsers(opts = {}) {
  const defaultLimit = opts.defaultLimit || '2mb';
  const largeLimit = opts.largeLimit || '50mb';
  const largePaths = opts.largePaths || DEFAULT_LARGE_BODY_PATHS;

  const verifyWebhookRaw = (req, _res, buf) => {
    if (req.originalUrl && req.originalUrl.startsWith('/projects/webhook/')) {
      req.rawBody = buf;
    }
  };

  const jsonDefault = express.json({ limit: defaultLimit, strict: true, verify: verifyWebhookRaw });
  const jsonLarge = express.json({ limit: largeLimit, strict: true, verify: verifyWebhookRaw });
  const urlencodedDefault = express.urlencoded({ extended: true, limit: defaultLimit });
  const urlencodedLarge = express.urlencoded({ extended: true, limit: largeLimit, parameterLimit: 1000 });

  const isLargeBodyPath = (req) => {
    const method = String(req.method || '').toUpperCase();
    if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH') return false;
    const p = req.path || '';
    return largePaths.some(prefix => p === prefix || p.startsWith(prefix + '/'));
  };

  return [
    (req, res, next) => (isLargeBodyPath(req) ? jsonLarge(req, res, next) : jsonDefault(req, res, next)),
    (req, res, next) => (isLargeBodyPath(req) ? urlencodedLarge(req, res, next) : urlencodedDefault(req, res, next))
  ];
}

function createSharedSessionStore({ isProduction = false, isNativeSqlFn, getDbFn, StoreClass, label = '[session]' } = {}) {
  try {
    const usingNative = typeof isNativeSqlFn === 'function' ? Boolean(isNativeSqlFn()) : true;
    if (!usingNative) {
      if (isProduction) {
        throw new Error(`${label} 生产环境必须使用原生 SQLite 会话存储，拒绝回退内存存储`);
      }
      return undefined;
    }
    const ResolvedStore = StoreClass || require('../db/session-store').SqliteSessionStore;
    const store = new ResolvedStore(getDbFn);
    console.log(`${label} 使用共享 SQLite 会话存储`);
    return store;
  } catch (err) {
    if (isProduction) {
      console.error(`${label}[安全错误] 生产环境 SQLite 会话存储初始化失败，拒绝启动:`, err.message);
      throw err;
    }
    console.error(`${label} SQLite 会话存储初始化失败，开发环境回退内存存储:`, err.message);
    return undefined;
  }
}

function jsJson(value) {
  return JSON.stringify(value === undefined ? null : value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

module.exports = {
  PUBLIC_STATIC_PREFIXES,
  PUBLIC_STATIC_FILES,
  DEFAULT_LARGE_BODY_PATHS,
  isPublicStaticPath,
  createStaticServeOptions,
  createSiteBaseUrlMiddleware,
  createSecurityHeadersMiddleware,
  createBodyParsers,
  createSharedSessionStore,
  jsJson,
  avatarOf,
  DEFAULT_AVATAR_URL
};
