/**
 * 图片分享模块路由入口（Web 端）
 * 子路由拆分：
 *   - routes/shared.js      ：上传配置、通知与可见性查询辅助
 *   - routes/user.routes.js ：我的图片、单/批量上传、编辑/删除、下载、个人资料与认证跳转
 *   - routes/api.routes.js  ：评论、收藏、批量操作、标签与相似搜索 API
 */
const express = require('express');
const { queryAll, queryOne } = require('../../core/db/database');
const { hasFrontendPermission, resolveUserPermKeys, hasPermKey } = require('../../core/security/auth');
const { getImageConfigs } = require('../../core/utils/settings');
const { canAccessCategory, buildVisibilityFilter } = require('./routes/shared');
const userRoutes = require('./routes/user.routes');
const apiRoutes = require('./routes/api.routes');
const router = express.Router();

// 图片分享站所有页面自带完整 HTML（views/image-share/header.ejs），统一独立渲染，不套主站布局。
// express-ejs-layouts 只认 render 选项里的 layout:false（res.locals.layout=false 会被 || 跳过），故在此注入。
router.use((req, res, next) => {
  const render = res.render.bind(res);
  res.render = function (view, opts, cb) {
    const isFn = typeof opts === 'function';
    const fn = isFn ? opts : cb;
    const base = isFn ? {} : (opts || {});
    const options = base.layout === undefined ? Object.assign({}, base, { layout: false }) : base;
    render(view, options, fn);
  };
  next();
});

// ============ 前端页面 ============

// 首页
router.get('/', hasFrontendPermission('image-share.access'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const config = getImageConfigs(db);

  const stats = {};
  const imgCount = queryOne(db, 'SELECT COUNT(*) as count FROM images WHERE status = 1');
  stats.images = imgCount ? imgCount.count : 0;
  const cateCount = queryOne(db, 'SELECT COUNT(*) as count FROM image_categories WHERE status = 1');
  stats.categories = cateCount ? cateCount.count : 0;

  let hotImages = [];
  let categories = [];

  const visFilter = buildVisibilityFilter(user);
  if (user) {
    hotImages = queryAll(db, `
      SELECT i.*, u.nickname, c.name as cate_name
      FROM images i
      LEFT JOIN users u ON i.user_id = u.id
      LEFT JOIN image_categories c ON i.cate_id = c.id
      WHERE i.status = 1 AND ${visFilter.clause}
      ORDER BY i.created_at DESC LIMIT 12
    `, visFilter.params);
    categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');
  } else {
    const guestCates = queryAll(db, 'SELECT id FROM image_categories WHERE is_guest = 1 AND status = 1');
    const guestIds = guestCates.map(c => c.id);
    const idsStr = guestIds.length > 0 ? guestIds.join(',') : '0';
    hotImages = queryAll(db, `
      SELECT i.*, u.nickname, c.name as cate_name
      FROM images i
      LEFT JOIN users u ON i.user_id = u.id
      LEFT JOIN image_categories c ON i.cate_id = c.id
      WHERE i.status = 1 AND i.cate_id IN (${idsStr}) AND ${visFilter.clause}
      ORDER BY i.created_at DESC LIMIT 12
    `, visFilter.params);
    categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 AND is_guest = 1 ORDER BY sort ASC');
  }

  res.render('image-share/index', {
    user: user,
    config: config,
    stats: stats,
    hotImages: hotImages,
    categories: categories
  });
});

// 分类详情
router.get('/category', hasFrontendPermission('image-share.access'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const cateId = parseInt(req.query.id);
  const config = getImageConfigs(db);

  if (!cateId) {
    return res.redirect('/image-share');
  }

  const category = queryOne(db, 'SELECT * FROM image_categories WHERE id = ? AND status = 1', [cateId]);
  if (!category) {
    return res.render('image-share/message', { user, config, message: '分类不存在', type: 'error' });
  }

  if (!canAccessCategory(db, cateId, user)) {
    return res.render('image-share/message', { user, config, message: '您无权访问此分类', type: 'error' });
  }

  var visFilter = buildVisibilityFilter(user);
  var queryParams = [cateId].concat(visFilter.params);
  const images = queryAll(db, `
    SELECT i.*, u.nickname, c.name as cate_name
    FROM images i
    LEFT JOIN users u ON i.user_id = u.id
    LEFT JOIN image_categories c ON i.cate_id = c.id
    WHERE i.status = 1 AND i.cate_id = ? AND ${visFilter.clause}
    ORDER BY i.created_at DESC
  `, queryParams);

  res.render('image-share/category', {
    user: user,
    config: config,
    category: category,
    images: images
  });
});

// 图片详情
router.get('/image', hasFrontendPermission('images.detail.access'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const imageId = parseInt(req.query.id);
  const config = getImageConfigs(db);

  if (!imageId) {
    return res.redirect('/image-share');
  }

  const image = queryOne(db, `
    SELECT i.*, u.nickname, c.name as cate_name, c.is_guest as cate_is_guest
    FROM images i 
    LEFT JOIN users u ON i.user_id = u.id 
    LEFT JOIN image_categories c ON i.cate_id = c.id 
    WHERE i.id = ?
  `, [imageId]);

  if (!image) {
    return res.render('image-share/message', { user, config, message: '图片不存在', type: 'error' });
  }

  const userPerms = resolveUserPermKeys(req);
  const isSuper = Boolean(user && user.role === 'super_admin');
  const canReview = Boolean(user && (isSuper || hasPermKey(userPerms, 'image-share.review')));
  const canManageComments = Boolean(user && (isSuper || hasPermKey(userPerms, 'image-share.comments.manage')));

  if (image.status !== 1 && (!user || (!canReview && user.id !== image.user_id))) {
    return res.render('image-share/message', { user, config, message: '图片未通过审核或不存在', type: 'error' });
  }

  // 可见性检查：无审核全权者访问非公开图片时校验权限与指定可见名单
  if (image.status === 1) {
    var canView = false;
    var vis = image.visibility || 'public';
    if (vis === 'public' || vis === '' || vis === null) {
      canView = user ? true : image.cate_is_guest === 1;
    } else if (user) {
      if (canReview || user.id === image.user_id) {
        canView = true;
      } else if (vis === 'selected') {
        try {
          var allowedIds = JSON.parse(image.allowed_user_ids || '[]');
          if (allowedIds.indexOf(user.id) !== -1) {
            canView = true;
          }
        } catch (e) { /* ignore */ }
      }
    }
    if (!canView) {
      return res.render('image-share/message', { user, config, message: '图片不存在或您无权查看', type: 'error' });
    }
  }

  // 功能2：获取该图片的已审核评论
  const comments = queryAll(db, `
    SELECT ic.*, u.nickname, u.avatar
    FROM image_comments ic
    LEFT JOIN users u ON ic.user_id = u.id
    WHERE ic.image_id = ? AND ic.status = 'approved'
    ORDER BY ic.created_at DESC
  `, [imageId]);

  // 功能2：获取待审核评论数量（仅图片作者或有评论管理权限者可见）
  let pendingCommentCount = 0;
  if (user && (user.id === image.user_id || canManageComments)) {
    const pendingRes = queryOne(db, "SELECT COUNT(*) as count FROM image_comments WHERE image_id = ? AND status = 'pending'", [imageId]);
    pendingCommentCount = pendingRes ? pendingRes.count : 0;
  }

  // 分享链接：是否有权限创建（创建接口幂等，已有链接直接复用）
  const canShareLink = Boolean(user) && (isSuper || user.id === image.user_id || hasPermKey(userPerms, 'image-share.manage')) &&
    (isSuper || hasPermKey(userPerms, 'image-share.share'));

  res.render('image-share/image-detail', {
    user: user,
    config: config,
    image: image,
    comments: comments,
    pendingCommentCount: pendingCommentCount,
    canShareLink: canShareLink
  });
});

// 搜索
router.get('/search', hasFrontendPermission('image-share.access'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const keyword = req.query.q || '';
  const config = getImageConfigs(db);

  let images = [];
  if (keyword.trim()) {
    var visFilter = buildVisibilityFilter(user);
    if (user) {
      images = queryAll(db, `
        SELECT i.*, u.nickname, c.name as cate_name
        FROM images i
        LEFT JOIN users u ON i.user_id = u.id
        LEFT JOIN image_categories c ON i.cate_id = c.id
        WHERE i.status = 1 AND (i.title LIKE ? OR i.description LIKE ?) AND ${visFilter.clause}
        ORDER BY i.created_at DESC
      `, [`%${keyword}%`, `%${keyword}%`].concat(visFilter.params));
    } else {
      const guestCates = queryAll(db, 'SELECT id FROM image_categories WHERE is_guest = 1 AND status = 1');
      const guestIds = guestCates.map(c => c.id);
      const idsStr = guestIds.length > 0 ? guestIds.join(',') : '0';
      images = queryAll(db, `
        SELECT i.*, u.nickname, c.name as cate_name
        FROM images i
        LEFT JOIN users u ON i.user_id = u.id
        LEFT JOIN image_categories c ON i.cate_id = c.id
        WHERE i.status = 1 AND i.cate_id IN (${idsStr}) AND (i.title LIKE ? OR i.description LIKE ?) AND ${visFilter.clause}
        ORDER BY i.created_at DESC
      `, [`%${keyword}%`, `%${keyword}%`].concat(visFilter.params));
    }
  }

  res.render('image-share/search', {
    user: user,
    config: config,
    images: images,
    keyword: keyword
  });
});


router.use(userRoutes);
router.use(apiRoutes);

module.exports = router;
