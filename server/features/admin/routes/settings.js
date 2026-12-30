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
const { isAuthenticated, hasPermission, getUserPermKeys } = require('../../../core/security/auth');
const { safeRequest } = require('../../../core/utils/safe-fetch');
const { saveDatabase, queryAll } = require('../../../core/db/database');
const { logActivity } = require('../../../core/infra/activity');
const { normalizeSmtpHost } = require('../../../core/infra/mailer');
const { handleTestSmtp } = require('./settings-smtp');
const settingsBackupRouter = require('./settings-backup');
const settingsOauthRouter = require('./settings-oauth');
const { encrypt } = require('../../../core/infra/crypto-secure');
const { settingsCache } = require('../../../core/infra/cache');
const { upload, verifyUploadedMagicBytes } = require('./upload');
const cdnConfig = require('../../../../cdn-config');
const { getSettings, upsertSettings } = require('../../../core/utils/settings');
const {
  DEFAULT_ICP_LINK,
  MPS_QUERY_PREFIX,
  sanitizeHttpUrl,
  extractPoliceCode,
  normalizePoliceBeian
} = require('../../../core/utils/beian');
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
    permissions = getUserPermKeys(db, req.session.user.id);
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
  const { site_name, site_description, icp_number, icp_link, footer_text, logo, user_agreement, privacy_policy, delete_account_agreement, welcome_popup_title, welcome_popup_content } = req.body;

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
    cdn_base_url: req.body.cdn_base_url || '',
    cdn_version: req.body.cdn_version || '1.0.0'
  });

  // SMTP 密码：仅在填写了新值时加密 upsert（留空保留原值，新库无此 key 时也能正常写入）
  if (req.body.smtp_pass) {
    upsertSettings(db, { smtp_pass: encrypt(req.body.smtp_pass) });
  }

  // 重新加载CDN配置（内存态即时生效）
  cdnConfig.loadFromDatabase(db);

  logActivity(db, { user_id: req.session.user.id, username: req.session.user.username, action: 'update', target_type: 'settings', target_id: null, target_title: '网站设置', detail: '更新了网站基本设置、SMTP配置和CDN配置', ip: req.ip });
  res.redirect('/admin/settings?success=1');
});

// ============ SMTP 配置测试 ============

// 测试SMTP连接（复用 settings-smtp.js 中的统一处理函数，用表单即时值，不落库）
router.post('/settings/test-smtp', isAuthenticated, hasPermission('settings.manage'), handleTestSmtp);

// ============ CDN 配置测试 ============

// 测试CDN连接：请求 {cdn_base_url}/css/style.css?v={版本} 检查响应头（识别 Cloudflare 与缓存状态）
// 增强：带上版本参数模拟真实资源请求；测响应耗时；区分资源不可用/超时/DNS失败等错误并给出排查提示
router.post('/settings/test-cdn', isAuthenticated, hasPermission('settings.manage'), async (req, res) => {
  const { cdn_base_url } = req.body;

  if (!cdn_base_url) {
    return res.status(400).json({ success: false, error: '请填写CDN域名' });
  }

  try {
    const base = String(cdn_base_url || '').trim().replace(/\/+$/, '');
    const testUrl = `${base}/css/style.css?v=${Date.now()}`;
    const startTime = Date.now();
    const resp = await safeRequest(testUrl, {
      method: 'GET',
      discardBody: true,
      maxRedirects: 2,
      timeoutMs: 10000
    });
    const respHeaders = resp.headers || {};
    const result = {
      statusCode: resp.status,
      headers: respHeaders,
      timeMs: Date.now() - startTime,
      cacheStatus: respHeaders['cf-cache-status'] || respHeaders['x-cache'] || respHeaders['x-cache-status'] || 'N/A',
      cacheControl: respHeaders['cache-control'] || 'N/A',
      server: respHeaders['server'] || 'N/A'
    };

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
router.post('/upload-background', isAuthenticated, hasPermission('settings.manage'), upload.single('background'), verifyUploadedMagicBytes(['jpeg', 'png', 'gif', 'webp']), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: '没有上传文件' });
  }

  const db = req.db;
  const filePath = '/uploads/' + req.file.filename;

  db.run('UPDATE settings SET setting_value = ? WHERE setting_key = ?', [filePath, 'background_image']);

  saveDatabase();
  settingsCache.delete('settings:all');
  res.json({ success: true, path: filePath });
});

// 上传 Logo（写入 settings.logo）
router.post('/upload-logo', isAuthenticated, hasPermission('settings.manage'), upload.single('logo'), verifyUploadedMagicBytes(['jpeg', 'png', 'gif', 'webp']), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: '没有上传文件' });
  }

  const db = req.db;
  const filePath = '/uploads/' + req.file.filename;

  db.run('UPDATE settings SET setting_value = ? WHERE setting_key = ?', [filePath, 'logo']);

  saveDatabase();
  settingsCache.delete('settings:all');
  res.json({ success: true, path: filePath });
});

// 挂载已拆分的配置备份/数据库优化与 OAuth 配置子路由（URL 与权限保持不变）
router.use(settingsBackupRouter);
router.use(settingsOauthRouter);

module.exports = router;
