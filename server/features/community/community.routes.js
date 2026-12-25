/**
 * 社区互动路由
 * 用户关注、通知中心、点赞/感谢功能
 */
/**
 * 社区路由（Web 端：动态流/关注/通知/点赞等）
 * 覆盖：社区首页动态流、发布动态、关注/取关、通用点赞、
 *       通知列表与已读、用户主页等。
 * 说明：部分内部函数（createNotification 等）被私信模块复用；
 *       各功能块已有分段注释，标注职责与安全校验。
 */
const express = require('express');
const router = express.Router();
const { queryOne, queryAll, getDb, saveDatabase } = require('../../core/db/database');
const {
  isAuthenticated,
  hasPermission,
  hasFrontendPermission,
  getUserPermKeys,
  resolveUserPermKeys,
  userCanAccess,
  hasPermKey
} = require('../../core/security/auth');
const { clearUploadDecisionCache } = require('../../core/security/upload-protect');
const { doubleSubmitCookie } = require('../../core/security/security');
const { handleRateLimitExceeded } = require('../../core/security/rate-limiter');
const { consumeVerifiedToken } = require('../../core/security/captcha-challenge');
const { getSettings } = require('../../core/utils/settings');
const { validateMagicBytesFile } = require('../../core/utils/file-validator');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

// CSRF 双提交校验：本模块全部为 /api/* 接口，写操作（POST/PATCH/DELETE）必须携带
// X-CSRF-Token 请求头或 _csrf 字段（multipart 发动态由前端在 FormData 之外设置请求头）。
// 安全方法（GET/HEAD/OPTIONS）中间件内部自动跳过。
router.use(doubleSubmitCookie);

// 动态图片上传配置
const dynamicsDir = path.join(__dirname, '../../../public/uploads/dynamics');
if (!fs.existsSync(dynamicsDir)) {
  fs.mkdirSync(dynamicsDir, { recursive: true });
}

const dynamicsStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, dynamicsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `dyn-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
  }
});

const dynamicsUpload = multer({
  storage: dynamicsStorage,
  limits: { fileSize: 15 * 1024 * 1024, files: 9 },
  fileFilter: (req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, allowed.includes(ext));
  }
});

// ==================== 用户关注系统 ====================

/**
 * 关注/取消关注用户
 */
router.post('/api/user/:id/follow', isAuthenticated, (req, res) => {
  const db = getDb();
  const followerId = req.session.user.id;
  const followingId = parseInt(req.params.id);

  if (followerId === followingId) {
    return res.status(400).json({ success: false, error: '不能关注自己' });
  }

  // 检查目标用户是否存在
  const targetUser = queryOne(db, 'SELECT id, username FROM users WHERE id = ?', [followingId]);
  if (!targetUser) {
    return res.status(404).json({ success: false, error: '用户不存在' });
  }

  // 检查是否已关注
  const existing = queryOne(db,
    'SELECT id FROM user_follows WHERE follower_id = ? AND following_id = ?',
    [followerId, followingId]
  );

  try {
    if (existing) {
      // 取消关注
      db.run('DELETE FROM user_follows WHERE follower_id = ? AND following_id = ?', [followerId, followingId]);
      saveDatabase();
      res.json({ success: true, data: { following: false, message: '已取消关注' } });
    } else {
      // 添加关注
      db.run('INSERT INTO user_follows (follower_id, following_id) VALUES (?, ?)', [followerId, followingId]);
      saveDatabase();

      // 创建通知
      createNotification(db, {
        userId: followingId,
        type: 'follow',
        title: '新粉丝',
        content: `用户 ${req.session.user.username} 关注了你`,
        fromUserId: followerId,
        targetType: 'user',
        targetId: String(followerId)
      });

      res.json({ success: true, data: { following: true, message: '已关注' } });
    }
  } catch (err) {
    res.status(500).json({ success: false, error: `操作失败: ${err.message}` });
  }
});

/**
 * 检查关注状态
 */
router.get('/api/user/:id/follow/status', isAuthenticated, (req, res) => {
  const db = getDb();
  const followerId = req.session.user.id;
  const followingId = parseInt(req.params.id);

  const existing = queryOne(db,
    'SELECT id FROM user_follows WHERE follower_id = ? AND following_id = ?',
    [followerId, followingId]
  );

  // 获取关注数
  const followingCount = queryOne(db,
    'SELECT COUNT(*) as count FROM user_follows WHERE follower_id = ?',
    [followingId]
  )?.count || 0;

  // 获取粉丝数
  const followerCount = queryOne(db,
    'SELECT COUNT(*) as count FROM user_follows WHERE following_id = ?',
    [followingId]
  )?.count || 0;

  res.json({
    success: true,
    data: {
      is_following: Boolean(existing),
      following_count: followingCount,
      follower_count: followerCount
    }
  });
});

/**
 * 获取用户的关注列表
 */
router.get('/api/user/:id/following', (req, res) => {
  const db = getDb();
  const userId = parseInt(req.params.id);
  const page = parseInt(req.query.page) || 1;
  const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 20, 50));
  const offset = (page - 1) * limit;

  try {
    const total = queryOne(db,
      'SELECT COUNT(*) as count FROM user_follows WHERE follower_id = ?',
      [userId]
    )?.count || 0;

    const following = queryAll(db,
      `SELECT u.id, u.username, u.nickname, u.avatar, u.created_at as user_created_at,
              f.created_at as followed_at
       FROM user_follows f
       JOIN users u ON f.following_id = u.id
       WHERE f.follower_id = ?
       ORDER BY f.created_at DESC
       LIMIT ? OFFSET ?`,
      [userId, limit, offset]
    );

    res.json({
      success: true,
      data: {
        users: following || [],
        pagination: { page, limit, total, hasMore: offset + limit < total }
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: `获取关注列表失败: ${err.message}` });
  }
});

/**
 * 获取用户的粉丝列表
 */
router.get('/api/user/:id/followers', (req, res) => {
  const db = getDb();
  const userId = parseInt(req.params.id);
  const page = parseInt(req.query.page) || 1;
  const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 20, 50));
  const offset = (page - 1) * limit;

  try {
    const total = queryOne(db,
      'SELECT COUNT(*) as count FROM user_follows WHERE following_id = ?',
      [userId]
    )?.count || 0;

    const followers = queryAll(db,
      `SELECT u.id, u.username, u.nickname, u.avatar, u.created_at as user_created_at,
              f.created_at as followed_at
       FROM user_follows f
       JOIN users u ON f.follower_id = u.id
       WHERE f.following_id = ?
       ORDER BY f.created_at DESC
       LIMIT ? OFFSET ?`,
      [userId, limit, offset]
    );

    res.json({
      success: true,
      data: {
        users: followers || [],
        pagination: { page, limit, total, hasMore: offset + limit < total }
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: `获取粉丝列表失败: ${err.message}` });
  }
});

// ==================== 通知中心 ====================

// 通知创建与跳转链接统一由 services/notify.js 提供，
// 这里保留同名导出，兼容既有调用方（permission-flow / admin/permissions 等）。
const { createNotification, getNotifLink } = require('../../core/infra/notify');

/**
 * 获取用户通知列表
 */
router.get('/api/notifications', isAuthenticated, (req, res) => {
  const db = getDb();
  const userId = req.session.user.id;
  const page = parseInt(req.query.page) || 1;
  const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 20, 50));
  const offset = (page - 1) * limit;
  const unreadOnly = req.query.unread === 'true';

  try {
    let whereClause = 'WHERE n.user_id = ?';
    const params = [userId];

    if (unreadOnly) {
      whereClause += ' AND n.is_read = 0';
    }

    const total = queryOne(db,
      `SELECT COUNT(*) as count FROM notifications n ${whereClause}`,
      params
    )?.count || 0;

    const notifications = queryAll(db,
      `SELECT n.*, u.username as from_username, u.nickname as from_nickname, u.avatar as from_avatar
       FROM notifications n
       LEFT JOIN users u ON n.from_user_id = u.id
       ${whereClause}
       ORDER BY n.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    // 获取未读数量
    const unreadCount = queryOne(db,
      'SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0',
      [userId]
    )?.count || 0;

    // 注入跳转链接（点击通知自动跳转对应页面）
    (notifications || []).forEach(function (n) {
      n.link = getNotifLink(n, req.session.user);
    });

    res.json({
      success: true,
      data: {
        notifications: notifications || [],
        unread_count: unreadCount,
        pagination: { page, limit, total, hasMore: offset + limit < total }
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: `获取通知失败: ${err.message}` });
  }
});

/**
 * 标记通知为已读
 */
router.patch('/api/notifications/:id/read', isAuthenticated, (req, res) => {
  const db = getDb();
  const userId = req.session.user.id;
  const notificationId = parseInt(req.params.id);

  try {
    db.run(
      'UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?',
      [notificationId, userId]
    );
    saveDatabase();
    res.json({ success: true, message: '已标记为已读' });
  } catch (err) {
    res.status(500).json({ success: false, error: `操作失败: ${err.message}` });
  }
});

/**
 * 标记所有通知为已读
 */
router.patch('/api/notifications/read-all', isAuthenticated, (req, res) => {
  const db = getDb();
  const userId = req.session.user.id;

  try {
    db.run(
      'UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0',
      [userId]
    );
    saveDatabase();
    res.json({ success: true, message: '已全部标记为已读' });
  } catch (err) {
    res.status(500).json({ success: false, error: `操作失败: ${err.message}` });
  }
});

/**
 * 删除通知
 */
router.delete('/api/notifications/:id', isAuthenticated, (req, res) => {
  const db = getDb();
  const userId = req.session.user.id;
  const notificationId = parseInt(req.params.id);

  try {
    db.run('DELETE FROM notifications WHERE id = ? AND user_id = ?', [notificationId, userId]);
    saveDatabase();
    res.json({ success: true, message: '通知已删除' });
  } catch (err) {
    res.status(500).json({ success: false, error: `删除失败: ${err.message}` });
  }
});

/**
 * 获取未读通知数量
 */
router.get('/api/notifications/unread-count', isAuthenticated, (req, res) => {
  const db = getDb();
  const userId = req.session.user.id;

  try {
    const count = queryOne(db,
      'SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0',
      [userId]
    )?.count || 0;

    res.json({ success: true, data: { count } });
  } catch (err) {
    res.status(500).json({ success: false, error: `获取失败: ${err.message}` });
  }
});

// ==================== 点赞/感谢功能 ====================

// 统一校验点赞/查询目标权限，防止越权窥探无权子模块或私密内容
function canAccessLikeTarget(db, req, targetType, targetId) {
  const user = req.session && req.session.user ? req.session.user : null;
  const keys = resolveUserPermKeys(req);
  const isSuper = Boolean(user && user.role === 'super_admin');

  if (targetType === 'article') {
    const a = queryOne(db, 'SELECT id, status, author_id FROM articles WHERE id = ?', [targetId]);
    if (!a) return { exists: false, allowed: false };
    if (isSuper || (user && a.author_id === user.id)) return { exists: true, allowed: true };
    if (a.status !== 'published') return { exists: true, allowed: false };
    return { exists: true, allowed: userCanAccess(req, 'articles.detail.access') || userCanAccess(req, 'articles.access') };
  }

  if (targetType === 'comment') {
    const c = queryOne(db, 'SELECT c.id, c.status, a.status AS article_status, a.author_id FROM comments c LEFT JOIN articles a ON c.article_id = a.id WHERE c.id = ?', [targetId]);
    if (!c) return { exists: false, allowed: false };
    if (isSuper || (user && c.author_id === user.id)) return { exists: true, allowed: true };
    if (c.status !== 'approved' || c.article_status !== 'published') return { exists: true, allowed: false };
    return { exists: true, allowed: userCanAccess(req, 'articles.detail.access') || userCanAccess(req, 'articles.access') };
  }

  if (targetType === 'image') {
    const img = queryOne(db, 'SELECT id, user_id, status, visibility, allowed_user_ids FROM images WHERE id = ?', [targetId]);
    if (!img) return { exists: false, allowed: false };
    if (isSuper || (user && img.user_id === user.id) || hasPermKey(keys, 'image-share.review')) return { exists: true, allowed: true };
    if (!user || img.status !== 1) return { exists: true, allowed: false };
    if (!hasPermKey(keys, 'images.detail.access') && !hasPermKey(keys, 'image-share.access')) return { exists: true, allowed: false };
    if (!img.visibility || img.visibility === 'public') return { exists: true, allowed: true };
    if (img.visibility === 'selected') {
      try {
        const list = JSON.parse(img.allowed_user_ids || '[]');
        return { exists: true, allowed: Array.isArray(list) && list.some(id => Number(id) === user.id) };
      } catch (e) {
        return { exists: true, allowed: false };
      }
    }
    return { exists: true, allowed: false };
  }

  if (targetType === 'image_comment') {
    const ic = queryOne(db, 'SELECT ic.id, ic.image_id, ic.status FROM image_comments ic WHERE ic.id = ?', [targetId]);
    if (!ic) return { exists: false, allowed: false };
    if (!isSuper && ic.status !== 'approved') return { exists: true, allowed: false };
    return canAccessLikeTarget(db, req, 'image', ic.image_id);
  }

  if (targetType === 'novel_chapter') {
    const ch = queryOne(db, 'SELECT c.id, n.status, n.uploaded_by FROM novel_chapters c JOIN novels n ON c.novel_id = n.id WHERE c.id = ?', [targetId]);
    if (!ch) return { exists: false, allowed: false };
    if (isSuper || (user && ch.uploaded_by === user.id) || hasPermKey(keys, 'novels.view')) return { exists: true, allowed: true };
    if (!user || ch.status !== 'published') return { exists: true, allowed: false };
    return { exists: true, allowed: hasPermKey(keys, 'novels.detail.access') };
  }

  if (targetType === 'community_post') {
    const p = queryOne(db, 'SELECT id, user_id, status FROM community_posts WHERE id = ?', [targetId]);
    if (!p) return { exists: false, allowed: false };
    if (isSuper || (user && p.user_id === user.id)) return { exists: true, allowed: true };
    if (!user || p.status !== 'published') return { exists: true, allowed: false };
    return { exists: true, allowed: hasPermKey(keys, 'community.detail.access') || hasPermKey(keys, 'community.access') };
  }

  return { exists: false, allowed: false };
}

/**
 * 点赞/取消点赞内容
 * target_type: 'article', 'comment', 'image', 'image_comment', 'novel_chapter', 'community_post'
 */
router.post('/api/like/:targetType/:targetId', isAuthenticated, (req, res) => {
  const db = getDb();
  const userId = req.session.user.id;
  const targetType = req.params.targetType;
  const targetId = parseInt(req.params.targetId);
  const likeType = req.body.like_type || 'like';

  const validTypes = ['article', 'comment', 'image', 'image_comment', 'novel_chapter', 'community_post'];
  if (!validTypes.includes(targetType)) {
    return res.status(400).json({ success: false, error: '不支持的点赞类型' });
  }

  // 检查目标是否存在且当前用户具备访问/预览权限
  const targetCheck = canAccessLikeTarget(db, req, targetType, targetId);
  if (!targetCheck.exists) {
    return res.status(404).json({ success: false, error: '目标不存在' });
  }
  if (!targetCheck.allowed) {
    return res.status(403).json({ success: false, error: '您没有操作该内容的权限' });
  }

  // 检查是否已点赞
  const existing = queryOne(db,
    'SELECT id, like_type FROM content_likes WHERE user_id = ? AND target_type = ? AND target_id = ?',
    [userId, targetType, targetId]
  );

  try {
    if (existing) {
      // 取消点赞
      db.run('DELETE FROM content_likes WHERE id = ?', [existing.id]);
      saveDatabase();
      const count = queryOne(db,
        'SELECT COUNT(*) as count FROM content_likes WHERE target_type = ? AND target_id = ?',
        [targetType, targetId]
      )?.count || 0;

      res.json({ success: true, data: { liked: false, like_count: count, message: '已取消点赞' } });
    } else {
      // 添加点赞
      db.run(
        'INSERT INTO content_likes (user_id, target_type, target_id, like_type) VALUES (?, ?, ?, ?)',
        [userId, targetType, targetId, likeType]
      );
      saveDatabase();

      const count = queryOne(db,
        'SELECT COUNT(*) as count FROM content_likes WHERE target_type = ? AND target_id = ?',
        [targetType, targetId]
      )?.count || 0;

      // 触发通知 - 通知被点赞内容的作者
      let contentOwnerId = null;
      let contentTitle = '';
      // 兜底跳转目标：评论点赞没有文章 ID，查到所属文章后改为跳转文章页
      let notifTargetType = targetType;
      let notifTargetId = String(targetId);
      if (targetType === 'article') {
        const article = queryOne(db, 'SELECT author_id, title FROM articles WHERE id = ?', [targetId]);
        if (article) {
          contentOwnerId = article.author_id;
          contentTitle = article.title;
        }
      } else if (targetType === 'comment') {
        const comment = queryOne(db, 'SELECT user_id, article_id FROM comments WHERE id = ?', [targetId]);
        if (comment) {
          contentOwnerId = comment.user_id;
          if (comment.article_id) {
            notifTargetType = 'article';
            notifTargetId = String(comment.article_id);
          }
        }
      } else if (targetType === 'image') {
        const image = queryOne(db, 'SELECT user_id, title FROM images WHERE id = ?', [targetId]);
        if (image) {
          contentOwnerId = image.user_id;
          contentTitle = image.title;
        }
      } else if (targetType === 'community_post') {
        const post = queryOne(db, 'SELECT user_id, substr(content, 1, 20) as title FROM community_posts WHERE id = ?', [targetId]);
        if (post) {
          contentOwnerId = post.user_id;
          contentTitle = post.title;
        }
      }

      if (contentOwnerId && contentOwnerId !== userId) {
        const typeNames = { article: '文章', comment: '评论', image: '图片', community_post: '动态' };
        createNotification(db, {
          userId: contentOwnerId,
          type: 'like',
          title: '收到新点赞',
          content: `用户 ${req.session.user.username} 点赞了你的${typeNames[targetType] || '内容'}${contentTitle ? '《' + contentTitle + '》' : ''}`,
          fromUserId: userId,
          targetType: notifTargetType,
          targetId: notifTargetId
        });
      }

      res.json({ success: true, data: { liked: true, like_count: count, message: '点赞成功' } });
    }
  } catch (err) {
    res.status(500).json({ success: false, error: `操作失败: ${err.message}` });
  }
});

/**
 * 获取点赞状态和数量
 */
router.get('/api/like/:targetType/:targetId/status', isAuthenticated, (req, res) => {
  const db = getDb();
  const userId = req.session.user.id;
  const targetType = req.params.targetType;
  const targetId = parseInt(req.params.targetId);

  const targetCheck = canAccessLikeTarget(db, req, targetType, targetId);
  if (!targetCheck.allowed) {
    return res.status(403).json({ success: false, error: '无权查看此内容点赞状态' });
  }

  const existing = queryOne(db,
    'SELECT id, like_type FROM content_likes WHERE user_id = ? AND target_type = ? AND target_id = ?',
    [userId, targetType, targetId]
  );

  const count = queryOne(db,
    'SELECT COUNT(*) as count FROM content_likes WHERE target_type = ? AND target_id = ?',
    [targetType, targetId]
  )?.count || 0;

  res.json({
    success: true,
    data: {
      liked: Boolean(existing),
      like_type: existing?.like_type || null,
      like_count: count
    }
  });
});

/**
 * 获取内容的点赞用户列表
 */
router.get('/api/like/:targetType/:targetId/users', (req, res) => {
  const db = getDb();
  const targetType = req.params.targetType;
  const targetId = parseInt(req.params.targetId);
  const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 10, 50));

  const targetCheck = canAccessLikeTarget(db, req, targetType, targetId);
  if (!targetCheck.allowed) {
    return res.status(403).json({ success: false, error: '无权查看此内容点赞用户' });
  }

  const users = queryAll(db,
    `SELECT u.id, u.username, u.nickname, u.avatar, l.created_at as liked_at
     FROM content_likes l
     JOIN users u ON l.user_id = u.id
     WHERE l.target_type = ? AND l.target_id = ?
     ORDER BY l.created_at DESC
     LIMIT ?`,
    [targetType, targetId, limit]
  );

  res.json({ success: true, data: users || [] });
});

// ==================== 社区动态 ====================

/**
 * 发布动态（需 community.posts.create 权限，先鉴权后落盘，带 60 秒防重提交）
 */
router.post('/api/community/posts', hasFrontendPermission('community.posts.create'), dynamicsUpload.array('images', 9), (req, res) => {
  const db = getDb();
  const userId = req.session.user.id;
  const { content } = req.body;

  const cleanupUploaded = () => {
    if (req.files && req.files.length > 0) {
      req.files.forEach(f => { try { fs.unlinkSync(f.path); } catch (e) { /* ignore */ } });
    }
  };

  if (!content || !content.trim()) {
    cleanupUploaded();
    return res.status(400).json({ success: false, error: '动态内容不能为空' });
  }

  if (content.length > 2000) {
    cleanupUploaded();
    return res.status(400).json({ success: false, error: '动态内容不能超过2000字' });
  }

  try {
    const imagePaths = [];
    if (req.files && req.files.length > 0) {
      for (const file of req.files) {
        if (!validateMagicBytesFile(file.path, file.mimetype)) {
          cleanupUploaded();
          return res.status(400).json({ success: false, error: '上传的图片文件校验失败，请上传真实图片' });
        }
        imagePaths.push('/uploads/dynamics/' + file.filename);
      }
    }

    const trimmed = content.trim();
    const imagesJson = JSON.stringify(imagePaths);
    // 写入防重：60 秒内禁止同一用户重复发布完全一致的动态
    const dupPost = queryOne(
      db,
      `SELECT id FROM community_posts
       WHERE user_id = ? AND TRIM(content) = ? AND images = ?
         AND status != 'deleted'
         AND created_at >= datetime('now', '-60 seconds')`,
      [userId, trimmed, imagesJson]
    );
    if (dupPost) {
      cleanupUploaded();
      return res.status(409).json({ success: false, error: '请勿重复发布相同内容的动态' });
    }

    const result = db.run(
      'INSERT INTO community_posts (user_id, content, images) VALUES (?, ?, ?)',
      [userId, trimmed, imagesJson]
    );
    saveDatabase();

    res.json({
      success: true,
      data: { id: result.lastInsertRowid, message: '动态发布成功' }
    });
  } catch (err) {
    cleanupUploaded();
    res.status(500).json({ success: false, error: `发布失败: ${err.message}` });
  }
});

/**
 * 获取动态列表（需 community.access 权限）
 */
router.get('/api/community/posts', hasFrontendPermission('community.access'), (req, res) => {
  const db = getDb();
  const page = parseInt(req.query.page) || 1;
  const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 20, 50));
  const offset = (page - 1) * limit;
  const userId = req.query.user_id ? parseInt(req.query.user_id) : null;

  try {
    let whereClause = "WHERE p.status = 'published'";
    const params = [];

    if (userId) {
      whereClause += ' AND p.user_id = ?';
      params.push(userId);
    }

    const total = queryOne(db,
      `SELECT COUNT(*) as count FROM community_posts p ${whereClause}`,
      params
    )?.count || 0;

    const posts = queryAll(db,
      `SELECT p.*, u.username, u.nickname, u.avatar, u.uid as user_uid
       FROM community_posts p
       JOIN users u ON p.user_id = u.id
       ${whereClause}
       ORDER BY p.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    res.json({
      success: true,
      data: {
        posts: posts || [],
        pagination: { page, limit, total, hasMore: offset + limit < total }
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: `获取动态失败: ${err.message}` });
  }
});

/**
 * 获取动态详情（需 community.detail.access 权限）
 */
router.get('/api/community/posts/:id', hasFrontendPermission('community.detail.access'), (req, res) => {
  const db = getDb();
  const postId = parseInt(req.params.id);
  const me = req.session.user;

  try {
    const post = queryOne(db,
      `SELECT p.*, u.username, u.nickname, u.avatar, u.uid as user_uid
       FROM community_posts p
       JOIN users u ON p.user_id = u.id
       WHERE p.id = ? AND p.status != 'deleted'`,
      [postId]
    );

    const keys = resolveUserPermKeys(req);
    const canSeeNonPublished = me && (me.role === 'super_admin' || (post && post.user_id === me.id) || hasPermKey(keys, 'comments.manage'));
    if (!post || (post.status !== 'published' && !canSeeNonPublished)) {
      return res.status(404).json({ success: false, error: '动态不存在' });
    }

    res.json({ success: true, data: post });
  } catch (err) {
    res.status(500).json({ success: false, error: `获取动态失败: ${err.message}` });
  }
});

/**
 * 删除动态（本人或管理员）
 */
router.delete('/api/community/posts/:id', isAuthenticated, (req, res) => {
  const db = getDb();
  const userId = req.session.user.id;
  const postId = parseInt(req.params.id);

  try {
    const post = queryOne(db, 'SELECT * FROM community_posts WHERE id = ?', [postId]);
    if (!post) {
      return res.status(404).json({ success: false, error: '动态不存在' });
    }

    // 归属校验：本人可删；跨用户删除需 super_admin 或拥有有效社区内容治理权限 comments.manage。
    // 不再以 role === 'admin' 直接放行（避免旧式角色判断绕过细粒度 RBAC；权限已自动过滤过期）。
    const isOwner = post.user_id === userId;
    let canDelete = isOwner;
    if (!canDelete) {
      const me = req.session.user;
      if (me.role === 'super_admin') {
        canDelete = true;
      } else {
        const keys = getUserPermKeys(db, userId);
        canDelete = hasPermKey(keys, 'comments.manage');
      }
    }
    if (!canDelete) {
      return res.status(403).json({ success: false, error: '无权删除此动态' });
    }

    // 删除关联图片文件（限定在 public/uploads/dynamics 目录内防路径穿越）
    try {
      const images = JSON.parse(post.images || '[]');
      const dynamicsRoot = path.resolve(dynamicsDir);
      images.forEach(imgPath => {
        const fullPath = path.resolve(path.join(__dirname, '../../../public', String(imgPath || '')));
        if (fullPath.startsWith(dynamicsRoot + path.sep) && fs.existsSync(fullPath)) {
          fs.unlinkSync(fullPath);
        }
      });
    } catch (e) { /* 忽略 */ }

    db.run('DELETE FROM community_posts WHERE id = ?', [postId]);
    saveDatabase();
    clearUploadDecisionCache();
    res.json({ success: true, message: '动态已删除' });
  } catch (err) {
    res.status(500).json({ success: false, error: `删除失败: ${err.message}` });
  }
});

/**
 * 发表动态评论（需 community.detail.access 权限）
 */
router.post('/api/community/posts/:id/comments', hasFrontendPermission('community.detail.access'), (req, res) => {
  const db = getDb();
  const userId = req.session.user.id;
  const postId = parseInt(req.params.id);
  const { content } = req.body;

  if (!content || !content.trim()) {
    return res.status(400).json({ success: false, error: '评论内容不能为空' });
  }

  if (getSettings(db).comment_captcha_enabled === '1') {
    const cToken = (req.body && req.body.captcha_token) || req.headers['x-captcha-token'] || '';
    if (!consumeVerifiedToken(req, String(cToken), 'comment')) {
      return handleRateLimitExceeded(req, res, {
        scope: 'comment',
        purpose: 'comment',
        message: '请先完成安全验证后再发表评论'
      });
    }
  }

  try {
    const post = queryOne(db, 'SELECT id, user_id FROM community_posts WHERE id = ?', [postId]);
    if (!post) {
      return res.status(404).json({ success: false, error: '动态不存在' });
    }

    db.run(
      'INSERT INTO community_post_comments (post_id, user_id, content) VALUES (?, ?, ?)',
      [postId, userId, content.trim()]
    );

    // 更新评论计数
    db.run(
      'UPDATE community_posts SET comment_count = comment_count + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [postId]
    );
    saveDatabase();

    // 通知动态作者
    if (post.user_id !== userId) {
      createNotification(db, {
        userId: post.user_id,
        type: 'comment',
        title: '新评论',
        content: `用户 ${req.session.user.username} 评论了你的动态：${content.trim().substring(0, 50)}`,
        fromUserId: userId,
        targetType: 'community_post',
        targetId: String(postId)
      });
    }

    res.json({ success: true, message: '评论成功' });
  } catch (err) {
    res.status(500).json({ success: false, error: `评论失败: ${err.message}` });
  }
});

/**
 * 获取动态评论列表（需 community.detail.access 权限）
 */
router.get('/api/community/posts/:id/comments', hasFrontendPermission('community.detail.access'), (req, res) => {
  const db = getDb();
  const postId = parseInt(req.params.id);
  const page = parseInt(req.query.page) || 1;
  const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 20, 50));
  const offset = (page - 1) * limit;

  const post = queryOne(db, "SELECT id FROM community_posts WHERE id = ? AND status = 'published'", [postId]);
  if (!post) {
    return res.status(404).json({ success: false, error: '动态不存在' });
  }

  try {
    const total = queryOne(db,
      "SELECT COUNT(*) as count FROM community_post_comments WHERE post_id = ? AND status = 'approved'",
      [postId]
    )?.count || 0;

    const comments = queryAll(db,
      `SELECT c.*, u.username, u.nickname, u.avatar, u.uid as user_uid
       FROM community_post_comments c
       JOIN users u ON c.user_id = u.id
       WHERE c.post_id = ? AND c.status = 'approved'
       ORDER BY c.created_at ASC
       LIMIT ? OFFSET ?`,
      [postId, limit, offset]
    );

    res.json({
      success: true,
      data: {
        comments: comments || [],
        pagination: { page, limit, total, hasMore: offset + limit < total }
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: `获取评论失败: ${err.message}` });
  }
});

// ==================== 管理员通知管理 ====================

/**
 * 管理员查询所有通知
 */
router.get('/api/community/notifications', isAuthenticated, hasPermission('community.notifications.manage'), (req, res) => {
  const db = getDb();
  const page = parseInt(req.query.page) || 1;
  const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 20, 50));
  const offset = (page - 1) * limit;
  const type = req.query.type || '';
  const targetUserId = req.query.user_id ? parseInt(req.query.user_id) : null;

  try {
    let whereClause = 'WHERE 1=1';
    const params = [];

    if (type) {
      whereClause += ' AND n.type = ?';
      params.push(type);
    }
    if (targetUserId) {
      whereClause += ' AND n.user_id = ?';
      params.push(targetUserId);
    }

    const total = queryOne(db,
      `SELECT COUNT(*) as count FROM notifications n ${whereClause}`,
      params
    )?.count || 0;

    const notifications = queryAll(db,
      `SELECT n.*, u.username, u.nickname,
              fu.username as from_username, fu.nickname as from_nickname
       FROM notifications n
       LEFT JOIN users u ON n.user_id = u.id
       LEFT JOIN users fu ON n.from_user_id = fu.id
       ${whereClause}
       ORDER BY n.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    res.json({
      success: true,
      data: {
        notifications: notifications || [],
        pagination: { page, limit, total, hasMore: offset + limit < total }
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: `获取通知失败: ${err.message}` });
  }
});

/**
 * 管理员删除通知
 */
router.delete('/api/community/notifications/:id', isAuthenticated, hasPermission('community.notifications.manage'), (req, res) => {
  const db = getDb();
  const notificationId = parseInt(req.params.id);

  try {
    db.run('DELETE FROM notifications WHERE id = ?', [notificationId]);
    saveDatabase();
    res.json({ success: true, message: '通知已删除' });
  } catch (err) {
    res.status(500).json({ success: false, error: `删除失败: ${err.message}` });
  }
});

module.exports = router;
module.exports.createNotification = createNotification;
module.exports.getNotifLink = getNotifLink;
