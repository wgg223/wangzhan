/**
 * 第三方登录（OAuth）配置子路由（后台）
 * 从 settings.js 拆分而来，保持全部原有路由路径、掩码回显与 AES 加密存储：
 *   GET  /admin/settings/oauth —— OAuth 配置页（client_secret 掩码回显）
 *   POST /admin/settings/oauth —— 保存多提供商 OAuth 配置（掩码占位不覆盖原密文）
 */
const express = require('express');
const router = express.Router();
const { isAuthenticated, hasPermission } = require('../../../core/security/auth');
const { saveDatabase, queryAll } = require('../../../core/db/database');
const { logActivity } = require('../../../core/infra/activity');
const { encrypt, decrypt } = require('../../../core/infra/crypto-secure');

const MASKED = '__MASKED_OAUTH_SECRET__';

// OAuth 配置页：client_secret 解密后掩码回显（避免页面源码暴露明文）
router.get('/settings/oauth', isAuthenticated, hasPermission('settings.manage'), (req, res) => {
  const db = req.db;
  const { initDefaultProviders } = require('../../../peripheral/adapters/oauth.routes');
  try { initDefaultProviders(db); } catch (e) { /* 忽略 */ }

  const providers = queryAll(db, 'SELECT * FROM oauth_providers ORDER BY sort_order ASC');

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
  const { provider_id, client_id, client_secret, redirect_uri, is_enabled } = req.body;

  // 处理多个provider的更新（Express 同名表单字段→数组）
  const providerIds = Array.isArray(provider_id) ? provider_id : [provider_id];
  const clientIds = Array.isArray(client_id) ? client_id : [client_id];
  const clientSecrets = Array.isArray(client_secret) ? client_secret : [client_secret];
  const redirectUris = Array.isArray(redirect_uri) ? redirect_uri : [redirect_uri];
  const enabledStates = Array.isArray(is_enabled) ? is_enabled : [is_enabled];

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

module.exports = router;
