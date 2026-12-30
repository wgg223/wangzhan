/**
 * 上传目录访问保护中间件
 * 拦截 /uploads/images/*、/uploads/ai-images/*、/uploads/dynamics/*、/uploads/canvas/*，
 * 防止未授权直链访问与预览；
 * 拦截 /uploads/attachments/* 与 /uploads/.chunks/*（附件与分片统一走鉴权接口下载）。
 * 必须挂载在 express.static 之前、session 与 req.db 中间件之后。
 * 性能：访问判定带 30 秒短缓存，支持按用户或全量失效（权限变更即时生效）。
 */
const { getDb, queryOne, queryAll } = require('../db/database');
const { resolveUserPermKeys, hasPermKey, GUEST_PUBLIC_PERMS } = require('./auth');

const IMAGES_PREFIX = '/uploads/images/';           // 图片分享/文章/小说封面目录
const AI_IMAGES_PREFIX = '/uploads/ai-images/';     // AI 生图目录
const DYNAMICS_PREFIX = '/uploads/dynamics/';       // 社区动态图片目录
const CANVAS_PREFIX = '/uploads/canvas/';           // AI 创作画布素材目录
const NOVELS_PREFIX = '/uploads/novels/';           // 小说章节文本目录
const ATTACHMENTS_PREFIX = '/uploads/attachments/'; // 附件目录
const CHUNKS_PREFIX = '/uploads/.chunks/';          // 分片上传临时目录

// 访问判定短缓存（TTL 30 秒）：避免每张图片请求都命中数据库
const DECISION_CACHE_TTL = 30 * 1000;
const DECISION_CACHE_MAX = 10000; // 最大条目数，防止恶意构造大量不同路径撑爆内存
const decisionCache = new Map();

// URL 元数据短缓存（TTL 30 秒）：避免同一 URL 在多用户并发下重复触发 LIKE 扫表
const URL_META_CACHE_TTL = 30 * 1000;
const URL_META_CACHE_MAX = 5000;
const urlMetaCache = new Map();

function getCachedUrlMeta(key, loader) {
  const now = Date.now();
  const cached = urlMetaCache.get(key);
  if (cached && now <= cached.expires) return cached.value;
  const value = loader();
  if (urlMetaCache.size >= URL_META_CACHE_MAX) {
    const oldest = urlMetaCache.keys().next().value;
    if (oldest !== undefined) urlMetaCache.delete(oldest);
  }
  urlMetaCache.set(key, { value, expires: now + URL_META_CACHE_TTL });
  return value;
}

// 每分钟清理一次过期缓存条目
const decisionCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of decisionCache) {
    if (now > entry.expires) decisionCache.delete(key);
  }
  for (const [key, entry] of urlMetaCache) {
    if (now > entry.expires) urlMetaCache.delete(key);
  }
  if (decisionCache.size > DECISION_CACHE_MAX) {
    const excess = decisionCache.size - DECISION_CACHE_MAX;
    let deleted = 0;
    for (const key of decisionCache.keys()) {
      if (deleted >= excess) break;
      decisionCache.delete(key);
      deleted++;
    }
  }
}, 60 * 1000);
if (decisionCleanupTimer.unref) decisionCleanupTimer.unref();

/**
 * 主动清理上传访问判定缓存（权限授予/撤销/审批、图片可见性或动态状态变更后调用）
 * @param {number|string} [userId] - 指定用户 ID 时仅清理该用户缓存；不传时全量清空
 */
function clearUploadDecisionCache(userId) {
  try { require('./auth').invalidateUserPermCache(userId); } catch (e) { /* 启动初期忽略 */ }
  urlMetaCache.clear();
  if (userId === undefined || userId === null || userId === '') {
    decisionCache.clear();
    return;
  }
  const suffix = `:${userId}`;
  for (const key of decisionCache.keys()) {
    if (key.endsWith(suffix)) {
      decisionCache.delete(key);
    }
  }
}

/**
 * 判断可见性是否等于"公开"
 * @param {string} vis - 图片 visibility 字段
 * @returns {boolean} 空值或 'public' 视为公开
 */
function isPublicVisibility(vis) {
  return !vis || vis === '' || vis === 'public';
}

function deny(res) {
  return res.status(403).end();
}

function isUrlSharedPublicly(db, sourceType, sourceId) {
  if (!sourceId) return false;
  const share = queryOne(
    db,
    'SELECT id FROM image_shares WHERE source_type = ? AND source_id = ? AND status = 1',
    [sourceType, sourceId]
  );
  return Boolean(share);
}

/**
 * images 表记录的访问规则（含功能模块权限 + 发布状态 + 可见性 + 分享兜底）
 */
function checkImageAccess(db, req, image) {
  const user = req.session && req.session.user;

  // 已审核且有公开有效分享链接的图片，允许凭外链展示预览
  if (image.status === 1 && isUrlSharedPublicly(db, 'image', image.id)) {
    return true;
  }

  // 未登录游客：默认无图片分享模块权限（除非通过有效公开分享链访问）
  if (!user) {
    return false;
  }

  if (user.role === 'super_admin') return true;
  const keys = resolveUserPermKeys(req);
  const canReview = hasPermKey(keys, 'image-share.review');
  const isOwner = user.id === image.user_id;

  // 上传者本人与审图员可看未审核图片；其他用户需拥有图片访问权且通过审核
  if (image.status !== 1) {
    return isOwner || canReview;
  }
  if (isOwner || canReview) return true;

  // 必须具备图片分享访问权或图片详情查看权
  if (!hasPermKey(keys, 'image-share.access') && !hasPermKey(keys, 'images.detail.access')) {
    return false;
  }

  if (isPublicVisibility(image.visibility)) return true;
  if (image.visibility === 'selected') {
    try {
      const allowed = JSON.parse(image.allowed_user_ids || '[]');
      if (Array.isArray(allowed) && allowed.some(id => Number(id) === user.id)) return true;
    } catch (e) { /* ignore */ }
  }
  return false;
}

/**
 * /uploads/ai-images/*：AI 生图目录访问判定
 */
function protectAiImage(db, req, url) {
  const user = req.session && req.session.user;
  const record = queryOne(db, 'SELECT * FROM ai_image_records WHERE image_path = ? OR reference_image = ?', [url, url]);
  if (record) {
    if (isUrlSharedPublicly(db, 'ai_image', record.id)) return true;
    if (!user) return false;
    if (user.role === 'super_admin' || user.id === record.user_id) return true;
    const keys = resolveUserPermKeys(req);
    return hasPermKey(keys, 'imagegen.manage');
  }
  const image = queryOne(db, 'SELECT * FROM images WHERE url = ?', [url]);
  if (image) return checkImageAccess(db, req, image);
  return false;
}

/**
 * /uploads/dynamics/*：社区动态配图目录访问判定
 * 规则：无 community.access / community.detail.access 权限者及未登录游客一律拒绝（动态作者本人/超管除外）
 */
function protectDynamicImage(db, req, url) {
  const user = req.session && req.session.user;
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  const keys = resolveUserPermKeys(req);

  const matchedPosts = getCachedUrlMeta('dyn:' + url, () => {
    const candidates = queryAll(
      db,
      'SELECT id, user_id, status, images FROM community_posts WHERE images LIKE ?',
      ['%' + url + '%']
    );
    return (candidates || []).filter((p) => {
      try {
        const arr = JSON.parse(p.images || '[]');
        return Array.isArray(arr) && arr.indexOf(url) !== -1;
      } catch (e) {
        return false;
      }
    }).map((p) => ({ id: p.id, user_id: p.user_id, status: p.status }));
  });

  if (matchedPosts.length > 0) {
    if (matchedPosts.some((p) => p.user_id === user.id)) return true;
    const hasPublished = matchedPosts.some((p) => p.status === 'published');
    if (!hasPublished) {
      return hasPermKey(keys, 'community.notifications.manage') || hasPermKey(keys, 'comments.manage');
    }
    return hasPermKey(keys, 'community.access') || hasPermKey(keys, 'community.detail.access');
  }

  return hasPermKey(keys, 'community.access') ||
    hasPermKey(keys, 'community.detail.access') ||
    hasPermKey(keys, 'community.posts.create');
}

/**
 * /uploads/canvas/*：AI 创作画布素材保护
 */
function protectCanvasImage(db, req, url) {
  const image = queryOne(db, 'SELECT * FROM images WHERE url = ?', [url]);
  if (image && checkImageAccess(db, req, image)) return true;

  const user = req.session && req.session.user;
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  const keys = resolveUserPermKeys(req);
  return hasPermKey(keys, 'imagegen.use') || hasPermKey(keys, 'imagegen.manage');
}

/**
 * /uploads/images/*：图片分享 + 小说封面 + 文章封面/正文图 + 站点设置图访问判定
 */
function protectImage(db, req, url) {
  const user = req.session && req.session.user;
  const keys = user ? resolveUserPermKeys(req) : [];

  // 1. 图片分享记录
  const image = queryOne(db, 'SELECT * FROM images WHERE url = ?', [url]);
  if (image) return checkImageAccess(db, req, image);

  // 2. 小说封面：仅对持有小说权限者（或作者/超管）开放，防止无权限用户预览小说封面
  const novel = queryOne(db, 'SELECT id, status, uploaded_by FROM novels WHERE cover_image = ?', [url]);
  if (novel) {
    if (!user) return false;
    if (user.role === 'super_admin' || novel.uploaded_by === user.id || hasPermKey(keys, 'novels.view')) return true;
    if (novel.status !== 'published') return false;
    return hasPermKey(keys, 'novels.access') || hasPermKey(keys, 'novels.detail.access');
  }

  // 3. 站点基础外观设置图（logo / background_image）：公开资源
  const siteImg = queryOne(
    db,
    "SELECT setting_key FROM settings WHERE setting_key IN ('logo', 'background_image') AND setting_value = ?",
    [url]
  );
  if (siteImg) return true;

  // 4. 用户头像：公开展示资源
  const userAvatar = queryOne(db, 'SELECT id FROM users WHERE avatar = ?', [url]);
  if (userAvatar) return true;

  // 5. 文章封面、附件或正文内嵌图片（优先走精确等值查询，未命中再兜底 LIKE 并短缓存）
  const article = getCachedUrlMeta('art:' + url, () => {
    const byCover = queryOne(
      db,
      'SELECT id, status, author_id FROM articles WHERE cover_image = ?',
      [url]
    );
    if (byCover) return byCover;
    try {
      const byAttachment = queryOne(
        db,
        'SELECT a.id, a.status, a.author_id FROM article_attachments att JOIN articles a ON att.article_id = a.id WHERE att.file_path = ?',
        [url]
      );
      if (byAttachment) return byAttachment;
    } catch (e) { /* 精简测试库可能无附件表 */ }
    return queryOne(
      db,
      'SELECT id, status, author_id FROM articles WHERE content LIKE ?',
      ['%' + url + '%']
    ) || null;
  });
  if (article) {
    if (user && (user.role === 'super_admin' || article.author_id === user.id || hasPermKey(keys, 'articles.view'))) {
      return true;
    }
    if (article.status !== 'published') return false;
    if (!user) return GUEST_PUBLIC_PERMS.has('articles.access');
    return hasPermKey(keys, 'articles.access') || hasPermKey(keys, 'articles.detail.access');
  }

  // 6. 未绑定具体业务的通用/遗留上传文件：拒绝未登录及普通用户直链，仅超管或媒体/页面管理员可访问
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  return hasPermKey(keys, 'media.manage') || hasPermKey(keys, 'pages.manage');
}

/**
 * /uploads/novels/*：小说章节源文件访问判定
 */
function protectNovelFile(db, req, url) {
  const user = req.session && req.session.user;
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  const keys = resolveUserPermKeys(req);
  const chapter = queryOne(
    db,
    'SELECT n.status, n.uploaded_by FROM novel_chapters c JOIN novels n ON c.novel_id = n.id WHERE c.file_path = ?',
    [url]
  );
  if (chapter) {
    if (chapter.uploaded_by === user.id || hasPermKey(keys, 'novels.view') || hasPermKey(keys, 'novels.manage')) {
      return true;
    }
    if (chapter.status !== 'published') return false;
    return hasPermKey(keys, 'novels.access') || hasPermKey(keys, 'novels.detail.access');
  }
  return hasPermKey(keys, 'novels.view') || hasPermKey(keys, 'novels.manage');
}

/**
 * 上传目录保护中间件入口
 */
function protectUploads(req, res, next) {
  const pathname = req.path;

  // 附件与分片临时目录：一律禁止静态直链
  if (pathname.startsWith(CHUNKS_PREFIX) || pathname.startsWith(ATTACHMENTS_PREFIX)) {
    return deny(res);
  }

  const isImages = pathname.startsWith(IMAGES_PREFIX);
  const isAiImages = pathname.startsWith(AI_IMAGES_PREFIX);
  const isDynamics = pathname.startsWith(DYNAMICS_PREFIX);
  const isCanvas = pathname.startsWith(CANVAS_PREFIX);
  const isNovels = pathname.startsWith(NOVELS_PREFIX);

  if (!isImages && !isAiImages && !isDynamics && !isCanvas && !isNovels) {
    return next();
  }

  const db = getDb();
  if (!db) return res.status(503).end();

  const userId = (req.session && req.session.user && req.session.user.id) || 'guest';
  const cacheKey = `${pathname}:${userId}`;
  const cached = decisionCache.get(cacheKey);
  if (cached && Date.now() <= cached.expires) {
    return cached.allowed ? next() : deny(res);
  }

  let allowed = false;
  if (isAiImages) {
    allowed = protectAiImage(db, req, pathname);
  } else if (isDynamics) {
    allowed = protectDynamicImage(db, req, pathname);
  } else if (isCanvas) {
    allowed = protectCanvasImage(db, req, pathname);
  } else if (isNovels) {
    allowed = protectNovelFile(db, req, pathname);
  } else {
    allowed = protectImage(db, req, pathname);
  }

  decisionCache.set(cacheKey, { allowed, expires: Date.now() + DECISION_CACHE_TTL });
  return allowed ? next() : deny(res);
}

module.exports = { protectUploads, clearUploadDecisionCache };
