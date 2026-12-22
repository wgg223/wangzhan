/**
 * ============================================================
 * 服务入口文件 server/app.js（npm start 实际启动的入口）
 * ============================================================
 * 职责总览：
 *   1. 加载 .env 环境变量，生产环境强制校验 SESSION_SECRET；
 *   2. 配置信任代理层数（防 X-Forwarded-For 伪造，默认 0 不信任任何代理）；
 *   3. 注入 req.siteBaseUrl（统一站点 BaseURL，支持反代部署）；
 *   4. 挂载中间件链：请求监控 → Cookie → JSON/表单解析 → Session →
 *      CSP Nonce → 安全响应头 → 上传目录保护 → 静态资源 → 全局上下文（db/settings/navPages/layout）→
 *      setup 引导拦截 → 活动日志 → 全部业务路由 → 维护模式 → 404 → 全局错误处理；
 *   5. 启动逻辑：初始化数据库 → 清理过期 token → 加载 CDN 配置 → 初始化定时备份 →
 *      HTTP 监听（含端口冲突/超时/进程级错误处理/优雅关闭）。
 */

// 加载 .env 环境变量到 process.env（SESSION_SECRET / SITE_URL / PORT 等）
require('dotenv').config();
// 加载 AI 微服务共享配置（AI_SERVICE_URL 供 /auth/ai-handoff 票据跳转；
// SESSION_COOKIE_DOMAIN / TRUST_PROXY 需主站与 AI 站保持一致）
require('dotenv').config({ path: require('path').join(__dirname, '../.env.ai') });
const express = require('express');               // Web 框架
const path = require('path');                     // 路径处理
const crypto = require('crypto');                 // 加密（CSP nonce、会话密钥等）
const session = require('express-session');       // 会话中间件（默认内存存储）
const expressLayouts = require('express-ejs-layouts'); // EJS 布局支持（layout.ejs 套壳）
const fs = require('fs');                         // 文件系统
const cookieParser = require('cookie-parser');    // Cookie 解析
// 数据库工具：queryAll/initDatabase/getDb/isSetupCompleted
const { queryAll, initDatabase, getDb, isSetupCompleted } = require('./config/database');
// 缓存：settingsCache（设置缓存）、pageCache（页面/导航缓存）
const { settingsCache, pageCache } = require('./config/cache');
// 系统监控：recordRequest/recordError/getSystemInfo
const { monitor } = require('./config/monitor');
// 限流器：全局 / 登录 / API 三档
const { globalLimiter, loginLimiter, apiLimiter } = require('./middlewares/rate-limiter');
// 维护模式中间件
const { maintenanceMiddleware } = require('./middlewares/maintenance');
// CSRF 双提交令牌生成器（与 doubleSubmitCookie 校验共用同一套令牌）
const { generateToken } = require('./middlewares/security');
// CDN 配置模块（静态资源域名分流）
const cdnConfig = require('../cdn-config');
// 设置读取工具（settings 表 → 键值对象）
const { getSettings } = require('./utils/settings');
const { resolveBeianInfo } = require('./utils/beian');
const { getSiteThemeData, getUserThemePrefs, serializeForScript } = require('./utils/site-theme');
const themePrefsRoutes = require('./routes/theme-prefs');
const { resolveUserPermKeys, userCanAccess, hasPermKey } = require('./middlewares/auth');
const securityChallengeRoutes = require('./routes/security-challenge');
const { compressionMiddleware } = require('./middlewares/compression');

// 创建 Express 应用实例；默认监听端口 3000（可用 PORT 环境变量覆盖）
const app = express();
const PORT = process.env.PORT || 3000;

// ============ 生产环境启动检查 ============
// 缺少 SESSION_SECRET 时直接拒绝启动，避免弱密钥会话
if (process.env.NODE_ENV === 'production') {
  const requiredEnvVars = ['SESSION_SECRET'];
  const missing = requiredEnvVars.filter(v => !process.env[v]);
  if (missing.length > 0) {
    console.error('[安全错误] 生产环境缺少必要的环境变量:', missing.join(', '));
    console.error('请设置这些变量后再启动应用');
    process.exit(1);
  }
}

// ============ 信任代理层数 ============
// Nginx/CDN 回源设为 1，直接暴露设为 0（防 X-Forwarded-For 伪造绕过限流/验证码）
// 安全默认：不设 TRUST_PROXY 时为 0（不信任任何代理），需在反代后部署时显式配置
app.set('trust proxy', process.env.TRUST_PROXY ? parseInt(process.env.TRUST_PROXY, 10) : 0);

// ============ 站点 BaseURL 中间件 ============
// 统一 req.siteBaseUrl：优先 SITE_URL 环境变量（反代后 req.protocol 可能为 http，导致回调/分享地址错误）
// 未配置时回退到 req.protocol + host（直连部署场景）
app.use((req, res, next) => {
  let baseUrl = process.env.SITE_URL || '';
  if (!baseUrl) {
    baseUrl = `${req.protocol}://${req.get('host')}`;
  }
  baseUrl = baseUrl.replace(/\/+$/, ''); // 去除末尾斜杠
  req.siteBaseUrl = baseUrl;             // 供服务端拼接绝对 URL
  res.locals.siteBaseUrl = baseUrl;      // 供模板直接使用
  next();
});

// ============ 请求监控 ============
// 每个请求计数（用于 /health 与 dashboard 的 QPS 统计）
app.use((req, res, next) => {
  monitor.recordRequest();
  next();
});

// ============ 响应压缩 & 纯公开静态快路径（绕开 Session / CSP / DB 开销） ============
app.use(compressionMiddleware);

const PUBLIC_STATIC_PREFIXES = ['/css/', '/js/', '/fonts/', '/vendor/', '/pwa/', '/assets/'];
const PUBLIC_STATIC_FILES = new Set(['/favicon.ico', '/favicon.png', '/robots.txt', '/manifest.json', '/sw.js']);
const isPublicStaticPath = (p) => PUBLIC_STATIC_PREFIXES.some(prefix => p.startsWith(prefix)) || PUBLIC_STATIC_FILES.has(p);

const staticServeOptions = {
  maxAge: '30d',        // 浏览器缓存 30 天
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
const publicStaticMiddleware = express.static(path.join(__dirname, '../public'), staticServeOptions);
const pkgPublicStaticMiddleware = process.pkg
  ? express.static(require('./config/app-root').publicDir, staticServeOptions)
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

// ============ 基础解析中间件 ============
app.use(cookieParser()); // 解析 Cookie

// JSON 请求体解析：上限 50MB（支持 Luckysheet 大表格保存），strict 模式（只接受对象/数组顶层）
app.use(express.json({
  limit: '50mb',
  strict: true
}));
// 表单（x-www-form-urlencoded）解析：上限 50MB（支持 Luckysheet 大表格保存）、最多 1000 个参数（防参数洪泛）
app.use(express.urlencoded({
  extended: true,
  limit: '50mb',
  parameterLimit: 1000
}));

// ============ 会话中间件 ============
// 优先使用 SQLite 会话存储（降低 V8 堆内存驻留 + 服务重启不掉线）；
// 仅在 better-sqlite3 原生模式下启用，失败时自动回退内存存储（默认行为）
const { SqliteSessionStore } = require('./config/session-store');
let sessionStore;
try {
  if (require('./config/database').isUsingNativeSql()) {
    sessionStore = new SqliteSessionStore(() => require('./config/database').getDb());
    console.log('[session] 使用 SQLite 会话存储');
  }
} catch (err) {
  console.error('[session] SQLite 会话存储初始化失败，回退内存存储:', err.message);
  sessionStore = undefined;
}

// 会话 Cookie 名：配置共享父域（SESSION_COOKIE_DOMAIN）时换用新名字。
// 历史主站 Cookie 是 host-only 的 connect.sid；启用 Domain 级 Cookie 后浏览器会同时保留
// 两个同名 Cookie（host-only + Domain），且通常先发送创建更早的旧 Cookie；
// express-session 只解析第一个，旧游客会话会压住新登录会话，表现为“登录后一直提示登录”。
// 换名后旧 Cookie 不再被读取，用户重新登录一次即可恢复；未配置共享域时保持原名兼容。
const SESSION_COOKIE_NAME = process.env.SESSION_COOKIE_DOMAIN ? 'connect.sid.v2' : 'connect.sid';

app.use(session({
  // 会话签名密钥：优先环境变量；未设置时生成随机密钥（重启后所有会话失效，仅限开发）
  secret: process.env.SESSION_SECRET || (() => {
    console.error('[安全] 未设置 SESSION_SECRET 环境变量，使用随机密钥（重启后所有会话失效）');
    return crypto.randomBytes(32).toString('hex');
  })(),
  store: sessionStore,          // undefined 时 express-session 使用默认内存存储
  resave: false,          // 会话未修改时不强制重存
  saveUninitialized: false, // 未初始化的会话不写 Cookie（减少无状态请求的存储）
  rolling: true,          // 每次响应刷新会话有效期（活跃用户不掉线）
  name: SESSION_COOKIE_NAME, // 会话 Cookie 名（共享父域时使用 v2，避开历史 host-only Cookie）
  cookie: {
    // 'auto'：express-session 按"连接是否加密"决定 Secure 标记（并非恒为 true）。
    // 反代 TLS 终结部署必须设置 TRUST_PROXY=1，否则 req.secure 恒 false，
    // Cookie 不带 Secure 标记，HTTP 明文访问时可被嗅探。直连 HTTPS 部署无需配置。
    secure: 'auto',
    httpOnly: true,       // 禁止 JS 读取（防 XSS 窃取会话）
    sameSite: 'lax',      // CSRF 基础防护（同站请求携带，跨站 POST 不带）
    path: '/',
    // 主站与 AI 微服务部署在不同子域名时，用 SESSION_COOKIE_DOMAIN=.example.com
    // 让登录 Cookie 同时下发给 ai.example.com（未配置时保持 host-only）
    domain: process.env.SESSION_COOKIE_DOMAIN || undefined,
    maxAge: 24 * 60 * 60 * 1000 // 24 小时有效
  }
}));

// 一次性清理旧版会话 Cookie（connect.sid → connect.sid.v2 迁移）：
// 浏览器里历史 host-only 与父域 Cookie 可能同时存在，删除后只保留新名字，避免再次同名覆盖。
app.use((req, res, next) => {
  if (!process.env.SESSION_COOKIE_DOMAIN) return next();
  const raw = String(req.headers.cookie || '');
  if (!/(?:^|;\s*)connect\.sid=/.test(raw)) return next();
  res.clearCookie('connect.sid', { path: '/' });
  res.clearCookie('connect.sid', { path: '/', domain: process.env.SESSION_COOKIE_DOMAIN });
  next();
});

// ============ CSP Nonce 中间件 ============
// 每个请求生成随机 nonce，供模板内联脚本/样式使用
// 迁移完成后，CSP 中的 'unsafe-inline' 将替换为 'nonce-<%= nonce %>'
app.use((req, res, next) => {
  res.locals.nonce = crypto.randomBytes(16).toString('base64');
  next();
});

// ============ 安全响应头中间件 ============
// 必须位于 express.static 之前，确保静态资源/上传文件也携带 nosniff/CSP 等头
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff'); // 禁止 MIME 类型嗅探
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');     // 禁止被 iframe 嵌入（防点击劫持）
  res.setHeader('X-XSS-Protection', '1; mode=block'); // 旧浏览器 XSS 过滤器
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin'); // 外链不泄露完整 URL
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('X-Download-Options', 'noopen');      // IE 下载窗口不自动打开文件

  // CSP 内容安全策略：白名单式限制资源加载来源
  // CDN 启用且为自定义域名时，动态注入到 script/style/font/worker 白名单，
  // 否则启用 CDN 后自定义子域名（如 cdn.example.com）的 JS/CSS/字体会被浏览器拦截
  var cdnCspSrc = '';
  if (cdnConfig.enabled) {
    var cdnOrigin = cdnConfig.getOrigin();
    if (cdnOrigin) cdnCspSrc = ' ' + cdnOrigin;
  }
  const isHttpsRequest = Boolean(
    req.secure ||
    req.protocol === 'https' ||
    String(process.env.SITE_URL || '').startsWith('https://')
  );
  res.setHeader('Content-Security-Policy', [
    // 仅在 HTTPS 站点/请求下自动升级第三方 http:// 资源，避免本地 HTTP 开发时将同源请求强升为 https 导致 TLS 失败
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

  // 生产环境强制 HSTS（一年 + 子域 + 预加载列表）
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
  }
  next();
});

// ============ 上传目录保护 ============
// 拦截 /uploads/images、/uploads/ai-images 未授权直链，必须位于 express.static 之前
const { protectUploads } = require('./middlewares/upload-protect');
app.use(protectUploads);

// ============ 上传及回退静态资源服务（公开静态资产已由前置快路径直出） ============
app.use(publicStaticMiddleware);
if (pkgPublicStaticMiddleware) {
  app.use(pkgPublicStaticMiddleware);
}

// ============ 模板引擎 ============
app.use(expressLayouts);            // 启用 EJS 布局
app.set('view engine', 'ejs');      // 视图引擎 = EJS
app.set('view cache', process.env.DISABLE_VIEW_CACHE !== '1');
app.set('views', path.join(__dirname, '../views')); // 视图目录
app.set('layout', 'frontend/layout');               // 默认布局（后续按路由覆盖）

/**
 * 内联 <script> 里注入 JSON 的安全写法：模板中用 <%- jsJson(value) %>
 * 必须用 <%-（原始输出）——<%= 会把 JSON 的双引号转义成 &quot;，
 * 浏览器解析内联脚本时直接抛 SyntaxError: Unexpected token '&'，整段脚本失效。
 * 这里额外把 < > 与 U+2028/U+2029 转成 JS 转义序列，防 </script> 截断与行分隔符断行。
 */
app.locals.jsJson = function (value) {
  return JSON.stringify(value === undefined ? null : value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
};

// 导航页缓存：顶级已发布页面列表（导航菜单用），pageCache 缓存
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

// ============ 全局上下文中间件 ============
// 为每个请求注入 db 句柄、当前用户、站点设置、导航页、CSRF 占位、CDN 配置与布局选择
// 静态资源前缀集合：命中时跳过设置/导航注入，减少无意义的缓存查找
const STATIC_PREFIXES = ['/css/', '/js/', '/fonts/', '/uploads/', '/vendor/', '/pwa/', '/assets/'];
const isStaticPath = (p) => STATIC_PREFIXES.some(prefix => p.startsWith(prefix)) ||
  p === '/favicon.ico' || p === '/favicon.png' || p === '/robots.txt' || p === '/sw.js' || p === '/manifest.json';

app.use((req, res, next) => {
  req.db = getDb(); // 当前数据库句柄（better-sqlite3 或 sql.js）
  if (!req.db) {
    // 数据库初始化中：API 返回 503 JSON，页面渲染 503 错误页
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

  // 静态资源请求：仅注入最少上下文，跳过设置/导航查询（express.static 已在此之前处理）
  if (isStaticPath(req.path)) {
    res.locals.user = req.session.user || null;
    res.locals.cdn = cdnConfig;
    return next();
  }

  res.locals.user = req.session.user || null;   // 当前登录用户（模板可用）
  res.locals.settings = getSettings(req.db);    // 站点设置对象
  res.locals.beian = resolveBeianInfo(res.locals.settings); // 统一备案信息与合规跳转链接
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
  res.locals.navPages = getCachedNavPages(req.db); // 导航菜单页面
  res.locals.userPermKeys = resolveUserPermKeys(req);
  res.locals.canAccess = (permKey) => userCanAccess(req, permKey);
  res.locals.hasPermKey = hasPermKey;
  // CSRF 双提交令牌：必须在这里就生成并暴露给模板。
  // 原先是 '' 占位，只有 /admin 与少数 POST 路由会跑 doubleSubmitCookie 去填充，
  // 于是前台页面 meta[name="csrf-token"] 恒为空 —— 个人主页改头像/简介等写操作一律 403「CSRF 验证失败」。
  // 这里与 doubleSubmitCookie 共用 req.session.doubleSubmitToken，校验逻辑不变。
  const isStatelessProbe = req.path === '/health' || req.path.startsWith('/api/v1/');
  if (!isStatelessProbe && req.session && !req.session.doubleSubmitToken) {
    req.session.doubleSubmitToken = generateToken();
  }
  res.locals.csrfToken = (!isStatelessProbe && req.session && req.session.doubleSubmitToken) || '';
  res.locals.cdn = cdnConfig;                   // CDN 配置（模板生成资源 URL）

  // 按路径前缀选择布局模板（使用 res.locals.layout 替代 app.set 避免并发竞态）
  if (req.path.startsWith('/admin')) {
    res.locals.layout = 'admin/layout';         // 后台统一布局
  } else if (req.path.startsWith('/share')) {
    res.locals.layout = false;                  // 分享页无布局（独立页面）
  } else if (req.path.startsWith('/novels/') && req.path.includes('/chapter/')) {
    res.locals.layout = false;                  // 小说阅读页独立渲染
  } else if (req.path.startsWith('/image-share')) {
    res.locals.layout = false;                  // 图片分享独立页面
  } else if (req.path.startsWith('/ai-prompts')) {
    res.locals.layout = false;                  // 提示词广场独立页面
  } else if (req.path.startsWith('/auth/') && !req.path.startsWith('/auth/delete-account')) {
    res.locals.layout = false;                  // 登录/注册等认证页独立
  } else if (req.path.startsWith('/setup')) {
    res.locals.layout = false;                  // 安装向导独立
  } else if (req.path.match(/^\/chat\/\d+$/)) {
    res.locals.layout = false;                  // IM 聊天页独立
  } else if (req.path === '/ai-chat') {
    res.locals.layout = false;                  // AI 聊天页独立（不依赖主站布局）
  } else if (req.path === '/characters') {
    res.locals.layout = false;                  // 角色卡广场独立页面（游客可只读浏览）
  } else if (req.path.startsWith('/ai-canvas')) {
    res.locals.layout = false;                  // 创作画布独立通道（独立页面）
  } else {
    res.locals.layout = 'frontend/layout';      // 默认前台布局
  }

  // 未绑定邮箱一次性提醒：登录成功时写入 session.promptBindEmail，
  // 仅在下一次能渲染提示的 HTML 页面导航时消费（独立页面 / API 请求不消耗，留到下一页）
  res.locals.showBindEmailPrompt = false;
  if (req.session && req.session.user && req.session.promptBindEmail) {
    const acceptsHtml = String(req.headers.accept || '').includes('text/html');
    const isPageGet = req.method === 'GET' && acceptsHtml && !req.path.startsWith('/api/');
    const layoutSupportsPrompt = res.locals.layout === 'frontend/layout' || res.locals.layout === 'admin/layout';
    if (isPageGet && layoutSupportsPrompt) {
      // /account 本身就是绑定邮箱页面，不再弹窗但仍清除标记
      res.locals.showBindEmailPrompt = !req.path.startsWith('/account');
      req.session.promptBindEmail = false;
    }
  }

  next();
});

// ============ Setup 引导拦截 ============
// 未完成安装（.setup_completed 不存在）时，除白名单路径外一律跳转 /setup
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
    return next(); // 白名单路径直接放行
  }

  if (!isSetupCompleted()) {
    return res.redirect('/setup');
  }

  next();
});

// ============ 全局操作日志中间件 ============
// 记录每个用户的操作行为（写 activity_logs 表）
const { activityLogger } = require('./middlewares/activity-logger');
app.use(activityLogger);

// ============ AI 独立站点入口 / 域名隔离 ============
// 配置了 AI 子站地址（AI_SERVICE_URL）后：
//   1. 访问 AI 域名根路径 → 直接进入 AI 聊天（此前 Nginx 把 / 交给主站，用户看到主站首页，
//      误以为“没有跳到 AI 域名”）；
//   2. /login 旧链接（角色卡广场的登录按钮）→ 统一跳登录页，AI 域名登录后回到 AI 聊天；
//   3. 主站 /login 不再 404；
//   4. 域名隔离：AI 域名只承载 AI 功能与登录/OAuth/静态资源/必要接口，
//      文章、社区、后台、私信等主站页面 302 回主站；主站域名不再承载 AI 页面。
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

// 主站 Origin：用于区分“AI 独立子域”和“AI 与主站同域（按路径分流）”两种部署，
// 同时作为 AI 域名下非 AI 页面的回跳目标。同域部署时绝不做域名隔离跳转。
function getMainPublicOrigin(req, res) {
  let raw = process.env.MAIN_SITE_URL || process.env.SITE_URL || '';
  // 兜底读取后台「站点地址」设置，避免未配置 MAIN_SITE_URL 的旧部署无法隔离域名
  if (!raw && res && res.locals && res.locals.settings) {
    raw = res.locals.settings.site_url || '';
  }
  try {
    if (raw) return new URL(raw).origin;
  } catch (e) { /* 配置无效时回退请求地址 */ }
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

// 域名隔离：AI 独立域名只承载 AI 功能与登录/静态资源，
// 文章、社区、后台、私信等主站页面一律 302 回主站。
const AI_HOST_ALLOWED_PREFIXES = [
  '/ai-chat', '/ai-image', '/ai-canvas', '/characters',
  '/share', '/auth', '/oauth', '/security/challenge', '/api/',
  '/css/', '/js/', '/fonts/', '/uploads/', '/vendor/', '/assets/', '/pwa/'
];
const AI_HOST_ALLOWED_EXACT = [
  '/favicon.ico', '/favicon.png', '/robots.txt', '/manifest.json', '/sw.js', '/health',
  // 前台布局（/ai-image 使用）里的站内信弹窗/未读数轮询，保留接口但不暴露 /messages 页面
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

  // 旧 /login 链接：AI 域名登录后回到 AI 聊天，主站登录后回首页
  if (req.method === 'GET' && req.path === '/login') {
    const returnTo = isAiOnlyHost ? '/ai-chat' : '/';
    return res.redirect('/auth/frontend/login?returnTo=' + encodeURIComponent(returnTo));
  }

  if (isAiOnlyHost) {
    if (req.method === 'GET') {
      // AI 域名根路径进入 AI 聊天，而不是主站首页
      if (req.path === '/') return res.redirect(AI_PUBLIC_ORIGIN + '/ai-chat');

      // 主站页面不出现在 AI 域名：跳回主站对应地址（保留路径与查询串）
      if (!isAiHostAllowedPath(req.path) && mainOrigin && mainOrigin !== AI_PUBLIC_ORIGIN) {
        return res.redirect(302, mainOrigin + (req.originalUrl || req.path));
      }
      return next();
    }

    // 非 GET 请求不能重定向（会丢失请求体）：AI 域名只接受允许路径，其余直接 404
    if (!isAiHostAllowedPath(req.path)) {
      if (req.path.includes('/api/') || String(req.headers.accept || '').includes('json')) {
        return res.status(404).json({ error: '页面不存在' });
      }
      return res.status(404).type('text/plain; charset=utf-8').send('404 - 页面不存在');
    }
    return next();
  }

  // 主站域名不再承载 AI 页面：配置了独立 AI 域名时，页面访问一律跳到 AI 域名。
  // 仅处理 HTML 页面导航，接口 / XHR / 静态资源保持原样，避免跨域请求与登录回跳被破坏。
  // 用 Host 而不是 Origin 判断：同域按路径分流部署时（仅协议/端口不同）不能跳转，否则会循环。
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

// ============ 路由挂载 ============
// 按域拆分：认证 / OAuth / 账户 / 后台 / 权限申请 / API / 图片分享 / 分享 / 前台 / 社区 / 私信 / 内容
const authRoutes = require('./routes/auth');
const oauthRoutes = require('./routes/oauth').router;
const accountRoutes = require('./routes/account');
const adminRoutes = require('./routes/admin/index');
const frontendRoutes = require('./routes/frontend');
const setupRoutes = require('./routes/setup');
const imageShareRoutes = require('./routes/image-share');
const communityRoutes = require('./routes/community');
const contentRoutes = require('./routes/content');
const permissionApplicationsRoutes = require('./routes/permission-applications');
const privateMessageRoutes = require('./routes/private-message');
const shareRoutes = require('./routes/share');
const spreadsheetRoutes = require('./routes/spreadsheet');
const musicRoutes = require('./routes/music');
const apiRoutes = require('./routes/api/index');
const charactersRoutes = require('./routes/characters');
const aiCanvasRoutes = require('./routes/ai-canvas');
const aiSso = require('./routes/ai-sso');
const aiSsoRoutes = aiSso.router;
const aiLoginRoutes = aiSso.aiLoginRouter;
const { apiAccessLogger } = require('./middlewares/api-access-logger');

app.use('/security/challenge', securityChallengeRoutes);                 // 统一安全验证（位于限流器之前，防止死锁）
app.use('/setup', setupRoutes);                                            // 安装向导
app.use('/auth', globalLimiter, aiSsoRoutes);                              // AI 微服务票据签发（/auth/ai-handoff）
app.use('/auth', globalLimiter, authRoutes);                               // 注册/登录/2FA（全局限流）
// AI 票据核销兜底：未生成 .env.ai / 未经 Nginx 分流时，主站也能核销 /auth/ai-login
// （仅挂载这一条路由，不会与主站既有的登录/注册/注销路由冲突）
app.use('/auth', globalLimiter, aiLoginRoutes);
app.use('/oauth', globalLimiter, oauthRoutes);                             // 第三方登录
app.use('/', globalLimiter, accountRoutes);                                // 个人中心
app.use('/admin', globalLimiter, adminRoutes);                             // 后台管理
app.use('/', globalLimiter, permissionApplicationsRoutes);                 // 权限申请
app.use('/api/theme-prefs', globalLimiter, themePrefsRoutes); // 用户主题偏好云端同步接口（置于维护模式之前）
app.use('/api/v1', globalLimiter, apiLimiter, apiAccessLogger, apiRoutes); // API（额外 API 限流 + 访问日志）

// Maintenance mode middleware - only affects frontend routes（维护模式开关，仅影响前台）
app.use(maintenanceMiddleware);

app.use('/image-share', globalLimiter, imageShareRoutes); // 图片分享站
app.use('/ai-canvas', globalLimiter, aiCanvasRoutes);   // AI 创作画布（独立通道：页面 + 生成 + 项目 + 协作）
app.use('/share', globalLimiter, shareRoutes);          // 分享页面
app.use('/', globalLimiter, spreadsheetRoutes);       // 在线表格
app.use('/api/music', globalLimiter, musicRoutes); // 音乐播放歌单接口
app.use('/', globalLimiter, charactersRoutes);     // 角色卡广场（游客只读 + 登录导入/分享）
app.use('/', globalLimiter, frontendRoutes);            // 前台页面
app.use('/', globalLimiter, communityRoutes);           // 社区（动态/关注）
app.use('/', globalLimiter, privateMessageRoutes);      // 站内私信
app.use('/', globalLimiter, contentRoutes);             // 内容（文章/页面/评论）

// ============ 健康检查 ============
// 返回运行状态 + 数据库连通性 + 系统信息（uptime/内存等）
app.get('/health', (req, res) => {
  const db = getDb();
  let dbStatus = 'ok';
  try {
    db && db.run('SELECT 1'); // 实际执行一次查询验证数据库可用
  } catch (e) {
    dbStatus = 'error';
  }

  res.json({
    status: 'running',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    ...monitor.getSystemInfo(),
    db: dbStatus
  });
});

// ============ 404 处理 ============
// API 返回 JSON 404；页面返回渲染错误页（渲染失败则回退纯文本）
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: '接口不存在' });
  }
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

// ============ 全局错误处理中间件 ============
// 收集所有 next(err) / 抛出的异常；按 API/页面与 multer 错误码分类返回
app.use((err, req, res, next) => {
  console.error('服务器错误:', err);
  monitor.recordError(); // 记录错误到监控

  // 请求体超过 express.json/urlencoded 的 50MB 上限（PayloadTooLargeError）
  // 注意：不可通过无限制调高 limit 解决 —— 放行超大 JSON 易引发堆内存溢出（raw-body 缓冲 + JSON.parse 对象膨胀）
  if (err.type === 'entity.too.large') {
    const wantJson = req.path.startsWith('/api/') || req.xhr
      || String(req.headers.accept || '').includes('json');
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

  // API 路由：返回 JSON 错误（multer 文件限制映射为 400/413）
  if (req.path.startsWith('/api/')) {
    const status = err.status || (err.code === 'LIMIT_FILE_SIZE' || err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? 400 : 500);
    // 生产环境 5xx 不透出原始 err.message（可能含 SQL/路径/堆栈信息），统一泛化
    const message = err.code === 'LIMIT_FILE_SIZE' ? '文件大小超出限制'
      : (status >= 500 && process.env.NODE_ENV === 'production' ? '服务器内部错误' : (err.message || '服务器内部错误'));
    return res.status(status).json({ error: message });
  }

  // multer 常见错误码 → 友好提示
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: '文件大小超出该上传的限制' });
  }
  if (err.code === 'LIMIT_FILE_COUNT') {
    return res.status(413).json({ error: '文件数量超出限制（最多20个）' });
  }
  if (err.code === 'LIMIT_UNEXPECTED_FILE') {
    return res.status(400).json({ error: '意外的文件字段' });
  }

  // 自定义上传错误（不支持的类型 / MIME 校验失败）
  if (err.message && err.message.includes('不支持的文件类型')) {
    return res.status(400).json({ error: err.message });
  }
  if (err.message && err.message.includes('MIME')) {
    return res.status(400).json({ error: err.message });
  }

  // 非 API 路由：尊重中间件设置的 err.status（403/404 等），其余统一 500
  const status = err.status || 500;
  try {
    res.status(status).render('frontend/error', {
      message: status === 404 ? '页面未找到' : '服务器内部错误',
      error: process.env.NODE_ENV === 'production'
        ? (status === 404 ? '您请求的页面不存在' : '请稍后再试') // 生产不暴露堆栈
        : '发生错误，请查看服务器日志',
      user: req.session ? req.session.user : null,
      settings: res.locals ? (res.locals.settings || {}) : {}
    });
  } catch (renderErr) {
    // 错误页自身渲染失败时的最终兜底
    console.error('[' + status + '] 错误模板渲染失败:', renderErr.message);
    res.status(status).send(status === 404 ? '<h1>404 - 页面未找到</h1>' : '<h1>500 - 服务器内部错误</h1>');
  }
});

// ============ 启动函数 ============
async function start() {
  try {
    // 1. 初始化数据库（建表/迁移/种子）
    await initDatabase();
    // 2. 清理过期 API Token
    const { cleanupExpiredTokens } = require('./config/tokens');
    cleanupExpiredTokens();

    console.log('数据库初始化成功');

    // 3. 从数据库加载 CDN 配置（失败回退到 .env 配置）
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

    // 4. 初始化定时备份任务（从 settings 读取 cron 配置）
    try {
      const { initScheduledBackup } = require('./routes/admin/maintenance');
      const db = getDb();
      if (db) {
        initScheduledBackup(db);
      }
    } catch (err) {
      console.error('[app] Failed to initialize scheduled backup:', err.message);
    }

    // 4.5 启动过期权限自动巡检与三通道通知（启动时扫一次，之后每 60 秒扫描）
    try {
      const { sweepExpiredPermissions } = require('./utils/permission-flow');
      const { cleanupExpiredTransferPacks } = require('./services/ai-chat/transfer-pack');
      const db = getDb();
      if (db) {
        sweepExpiredPermissions(db);
        cleanupExpiredTransferPacks(db);
        const permSweepTimer = setInterval(() => {
          try {
            const currentDb = getDb();
            if (currentDb) sweepExpiredPermissions(currentDb);
          } catch (err) {
            console.error('[app] Permission expiry sweep failed:', err.message);
          }
        }, 60 * 1000);
        if (permSweepTimer.unref) permSweepTimer.unref();

        const packSweepTimer = setInterval(() => {
          try {
            const currentDb = getDb();
            if (currentDb) cleanupExpiredTransferPacks(currentDb);
          } catch (err) {
            console.error('[app] Transfer pack cleanup failed:', err.message);
          }
        }, 60 * 60 * 1000);
        if (packSweepTimer.unref) packSweepTimer.unref();
      }
    } catch (err) {
      console.error('[app] Failed to initialize permission expiry sweeper:', err.message);
    }

    // 5. 启动 HTTP 服务，监听所有网卡（0.0.0.0）
    // 在线更新后重启时，新进程会与旧进程短暂重叠：旧进程尚未释放端口就 listen 会拿到 EADDRINUSE。
    // 原实现直接 process.exit(1)，等于「更新完成 → 新进程起不来 → 站点彻底不可用」。
    // 现改为等待端口释放后重试，只有在连续重试仍失败时才退出。
    const MAX_LISTEN_RETRY = 10;   // 最多重试 10 次
    const LISTEN_RETRY_DELAY = 1000; // 每次间隔 1 秒
    let listenAttempt = 0;

    // 请求超时治理参数（每次重建 server 都要重新应用）
    const applyServerTuning = (s) => {
      //   - timeout = 0：关闭闲置销毁（长任务期间 socket 不再被 Node 掐断），
      //     超时兜底交给 Nginx proxy_read_timeout（300s）与下方 requestTimeout；
      //   - requestTimeout = 120s：单请求整体上限（Node 18+ 生效，旧版本自动忽略）；
      //   - headersTimeout 60s < keepAliveTimeout 65s（Node 强制要求前者更小）。
      s.timeout = 0;
      s.requestTimeout = 120000;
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
        // 通知 PM2 应用已就绪（配合 ecosystem.config.js 中的 wait_ready: true）
        if (process.send) {
          process.send('ready');
        }

        // 服务重启告警：仅生产/PM2 环境触发，通知全部管理员（站内 + 邮箱）
        if (process.env.NODE_ENV === 'production' || process.env.pm_id || process.env.PM2_HOME) {
          setTimeout(() => {
            try {
              const { notifyAdmins } = require('./services/notify');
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

      // 端口冲突处理：先重试等待旧进程释放，超过上限才退出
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

    // ===== 请求超时治理（减少 Nginx 502）=====
    // 原配置 server.timeout=30000 会在请求 30 秒内无数据收发时销毁 socket，
    // 而 Nginx 侧 proxy_read_timeout 已放宽到 300s —— 慢请求（批量导入/大表格保存等）
    // 会被 Node 先切断连接，Nginx 随即报 502 Bad Gateway（upstream prematurely closed）。
    // 参数已收敛到上方 applyServerTuning()，每次 listen 重试都会重新应用。

    // 进程级错误处理
    process.on('uncaughtException', (err) => {
      // 未捕获异常：尝试优雅关闭服务 → 关库 → 退出
      console.error('[FATAL] uncaughtException:', err);
      server.close(() => {
        const { closeDatabase } = require('./config/database');
        closeDatabase();
        setTimeout(() => process.exit(1), 2000);
      });
      setTimeout(() => process.exit(1), 10000); // 10 秒兜底强制退出
    });

    process.on('unhandledRejection', (reason) => {
      // 未处理 Promise 拒绝：记录警告（不退出，保持服务可用）
      console.error('[WARN] unhandledRejection:', reason);
    });

    // 优雅关闭：SIGTERM/SIGINT → 停止接收新连接 → 关闭数据库 → 退出
    const gracefulShutdown = (signal) => {
      console.log(`[INFO] ${signal} received, shutting down...`);
      server.close(() => {
        const { closeDatabase } = require('./config/database');
        closeDatabase();
        process.exit(0);
      });
      // 强制退出超时（10 秒）
      setTimeout(() => {
        console.error('[WARN] Forced shutdown after timeout');
        process.exit(1);
      }, 10000);
    };

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));

    // 启动后主动触发一次 GC（--expose-gc 模式下生效）
    if (global.gc) {
      global.gc();
    }

  } catch (err) {
    console.error('启动失败:', err);
    process.exit(1);
  }
}

// 执行启动
start();

// 导出 app（供测试/PM2 引用）
module.exports = app;
