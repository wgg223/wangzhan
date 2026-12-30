/**
 * 认证与账号路由（Web 端核心认证模块，支持多来源 frontend/admin/app）
 * 页面路由（GET）：/login /register /change-password /change-username
 *   /:source/login /:source/register /:source/forgot-password /:source/change-password
 *   /:source/change-username /:source/force-change-password
 * 接口路由（POST）：/:source/login（限流+异常检测）、/:source/register（含邮箱验证码）
 *   /:source/register/resend-code、/:source/forgot-password/send-code|reset
 *   /:source/change-password、/:source/change-username、/:source/force-change-password
 *   /admin-reset-password/:userId（管理员重置）、/delete-account/send-code、/delete-account
 * 其他：GET /captcha /captcha/json、POST /logout（CSRF 校验）、/2fa/status|setup|verify|disable
 *       GET /admin/login-anomalies（登录异常检测管理）
 * 安全要点：各接口独立限流器；登录异常检测（IP/设备/频率）；验证码防爆破；
 *           密码 bcrypt + SHA-256 旧密码自动升级；改密/改用户名后 token_version 递增；
 *           删除账号需验证码 + 协议确认；2FA 基于 TOTP（服务 two-factor-auth）。
 * 下面代码段内已有的 // ==== 分段注释标注了各功能块，此处不再重复。
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const router = express.Router();
const { generateCaptcha, verifyCaptcha } = require('../../core/infra/captcha');
const { createRateLimiter, loginLimiter, handleRateLimitExceeded } = require('../../core/security/rate-limiter');
const { doubleSubmitCookie } = require('../../core/security/security');
const {
  consumeVerifiedToken,
  createFormGuardToken,
  verifyFormGuard,
  verifyRateLimitPass
} = require('../../core/security/captcha-challenge');
const { resolveBeianInfo } = require('../../core/utils/beian');
const { getSafeReturnTo: commonSafeReturnTo } = require('../../core/utils/common');

// ============ 频率限制器 ============
const registerLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 10,
  message: '注册请求过于频繁，请稍后再试'
});
const sendCodeLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 5,
  message: '验证码发送过于频繁，请稍后再试'
});
const resetPasswordLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 10,
  message: '密码重置尝试过多，请稍后再试'
});
const changePasswordLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 10,
  message: '修改密码尝试过多，请稍后再试'
});

// 支持的邮箱域名白名单（主流邮箱服务商）
const ALLOWED_EMAIL_DOMAINS = [
  'qq.com',
  '163.com',
  '126.com',
  'gmail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'yahoo.com',
  'yahoo.co.jp',
  'icloud.com',
  'me.com',
  'protonmail.com',
  'proton.me',
  'mail.ru',
  'yandex.com',
  'foxmail.com',
  'sina.com',
  'sohu.com',
  'tom.com',
  'aliyun.com',
  '189.cn'
];

// 辅助函数：检查邮箱域名是否在白名单中
function isEmailAllowed(email) {
  const match = email.match(/@([\w.-]+)$/);
  if (!match) return false;
  const domain = match[1].toLowerCase();
  return ALLOWED_EMAIL_DOMAINS.includes(domain);
}

const { saveDatabase, queryOne, queryAll, generateUid } = require('../../core/db/database');
const { logActivity } = require('../../core/infra/activity');
const { createNotification } = require('../../core/infra/notify');
const logger = require('../../core/utils/logger');
const { ROLE_HIERARCHY, validatePassword, invalidateUserSessionCache } = require('../../core/security/auth');
const { getMaintenanceStatus } = require('../../core/http/maintenance');
const { getSettings, getImageConfigs } = require('../../core/utils/settings');
const { grantDefaultPermissions } = require('../../core/db/db-helpers');

// 辅助函数：生成随机验证码
function generateCode() {
  return crypto.randomBytes(4).toString('hex');
}

// 辅助函数：检查SMTP是否配置
function isSmtpConfigured(db) {
  try {
    const { queryOne } = require('../../core/db/database');
    const smtpHost = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'smtp_host'");
    const smtpUser = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'smtp_user'");
    const smtpPass = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'smtp_pass'");
    return smtpHost && smtpHost.setting_value && smtpUser && smtpUser.setting_value && smtpPass && smtpPass.setting_value;
  } catch (err) {
    return false;
  }
}

// 辅助函数：发送邮件验证码
function sendEmailCode(db, email, code, callback) {
  try {
    const { sendMail, buildResetPasswordEmail } = require('../../core/infra/mailer');
    sendMail(db, {
      to: email,
      subject: '密码重置验证码',
      html: buildResetPasswordEmail(code)
    })
      .then(() => { callback(null); })
      .catch((err) => { console.error('邮件发送失败:', err.message); callback(err); });
  } catch (err) {
    console.error('邮件模块加载失败:', err.message);
    callback(err);
  }
}

// 辅助函数：发送注册验证码邮件
function sendRegisterVerifyCode(db, email, code, username, callback) {
  try {
    const { sendMail, buildRegisterVerificationEmail } = require('../../core/infra/mailer');
    sendMail(db, {
      to: email,
      subject: '注册验证码',
      html: buildRegisterVerificationEmail(code, username)
    })
      .then(() => { callback(null); })
      .catch((err) => { console.error('注册验证码邮件发送失败:', err.message); callback(err); });
  } catch (err) {
    console.error('邮件模块加载失败:', err.message);
    callback(err);
  }
}

// 辅助函数：获取站点元信息（名称/描述/备案号）
function getSiteMeta(db, source) {
  const mainSettings = getSettings(db);
  if (source === 'image-share') {
    const config = getImageConfigs(db);
    const beian = resolveBeianInfo(config, mainSettings);
    return {
      siteName: config.site_name || '图片分享',
      siteDescription: config.site_description || '',
      icpNumber: beian.icpNumber,
      beian
    };
  }
  const beian = resolveBeianInfo(mainSettings);
  return {
    siteName: mainSettings.site_name || '我的站点',
    siteDescription: mainSettings.site_description || '',
    icpNumber: beian.icpNumber,
    beian
  };
}

// 统一认证验证码核验：优先核验多元化一次性 captcha_token，兼容传统会话图形验证码
function verifyAuthCaptcha(req) {
  const captchaToken = req.body && req.body.captcha_token ? String(req.body.captcha_token).trim() : '';
  if (captchaToken && consumeVerifiedToken(req, captchaToken, 'auth')) {
    if (req.session) {
      delete req.session.captchaText;
      delete req.session.captchaExpires;
    }
    return true;
  }
  const storedCaptcha = req.session && req.session.captchaText;
  const captchaExpires = req.session && req.session.captchaExpires;
  const userInput = req.body && req.body.captcha;
  const ok = Boolean(storedCaptcha && captchaExpires && Date.now() <= captchaExpires && verifyCaptcha(userInput, storedCaptcha));
  if (req.session) {
    delete req.session.captchaText;
    delete req.session.captchaExpires;
  }
  return ok;
}

// 辅助函数：根据模式获取标题和副标题
function getModeInfo(mode, source, step) {
  const info = {
    'login': { title: '用户登录', subtitle: '欢迎回来，请登录您的账号' },
    'register': { title: '用户注册', subtitle: '创建一个新账号' },
    'forgot-password': {
      title: step === 'verify' ? '验证码已发送' : '忘记密码',
      subtitle: step === 'verify' ? '请查收邮箱中的验证码并重置密码' : '输入邮箱获取验证码重置密码'
    },
    'change-password': { title: '修改密码', subtitle: '更新您的密码' },
    'change-username': { title: '修改用户名', subtitle: '设置一个新的用户名' },
    'force-change-password': { title: '需要修改密码', subtitle: '请设置一个新密码后继续使用' }
  };
  return info[mode] || info['login'];
}

function issueSessionCaptcha(req) {
  const captcha = generateCaptcha();
  if (req.session) {
    req.session.captchaText = captcha.text;
    req.session.captchaExpires = Date.now() + 5 * 60 * 1000;
  }
  return captcha.data;
}

function getAgreements(db, includeOauth = false) {
  const keys = includeOauth
    ? ['user_agreement', 'privacy_policy', 'oauth_privacy_policy']
    : ['user_agreement', 'privacy_policy'];
  const ph = keys.map(() => '?').join(',');
  const map = {};
  queryAll(db, `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (${ph})`, keys)
    .forEach(r => { map[r.setting_key] = r.setting_value || ''; });
  return {
    userAgreement: map.user_agreement || '',
    privacyPolicy: map.privacy_policy || '',
    oauthPrivacyPolicy: map.oauth_privacy_policy || ''
  };
}

function logAuthActivity(db, req, payload) {
  try {
    logActivity(db, Object.assign({ ip: req.ip }, payload));
  } catch (logErr) {
    console.error('[auth] logActivity 错误:', logErr.message);
  }
}

function renderAuthPage(req, res, mode, source, extra = {}) {
  const db = req.db;
  const meta = getSiteMeta(db, source);
  const step = extra.step !== undefined ? extra.step : null;
  const modeInfo = getModeInfo(mode, source, step);
  return res.render('auth/auth-page', Object.assign({
    layout: false,
    source,
    mode,
    modeTitle: modeInfo.title,
    modeSubtitle: modeInfo.subtitle,
    siteName: meta.siteName,
    siteDescription: meta.siteDescription,
    icpNumber: meta.icpNumber,
    beian: meta.beian,
    error: null,
    success: null,
    user: req.session ? (req.session.user || null) : null,
    username: '',
    step,
    email: '',
    userAgreement: '',
    privacyPolicy: '',
    formGuardToken: createFormGuardToken(),
    csrfToken: (req.session && req.session.doubleSubmitToken) || ''
  }, extra));
}

function applyPasswordUpdate(db, userId, newPassword, extraSetSql) {
  const hashed = bcrypt.hashSync(newPassword, 10);
  const suffix = extraSetSql ? ', ' + extraSetSql : '';
  db.run(`UPDATE users SET password = ?${suffix}, token_version = token_version + 1 WHERE id = ?`, [hashed, userId]);
  saveDatabase();
}

function renderDeleteAccountPage(req, res, baseState, extra = {}) {
  return res.render('frontend/delete-account', Object.assign({
    user: baseState.user,
    settings: res.locals.settings || {},
    error: null,
    success: null,
    step: 'confirm',
    csrfToken: (req.session && req.session.doubleSubmitToken) || '',
    agreementContent: baseState.agreementContent || '',
    smtpConfigured: Boolean(baseState.smtpConfigured),
    userHasEmail: Boolean(baseState.userHasEmail)
  }, extra));
}

// 校验登录后跳转地址：仅允许站内相对路径，非法回退默认页
function getSafeReturnTo(returnTo, source) {
  return commonSafeReturnTo(returnTo, source === 'image-share' ? '/image-share' : '/', 500);
}

// 检查是否需要图形验证码（该 IP 一小时内登录失败达到阈值）
function isCaptchaRequired(db, ip) {
  const recentFails = queryOne(db,
    "SELECT COUNT(*) as count FROM activity_logs WHERE ip = ? AND action = 'login_fail' AND created_at >= datetime('now', '-1 hour')",
    [ip]
  )?.count || 0;
  return recentFails >= 3;
}

// 辅助函数：绑定OAuth到新注册用户
function bindOAuthToUser(db, userId, oauthData) {
  db.run('INSERT INTO user_oauth_bindings (user_id, provider, open_id, access_token, nickname, avatar) VALUES (?, ?, ?, ?, ?, ?)',
    [userId, oauthData.provider, oauthData.userInfo.open_id, oauthData.accessToken, oauthData.userInfo.nickname || '', oauthData.userInfo.avatar || '']);
  if (oauthData.userInfo.avatar) {
    db.run('UPDATE users SET avatar = ? WHERE id = ?', [oauthData.userInfo.avatar, userId]);
  }
}

// ============================================================
// 兼容路由重定向 - 无 source 参数时默认使用 frontend
// ============================================================

// 兼容 /auth/{login,register,change-password,change-username} -> /auth/frontend/*
['/login', '/register', '/change-password', '/change-username'].forEach((p) => {
  router.get(p, (req, res) => res.redirect('/auth/frontend' + p));
});

// ============================================================
// 统一认证页面入口
// ============================================================

// 登录页面
router.get('/:source/login', (req, res) => {
  const { source } = req.params;
  if (!['frontend', 'image-share'].includes(source)) return res.redirect('/');
  const db = req.db;
  const { getEnabledProviders, initDefaultProviders } = require('../../peripheral/adapters/oauth.routes');
  try { initDefaultProviders(db); } catch (e) { /* 初始化失败不影响登录 */ }
  const oauthProviders = getEnabledProviders(db);
  const agreements = getAgreements(db, true);
  const captchaRequired = isCaptchaRequired(db, req.ip);
  const captchaSvg = captchaRequired ? issueSessionCaptcha(req) : '';
  const maintenanceNotice = getMaintenanceStatus().enabled ? '系统维护中，辛苦等待' : null;

  return renderAuthPage(req, res, 'login', source, {
    error: req.query.error || maintenanceNotice,
    success: req.query.success || null,
    userAgreement: agreements.userAgreement,
    privacyPolicy: agreements.privacyPolicy,
    oauthPrivacyPolicy: agreements.oauthPrivacyPolicy,
    oauthProviders,
    captchaRequired,
    captchaSvg,
    returnTo: getSafeReturnTo(req.query.returnTo, source)
  });
});

// 注册页面
router.get('/:source/register', (req, res) => {
  const { source } = req.params;
  if (!['frontend', 'image-share'].includes(source)) return res.redirect('/');
  const db = req.db;
  const agreements = getAgreements(db, false);
  const oauthPending = req.session.oauthPending || null;
  const smtpConfigured = isSmtpConfigured(db);

  if (oauthPending && (req.query.choice || '') !== 'register') {
    return renderAuthPage(req, res, 'register', source, {
      modeTitle: '选择登录方式',
      modeSubtitle: '第三方账号尚未绑定本站账号',
      step: 'oauth-choice',
      userAgreement: agreements.userAgreement,
      privacyPolicy: agreements.privacyPolicy,
      smtpConfigured,
      captchaSvg: '',
      oauthPending
    });
  }

  const showStep = (req.query.step === 'verify' && req.session.tempRegister) ? 'verify' : 'info';
  const tempUsername = req.session.tempRegister
    ? req.session.tempRegister.username
    : (oauthPending ? (oauthPending.userInfo.nickname || '') : '');
  const tempEmail = req.session.tempRegister
    ? req.session.tempRegister.email
    : (oauthPending ? (oauthPending.userInfo.email || '') : '');

  return renderAuthPage(req, res, 'register', source, {
    username: tempUsername,
    step: showStep,
    email: tempEmail,
    userAgreement: agreements.userAgreement,
    privacyPolicy: agreements.privacyPolicy,
    smtpConfigured,
    captchaSvg: showStep === 'info' ? issueSessionCaptcha(req) : '',
    oauthPending
  });
});

// 忘记密码页面
router.get('/:source/forgot-password', (req, res) => {
  const { source } = req.params;
  if (!['frontend', 'image-share'].includes(source)) return res.redirect('/');
  return renderAuthPage(req, res, 'forgot-password', source, {
    step: 'email',
    captchaSvg: issueSessionCaptcha(req)
  });
});

// 修改密码页面
router.get('/:source/change-password', (req, res) => {
  const { source } = req.params;
  if (!['frontend', 'image-share'].includes(source)) return res.redirect('/');
  return renderAuthPage(req, res, 'change-password', source);
});

// 修改用户名页面
router.get('/:source/change-username', (req, res) => {
  const { source } = req.params;
  if (!['frontend', 'image-share'].includes(source)) return res.redirect('/');
  if (!req.session.user) return res.redirect('/auth/' + source + '/login');
  return renderAuthPage(req, res, 'change-username', source);
});

// 强制修改密码页面
router.get('/:source/force-change-password', (req, res) => {
  const { source } = req.params;
  if (!['frontend', 'image-share'].includes(source)) return res.redirect('/');
  if (!req.session.user) return res.redirect('/auth/' + source + '/login');
  return renderAuthPage(req, res, 'force-change-password', source);
});

// ============================================================
// 统一认证处理 - POST
// ============================================================

// 处理登录
router.post('/:source/login', loginLimiter, loginAnomalyDetection, (req, res) => {
  const { source } = req.params;
  if (!['frontend', 'image-share'].includes(source)) return res.redirect('/');
  const { username, password, agree_terms, agree_privacy, remember, returnTo } = req.body;
  const db = req.db;
  const isAjax = req.xhr || (req.headers.accept && req.headers.accept.includes('application/json'));
  const safeReturnTo = getSafeReturnTo(returnTo, source);
  const captchaRequired = isCaptchaRequired(db, req.ip);

  const { getEnabledProviders, initDefaultProviders } = require('../../peripheral/adapters/oauth.routes');
  try { initDefaultProviders(db); } catch (e) { /* 初始化失败不影响登录 */ }
  const oauthProviders = getEnabledProviders(db);
  const agreements = getAgreements(db, true);

  function renderLogin(errorMsg, opts) {
    const options = opts || {};
    if (isAjax) {
      return res.json({
        ok: false,
        error: errorMsg,
        fieldErrors: options.fieldErrors || {},
        captchaRequired,
        totpRequired: options.totpRequired || false
      });
    }
    const captchaSvgOut = options.captchaSvg || (captchaRequired ? issueSessionCaptcha(req) : '');
    return renderAuthPage(req, res, 'login', source, {
      error: errorMsg,
      user: null,
      username: username || '',
      userAgreement: agreements.userAgreement,
      privacyPolicy: agreements.privacyPolicy,
      oauthProviders,
      oauthPrivacyPolicy: agreements.oauthPrivacyPolicy,
      captchaRequired,
      captchaSvg: captchaSvgOut,
      returnTo: safeReturnTo,
      totpRequired: options.totpRequired || false
    });
  }

  const guardCheck = verifyFormGuard(req, db);
  if (!guardCheck.ok) return renderLogin(guardCheck.reason);

  if (captchaRequired && !verifyAuthCaptcha(req)) {
    return renderLogin('验证码错误或已过期，请重试');
  }

  if (agree_terms !== '1' || agree_privacy !== '1') {
    const fieldErrors = {};
    if (agree_terms !== '1') fieldErrors.agree_terms = '请阅读并同意《用户协议》';
    if (agree_privacy !== '1') fieldErrors.agree_privacy = '请阅读并同意《隐私政策》';
    return renderLogin('请阅读并同意用户协议和隐私政策', { fieldErrors });
  }

  if (!username || !password) {
    const fieldErrors = {};
    if (!username) fieldErrors.username = '请输入用户名';
    if (!password) fieldErrors.password = '请输入密码';
    return renderLogin('请输入用户名和密码', { fieldErrors });
  }

  const sourceTitle = source === 'image-share' ? '图片分享' : '主站';
  const user = queryOne(db, 'SELECT * FROM users WHERE username = ?', [username]);
  if (!user) {
    logAuthActivity(db, req, { user_id: 0, username: username || '未知', action: 'login_fail', target_type: 'auth', target_title: sourceTitle, detail: `用户 ${username} 登录失败 - 用户不存在` });
    return renderLogin('用户名或密码错误');
  }

  if (user.status === 'disabled' || user.status === 0 || user.status === 'pending') {
    const reason = user.status === 'pending' ? '账户未激活' : (user.deactivated_at ? '账号已注销' : '账号已被禁用');
    logAuthActivity(db, req, { user_id: user.id, username: user.username, action: 'login_fail', target_type: 'auth', target_title: sourceTitle, detail: `用户 ${user.username} 登录失败 - ${reason}` });
    return renderLogin('用户名或密码错误');
  }

  let loginOk = false;
  let needsShaUpgrade = false;
  if (bcrypt.compareSync(password, user.password)) {
    loginOk = true;
  } else if (crypto.createHash('sha256').update(password).digest('hex') === user.password) {
    loginOk = true;
    needsShaUpgrade = true;
  }

  if (!loginOk) {
    logAuthActivity(db, req, { user_id: user.id, username: user.username, action: 'login_fail', target_type: 'auth', target_title: sourceTitle, detail: `用户 ${user.username} 登录失败 - 密码错误` });
    return renderLogin('用户名或密码错误');
  }

  const maintenance = getMaintenanceStatus();
  if (maintenance.enabled && user.role !== 'super_admin') {
    delete req.session.totpChallenge;
    logAuthActivity(db, req, { user_id: user.id, username: user.username, action: 'login_fail', target_type: 'auth', target_title: sourceTitle, detail: `用户 ${user.username} 登录被拒绝 - 系统维护中，登录服务暂停` });
    return renderLogin('系统维护中，辛苦等待');
  }

  if (user.totp_enabled === 1) {
    const totpCode = req.body.totp_code;
    const challenge = req.session.totpChallenge;
    const challengeValid = challenge && challenge.userId === user.id && challenge.expires > Date.now();
    if (!challengeValid) {
      req.session.totpChallenge = { userId: user.id, expires: Date.now() + 5 * 60 * 1000 };
      return renderLogin('请输入两步验证码', { totpRequired: true });
    }
    if (!totpCode || !verifyTOTP(totpCode, user.totp_secret)) {
      return renderLogin('两步验证码错误，请重试', { totpRequired: true, fieldErrors: { totp_code: '两步验证码错误' } });
    }
    delete req.session.totpChallenge;
  }

  if (needsShaUpgrade) {
    try {
      applyPasswordUpdate(db, user.id, password, 'must_change_password = 1');
      logAuthActivity(db, req, { user_id: user.id, username: user.username, action: 'password_sha', target_type: 'password', target_title: '密码升级', detail: `用户 ${user.username} 的 SHA-256 密码已自动升级为 bcrypt（已要求重设密码）` });
    } catch (upgradeErr) {
      console.error('[auth] SHA-256密码升级失败:', upgradeErr.message);
    }
  }

  logAuthActivity(db, req, { user_id: user.id, username: user.username, action: 'login', target_type: 'auth', target_title: sourceTitle, detail: `用户 ${user.username} 登录成功` });

  req.session.regenerate((regErr) => {
    if (regErr) {
      console.error('[auth] session.regenerate 失败:', regErr.message);
      return renderLogin('登录失败，请重试');
    }

    req.session.user = {
      id: user.id,
      uid: user.uid || '',
      username: user.username,
      email: user.email,
      nickname: user.nickname || user.username,
      role: user.role,
      avatar: user.avatar || '/assets/images/default-avatar.png',
      token_version: Number(user.token_version || 0)
    };
    req.session.promptBindEmail = !user.email;
    if (remember === '1' || remember === 'on') {
      req.session.cookie.maxAge = 30 * 24 * 60 * 60 * 1000;
    }

    if (user.must_change_password === 1) {
      db.run('UPDATE users SET must_change_password = 0 WHERE id = ?', [user.id]);
      saveDatabase();
      const forceUrl = '/auth/' + source + '/force-change-password';
      return isAjax ? res.json({ ok: true, redirect: forceUrl }) : res.redirect(forceUrl);
    }

    return isAjax ? res.json({ ok: true, redirect: safeReturnTo }) : res.redirect(safeReturnTo);
  });
});

// 处理注册
router.post('/:source/register', registerLimiter, (req, res) => {
  const { source } = req.params;
  if (!['frontend', 'image-share'].includes(source)) return res.redirect('/');
  const { username, password, email, confirm_password, agree_terms, agree_privacy, nickname, code } = req.body;
  const db = req.db;
  const oauthPending = req.session.oauthPending || null;
  const agreements = source === 'frontend' ? getAgreements(db, false) : { userAgreement: '', privacyPolicy: '' };

  function createActiveUser(uName, rawPwd, uEmail, uNick) {
    const hashed = rawPwd ? bcrypt.hashSync(rawPwd, 10) : bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);
    db.run("INSERT INTO users (uid, username, password, email, nickname, role, status, avatar) VALUES (?, ?, ?, ?, ?, 'user', 'active', '/assets/images/default-avatar.png')",
      [generateUid(db), uName, hashed, uEmail, uNick || uName]);
    saveDatabase();
    const newUser = queryOne(db, 'SELECT id FROM users WHERE username = ?', [uName]);
    if (newUser) {
      grantDefaultPermissions(db, newUser.id, newUser.id);
      if (oauthPending) bindOAuthToUser(db, newUser.id, oauthPending);
      saveDatabase();
    }
  }

  // 第二步：邮箱验证码核验
  if (code) {
    if (!req.session.tempRegister) return res.redirect('/auth/' + source + '/register');
    const tempData = req.session.tempRegister;

    if (code !== tempData.verifyCode) {
      logAuthActivity(db, req, { user_id: 0, username: tempData.username || '匿名', action: 'register_verify', target_type: 'auth', target_title: '邮箱验证', detail: `用户 ${tempData.username} 注册邮箱验证失败 - 验证码错误 (邮箱: ${tempData.email})` });
      return renderAuthPage(req, res, 'register', source, {
        error: '验证码错误', user: null, username: tempData.username, step: 'verify', email: tempData.email,
        userAgreement: agreements.userAgreement, privacyPolicy: agreements.privacyPolicy, smtpConfigured: true, oauthPending
      });
    }

    if (new Date() > new Date(tempData.codeExpires)) {
      logAuthActivity(db, req, { user_id: 0, username: tempData.username || '匿名', action: 'register_verify', target_type: 'auth', target_title: '邮箱验证', detail: `用户 ${tempData.username} 注册邮箱验证失败 - 验证码已过期 (邮箱: ${tempData.email})` });
      delete req.session.tempRegister;
      return renderAuthPage(req, res, 'register', source, {
        error: '验证码已过期，请重新填写信息注册', user: null, step: 'info',
        userAgreement: agreements.userAgreement, privacyPolicy: agreements.privacyPolicy, smtpConfigured: isSmtpConfigured(db)
      });
    }

    createActiveUser(tempData.username, tempData.password, tempData.email, tempData.nickname);
    logAuthActivity(db, req, { user_id: 0, username: tempData.username, action: 'register_success', target_type: 'auth', target_title: '用户注册', detail: `用户 ${tempData.username} 注册成功 (邮箱: ${tempData.email}) - SMTP验证激活` });
    delete req.session.tempRegister;
    delete req.session.oauthPending;

    return renderAuthPage(req, res, 'login', source, { success: '注册成功，请登录', user: null, username: tempData.username });
  }

  // 第一步：信息填写校验
  function renderRegister(errorMsg, step) {
    return renderAuthPage(req, res, 'register', source, {
      error: errorMsg, user: null, username: username || '', step: step || null, email: email || '',
      userAgreement: agreements.userAgreement, privacyPolicy: agreements.privacyPolicy,
      smtpConfigured: isSmtpConfigured(db), captchaSvg: issueSessionCaptcha(req), oauthPending
    });
  }

  if (agree_terms !== '1' || agree_privacy !== '1') return renderRegister('请阅读并同意用户协议和隐私政策', 'info');
  if (!username || !email || (!oauthPending && !password)) return renderRegister('请填写所有必填项', 'info');
  if (password !== confirm_password) return renderRegister('两次输入的密码不一致', 'info');
  if (!oauthPending) {
    const pwdCheck = validatePassword(password);
    if (!pwdCheck.ok) return renderRegister(pwdCheck.reason, 'info');
  }
  if (username.length < 3 || username.length > 20) return renderRegister('用户名长度应在3-20个字符之间', 'info');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return renderRegister('邮箱格式不正确', 'info');

  if (!oauthPending && !isEmailAllowed(email)) {
    const emailDomain = email.match(/@([\w.-]+)$/);
    logAuthActivity(db, req, { user_id: 0, username: username || '匿名', action: 'email_domain_blocked', target_type: 'system', target_title: emailDomain ? emailDomain[1] : email, detail: `注册时使用被拦截的邮箱: ${email}` });
    return renderRegister('不支持该邮箱域名，请使用常见邮箱（如QQ邮箱、163邮箱、谷歌邮箱等）', 'info');
  }

  const guardCheck = verifyFormGuard(req, db);
  if (!guardCheck.ok) return renderRegister(guardCheck.reason, 'info');
  if (!verifyAuthCaptcha(req)) {
    logAuthActivity(db, req, { user_id: 0, username: username || '匿名', action: 'captcha_fail', target_type: 'system', target_title: '注册', detail: `用户 ${username} 图形验证码验证失败 (邮箱: ${email})` });
    return renderRegister('图形验证码错误或已过期', 'info');
  }

  const existingUser = queryOne(db, 'SELECT id, status FROM users WHERE username = ?', [username]);
  if (existingUser) {
    return renderRegister(existingUser.status === 'disabled' ? '该用户名已被注册且账号已注销，不可重新使用' : '用户名已存在', 'info');
  }
  if (queryOne(db, 'SELECT id FROM users WHERE email = ?', [email])) return renderRegister('邮箱已被注册', 'info');

  if (source === 'image-share') {
    createActiveUser(username, password, email, nickname);
    logAuthActivity(db, req, { user_id: 0, username, action: 'register_success', target_type: 'auth', target_title: '图片分享注册', detail: `用户 ${username} 注册成功 (邮箱: ${email}) - 图片分享直接激活` });
    delete req.session.oauthPending;
    return renderAuthPage(req, res, 'login', source, { success: '注册成功，请登录', user: null, username });
  }

  const smtpConfigured = isSmtpConfigured(db);
  if (!smtpConfigured) {
    const hashed = password ? bcrypt.hashSync(password, 10) : bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);
    db.run('INSERT INTO users (uid, username, password, email, role, status, avatar) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [generateUid(db), username, hashed, email, 'user', 'pending', '/assets/images/default-avatar.png']);
    if (oauthPending) {
      const pendingUser = queryOne(db, 'SELECT id FROM users WHERE username = ?', [username]);
      if (pendingUser) bindOAuthToUser(db, pendingUser.id, oauthPending);
    }
    saveDatabase();

    try {
      const { notifyAdmins } = require('../../core/infra/notify');
      notifyAdmins(db, {
        type: 'admin_task',
        title: '新用户注册待审核',
        content: '用户「' + username + '」提交注册（邮箱：' + email + '），当前注册需管理员审核后才能登录。',
        targetType: 'admin_users',
        targetId: 'pending',
        emailDetails: [
          { label: '用户名', value: username }, { label: '邮箱', value: email },
          { label: '注册来源', value: source }, { label: '状态', value: '待审核' }
        ],
        emailActionPath: '/admin/users?status=pending',
        emailActionText: '前往审核'
      });
    } catch (notifyErr) {
      console.error('[auth] 注册待审通知失败:', notifyErr.message);
    }

    delete req.session.oauthPending;
    logAuthActivity(db, req, { user_id: 0, username, action: 'register_info', target_type: 'auth', target_title: '用户注册', detail: `用户 ${username} 注册成功 (邮箱: ${email}) - 待管理员审核` });
    return renderAuthPage(req, res, 'login', source, { success: '注册成功！请等待管理员审核后登录', user: null, username });
  }

  const verifyCode = generateCode();
  req.session.tempRegister = {
    username, email, password,
    nickname: nickname || username,
    verifyCode,
    codeExpires: new Date(Date.now() + 10 * 60 * 1000).toISOString()
  };
  logAuthActivity(db, req, { user_id: 0, username, action: 'register_info', target_type: 'auth', target_title: '用户注册', detail: `用户 ${username} 填写注册信息完成，发送验证码到 ${email}` });

  sendRegisterVerifyCode(db, email, verifyCode, username, (err) => {
    if (err && !logger.isProd) logger.debug(`[dev] 注册验证码已生成 for ${username}`);
    return renderAuthPage(req, res, 'register', source, {
      modeSubtitle: err ? '验证码已发送（开发模式）' : '请查收邮箱中的验证码',
      success: err ? '邮件发送失败，但在开发模式下验证码已输出到控制台' : '验证码已发送到您的邮箱，请查收',
      user: null, username, step: 'verify', email,
      userAgreement: agreements.userAgreement, privacyPolicy: agreements.privacyPolicy, smtpConfigured: true, oauthPending
    });
  });
});

// 注册 - 重新发送验证码
router.post('/:source/register/resend-code', sendCodeLimiter, (req, res) => {
  const { source } = req.params;
  if (!['frontend', 'image-share'].includes(source)) return res.redirect('/');
  if (!req.session.tempRegister) return res.redirect('/auth/' + source + '/register');
  const db = req.db;
  const tempData = req.session.tempRegister;
  const code = generateCode();
  req.session.tempRegister.verifyCode = code;
  req.session.tempRegister.codeExpires = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  logAuthActivity(db, req, { user_id: 0, username: tempData.username || '匿名', action: 'email_resend', target_type: 'email', target_title: '注册验证码', detail: `用户 ${tempData.username} 重新发送注册验证码到 ${tempData.email}` });

  sendRegisterVerifyCode(db, tempData.email, code, tempData.username, (err) => {
    if (err && !logger.isProd) logger.debug(`[dev] 重新生成验证码 for ${tempData.username}`);
    return renderAuthPage(req, res, 'register', source, {
      modeSubtitle: '验证码已重新发送',
      success: '验证码已重新发送到您的邮箱，请查收',
      user: null, username: tempData.username, step: 'verify', email: tempData.email,
      smtpConfigured: true, oauthPending: req.session.oauthPending || null
    });
  });
});

// 忘记密码 - 发送验证码
router.post('/:source/forgot-password/send-code', sendCodeLimiter, (req, res) => {
  const { source } = req.params;
  if (!['frontend', 'image-share'].includes(source)) return res.redirect('/');
  const db = req.db;
  const { email } = req.body;

  function renderForgotPassword(step, errorMsg, successMsg) {
    return renderAuthPage(req, res, 'forgot-password', source, {
      step,
      error: errorMsg,
      success: successMsg,
      email: email || '',
      captchaSvg: step === 'email' ? issueSessionCaptcha(req) : ''
    });
  }

  if (!email) return renderForgotPassword('email', '请输入邮箱地址', null);
  const guardCheck = verifyFormGuard(req, db);
  if (!guardCheck.ok) return renderForgotPassword('email', guardCheck.reason, null);

  if (!verifyAuthCaptcha(req)) {
    logAuthActivity(db, req, { user_id: 0, username: '匿名', action: 'captcha_fail', target_type: 'system', target_title: '忘记密码', detail: `忘记密码时图形验证码验证失败 (邮箱: ${email})` });
    return renderForgotPassword('email', '图形验证码错误或已过期', null);
  }

  const user = queryOne(db, 'SELECT id, username FROM users WHERE email = ?', [email]);
  if (!user) {
    logAuthActivity(db, req, { user_id: 0, username: '匿名', action: 'forgot_send_code', target_type: 'password', target_title: '忘记密码', detail: `忘记密码发送验证码请求 - 邮箱 ${email} 未注册（已隐藏）` });
    return renderForgotPassword('verify', null, '验证码已发送到您的邮箱，请查收');
  }

  const code = generateCode();
  const expires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  db.run('UPDATE users SET reset_token = ?, reset_token_expires = ? WHERE id = ?', [code, expires, user.id]);
  saveDatabase();
  logAuthActivity(db, req, { user_id: user.id, username: user.username, action: 'forgot_send_code', target_type: 'password', target_title: '忘记密码', detail: `用户 ${user.username} 发送密码重置验证码到 ${email}` });

  sendEmailCode(db, email, code, (err) => {
    if (err && !logger.isProd) logger.debug(`[dev] 忘记密码验证码已生成 for ${user.username}`);
    renderForgotPassword('verify', null, err ? '邮件发送失败，请联系管理员或稍后重试' : '验证码已发送到您的邮箱，请查收');
  });
});

// 忘记密码 - 验证并重置
router.post('/:source/forgot-password/reset', resetPasswordLimiter, (req, res) => {
  const { source } = req.params;
  if (!['frontend', 'image-share'].includes(source)) return res.redirect('/');
  const db = req.db;
  const { email, code, new_password, confirm_password } = req.body;

  function renderVerify(errorMsg, successMsg) {
    return renderAuthPage(req, res, 'forgot-password', source, {
      step: 'verify', error: errorMsg, success: successMsg, email: email || ''
    });
  }

  if (!email || !code || !new_password || !confirm_password) return renderVerify('请填写所有字段', null);
  if (new_password !== confirm_password) return renderVerify('两次输入的密码不一致', null);
  const pwdCheck = validatePassword(new_password);
  if (!pwdCheck.ok) return renderVerify(pwdCheck.reason, null);

  const user = queryOne(db, 'SELECT * FROM users WHERE email = ?', [email]);
  if (!user) return renderVerify('验证码错误', null);

  if (user.reset_token !== code) {
    logAuthActivity(db, req, { user_id: user.id, username: user.username, action: 'forgot_reset', target_type: 'password', target_title: '忘记密码', detail: `用户 ${user.username} 重置密码失败 - 验证码错误` });
    return renderVerify('验证码错误', null);
  }
  if (new Date() > new Date(user.reset_token_expires)) {
    logAuthActivity(db, req, { user_id: user.id, username: user.username, action: 'forgot_reset', target_type: 'password', target_title: '忘记密码', detail: `用户 ${user.username} 重置密码失败 - 验证码已过期` });
    return renderVerify('验证码已过期，请重新获取', null);
  }

  applyPasswordUpdate(db, user.id, new_password, 'reset_token = NULL, reset_token_expires = NULL');
  logAuthActivity(db, req, { user_id: user.id, username: user.username, action: 'forgot_reset', target_type: 'password', target_title: '忘记密码', detail: `用户 ${user.username} 通过邮箱验证重置密码成功` });

  return renderAuthPage(req, res, 'login', source, { success: '密码重置成功！请使用新密码登录', user: null });
});

// 修改密码
router.post('/:source/change-password', doubleSubmitCookie, changePasswordLimiter, (req, res) => {
  const { source } = req.params;
  if (!['frontend', 'image-share'].includes(source)) return res.redirect('/');
  if (!req.session.user) return res.redirect('/auth/' + source + '/login');
  const db = req.db;
  const { current_password, new_password, confirm_password } = req.body;

  const renderChangePassword = (errorMsg, successMsg) => renderAuthPage(req, res, 'change-password', source, { error: errorMsg, success: successMsg });

  if (!new_password) return renderChangePassword('请输入新密码', null);
  const pwdCheck = validatePassword(new_password);
  if (!pwdCheck.ok) return renderChangePassword(pwdCheck.reason, null);
  if (new_password !== confirm_password) return renderChangePassword('两次输入的新密码不一致', null);

  const targetUser = queryOne(db, 'SELECT * FROM users WHERE id = ?', [req.session.user.id]);
  if (!bcrypt.compareSync(current_password, targetUser.password)) {
    logAuthActivity(db, req, { user_id: targetUser.id, username: targetUser.username, action: 'change_password', target_type: 'password', target_title: '修改密码', detail: `用户 ${targetUser.username} 修改密码失败 - 当前密码错误` });
    return renderChangePassword('当前密码错误', null);
  }

  applyPasswordUpdate(db, targetUser.id, new_password);
  logAuthActivity(db, req, { user_id: targetUser.id, username: targetUser.username, action: 'change_password', target_type: 'password', target_title: '修改密码', detail: `用户 ${targetUser.username} 修改密码成功` });

  try {
    createNotification(db, {
      userId: targetUser.id, type: 'account', title: '密码已修改',
      content: '您的密码已成功修改。如非本人操作，请立即联系管理员。',
      fromUserId: null, targetType: 'account', targetId: ''
    });
  } catch (notifErr) { console.error('[auth] 通知创建失败:', notifErr.message); }

  return renderChangePassword(null, '密码修改成功！请使用新密码登录');
});

// 修改用户名
router.post('/:source/change-username', doubleSubmitCookie, (req, res) => {
  const { source } = req.params;
  if (!['frontend', 'image-share'].includes(source)) return res.redirect('/');
  if (!req.session.user) return res.redirect('/auth/' + source + '/login');
  const db = req.db;
  const { new_username, password } = req.body;

  const renderChangeUsername = (errorMsg, successMsg) => renderAuthPage(req, res, 'change-username', source, {
    error: errorMsg, success: successMsg, username: new_username || ''
  });

  if (!new_username || !password) return renderChangeUsername('请填写所有字段', null);
  if (new_username.length < 3 || new_username.length > 20) return renderChangeUsername('用户名长度应在3-20个字符之间', null);
  if (!/^[\u4e00-\u9fa5a-zA-Z0-9_]+$/.test(new_username)) return renderChangeUsername('用户名只能包含中文、字母、数字和下划线', null);

  const user = queryOne(db, 'SELECT * FROM users WHERE id = ?', [req.session.user.id]);
  if (!user) return renderChangeUsername('用户不存在', null);
  if (!bcrypt.compareSync(password, user.password)) {
    logAuthActivity(db, req, { user_id: user.id, username: user.username, action: 'change_username', target_type: 'profile', target_title: '修改用户名', detail: `用户 ${user.username} 修改用户名失败 - 密码错误` });
    return renderChangeUsername('密码错误', null);
  }
  if (queryOne(db, 'SELECT id FROM users WHERE username = ? AND id != ?', [new_username, user.id])) {
    return renderChangeUsername('该用户名已被使用', null);
  }

  db.run('UPDATE users SET username = ? WHERE id = ?', [new_username, user.id]);
  saveDatabase();
  req.session.user.username = new_username;
  logAuthActivity(db, req, { user_id: user.id, username: new_username, action: 'change_username', target_type: 'profile', target_title: '修改用户名', detail: `用户 ${user.username} 修改用户名为 ${new_username}` });

  return renderChangeUsername(null, '用户名修改成功！');
});

// 强制修改密码
router.post('/:source/force-change-password', doubleSubmitCookie, changePasswordLimiter, (req, res) => {
  const { source } = req.params;
  if (!['frontend', 'image-share'].includes(source)) return res.redirect('/');
  if (!req.session.user) return res.redirect('/auth/' + source + '/login');
  const db = req.db;
  const { new_password, confirm_password } = req.body;

  const renderForceChange = (errorMsg) => renderAuthPage(req, res, 'force-change-password', source, { error: errorMsg });

  if (!new_password || !confirm_password) return renderForceChange('请填写所有字段');
  const pwdCheck = validatePassword(new_password);
  if (!pwdCheck.ok) return renderForceChange(pwdCheck.reason);
  if (new_password !== confirm_password) return renderForceChange('两次输入的密码不一致');

  applyPasswordUpdate(db, req.session.user.id, new_password, 'must_change_password = 0');
  logAuthActivity(db, req, { user_id: req.session.user.id, username: req.session.user.username, action: 'force_change_password', target_type: 'password', target_title: '强制修改密码', detail: `用户 ${req.session.user.username} 完成强制修改密码` });

  return res.redirect(source === 'image-share' ? '/image-share' : '/');
});

// ============================================================
// 管理员重置用户密码
// ============================================================

function generateStrongTempPassword() {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*';
  const all = upper + lower + digits + symbols;
  const chars = [
    upper[crypto.randomInt(upper.length)],
    lower[crypto.randomInt(lower.length)],
    digits[crypto.randomInt(digits.length)],
    symbols[crypto.randomInt(symbols.length)]
  ];
  for (let i = chars.length; i < 12; i++) {
    chars.push(all[crypto.randomInt(all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

router.post('/admin-reset-password/:userId', doubleSubmitCookie, resetPasswordLimiter, (req, res) => {
  if (!req.session.user || req.session.user.role !== 'super_admin') {
    return res.status(403).json({ error: '权限不足' });
  }

  const db = req.db;
  const userId = req.params.userId;

  if (parseInt(userId) === req.session.user.id) {
    return res.status(400).json({ error: '不能重置自己的密码，请使用修改密码功能' });
  }

  const user = queryOne(db, 'SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) {
    return res.status(404).json({ error: '用户不存在' });
  }
  // === 角色层次检查：admin不能重置super_admin的密码 ===
  const currentUserRole = ROLE_HIERARCHY[req.session.user.role] || 0;
  const targetUserRole = ROLE_HIERARCHY[user.role] || 0;
  if (targetUserRole >= currentUserRole && req.session.user.role !== 'super_admin') {
    return res.status(403).json({ error: '权限不足：不能操作同级别或更高级别的用户' });
  }


  const newPassword = generateStrongTempPassword();
  const hashedPassword = bcrypt.hashSync(newPassword, 10);

  db.run('UPDATE users SET password = ?, must_change_password = 1, reset_token = NULL, reset_token_expires = NULL, token_version = token_version + 1 WHERE id = ?',
    [hashedPassword, userId]);
  saveDatabase();
  invalidateUserSessionCache(userId);

  // 记录管理员重置密码日志
  try {
    logActivity(db, {
      user_id: req.session.user.id,
      username: req.session.user.username,
      action: 'change_password',
      target_type: 'password',
      target_title: '管理员重置密码',
      detail: `管理员 ${req.session.user.username} 重置了用户 ${user.username} 的密码`,
      ip: req.ip
    });
  } catch (logErr) { console.error('[auth] logActivity 错误:', logErr.message); }

  res.json({
    success: true,
    message: '密码已重置',
    username: user.username,
    tempPassword: newPassword
  });
});


// ============================================================
// 图形验证码
// ============================================================

// 生成图形验证码（SVG格式）
router.get('/captcha', (req, res) => {
  const captcha = generateCaptcha();

  // 将验证码文本存入 session，有效期5分钟
  req.session.captchaText = captcha.text;
  req.session.captchaExpires = Date.now() + 5 * 60 * 1000;

  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.send(captcha.data);
});

// 获取图形验证码（JSON格式，包含base64编码的SVG）
router.get('/captcha/json', (req, res) => {
  const captcha = generateCaptcha();

  // 将验证码文本存入 session，有效期5分钟
  req.session.captchaText = captcha.text;
  req.session.captchaExpires = Date.now() + 5 * 60 * 1000;

  const svgBase64 = Buffer.from(captcha.data).toString('base64');
  res.json({
    svg: `data:image/svg+xml;base64,${svgBase64}`,
    expires: req.session.captchaExpires
  });
});

// ============================================================
// 登出
// ============================================================

// 登出改为 POST + CSRF 校验：GET 登出可被 <img>/链接等跨站请求触发（会话销毁副作用）。
// 各布局的退出入口已改为携带 _csrf 隐藏域的 POST 表单。
router.post('/logout', doubleSubmitCookie, (req, res) => {
  // 记录登出日志
  try {
    if (req.session.user) {
      const db = req.db;
      if (db) {
        logActivity(db, {
          user_id: req.session.user.id,
          username: req.session.user.username,
          action: 'logout',
          target_type: 'auth',
          target_title: '用户登出',
          detail: `用户 ${req.session.user.username} 登出系统`,
          ip: req.ip
        });
      }
    }
  } catch (logErr) { console.error('[auth] logActivity 错误:', logErr.message); }

  const redirectUrl = req.session.user?.role === 'super_admin' || req.session.user?.role === 'admin'
    ? '/auth/frontend/login'
    : '/';

  req.session.destroy(() => {
    res.redirect(redirectUrl);
  });
});

// ============================================================
// 注销账号
// ============================================================

// 注销账号页面
router.get('/delete-account', (req, res) => {
  if (!req.session.user) {
    return res.redirect('/auth/frontend/login');
  }

  const db = req.db;
  const user = req.session.user;

  // 生成/复用双提交 Cookie CSRF 令牌（表单隐藏域 _csrf 使用）
  if (!req.session.doubleSubmitToken) {
    req.session.doubleSubmitToken = crypto.randomBytes(32).toString('hex');
  }

  const deleteAccountAgreement = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'delete_account_agreement'");
  const agreementContent = deleteAccountAgreement ? deleteAccountAgreement.setting_value : '';

  // 检查是否有邮箱验证token
  const token = req.query.token;
  let tokenValid = false;
  if (token) {
    const row = queryOne(db, 'SELECT * FROM users WHERE id = ? AND delete_token = ?', [user.id, token]);
    if (row) {
      const now = new Date();
      const expires = new Date(row.delete_token_expires);
      if (now <= expires) {
        tokenValid = true;
      }
    }
  }

  // 获取当前步骤
  const step = req.query.step || (tokenValid ? 'verify' : 'confirm');
  const smtpConfigured = isSmtpConfigured(db);
  const userHasEmail = user.email && user.email.trim() !== '';

  res.render('frontend/delete-account', {
    user: user,
    settings: res.locals.settings || {},
    error: req.query.error || null,
    success: null,
    step: step,
    csrfToken: req.session.doubleSubmitToken,
    agreementContent: agreementContent,
    smtpConfigured: smtpConfigured,
    userHasEmail: userHasEmail
  });
});

// 注销账号防爆破限流与失败计数（单用户最多 5 次失败后作废验证码）
const deleteAccountLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyGenerator: r => `delacc:${r.session && r.session.user ? r.session.user.id : r.ip}`,
  message: '操作过于频繁，请稍后再试'
});
const deleteCodeAttempts = new Map();
const MAX_DELETE_CODE_ATTEMPTS = 5;

function timingSafeCodeEqual(expected, submitted) {
  const a = Buffer.from(String(expected || ''), 'utf8');
  const b = Buffer.from(String(submitted || ''), 'utf8');
  if (!a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// 注销账号 - 发送邮箱验证码
router.post('/delete-account/send-code', doubleSubmitCookie, sendCodeLimiter, (req, res) => {
  if (!req.session.user) return res.redirect('/auth/frontend/login');

  const db = req.db;
  const user = req.session.user;
  if (user.role === 'super_admin') {
    return renderDeleteAccountPage(req, res, { user }, {
      error: '超级管理员账户不可注销。如需注销，请先将角色变更为普通管理员后再操作。'
    });
  }

  const code = generateCode();
  const expires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  db.run('UPDATE users SET delete_token = ?, delete_token_expires = ? WHERE id = ?', [code, expires, user.id]);
  deleteCodeAttempts.delete(String(user.id));
  saveDatabase();

  const rowAg = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'delete_account_agreement'");
  const baseState = { user, agreementContent: rowAg ? rowAg.setting_value : '', smtpConfigured: true, userHasEmail: true };
  const { sendMail, buildDeleteAccountEmail } = require('../../core/infra/mailer');
  const siteName = res.locals.settings.site_name || '本站';
  const siteUrl = req.siteBaseUrl || process.env.SITE_URL || '';

  sendMail(db, {
    to: user.email,
    subject: `【${siteName}】账号注销确认`,
    html: buildDeleteAccountEmail(code, user.username, siteUrl)
  })
    .then(() => renderDeleteAccountPage(req, res, baseState, { success: '验证码已发送到您的邮箱，请查收', step: 'verify' }))
    .catch(() => {
      if (!logger.isProd) logger.debug(`[dev] 注销验证码 for ${user.username}: ${code}`);
      renderDeleteAccountPage(req, res, baseState, { success: '邮件发送失败，但验证码已生成，请查看控制台', step: 'verify' });
    });
});

// 注销账号处理
router.post('/delete-account', doubleSubmitCookie, deleteAccountLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  if (!user) return res.redirect('/auth/frontend/login');

  const rowAg = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'delete_account_agreement'");
  const baseState = {
    user,
    agreementContent: rowAg ? rowAg.setting_value : '',
    smtpConfigured: isSmtpConfigured(db),
    userHasEmail: Boolean(user.email && user.email.trim() !== '')
  };
  const renderDelete = (errorMsg, successMsg, step) => renderDeleteAccountPage(req, res, baseState, { error: errorMsg, success: successMsg, step });

  if (user.role === 'super_admin') {
    return renderDelete('超级管理员账户不可注销。如需注销，请先将角色变更为普通管理员后再操作。', null, 'confirm');
  }

  const { password, confirm, agree, code } = req.body;
  if (code) {
    const row = queryOne(db, 'SELECT * FROM users WHERE id = ?', [user.id]);
    if (!row) return renderDelete('用户不存在', null, 'confirm');
    const attemptKey = String(user.id);
    if (!row.delete_token || !row.delete_token_expires || new Date() > new Date(row.delete_token_expires)) {
      deleteCodeAttempts.delete(attemptKey);
      return renderDelete('验证码已过期，请重新获取', null, 'confirm');
    }
    if (!timingSafeCodeEqual(row.delete_token, code)) {
      const nextAttempts = (deleteCodeAttempts.get(attemptKey) || 0) + 1;
      if (nextAttempts >= MAX_DELETE_CODE_ATTEMPTS) {
        deleteCodeAttempts.delete(attemptKey);
        db.run('UPDATE users SET delete_token = NULL, delete_token_expires = NULL WHERE id = ?', [user.id]);
        saveDatabase();
        return renderDelete('验证码错误次数过多，已作废，请重新获取', null, 'confirm');
      }
      deleteCodeAttempts.set(attemptKey, nextAttempts);
      return renderDelete('验证码错误，请重新输入', null, 'verify');
    }
    deleteCodeAttempts.delete(attemptKey);
    return performDeleteAccount(db, user, req, res, baseState);
  }

  if (confirm !== '我已知晓风险，确认注销账号') return renderDelete('请输入正确的确认文字', null, 'confirm');
  if (baseState.agreementContent && agree !== '1' && agree !== 'on') return renderDelete('请阅读并同意账户注销协议', null, 'confirm');

  const row = queryOne(db, 'SELECT password FROM users WHERE id = ?', [user.id]);
  if (!row) return renderDelete('用户不存在', null, 'confirm');
  if (!bcrypt.compareSync(password, row.password)) return renderDelete('密码错误', null, 'confirm');

  if (baseState.smtpConfigured && baseState.userHasEmail) {
    const verifyCode = generateCode();
    const expires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    db.run('UPDATE users SET delete_token = ?, delete_token_expires = ? WHERE id = ?', [verifyCode, expires, user.id]);
    deleteCodeAttempts.delete(String(user.id));
    saveDatabase();

    const { sendMail, buildDeleteAccountEmail } = require('../../core/infra/mailer');
    const siteName = res.locals.settings.site_name || '本站';
    const siteUrl = req.siteBaseUrl || process.env.SITE_URL || '';
    sendMail(db, {
      to: user.email,
      subject: `【${siteName}】账号注销确认`,
      html: buildDeleteAccountEmail(verifyCode, user.username, siteUrl)
    })
      .then(() => renderDelete(null, '验证码已发送到您的邮箱，请查收邮件并输入验证码完成注销', 'verify'))
      .catch(() => {
        if (!logger.isProd) logger.debug(`[dev] 注销验证码 for ${user.username}: ${verifyCode}`);
        return renderDelete(null, '邮件发送失败，但验证码已生成，请查看控制台', 'verify');
      });
  } else {
    return performDeleteAccount(db, user, req, res, baseState);
  }
});

// 辅助函数：执行账户注销（逻辑删除：禁用账号而非物理删除）
function performDeleteAccount(db, user, req, res, baseState) {
  try {
    db.run("UPDATE users SET status = 'disabled', deactivated_at = CURRENT_TIMESTAMP, delete_token = NULL, delete_token_expires = NULL, token_version = token_version + 1 WHERE id = ?", [user.id]);
    saveDatabase();
    invalidateUserSessionCache(user.id);
    logAuthActivity(db, req, { user_id: user.id, username: user.username, action: 'delete_account', target_type: 'user_account', target_title: user.username, detail: `用户 ${user.username} 自行注销了账号（账号已禁用，数据保留）` });

    if (baseState.smtpConfigured && baseState.userHasEmail) {
      try {
        const { sendMail, buildAccountDeactivatedEmail } = require('../../core/infra/mailer');
        const siteName = res.locals.settings?.site_name || '本站';
        sendMail(db, {
          to: user.email,
          subject: `【${siteName}】账号已成功注销`,
          html: buildAccountDeactivatedEmail(user.username, siteName)
        }).catch(err => console.error('[auth] 注销通知邮件发送失败:', err.message));
      } catch (mailErr) {
        console.error('[auth] 邮件模块加载失败:', mailErr.message);
      }
    }

    req.session.destroy((err) => {
      if (err) console.error('[auth] session.destroy 失败:', err.message);
      return res.render('frontend/delete-account-success', {
        user,
        settings: res.locals.settings || {},
        siteName: res.locals.settings?.site_name || '本站'
      });
    });
  } catch (err) {
    console.error('[auth] performDeleteAccount 错误:', err.message);
    return renderDeleteAccountPage(req, res, baseState, { error: '注销失败，请稍后重试', step: 'confirm' });
  }
}

// ============================================================
// 双因素认证 (2FA/TOTP) — 已拆分到 two-factor.js
// ============================================================
const { verifyTOTP } = require('./two-factor-auth.service');
const twoFactorRoutes = require('./two-factor.routes');
router.use('/', twoFactorRoutes);

// ============================================================
// 登录异常检测中间件
// ============================================================
function loginAnomalyDetection(req, res, next) {
  const db = req.db;
  const ip = req.ip;
  const username = req.body?.username;

  // 检查该 IP 最近失败的登录次数
  const recentFails = queryOne(db,
    "SELECT COUNT(*) as count FROM activity_logs WHERE ip = ? AND action = 'login_fail' AND created_at >= datetime('now', '-1 hour')",
    [ip]
  )?.count || 0;

  // 检查该用户名最近失败的登录次数
  let userFails = 0;
  if (username) {
    userFails = queryOne(db,
      "SELECT COUNT(*) as count FROM activity_logs WHERE username = ? AND action = 'login_fail' AND created_at >= datetime('now', '-1 hour')",
      [username]
    )?.count || 0;
  }

  // 异常检测规则
  const anomalies = [];

  if (recentFails >= 10) {
    anomalies.push(`IP ${ip} 一小时内登录失败 ${recentFails} 次`);
  }
  if (userFails >= 5) {
    anomalies.push(`用户 ${username} 一小时内登录失败 ${userFails} 次`);
  }

  if (anomalies.length > 0) {
    // 记录异常
    try {
      logActivity(db, {
        user_id: 0,
        username: username || '未知',
        action: 'login_anomaly',
        target_type: 'auth',
        detail: '登录异常检测: ' + anomalies.join('; '),
        ip: ip
      });
    } catch (e) { /* ignore */ }

    // 通知全部管理员（同一 IP 10 分钟内只告警一次，避免爆破流量刷屏）
    try {
      const { alertAdminsOnce } = require('../../core/infra/notify');
      alertAdminsOnce(db, 'security:login:' + ip, 10 * 60 * 1000, {
        title: '安全告警：登录异常',
        content: '检测到异常登录尝试：' + anomalies.join('；') + '。系统已记录并可能增加验证码/延迟。',
        targetType: 'security_alert',
        emailDetails: [
          { label: '来源 IP', value: ip || '未知' },
          { label: '目标用户名', value: username || '未知' },
          { label: '异常详情', value: anomalies.join('；') },
          { label: 'User-Agent', value: req.headers && req.headers['user-agent'] ? req.headers['user-agent'] : '' }
        ],
        emailActionPath: '/admin/activity-logs',
        emailActionText: '查看安全日志'
      });
    } catch (e) { /* 告警失败不影响登录流程 */ }

    // 失败次数过多时不再硬拒绝，推送高安全图形验证码挑战（含 PoW）
    if (recentFails >= 20 && !verifyRateLimitPass(req, 'login_anomaly')) {
      return handleRateLimitExceeded(req, res, {
        scope: 'login_anomaly',
        message: '检测到高频异常登录，请完成安全验证后继续',
        forcePow: true
      });
    }
  }

  next();
}

// 获取登录异常报告 (管理员)
router.get('/admin/login-anomalies', (req, res) => {
  if (!req.session.user || req.session.user.role !== 'super_admin') {
    return res.status(403).json({ error: '权限不足' });
  }
  const db = req.db;

  // 最近24小时的登录异常
  const anomalies = queryAll(db,
    `SELECT * FROM activity_logs
     WHERE action = 'login_anomaly'
     AND created_at >= datetime('now', '-1 day')
     ORDER BY created_at DESC
     LIMIT 50`
  ) || [];

  // 登录失败最多的 IP
  const topIps = queryAll(db,
    `SELECT ip, COUNT(*) as count, MAX(created_at) as last_attempt
     FROM activity_logs
     WHERE action = 'login_fail'
     AND created_at >= datetime('now', '-24 hours')
     GROUP BY ip
     HAVING count >= 5
     ORDER BY count DESC
     LIMIT 20`
  ) || [];

  res.json({ anomalies, topIps });
});

module.exports = router;
