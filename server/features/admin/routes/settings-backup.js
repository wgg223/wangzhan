/**
 * 系统配置备份/恢复与数据库优化子路由（后台）
 * 从 settings.js 拆分而来，保持全部原有路由路径、鉴权与路径穿越防护：
 *   GET    /admin/settings/backup            —— 导出配置备份（剔除敏感项，不泄露服务器绝对路径）
 *   GET    /admin/settings/backup/list       —— 备份列表
 *   POST   /admin/settings/backup/restore    —— 恢复配置（事务执行、禁止恢复敏感项、realpathSync 防穿越）
 *   DELETE /admin/settings/backup/:filename  —— 删除备份文件（realpathSync 防穿越）
 *   POST   /admin/settings/vacuum            —— VACUUM + ANALYZE 优化
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const { isAuthenticated, hasPermission } = require('../../../core/security/auth');
const { saveDatabase, queryAll } = require('../../../core/db/database');
const { logActivity } = require('../../../core/infra/activity');
const { settingsCache } = require('../../../core/infra/cache');

// 敏感配置项黑名单：导出时剔除、恢复时禁止覆盖
const SENSITIVE_SETTING_KEYS = [
  'smtp_pass', 'smtp_user', 'ai_api_key', 'ai_chat_api_key',
  'session_secret', 'data_encryption_key', 'jwt_secret'
];

function isSensitiveSettingKey(key) {
  if (!key) return true;
  if (SENSITIVE_SETTING_KEYS.includes(key)) return true;
  // 通配：任何以 _pass / _secret / _key / _token 结尾的 key
  return /_(pass|secret|key|token)$/i.test(key);
}

// 导出配置备份为 JSON（剔除敏感字段，防泄露凭据）
router.get('/settings/backup', isAuthenticated, hasPermission('data.manage'), (req, res) => {
  const db = req.db;
  try {
    const allSettings = queryAll(db, 'SELECT * FROM settings');
    const settings = allSettings.filter(s => !isSensitiveSettingKey(s.setting_key));
    const backupDir = require('../../../core/infra/app-root').backupDir;
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `settings-backup-${timestamp}.json`;
    const filepath = path.join(backupDir, filename);

    const backupData = {
      version: '1.0',
      exportedAt: new Date().toISOString(),
      exportedBy: req.session.user.username,
      settings: settings
    };

    fs.writeFileSync(filepath, JSON.stringify(backupData, null, 2), 'utf-8');

    logActivity(db, {
      user_id: req.session.user.id,
      username: req.session.user.username,
      action: 'backup',
      target_type: 'settings',
      detail: '创建系统配置备份: ' + filename,
      ip: req.ip
    });

    res.json({ success: true, message: '配置备份成功', filename: filename });
  } catch (err) {
    res.status(500).json({ error: '备份失败: ' + err.message });
  }
});

// 备份文件列表（按创建时间倒序）
router.get('/settings/backup/list', isAuthenticated, hasPermission('data.manage'), (req, res) => {
  const backupDir = require('../../../core/infra/app-root').backupDir;
  try {
    if (!fs.existsSync(backupDir)) {
      return res.json({ success: true, backups: [] });
    }
    const files = fs.readdirSync(backupDir)
      .filter(f => f.startsWith('settings-backup-') && f.endsWith('.json'))
      .map(f => {
        const stats = fs.statSync(path.join(backupDir, f));
        return {
          filename: f,
          size: stats.size,
          createdAt: stats.birthtime || stats.mtime
        };
      })
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    res.json({ success: true, backups: files });
  } catch (err) {
    res.status(500).json({ error: '获取备份列表失败: ' + err.message });
  }
});

// 从备份恢复配置（事务内执行；敏感项跳过；恢复后清设置缓存）
router.post('/settings/backup/restore', isAuthenticated, hasPermission('data.manage'), (req, res) => {
  const db = req.db;
  const { filename } = req.body;

  if (!filename) {
    return res.status(400).json({ error: '请指定备份文件' });
  }

  const backupDir = path.resolve(require('../../../core/infra/app-root').backupDir);
  const filepath = path.resolve(backupDir, String(filename));

  // 安全检查：防止路径遍历（filename 含 ../ 时会越出 backupDir）
  if (!filepath.startsWith(backupDir + path.sep)) {
    return res.status(400).json({ error: '无效的备份文件路径' });
  }

  if (!fs.existsSync(filepath)) {
    return res.status(404).json({ error: '备份文件不存在' });
  }

  if (!fs.realpathSync(filepath).startsWith(fs.realpathSync(backupDir) + path.sep)) {
    return res.status(400).json({ error: '无效的备份文件路径' });
  }

  try {
    const data = JSON.parse(fs.readFileSync(filepath, 'utf-8'));

    if (!data.settings || !Array.isArray(data.settings)) {
      return res.status(400).json({ error: '备份文件格式无效' });
    }

    let restored = 0;
    let skipped = 0;
    db.run('BEGIN TRANSACTION');
    try {
      data.settings.forEach(function (setting) {
        if (setting.setting_key && setting.setting_value !== undefined) {
          // 安全：禁止从备份恢复敏感配置项（smtp_pass 等），防止恶意备份注入凭据
          if (isSensitiveSettingKey(setting.setting_key)) {
            skipped++;
            return;
          }
          db.run('UPDATE settings SET setting_value = ? WHERE setting_key = ?',
            [setting.setting_value, setting.setting_key]);
          restored++;
        }
      });
      db.run('COMMIT');
    } catch (e) {
      db.run('ROLLBACK');
      throw e;
    }

    saveDatabase();
    settingsCache.delete('settings:all');

    logActivity(db, {
      user_id: req.session.user.id,
      username: req.session.user.username,
      action: 'restore',
      target_type: 'settings',
      detail: '从备份恢复配置: ' + filename + ' (恢复 ' + restored + ' 项, 跳过敏感项 ' + skipped + ')',
      ip: req.ip
    });

    res.json({ success: true, message: '配置恢复成功', restored: restored, skipped: skipped });
  } catch (err) {
    res.status(500).json({ error: '恢复失败: ' + err.message });
  }
});

// 删除备份文件（同样校验路径）
router.delete('/settings/backup/:filename', isAuthenticated, hasPermission('data.manage'), (req, res) => {
  const backupDir = path.resolve(require('../../../core/infra/app-root').backupDir);
  const filename = req.params.filename;
  const filepath = path.resolve(backupDir, String(filename));

  if (!filepath.startsWith(backupDir + path.sep)) {
    return res.status(400).json({ error: '无效的备份文件路径' });
  }

  if (!fs.existsSync(filepath)) {
    return res.status(404).json({ error: '备份文件不存在' });
  }

  if (!fs.realpathSync(filepath).startsWith(fs.realpathSync(backupDir) + path.sep)) {
    return res.status(400).json({ error: '无效的备份文件路径' });
  }

  try {
    fs.unlinkSync(filepath);
    res.json({ success: true, message: '备份文件已删除' });
  } catch (err) {
    res.status(500).json({ error: '删除失败: ' + err.message });
  }
});

// ============ 数据库维护 ============

// 数据库优化：VACUUM（回收空间+整理）+ ANALYZE（更新统计信息）
router.post('/settings/vacuum', isAuthenticated, hasPermission('data.manage'), (req, res) => {
  const db = req.db;

  try {
    db.run('VACUUM');
    db.run('ANALYZE');

    logActivity(db, {
      user_id: req.session.user.id,
      username: req.session.user.username,
      action: 'db_vacuum',
      target_type: 'database',
      detail: '手动优化数据库（VACUUM + ANALYZE）',
      ip: req.ip
    });

    res.json({ success: true, message: '数据库已优化' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
