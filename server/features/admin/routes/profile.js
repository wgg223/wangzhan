/**
 * 管理员账户设置路由（后台个人中心）
 * 能力：
 *   GET  /admin/profile              —— 资料页（用户名/邮箱/密码/头像/简介）
 *   POST /admin/profile/update       —— 更新用户名与邮箱（用户名查重）
 *   POST /admin/profile/password     —— 修改密码（验证当前密码，新密码≥6位）
 *   POST /admin/profile/avatar       —— 上传头像（2MB 上限，MIME 白名单）
 *   POST /admin/profile/bio          —— 更新个人简介（≤200字）
 * 说明：与前台 /account 功能重叠但独立实现；头像上传用 multer 白名单过滤。
 */

const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { isAuthenticated, canAccessAdmin, validatePassword } = require('../../../core/security/auth');
const { saveDatabase, queryOne } = require('../../../core/db/database');
const { validateMagicBytes } = require('../../../core/utils/file-validator');
const { isUnsafeUserText } = require('../../../core/utils/html-sanitizer');
const logger = require('../../../core/utils/logger');

// 头像上传配置：保存到 public/uploads/avatars，文件名=用户ID+时间戳+随机数
// 安全：扩展名由 MIME 白名单映射决定，绝不取用户原始文件名（防 .html/.svg 落盘造成存储型 XSS）
const AVATAR_EXT_BY_MIME = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp'
};
const avatarStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadDir = path.join(__dirname, '../../../../public/uploads/avatars');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const ext = AVATAR_EXT_BY_MIME[file.mimetype] || '.jpg';
    cb(null, 'avatar-' + req.session.user.id + '-' + uniqueSuffix + ext);
  }
});

// 头像上传限制：2MB；MIME 白名单
const avatarUpload = multer({
  storage: avatarStorage,
  limits: { fileSize: 2 * 1024 * 1024 }, // 2MB
  fileFilter: function (req, file, cb) {
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp'];
    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('只支持 JPG、PNG、GIF、WebP 格式的图片'));
    }
  }
});

// ============ 账户设置 ============

// 资料页（只读安全字段，不含密码/密钥）
router.get('/profile', isAuthenticated, canAccessAdmin, (req, res) => {
  const db = req.db;
  const userData = queryOne(db, 'SELECT id, username, email, role, status, created_at FROM users WHERE id = ?', [req.session.user.id]);

  res.render('admin/profile', {
    user: req.session.user,
    settings: res.locals.settings || {},
    userData: userData,
    success: req.query.success === '1',
    error: req.query.error || null
  });
});

// 更新用户名与邮箱（用户名唯一性校验，排除自己）
router.post('/profile/update', isAuthenticated, (req, res) => {
  const db = req.db;
  const { username, email } = req.body;
  const userId = req.session.user.id;

  logger.debug('[profile/update] 开始更新用户资料', { userId, newUsername: username, newEmail: email, currentUsername: req.session.user.username });

  if (!username || username.length < 3) {
    logger.warn('[profile/update] 用户名太短', { username });
    return res.redirect('/admin/profile?error=用户名至少3个字符');
  }

  // 与 API 版对齐：用户名会被拼入 innerHTML 渲染，拒绝危险字符（防存储型 XSS）
  if (isUnsafeUserText(username)) {
    return res.redirect('/admin/profile?error=' + encodeURIComponent('用户名不能包含 < > " \' 等特殊字符'));
  }

  const existingUser = queryOne(db, 'SELECT id FROM users WHERE username = ? AND id != ?', [username, userId]);
  if (existingUser) {
    logger.warn('[profile/update] 用户名已被使用', { username, existingUserId: existingUser.id });
    return res.redirect('/admin/profile?error=用户名已被使用');
  }

  db.run('UPDATE users SET username = ?, email = ? WHERE id = ?', [username, email || '', userId]);
  saveDatabase();
  logger.debug('[profile/update] 数据库更新完成', { userId, newUsername: username, newEmail: email || '' });

  // 同步更新 session 中的用户信息
  req.session.user.username = username;
  req.session.user.email = email || '';

  req.session.save(function(err) {
    if (err) {
      logger.error('[profile/update] 会话保存失败', err);
      return res.redirect('/admin/profile?error=会话更新失败，请重新登录');
    }
    logger.debug('[profile/update] 用户资料更新成功，会话已保存', { username, email });
    res.redirect('/admin/profile?success=1');
  });
});

// 修改密码（验证当前密码）
router.post('/profile/password', isAuthenticated, (req, res) => {
  const db = req.db;
  const { current_password, new_password, confirm_password } = req.body;
  const userId = req.session.user.id;

  if (!current_password || !new_password || !confirm_password) {
    return res.redirect('/admin/profile?error=请填写所有密码字段');
  }

  // P0-3 口令策略统一：后台个人中心改密执行与注册一致的强口令校验（≥10位 + 至少3类字符 + 弱口令黑名单）
  const pwdCheck = validatePassword(new_password);
  if (!pwdCheck.ok) {
    return res.redirect('/admin/profile?error=' + encodeURIComponent(pwdCheck.reason));
  }

  if (new_password !== confirm_password) {
    return res.redirect('/admin/profile?error=两次密码不一致');
  }

  const user = queryOne(db, 'SELECT password FROM users WHERE id = ?', [userId]);
  if (!user || !bcrypt.compareSync(current_password, user.password)) {
    return res.redirect('/admin/profile?error=当前密码错误');
  }

  const hashedPassword = bcrypt.hashSync(new_password, 10);
  db.run('UPDATE users SET password = ? WHERE id = ?', [hashedPassword, userId]);
  saveDatabase();

  res.redirect('/admin/profile?success=1');
});

// 头像上传：写入记录 + 清理旧头像（默认头像不清理）
router.post('/profile/avatar', isAuthenticated, avatarUpload.single('avatar'), (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;

  if (!req.file) {
    return res.status(400).json({ success: false, error: '请选择要上传的图片' });
  }

  // 魔数校验：不信任客户端 MIME，读取文件头确认真实图片格式，不符立即删除
  const filePath = path.join(req.file.destination, req.file.filename);
  let headerBuf;
  try {
    const fd = fs.openSync(filePath, 'r');
    headerBuf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, headerBuf, 0, 16, 0);
    fs.closeSync(fd);
    headerBuf = headerBuf.subarray(0, bytesRead);
  } catch (e) {
    headerBuf = Buffer.alloc(0);
  }
  if (!validateMagicBytes(headerBuf, req.file.mimetype)) {
    try { fs.unlinkSync(filePath); } catch (e) { /* 忽略 */ }
    return res.status(400).json({ success: false, error: '文件内容不是有效的图片格式' });
  }

  const avatarUrl = '/uploads/avatars/' + req.file.filename;

  // 删除旧头像（如果不是默认头像）
  const oldUser = queryOne(db, 'SELECT avatar FROM users WHERE id = ?', [userId]);
  if (oldUser && oldUser.avatar && !oldUser.avatar.includes('default-avatar')) {
    const oldAvatarPath = path.join(__dirname, '../../../../public', oldUser.avatar);
    if (fs.existsSync(oldAvatarPath)) {
      try { fs.unlinkSync(oldAvatarPath); } catch (e) { /* 忽略 */ }
    }
  }

  db.run('UPDATE users SET avatar = ? WHERE id = ?', [avatarUrl, userId]);
  saveDatabase();

  // 更新 session
  req.session.user.avatar = avatarUrl;
  req.session.save(function(err) {
    if (err) {
      logger.error('[profile/avatar] 会话保存失败', err);
      return res.status(500).json({ success: false, error: '上传失败' });
    }
    res.json({ success: true, avatar: avatarUrl });
  });
});

// 更新个人简介（≤200字）
router.post('/profile/bio', isAuthenticated, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const { bio } = req.body;

  if (bio && bio.length > 200) {
    return res.status(400).json({ success: false, error: '简介不能超过200字' });
  }

  db.run('UPDATE users SET bio = ? WHERE id = ?', [bio || '', userId]);
  saveDatabase();

  res.json({ success: true });
});

module.exports = router;
