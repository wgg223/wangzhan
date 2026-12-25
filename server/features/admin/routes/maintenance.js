/**
 * 系统维护路由（后台，仅超管）
 * 模块：
 *   - 维护模式    GET/POST /maintenance、GET /maintenance/status（需登录防匿名探测）
 *   - 缓存清理    POST /maintenance/clear-cache（settings/query/page 三缓存）
 *   - 系统信息    GET  /maintenance/system-info（服务器/数据库表统计/存储占用/缓存统计）
 *   - 临时清理    POST /maintenance/clean-temp（temp_update、temp、30天前日志）
 *   - 日志清理    POST /maintenance/clean-logs（按天数删除 activity_logs）
 *   - 数据库优化  POST /maintenance/optimize-db（VACUUM + 释放量统计）
 *   - 定时备份    GET/POST /maintenance/scheduled-backup（cron 表达式校验；保存后重初始化定时任务）
 *   - 手动备份    POST /maintenance/backup-now（复用定时备份执行函数）
 * 说明：定时备份任务由 initScheduledBackup 初始化（server.js 启动时调用）；
 *       备份保留 30 天自动清理；可邮件通知成功/失败；scheduled-backup 手动备份也走同一流程。
 */
const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const os = require('os');
const cron = require('node-cron');
const { isAuthenticated, isSuperAdmin } = require('../../../core/security/auth');
const { saveDatabase, queryAll, queryOne, getDb, getDbPath } = require('../../../core/db/database');
const { logActivity } = require('../../../core/infra/activity');
const { settingsCache, queryCache, pageCache } = require('../../../core/infra/cache');
const { sendMail } = require('../../../core/infra/mailer');
const { formatSize } = require('../../../core/utils/common');
const { getDirSize, copyDir } = require('../../../core/utils/fs-helpers');
const { broadcastToAllUsers } = require('../../../core/infra/notify');
const { scanDuplicates, executeDeduplication, getDedupRulesMeta } = require('../db-dedup.service');
const { clearUploadDecisionCache } = require('../../../core/security/upload-protect');

const projectRoot = require('../../../core/infra/app-root').projectRoot;
const backupDir = path.join(projectRoot, 'backups');

// Scheduled backup task
let scheduledBackupTask = null;

// Initialize scheduled backup from settings
function initScheduledBackup(db) {
  if (scheduledBackupTask) {
    scheduledBackupTask.stop();
    scheduledBackupTask = null;
  }

  const enabled = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'scheduled_backup_enabled'");
  const cronExpr = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'scheduled_backup_cron'");
  const backupType = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'scheduled_backup_type'");
  const notifyEmail = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'scheduled_backup_notify_email'");

  if (enabled?.setting_value === 'true' && cronExpr?.setting_value) {
    try {
      scheduledBackupTask = cron.schedule(cronExpr.setting_value, async () => {
        console.log('[scheduled-backup] Starting scheduled backup...');
        await performScheduledBackup(db, backupType?.setting_value || 'database', notifyEmail?.setting_value);
      });
      console.log('[scheduled-backup] Scheduled backup initialized:', cronExpr.setting_value);
    } catch (err) {
      console.error('[scheduled-backup] Failed to initialize:', err.message);
    }
  }
}

// Perform scheduled backup
async function performScheduledBackup(db, type, notifyEmail) {
  try {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupName = `scheduled-${type}-${timestamp}`;
    const backupPath = path.join(backupDir, backupName);

    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
    }
    fs.mkdirSync(backupPath, { recursive: true });

    const itemsToBackup = [];

    if (type === 'full' || type === 'database') {
      try {
        if (db && typeof db.pragma === 'function') {
          db.pragma('wal_checkpoint(TRUNCATE)');
        }
      } catch (e) { /* ignore */ }
      try { saveDatabase(); } catch (e) { /* ignore */ }
      const dbSrc = (typeof getDbPath === 'function' ? getDbPath() : '') || path.join(projectRoot, 'database.sqlite');
      if (fs.existsSync(dbSrc)) {
        fs.copyFileSync(dbSrc, path.join(backupPath, 'database.sqlite'));
        itemsToBackup.push('database.sqlite');
      }
    }

    if (type === 'full' || type === 'uploads') {
      const uploadsDir = path.join(projectRoot, 'public', 'uploads');
      if (fs.existsSync(uploadsDir)) {
        await copyDir(uploadsDir, path.join(backupPath, 'uploads'));
        itemsToBackup.push('uploads/');
      }
    }

    if (type === 'full' || type === 'config') {
      // 安全加固：排除 .env（含 SESSION_SECRET/DATA_ENCRYPTION_KEY，避免定时备份泄露密钥）
      const configFiles = ['package.json', 'ecosystem.config.js'];
      for (const file of configFiles) {
        const src = path.join(projectRoot, file);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(backupPath, file));
          itemsToBackup.push(file);
        }
      }
    }

    // Create metadata
    const meta = {
      name: backupName,
      type: `scheduled-${type}`,
      createdAt: new Date().toISOString(),
      createdBy: '系统定时任务',
      items: itemsToBackup
    };
    fs.writeFileSync(path.join(backupPath, 'backup-meta.json'), JSON.stringify(meta, null, 2));

    // Calculate size
    const backupSize = getDirSize(backupPath);

    // 清理 30 天前创建的旧备份目录（保留策略）
    try {
      const now = Date.now();
      const thirtyDays = 30 * 24 * 60 * 60 * 1000;
      if (fs.existsSync(backupDir)) {
        const entries = fs.readdirSync(backupDir);
        for (const entry of entries) {
          const entryPath = path.join(backupDir, entry);
          try {
            const stat = fs.statSync(entryPath);
            if (stat.isDirectory() && now - stat.mtimeMs > thirtyDays) {
              fs.rmSync(entryPath, { recursive: true, force: true });
              console.log('[scheduled-backup] 清理过期备份目录:', entry);
            }
          } catch (e) {
            // 单个目录清理失败不影响整体
            console.error('[scheduled-backup] 清理备份目录失败:', entry, e.message);
          }
        }
      }
    } catch (cleanupErr) {
      console.error('[scheduled-backup] 清理过期备份失败:', cleanupErr.message);
    }

    // Log activity
    try {
      logActivity(db, {
        user_id: 0,
        username: '系统',
        action: 'scheduled_backup',
        target_type: 'system',
        target_title: '定时备份',
        detail: `定时备份完成: ${backupName}，类型: ${type}，大小: ${formatSize(backupSize)}`,
        ip: ''
      });
    } catch (logErr) {
      console.error('[scheduled-backup] logActivity error:', logErr.message);
    }

    // Send email notification
    if (notifyEmail) {
      try {
        const siteName = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'site_name'")?.setting_value || '网站系统';
        await sendMail(db, {
          to: notifyEmail,
          subject: `[${siteName}] 定时备份成功通知`,
          html: buildBackupNotifyEmail(backupName, type, itemsToBackup, backupSize, siteName)
        });
        console.log('[scheduled-backup] Notification email sent to:', notifyEmail);
      } catch (emailErr) {
        console.error('[scheduled-backup] Failed to send notification email:', emailErr.message);
      }
    }

    console.log('[scheduled-backup] Backup completed:', backupName);
    return { success: true, backupName, size: backupSize };
  } catch (err) {
    console.error('[scheduled-backup] Backup failed:', err.message);

    // Send failure notification
    if (notifyEmail) {
      try {
        const siteName = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'site_name'")?.setting_value || '网站系统';
        await sendMail(db, {
          to: notifyEmail,
          subject: `[${siteName}] 定时备份失败通知`,
          html: `<div style="max-width:600px;margin:0 auto;padding:20px;font-family:Arial,sans-serif;">
            <h2 style="color:#dc3545;">定时备份失败</h2>
            <p>备份类型: ${escHtml(type)}</p>
            <p>错误信息: ${escHtml(err.message)}</p>
            <p>时间: ${escHtml(new Date().toLocaleString('zh-CN'))}</p>
          </div>`
        });
      } catch (emailErr) {
        console.error('[scheduled-backup] Failed to send failure email:', emailErr.message);
      }
    }

    return { success: false, error: err.message };
  }
}

function escHtml(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

// Build backup notification email
function buildBackupNotifyEmail(backupName, type, items, size, siteName) {
  const typeNames = { full: '完整备份', database: '数据库备份', uploads: '上传文件备份', config: '配置备份' };
  const year = new Date().getFullYear();
  return `<div style="max-width:600px;margin:0 auto;padding:20px;font-family:Arial,sans-serif;">
    <h2 style="color:#28a745;">定时备份成功</h2>
    <div style="background:#f8f9fa;padding:16px;border-radius:8px;margin:16px 0;">
      <p style="margin:8px 0;"><strong>备份名称：</strong>${escHtml(backupName)}</p>
      <p style="margin:8px 0;"><strong>备份类型：</strong>${escHtml(typeNames[type] || type)}</p>
      <p style="margin:8px 0;"><strong>备份大小：</strong>${escHtml(formatSize(size))}</p>
      <p style="margin:8px 0;"><strong>包含内容：</strong>${escHtml(items.join(', '))}</p>
      <p style="margin:8px 0;"><strong>完成时间：</strong>${escHtml(new Date().toLocaleString('zh-CN'))}</p>
    </div>
    <p style="color:#6c757d;font-size:13px;">此邮件由系统自动发送，请勿回复。</p>
    <p style="color:#6c757d;font-size:12px;">&copy; ${year} ${escHtml(siteName)}</p>
  </div>`;
}

// Auto-initialize maintenance settings on first access
function ensureMaintenanceSettings(db) {
  const settings = [
    ['maintenance_mode', 'false'],
    ['maintenance_title', '系统维护中'],
    ['maintenance_message', '系统正在进行维护升级，请稍后再试。']
  ];

  for (const [key, value] of settings) {
    const existing = queryOne(db, `SELECT id FROM settings WHERE setting_key = ?`, [key]);
    if (!existing) {
      db.run('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?)', [key, value]);
    }
  }
  saveDatabase();
}

// GET - Maintenance page
router.get('/maintenance', isAuthenticated, isSuperAdmin, (req, res) => {
  const db = req.db;
  ensureMaintenanceSettings(db);

  const settings = {};
  const settingRows = queryAll(db, 'SELECT * FROM settings');
  settingRows.forEach(s => {
    settings[s.setting_key] = s.setting_value;
  });

  res.render('admin/maintenance', {
    user: req.session.user,
    userPermissions: res.locals.userPermissions || [],
    settings,
    dedupRules: getDedupRulesMeta()
  });
});

// POST - Update maintenance status
router.post('/maintenance/update', isAuthenticated, isSuperAdmin, (req, res) => {
  try {
    const db = req.db;
    const { enabled, title, message } = req.body;
    const isEnabled = enabled === true || enabled === 'true' || enabled === '1';
    const maintenanceTitle = title || '系统维护中';
    const maintenanceMessage = message || '系统正在进行维护升级，请稍后再试。';

    // 记录变更前状态，用于「开启维护」时向全部用户广播
    const previousMode = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'maintenance_mode'");
    const wasEnabled = Boolean(previousMode && previousMode.setting_value === 'true');

    // Update or insert maintenance_mode setting
    const existingMode = queryOne(db, "SELECT id FROM settings WHERE setting_key = 'maintenance_mode'");
    if (existingMode) {
      db.run("UPDATE settings SET setting_value = ? WHERE setting_key = 'maintenance_mode'", [isEnabled ? 'true' : 'false']);
    } else {
      db.run("INSERT INTO settings (setting_key, setting_value) VALUES (?, ?)", ['maintenance_mode', isEnabled ? 'true' : 'false']);
    }

    // Update or insert maintenance_title
    const existingTitle = queryOne(db, "SELECT id FROM settings WHERE setting_key = 'maintenance_title'");
    if (existingTitle) {
      db.run("UPDATE settings SET setting_value = ? WHERE setting_key = 'maintenance_title'", [maintenanceTitle]);
    } else {
      db.run("INSERT INTO settings (setting_key, setting_value) VALUES (?, ?)", ['maintenance_title', maintenanceTitle]);
    }

    // Update or insert maintenance_message
    const existingMessage = queryOne(db, "SELECT id FROM settings WHERE setting_key = 'maintenance_message'");
    if (existingMessage) {
      db.run("UPDATE settings SET setting_value = ? WHERE setting_key = 'maintenance_message'", [maintenanceMessage]);
    } else {
      db.run("INSERT INTO settings (setting_key, setting_value) VALUES (?, ?)", ['maintenance_message', maintenanceMessage]);
    }

    saveDatabase();

    // Clear settings cache
    settingsCache.delete('settings');

    // 开启维护（从未开启 → 开启）：向全部活跃用户发送站内通知
    if (isEnabled && !wasEnabled) {
      try {
        broadcastToAllUsers(db, {
          type: 'maintenance',
          title: '系统维护通知：' + maintenanceTitle,
          content: maintenanceMessage,
          targetType: 'maintenance'
        });
      } catch (notifyErr) {
        console.error('[maintenance] broadcast notification error:', notifyErr.message);
      }
    }

    // Log activity
    try {
      logActivity(db, {
        user_id: req.session.user.id,
        username: req.session.user.username,
        action: isEnabled ? 'enable_maintenance' : 'disable_maintenance',
        target_type: 'system',
        target_title: '维护模式',
        detail: `用户 ${req.session.user.username} ${isEnabled ? '开启' : '关闭'}了维护模式`,
        ip: req.ip
      });
    } catch (logErr) {
      console.error('[maintenance] logActivity error:', logErr.message);
    }

    res.json({
      success: true,
      message: isEnabled ? '维护模式已开启' : '维护模式已关闭',
      status: {
        enabled: isEnabled,
        title: maintenanceTitle,
        message: maintenanceMessage
      }
    });
  } catch (err) {
    console.error('[maintenance] Update error:', err);
    res.status(500).json({ success: false, error: '更新维护状态失败: ' + err.message });
  }
});

// GET - Get current maintenance status（需登录，防止匿名探测维护模式配置）
router.get('/maintenance/status', isAuthenticated, (req, res) => {
  try {
    const db = getDb();
    if (!db) {
      return res.json({ success: true, data: { enabled: false } });
    }

    const mode = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'maintenance_mode'");
    const title = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'maintenance_title'");
    const message = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'maintenance_message'");

    res.json({
      success: true,
      data: {
        enabled: mode?.setting_value === 'true',
        title: title?.setting_value || '系统维护中',
        message: message?.setting_value || '系统正在进行维护升级，请稍后再试。'
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST - Clear all caches
router.post('/maintenance/clear-cache', isAuthenticated, isSuperAdmin, (req, res) => {
  try {
    const statsBefore = {
      settings: settingsCache.getStats().size,
      query: queryCache.getStats().size,
      page: pageCache.getStats().size
    };

    settingsCache.flush();
    queryCache.flush();
    pageCache.flush();

    try {
      logActivity(req.db, {
        user_id: req.session.user.id,
        username: req.session.user.username,
        action: 'clear_cache',
        target_type: 'system',
        target_title: '清除缓存',
        detail: `用户 ${req.session.user.username} 清除了所有缓存（设置: ${statsBefore.settings}, 查询: ${statsBefore.query}, 页面: ${statsBefore.page}）`,
        ip: req.ip
      });
    } catch (logErr) {
      console.error('[maintenance] logActivity error:', logErr.message);
    }

    res.json({
      success: true,
      message: '缓存已清除',
      cleared: statsBefore
    });
  } catch (err) {
    console.error('[maintenance] Clear cache error:', err);
    res.status(500).json({ success: false, error: '清除缓存失败: ' + err.message });
  }
});

// GET - System info
router.get('/maintenance/system-info', isAuthenticated, isSuperAdmin, (req, res) => {
  try {
    const db = getDb();
    const projectRoot = require('../../../core/infra/app-root').projectRoot;

    // Database info
    let dbSize = 0;
    const dbPath = path.join(projectRoot, 'database.sqlite');
    if (fs.existsSync(dbPath)) {
      dbSize = fs.statSync(dbPath).size;
    }

    // Uploads directory size
    let uploadsSize = 0;
    const uploadsDir = path.join(projectRoot, 'public', 'uploads');
    if (fs.existsSync(uploadsDir)) {
      uploadsSize = getDirSize(uploadsDir);
    }

    // Backups directory size
    let backupsSize = 0;
    const backupsDir = path.join(projectRoot, 'backups');
    if (fs.existsSync(backupsDir)) {
      backupsSize = getDirSize(backupsDir);
    }

    // Temp files size
    let tempSize = 0;
    const tempDir = path.join(projectRoot, 'temp_update');
    if (fs.existsSync(tempDir)) {
      tempSize = getDirSize(tempDir);
    }

    // Database table stats
    const tableStats = {};
    if (db) {
      const tables = queryAll(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
      for (const table of tables) {
        try {
          const count = queryOne(db, `SELECT COUNT(*) as count FROM "${table.name}"`);
          tableStats[table.name] = count?.count || 0;
        } catch (e) {
          tableStats[table.name] = -1;
        }
      }
    }

    // Cache stats
    const cacheStats = {
      settings: settingsCache.getStats(),
      query: queryCache.getStats(),
      page: pageCache.getStats()
    };

    res.json({
      success: true,
      data: {
        server: {
          platform: os.platform(),
          arch: os.arch(),
          nodeVersion: process.version,
          uptime: process.uptime(),
          memoryUsage: process.memoryUsage(),
          totalMemory: os.totalmem(),
          freeMemory: os.freemem(),
          cpus: os.cpus().length,
          loadAverage: os.loadavg()
        },
        database: {
          path: dbPath,
          size: dbSize,
          sizeFormatted: formatSize(dbSize),
          tableStats
        },
        storage: {
          uploads: { size: uploadsSize, formatted: formatSize(uploadsSize) },
          backups: { size: backupsSize, formatted: formatSize(backupsSize) },
          temp: { size: tempSize, formatted: formatSize(tempSize) }
        },
        cache: cacheStats
      }
    });
  } catch (err) {
    console.error('[maintenance] System info error:', err);
    res.status(500).json({ success: false, error: '获取系统信息失败: ' + err.message });
  }
});

// POST - Clean temp files
router.post('/maintenance/clean-temp', isAuthenticated, isSuperAdmin, (req, res) => {
  try {
    const projectRoot = require('../../../core/infra/app-root').projectRoot;
    const tempDirs = ['temp_update', 'temp'];
    let totalCleaned = 0;

    for (const dir of tempDirs) {
      const tempPath = path.join(projectRoot, dir);
      if (fs.existsSync(tempPath)) {
        const size = getDirSize(tempPath);
        fs.rmSync(tempPath, { recursive: true, force: true });
        totalCleaned += size;
      }
    }

    // Clean old log files (older than 30 days)
    const logsDir = path.join(projectRoot, 'logs');
    if (fs.existsSync(logsDir)) {
      const now = Date.now();
      const thirtyDays = 30 * 24 * 60 * 60 * 1000;
      const files = fs.readdirSync(logsDir);
      for (const file of files) {
        const filePath = path.join(logsDir, file);
        const stat = fs.statSync(filePath);
        if (now - stat.mtimeMs > thirtyDays) {
          totalCleaned += stat.size;
          fs.unlinkSync(filePath);
        }
      }
    }

    try {
      logActivity(req.db, {
        user_id: req.session.user.id,
        username: req.session.user.username,
        action: 'clean_temp',
        target_type: 'system',
        target_title: '清理临时文件',
        detail: `用户 ${req.session.user.username} 清理了临时文件，释放 ${formatSize(totalCleaned)}`,
        ip: req.ip
      });
    } catch (logErr) {
      console.error('[maintenance] logActivity error:', logErr.message);
    }

    res.json({
      success: true,
      message: `临时文件已清理，释放 ${formatSize(totalCleaned)}`,
      cleaned: totalCleaned,
      cleanedFormatted: formatSize(totalCleaned)
    });
  } catch (err) {
    console.error('[maintenance] Clean temp error:', err);
    res.status(500).json({ success: false, error: '清理临时文件失败: ' + err.message });
  }
});

// POST - Clean activity logs
router.post('/maintenance/clean-logs', isAuthenticated, isSuperAdmin, (req, res) => {
  try {
    const db = req.db;
    const { days = 30 } = req.body;

    const countBefore = queryOne(db, 'SELECT COUNT(*) as count FROM activity_logs')?.count || 0;

    db.run(`DELETE FROM activity_logs WHERE created_at < datetime('now', '-${parseInt(days)} days')`);
    saveDatabase();

    const countAfter = queryOne(db, 'SELECT COUNT(*) as count FROM activity_logs')?.count || 0;
    const deleted = countBefore - countAfter;

    try {
      logActivity(db, {
        user_id: req.session.user.id,
        username: req.session.user.username,
        action: 'clean_logs',
        target_type: 'system',
        target_title: '清理日志',
        detail: `用户 ${req.session.user.username} 清理了 ${days} 天前的活动日志，删除 ${deleted} 条记录`,
        ip: req.ip
      });
    } catch (logErr) {
      console.error('[maintenance] logActivity error:', logErr.message);
    }

    res.json({
      success: true,
      message: `已清理 ${days} 天前的活动日志`,
      deleted,
      remaining: countAfter
    });
  } catch (err) {
    console.error('[maintenance] Clean logs error:', err);
    res.status(500).json({ success: false, error: '清理日志失败: ' + err.message });
  }
});

// POST - Optimize database
router.post('/maintenance/optimize-db', isAuthenticated, isSuperAdmin, (req, res) => {
  try {
    const db = req.db;
    const projectRoot = require('../../../core/infra/app-root').projectRoot;
    const dbPath = path.join(projectRoot, 'database.sqlite');

    const sizeBefore = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;

    // Run VACUUM to optimize database
    db.run('VACUUM');
    saveDatabase();

    const sizeAfter = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
    const saved = sizeBefore - sizeAfter;

    try {
      logActivity(db, {
        user_id: req.session.user.id,
        username: req.session.user.username,
        action: 'optimize_db',
        target_type: 'system',
        target_title: '优化数据库',
        detail: `用户 ${req.session.user.username} 优化了数据库，释放 ${formatSize(saved)}`,
        ip: req.ip
      });
    } catch (logErr) {
      console.error('[maintenance] logActivity error:', logErr.message);
    }

    res.json({
      success: true,
      message: '数据库优化完成',
      sizeBefore: formatSize(sizeBefore),
      sizeAfter: formatSize(sizeAfter),
      saved: formatSize(saved)
    });
  } catch (err) {
    console.error('[maintenance] Optimize DB error:', err);
    res.status(500).json({ success: false, error: '优化数据库失败: ' + err.message });
  }
});

// GET - 扫描数据库重复记录（只读）
router.get('/maintenance/dedup/scan', isAuthenticated, isSuperAdmin, (req, res) => {
  try {
    const db = req.db;
    const rawTables = typeof req.query.tables === 'string' && req.query.tables.trim()
      ? req.query.tables.split(',').map(s => s.trim()).filter(Boolean)
      : null;
    const strategy = ['default', 'keep_oldest', 'keep_newest'].includes(req.query.strategy)
      ? req.query.strategy
      : 'default';

    const report = scanDuplicates(db, { tables: rawTables, strategy });
    res.json({ success: true, data: report });
  } catch (err) {
    console.error('[maintenance] Dedup scan error:', err);
    res.status(500).json({ success: false, error: '扫描重复数据失败: ' + err.message });
  }
});

// POST - 执行数据库去重（默认先自动备份，单事务安全迁移外键并删除冗余记录）
router.post('/maintenance/dedup/execute', isAuthenticated, isSuperAdmin, async (req, res) => {
  try {
    const db = req.db;
    const body = req.body || {};
    const tables = Array.isArray(body.tables) && body.tables.length > 0
      ? body.tables.map(t => String(t).trim()).filter(Boolean)
      : null;
    const strategy = ['default', 'keep_oldest', 'keep_newest'].includes(body.strategy)
      ? body.strategy
      : 'default';
    const dryRun = Boolean(body.dryRun);
    const autoBackup = body.autoBackup !== false;

    let backupName = '';
    if (!dryRun && autoBackup) {
      const backupRes = await performScheduledBackup(db, 'database', '');
      if (!backupRes.success) {
        return res.status(500).json({
          success: false,
          error: '去重前自动备份数据库失败，已安全中止操作: ' + (backupRes.error || '未知错误')
        });
      }
      backupName = backupRes.backupName;
    }

    const result = executeDeduplication(db, { tables, strategy, dryRun });

    if (!dryRun) {
      settingsCache.flush();
      queryCache.flush();
      pageCache.flush();
      clearUploadDecisionCache();
      try { require('../../../core/security/auth').invalidateUserPermCache(); } catch (e) { /* ignore */ }

      try {
        const touched = result.tableReports
          .filter(r => r.deletedRows > 0)
          .map(r => `${r.table}(-${r.deletedRows})`)
          .join(', ');
        logActivity(db, {
          user_id: req.session.user.id,
          username: req.session.user.username,
          action: 'dedup_db',
          target_type: 'system',
          target_title: '数据库去重',
          detail: `清理重复组 ${result.totalGroupsMerged} 组，删除冗余 ${result.totalDeletedRows} 条，迁移关联 ${result.totalReboundRows} 条` +
            (touched ? ` [${touched}]` : '') +
            (backupName ? `，自动备份：${backupName}` : ''),
          ip: req.ip
        });
      } catch (logErr) {
        console.error('[maintenance] dedup logActivity error:', logErr.message);
      }
    }

    res.json({
      success: true,
      backupName,
      data: result,
      message: dryRun
        ? `演练完成：可合并 ${result.totalGroupsMerged} 组，预计清理 ${result.totalDeletedRows} 条重复记录`
        : `去重完成：合并 ${result.totalGroupsMerged} 组，清理 ${result.totalDeletedRows} 条重复记录` +
          (result.totalReboundRows > 0 ? `，安全迁移关联 ${result.totalReboundRows} 条` : '')
    });
  } catch (err) {
    console.error('[maintenance] Dedup execute error:', err);
    res.status(500).json({ success: false, error: '执行数据库去重失败: ' + err.message });
  }
});

// GET - Scheduled backup settings
router.get('/maintenance/scheduled-backup', isAuthenticated, isSuperAdmin, (req, res) => {
  try {
    const db = req.db;
    const settings = {};
    const keys = ['scheduled_backup_enabled', 'scheduled_backup_cron', 'scheduled_backup_type', 'scheduled_backup_notify_email'];
    for (const key of keys) {
      const row = queryOne(db, `SELECT setting_value FROM settings WHERE setting_key = '${key}'`);
      settings[key] = row?.setting_value || '';
    }

    res.json({
      success: true,
      data: {
        enabled: settings.scheduled_backup_enabled === 'true',
        cron: settings.scheduled_backup_cron || '0 3 * * *',
        type: settings.scheduled_backup_type || 'database',
        notifyEmail: settings.scheduled_backup_notify_email || ''
      }
    });
  } catch (err) {
    console.error('[maintenance] Get scheduled backup error:', err);
    res.status(500).json({ success: false, error: '获取定时备份设置失败: ' + err.message });
  }
});

// POST - Update scheduled backup settings
router.post('/maintenance/scheduled-backup', isAuthenticated, isSuperAdmin, (req, res) => {
  try {
    const db = req.db;
    const { enabled, cron: cronExpr, type, notifyEmail } = req.body;

    // Validate cron expression
    if (enabled && !cron.validate(cronExpr)) {
      return res.status(400).json({ success: false, error: '无效的 Cron 表达式' });
    }

    const settingsToUpdate = [
      { key: 'scheduled_backup_enabled', value: enabled ? 'true' : 'false' },
      { key: 'scheduled_backup_cron', value: cronExpr || '0 3 * * *' },
      { key: 'scheduled_backup_type', value: type || 'database' },
      { key: 'scheduled_backup_notify_email', value: notifyEmail || '' }
    ];

    for (const { key, value } of settingsToUpdate) {
      const existing = queryOne(db, `SELECT id FROM settings WHERE setting_key = '${key}'`);
      if (existing) {
        db.run('UPDATE settings SET setting_value = ? WHERE setting_key = ?', [value, key]);
      } else {
        db.run('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?)', [key, value]);
      }
    }
    saveDatabase();
    settingsCache.delete('settings');

    // Reinitialize scheduled backup
    initScheduledBackup(db);

    try {
      logActivity(db, {
        user_id: req.session.user.id,
        username: req.session.user.username,
        action: 'update_scheduled_backup',
        target_type: 'system',
        target_title: '定时备份',
        detail: `用户 ${req.session.user.username} ${enabled ? '启用' : '禁用'}了定时备份，类型: ${type}，Cron: ${cronExpr}`,
        ip: req.ip
      });
    } catch (logErr) {
      console.error('[maintenance] logActivity error:', logErr.message);
    }

    res.json({
      success: true,
      message: enabled ? '定时备份已启用' : '定时备份已禁用'
    });
  } catch (err) {
    console.error('[maintenance] Update scheduled backup error:', err);
    res.status(500).json({ success: false, error: '更新定时备份设置失败: ' + err.message });
  }
});

// POST - Manual backup with options
router.post('/maintenance/backup-now', isAuthenticated, isSuperAdmin, async (req, res) => {
  try {
    const db = req.db;
    const { type = 'database', sendNotification = false } = req.body;

    const result = await performScheduledBackup(db, type, sendNotification ? (req.body.notifyEmail || '') : '');

    try {
      logActivity(db, {
        user_id: req.session.user.id,
        username: req.session.user.username,
        action: 'manual_backup',
        target_type: 'system',
        target_title: '手动备份',
        detail: `用户 ${req.session.user.username} 执行了手动备份，类型: ${type}`,
        ip: req.ip
      });
    } catch (logErr) {
      console.error('[maintenance] logActivity error:', logErr.message);
    }

    if (result.success) {
      res.json({
        success: true,
        message: `备份创建成功: ${result.backupName}`,
        backupName: result.backupName,
        size: formatSize(result.size)
      });
    } else {
      res.status(500).json({ success: false, error: '备份失败: ' + result.error });
    }
  } catch (err) {
    console.error('[maintenance] Backup now error:', err);
    res.status(500).json({ success: false, error: '备份失败: ' + err.message });
  }
});

module.exports = router;
module.exports.initScheduledBackup = initScheduledBackup;
