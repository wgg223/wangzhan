/**
 * ============================================================
 * 外围接入层启动壳：server/peripheral/bootstrap/app.js
 * ============================================================
 * 职责：
 *   1. 基础环境变量、信任代理、静态资源快路径、Session、CSP 与安全头；
 *   2. 全局请求上下文注入（DB、站点设置、主题、RBAC、CSRF、布局自动解析）；
 *   3. 通过 core/framework/feature-registry 自动发现并装配 server/features/*；
 *   4. 挂载外围适配器（oauth / ai-sso / theme-prefs / api-v1）；
 *   5. 404 / 全局错误处理、端口重试监听与优雅退出。
 */

const path = require('path');
const ROOT_DIR = path.resolve(__dirname, '../../..');

require('dotenv').config({ path: path.join(ROOT_DIR, '.env') });
require('dotenv').config({ path: path.join(ROOT_DIR, '.env.ai') });

const express = require('express');
const crypto = require('crypto');
const session = require('express-session');
const expressLayouts = require('express-ejs-layouts');
const cookieParser = require('cookie-parser');

const { queryAll, initDatabase, getDb, isSetupCompleted } = require('../../core/db/database');
const { pageCache } = require('../../core/infra/cache');
const { monitor } = require('../../core/infra/monitor');
const { globalLimiter, apiLimiter } = require('../../core/security/rate-limiter');
const { maintenanceMiddleware } = require('../../core/http/maintenance');
const { generateToken } = require('../../core/security/security');
const { protectUploads } = require('../../core/security/upload-protect');
const { resolveUserPermKeys, userCanAccess, hasPermKey } = require('../../core/security/auth');
const { compressionMiddleware } = require('../../core/http/compression');
const { activityLogger } = require('../../core/http/activity-logger');
const { apiAccessLogger } = require('../../core/http/api-access-logger');
const { getSettings } = require('../../core/utils/settings');
const { resolveBeianInfo } = require('../../core/utils/beian');
const { getSiteThemeData, getUserThemePrefs, serializeForScript } = require('../../core/utils/site-theme');
const { FeatureRegistry } = require('../../core/framework/feature-registry');

const cdnConfig = require('../../../cdn-config');
const themePrefsRoutes = require('../adapters/theme-prefs.routes');
const oauthRoutes = require('../adapters/oauth.routes').router;
const aiSso = require('../adapters/ai-sso.routes');
const apiRoutes = require('../api-v1/index');

const app = express();
const PORT = process.env.PORT || 3000;

// 自动加载所有功能模块
const featureRegistry = new FeatureRegistry();
featureRegistry.loadFromDir(path.join(ROOT_DIR, 'server', 'features'));

// ============ 生产环境启动检查 ============
if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET) {
  console.error('[安全错误] 生产环境缺少必要的环境变量: SESSION_SECRET');
  console.error('请设置这些变量后再启动应用');
  process.exit(1);
}

app.set('trust proxy', process.env.TRUST_PROXY ? parseInt(process.env.TRUST_PROXY, 10) : 0);

// ============ 站点 BaseURL 与请求监控 ============
app.use((req, res, next) => {
  let baseUrl = process.env.SITE_URL || `${req.protocol}://${req.get('host')}`;
  baseUrl = baseUrl.replace(/\/+$/, '');
  req.siteBaseUrl = baseUrl;
  res.locals.siteBaseUrl = baseUrl;
  next();
});

app.use((req, res, next) => {
  monitor.recordRequest();
  next();
});

// ============ 响应压缩 & 纯公开静态快路径 ============
app.use(compressionMiddleware);

const PUBLIC_STATIC_PREFIXES = ['/css/', '/js/', '/fonts/', '/vendor/', '/pwa/', '/assets/'];
const PUBLIC_STATIC_FILES = new Set(['/favicon.ico', '/favicon.png', '/robots.txt', '/manifest.json', '/sw.js']);
const isPublicStaticPath = (p) => PUBLIC_STATIC_PREFIXES.some(prefix => p.startsWith(prefix)) || PUBLIC_STATIC_FILES.has(p);

const staticServeOptions = {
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
const publicStaticMiddleware = express.static(path.join(ROOT_DIR, 'public'), staticServeOptions);
const pkgPublicStaticMiddleware = process.pkg
  ? express.static(require('../../core/infra/app-root').publicDir, staticServeOptions)
  : null;

app.use((req, res, next) => {
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !isPublicStaticPath(req.path)) {
    return next();
  }
  return publicStaticMiddleware(req, res, (err) => {
    if (err || !pkgPublicStaticMiddleware) return next(err);
    return pkgPublicStaticMiddleware(req, res, next);
  });
});

// ============ Cookie / Body / Session ============
app.use(cookieParser());
app.use(express.json({
  limit: '50mb',
  strict: true,
  verify: (req, _res, buf) => {
    if (req.originalUrl && req.originalUrl.startsWith('/projects/webhook/')) {
      req.rawBody = buf;
    }
  }
}));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

const { SqliteSessionStore } = require('../../core/db/session-store');
let sessionStore;
try {
  if (require('../../core/db/database').isUsingNativeSql()) {
    sessionStore = new SqliteSessionStore(() => require('../../core/db/database').getDb());
    console.log('[session] 使用 SQLite 会话存储');
  }
} catch (err) {
  console.error('[session] SQLite 会话存储初始化失败，回退内存存储:', err.message);
  sessionStore = undefined;
}

const SESSION_COOKIE_NAME = process.env.SESSION_COOKIE_DOMAIN ? 'connect.sid.v2' : 'connect.sid';
app.use(session({
  secret: process.env.SESSION_SECRET || (() => {
    console.error('[安全] 未设置 SESSION_SECRET 环境变量，使用随机密钥（重启后所有会话失效）');
    return crypto.randomBytes(32).toString('hex');
  })(),
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  name: SESSION_COOKIE_NAME,
  cookie: {
    secure: 'auto',
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    domain: process.env.SESSION_COOKIE_DOMAIN || undefined,
    maxAge: 24 * 60 * 60 * 1000
  }
}));

app.use((req, res, next) => {
  if (!process.env.SESSION_COOKIE_DOMAIN) return next();
  const raw = String(req.headers.cookie || '');
  if (!/(?:^|;\s*)connect\.sid=/.test(raw)) return next();
  res.clearCookie('connect.sid', { path: '/' });
  res.clearCookie('connect.sid', { path: '/', domain: process.env.SESSION_COOKIE_DOMAIN });
  next();
});

// ============ CSP Nonce 与安全响应头 ============
app.use((req, res, next) => {
  res.locals.nonce = crypto.randomBytes(16).toString('base64');
  next();
});

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('X-Download-Options', 'noopen');

  const cdnCspSrc = cdnConfig.enabled && cdnConfig.getOrigin() ? ' ' + cdnConfig.getOrigin() : '';
  const isHttpsRequest = Boolean(
    req.secure || req.protocol === 'https' || String(process.env.SITE_URL || '').startsWith('https://')
  );
  res.setHeader('Content-Security-Policy', [
    isHttpsRequest ? 'upgrade-insecure-requests' : '',
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' cdnjs.cloudflare.com cdn.tailwindcss.com unpkg.com cdn.jsdelivr.net cdn.bootcdn.net registry.npmmirror.com static.cloudflareinsights.com blob: data:" + cdnCspSrc,
    "style-src 'self' 'unsafe-inline' cdnjs.cloudflare.com cdn.tailwindcss.com unpkg.com cdn.jsdelivr.net cdn.bootcdn.net registry.npmmirror.com" + cdnCspSrc,
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https:",
    "font-src 'self' data: cdnjs.cloudflare.com cdn.jsdelivr.net unpkg.com at.alicdn.com" + cdnCspSrc,
    "connect-src 'self' https: ws: wss:",
    "worker-src 'self' blob: data:" + cdnCspSrc,
    "frame-src 'self' https:",
    "frame-ancestors 'self'",
    "form-action 'self'",
    "base-uri 'self'"
  ].filter(Boolean).join('; '));

  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }
  next();
});

// ============ 上传保护、静态回退与模板引擎 ============
app.use(protectUploads);
app.use(publicStaticMiddleware);
if (pkgPublicStaticMiddleware) app.use(pkgPublicStaticMiddleware);
app.use('/uploads', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return res.status(404).end();
  }
  return next();
});

app.use(expressLayouts);
app.set('view engine', 'ejs');
app.set('view cache', process.env.DISABLE_VIEW_CACHE !== '1');
app.set('views', path.join(ROOT_DIR, 'views'));
app.set('layout', 'frontend/layout');

app.locals.jsJson = function (value) {
  return JSON.stringify(value === undefined ? null : value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
};

function getCachedNavPages(db) {
  const cacheKey = 'nav_pages';
  let navPages = pageCache.get(cacheKey);
  if (!navPages) {
    try {
      navPages = queryAll(db, "SELECT * FROM pages WHERE status = 'published' AND parent_id = 0 ORDER BY sort_order ASC");
      pageCache.set(cacheKey, navPages);
    } catch (err) {
      navPages = [];
    }
  }
  return navPages;
}

const STATIC_PREFIXES = ['/css/', '/js/', '/fonts/', '/uploads/', '/vendor/', '/pwa/', '/assets/'];
const isStaticPath = (p) => STATIC_PREFIXES.some(prefix => p.startsWith(prefix)) ||
  p === '/favicon.ico' || p === '/favicon.png' || p === '/robots.txt' || p === '/sw.js' || p === '/manifest.json';

// ============ 全局上下文注入 ============
app.use((req, res, next) => {
  req.db = getDb();
  if (!req.db) {
    if (req.path.startsWith('/api/')) {
      return res.status(503).json({ error: '服务暂时不可用，数据库正在初始化' });
    }
    return res.status(503).render('frontend/error', {
      message: '服务暂时不可用',
      error: '数据库正在初始化，请稍后刷新页面',
      user: null,
      settings: {}
    });
  }

  if (isStaticPath(req.path)) {
    res.locals.user = req.session.user || null;
    res.locals.cdn = cdnConfig;
    return next();
  }

  res.locals.user = req.session.user || null;
  res.locals.settings = getSettings(req.db);
  res.locals.beian = resolveBeianInfo(res.locals.settings);
  const { siteTheme, siteCustomCss } = getSiteThemeData(res.locals.settings);
  const userThemePrefs = res.locals.user ? getUserThemePrefs(req.db, res.locals.user.id) : null;
  res.locals.siteTheme = siteTheme;
  res.locals.siteCustomCss = siteCustomCss;
  res.locals.userThemePrefs = userThemePrefs;
  res.locals.userCustomCss = (res.locals.user && userThemePrefs && siteTheme.allowUserCustomize && siteTheme.allowUserCustomCss)
    ? userThemePrefs.customCss
    : '';
  res.locals.themeBootstrapJson = serializeForScript({
    site: siteTheme,
    user: userThemePrefs ? {
      theme: userThemePrefs.theme,
      presets: userThemePrefs.presets,
      adminNav: userThemePrefs.adminNav
    } : null,
    loggedIn: Boolean(res.locals.user)
  });
  res.locals.navPages = getCachedNavPages(req.db);
  res.locals.userPermKeys = resolveUserPermKeys(req);
  res.locals.canAccess = (permKey) => userCanAccess(req, permKey);
  res.locals.hasPermKey = hasPermKey;

  const isStatelessProbe = req.path === '/health' || req.path.startsWith('/api/v1/');
  if (!isStatelessProbe && req.session && !req.session.doubleSubmitToken) {
    req.session.doubleSubmitToken = generateToken();
  }
  res.locals.csrfToken = (!isStatelessProbe && req.session && req.session.doubleSubmitToken) || '';
  res.locals.cdn = cdnConfig;
  res.locals.layout = featureRegistry.resolveLayout(req.path, 'frontend/layout');

  res.locals.showBindEmailPrompt = false;
  if (req.session && req.session.user && req.session.promptBindEmail) {
    const acceptsHtml = String(req.headers.accept || '').includes('text/html');
    const isPageGet = req.method === 'GET' && acceptsHtml && !req.path.startsWith('/api/');
    const layoutSupportsPrompt = res.locals.layout === 'frontend/layout' || res.locals.layout === 'admin/layout';
    if (isPageGet && layoutSupportsPrompt) {
      res.locals.showBindEmailPrompt = !req.path.startsWith('/account');
      req.session.promptBindEmail = false;
    }
  }

  next();
});

// ============ Setup 引导与操作日志 ============
app.use((req, res, next) => {
  if (req.path.startsWith('/setup') ||
      req.path.startsWith('/health') ||
      req.path.startsWith('/security/challenge') ||
      req.path.startsWith('/api/') ||
      req.path.startsWith('/css/') ||
      req.path.startsWith('/js/') ||
      req.path.startsWith('/uploads/') ||
      req.xhr ||
      req.headers['x-requested-with'] === 'XMLHttpRequest') {
    return next();
  }
  if (!isSetupCompleted()) return res.redirect('/setup');
  next();
});

app.use(activityLogger);

// ============ AI 独立域名隔离 ============
const AI_PUBLIC_ORIGIN = (() => {
  try {
    const raw = String(process.env.AI_SERVICE_URL || '').trim();
    return raw ? new URL(raw).origin : '';
  } catch (e) {
    return '';
  }
})();
const AI_PUBLIC_HOST = (() => {
  try {
    return AI_PUBLIC_ORIGIN ? new URL(AI_PUBLIC_ORIGIN).host : '';
  } catch (e) {
    return '';
  }
})();

function getMainPublicOrigin(req, res) {
  let raw = process.env.MAIN_SITE_URL || process.env.SITE_URL || '';
  if (!raw && res && res.locals && res.locals.settings) raw = res.locals.settings.site_url || '';
  try {
    if (raw) return new URL(raw).origin;
  } catch (e) { /* ignore */ }
  try {
    return new URL(req.siteBaseUrl || '').origin;
  } catch (e) {
    return '';
  }
}

function getMainPublicHost(req, res) {
  const origin = getMainPublicOrigin(req, res);
  try {
    return origin ? new URL(origin).host : '';
  } catch (e) {
    return '';
  }
}

const AI_HOST_ALLOWED_PREFIXES = [
  '/ai-chat', '/ai-image', '/ai-canvas', '/characters',
  '/share', '/auth', '/oauth', '/security/challenge', '/api/',
  '/css/', '/js/', '/fonts/', '/uploads/', '/vendor/', '/assets/', '/pwa/'
];
const AI_HOST_ALLOWED_EXACT = [
  '/favicon.ico', '/favicon.png', '/robots.txt', '/manifest.json', '/sw.js', '/health',
  '/messages/check-popup', '/messages/unread-count'
];

function isAiHostAllowedPath(pathname) {
  if (AI_HOST_ALLOWED_EXACT.indexOf(pathname) !== -1) return true;
  for (const prefix of AI_HOST_ALLOWED_PREFIXES) {
    if (prefix.endsWith('/')) {
      if (pathname.startsWith(prefix)) return true;
    } else if (pathname === prefix || pathname.startsWith(prefix + '/')) {
      return true;
    }
  }
  return false;
}

app.use((req, res, next) => {
  const host = req.get('host') || '';
  const mainOrigin = getMainPublicOrigin(req, res);
  const mainHost = getMainPublicHost(req, res);
  const isAiOnlyHost = Boolean(AI_PUBLIC_HOST) && host === AI_PUBLIC_HOST && mainHost !== AI_PUBLIC_HOST;

  if (req.method === 'GET' && req.path === '/login') {
    const returnTo = isAiOnlyHost ? '/ai-chat' : '/';
    return res.redirect('/auth/frontend/login?returnTo=' + encodeURIComponent(returnTo));
  }

  if (isAiOnlyHost) {
    if (req.method === 'GET') {
      if (req.path === '/') return res.redirect(AI_PUBLIC_ORIGIN + '/ai-chat');
      if (!isAiHostAllowedPath(req.path) && mainOrigin && mainOrigin !== AI_PUBLIC_ORIGIN) {
        return res.redirect(302, mainOrigin + (req.originalUrl || req.path));
      }
      return next();
    }
    if (!isAiHostAllowedPath(req.path)) {
      if (req.path.includes('/api/') || String(req.headers.accept || '').includes('json')) {
        return res.status(404).json({ error: '页面不存在' });
      }
      return res.status(404).type('text/plain; charset=utf-8').send('404 - 页面不存在');
    }
    return next();
  }

  if (req.method === 'GET' && AI_PUBLIC_ORIGIN && mainOrigin && mainHost && AI_PUBLIC_HOST && mainHost !== AI_PUBLIC_HOST) {
    const p = req.path;
    const isAiPage = (p === '/ai-chat' || p.startsWith('/ai-chat/')
      || p === '/ai-image' || p.startsWith('/ai-image/')
      || p === '/ai-canvas' || p.startsWith('/ai-canvas/')
      || p === '/characters' || p.startsWith('/characters/'))
      && !p.includes('/api/');
    if (isAiPage && String(req.headers.accept || '').includes('text/html')) {
      return res.redirect(302, AI_PUBLIC_ORIGIN + (req.originalUrl || p));
    }
  }
  next();
});

// ============ 路由装配（外围适配器 + 功能模块注册表） ============
app.use('/auth', globalLimiter, aiSso.router);
app.use('/auth', globalLimiter, aiSso.aiLoginRouter);
app.use('/oauth', globalLimiter, oauthRoutes);
app.use('/api/theme-prefs', globalLimiter, themePrefsRoutes);
app.use('/api/v1', globalLimiter, apiLimiter, apiAccessLogger, apiRoutes);

featureRegistry.mountBeforeMaintenance(app, globalLimiter);
app.use(maintenanceMiddleware);
featureRegistry.mountAfterMaintenance(app, globalLimiter);

// ============ 健康检查 ============
app.get('/health', (req, res) => {
  const db = getDb();
  let dbStatus = 'ok';
  try {
    if (db) db.run('SELECT 1');
  } catch (e) {
    dbStatus = 'error';
  }
  res.json({
    status: 'running',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    features: featureRegistry.features.map(f => f.name),
    ...monitor.getSystemInfo(),
    db: dbStatus
  });
});

// ============ 404 & 全局错误处理 ============
app.use((req, res) => {
  if (req.path.startsWith('/api/') || req.path.includes('/api/')) return res.status(404).json({ error: '接口不存在' });
  try {
    res.status(404).render('frontend/error', {
      message: '页面未找到',
      error: '您请求的页面不存在',
      user: req.session.user || null,
      settings: res.locals.settings || {}
    });
  } catch (renderErr) {
    console.error('[404] 错误模板渲染失败:', renderErr.message);
    res.status(404).send('<h1>404 - 页面未找到</h1>');
  }
});

app.use((err, req, res, _next) => {
  console.error('服务器错误:', err);
  monitor.recordError();

  if (err.type === 'entity.too.large') {
    const wantJson = req.path.startsWith('/api/') || req.xhr || String(req.headers.accept || '').includes('json');
    if (wantJson) {
      return res.status(413).json({
        error: '请求数据过大：单次提交上限为 50MB。表格文档过大通常因行列/内容过多，请精简表格或拆分后重试',
        code: 'PAYLOAD_TOO_LARGE'
      });
    }
    return res.status(413).render('frontend/error', {
      message: '提交的数据过大',
      error: '单次提交上限为 50MB，请精简内容后重试',
      user: req.session ? req.session.user : null,
      settings: res.locals ? (res.locals.settings || {}) : {}
    });
  }

  if (req.path.startsWith('/api/')) {
    const status = err.status || (err.code === 'LIMIT_FILE_SIZE' || err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? 400 : 500);
    const message = err.code === 'LIMIT_FILE_SIZE' ? '文件大小超出限制'
      : (status >= 500 && process.env.NODE_ENV === 'production' ? '服务器内部错误' : (err.message || '服务器内部错误'));
    return res.status(status).json({ error: message });
  }

  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: '文件大小超出该上传的限制' });
  if (err.code === 'LIMIT_FILE_COUNT') return res.status(413).json({ error: '文件数量超出限制（最多30个）' });
  if (err.code === 'LIMIT_UNEXPECTED_FILE') return res.status(400).json({ error: '意外的文件字段' });
  if (err.message && (err.message.includes('不支持的文件类型') || err.message.includes('MIME'))) {
    return res.status(400).json({ error: err.message });
  }

  const status = err.status || 500;
  try {
    res.status(status).render('frontend/error', {
      message: status === 404 ? '页面未找到' : '服务器内部错误',
      error: process.env.NODE_ENV === 'production'
        ? (status === 404 ? '您请求的页面不存在' : '请稍后再试')
        : '发生错误，请查看服务器日志',
      user: req.session ? req.session.user : null,
      settings: res.locals ? (res.locals.settings || {}) : {}
    });
  } catch (renderErr) {
    console.error('[' + status + '] 错误模板渲染失败:', renderErr.message);
    res.status(status).send(status === 404 ? '<h1>404 - 页面未找到</h1>' : '<h1>500 - 服务器内部错误</h1>');
  }
});

// ============ 启动与优雅停机 ============
async function start() {
  try {
    await initDatabase();
    const { cleanupExpiredTokens } = require('../../core/infra/tokens');
    cleanupExpiredTokens();
    console.log('数据库初始化成功');

    try {
      const db = getDb();
      if (db) {
        cdnConfig.loadFromDatabase(db);
        console.log('CDN配置加载成功:', cdnConfig.enabled ? '已启用' : '未启用');
      }
    } catch (err) {
      console.error('[app] Failed to load CDN config:', err.message);
      cdnConfig.loadFromEnv();
    }

    await featureRegistry.startAll({ app, getDb });

    const MAX_LISTEN_RETRY = 10;
    const LISTEN_RETRY_DELAY = 1000;
    let listenAttempt = 0;

    const applyServerTuning = (s) => {
      s.timeout = 0;
      s.requestTimeout = 0; // 取消总时长 120s 硬杀，长流式 SSE / 多轮续写由各自心跳与空闲超时控制
      s.headersTimeout = 60000;
      s.keepAliveTimeout = 65000;
    };

    let server = null;
    const listenWithRetry = () => {
      listenAttempt++;
      server = app.listen(PORT, '0.0.0.0', () => {
        console.log(`服务器运行在 http://0.0.0.0:${PORT}`);
        console.log(`环境: ${process.env.NODE_ENV || 'development'}`);
        if (listenAttempt > 1) {
          console.log(`[app] 端口在第 ${listenAttempt} 次尝试后成功监听（旧进程已退出）`);
        }
        if (process.send) process.send('ready');

        if (process.env.NODE_ENV === 'production' || process.env.pm_id || process.env.PM2_HOME) {
          setTimeout(() => {
            try {
              const { notifyAdmins } = require('../../core/infra/notify');
              const db = getDb();
              if (!db) return;
              const startedAt = new Date().toLocaleString('zh-CN', { hour12: false });
              const instance = process.env.NODE_APP_INSTANCE || '0';
              notifyAdmins(db, {
                type: 'server_alert',
                title: '服务已重启',
                content: '站点服务已于 ' + startedAt + ' 启动（端口 ' + PORT + '，PID ' + process.pid +
                  '，环境 ' + (process.env.NODE_ENV || 'development') + '）。',
                targetType: 'server_alert',
                emailDetails: [
                  { label: '启动时间', value: startedAt },
                  { label: '监听端口', value: String(PORT) },
                  { label: '进程 PID', value: String(process.pid) },
                  { label: 'PM2 实例', value: String(instance) },
                  { label: '运行环境', value: process.env.NODE_ENV || 'development' }
                ],
                emailActionPath: '/admin/activity-logs',
                emailActionText: '进入后台'
              });
            } catch (err) {
              console.error('[app] 重启通知失败:', err.message);
            }
          }, 3000);
        }
      });

      applyServerTuning(server);
      server.on('error', (err) => {
        if (err.code !== 'EADDRINUSE') {
          console.error('[错误] HTTP 服务启动失败:', err.message);
          return;
        }
        if (listenAttempt <= MAX_LISTEN_RETRY) {
          console.warn(`[app] 端口 ${PORT} 仍被占用（第 ${listenAttempt}/${MAX_LISTEN_RETRY} 次），${LISTEN_RETRY_DELAY}ms 后重试...`);
          setTimeout(listenWithRetry, LISTEN_RETRY_DELAY);
          return;
        }
        console.error(`[错误] 端口 ${PORT} 已被占用，请更换端口（PORT环境变量）或关闭占用进程`);
        process.exit(1);
      });
    };
    listenWithRetry();

    process.on('uncaughtException', (err) => {
      console.error('[FATAL] uncaughtException:', err);
      server.close(async () => {
        await featureRegistry.stopAll({ getDb });
        const { closeDatabase } = require('../../core/db/database');
        closeDatabase();
        setTimeout(() => process.exit(1), 2000);
      });
      setTimeout(() => process.exit(1), 10000);
    });

    process.on('unhandledRejection', (reason) => {
      console.error('[WARN] unhandledRejection:', reason);
    });

    const gracefulShutdown = (signal) => {
      console.log(`[INFO] ${signal} received, shutting down...`);
      server.close(async () => {
        await featureRegistry.stopAll({ getDb });
        const { closeDatabase } = require('../../core/db/database');
        closeDatabase();
        process.exit(0);
      });
      setTimeout(() => {
        console.error('[WARN] Forced shutdown after timeout');
        process.exit(1);
      }, 10000);
    };

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));

    if (global.gc) global.gc();
  } catch (err) {
    console.error('启动失败:', err);
    process.exit(1);
  }
}

start();

module.exports = app;
module.exports.featureRegistry = featureRegistry;
