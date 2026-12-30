/**
 * 图片分享模块：用户上传、管理、下载、个人资料与认证跳转子路由
 */
const express = require('express');
const path = require('path');
const fs = require('fs');
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');
const { logActivity } = require('../../../core/infra/activity');
const { isAuthenticated, hasFrontendPermission, resolveUserPermKeys, hasPermKey, validatePassword } = require('../../../core/security/auth');
const { clearUploadDecisionCache } = require('../../../core/security/upload-protect');
const { doubleSubmitCookie } = require('../../../core/security/security');
const { validateMagicBytes } = require('../../../core/utils/file-validator');
const { getImageConfigs } = require('../../../core/utils/settings');
const { isUnsafeUserText } = require('../../../core/utils/html-sanitizer');
const { imageUpload, imageUploadMultiple, notifyPendingImages } = require('./shared');
const router = express.Router();

// ============ 用户功能 ============

// 用户首页（我的图片）
router.get('/user', isAuthenticated, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const config = getImageConfigs(db);

  const myImages = queryAll(db, `
    SELECT i.*, c.name as cate_name, s.share_token, s.status as share_status
    FROM images i 
    LEFT JOIN image_categories c ON i.cate_id = c.id 
    LEFT JOIN image_shares s ON s.source_type = 'image' AND s.source_id = i.id
    WHERE i.user_id = ?
    ORDER BY i.created_at DESC
  `, [user.id]);

  const userPerms = resolveUserPermKeys(req);
  const canShareLink = user.role === 'super_admin' || hasPermKey(userPerms, 'image-share.share');

  res.render('image-share/user/index', {
    user: user,
    config: config,
    myImages: myImages,
    canShareLink: canShareLink
  });
});

// 上传图片页面
router.get('/user/upload', hasFrontendPermission('image-share.upload'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const config = getImageConfigs(db);
  const categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');

  res.render('image-share/user/upload', {
    user: user,
    config: config,
    categories: categories
  });
});

// 处理上传
router.post('/user/upload', hasFrontendPermission('image-share.upload'), (req, res) => {
  imageUpload.single('image')(req, res, function (err) {
    if (err) {
      const db = req.db;
      const user = req.session.user;
      const config = getImageConfigs(db);
      const categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');
      let errMsg = '文件上传失败';
      if (err.code === 'LIMIT_FILE_SIZE') {
        errMsg = '文件大小超出限制（最大15MB）';
      } else if (err.message) {
        errMsg = err.message;
      }
      return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).render('image-share/user/upload', {
        user, config, categories,
        error: errMsg
      });
    }

    // CSRF 校验：原生 multipart 表单通过 _csrf 隐藏域提交令牌，须在 multer 解析后校验。
    // doubleSubmitCookie 为同步中间件：失败时已直接渲染 403 错误页，这里清理落盘文件后返回。
    let csrfPassed = false;
    doubleSubmitCookie(req, res, () => { csrfPassed = true; });
    if (!csrfPassed) {
      try { if (req.file) fs.unlinkSync(req.file.path); } catch (e) { /* ignore */ }
      return;
    }

    const db = req.db;
    const user = req.session.user;
    const config = getImageConfigs(db);

    if (!req.file) {
      const categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');
      return res.render('image-share/user/upload', {
        user, config, categories,
        error: '请选择要上传的图片'
      });
    }

    var uploadFilePath = req.file.path;

    if (fs.existsSync(uploadFilePath)) {
      const stat = fs.statSync(uploadFilePath);
      if (stat.size !== req.file.size) {
        console.error(`[image-share] 文件完整性校验失败: multer报告=${req.file.size}B, 实际=${stat.size}B, 文件=${req.file.filename}`);
        try { fs.unlinkSync(uploadFilePath); } catch (e) { /* ignore */ }
        const categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');
        return res.render('image-share/user/upload', {
          user, config, categories,
          error: '文件上传不完整，请重新上传'
        });
      }
      if (stat.size === 0) {
        console.error(`[image-share] 文件大小为0: ${req.file.filename}`);
        try { fs.unlinkSync(uploadFilePath); } catch (e) { /* ignore */ }
        const categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');
        return res.render('image-share/user/upload', {
          user, config, categories,
          error: '文件上传失败（文件为空），请重新上传'
        });
      }
    } else {
      const categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');
      return res.render('image-share/user/upload', {
        user, config, categories,
        error: '文件上传失败，文件未保存成功'
      });
    }

    try {
      var fileBuffer = fs.readFileSync(uploadFilePath);
      let isValid = validateMagicBytes(fileBuffer, req.file.mimetype);

      if (!isValid) {
        if (req.file.mimetype === 'image/jpeg' || req.file.mimetype === 'image/jpg') {
          isValid = validateMagicBytes(fileBuffer, 'image/jpeg') || validateMagicBytes(fileBuffer, 'image/jpg');
        }
      }

      if (!isValid) {
        try {
          fs.unlinkSync(uploadFilePath);
        } catch (e) { /* ignore */ }
        const categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');
        return res.render('image-share/user/upload', {
          user, config, categories,
          error: '文件内容与声明类型不符，已拒绝上传'
        });
      }
    } catch (validationErr) {
      try {
        fs.unlinkSync(uploadFilePath);
      } catch (e) { /* ignore */ }
      const categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');
      return res.render('image-share/user/upload', {
        user, config, categories,
        error: '文件验证失败，请重试'
      });
    }

    const title = req.body.title || '';
    const description = req.body.description || '';
    const cateId = parseInt(req.body.cate_id);

    if (!title || !cateId) {
      const categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');
      return res.render('image-share/user/upload', {
        user, config, categories,
        error: '请填写图片标题并选择分类'
      });
    }

    const reviewEnabled = config.review_enabled === '1';
    let status = reviewEnabled ? 0 : 1;
    if (status === 0) {
      const userInfo = queryOne(db, 'SELECT image_no_review FROM users WHERE id = ?', [user.id]);
      if (userInfo && userInfo.image_no_review === 1) {
        status = 1;
      }
    }
    const url = '/uploads/images/' + req.file.filename;

    db.run('INSERT INTO images (title, description, url, cate_id, user_id, status) VALUES (?, ?, ?, ?, ?, ?)',
      [title, description, url, cateId, user.id, status]);
    saveDatabase();

    if (status === 0) notifyPendingImages(db, user, title, 1);

    const message = status === 1 ? '上传成功' : '上传成功，等待管理员审核';
    res.render('image-share/message', {
      user, config,
      message: message,
      type: 'success',
      redirect: '/image-share/user'
    });
  });
});

// ============ 批量上传功能 ============

// 批量上传页面
router.get('/user/upload-batch', hasFrontendPermission('image-share.upload'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const config = getImageConfigs(db);
  const categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');

  res.render('image-share/user/upload-batch', {
    user: user,
    config: config,
    categories: categories
  });
});

// 处理批量上传
router.post('/user/upload-batch', hasFrontendPermission('image-share.upload'), (req, res) => {
  imageUploadMultiple.array('images', 30)(req, res, function (err) {
    if (err) {
      const db = req.db;
      const user = req.session.user;
      const config = getImageConfigs(db);
      const categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');
      let errMsg = '文件上传失败';
      if (err.code === 'LIMIT_FILE_SIZE') {
        errMsg = '文件大小超出限制（每张最大15MB）';
      } else if (err.code === 'LIMIT_FILE_COUNT') {
        errMsg = '上传文件数量超出限制（最多30张）';
      } else if (err.message) {
        errMsg = err.message;
      }
      return res.status(400).render('image-share/user/upload-batch', {
        user, config, categories,
        error: errMsg
      });
    }

    // CSRF 校验：原生 multipart 表单通过 _csrf 隐藏域提交令牌，须在 multer 解析后校验。
    // doubleSubmitCookie 为同步中间件：失败时已直接渲染 403 错误页，这里清理落盘文件后返回。
    let csrfPassed = false;
    doubleSubmitCookie(req, res, () => { csrfPassed = true; });
    if (!csrfPassed) {
      for (const file of (req.files || [])) {
        try { fs.unlinkSync(file.path); } catch (e) { /* ignore */ }
      }
      return;
    }

    const db = req.db;
    const user = req.session.user;
    const config = getImageConfigs(db);

    if (!req.files || req.files.length === 0) {
      const categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');
      return res.render('image-share/user/upload-batch', {
        user, config, categories,
        error: '请选择要上传的图片（最多30张）'
      });
    }

    const title = req.body.title || '';
    const description = req.body.description || '';
    const cateId = parseInt(req.body.cate_id);

    if (!title || !cateId) {
      for (const file of req.files) {
        try {
          fs.unlinkSync(file.path);
        } catch (e) { /* ignore */ }
      }
      const categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');
      return res.render('image-share/user/upload-batch', {
        user, config, categories,
        error: '请填写图片标题并选择分类'
      });
    }

    const reviewEnabled = config.review_enabled === '1';
    let status = reviewEnabled ? 0 : 1;
    if (status === 0) {
      const userInfo = queryOne(db, 'SELECT image_no_review FROM users WHERE id = ?', [user.id]);
      if (userInfo && userInfo.image_no_review === 1) {
        status = 1;
      }
    }

    const uploadedImages = [];
    const errors = [];

    for (let i = 0; i < req.files.length; i++) {
      const file = req.files[i];
      try {
        if (!fs.existsSync(file.path)) {
          errors.push(`第${i + 1}张图片：文件未保存成功`);
          continue;
        }
        const fileStat = fs.statSync(file.path);
        if (fileStat.size !== file.size) {
          console.error(`[image-share] 批量上传完整性校验失败: multer报告=${file.size}B, 实际=${fileStat.size}B, 文件=${file.filename}`);
          try { fs.unlinkSync(file.path); } catch (e) { /* ignore */ }
          errors.push(`第${i + 1}张图片：文件上传不完整`);
          continue;
        }
        if (fileStat.size === 0) {
          try { fs.unlinkSync(file.path); } catch (e) { /* ignore */ }
          errors.push(`第${i + 1}张图片：文件为空`);
          continue;
        }

        var fileBuffer = fs.readFileSync(file.path);
        let isValid = validateMagicBytes(fileBuffer, file.mimetype);

        if (!isValid && (file.mimetype === 'image/jpeg' || file.mimetype === 'image/jpg')) {
          isValid = validateMagicBytes(fileBuffer, 'image/jpeg') || validateMagicBytes(fileBuffer, 'image/jpg');
        }

        if (!isValid) {
          try {
            fs.unlinkSync(file.path);
          } catch (e) { /* ignore */ }
          errors.push(`第${i + 1}张图片：文件内容与声明类型不符`);
          continue;
        }

        const url = '/uploads/images/' + file.filename;
        db.run('INSERT INTO images (title, description, url, cate_id, user_id, status) VALUES (?, ?, ?, ?, ?, ?)',
          [title + ' (' + (i + 1) + ')', description, url, cateId, user.id, status]);
        uploadedImages.push({
          filename: file.filename,
          title: title + ' (' + (i + 1) + ')'
        });
      } catch (err) {
        errors.push(`第${i + 1}张图片：处理失败 - ${err.message}`);
        try {
          fs.unlinkSync(file.path);
        } catch (e) { /* ignore */ }
      }
    }

    saveDatabase();

    if (status === 0 && uploadedImages.length > 0) {
      notifyPendingImages(db, user, title, uploadedImages.length);
    }

    let message = '';
    if (uploadedImages.length > 0) {
      message = `成功上传 ${uploadedImages.length} 张图片`;
      if (status === 0) {
        message += '，等待管理员审核';
      }
    }

    res.render('image-share/message', {
      user, config,
      message: message + (errors.length > 0 ? '<br>失败：' + errors.join('<br>') : ''),
      type: errors.length === uploadedImages.length ? 'error' : 'success',
      redirect: '/image-share/user'
    });
  });
});

// 编辑图片页面
router.get('/user/edit', hasFrontendPermission('image-share.edit.own'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const config = getImageConfigs(db);
  const imageId = parseInt(req.query.id);

  if (!imageId) {
    return res.redirect('/image-share/user');
  }

  const image = queryOne(db, 'SELECT * FROM images WHERE id = ? AND user_id = ?', [imageId, user.id]);
  if (!image) {
    return res.render('image-share/message', { user, config, message: '图片不存在', type: 'error' });
  }

  const categories = queryAll(db, 'SELECT * FROM image_categories WHERE status = 1 ORDER BY sort ASC');

  res.render('image-share/user/edit', {
    user: user,
    config: config,
    image: image,
    categories: categories
  });
});

// 处理编辑
router.post('/user/edit', hasFrontendPermission('image-share.edit.own'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const config = getImageConfigs(db);
  const { id, title, description, cate_id } = req.body;

  if (!id || !title || !cate_id) {
    return res.render('image-share/message', { user, config, message: '参数不完整', type: 'error' });
  }

  const image = queryOne(db, 'SELECT * FROM images WHERE id = ? AND user_id = ?', [id, user.id]);
  if (!image) {
    return res.render('image-share/message', { user, config, message: '图片不存在', type: 'error' });
  }

  db.run('UPDATE images SET title = ?, description = ?, cate_id = ? WHERE id = ?',
    [title, description || '', parseInt(cate_id), id]);
  saveDatabase();

  res.render('image-share/message', {
    user, config,
    message: '修改成功',
    type: 'success',
    redirect: '/image-share/user'
  });
});

// 删除图片
router.post('/user/delete', hasFrontendPermission('image-share.delete.own'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const config = getImageConfigs(db);
  const imageId = parseInt(req.body.id);

  if (!imageId) {
    return res.redirect('/image-share/user');
  }

  const image = queryOne(db, 'SELECT * FROM images WHERE id = ? AND user_id = ?', [imageId, user.id]);
  if (!image) {
    return res.render('image-share/message', { user, config, message: '图片不存在', type: 'error' });
  }

  // 删除文件（限定在 uploads 目录内，防路径穿越）
  const uploadsRoot = path.resolve(__dirname, '../../../../public/uploads');
  const filePath = path.resolve(path.join(__dirname, '../../../../public', String(image.url || '')));
  if (filePath.startsWith(uploadsRoot + path.sep) && fs.existsSync(filePath)) {
    try { fs.unlinkSync(filePath); } catch (e) { /* ignore */ }
  }

  db.run('DELETE FROM images WHERE id = ?', [imageId]);
  db.run("DELETE FROM image_shares WHERE source_type = 'image' AND source_id = ?", [imageId]);
  saveDatabase();
  clearUploadDecisionCache();

  res.redirect('/image-share/user');
});

// ============ 功能3：图片下载（需登录，且校验审核状态与可见性） ============

router.get('/download', hasFrontendPermission('images.detail.access'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const imageId = parseInt(req.query.id);
  if (!imageId) {
    return res.redirect('/image-share');
  }

  const image = queryOne(db, 'SELECT * FROM images WHERE id = ?', [imageId]);
  if (!image) {
    return res.render('image-share/message', { user, config: getImageConfigs(db), message: '图片不存在', type: 'error' });
  }

  const dlPerms = resolveUserPermKeys(req);
  const canReview = user.role === 'super_admin' || hasPermKey(dlPerms, 'image-share.review');

  // 审核状态校验：未通过审核的图片仅作者/审图员可下载
  if (image.status !== 1 && (!canReview && user.id !== image.user_id)) {
    return res.render('image-share/message', { user, config: getImageConfigs(db), message: '图片未通过审核或不存在', type: 'error' });
  }

  // 可见性校验（与详情页一致）
  if (image.status === 1) {
    var canView = false;
    var vis = image.visibility || 'public';
    if (vis === 'public' || vis === '' || vis === null) {
      canView = true;
    } else if (canReview || user.id === image.user_id) {
      canView = true;
    } else if (vis === 'selected') {
      try {
        var allowedIds = JSON.parse(image.allowed_user_ids || '[]');
        if (allowedIds.indexOf(user.id) !== -1) canView = true;
      } catch (e) { /* ignore */ }
    }
    if (!canView) {
      return res.render('image-share/message', { user, config: getImageConfigs(db), message: '您无权下载此图片', type: 'error' });
    }
  }

  // 增加下载次数
  db.run('UPDATE images SET download_count = download_count + 1 WHERE id = ?', [imageId]);
  saveDatabase();

  const uploadsRoot = path.resolve(__dirname, '../../../../public/uploads');
  const filePath = path.resolve(path.join(__dirname, '../../../../public', String(image.url || '')));
  if (filePath.startsWith(uploadsRoot + path.sep) && fs.existsSync(filePath)) {
    const fileName = (String(image.title || 'image').replace(/[\r\n\0]/g, '').slice(0, 200)) + path.extname(image.url);
    res.download(filePath, fileName);
  } else {
    res.render('image-share/message', { user, config: getImageConfigs(db), message: '图片文件不存在', type: 'error' });
  }
});

// ============ 用户资料 ============

// 个人资料
router.get('/user/profile', isAuthenticated, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const config = getImageConfigs(db);

  const userInfo = queryOne(db, 'SELECT * FROM users WHERE id = ?', [user.id]);

  res.render('image-share/user/profile', {
    user: user,
    config: config,
    userInfo: userInfo
  });
});

// 更新资料
router.post('/user/profile', isAuthenticated, doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const config = getImageConfigs(db);

  const { nickname, email, current_password, new_password } = req.body;

  if (nickname) {
    const trimmedNickname = String(nickname).trim();
    if (trimmedNickname.length > 30) {
      return res.status(400).render('image-share/message', { user, config, message: '昵称不能超过30个字符', type: 'error' });
    }
    if (isUnsafeUserText(trimmedNickname)) {
      return res.status(400).render('image-share/message', { user, config, message: '昵称不能包含特殊字符', type: 'error' });
    }
    db.run('UPDATE users SET nickname = ? WHERE id = ?', [trimmedNickname, user.id]);
    if (req.session.user) req.session.user.nickname = trimmedNickname;
  }
  if (email) {
    // 检查邮箱是否被其他用户使用
    const existing = queryOne(db, 'SELECT id FROM users WHERE email = ? AND id != ?', [email, user.id]);
    if (existing) {
      return res.render('image-share/message', { user, config, message: '该邮箱已被其他用户使用', type: 'error' });
    }
    db.run('UPDATE users SET email = ? WHERE id = ?', [email, user.id]);
  }
  if (new_password) {
    const userInfo = queryOne(db, 'SELECT password FROM users WHERE id = ?', [user.id]);
    const bcrypt = require('bcryptjs');

    // P0-3 口令策略统一：个人资料改密同样执行强口令校验
    const pwdCheck = validatePassword(new_password);
    if (!pwdCheck.ok) {
      return res.render('image-share/message', { user, config, message: pwdCheck.reason, type: 'error' });
    }

    // 验证当前密码
    let passwordOk = false;
    if (userInfo) {
      if (bcrypt.compareSync(current_password, userInfo.password)) {
        passwordOk = true;
      } else if (require('crypto').createHash('sha256').update(current_password).digest('hex') === userInfo.password) {
        passwordOk = true;
      }
    }

    if (!passwordOk) {
      return res.render('image-share/message', { user, config, message: '当前密码错误', type: 'error' });
    }

    const hashedPassword = bcrypt.hashSync(new_password, 10);
    db.run('UPDATE users SET password = ? WHERE id = ?', [hashedPassword, user.id]);
  }

  saveDatabase();

  res.render('image-share/message', {
    user, config,
    message: '资料更新成功',
    type: 'success',
    redirect: '/image-share/user/profile'
  });
});

// ============ 前端用户认证（统一认证页面） ============

// 登录页面 - 重定向到统一认证页面
router.get('/login', (req, res) => {
  res.redirect('/auth/image-share/login');
});

// 处理登录 - 重定向到统一认证页面（307保留POST方法）
router.post('/login', doubleSubmitCookie, (req, res) => {
  // 无权限直接渲染message，不进行POST重定向
  const db = req.db;
  const user = req.session.user;
  const config = getImageConfigs(db);
  res.status(403).render('image-share/message', {
    user, config,
    message: '请通过统一认证页面登录',
    type: 'error',
    redirect: '/auth/image-share/login'
  });
});

// 注册页面 - 重定向到统一认证页面
router.get('/register', (req, res) => {
  res.redirect('/auth/image-share/register');
});

// 处理注册 - 直接渲染提示页面，不进行POST重定向
router.post('/register', doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const config = getImageConfigs(db);
  res.status(403).render('image-share/message', {
    user, config,
    message: '请通过统一认证页面注册',
    type: 'error',
    redirect: '/auth/image-share/register'
  });
});

// 退出登录（POST + CSRF：GET 登出可被跨站请求触发会话销毁）
router.post('/logout', doubleSubmitCookie, (req, res) => {
  try {
    if (req.session.user && req.db) {
      logActivity(req.db, {
        user_id: req.session.user.id,
        username: req.session.user.username,
        action: 'logout',
        target_type: 'auth',
        target_title: '图片分享',
        detail: `用户 ${req.session.user.username} 从图片分享站登出`,
        ip: req.ip
      });
    }
  } catch (err) {
    console.error('[image-share] logActivity 错误:', err.message);
  }
  req.session.destroy();
  res.redirect('/image-share');
});


module.exports = router;
