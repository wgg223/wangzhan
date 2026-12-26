/**
 * AI 微服务入口（独立进程 / 独立端口 / 可选独立站点）
 * ============================================================
 * 定位：
 *   - 把 AI 聊天、AI 生图、AI 画布、角色卡广场从主站进程里独立出来，
 *     拥有自己的 Node 进程、端口与可选独立 IP/域名（由 Nginx + deploy.py 配置）；
 *   - 账号体系仍使用主站：同一个 database.sqlite、同一张 users 表、
 *     同一个 SESSION_SECRET、同一个 sessions 表（SQLite 会话存储）。
 *
 * 两种访问形态都能工作：
 *   1) 同机同域按路径分流：Nginx 把 /ai-chat、/ai-image、/ai-canvas、/characters
 *      反代到本服务；浏览器 Cookie 与主站天然共用（Cookie 不区分端口）。
 *   2) 独立 IP / 独立域名：Cookie 不互通时，未登录跳转主站
 *      /auth/ai-handoff 签发 60 秒单次票据，再由本服务 /auth/ai-login 核销建会话。
 *
 * 启动：node server/ai-service.js
 * 环境变量（均可写入 .env.ai，由 deploy.py 生成）：
 *   AI_SERVICE_PORT   监听端口，默认 3100
 *   AI_SERVICE_BIND   监听地址，默认 127.0.0.1（仅 Nginx 回源；直连调试可设 0.0.0.0）
 *   AI_SERVICE_URL    AI 站对外地址（票据跳转目标），如 http://1.2.3.4 或 https://ai.example.com
 *   MAIN_SITE_URL     主站对外地址，如 https://example.com
 *   SESSION_COOKIE_DOMAIN  可选，主站与 AI 站为同一父域的不同子域时设为 .example.com
 *   SESSION_SECRET    必须与主站一致
 *   TRUST_PROXY       反代层数，Nginx 回源建议 1
 */

// 先加载主站 .env（数据库/密钥等公共配置），再加载 AI 专属 .env.ai（覆盖 AI_*）
require('dotenv').config();
require('dotenv').config({ path: require('path').join(__dirname, '../../../.env.ai'), override: true });

const express = require('express');
const path = require('path');
const crypto = require('crypto');
const session = require('express-session');
const expressLayouts = require('express-ejs-layouts');

const { initDatabase, getDb, queryAll, queryOne, isSetupCompleted } = require('../../core/db/database');
const { pageCache } = require('../../core/infra/cache');
const { monitor } = require('../../core/infra/monitor');
const { globalLimiter } = require('../../core/security/rate-limiter');
const { maintenanceMiddleware } = require('../../core/http/maintenance');
const { generateToken } = require('../../core/security/security');
const { getSettings } = require('../../core/utils/settings');
const { resolveBeianInfo } = require('../../core/utils/beian');
const securityChallengeRoutes = require('../../features/auth/security-challenge.routes');
const { protectUploads } = require('../../core/security/upload-protect');
const { activityLogger } = require('../../core/http/activity-logger');
const { compressionMiddleware } = require('../../core/http/compression');
const cdnConfig = require('../../../cdn-config');

const app = express();
const PORT = parseInt(process.env.AI_SERVICE_PORT || '3100', 10);
const HOST = process.env.AI_SERVICE_BIND || '127.0.0.1';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// 生产环境必须与主站共享会话密钥，否则两个进程签发的 Cookie 互不认可
if (IS_PRODUCTION && !process.env.SESSION_SECRET) {
  console.error('[AI服务] 生产环境缺少 SESSION_SECRET（必须与主站一致）');
  process.exit(1);
}

app.set('trust proxy', process.env.TRUST_PROXY ? parseInt(process.env.TRUST_PROXY, 10) : 0);

// ============ 站点 BaseURL ============
// AI 站优先使用 AI_SERVICE_URL；未配置时回退当前请求 Host（直连/调试场景）
app.use((req, res, next) => {
  let baseUrl = process.env.AI_SERVICE_URL || '';
  if (!baseUrl) baseUrl = `${req.protocol}://${req.get('host')}`;
  baseUrl = baseUrl.replace(/\/+$/, '');
  req.siteBaseUrl = baseUrl;
  res.locals.siteBaseUrl = baseUrl;
  next();
});

// ============ AI 独立域名自动跳转 ============
// 主站域名下的 AI 页面（Nginx 把 /ai-chat 等路径反代到本服务）统一 302 到配置的 AI 站点，
// 让地址栏自动切换到 ai.example.com，而不是继续停留在主域名。
// 只处理 HTML 页面导航：接口/XHR/静态资源/auth 不跳转，避免跨域请求与登录回跳被破坏；
// AI 域名自身 Host 与配置一致时不跳转，杜绝循环。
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

app.use((req, res, next) => {
  if (req.method !== 'GET' || !AI_PUBLIC_ORIGIN || !AI_PUBLIC_HOST) return next();
  if (req.xhr || String(req.headers['x-requested-with'] || '').toLowerCase() === 'xmlhttprequest') return next();

  const p = req.path;
  if (p.startsWith('/auth') || p.startsWith('/health') || p.includes('/api/')) return next();
  if (!String(req.headers.accept || '').includes('text/html')) return next();

  const isAiPage = p === '/ai-chat' || p.startsWith('/ai-chat/')
    || p === '/ai-image' || p.startsWith('/ai-image/')
    || p === '/ai-canvas' || p.startsWith('/ai-canvas/')
    || p === '/characters' || p.startsWith('/characters/');
  if (!isAiPage) return next();
  if (req.get('host') === AI_PUBLIC_HOST) return next();

  return res.redirect(302, AI_PUBLIC_ORIGIN + (req.originalUrl || p));
});

// ============ 请求监控 ============
app.use((req, res, next) => {
  monitor.recordRequest();
  next();
});

// ============ 响应压缩 & 公开静态快路径 ============
app.use(compressionMiddleware);

const PUBLIC_STATIC_PREFIXES = ['/css/', '/js/', '/fonts/', '/vendor/', '/pwa/', '/assets/'];
const PUBLIC_STATIC_FILES = new Set(['/favicon.ico', '/favicon.png', '/robots.txt', '/manifest.json', '/sw.js']);
const isPublicStaticPath = (p) => PUBLIC_STATIC_PREFIXES.some(prefix => p.startsWith(prefix)) || PUBLIC_STATIC_FILES.has(p);

const publicStaticMiddleware = express.static(path.join(__dirname, '../../../public'), {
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
});

app.use((req, res, next) => {
  if ((req.method !== 'GET' && req.method !== 'HEAD') || !isPublicStaticPath(req.path)) {
    return next();
  }
  return publicStaticMiddleware(req, res, next);
});

app.use(require('cookie-parser')());

// 与主站保持一致的解析上限：AI 角色卡上传走 multipart，这里的 JSON 主要是会话/消息与画布状态
app.use(express.json({ limit: '50mb', strict: true }));
app.use(express.urlencoded({ extended: true, limit: '50mb', parameterLimit: 1000 }));

// ============ 会话（与主站共享 SQLite 会话表） ============
const { SqliteSessionStore } = require('../../core/db/session-store');
let sessionStore;
try {
  if (require('../../core/db/database').isUsingNativeSql()) {
    sessionStore = new SqliteSessionStore(() => require('../../core/db/database').getDb());
    console.log('[AI服务][session] 使用共享 SQLite 会话存储');
  }
} catch (err) {
  console.error('[AI服务][session] SQLite 会话存储初始化失败，回退内存存储:', err.message);
}

app.use(session({
  secret: process.env.SESSION_SECRET || (() => {
    console.error('[AI服务][安全] 未设置 SESSION_SECRET，使用随机密钥（重启后会话失效）');
    return crypto.randomBytes(32).toString('hex');
  })(),
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  // 共享 SQLite 会话存储时沿用主站 Cookie 名，同域/同机不同端口直接复用登录态；
  // 配置了 SESSION_COOKIE_DOMAIN 时使用与主站一致的新名字 connect.sid.v2，
  // 避免历史 host-only connect.sid 与 Domain 级 Cookie 同名并存、旧会话压住新登录态；
  // 未启用共享存储（sql.js 回退 / store 初始化失败）时改用独立 Cookie 名，
  // 避免两个进程各自的内存会话互相覆盖导致主站掉线（改走 SSO 票据登录）
  name: sessionStore
    ? (process.env.SESSION_COOKIE_DOMAIN ? 'connect.sid.v2' : 'connect.sid')
    : 'aisid',
  cookie: {
    secure: 'auto',
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    domain: process.env.SESSION_COOKIE_DOMAIN || undefined,
    maxAge: 24 * 60 * 60 * 1000
  }
}));

// 一次性清理旧版 connect.sid（connect.sid → connect.sid.v2 迁移）。
// 仅在启用共享父域且共享会话存储时执行；否则本服务并未使用该 Cookie，清掉会误伤主站登录态。
app.use((req, res, next) => {
  if (!process.env.SESSION_COOKIE_DOMAIN || !sessionStore) return next();
  const raw = String(req.headers.cookie || '');
  if (!/(?:^|;\s*)connect\.sid=/.test(raw)) return next();
  res.clearCookie('connect.sid', { path: '/' });
  res.clearCookie('connect.sid', { path: '/', domain: process.env.SESSION_COOKIE_DOMAIN });
  next();
});

// ============ CSP nonce ============
app.use((req, res, next) => {
  res.locals.nonce = crypto.randomBytes(16).toString('base64');
  next();
});

// ============ 安全响应头（与主站 server/app.js 保持一致） ============
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('X-Download-Options', 'noopen');

  let cdnCspSrc = '';
  if (cdnConfig.enabled) {
    const cdnOrigin = cdnConfig.getOrigin();
    if (cdnOrigin) cdnCspSrc = ' ' + cdnOrigin;
  }
  const isHttpsRequest = Boolean(
    req.secure ||
    req.protocol === 'https' ||
    String(process.env.SITE_URL || '').startsWith('https://')
  );
  res.setHeader('Content-Security-Policy', [
    isHttpsRequest ? 'upgrade-insecure-requests' : '',
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' cdnjs.cloudflare.com cdn.tailwindcss.com unpkg.com cdn.jsdelivr.net cdn.bootcdn.net registry.npmmirror.com static.cloudflareinsights.com blob: data:" + cdnCspSrc,
    "style-src 'self' 'unsafe-inline' cdnjs.cloudflare.com cdn.tailwindcss.com unpkg.com cdn.jsdelivr.net cdn.bootcdn.net registry.npmmirror.com" + cdnCspSrc,
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: cdnjs.cloudflare.com cdn.jsdelivr.net unpkg.com at.alicdn.com" + cdnCspSrc,
    "connect-src 'self' https: ws: wss:",
    "worker-src 'self' blob: data:" + cdnCspSrc,
    "frame-src 'self' https:",
    "frame-ancestors 'self'",
    "form-action 'self'",
    "base-uri 'self'"
  ].filter(Boolean).join('; '));

  if (IS_PRODUCTION) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }
  next();
});

// ============ 模板引擎 ============
app.use(expressLayouts);
app.set('view engine', 'ejs');
app.set('view cache', process.env.DISABLE_VIEW_CACHE !== '1');
app.set('views', path.join(__dirname, '../../../views'));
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

// 静态资源路径集合（与主站一致，命中时跳过设置/导航查询）
const STATIC_PREFIXES = ['/css/', '/js/', '/fonts/', '/uploads/', '/vendor/', '/pwa/', '/assets/'];
const isStaticPath = (p) => STATIC_PREFIXES.some(prefix => p.startsWith(prefix)) ||
  p === '/favicon.ico' || p === '/favicon.png' || p === '/robots.txt' || p === '/sw.js' || p === '/manifest.json';

// ============ 全局上下文 ============
app.use((req, res, next) => {
  req.db = getDb();
  if (!req.db) {
    if (req.path.startsWith('/api/') || req.path.includes('/api/')) {
      return res.status(503).json({ error: 'AI 服务数据库尚未就绪，请稍后重试' });
    }
    return res.status(503).type('text/html; charset=utf-8')
      .send('<h1>503 - AI 服务正在启动</h1><p>数据库尚未就绪，请稍后刷新。</p>');
  }

  res.locals.user = (req.session && req.session.user) || null;

  if (isStaticPath(req.path)) {
    res.locals.cdn = cdnConfig;
    return next();
  }

  res.locals.settings = getSettings(req.db);
  res.locals.beian = resolveBeianInfo(res.locals.settings);
  res.locals.navPages = getCachedNavPages(req.db);
  // AI 站页面里的“返回主站”必须回到主站域名：AI 域名根路径已改为进入 AI 聊天，
  // 不能再用相对根路径 /（会回到聊天页）
  res.locals.mainSiteUrl = getMainSiteUrl(req.db) || '';
  const isStatelessProbe = req.path === '/health' || req.path.startsWith('/api/v1/');
  if (!isStatelessProbe && req.session && !req.session.doubleSubmitToken) {
    req.session.doubleSubmitToken = generateToken();
  }
  res.locals.csrfToken = (!isStatelessProbe && req.session && req.session.doubleSubmitToken) || '';
  res.locals.cdn = cdnConfig;
  res.locals.showBindEmailPrompt = false;

  // 布局选择：AI 独立页面不套主站 layout；/ai-image 与无权限提示仍用前台布局（与主站一致）
  if (req.path.startsWith('/auth')) {
    res.locals.layout = false;
  } else if (req.path === '/ai-chat' || req.path === '/characters' || req.path.startsWith('/ai-canvas')) {
    res.locals.layout = false;
  } else {
    res.locals.layout = 'frontend/layout';
  }
  next();
});

// ============ 安装状态检查 ============
// AI 微服务不承载安装向导；未安装时引导用户去主站完成初始化
app.use((req, res, next) => {
  if (req.path.startsWith('/health') || isStaticPath(req.path) || req.path.startsWith('/auth') ||
      req.path.startsWith('/security/challenge') ||
      req.xhr || req.headers['x-requested-with'] === 'XMLHttpRequest') {
    return next();
  }
  if (!isSetupCompleted()) {
    const main = getMainSiteUrl(req.db);
    return res.status(503).type('text/html; charset=utf-8')
      .send('<h1>站点尚未完成初始化</h1><p>请先访问主站' +
        (main ? ' <a href="' + main + '/setup">' + main + '/setup</a>' : ' /setup 页面') +
        ' 完成安装后再使用 AI 服务。</p>');
  }
  next();
});

// ============ 上传目录保护 + 静态资源 ============
// 顺序必须是：session → req.db/全局上下文 → protectUploads → express.static
app.use(protectUploads);
app.use(publicStaticMiddleware);

// ============ 全局操作日志 ============
app.use(activityLogger);

// ============ 健康检查（维护模式白名单） ============
app.get('/health', (req, res) => {
  let dbStatus = 'ok';
  try {
    const db = getDb();
    db && db.run('SELECT 1');
  } catch (e) {
    dbStatus = 'error';
  }
  res.json({
    status: 'running',
    service: 'ai',
    port: PORT,
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    ...monitor.getSystemInfo(),
    db: dbStatus
  });
});

// ============ 统一安全验证路由（位于限流器之前） ============
app.use('/security/challenge', securityChallengeRoutes);

// ============ 主站登录桥 / 票据核销 ============
const { aiBridgeRouter } = require('./ai-sso.routes');
app.use('/auth', globalLimiter, aiBridgeRouter);

// ============ 维护模式 ============
app.use(maintenanceMiddleware);

function getMainSiteUrl(db) {
  let raw = process.env.MAIN_SITE_URL || process.env.SITE_URL || '';
  if (!raw && db) {
    try {
      const row = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'site_url'");
      raw = (row && row.setting_value) || '';
    } catch (e) { /* ignore */ }
  }
  return String(raw || '').replace(/\/+$/, '');
}

// ============ 未登录页面直达主站票据入口 ============
// isAuthenticated 只会 302 到 /auth/frontend/login，拿不到原始页面地址；
// 这里在 AI 站本地先判断一次：未登录的 HTML 页面请求带上原路径去主站换票据，
// 保证从独立 IP/域名进入 /ai-image、/ai-canvas 等页面后仍能回到原页面。
// /characters 支持游客只读浏览，不强制登录。
app.use((req, res, next) => {
  // AI 站根路径统一落到聊天页；必须在未登录跳转之前处理，
  // 否则游客访问 / 会被带去主站换票据，登录后又被送回主站首页。
  if (req.method === 'GET' && req.path === '/') return res.redirect('/ai-chat');
  if (req.session && req.session.user) return next();
  if (req.method !== 'GET') return next();
  if (req.path.startsWith('/auth') || req.path.startsWith('/health') || req.path.startsWith('/security/challenge')) return next();
  if (req.path === '/share' || req.path.startsWith('/share/')) return next();
  if (req.path === '/characters' || req.path.startsWith('/characters/')) return next();
  const accept = String(req.headers.accept || '');
  if (!accept.includes('text/html')) return next();
  const main = getMainSiteUrl(req.db);
  if (!main) return next();
  const target = req.originalUrl || '/ai-chat';
  return res.redirect(main + '/auth/ai-handoff?target=' + encodeURIComponent(target));
});

// ============ AI 业务路由 ============
const aiChatRoutes = require('../../features/ai-chat/ai-chat.routes');
const aiImageRoutes = require('../../features/ai-image/ai-image.routes');
const aiCanvasRoutes = require('../../features/ai-image/ai-canvas.routes');
const charactersRoutes = require('../../features/ai-chat/characters.routes');
const shareRoutes = require('../../features/content/share.routes');

app.use('/', globalLimiter, aiChatRoutes);
app.use('/', globalLimiter, aiImageRoutes);
app.use('/ai-canvas', globalLimiter, aiCanvasRoutes);
app.use('/', globalLimiter, charactersRoutes);
app.use('/share', globalLimiter, shareRoutes);

// 根路径与常见入口：直接访问 AI 站时给一个明确落点
app.get('/', (req, res) => {
  res.redirect('/ai-chat');
});

// ============ 404 ============
app.use((req, res) => {
  if (req.path.includes('/api/')) {
    return res.status(404).json({ error: '接口不存在' });
  }
  res.status(404).type('text/html; charset=utf-8')
    .send('<h1>404 - 页面未找到</h1><p>该页面不属于 AI 服务。</p>');
});

// ============ 错误处理 ============
app.use((err, req, res, next) => {
  console.error('[AI服务] 服务器错误:', err);
  monitor.recordError();
  if (req.path.includes('/api/')) {
    if (err.type === 'entity.too.large' || err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: '请求数据或文件过大（上限 50MB），请压缩或拆分后重试' });
    }
    const status = err.status || (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? 400 : 500);
    const message = (status >= 500 && IS_PRODUCTION ? '服务器内部错误' : (err.message || '服务器内部错误'));
    return res.status(status).json({ error: message });
  }
  if (err.type === 'entity.too.large' || err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).type('text/html; charset=utf-8')
      .send('<h1>413</h1><p>请求数据或文件过大（上限 50MB），请压缩或拆分后重试</p>');
  }
  const status = err.status || 500;
  res.status(status).type('text/html; charset=utf-8')
    .send('<h1>' + status + '</h1><p>' + (IS_PRODUCTION ? '请稍后再试' : String(err.message || '服务器内部错误')) + '</p>');
});

// ============ 启动 ============
async function start() {
  try {
    // 与主站共用数据库：只建表/索引，跳过种子数据（由主站负责播种）
    await initDatabase({ skipSeed: true });

    try {
      const db = getDb();
      if (db) cdnConfig.loadFromDatabase(db);
    } catch (err) {
      console.error('[AI服务] CDN 配置加载失败:', err.message);
      cdnConfig.loadFromEnv();
    }

    let listenAttempt = 0;
    const MAX_LISTEN_RETRY = 10;
    let server = null;

    const listenWithRetry = () => {
      listenAttempt++;
      server = app.listen(PORT, HOST, () => {
        console.log(`[AI服务] 运行在 http://${HOST}:${PORT}`);
        console.log(`[AI服务] 环境: ${process.env.NODE_ENV || 'development'}`);
        console.log(`[AI服务] 主站: ${process.env.MAIN_SITE_URL || '(未配置)'}`);
        console.log(`[AI服务] 对外地址: ${process.env.AI_SERVICE_URL || '(未配置，使用请求 Host)'}`);
        if (process.send) process.send('ready');
      });

      server.timeout = 0;
      server.requestTimeout = 120000;
      server.headersTimeout = 60000;
      server.keepAliveTimeout = 65000;

      server.on('error', (err) => {
        if (err.code !== 'EADDRINUSE') {
          console.error('[AI服务][错误] HTTP 服务启动失败:', err.message);
          return;
        }
        if (listenAttempt <= MAX_LISTEN_RETRY) {
          console.warn(`[AI服务] 端口 ${PORT} 被占用（第 ${listenAttempt}/${MAX_LISTEN_RETRY} 次），1 秒后重试...`);
          setTimeout(listenWithRetry, 1000);
          return;
        }
        console.error(`[AI服务][错误] 端口 ${PORT} 被占用，无法启动`);
        process.exit(1);
      });
    };
    listenWithRetry();

    process.on('uncaughtException', (err) => {
      console.error('[AI服务][FATAL] uncaughtException:', err);
      if (server) server.close(() => {
        try { require('../../core/db/database').closeDatabase(); } catch (e) { /* ignore */ }
        setTimeout(() => process.exit(1), 2000);
      });
      else process.exit(1);
    });
    process.on('unhandledRejection', (reason) => {
      console.error('[AI服务][WARN] unhandledRejection:', reason);
    });

    const shutdown = (signal) => {
      console.log(`[AI服务] ${signal} received, shutting down...`);
      const done = () => {
        try { require('../../core/db/database').closeDatabase(); } catch (e) { /* ignore */ }
        process.exit(0);
      };
      if (server) server.close(done);
      else done();
      setTimeout(() => process.exit(1), 10000);
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    if (global.gc) global.gc();
  } catch (err) {
    console.error('[AI服务] 启动失败:', err);
    process.exit(1);
  }
}

start();

module.exports = app;
