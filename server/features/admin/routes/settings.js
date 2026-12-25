/**
 * 网站设置路由（后台，仅超管/设置管理权限）
 * 模块：
 *   GET  /admin/settings               —— 设置页（含用户权限列表）
 *   POST /admin/settings               —— 保存基础设置+SMTP+CDN（smtp_pass 加密存储，留空不覆盖）
 *   POST /admin/settings/test-smtp     —— 测试 SMTP 连接
 *   POST /admin/settings/test-cdn      —— 测试 CDN 连通性
 *   POST /admin/upload-background      —— 上传背景图
 *   POST /admin/upload-logo            —— 上传 Logo
 *   GET  /admin/settings/backup        —— 导出配置备份（剔除敏感项）
 *   GET  /admin/settings/backup/list   —— 备份列表
 *   POST /admin/settings/backup/restore—— 恢复配置（禁止恢复敏感项；路径穿越防护）
 *   DELETE /admin/settings/backup/:filename —— 删除备份文件
 *   GET/POST /admin/settings/oauth     —— 第三方登录配置（client_secret 掩码回显）
 *   POST /admin/settings/vacuum        —— VACUUM + ANALYZE 优化
 * 安全要点：敏感 key（smtp_pass 等）以 ENC: 密文存储；备份导出/恢复双向过滤敏感项；
 *           备份文件路径校验防穿越；OAuth secret 永不回显明文。
 */

const express = require('express');
const router = express.Router();
const { isAuthenticated, hasPermission, isSuperAdmin } = require('../../../core/security/auth');
const { saveDatabase, queryAll, queryOne } = require('../../../core/db/database');
const { logActivity } = require('../../../core/infra/activity');
const { testSmtpConfig, normalizeSmtpHost } = require('../../../core/infra/mailer');
const { encrypt } = require('../../../core/infra/crypto-secure');
const { settingsCache } = require('../../../core/infra/cache');
const { upload } = require('./upload');
const cdnConfig = require('../../../../cdn-config');
const { getSettings, upsertSettings } = require('../../../core/utils/settings');
const {
  DEFAULT_ICP_LINK,
  MPS_QUERY_PREFIX,
  sanitizeHttpUrl,
  extractPoliceCode,
  normalizePoliceBeian
} = require('../../../core/utils/beian');
const { backupDir } = require('../../../core/infra/app-root');
const { sanitize } = require('../../../core/utils/html-sanitizer');

// ============ 网站设置 ============

// 设置页：读取全部设置 + 当前用户权限点（需 settings.manage）
router.get('/settings', isAuthenticated, hasPermission('settings.manage'), (req, res) => {
  const db = req.db;
  const settingsObj = getSettings(db);

  // 获取用户权限（本路由已由 isSuperAdmin 限定为超级管理员，全量权限；不再按 admin 角色直通）
  let permissions;
  if (req.session.user.role === 'super_admin') {
    permissions = queryAll(db, 'SELECT perm_key FROM permissions').map(p => p.perm_key);
  } else {
    permissions = queryAll(db, 'SELECT perm_key FROM user_permissions WHERE user_id = ?', [req.session.user.id]).map(p => p.perm_key);
  }

  res.render('admin/settings', {
    user: req.session.user,
    settings: settingsObj,
    success: req.query.success === '1',
    userPermissions: permissions
  });
});

// 保存全部基础设置（幂等 upsert；SMTP 密码单独加密处理）
router.post('/settings', isAuthenticated, hasPermission('settings.manage'), (req, res) => {
  const db = req.db;
  const { site_name, site_description, icp_number, icp_link, footer_text, logo, user_agreement, privacy_policy, delete_account_agreement, welcome_popup_enabled, welcome_popup_title, welcome_popup_content } = req.body;

  const icpVal = String(icp_number || '').trim();
  const icpLinkVal = sanitizeHttpUrl(icp_link, DEFAULT_ICP_LINK);
  const policeProvided = req.body.police_beian !== undefined;
  const policeVal = policeProvided ? normalizePoliceBeian(req.body.police_beian) : undefined;
  const policeCodeVal = policeProvided
    ? (extractPoliceCode(req.body.police_beian_code) || extractPoliceCode(policeVal))
    : undefined;
  const policeLinkVal = policeProvided
    ? (req.body.police_beian_link
      ? sanitizeHttpUrl(req.body.police_beian_link, policeCodeVal ? (MPS_QUERY_PREFIX + policeCodeVal) : '')
      : (policeCodeVal ? (MPS_QUERY_PREFIX + policeCodeVal) : ''))
    : undefined;

  upsertSettings(db, {
    site_name: site_name || '',
    site_description: site_description || '',
    icp_beian: icpVal,
    police_beian: policeVal,
    police_beian_code: policeCodeVal,
    police_beian_link: policeLinkVal,
    icp_number: icpVal,
    icp_link: icpLinkVal,
    footer_text: footer_text || '',
    logo: logo || '',
    user_agreement: sanitize(user_agreement),
    privacy_policy: sanitize(privacy_policy),
    delete_account_agreement: sanitize(delete_account_agreement),
    message_popup_enabled: req.body.message_popup_enabled === '1' ? '1' : '0',
    welcome_popup_enabled: req.body.welcome_popup_enabled === '1' ? '1' : '0',
    welcome_popup_title: welcome_popup_title || '欢迎访问',
    welcome_popup_content: sanitize(welcome_popup_content),
    // 允许纯 IP：去掉误填的协议前缀/路径，IPv6 的 [] 包裹也会被规范化
    smtp_host: normalizeSmtpHost(req.body.smtp_host),
    smtp_port: req.body.smtp_port || '465',
    smtp_secure: req.body.smtp_secure || 'true',
    smtp_user: req.body.smtp_user || '',
    smtp_from_name: req.body.smtp_from_name || '',
    smtp_from_email: req.body.smtp_from_email || '',
    smtp_tls_insecure: req.body.smtp_tls_insecure === '1' ? '1' : '0',
    cdn_enabled: req.body.cdn_enabled === '1' ? '1' : '0',
    cdn_provider: req.body.cdn_provider || 'custom',
    cdn_base_url: req.body.cdn_base_url || 'https://dalaowang233.top',
    cdn_version: req.body.cdn_version || '1.0.0'
  });

  // SMTP 密码：仅在填写了新值时加密更新（留空保留原值）
  if (req.body.smtp_pass) {
    db.run('UPDATE settings SET setting_value = ? WHERE setting_key = ?', [encrypt(req.body.smtp_pass), 'smtp_pass']);
    saveDatabase();
  }

  // 重新加载CDN配置（内存态即时生效）
  cdnConfig.loadFromDatabase(db);

  logActivity(db, { user_id: req.session.user.id, username: req.session.user.username, action: 'update', target_type: 'settings', target_id: null, target_title: '网站设置', detail: '更新了网站基本设置、SMTP配置和CDN配置', ip: req.ip });
  res.redirect('/admin/settings?success=1');
});

// ============ SMTP 配置测试 ============

// 测试SMTP连接（用表单即时值，不落库）
router.post('/settings/test-smtp', isAuthenticated, hasPermission('settings.manage'), async (req, res) => {
  const { smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass, smtp_tls_insecure } = req.body;
  const host = normalizeSmtpHost(smtp_host);

  if (!host || !smtp_user || !smtp_pass) {
    return res.status(400).json({ success: false, error: '请填写完整的SMTP配置信息（服务器地址、用户名、密码）' });
  }

  try {
    const result = await testSmtpConfig({
      host,
      port: parseInt(smtp_port) || 465,
      secure: smtp_secure === 'true' || smtp_port === '465',
      user: smtp_user,
      pass: smtp_pass,
      tlsInsecure: smtp_tls_insecure === '1' || smtp_tls_insecure === 'true'
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// ============ CDN 配置测试 ============

// 测试CDN连接：请求 {cdn_base_url}/css/style.css?v={版本} 检查响应头（识别 Cloudflare 与缓存状态）
// 增强：带上版本参数模拟真实资源请求；测响应耗时；区分资源不可用/超时/DNS失败等错误并给出排查提示
router.post('/settings/test-cdn', isAuthenticated, hasPermission('settings.manage'), async (req, res) => {
  const { cdn_base_url } = req.body;

  if (!cdn_base_url) {
    return res.status(400).json({ success: false, error: '请填写CDN域名' });
  }

  const https = require('https');
  const http = require('http');

  try {
    const parsedUrl = new URL(cdn_base_url);
    const protocol = parsedUrl.protocol === 'https:' ? https : http;

    // 带上版本参数模拟真实资源请求，校验 CDN 是否回源可拿到静态文件
    const testUrl = `${cdn_base_url}/css/style.css?v=${Date.now()}`;
    const startTime = Date.now();

    const result = await new Promise((resolve, reject) => {
      const req = protocol.get(testUrl, { timeout: 10000 }, (response) => {
        response.resume(); // 丢弃响应体，仅读取响应头（连接建立、状态码、缓存标记）
        response.on('end', () => {
          resolve({
            statusCode: response.statusCode,
            headers: response.headers,
            timeMs: Date.now() - startTime,
            cacheStatus: response.headers['cf-cache-status'] || response.headers['x-cache'] || response.headers['x-cache-status'] || 'N/A',
            cacheControl: response.headers['cache-control'] || 'N/A',
            server: response.headers['server'] || 'N/A'
          });
        });
      });

      req.on('error', (error) => {
        reject(new Error(`连接失败: ${error.message}`));
      });

      req.on('timeout', () => {
        req.destroy();
        reject(new Error('连接超时'));
      });
    });

    // 资源不可用（404/403/5xx 等）时给出可操作提示
    if (result.statusCode >= 400) {
      const statusHint = result.statusCode === 404
        ? '未找到 /css/style.css，请确认静态文件已同步到CDN源站'
        : result.statusCode === 403
          ? '被CDN拒绝访问，请检查防盗链/鉴权/HTTPS证书配置'
          : '请检查CDN回源配置';
      return res.status(200).json({ success: false, error: `CDN可连接但资源不可用，状态码: ${result.statusCode}（${statusHint}）`, detail: result });
    }

    const isCloudflare = String(result.server).toLowerCase() === 'cloudflare';
    const cacheHint = result.cacheControl && result.cacheControl.includes('immutable')
      ? '，缓存策略正确（immutable）'
      : '，注意：未检测到长缓存头（建议CDN缓存配置 max-age >= 30天）';
    const message = `CDN连接成功${isCloudflare ? '（Cloudflare）' : ''}，状态码: ${result.statusCode}，耗时: ${result.timeMs}ms，缓存状态: ${result.cacheStatus}${cacheHint}`;

    res.json({ success: true, message: message, detail: { ...result, isCloudflare } });
  } catch (err) {
    // 区分常见错误类型，给出可操作的排查建议
    const msg = err.message || '';
    let hint = '';
    if (msg.includes('ENOTFOUND') || msg.includes('EAI_AGAIN')) hint = '（DNS解析失败，请检查CDN域名解析是否已生效）';
    else if (msg.includes('ECONNREFUSED')) hint = '（连接被拒绝，请确认CDN域名可正常访问）';
    else if (msg.includes('CERT') || msg.includes('certificate')) hint = '（HTTPS证书异常，请检查CDN证书配置）';
    res.status(400).json({ success: false, error: msg + hint });
  }
});

// ============ CDN 缓存版本刷新 ============

// 一键刷新CDN缓存版本：将 cdn_version 更新为时间戳，所有静态资源 URL 立即换版本号，强制 CDN/浏览器回源拉新
router.post('/settings/cdn-refresh-version', isAuthenticated, hasPermission('settings.manage'), (req, res) => {
  const db = req.db;
  // yyyyMMddHHmmss 时间戳版本号（如 20260920153000）
  const newVersion = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);

  db.run('UPDATE settings SET setting_value = ? WHERE setting_key = ?', [newVersion, 'cdn_version']);
  saveDatabase();
  settingsCache.delete('settings:all');
  cdnConfig.loadFromDatabase(db); // 内存态即时生效，无需重启

  logActivity(db, {
    user_id: req.session.user.id,
    username: req.session.user.username,
    action: 'update',
    target_type: 'settings',
    target_id: null,
    target_title: '网站设置',
    detail: '一键刷新CDN缓存版本: ' + newVersion,
    ip: req.ip
  });

  res.json({ success: true, version: newVersion, message: 'CDN 缓存版本已刷新为 ' + newVersion });
});

// 上传背景图（写入 settings.background_image）
router.post('/upload-background', isAuthenticated, hasPermission('settings.manage'), upload.single('background'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: '没有上传文件' });
  }

  const db = req.db;
  const filePath = '/uploads/' + req.file.filename;

  db.run('UPDATE settings SET setting_value = ? WHERE setting_key = ?', [filePath, 'background_image']);

  saveDatabase();
  res.json({ success: true, path: filePath });
});

// 上传 Logo（写入 settings.logo）
router.post('/upload-logo', isAuthenticated, hasPermission('settings.manage'), upload.single('logo'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: '没有上传文件' });
  }

  const db = req.db;
  const filePath = '/uploads/' + req.file.filename;

  db.run('UPDATE settings SET setting_value = ? WHERE setting_key = ?', [filePath, 'logo']);

  saveDatabase();
  res.json({ success: true, path: filePath });
});

// ============ 系统配置备份与恢复 ============
const fs = require('fs');
const path = require('path');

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

    res.json({ success: true, message: '配置备份成功', filename: filename, filepath: filepath });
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

  try {
    const data = JSON.parse(fs.readFileSync(filepath, 'utf-8'));

    if (!data.settings || !Array.isArray(data.settings)) {
      return res.status(400).json({ error: '备份文件格式无效' });
    }

    let restored = 0;
    let skipped = 0;
    db.run('BEGIN TRANSACTION');
    try {
      data.settings.forEach(function(setting) {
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

  try {
    fs.unlinkSync(filepath);
    res.json({ success: true, message: '备份文件已删除' });
  } catch (err) {
    res.status(500).json({ error: '删除失败: ' + err.message });
  }
});

// ============ 第三方登录设置 ============

// OAuth 配置页：client_secret 解密后掩码回显（避免页面源码暴露明文）
router.get('/settings/oauth', isAuthenticated, hasPermission('settings.manage'), (req, res) => {
  const db = req.db;
  const { initDefaultProviders } = require('../../../peripheral/adapters/oauth.routes');
  const { decrypt } = require('../../../core/infra/crypto-secure');
  try { initDefaultProviders(db); } catch (e) { /* 忽略 */ }

  const providers = queryAll(db, 'SELECT * FROM oauth_providers ORDER BY sort_order ASC');

  const MASKED = '__MASKED_OAUTH_SECRET__';
  const maskedProviders = providers.map(p => {
    let secret = p.client_secret || '';
    if (secret && secret.startsWith('ENC:')) {
      try { secret = decrypt(secret); } catch (e) { secret = ''; }
    }
    return {
      ...p,
      client_secret: secret ? MASKED : ''
    };
  });

  res.render('admin/settings-oauth', {
    user: req.session.user,
    providers: maskedProviders,
    success: req.query.success === '1'
  });
});

// 保存 OAuth 配置（支持多 provider 批量提交；掩码值不覆盖原 secret）
router.post('/settings/oauth', isAuthenticated, hasPermission('settings.manage'), (req, res) => {
  const db = req.db;
  const { encrypt } = require('../../../core/infra/crypto-secure');
  const { provider_id, client_id, client_secret, redirect_uri, is_enabled } = req.body;

  // 处理多个provider的更新（Express 同名表单字段→数组）
  const providerIds = Array.isArray(provider_id) ? provider_id : [provider_id];
  const clientIds = Array.isArray(client_id) ? client_id : [client_id];
  const clientSecrets = Array.isArray(client_secret) ? client_secret : [client_secret];
  const redirectUris = Array.isArray(redirect_uri) ? redirect_uri : [redirect_uri];
  const enabledStates = Array.isArray(is_enabled) ? is_enabled : [is_enabled];

  const MASKED = '__MASKED_OAUTH_SECRET__';

  for (let i = 0; i < providerIds.length; i++) {
    const id = providerIds[i];
    const cid = clientIds[i] || '';
    const csecret = clientSecrets[i] || '';
    const ruri = redirectUris[i] || '';
    const enabled = enabledStates.includes(id) ? 1 : 0;

    // 掩码占位符：用户未修改该 secret，保留数据库原值（不覆盖）
    if (csecret === MASKED) {
      db.run('UPDATE oauth_providers SET client_id = ?, redirect_uri = ?, is_enabled = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [cid, ruri, enabled, id]);
    } else {
      // 新值或空值：加密后存储（空串直接存空串，不加密）
      const storedSecret = csecret ? encrypt(csecret) : '';
      db.run('UPDATE oauth_providers SET client_id = ?, client_secret = ?, redirect_uri = ?, is_enabled = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [cid, storedSecret, ruri, enabled, id]);
    }
  }

  saveDatabase();

  logActivity(db, {
    user_id: req.session.user.id,
    username: req.session.user.username,
    action: 'update_oauth',
    target_type: 'settings',
    detail: '更新第三方登录配置',
    ip: req.ip
  });

  res.redirect('/admin/settings/oauth?success=1');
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
