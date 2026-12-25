/**
 * 社区 API 路由（供 Flutter App 使用）
 * 接口：
 *   GET  /api/v1/community/feed          —— 社区动态流（登录用户看关注的，游客看全站文章）
 *   POST /api/v1/community/posts         —— 发布动态（需登录）
 *   POST /api/v1/users/:id/follow        —— 关注/取消关注（需登录，切换式）
 *   POST /api/v1/like/:targetType/:targetId —— 通用点赞（需登录，白名单限定类型）
 *   GET  /api/v1/users/:id               —— 用户主页信息（含粉丝/关注/文章数）
 *   GET  /api/v1/notifications           —— 我的通知列表（需登录）
 *   POST /api/v1/notifications/read-all  —— 全部标记已读（需登录）
 */

const express = require('express');
const { queryOne, queryAll, getDb, saveDatabase } = require('../../core/db/database');
const { apiAuth, apiOptionalAuth, apiRequireFrontendPermission, apiRequirePermission, apiUserCanAccess } = require('../../core/security/api-auth');
const { getUserPermKeys, hasPermKey } = require('../../core/security/auth');

const router = express.Router();

// ============ 社区动态流（按用户实际权限裁剪子模块） ============
router.get('/community/feed', apiOptionalAuth, apiRequireFrontendPermission('community.access'), (req, res) => {
  const db = getDb();
  const userId = req.apiUser ? req.apiUser.id : null;
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 10));
  const offset = (page - 1) * limit;

  const canArticles = apiUserCanAccess(req, 'articles.access');
  const canDynamics = apiUserCanAccess(req, 'community.access');

  const branches = [];
  const params = [];

  if (canArticles) {
    branches.push(`
      SELECT 'article' AS type, a.id, a.title AS content, a.cover_image, a.created_at,
        u.id AS user_id, u.username, u.nickname, u.avatar AS user_avatar
      FROM articles a
      JOIN users u ON a.author_id = u.id
      WHERE a.status = 'published' AND a.author_id IN (
        SELECT following_id FROM user_follows WHERE follower_id = ?
      )
    `);
    params.push(userId);
    branches.push(`
      SELECT 'comment' AS type, c.id, substr(c.content, 1, 100) AS content, NULL AS cover_image, c.created_at,
        u.id AS user_id, u.username, u.nickname, u.avatar AS user_avatar
      FROM comments c
      JOIN users u ON c.user_id = u.id
      WHERE c.user_id IN (
        SELECT following_id FROM user_follows WHERE follower_id = ?
      ) AND c.status = 'approved'
    `);
    params.push(userId);
  }

  if (canDynamics) {
    branches.push(`
      SELECT 'community_post' AS type, p.id, substr(p.content, 1, 200) AS content, NULL AS cover_image, p.created_at,
        u.id AS user_id, u.username, u.nickname, u.avatar AS user_avatar
      FROM community_posts p
      JOIN users u ON p.user_id = u.id
      WHERE p.status = 'published'
    `);
  }

  let rows = [];
  if (branches.length > 0) {
    rows = queryAll(db, `SELECT * FROM (${branches.join(' UNION ALL ')}) ORDER BY 5 DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]);
  }

  // 为每条动态补点赞数、评论数、当前用户是否点赞、图片列表
  const posts = (rows || []).map((r) => {
    const likeCount = queryOne(db,
      "SELECT COUNT(*) AS count FROM content_likes WHERE target_type = ? AND target_id = ?",
      [r.type, r.id])?.count || 0;
    const commentCount = r.type === 'article'
      ? (queryOne(db, "SELECT COUNT(*) AS count FROM comments WHERE article_id = ? AND status = 'approved'", [r.id])?.count || 0)
      : (r.type === 'community_post'
        ? (queryOne(db, "SELECT COUNT(*) AS count FROM community_post_comments WHERE post_id = ? AND status = 'approved'", [r.id])?.count || 0)
        : 0);
    return {
      ...r,
      user_name: r.nickname || r.username,
      target_type: r.type,
      target_id: r.id,
      target_title: r.content,
      like_count: likeCount,
      comment_count: commentCount,
      is_liked: userId ? Boolean(queryOne(db,
        "SELECT id FROM content_likes WHERE user_id = ? AND target_type = ? AND target_id = ?",
        [userId, r.type, r.id])) : false,
      images: r.cover_image ? [r.cover_image] : [],
    };
  });

  res.json({ posts, page, has_more: posts.length === limit });
});

// ============ 发布动态（需 community.posts.create 权限，写入 community_posts + 60 秒防重） ============
router.post('/community/posts', apiAuth, apiRequirePermission('community.posts.create'), (req, res) => {
  const db = getDb();
  const content = (req.body.content || '').trim();
  if (!content) return res.status(400).json({ error: '动态内容不能为空' });
  if (content.length > 2000) return res.status(400).json({ error: '动态内容过长' });

  const imagesJson = '[]';
  const dup = queryOne(
    db,
    `SELECT id FROM community_posts
     WHERE user_id = ? AND TRIM(content) = ? AND images = ?
       AND status != 'deleted'
       AND created_at >= datetime('now', '-60 seconds')`,
    [req.apiUser.id, content, imagesJson]
  );
  if (dup) {
    return res.status(409).json({ error: '请勿重复发布相同内容的动态' });
  }

  db.run(
    'INSERT INTO community_posts (user_id, content, images) VALUES (?, ?, ?)',
    [req.apiUser.id, content, imagesJson]
  );
  saveDatabase();
  res.json({ success: true, message: '发布成功' });
});

// ============ 关注 / 取消关注 ============
// 切换式关注；不能关注自己；目标必须为激活用户
router.post('/users/:id/follow', apiAuth, (req, res) => {
  const db = getDb();
  const targetId = parseInt(req.params.id);
  const userId = req.apiUser.id;

  if (targetId === userId) {
    return res.status(400).json({ error: '不能关注自己' });
  }
  const target = queryOne(db, 'SELECT id FROM users WHERE id = ? AND status = ?', [targetId, 'active']);
  if (!target) return res.status(404).json({ error: '用户不存在' });

  const existing = queryOne(db, 'SELECT id FROM user_follows WHERE follower_id = ? AND following_id = ?', [userId, targetId]);
  if (existing) {
    db.run('DELETE FROM user_follows WHERE id = ?', [existing.id]);   // 取消关注
  } else {
    db.run('INSERT INTO user_follows (follower_id, following_id) VALUES (?, ?)', [userId, targetId]);  // 关注
  }
  saveDatabase();
  res.json({ following: !existing });
});

// ============ 通用点赞 ============
// targetType 白名单校验，同时核验当前用户对目标内容的权限与可见性
const VALID_LIKE_TYPES = ['article', 'comment', 'image', 'image_comment', 'novel_chapter', 'community_post'];

function canApiAccessLikeTarget(db, apiUser, targetType, targetId) {
  const isSuper = Boolean(apiUser && apiUser.role === 'super_admin');
  const keys = apiUser && !isSuper ? getUserPermKeys(db, apiUser.id) : [];
  if (targetType === 'article' || targetType === 'comment') {
    return isSuper || hasPermKey(keys, 'articles.detail.access') || hasPermKey(keys, 'articles.access');
  }
  if (targetType === 'image' || targetType === 'image_comment') {
    if (!isSuper && !hasPermKey(keys, 'images.detail.access') && !hasPermKey(keys, 'image-share.access')) {
      return false;
    }
    const imgId = targetType === 'image'
      ? targetId
      : (queryOne(db, 'SELECT image_id FROM image_comments WHERE id = ?', [targetId])?.image_id || 0);
    const img = queryOne(db, 'SELECT id, user_id, status, visibility, allowed_user_ids FROM images WHERE id = ?', [imgId]);
    if (!img) return false;
    if (isSuper || img.user_id === apiUser.id || hasPermKey(keys, 'image-share.review')) return true;
    if (img.status !== 1) return false;
    if (!img.visibility || img.visibility === 'public') return true;
    if (img.visibility === 'selected') {
      try {
        const arr = JSON.parse(img.allowed_user_ids || '[]');
        return Array.isArray(arr) && arr.some(v => Number(v) === apiUser.id);
      } catch (e) { return false; }
    }
    return false;
  }
  if (targetType === 'novel_chapter') {
    return isSuper || hasPermKey(keys, 'novels.detail.access');
  }
  if (targetType === 'community_post') {
    return isSuper || hasPermKey(keys, 'community.detail.access') || hasPermKey(keys, 'community.access');
  }
  return false;
}

router.post('/like/:targetType/:targetId', apiAuth, (req, res) => {
  const db = getDb();
  const targetType = req.params.targetType;
  const targetId = parseInt(req.params.targetId);
  const userId = req.apiUser.id;

  if (!VALID_LIKE_TYPES.includes(targetType)) {
    return res.status(400).json({ error: '不支持的点赞类型' });
  }
  if (!canApiAccessLikeTarget(db, req.apiUser, targetType, targetId)) {
    return res.status(403).json({ error: '您没有操作该内容的权限' });
  }

  // 切换式点赞
  const existing = queryOne(db,
    'SELECT id FROM content_likes WHERE user_id = ? AND target_type = ? AND target_id = ?',
    [userId, targetType, targetId]);
  if (existing) {
    db.run('DELETE FROM content_likes WHERE id = ?', [existing.id]);
  } else {
    db.run('INSERT INTO content_likes (user_id, target_type, target_id, like_type) VALUES (?, ?, ?, ?)',
      [userId, targetType, targetId, req.body.like_type || 'like']);
  }
  saveDatabase();
  const count = queryOne(db,
    'SELECT COUNT(*) AS count FROM content_likes WHERE target_type = ? AND target_id = ?',
    [targetType, targetId])?.count || 0;
  res.json({ liked: !existing, count });
});

// ============ 用户主页信息 ============
// 只返回安全字段 + 粉丝数/关注数/（按权限）已发布文章数
router.get('/users/:id', apiOptionalAuth, (req, res) => {
  const db = getDb();
  const id = parseInt(req.params.id);
  const user = queryOne(db,
    'SELECT id, uid, username, nickname, avatar, bio, created_at FROM users WHERE id = ? AND status = ?',
    [id, 'active']);
  if (!user) return res.status(404).json({ error: '用户不存在' });

  const followerCount = queryOne(db, 'SELECT COUNT(*) AS count FROM user_follows WHERE following_id = ?', [id])?.count || 0;
  const followingCount = queryOne(db, 'SELECT COUNT(*) AS count FROM user_follows WHERE follower_id = ?', [id])?.count || 0;
  const canSeeArticles = apiUserCanAccess(req, 'articles.access') || (req.apiUser && req.apiUser.id === id);
  const articleCount = canSeeArticles
    ? (queryOne(db, "SELECT COUNT(*) AS count FROM articles WHERE author_id = ? AND status = 'published'", [id])?.count || 0)
    : 0;

  res.json({
    user: {
      ...user,
      follower_count: followerCount,
      following_count: followingCount,
      article_count: articleCount,
    },
  });
});

// ============ 通知 ============
// 我的通知分页列表，附带发送者信息
router.get('/notifications', apiAuth, (req, res) => {
  const db = getDb();
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
  const offset = (page - 1) * limit;

  const total = queryOne(db, 'SELECT COUNT(*) AS count FROM notifications WHERE user_id = ?', [req.apiUser.id])?.count || 0;
  const rows = queryAll(db, `
    SELECT n.*, u.username AS from_username, u.nickname AS from_nickname, u.avatar AS from_avatar
    FROM notifications n LEFT JOIN users u ON n.from_user_id = u.id
    WHERE n.user_id = ?
    ORDER BY n.created_at DESC LIMIT ? OFFSET ?
  `, [req.apiUser.id, limit, offset]);

  res.json({
    notifications: (rows || []).map((n) => ({ ...n, from_user_name: n.from_nickname || n.from_username || '' })),
    total,
  });
});

// ============ 标记全部通知已读 ============
router.post('/notifications/read-all', apiAuth, (req, res) => {
  const db = getDb();
  db.run('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0', [req.apiUser.id]);
  saveDatabase();
  res.json({ success: true });
});

module.exports = router;
