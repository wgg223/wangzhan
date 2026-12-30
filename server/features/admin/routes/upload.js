/**
 * 文件上传配置模块
 * 抽离自 admin.js 的 multer 配置
 * 已添加安全增强：MIME类型验证、文件内容检查、大小限制
 */
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { Transform } = require('stream');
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

function formatByteLimit(bytes) {
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

/**
 * 带流式实时总量限制的 Multer StorageEngine：
 * 在每个 data chunk 写入前累计当前请求已接收字节数，一旦超出 maxTotalBytes
 * 立即中止写入并清理本次请求已创建/半写文件，避免先落盘 500MB 再拒绝。
 */
function createBoundedDiskStorage({ destination, filename, maxTotalBytes }) {
  const limitBytes = Number(maxTotalBytes) || (50 * 1024 * 1024);

  function cleanupTracked(paths) {
    if (!Array.isArray(paths)) return;
    for (const p of paths) {
      if (p) fsSafe.safeUnlinkSync(p);
    }
  }

  return {
    _handleFile(req, file, cb) {
      if (!req._batchTrackedPaths) req._batchTrackedPaths = [];
      if (typeof req._batchUploadBytes !== 'number') req._batchUploadBytes = 0;

      if (req._batchAborted) {
        const err = req._batchAbortError || Object.assign(
          new Error(`单次批量上传总大小超出 ${formatByteLimit(limitBytes)} 上限`),
          { code: 'LIMIT_BATCH_TOTAL_SIZE', status: 413 }
        );
        file.stream.resume();
        return cb(err);
      }

      destination(req, file, (destErr, destDir) => {
        if (destErr) return cb(destErr);
        filename(req, file, (nameErr, fname) => {
          if (nameErr) return cb(nameErr);
          if (req._batchAborted) {
            const err = req._batchAbortError || Object.assign(
              new Error(`单次批量上传总大小超出 ${formatByteLimit(limitBytes)} 上限`),
              { code: 'LIMIT_BATCH_TOTAL_SIZE', status: 413 }
            );
            file.stream.resume();
            return cb(err);
          }

          const finalPath = path.join(destDir, fname);
          req._batchTrackedPaths.push(finalPath);
          const outStream = fs.createWriteStream(finalPath);
          let fileBytes = 0;
          let settled = false;

          const fail = (err) => {
            if (settled) return;
            settled = true;
            req._batchAborted = true;
            if (!req._batchAbortError) req._batchAbortError = err;
            try { file.stream.unpipe(counter); } catch (e) { /* ignore */ }
            try { counter.unpipe(outStream); } catch (e) { /* ignore */ }
            try { file.stream.resume(); } catch (e) { /* ignore */ }
            const finishCleanup = () => {
              cleanupTracked(req._batchTrackedPaths);
              req._batchTrackedPaths.length = 0;
              cb(err);
            };
            if (outStream.closed || outStream.destroyed) {
              setImmediate(() => {
                cleanupTracked(req._batchTrackedPaths);
                req._batchTrackedPaths.length = 0;
                cb(err);
              });
              return;
            }
            outStream.once('close', finishCleanup);
            try { outStream.destroy(); } catch (e) { finishCleanup(); }
          };

          const counter = new Transform({
            transform(chunk, _enc, done) {
              if (req._batchAborted) {
                return done(req._batchAbortError || Object.assign(
                  new Error(`单次批量上传总大小超出 ${formatByteLimit(limitBytes)} 上限`),
                  { code: 'LIMIT_BATCH_TOTAL_SIZE', status: 413 }
                ));
              }
              req._batchUploadBytes += chunk.length;
              fileBytes += chunk.length;
              if (req._batchUploadBytes > limitBytes) {
                const limitErr = Object.assign(
                  new Error(`单次批量上传总大小超出 ${formatByteLimit(limitBytes)} 上限`),
                  { code: 'LIMIT_BATCH_TOTAL_SIZE', status: 413 }
                );
                req._batchAborted = true;
                req._batchAbortError = limitErr;
                return done(limitErr);
              }
              done(null, chunk);
            }
          });

          file.stream.on('error', fail);
          counter.on('error', fail);
          outStream.on('error', fail);
          outStream.on('finish', () => {
            if (settled) return;
            if (req._batchAborted) {
              return fail(req._batchAbortError || Object.assign(
                new Error(`单次批量上传总大小超出 ${formatByteLimit(limitBytes)} 上限`),
                { code: 'LIMIT_BATCH_TOTAL_SIZE', status: 413 }
              ));
            }
            settled = true;
            cb(null, {
              destination: destDir,
              filename: fname,
              path: finalPath,
              size: fileBytes
            });
          });

          file.stream.pipe(counter).pipe(outStream);
        });
      });
    },
    _removeFile(req, file, cb) {
      const target = file && file.path;
      if (!target) return cb(null);
      fs.unlink(target, (err) => {
        if (err && err.code !== 'ENOENT') return cb(err);
        return cb(null);
      });
    }
  };
}

// 小说文件上传（仅允许 TXT / JSON，流式实时限制整批总体积 ≤50MB）
const MAX_NOVEL_FILE_BYTES = 10 * 1024 * 1024;
const MAX_NOVEL_BATCH_FILES = 50;
const MAX_NOVEL_BATCH_TOTAL_BYTES = 50 * 1024 * 1024;

const novelStorage = createBoundedDiskStorage({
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
  },
  maxTotalBytes: MAX_NOVEL_BATCH_TOTAL_BYTES
});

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
  createBoundedDiskStorage,
  verifyUploadedMagicBytes
};
