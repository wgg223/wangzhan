/**
 * 图片分享模块共享上传配置与查询辅助
 */
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { queryOne, saveDatabase } = require('../../../core/db/database');
const { notifyAdmins } = require('../../../core/infra/notify');
const { addImageLog } = require('../image-utils');

// 上传配置
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadDir = path.join(__dirname, '../../../../public/uploads/images');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    // 按 mimetype 生成安全扩展名，忽略原始文件名（防止 html 等可执行文件落盘）
    cb(null, 'img-' + uniqueSuffix + (IMAGE_EXT_MAP[file.mimetype] || '.jpg'));
  }
});

const IMAGE_EXT_MAP = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp'
};

// 图片文件校验：MIME 白名单 + 扩展名白名单
function imageFileFilter(req, file, cb) {
  const ext = path.extname(file.originalname || '').toLowerCase();
  const allowedExts = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
  if (!IMAGE_EXT_MAP[file.mimetype] || !allowedExts.includes(ext)) {
    return cb(new Error('只支持 JPG、PNG、GIF、WebP 格式的图片'));
  }
  cb(null, true);
}

// 待审核图片：通知管理员（站内 + 绑定邮箱；邮件 5 分钟内合并一次，避免批量上传刷屏）
function notifyPendingImages(db, user, title, count) {
  try {
    const safeTitle = String(title || '').slice(0, 80) || '未命名图片';
    const total = Math.max(1, Number(count) || 1);
    notifyAdmins(db, {
      type: 'admin_task',
      title: total > 1 ? '有 ' + total + ' 张图片待审核' : '有新图片待审核',
      content: '用户「' + user.username + '」上传了' + (total > 1 ? total + ' 张图片（如《' + safeTitle + '》）' : '图片《' + safeTitle + '》') + '，等待审核。',
      targetType: 'admin_images',
      emailOnceKey: 'pending_image_upload',
      emailOnceWindowMs: 5 * 60 * 1000,
      emailDetails: [
        { label: '上传用户', value: user.username },
        { label: '图片标题', value: safeTitle },
        { label: '图片数量', value: String(total) }
      ],
      emailActionPath: '/admin/image-share',
      emailActionText: '前往审核'
    });
  } catch (err) {
    console.error('[image-share] 待审图片通知失败:', err.message);
  }
}

// 单文件上传配置
const imageUpload = multer({
  storage: storage,
  limits: {
    fileSize: 15 * 1024 * 1024 // 15MB
  },
  fileFilter: imageFileFilter
});

// 批量上传配置 - 最多同时上传30张图片
const imageUploadMultiple = multer({
  storage: storage,
  limits: {
    fileSize: 15 * 1024 * 1024, // 15MB 每张
    files: 30 // 最多30张
  },
  fileFilter: imageFileFilter
});

// 辅助：检查访客是否可以访问分类
function canAccessCategory(db, cateId, user) {
  if (user) return true;
  const category = queryOne(db, 'SELECT is_guest FROM image_categories WHERE id = ? AND status = 1', [cateId]);
  return category && category.is_guest === 1;
}

// 辅助：记录操作日志
function addLog(db, adminId, content) {
  addImageLog(db, adminId, content);
  saveDatabase();
}

// 辅助：构建可见性过滤SQL片段和参数
// 返回 { clause, params }
// user 可能为 null（未登录）
function buildVisibilityFilter(user) {
  if (user) {
    // 已登录用户：公开 OR 自己的图片 OR 被选中的用户（allowed_user_ids 为 JSON 数组，用 json_each 匹配）
    return {
      clause: '(i.visibility IS NULL OR i.visibility = \'\' OR i.visibility = \'public\' OR i.user_id = ? OR (i.visibility = \'selected\' AND EXISTS (SELECT 1 FROM json_each(i.allowed_user_ids) WHERE CAST(value AS TEXT) = ?)))',
      params: [user.id, String(user.id)]
    };
  } else {
    // 未登录：仅公开
    return {
      clause: '(i.visibility IS NULL OR i.visibility = \'\' OR i.visibility = \'public\')',
      params: []
    };
  }
}

module.exports = {
  IMAGE_EXT_MAP,
  imageFileFilter,
  imageUpload,
  imageUploadMultiple,
  notifyPendingImages,
  canAccessCategory,
  addLog,
  buildVisibilityFilter
};
