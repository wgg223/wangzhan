/**
 * 图片分享模块：评论、收藏、批量操作、标签与相似搜索 API 子路由
 */
const express = require('express');
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');
const { notifyAdmins } = require('../../../core/infra/notify');
const { isAuthenticated, hasFrontendPermission, hasPermission, resolveUserPermKeys, hasPermKey } = require('../../../core/security/auth');
const { clearUploadDecisionCache } = require('../../../core/security/upload-protect');
const { doubleSubmitCookie } = require('../../../core/security/security');
const { getImageConfigs } = require('../../../core/utils/settings');
const { addLog, buildVisibilityFilter } = require('./shared');
const router = express.Router();

// ============ 功能2：图片评论 API ============

// 添加评论
router.post('/comment/add', hasFrontendPermission('images.detail.access'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const config = getImageConfigs(db);
  const { image_id, content } = req.body;

  if (!image_id || !content || !content.trim()) {
    return res.render('image-share/message', { user, config, message: '评论内容不能为空', type: 'error' });
  }

  const image = queryOne(db, 'SELECT id FROM images WHERE id = ?', [parseInt(image_id)]);
  if (!image) {
    return res.render('image-share/message', { user, config, message: '图片不存在', type: 'error' });
  }

  db.run("INSERT INTO image_comments (image_id, user_id, content, status) VALUES (?, ?, ?, 'pending')",
    [parseInt(image_id), user.id, content.trim()]);
  saveDatabase();

  // 管理员待办通知：图片评论待审核
  try {
    const imageMeta = queryOne(db, 'SELECT title FROM images WHERE id = ?', [parseInt(image_id)]);
    notifyAdmins(db, {
      type: 'admin_task',
      title: '新图片评论待审核',
      content: '用户「' + user.username + '」评论了图片《' + ((imageMeta && imageMeta.title) || ('#' + image_id)) +
        '》，等待审核。',
      targetType: 'admin_image_comments',
      emailOnceKey: 'pending_image_comment',
      emailOnceWindowMs: 5 * 60 * 1000,
      emailDetails: [
        { label: '图片', value: (imageMeta && imageMeta.title) || ('#' + image_id) },
        { label: '评论用户', value: user.username },
        { label: '评论内容', value: content.trim() }
      ],
      emailActionPath: '/admin/image-share',
      emailActionText: '前往审核'
    });
  } catch (notifyErr) {
    console.error('[image-share] 待审评论通知失败:', notifyErr.message);
  }

  res.render('image-share/message', {
    user, config,
    message: '评论发表成功，等待管理员审核',
    type: 'success',
    redirect: '/image-share/image?id=' + image_id
  });
});

// 删除评论（仅评论作者或持有评论管理权限者可删除）
router.post('/comment/delete', hasFrontendPermission('images.detail.access'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const config = getImageConfigs(db);
  const commentId = parseInt(req.body.id);
  const imageId = parseInt(req.body.image_id);

  if (!commentId) {
    return res.redirect('/image-share');
  }

  const comment = queryOne(db, 'SELECT * FROM image_comments WHERE id = ?', [commentId]);
  if (!comment) {
    return res.render('image-share/message', { user, config, message: '评论不存在', type: 'error' });
  }

  const canManageComments = user.role === 'super_admin' || hasPermKey(resolveUserPermKeys(req), 'image-share.comments.manage');
  if (comment.user_id !== user.id && !canManageComments) {
    return res.render('image-share/message', { user, config, message: '无权删除此评论', type: 'error' });
  }

  db.run('DELETE FROM image_comments WHERE id = ?', [commentId]);
  saveDatabase();

  res.redirect('/image-share/image?id=' + (imageId || comment.image_id));
});

// ==================== 图片收藏 API ====================

/**
 * 收藏/取消收藏图片
 */
router.post('/api/image/:id/favorite', hasFrontendPermission('images.detail.access'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const imageId = parseInt(req.params.id);

  // 检查图片是否存在且已公开过审（非作者/管理员不可收藏未过审图片）
  const image = queryOne(db, 'SELECT * FROM images WHERE id = ?', [imageId]);
  if (!image || (image.status !== 1 && image.user_id !== userId)) {
    return res.status(404).json({ success: false, error: '图片不存在' });
  }

  // 检查是否已收藏
  const existing = queryOne(db,
    'SELECT id FROM image_favorites WHERE user_id = ? AND image_id = ?',
    [userId, imageId]
  );

  try {
    if (existing) {
      // 取消收藏
      db.run('DELETE FROM image_favorites WHERE user_id = ? AND image_id = ?', [userId, imageId]);
      res.json({ success: true, data: { favorited: false, message: '已取消收藏' } });
    } else {
      // 添加收藏
      db.run('INSERT INTO image_favorites (user_id, image_id) VALUES (?, ?)', [userId, imageId]);
      res.json({ success: true, data: { favorited: true, message: '已收藏' } });
    }
  } catch (err) {
    res.status(500).json({ success: false, error: `操作失败: ${err.message}` });
  }
});

/**
 * 检查图片收藏状态
 */
router.get('/api/image/:id/favorite/status', hasFrontendPermission('images.detail.access'), (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const imageId = parseInt(req.params.id);

  const existing = queryOne(db,
    'SELECT id FROM image_favorites WHERE user_id = ? AND image_id = ?',
    [userId, imageId]
  );

  const count = queryOne(db,
    'SELECT COUNT(*) as count FROM image_favorites WHERE image_id = ?',
    [imageId]
  );

  res.json({
    success: true,
    data: {
      favorited: Boolean(existing),
      favorite_count: count?.count || 0
    }
  });
});

/**
 * 获取用户收藏列表（过滤无权/私密/未过审图片）
 */
router.get('/api/user/favorites', hasFrontendPermission('image-share.access'), (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const page = parseInt(req.query.page) || 1;
  const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 20, 50));
  const offset = (page - 1) * limit;

  try {
    const visFilter = buildVisibilityFilter(req.session.user);
    const total = queryOne(db,
      `SELECT COUNT(*) as count
       FROM image_favorites f
       JOIN images i ON f.image_id = i.id
       WHERE f.user_id = ? AND i.status = 1 AND ${visFilter.clause}`,
      [userId, ...visFilter.params]
    )?.count || 0;

    const favorites = queryAll(db,
      `SELECT f.id as favorite_id, f.created_at as favorited_at,
              i.id, i.title, i.description, i.url, i.cate_id, i.status, i.created_at,
              ic.name as category_name
       FROM image_favorites f
       JOIN images i ON f.image_id = i.id
       LEFT JOIN image_categories ic ON i.cate_id = ic.id
       WHERE f.user_id = ? AND i.status = 1 AND ${visFilter.clause}
       ORDER BY f.created_at DESC
       LIMIT ? OFFSET ?`,
      [userId, ...visFilter.params, limit, offset]
    );

    res.json({
      success: true,
      data: {
        favorites: favorites || [],
        pagination: { page, limit, total, hasMore: offset + limit < total }
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: `获取收藏列表失败: ${err.message}` });
  }
});

// ==================== 图片批量操作 API ====================

/**
 * 批量审核图片（需 image-share.review）
 */
router.post('/api/admin/images/batch-review', isAuthenticated, hasPermission('image-share.review'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const { image_ids, status } = req.body;

  if (!image_ids || !Array.isArray(image_ids) || image_ids.length === 0) {
    return res.status(400).json({ success: false, error: '请选择要操作的图片' });
  }
  if (image_ids.length > 500) {
    return res.status(400).json({ success: false, error: '单次批量操作最多500条' });
  }
  if (status === undefined || ![0, 1].includes(parseInt(status))) {
    return res.status(400).json({ success: false, error: '无效的审核状态' });
  }

  const { validateIdList } = require('../../../core/http/request-primitives');
  const newStatus = parseInt(status, 10);
  const ids = validateIdList(image_ids);
  if (ids.length === 0) {
    return res.status(400).json({ success: false, error: '无有效的图片 ID' });
  }

  try {
    db.run(
      'UPDATE images SET status = ? WHERE id IN (' + ids.map(() => '?').join(',') + ')',
      [newStatus, ...ids]
    );

    clearUploadDecisionCache();
    addLog(db, userId, `批量审核图片: ${ids.length} 张图片状态变更为 ${newStatus === 1 ? '通过' : '待审核'}`);

    res.json({ success: true, message: `已更新 ${ids.length} 张图片`, data: { affected: ids.length } });
  } catch (err) {
    res.status(500).json({ success: false, error: `批量审核失败: ${err.message}` });
  }
});

/**
 * 批量移动图片分类（需 image-share.edit.all）
 */
router.post('/api/admin/images/batch-move-category', isAuthenticated, hasPermission('image-share.edit.all'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const { image_ids, cate_id } = req.body;

  if (!image_ids || !Array.isArray(image_ids) || image_ids.length === 0) {
    return res.status(400).json({ success: false, error: '请选择要操作的图片' });
  }
  if (image_ids.length > 500) {
    return res.status(400).json({ success: false, error: '单次批量操作最多500条' });
  }
  if (!cate_id) {
    return res.status(400).json({ success: false, error: '请选择目标分类' });
  }

  // 检查分类是否存在
  const category = queryOne(db, 'SELECT id, name FROM image_categories WHERE id = ?', [parseInt(cate_id)]);
  if (!category) {
    return res.status(404).json({ success: false, error: '分类不存在' });
  }

  const { validateIdList } = require('../../../core/http/request-primitives');
  const ids = validateIdList(image_ids);
  if (ids.length === 0) {
    return res.status(400).json({ success: false, error: '无有效的图片 ID' });
  }

  try {
    db.run(
      'UPDATE images SET cate_id = ? WHERE id IN (' + ids.map(() => '?').join(',') + ')',
      [category.id, ...ids]
    );

    addLog(db, userId, `批量移动分类: ${ids.length} 张图片移至「${category.name}」`);

    res.json({ success: true, message: `已移动 ${ids.length} 张图片到「${category.name}」`, data: { affected: ids.length } });
  } catch (err) {
    res.status(500).json({ success: false, error: `批量移动失败: ${err.message}` });
  }
});

/**
 * 批量删除图片（需 image-share.delete.all）
 */
router.post('/api/admin/images/batch-delete', isAuthenticated, hasPermission('image-share.delete.all'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const { image_ids } = req.body;

  if (!image_ids || !Array.isArray(image_ids) || image_ids.length === 0) {
    return res.status(400).json({ success: false, error: '请选择要删除的图片' });
  }
  if (image_ids.length > 500) {
    return res.status(400).json({ success: false, error: '单次批量删除最多500条' });
  }

  const { validateIdList } = require('../../../core/http/request-primitives');
  const { safeUnlinkUnder } = require('../../../core/utils/fs-safe');
  const ids = validateIdList(image_ids);
  if (ids.length === 0) {
    return res.status(400).json({ success: false, error: '无有效的图片 ID' });
  }

  try {
    // 获取图片信息用于删除文件
    const images = queryAll(db,
      'SELECT url FROM images WHERE id IN (' + ids.map(() => '?').join(',') + ')',
      ids
    );

    // 删除数据库记录（外键级联删除关联数据）
    db.run(
      'DELETE FROM images WHERE id IN (' + ids.map(() => '?').join(',') + ')',
      ids
    );
    db.run(
      "DELETE FROM image_shares WHERE source_type = 'image' AND source_id IN (" + ids.map(() => '?').join(',') + ')',
      ids
    );

    // 安全删除物理文件（校验路径前缀防穿越）
    const pathMod = require('path');
    const publicRoot = pathMod.resolve(__dirname, '../../../../public');
    const uploadsRoot = pathMod.resolve(publicRoot, 'uploads');
    for (const img of images || []) {
      if (img.url) {
        safeUnlinkUnder(uploadsRoot, publicRoot, img.url);
      }
    }

    clearUploadDecisionCache();
    addLog(db, userId, `批量删除图片: ${ids.length} 张图片已删除`);

    res.json({ success: true, message: `已删除 ${ids.length} 张图片`, data: { affected: ids.length } });
  } catch (err) {
    res.status(500).json({ success: false, error: `批量删除失败: ${err.message}` });
  }
});

// ==================== 图片标签 API ====================

/**
 * 为图片添加标签
 */
router.post('/api/image/:id/tags', hasFrontendPermission('image-share.edit.own'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const imageId = parseInt(req.params.id);
  const { tags } = req.body;

  if (!tags || !Array.isArray(tags) || tags.length === 0) {
    return res.status(400).json({ success: false, error: '请提供标签列表' });
  }

  // 验证图片所有权或 image-share.edit.all 权限
  const image = queryOne(db, 'SELECT * FROM images WHERE id = ?', [imageId]);
  if (!image) {
    return res.status(404).json({ success: false, error: '图片不存在' });
  }

  const canEditAll = req.session.user.role === 'super_admin' || hasPermKey(resolveUserPermKeys(req), 'image-share.edit.all');
  if (image.user_id !== userId && !canEditAll) {
    return res.status(403).json({ success: false, error: '无权操作' });
  }

  try {
    const { sanitizeStringArray } = require('../../../core/http/request-primitives');
    const addedTags = [];
    for (const tagName of sanitizeStringArray(tags)) {
      const trimmed = tagName.toLowerCase();
      if (!trimmed) continue;

      // 获取或创建标签
      let tag = queryOne(db, 'SELECT id FROM image_tags WHERE name = ?', [trimmed]);
      if (!tag) {
        const result = db.run('INSERT INTO image_tags (name) VALUES (?)', [trimmed]);
        tag = { id: result.lastInsertRowid };
      }

      // 添加关联
      try {
        db.run('INSERT OR IGNORE INTO image_tag_relations (image_id, tag_id) VALUES (?, ?)', [imageId, tag.id]);
        addedTags.push(trimmed);
      } catch (e) { /* 忽略重复 */ }
    }

    res.json({ success: true, data: { tags: addedTags } });
  } catch (err) {
    res.status(500).json({ success: false, error: `添加标签失败: ${err.message}` });
  }
});

/**
 * 获取图片标签
 */
router.get('/api/image/:id/tags', hasFrontendPermission('image-share.access'), (req, res) => {
  const db = req.db;
  const imageId = parseInt(req.params.id);

  const tags = queryAll(db,
    `SELECT t.id, t.name
     FROM image_tags t
     JOIN image_tag_relations r ON t.id = r.tag_id
     WHERE r.image_id = ?
     ORDER BY t.name`,
    [imageId]
  );

  res.json({ success: true, data: tags || [] });
});

/**
 * 删除图片标签
 */
router.delete('/api/image/:id/tags', hasFrontendPermission('image-share.edit.own'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const imageId = parseInt(req.params.id);
  const { tags } = req.body;

  if (!tags || !Array.isArray(tags) || tags.length === 0) {
    return res.status(400).json({ success: false, error: '请提供要删除的标签' });
  }

  const image = queryOne(db, 'SELECT * FROM images WHERE id = ?', [imageId]);
  if (!image) {
    return res.status(404).json({ success: false, error: '图片不存在' });
  }

  const canEditAll = req.session.user.role === 'super_admin' || hasPermKey(resolveUserPermKeys(req), 'image-share.edit.all');
  if (image.user_id !== userId && !canEditAll) {
    return res.status(403).json({ success: false, error: '无权操作' });
  }

  try {
    for (const tagName of tags) {
      const tag = queryOne(db, 'SELECT id FROM image_tags WHERE name = ?', [tagName.trim().toLowerCase()]);
      if (tag) {
        db.run('DELETE FROM image_tag_relations WHERE image_id = ? AND tag_id = ?', [imageId, tag.id]);
      }
    }
    res.json({ success: true, message: '标签已删除' });
  } catch (err) {
    res.status(500).json({ success: false, error: `删除标签失败: ${err.message}` });
  }
});

// ==================== 相似图片搜索 API ====================

/**
 * 基于标签的相似图片搜索（需 image-share.access + 可见性过滤）
 */
router.get('/api/image/:id/similar', hasFrontendPermission('image-share.access'), (req, res) => {
  const db = req.db;
  const imageId = parseInt(req.params.id);
  const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 12, 30));
  const user = req.session.user || null;

  try {
    // 获取当前图片信息
    const image = queryOne(db, 'SELECT * FROM images WHERE id = ?', [imageId]);
    if (!image) {
      return res.status(404).json({ success: false, error: '图片不存在' });
    }

    const visFilter = buildVisibilityFilter(user);

    // 获取当前图片的标签
    const imageTags = queryAll(db,
      `SELECT t.id, t.name
       FROM image_tags t
       JOIN image_tag_relations r ON t.id = r.tag_id
       WHERE r.image_id = ?`,
      [imageId]
    );

    if (!imageTags || imageTags.length === 0) {
      // 没有标签时，返回同分类的可见图片
      const similar = queryAll(db,
        `SELECT i.*, ic.name as category_name,
                (SELECT COUNT(*) FROM image_favorites WHERE image_id = i.id) as favorite_count
         FROM images i
         LEFT JOIN image_categories ic ON i.cate_id = ic.id
         WHERE i.cate_id = ? AND i.id != ? AND i.status = 1 AND ${visFilter.clause}
         ORDER BY i.created_at DESC
         LIMIT ?`,
        [image.cate_id, imageId, ...visFilter.params, limit]
      );
      return res.json({ success: true, data: similar || [], method: 'category' });
    }

    const tagIds = imageTags.map(t => t.id);

    // 基于共同标签数量计算相似度（过滤可见性）
    const similar = queryAll(db,
      `SELECT i.*, ic.name as category_name,
              COUNT(r.tag_id) as common_tags,
              (SELECT COUNT(*) FROM image_favorites WHERE image_id = i.id) as favorite_count
       FROM images i
       JOIN image_tag_relations r ON i.id = r.image_id
       LEFT JOIN image_categories ic ON i.cate_id = ic.id
       WHERE r.tag_id IN (${tagIds.map(() => '?').join(',')})
         AND i.id != ? AND i.status = 1 AND ${visFilter.clause}
       GROUP BY i.id
       ORDER BY common_tags DESC, i.created_at DESC
       LIMIT ?`,
      [...tagIds, imageId, ...visFilter.params, limit]
    );

    res.json({ success: true, data: similar || [], method: 'tags' });
  } catch (err) {
    res.status(500).json({ success: false, error: `搜索相似图片失败: ${err.message}` });
  }
});

/**
 * 搜索图片（按标题、描述、标签；需 image-share.access + 可见性过滤）
 */
router.get('/api/images/search', hasFrontendPermission('image-share.access'), (req, res) => {
  const db = req.db;
  const q = req.query.q || '';
  const page = parseInt(req.query.page) || 1;
  const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 20, 50));
  const offset = (page - 1) * limit;

  if (!q.trim()) {
    return res.status(400).json({ success: false, error: '搜索词不能为空' });
  }

  const searchTerm = `%${q.trim()}%`;
  const visFilter = buildVisibilityFilter(req.session.user || null);

  try {
    const total = queryOne(db,
      `SELECT COUNT(DISTINCT i.id) as count
       FROM images i
       LEFT JOIN image_tag_relations r ON i.id = r.image_id
       LEFT JOIN image_tags t ON r.tag_id = t.id
       WHERE i.status = 1 AND ${visFilter.clause}
         AND (i.title LIKE ? OR i.description LIKE ? OR t.name LIKE ?)`,
      [...visFilter.params, searchTerm, searchTerm, searchTerm]
    )?.count || 0;

    const results = queryAll(db,
      `SELECT DISTINCT i.*, ic.name as category_name,
              (SELECT COUNT(*) FROM image_favorites WHERE image_id = i.id) as favorite_count
       FROM images i
       LEFT JOIN image_categories ic ON i.cate_id = ic.id
       LEFT JOIN image_tag_relations r ON i.id = r.image_id
       LEFT JOIN image_tags t ON r.tag_id = t.id
       WHERE i.status = 1 AND ${visFilter.clause}
         AND (i.title LIKE ? OR i.description LIKE ? OR t.name LIKE ?)
       ORDER BY i.created_at DESC
       LIMIT ? OFFSET ?`,
      [...visFilter.params, searchTerm, searchTerm, searchTerm, limit, offset]
    );

    res.json({
      success: true,
      data: {
        images: results || [],
        pagination: { page, limit, total, hasMore: offset + limit < total },
        query: q
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: `搜索失败: ${err.message}` });
  }
});

module.exports = router;
