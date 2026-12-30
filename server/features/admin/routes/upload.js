/**
 * 文件上传配置模块
 * 抽离自 admin.js 的 multer 配置
 * 已添加安全增强：MIME类型验证、文件内容检查、大小限制
 */
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { publicDir, backupDir } = require('../../../core/infra/app-root');
const { validateMagicBytesFile } = require('../../../core/utils/file-validator');
const fsSafe = require('../../../core/utils/fs-safe');

const ALLOWED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/webp'
];

const ALLOWED_TEXT_MIME_TYPES = [
  'text/plain',
  'application/json'
];

const ALLOWED_IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
const ALLOWED_TEXT_EXTENSIONS = ['.txt', '.json'];
const ALLOWED_DOC_EXTENSIONS = ['.pdf', '.doc', '.docx', '.xls', '.xlsx'];

function getFileExtension(filename) {
  return path.extname(filename).toLowerCase();
}

function validateFileContent(file) {
  const ext = getFileExtension(file.originalname);
  const mime = file.mimetype;

  if (ALLOWED_IMAGE_EXTENSIONS.includes(ext)) {
    return ALLOWED_IMAGE_MIME_TYPES.includes(mime);
  }

  if (ALLOWED_TEXT_EXTENSIONS.includes(ext)) {
    return ALLOWED_TEXT_MIME_TYPES.includes(mime);
  }

  if (ALLOWED_DOC_EXTENSIONS.includes(ext)) {
    const allowedDocMimes = [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ];
    return allowedDocMimes.includes(mime);
  }

  return false;
}

// 普通文件上传
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadDir = path.join(publicDir, 'uploads');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const ext = getFileExtension(file.originalname);
    cb(null, file.fieldname + '-' + uniqueSuffix + ext);
  }
});

const upload = multer({
  storage: storage,
  limits: {
    fileSize: 50 * 1024 * 1024,
    files: 20
  },
  fileFilter: function (req, file, cb) {
    const ext = getFileExtension(file.originalname);
    const allAllowedExtensions = [
      ...ALLOWED_IMAGE_EXTENSIONS,
      ...ALLOWED_TEXT_EXTENSIONS,
      ...ALLOWED_DOC_EXTENSIONS
    ];

    if (!allAllowedExtensions.includes(ext)) {
      return cb(new Error('不支持的文件类型'), false);
    }

    if (!validateFileContent(file)) {
      return cb(new Error('文件内容与扩展名不匹配，可能存在安全风险'), false);
    }

    cb(null, true);
  }
});

// 图片文件上传（存入 uploads/images/）
const imageStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadDir = path.join(publicDir, 'uploads', 'images');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const ext = getFileExtension(file.originalname);
    cb(null, 'img-' + uniqueSuffix + ext);
  }
});

const imageUpload = multer({
  storage: imageStorage,
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 10
  },
  fileFilter: function (req, file, cb) {
    const ext = getFileExtension(file.originalname);
    const mime = file.mimetype;

    if (!ALLOWED_IMAGE_EXTENSIONS.includes(ext)) {
      return cb(new Error('只允许上传 JPG、PNG、GIF、WEBP 格式图片'), false);
    }

    if (!ALLOWED_IMAGE_MIME_TYPES.includes(mime)) {
      return cb(new Error('文件MIME类型不匹配'), false);
    }

    cb(null, true);
  }
});

// 小说文件上传（仅允许 TXT / JSON）
const novelStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadDir = path.join(publicDir, 'uploads', 'novels');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const ext = getFileExtension(file.originalname);
    cb(null, file.fieldname + '-' + uniqueSuffix + ext);
  }
});

const MAX_NOVEL_FILE_BYTES = 10 * 1024 * 1024;
const MAX_NOVEL_BATCH_FILES = 50;
const MAX_NOVEL_BATCH_TOTAL_BYTES = 50 * 1024 * 1024;

const novelUpload = multer({
  storage: novelStorage,
  limits: {
    fileSize: MAX_NOVEL_FILE_BYTES,
    files: MAX_NOVEL_BATCH_FILES
  },
  fileFilter: function (req, file, cb) {
    const ext = getFileExtension(file.originalname);
    const mime = file.mimetype;

    if (!ALLOWED_TEXT_EXTENSIONS.includes(ext)) {
      return cb(new Error('只允许上传 TXT 或 JSON 文件'), false);
    }

    if (!ALLOWED_TEXT_MIME_TYPES.includes(mime)) {
      return cb(new Error('文件MIME类型不匹配'), false);
    }

    cb(null, true);
  }
});

// 数据库文件上传（仅允许 .sqlite）
const dbStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    const tmpDir = path.join(backupDir, 'tmp');
    if (!fs.existsSync(tmpDir)) {
      fs.mkdirSync(tmpDir, { recursive: true });
    }
    cb(null, tmpDir);
  },
  filename: function (req, file, cb) {
    cb(null, 'restore-' + Date.now() + '.sqlite');
  }
});

const dbUpload = multer({
  storage: dbStorage,
  limits: { fileSize: 200 * 1024 * 1024 },
  fileFilter: function (req, file, cb) {
    const ext = getFileExtension(file.originalname);
    if (ext !== '.sqlite' && ext !== '.db') {
      return cb(new Error('只允许上传 .sqlite 或 .db 文件'), false);
    }
    cb(null, true);
  }
});

// 音频文件上传（存入 uploads/music/，仅允许常见音频格式）
const ALLOWED_AUDIO_EXTENSIONS = ['.mp3', '.m4a', '.aac', '.ogg', '.wav', '.flac'];
const ALLOWED_AUDIO_MIME_TYPES = [
  'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/aac',
  'audio/ogg', 'application/ogg', 'audio/wav', 'audio/x-wav', 'audio/flac', 'audio/x-flac'
];

const audioStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadDir = path.join(publicDir, 'uploads', 'music');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const ext = getFileExtension(file.originalname);
    cb(null, 'music-' + uniqueSuffix + ext);
  }
});

const audioUpload = multer({
  storage: audioStorage,
  limits: {
    fileSize: 30 * 1024 * 1024,
    files: 1
  },
  fileFilter: function (req, file, cb) {
    const ext = getFileExtension(file.originalname);
    const mime = file.mimetype;

    if (!ALLOWED_AUDIO_EXTENSIONS.includes(ext)) {
      return cb(new Error('只允许上传 MP3、M4A、AAC、OGG、WAV、FLAC 格式音频'), false);
    }

    if (!ALLOWED_AUDIO_MIME_TYPES.includes(mime)) {
      return cb(new Error('文件MIME类型不匹配，可能不是音频文件'), false);
    }

    cb(null, true);
  }
});

const SHORT_TYPE_TO_MIMES = {
  jpeg: ['image/jpeg', 'image/jpg'],
  jpg: ['image/jpeg', 'image/jpg'],
  png: ['image/png'],
  gif: ['image/gif'],
  webp: ['image/webp'],
  bmp: ['image/bmp'],
  tiff: ['image/tiff'],
  pdf: ['application/pdf'],
  mp3: ['audio/mpeg'],
  wav: ['audio/wav', 'audio/x-wav'],
  ogg: ['audio/ogg'],
  flac: ['audio/flac'],
  aac: ['audio/aac'],
  m4a: ['audio/mp4', 'audio/x-m4a', 'audio/m4a'],
  mp4: ['audio/mp4', 'audio/x-m4a', 'audio/m4a']
};

function expandAllowedMimes(allowedTypes) {
  if (!Array.isArray(allowedTypes) || !allowedTypes.length) return null;
  const set = new Set();
  for (const t of allowedTypes) {
    const key = String(t || '').toLowerCase().trim();
    if (!key) continue;
    if (key.includes('/')) {
      set.add(key);
    } else if (SHORT_TYPE_TO_MIMES[key]) {
      SHORT_TYPE_TO_MIMES[key].forEach(m => set.add(m));
    }
  }
  return set.size ? set : null;
}

/**
 * 落盘后魔数校验中间件：防止伪造扩展名/MIME 上传。校验失败自动清理文件并返回 400。
 * 传 null/不传时按每个文件自身声明的 mimetype 校验真实文件头；传入数组时额外限制允许类型。
 */
function verifyUploadedMagicBytes(allowedTypes = null) {
  const allowedMimes = expandAllowedMimes(allowedTypes);
  return (req, res, next) => {
    const files = [];
    if (req.file) files.push(req.file);
    if (Array.isArray(req.files)) files.push(...req.files);
    else if (req.files && typeof req.files === 'object') {
      Object.values(req.files).forEach(arr => { if (Array.isArray(arr)) files.push(...arr); });
    }
    for (const f of files) {
      if (!f || !f.path) continue;
      const ext = getFileExtension(f.originalname);
      if (ext === '.txt' || ext === '.json' || ext === '.sqlite' || ext === '.db') continue;
      const mime = String(f.mimetype || '').toLowerCase();
      if (allowedMimes && !allowedMimes.has(mime)) {
        files.forEach(item => { if (item && item.path) fsSafe.safeUnlinkSync(item.path); });
        return res.status(400).json({ error: '文件内容校验失败：不支持的文件类型' });
      }
      if (!validateMagicBytesFile(f.path, mime)) {
        files.forEach(item => { if (item && item.path) fsSafe.safeUnlinkSync(item.path); });
        return res.status(400).json({ error: '文件内容校验失败：与允许的文件格式不匹配' });
      }
    }
    next();
  };
}

module.exports = {
  upload,
  imageUpload,
  novelUpload,
  dbUpload,
  audioUpload,
  ALLOWED_AUDIO_EXTENSIONS,
  MAX_NOVEL_FILE_BYTES,
  MAX_NOVEL_BATCH_FILES,
  MAX_NOVEL_BATCH_TOTAL_BYTES,
  verifyUploadedMagicBytes
};
