/**
 * 系统备份/恢复路由（后台，仅超管）
 * 能力：
 *   GET  /admin/backup                        —— 备份管理页
 *   GET  /admin/backup/list                   —— 备份列表 API
 *   POST /admin/backup/create                 —— 创建备份（type: full/database/uploads/config；备份名白名单）
 *   POST /admin/backup/restore                —— 恢复备份（密码二次确认；源/目标路径双重 safeJoin 防穿越）
 *   POST /admin/backup/upload-restore         —— 上传 .sqlite 恢复数据库（≤200MB；密码二次确认；自动备份当前库）
 *   DELETE /admin/backup/:name                —— 删除备份（备份名正则白名单 + 目录包含校验）
 *   GET  /admin/backup/:name/download         —— 下载备份为 ZIP（adm-zip 打包）
 *   GET  /admin/backup/update-backups         —— 系统更新自动备份列表（项目根 backup_* 目录）
 *   DELETE /admin/backup/update-backup/:name  —— 删除更新自动备份（仅 backup_<时间戳> 格式）
 * 安全要点：所有涉及路径的接口均做白名单/包含校验防路径穿越；恢复/上传均需 bcrypt 密码二次确认；
 *           完整备份排除 .env（防 SESSION_SECRET / DATA_ENCRYPTION_KEY 泄露）。
 */
const express = require('express');
const router = express.Router();
const { logActivity } = require('../../../core/infra/activity');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { isAuthenticated, hasPermission } = require('../../../core/security/auth');
const { dbUpload } = require('./upload');
const { closeDatabase, initDatabase, getDbPath, queryOne, getDb, saveDatabase } = require('../../../core/db/database');
const { formatSize } = require('../../../core/utils/common');
const { getDirSizeAsync, copyDir, removeDir } = require('../../../core/utils/fs-helpers');
const { asyncHandler } = require('../../../core/utils/async-handler');

const projectRoot = require('../../../core/infra/app-root').projectRoot;
const backupDir = path.join(projectRoot, 'backups');

// 路径包含校验：rel 必须解析在 root 内，禁止 .. 与绝对路径
function safeJoin(root, rel) {
  if (!rel || typeof rel !== 'string' || rel.includes('..') || path.isAbsolute(rel)) return null;
  const rootResolved = path.resolve(root);
  const resolved = path.resolve(root, rel);
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) return null;
  return resolved;
}

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'ascii');
function isValidSqliteFile(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    return bytesRead === 16 && buf.equals(SQLITE_HEADER);
  } catch (e) {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (e) { /* ignore */ }
    }
  }
}

// 刷新 WAL / 保存内存库，确保备份拿到一致的最新数据库文件
function checkpointDatabase() {
  try {
    const db = getDb();
    if (db && typeof db.pragma === 'function') {
      db.pragma('wal_checkpoint(TRUNCATE)');
    }
  } catch (e) { /* 忽略非 WAL 或不支持 pragma 的模式 */ }
  try {
    saveDatabase();
  } catch (e) { /* 忽略 */ }
}

// 关闭库后清理残留 WAL/SHM 伴随文件，防止恢复旧库时重放脏 WAL
function cleanupWalSidecars(dbPath) {
  if (!dbPath) return;
  for (const suffix of ['-wal', '-shm']) {
    try {
      if (fs.existsSync(dbPath + suffix)) fs.unlinkSync(dbPath + suffix);
    } catch (e) { /* ignore */ }
  }
}

// Ensure backup directory exists
if (!fs.existsSync(backupDir)) {
  fs.mkdirSync(backupDir, { recursive: true });
}

// GET - Backup management page
router.get('/backup', isAuthenticated, hasPermission('data.manage'), asyncHandler(async (req, res) => {
  const backups = await getBackupList();
  res.render('admin/backup', {
    user: req.session.user,
    userPermissions: res.locals.userPermissions || [],
    backups
  });
}));

// GET - List backups
router.get('/backup/list', isAuthenticated, hasPermission('data.manage'), asyncHandler(async (req, res) => {
  const backups = await getBackupList();
  res.json({ success: true, data: backups });
}));

// POST - Create backup
router.post('/backup/create', isAuthenticated, hasPermission('data.manage'), async (req, res) => {
  try {
    const { type = 'full', name } = req.body;
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupName = name || `backup-${type}-${timestamp}`;
    if (typeof backupName !== 'string' || backupName.includes('/') || backupName.includes('\\') || backupName.includes('..')) {
      return res.status(400).json({ success: false, error: '非法备份名称' });
    }
    const backupPath = safeJoin(backupDir, backupName);
    if (!backupPath) {
      return res.status(400).json({ success: false, error: '非法备份名称' });
    }

    fs.mkdirSync(backupPath, { recursive: true });

    const itemsToBackup = [];

    if (type === 'full' || type === 'database') {
      checkpointDatabase();
      const dbSrc = getDbPath() || path.join(projectRoot, 'database.sqlite');
      if (fs.existsSync(dbSrc)) {
        const dbDest = path.join(backupPath, 'database.sqlite');
        fs.copyFileSync(dbSrc, dbDest);
        itemsToBackup.push({ src: dbSrc, dest: dbDest, name: 'database.sqlite' });
      }
    }

    if (type === 'full' || type === 'uploads') {
      const uploadsDir = path.join(projectRoot, 'public', 'uploads');
      if (fs.existsSync(uploadsDir)) {
        await copyDir(uploadsDir, path.join(backupPath, 'uploads'));
        itemsToBackup.push({ src: uploadsDir, dest: path.join(backupPath, 'uploads'), name: 'uploads/' });
      }
    }

    if (type === 'full' || type === 'config') {
      // 安全加固：排除 .env（含 SESSION_SECRET/DATA_ENCRYPTION_KEY，备份外泄=会话伪造+解密全部密文）
      const configFiles = ['package.json', 'ecosystem.config.js'];
      for (const file of configFiles) {
        const src = path.join(projectRoot, file);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(backupPath, file));
          itemsToBackup.push({ src, dest: path.join(backupPath, file), name: file });
        }
      }
    }

    if (type === 'full') {
      const dirsToBackup = ['server', 'views', 'public/css', 'public/js'];
      for (const dir of dirsToBackup) {
        const src = path.join(projectRoot, dir);
        if (fs.existsSync(src)) {
          await copyDir(src, path.join(backupPath, dir));
          itemsToBackup.push({ src, dest: path.join(backupPath, dir), name: dir + '/' });
        }
      }
    }

    // Create metadata
    const meta = {
      name: backupName,
      type,
      createdAt: new Date().toISOString(),
      createdBy: req.session.user.username,
      items: itemsToBackup.map(i => i.name)
    };
    fs.writeFileSync(path.join(backupPath, 'backup-meta.json'), JSON.stringify(meta, null, 2));

    // Log activity
    try {
      logActivity(req.db, {
        user_id: req.session.user.id,
        username: req.session.user.username,
        action: 'create_backup',
        target_type: 'system',
        target_title: '系统备份',
        detail: `创建${type === 'full' ? '完整' : type}备份: ${backupName}`,
        ip: req.ip
      });
    } catch (logErr) {
      console.error('[backup] logActivity error:', logErr.message);
    }

    res.json({
      success: true,
      message: `备份创建成功: ${backupName}`,
      backup: meta
    });
  } catch (err) {
    console.error('[backup] Create backup error:', err);
    res.status(500).json({ success: false, error: '备份创建失败: ' + err.message });
  }
});

// POST - Restore backup
router.post('/backup/restore', isAuthenticated, hasPermission('data.manage'), async (req, res) => {
  try {
    const { backupName, components, password } = req.body;

    // 密码二次确认（高危操作，与 reset.js 的 bcrypt 重验对齐）
    if (!password) {
      return res.status(400).json({ success: false, error: '需要当前管理员密码二次确认' });
    }
    const db = getDb();
    const adminRecord = queryOne(db, 'SELECT password FROM users WHERE id = ?', [req.session.user.id]);
    if (!adminRecord || !bcrypt.compareSync(password, adminRecord.password)) {
      return res.status(403).json({ success: false, error: '密码验证失败，无法执行还原' });
    }

    if (!backupName) {
      return res.status(400).json({ success: false, error: '缺少备份名称' });
    }

    const backupPath = safeJoin(backupDir, backupName);
    if (!backupPath) {
      return res.status(400).json({ success: false, error: '非法备份名称' });
    }
    if (!fs.existsSync(backupPath)) {
      return res.status(404).json({ success: false, error: '备份不存在' });
    }

    // Read metadata
    const metaPath = path.join(backupPath, 'backup-meta.json');
    let meta = {};
    if (fs.existsSync(metaPath)) {
      meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    }

    const restoreList = components || meta.items || [];
    const dbPath = getDbPath();
    let includesDatabase = false;
    const resolvedOps = [];

    for (const item of restoreList) {
      // 源/目标路径都必须解析在各自根目录内，防止 ../ 逃逸
      const srcPath = safeJoin(backupPath, item);
      const normItem = String(item || '').replace(/\\/g, '/').replace(/^\/+/, '');
      const isDbItem = normItem === 'database.sqlite';
      const isUploadsItem = normItem === 'uploads' || normItem === 'uploads/';
      const destPath = isDbItem
        ? dbPath
        : (isUploadsItem ? path.join(projectRoot, 'public', 'uploads') : safeJoin(projectRoot, item));
      if (!srcPath || !destPath) {
        return res.status(400).json({ success: false, error: '恢复列表包含非法路径: ' + item });
      }
      if (isDbItem && fs.existsSync(srcPath)) {
        if (!isValidSqliteFile(srcPath)) {
          return res.status(400).json({ success: false, error: '备份中的 database.sqlite 不是有效的 SQLite 文件' });
        }
        includesDatabase = true;
      }
      resolvedOps.push({ srcPath, destPath });
    }

    // 若包含数据库文件，必须在 closeDatabase() 前写活动日志，并清理 WAL 伴随文件后再覆盖
    if (includesDatabase) {
      try {
        logActivity(req.db, {
          user_id: req.session.user.id,
          username: req.session.user.username,
          action: 'restore_backup',
          target_type: 'system',
          target_title: '系统恢复',
          detail: `从备份恢复: ${backupName}`,
          ip: req.ip
        });
      } catch (logErr) {
        console.error('[backup] logActivity error:', logErr.message);
      }
      checkpointDatabase();
      closeDatabase();
      cleanupWalSidecars(dbPath);
    }

    for (const op of resolvedOps) {
      if (!fs.existsSync(op.srcPath)) continue;

      const stat = fs.statSync(op.srcPath);
      if (stat.isDirectory()) {
        await copyDir(op.srcPath, op.destPath);
      } else {
        const destDir = path.dirname(op.destPath);
        if (!fs.existsSync(destDir)) {
          fs.mkdirSync(destDir, { recursive: true });
        }
        fs.copyFileSync(op.srcPath, op.destPath);
      }
    }

    if (includesDatabase) {
      // 恢复数据库后立即重新挂载连接，避免整站持续 503
      await initDatabase({ skipSeed: true });
    } else {
      // 未关闭数据库连接时正常在恢复后写日志
      try {
        logActivity(req.db, {
          user_id: req.session.user.id,
          username: req.session.user.username,
          action: 'restore_backup',
          target_type: 'system',
          target_title: '系统恢复',
          detail: `从备份恢复: ${backupName}`,
          ip: req.ip
        });
      } catch (logErr) {
        console.error('[backup] logActivity error:', logErr.message);
      }
    }

    res.json({
      success: true,
      message: `备份恢复成功: ${backupName}，建议重启服务器`
    });
  } catch (err) {
    console.error('[backup] Restore backup error:', err);
    res.status(500).json({ success: false, error: '备份恢复失败: ' + err.message });
  }
});

// POST - Upload and restore database from local file
router.post('/backup/upload-restore', isAuthenticated, hasPermission('data.manage'), (req, res) => {
  dbUpload.single('dbfile')(req, res, async function (err) {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ success: false, error: '文件大小超出限制（最大200MB）' });
      }
      return res.status(400).json({ success: false, error: err.message });
    }

    if (!req.file) {
      return res.status(400).json({ success: false, error: '请选择数据库文件' });
    }

    // 密码二次确认（高危操作，与 reset.js 的 bcrypt 重验对齐）
    const uploadPassword = req.body.password;
    const cleanupUploaded = () => {
      try { if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path); } catch (e) { /* ignore */ }
      try { fs.rmdirSync(path.dirname(req.file.path)); } catch (e) { /* ignore */ }
    };
    if (!uploadPassword) {
      cleanupUploaded();
      return res.status(400).json({ success: false, error: '需要当前管理员密码二次确认' });
    }
    const uploadDb = getDb();
    const uploadAdminRecord = queryOne(uploadDb, 'SELECT password FROM users WHERE id = ?', [req.session.user.id]);
    if (!uploadAdminRecord || !bcrypt.compareSync(uploadPassword, uploadAdminRecord.password)) {
      cleanupUploaded();
      return res.status(403).json({ success: false, error: '密码验证失败，无法执行还原' });
    }

    if (!isValidSqliteFile(req.file.path)) {
      cleanupUploaded();
      return res.status(400).json({ success: false, error: '上传的文件不是有效的 SQLite 数据库文件' });
    }

    try {
      const uploadedPath = req.file.path;
      const dbPath = getDbPath();
      const backupCurrentPath = dbPath + '.bak.' + Date.now();

      // 先刷新 WAL 再备份当前数据库，并在 closeDatabase() 之前写入活动日志
      checkpointDatabase();
      if (fs.existsSync(dbPath)) {
        fs.copyFileSync(dbPath, backupCurrentPath);
      }

      try {
        logActivity(req.db, {
          user_id: req.session.user.id,
          username: req.session.user.username,
          action: 'restore_backup',
          target_type: 'system',
          target_title: '上传恢复数据库',
          detail: `从本地上传文件恢复数据库: ${req.file.originalname}，已备份为 ${path.basename(backupCurrentPath)}`,
          ip: req.ip
        });
      } catch (logErr) {
        console.error('[backup] logActivity error:', logErr.message);
      }

      // 关闭当前数据库连接并清理残留 WAL/SHM 文件
      closeDatabase();
      cleanupWalSidecars(dbPath);

      // 替换数据库文件
      fs.copyFileSync(uploadedPath, dbPath);

      // 清理临时文件
      cleanupUploaded();

      // 重新初始化数据库连接，避免恢复后整站持续 503
      await initDatabase({ skipSeed: true });

      res.json({
        success: true,
        message: '数据库已恢复并重新加载成功。当前原数据库已备份为 ' + path.basename(backupCurrentPath)
      });
    } catch (err) {
      console.error('[backup] Upload restore error:', err);
      res.status(500).json({ success: false, error: '上传恢复失败: ' + err.message });
    }
  });
});

// DELETE - Delete backup
router.delete('/backup/:name', isAuthenticated, hasPermission('data.manage'), async (req, res) => {
  try {
    const backupName = req.params.name;
    // 防路径穿越：仅允许安全字符的备份名，且解析后必须位于 backupDir 内
    if (!/^[A-Za-z0-9._-]+$/.test(backupName)) {
      return res.status(400).json({ success: false, error: '非法备份名称' });
    }
    const backupPath = path.resolve(backupDir, backupName);
    if (backupPath !== backupDir && !backupPath.startsWith(backupDir + path.sep)) {
      return res.status(400).json({ success: false, error: '非法备份名称' });
    }

    if (!fs.existsSync(backupPath)) {
      return res.status(404).json({ success: false, error: '备份不存在' });
    }

    await removeDir(backupPath);

    // Log activity
    try {
      logActivity(req.db, {
        user_id: req.session.user.id,
        username: req.session.user.username,
        action: 'delete_backup',
        target_type: 'system',
        target_title: '删除备份',
        detail: `删除备份: ${backupName}`,
        ip: req.ip
      });
    } catch (logErr) {
      console.error('[backup] logActivity error:', logErr.message);
    }

    res.json({ success: true, message: `备份已删除: ${backupName}` });
  } catch (err) {
    res.status(500).json({ success: false, error: '删除备份失败: ' + err.message });
  }
});

// GET - Download backup (creates zip via temp file to avoid V8 heap OOM)
router.get('/backup/:name/download', isAuthenticated, hasPermission('data.manage'), async (req, res) => {
  let tmpZipPath = null;
  const cleanupZip = () => {
    if (tmpZipPath) {
      try { if (fs.existsSync(tmpZipPath)) fs.unlinkSync(tmpZipPath); } catch (e) { /* ignore */ }
      tmpZipPath = null;
    }
  };
  try {
    const backupName = req.params.name;
    // 防路径穿越：与删除接口一致的白名单 + 目录包含校验
    if (!/^[A-Za-z0-9._-]+$/.test(backupName)) {
      return res.status(400).json({ success: false, error: '非法备份名称' });
    }
    const backupPath = path.resolve(backupDir, backupName);
    if (backupPath !== backupDir && !backupPath.startsWith(backupDir + path.sep)) {
      return res.status(400).json({ success: false, error: '非法备份名称' });
    }

    if (!fs.existsSync(backupPath)) {
      return res.status(404).json({ success: false, error: '备份不存在' });
    }

    const AdmZip = require('adm-zip');
    const zip = new AdmZip();
    zip.addLocalFolder(backupPath, backupName);

    tmpZipPath = path.join(os.tmpdir(), `backup-${crypto.randomBytes(6).toString('hex')}.zip`);
    zip.writeZip(tmpZipPath);

    res.download(tmpZipPath, `${backupName}.zip`, (dlErr) => {
      cleanupZip();
      if (dlErr && !res.headersSent) {
        res.status(500).json({ success: false, error: '下载备份失败' });
      }
    });
  } catch (err) {
    cleanupZip();
    if (!res.headersSent) {
      res.status(500).json({ success: false, error: '下载备份失败: ' + err.message });
    }
  }
});

// GET - 系统更新自动备份列表（项目根目录 backup_* 目录）
router.get('/backup/update-backups', isAuthenticated, hasPermission('data.manage'), asyncHandler(async (req, res) => {
  let items = [];
  try {
    items = await fs.promises.readdir(projectRoot);
  } catch (e) { /* ignore */ }

  const entries = await Promise.all(
    items
      .filter(item => /^backup_\d+$/.test(item))
      .map(async (item) => {
        const itemPath = path.join(projectRoot, item);
        try {
          const stat = await fs.promises.stat(itemPath);
          if (!stat.isDirectory()) return null;
          const size = await getDirSizeAsync(itemPath);
          return {
            name: item,
            createdAt: new Date(stat.mtime).toISOString(),
            size,
            sizeFormatted: formatSize(size)
          };
        } catch (e) {
          return null;
        }
      })
  );

  const updateBackups = entries
    .filter(Boolean)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json({ success: true, data: updateBackups });
}));

// DELETE - 删除系统更新自动备份
router.delete('/backup/update-backup/:name', isAuthenticated, hasPermission('data.manage'), async (req, res) => {
  try {
    const backupName = req.params.name;
    // 防路径穿越：仅允许 backup_<时间戳> 格式
    if (!/^backup_\d+$/.test(backupName)) {
      return res.status(400).json({ success: false, error: '非法备份名称' });
    }

    const backupPath = path.join(projectRoot, backupName);
    if (!fs.existsSync(backupPath)) {
      return res.status(404).json({ success: false, error: '备份不存在' });
    }

    await removeDir(backupPath);

    try {
      logActivity(req.db, {
        user_id: req.session.user.id,
        username: req.session.user.username,
        action: 'delete_backup',
        target_type: 'system',
        target_title: '删除更新自动备份',
        detail: `删除系统更新自动备份: ${backupName}`,
        ip: req.ip
      });
    } catch (logErr) {
      console.error('[backup] logActivity error:', logErr.message);
    }

    res.json({ success: true, message: `备份已删除: ${backupName}` });
  } catch (err) {
    res.status(500).json({ success: false, error: '删除备份失败: ' + err.message });
  }
});

// Helper functions
async function getBackupList() {
  let items = [];
  try {
    items = await fs.promises.readdir(backupDir);
  } catch (e) {
    return [];
  }

  const list = await Promise.all(items.map(async (item) => {
    const itemPath = path.join(backupDir, item);
    try {
      const stat = await fs.promises.stat(itemPath);
      if (!stat.isDirectory()) return null;
    } catch (e) {
      return null;
    }

    const metaPath = path.join(itemPath, 'backup-meta.json');
    let meta = { name: item, type: 'unknown', createdAt: 'unknown' };
    try {
      const raw = await fs.promises.readFile(metaPath, 'utf8');
      meta = JSON.parse(raw);
    } catch (e) { /* ignore */ }

    const size = await getDirSizeAsync(itemPath);
    return {
      ...meta,
      size,
      sizeFormatted: formatSize(size)
    };
  }));

  return list
    .filter(Boolean)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

module.exports = router;
