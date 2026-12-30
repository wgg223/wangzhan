/**
 * 图片分享 API 路由（供 Flutter App 使用）
 * 接口：
 *   GET  /api/v1/image-categories      —— 分类列表（游客只见游客可见分类）
 *   GET  /api/v1/images/favorites      —— 我的收藏（需登录）
 *   GET  /api/v1/images                —— 图片列表（可见性过滤 + 搜索 + 分页）
 *   GET  /api/v1/images/:id            —— 图片详情（可见性鉴权）
 *   POST /api/v1/images/:id/favorite   —— 收藏/取消收藏（需登录）
 *   POST /api/v1/images/:id/like       —— 点赞/取消点赞（需登录）
 *   GET  /api/v1/images/:id/comments   —— 评论列表（已审核）
 *   POST /api/v1/images/:id/comments   —— 发表评论（需登录，管理员直接通过）
 *   POST /api/v1/images                —— 上传图片（需登录，可信用户免审核）
 * 安全要点：上传文件按 MIME 白名单过滤 + 服务端生成文件名（忽略原始文件名）；
 *           可见性过滤统一走 buildVisibilityFilter，防止越权看图。
 */

const express = require('express');
const multer = require('multer');            // 文件上传中间件
const path = require('path');
const fs = require('fs');
const { queryOne, queryAll, getDb, saveDatabase } = require('../../core/db/database');
const { apiAuth, apiOptionalAuth, apiRequireFrontendPermission, apiRequirePermission } = require('../../core/security/api-auth');
const { getUserPermKeys, hasPermKey } = require('../../core/security/auth');
const { publicDir } = require('../../core/infra/app-root');
const { notifyAdmins } = require('../../core/infra/notify');
const { validateMagicBytesFile } = require('../../core/utils/file-validator');

function cleanupUploadedFiles(files) {
  if (!Array.isArray(files)) return;
  for (const f of files) {
    if (f && f.path) {
      try { fs.unlinkSync(f.path); } catch (e) { /* ignore */ }
    }
  }
}

const router = express.Router();

// ============ 上传配置（与网页端一致） ============
// MIME → 安全扩展名映射（存储时忽略用户原始文件名，防脚本文件伪装）
const IMAGE_EXT_MAP = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp'
};

// multer 磁盘存储配置：保存到 public/uploads/images，文件名服务端生成
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadDir = path.join(publicDir, 'uploads', 'images');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });   // 目录不存在则创建
    }
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);   // 时间戳+随机数防重名
    // 按 mimetype 生成安全扩展名，忽略原始文件名
    cb(null, 'img-' + uniqueSuffix + (IMAGE_EXT_MAP[file.mimetype] || '.jpg'));
  }
});

// 上传限制：单文件 15MB、最多 10 个；fileFilter 双重校验 MIME 白名单 + 原始扩展名
const imageUpload = multer({
  storage: storage,
  limits: { fileSize: 15 * 1024 * 1024, files: 10 },
  fileFilter: function (req, file, cb) {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const allowedExts = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
    if (!IMAGE_EXT_MAP[file.mimetype] || !allowedExts.includes(ext)) {
      return cb(new Error('只支持 JPG、PNG、GIF、WebP 格式的图片'));
    }
    cb(null, true);
  }
});

/**
 * 构建图片可见性过滤 SQL 子句（与网页端一致）
 * @param {Object|null} user - 当前登录用户（未登录传 null）
 * @returns {{clause: string, params: Array}} SQL 片段与参数
 * 规则：
 *   - 游客：仅公开（visibility 为空/public）图片；
 *   - 登录用户：公开 + 自己的 + visibility='selected' 且在被授权列表（JSON）中。
 */
function buildVisibilityFilter(user) {
  if (user) {
    return {
      clause: '(i.visibility IS NULL OR i.visibility = \'\' OR i.visibility = \'public\' OR i.user_id = ? OR (i.visibility = \'selected\' AND EXISTS (SELECT 1 FROM json_each(i.allowed_user_ids) WHERE json_each.value = ? OR CAST(json_each.value AS TEXT) = ?)))',
      params: [user.id, user.id, String(user.id)]
    };
  }
  return {
    clause: '(i.visibility IS NULL OR i.visibility = \'\' OR i.visibility = \'public\')',
    params: []
  };
}

/**
 * 统一图片访问校验（IDOR + 发布状态收口），供详情、评论、收藏、点赞等接口复用，
 * 口径与 Web 端图片详情一致：
 *  - 不存在：404；
 *  - 待审核/未通过（status !== 1）：仅上传者本人或拥有图片审核权限（image-share.review，
 *    上位 image-share.manage 由 hasPermKey 覆盖）的用户可见；requirePublished=true 的
 *    互动接口（收藏/点赞）按 404 拒绝；
 *  - 已发布（status === 1）：再按公开/本人/指定用户授权列表（buildVisibilityFilter）判断。
 * @param {object} db 数据库实例
 * @param {number} imageId 图片 id
 * @param {Object|null} user 当前登录用户（游客传 null）
 * @param {{requirePublished?: boolean}} [opts] requirePublished=true 时仅已发布图片可访问
 * @returns {{ok: boolean, status?: number, error?: string, image?: object}}
 */
function ensureImageAccessible(db, imageId, user, opts) {
  const requirePublished = !!(opts && opts.requirePublished);
  const image = queryOne(db,
    'SELECT id, status, user_id, visibility, allowed_user_ids FROM images WHERE id = ?',
    [imageId]);
  if (!image) return { ok: false, status: 404, error: '图片不存在' };

  const isOwner = !!(user && image.user_id === user.id);
  const canReview = !!(user && (user.role === 'super_admin' ||
    hasPermKey(getUserPermKeys(db, user.id), 'image-share.review')));

  if (image.status !== 1) {
    if (requirePublished) return { ok: false, status: 404, error: '图片不存在' };
    if (!isOwner && !canReview) return { ok: false, status: 403, error: '图片未通过审核或不存在' };
    return { ok: true, image };
  }

  const visFilter = buildVisibilityFilter(user);
  const allowed = queryOne(db,
    `SELECT i.id FROM images i WHERE i.id = ? AND ${visFilter.clause}`,
    [imageId, ...visFilter.params]);
  if (!allowed) return { ok: false, status: 403, error: '无权查看该图片' };
  return { ok: true, image };
}

/**
 * 判断当前用户是否拥有"图片评论直接免审通过"的治理权限。
 * 规则：super_admin 全权；其余用户需被授予有效（未过期）的 image-share.comments.manage，
 * 上位 image-share.manage 由 hasPermKey 的模块全权规则覆盖。
 * 不再以 role === 'admin' 作为放行依据（避免旧式角色判断绕过细粒度 RBAC）。
 * @param {object} db 数据库实例
 * @param {object} user 当前用户
 * @returns {boolean}
 */
function canModerateImageComments(db, user) {
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  const keys = getUserPermKeys(db, user.id);
  return hasPermKey(keys, 'image-share.comments.manage');
}

/**
 * 为图片行附加互动元数据（收藏状态/点赞状态/评论数）
 * @param {Object|null} row - 图片行
 * @param {number|null} userId - 当前用户 ID
 * @returns {Object|null} 增强后的图片对象
 */
function imageWithMeta(row, userId) {
  if (!row) return null;
  const db = getDb();
  const isFavorite = userId ? Boolean(queryOne(db,
    'SELECT id FROM image_favorites WHERE user_id = ? AND image_id = ?', [userId, row.id])) : false;
  const isLiked = userId ? Boolean(queryOne(db,
    "SELECT id FROM content_likes WHERE user_id = ? AND target_type = 'image' AND target_id = ?", [userId, row.id])) : false;
  const commentCount = queryOne(db, "SELECT COUNT(*) AS count FROM image_comments WHERE image_id = ? AND status = 'approved'", [row.id])?.count || 0;
  return { ...row, is_favorite: isFavorite, is_liked: isLiked, comment_count: commentCount };
}

// ============ 分类列表 ============
// 游客只看 is_guest=1 的分类；登录用户看全部启用分类
router.get('/image-categories', apiOptionalAuth, apiRequireFrontendPermission('image-share.access'), (req, res) => {
  const db = getDb();
  const user = req.apiUser;
  let categories;
  if (user) {
    categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');
  } else {
    categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 AND is_guest = 1 ORDER BY sort ASC');
  }
  res.json({ categories: categories || [] });
});

// ============ 我的收藏 ============
router.get('/images/favorites', apiAuth, apiRequirePermission('image-share.access'), (req, res) => {
  const db = getDb();
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
  const offset = (page - 1) * limit;

  // 关联出用户与分类信息；仅返回已发布且当前用户可见图片
  const visFilter = buildVisibilityFilter(req.apiUser);
  const rows = queryAll(db, `
    SELECT i.*, u.username, u.nickname, u.avatar AS user_avatar, c.name AS category_name
    FROM image_favorites f
    JOIN images i ON f.image_id = i.id
    LEFT JOIN users u ON i.user_id = u.id
    LEFT JOIN image_categories c ON i.cate_id = c.id
    WHERE f.user_id = ? AND i.status = 1 AND ${visFilter.clause}
    ORDER BY f.created_at DESC LIMIT ? OFFSET ?
  `, [req.apiUser.id, ...visFilter.params, limit, offset]);

  res.json({ images: rows.map((r) => imageWithMeta(r, req.apiUser.id)) });
});

// ============ 图片列表 ============
// 支持 q（标题/描述搜索）、category（分类）、page/limit；可见性按登录态过滤
router.get('/images', apiOptionalAuth, apiRequireFrontendPermission('image-share.access'), (req, res) => {
  const db = getDb();
  const user = req.apiUser || null;
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
  const offset = (page - 1) * limit;
  const q = (req.query.q || '').trim();
  const category = parseInt(req.query.category) || null;

  // 动态拼接 WHERE（参数全部占位符，防注入）
  const visFilter = buildVisibilityFilter(user);
  let where = `i.status = 1 AND ${visFilter.clause}`;
  const params = [...visFilter.params];
  if (category) {
    where += ' AND i.cate_id = ?';
    params.push(category);
  }
  if (q) {
    where += ' AND (i.title LIKE ? OR i.description LIKE ?)';
    params.push(`%${q}%`, `%${q}%`);
  }

  const total = queryOne(db, `SELECT COUNT(*) AS count FROM images i WHERE ${where}`, params)?.count || 0;
  const rows = queryAll(db, `
    SELECT i.*, u.username, u.nickname, u.avatar AS user_avatar, c.name AS category_name
    FROM images i
    LEFT JOIN users u ON i.user_id = u.id
    LEFT JOIN image_categories c ON i.cate_id = c.id
    WHERE ${where}
    ORDER BY i.created_at DESC LIMIT ? OFFSET ?
  `, [...params, limit, offset]);

  const userId = user ? user.id : null;
  res.json({
    images: rows.map((r) => imageWithMeta(r, userId)),
    total,
    page,
    has_more: offset + rows.length < total,
  });
});

// ============ 图片详情 ============
// 统一访问校验：发布状态（待审核仅本人/审核者）+ 可见性（公开/本人/指定用户），防止绕过列表直接拿图
router.get('/images/:id', apiOptionalAuth, apiRequireFrontendPermission('images.detail.access'), (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id);
  const user = req.apiUser || null;

  const row = queryOne(db, `
    SELECT i.*, u.username, u.nickname, u.avatar AS user_avatar, c.name AS category_name
    FROM images i
    LEFT JOIN users u ON i.user_id = u.id
    LEFT JOIN image_categories c ON i.cate_id = c.id
    WHERE i.id = ?
  `, [id]);
  if (!row) return res.status(404).json({ error: '图片不存在' });

  const access = ensureImageAccessible(db, id, user);
  if (!access.ok) return res.status(access.status).json({ error: access.error });

  res.json({ image: imageWithMeta(row, user ? user.id : null) });
});

// ============ 收藏/取消收藏 ============
// 切换式收藏：仅允许对当前用户可见的已发布图片操作
router.post('/images/:id/favorite', apiAuth, apiRequirePermission('images.detail.access'), (req, res) => {
  const db = getDb();
  const imageId = parseInt(req.params.id);
  const userId = req.apiUser.id;

  // 安全：统一校验图片存在、已发布且当前用户可见（防止对受限/待审核图片操作）
  const access = ensureImageAccessible(db, imageId, req.apiUser, { requirePublished: true });
  if (!access.ok) return res.status(access.status).json({ error: access.error });

  const existing = queryOne(db, 'SELECT id FROM image_favorites WHERE user_id = ? AND image_id = ?', [userId, imageId]);
  if (existing) {
    db.run('DELETE FROM image_favorites WHERE id = ?', [existing.id]);   // 取消收藏
  } else {
    db.run('INSERT INTO image_favorites (image_id, user_id) VALUES (?, ?)', [imageId, userId]);  // 收藏
  }
  saveDatabase();
  res.json({ favorited: !existing });
});

// ============ 点赞 ============
router.post('/images/:id/like', apiAuth, apiRequirePermission('images.detail.access'), (req, res) => {
  const db = getDb();
  const imageId = parseInt(req.params.id);
  const userId = req.apiUser.id;

  // 安全：统一校验图片存在、已发布且当前用户可见
  const access = ensureImageAccessible(db, imageId, req.apiUser, { requirePublished: true });
  if (!access.ok) return res.status(access.status).json({ error: access.error });

  const existing = queryOne(db,
    "SELECT id FROM content_likes WHERE user_id = ? AND target_type = 'image' AND target_id = ?", [userId, imageId]);
  if (existing) {
    db.run('DELETE FROM content_likes WHERE id = ?', [existing.id]);
  } else {
    db.run("INSERT INTO content_likes (user_id, target_type, target_id, like_type) VALUES (?, 'image', ?, 'like')", [userId, imageId]);
  }
  saveDatabase();
  const count = queryOne(db, "SELECT COUNT(*) AS count FROM content_likes WHERE target_type = 'image' AND target_id = ?", [imageId])?.count || 0;
  res.json({ liked: !existing, count });
});

// ============ 评论 ============
// 列表：只返回已审核评论，最多 100 条；先校验图片发布状态与可见性，防止越权读取受限图片评论
router.get('/images/:id/comments', apiOptionalAuth, apiRequireFrontendPermission('images.detail.access'), (req, res) => {
  const db = getDb();
  const imageId = parseInt(req.params.id);
  const user = req.apiUser || null;
  const access = ensureImageAccessible(db, imageId, user);
  if (!access.ok) return res.status(access.status).json({ error: access.error });

  const rows = queryAll(db, `
    SELECT ic.*, u.username, u.nickname, u.avatar AS user_avatar
    FROM image_comments ic LEFT JOIN users u ON ic.user_id = u.id
    WHERE ic.image_id = ? AND ic.status = 'approved'
    ORDER BY ic.created_at DESC LIMIT 100
  `, [imageId]);
  res.json({ comments: rows || [] });
});

// 发表评论：有评论管理权限者直接通过，普通用户待审核（与网页端一致）
router.post('/images/:id/comments', apiAuth, apiRequirePermission('images.detail.access'), (req, res) => {
  const db = getDb();
  const imageId = parseInt(req.params.id);
  const content = (req.body.content || '').trim();
  if (!content) return res.status(400).json({ error: '评论内容不能为空' });
  if (content.length > 500) return res.status(400).json({ error: '评论内容过长' });

  // 先校验图片发布状态与当前用户可见（IDOR 防护）
  const access = ensureImageAccessible(db, imageId, req.apiUser);
  if (!access.ok) return res.status(access.status).json({ error: access.error });

  // 评论免审放行走细粒度权限（image-share.comments.manage，上位 image-share.manage 覆盖），
  // 不再按 admin 角色直接放行
  const canModerate = canModerateImageComments(db, req.apiUser);
  db.run(
    "INSERT INTO image_comments (image_id, user_id, content, status) VALUES (?, ?, ?, ?)",
    [imageId, req.apiUser.id, content, canModerate ? 'approved' : 'pending']
  );
  saveDatabase();

  // 待审核评论：通知管理员（站内 + 绑定邮箱，邮件 5 分钟内合并一次）
  if (!canModerate) {
    try {
      const imageMeta = queryOne(db, 'SELECT title FROM images WHERE id = ?', [imageId]);
      const imageTitle = (imageMeta && imageMeta.title) || ('#' + imageId);
      notifyAdmins(db, {
        type: 'admin_task',
        title: '新图片评论待审核',
        content: '用户「' + req.apiUser.username + '」评论了图片《' + imageTitle + '》，等待审核。',
        targetType: 'admin_image_comments',
        emailOnceKey: 'pending_image_comment',
        emailOnceWindowMs: 5 * 60 * 1000,
        emailDetails: [
          { label: '图片', value: imageTitle },
          { label: '评论用户', value: req.apiUser.username },
          { label: '评论内容', value: content.slice(0, 200) }
        ],
        emailActionPath: '/admin/image-share',
        emailActionText: '前往审核'
      });
    } catch (notifyErr) {
      console.error('[api/images] 待审评论通知失败:', notifyErr.message);
    }
  }

  res.json({ success: true, message: canModerate ? '评论已发表' : '评论已提交，等待审核' });
});

// ============ 上传图片 ============
// 需登录；标题/分类必填；分类必须存在且启用；
// 可信用户（image_no_review=1）上传直接发布，否则待审核。
router.post('/images', apiAuth, apiRequirePermission('image-share.upload'), imageUpload.array('files', 10), (req, res) => {
  const db = getDb();
  const title = (req.body.title || '').trim();
  const description = (req.body.description || '').trim();
  const cateId = parseInt(req.body.cate_id);

  if (!title) {
    cleanupUploadedFiles(req.files);
    return res.status(400).json({ error: '标题不能为空' });
  }
  const category = queryOne(db, 'SELECT id FROM image_categories WHERE id = ? AND status = 1', [cateId]);
  if (!category) {
    cleanupUploadedFiles(req.files);
    return res.status(400).json({ error: '分类不存在' });
  }
  if (!req.files || req.files.length === 0) {
    return res.status(400).json({ error: '请选择图片' });
  }
  for (const f of req.files) {
    if (!validateMagicBytesFile(f.path, f.mimetype)) {
      cleanupUploadedFiles(req.files);
      return res.status(400).json({ error: '图片文件内容校验失败，请上传真实的图片文件' });
    }
  }

  const user = req.apiUser;
  // 可信用户免审核，否则待审核（status: 1=已发布, 0=待审核）
  const status = user.image_no_review === 1 ? 1 : 0;

  // 逐张写入图片记录（多图时标题追加序号区分）
  for (let i = 0; i < req.files.length; i++) {
    const f = req.files[i];
    const url = '/uploads/images/' + f.filename;
    const t = req.files.length > 1 ? `${title} (${i + 1})` : title;
    db.run('INSERT INTO images (title, description, url, cate_id, user_id, status) VALUES (?, ?, ?, ?, ?, ?)',
      [t, description, url, cateId, user.id, status]);
  }
  saveDatabase();

  // 待审核图片：通知管理员（站内 + 绑定邮箱，邮件 5 分钟内合并一次）
  if (status === 0) {
    try {
      notifyAdmins(db, {
        type: 'admin_task',
        title: '有新图片待审核',
        content: '用户「' + user.username + '」通过 App 上传了 ' + req.files.length + ' 张图片（' + title + '），等待审核。',
        targetType: 'admin_images',
        emailOnceKey: 'pending_image_upload',
        emailOnceWindowMs: 5 * 60 * 1000,
        emailDetails: [
          { label: '上传用户', value: user.username },
          { label: '图片标题', value: title },
          { label: '图片数量', value: String(req.files.length) }
        ],
        emailActionPath: '/admin/image-share',
        emailActionText: '前往审核'
      });
    } catch (notifyErr) {
      console.error('[api/images] 待审图片通知失败:', notifyErr.message);
    }
  }

  res.json({ success: true, message: status === 1 ? '上传成功' : '上传成功，等待审核' });
});

module.exports = router;
