/**
 * OAuth 第三方登录路由（Web 端）
 * 覆盖：
 *   - 提供商管理：默认提供商初始化、启用列表查询（getEnabledProviders 被 account 复用）；
 *   - OAuth 发起（跳转授权页）与回调（state 校验、open_id 绑定/登录）；
 *   - 绑定与解绑、使用 OAuth 身份直接注册；
 * 安全要点：回调校验 state 防 CSRF；第三方 open_id 与 provider 唯一绑定；
 *           绑定前校验邮箱/用户名冲突；生成随机密码保障无密码账号可登录。
 */
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { queryOne, queryAll, saveDatabase, generateUid } = require('../config/database');
const { logActivity } = require('../config/activity');
const { grantDefaultPermissions } = require('../config/db-helpers');
const { getMaintenanceStatus } = require('../middlewares/maintenance');
const { sanitizeAvatarUrl } = require('../utils/sanitize-avatar');
const bcrypt = require('bcryptjs');
const { asyncHandler } = require('../utils/async-handler');

// OAuth 配置
const OAUTH_CONFIGS = {
  github: {
    name: 'GitHub',
    icon: 'fab fa-github',
    color: '#333',
    authUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    userApi: 'https://api.github.com/user',
    scope: 'read:user user:email'
  },
  wechat: {
    name: '微信',
    icon: 'fab fa-weixin',
    color: '#07C160',
    authUrl: 'https://open.weixin.qq.com/connect/qrconnect',
    tokenUrl: 'https://api.weixin.qq.com/sns/oauth2/access_token',
    userApi: 'https://api.weixin.qq.com/sns/userinfo',
    scope: 'snsapi_login'
  },
  qq: {
    name: 'QQ',
    icon: 'fab fa-qq',
    color: '#12B7F5',
    authUrl: 'https://graph.qq.com/oauth2.0/authorize',
    tokenUrl: 'https://graph.qq.com/oauth2.0/token',
    userApi: 'https://graph.qq.com/user/get_user_info',
    scope: 'get_user_info'
  },
  weibo: {
    name: '微博',
    icon: 'fab fa-weibo',
    color: '#E6162D',
    authUrl: 'https://api.weibo.com/oauth2/authorize',
    tokenUrl: 'https://api.weibo.com/oauth2/access_token',
    userApi: 'https://api.weibo.com/2/users/show.json',
    scope: 'all'
  },
  google: {
    name: 'Google',
    icon: 'fab fa-google',
    color: '#4285F4',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    userApi: 'https://www.googleapis.com/oauth2/v2/userinfo',
    scope: 'openid email profile'
  },
};

// 获取启用的第三方登录配置
function getEnabledProviders(db) {
  try {
    const { decrypt } = require('../config/crypto-secure');
    const providers = queryAll(db, 'SELECT * FROM oauth_providers WHERE is_enabled = 1 ORDER BY sort_order ASC');
    return providers.map(p => {
      // 解密 client_secret（加密存储以 ENC: 前缀标识）
      let secret = p.client_secret || '';
      if (secret && secret.startsWith('ENC:')) {
        try { secret = decrypt(secret); } catch (e) { secret = ''; }
      }
      return {
        ...p,
        client_secret: secret,
        ...OAUTH_CONFIGS[p.provider],
        provider: p.provider,
        display_name: p.display_name || OAUTH_CONFIGS[p.provider]?.name || p.provider
      };
    });
  } catch (e) {
    return [];
  }
}

// 初始化默认OAuth提供商配置
function initDefaultProviders(db) {
  const defaultProviders = [
    { provider: 'github', display_name: 'GitHub', icon: 'fab fa-github', color: '#333', sort_order: 1 },
    { provider: 'wechat', display_name: '微信', icon: 'fab fa-weixin', color: '#07C160', sort_order: 2 },
    { provider: 'qq', display_name: 'QQ', icon: 'fab fa-qq', color: '#12B7F5', sort_order: 3 },
    { provider: 'weibo', display_name: '微博', icon: 'fab fa-weibo', color: '#E6162D', sort_order: 4 },
    { provider: 'google', display_name: 'Google', icon: 'fab fa-google', color: '#4285F4', sort_order: 5 }
  ];

  defaultProviders.forEach(p => {
    try {
      db.run(`INSERT OR IGNORE INTO oauth_providers (provider, display_name, icon, color, is_enabled, sort_order) 
              VALUES (?, ?, ?, ?, 0, ?)`, [p.provider, p.display_name, p.icon, p.color, p.sort_order]);
    } catch (e) { /* 忽略已存在 */ }
  });
  saveDatabase();
}

// 生成state参数防止CSRF
function generateState() {
  return crypto.randomBytes(32).toString('hex');
}

// 解析回调地址：优先使用后台配置的 redirect_uri，未配置时使用统一站点 BaseURL
// （反代后 req.protocol 可能为 http，使用 SITE_URL 环境变量确保回调地址正确）
function resolveRedirectUri(req, provider, config) {
  if (config && config.redirect_uri) {
    return config.redirect_uri;
  }
  const baseUrl = req.siteBaseUrl || `${req.protocol}://${req.get('host')}`;
  return `${baseUrl}/oauth/callback/${provider}`;
}

// 获取OAuth授权URL
function getAuthUrl(provider, config, state, redirectUri) {
  const params = new URLSearchParams({
    client_id: config.client_id,
    redirect_uri: redirectUri,
    state: state
  });

  switch (provider) {
    case 'github':
      params.append('scope', OAUTH_CONFIGS.github.scope);
      return `${OAUTH_CONFIGS.github.authUrl}?${params.toString()}`;

    case 'wechat':
      params.append('scope', OAUTH_CONFIGS.wechat.scope);
      params.append('response_type', 'code');
      return `${OAUTH_CONFIGS.wechat.authUrl}?${params.toString()}#wechat_redirect`;

    case 'qq':
      params.append('scope', OAUTH_CONFIGS.qq.scope);
      params.append('response_type', 'code');
      return `${OAUTH_CONFIGS.qq.authUrl}?${params.toString()}`;

    case 'weibo':
      params.append('scope', OAUTH_CONFIGS.weibo.scope);
      params.append('response_type', 'code');
      return `${OAUTH_CONFIGS.weibo.authUrl}?${params.toString()}`;

    case 'google':
      params.append('scope', OAUTH_CONFIGS.google.scope);
      params.append('response_type', 'code');
      params.append('access_type', 'offline');
      return `${OAUTH_CONFIGS.google.authUrl}?${params.toString()}`;

    default:
      return null;
  }
}

// 获取access_token（微信同时返回 openid，用于后续用户信息获取）
async function getAccessToken(provider, config, code, redirectUri) {
  const axios = require('axios');

  try {
    switch (provider) {
      case 'github': {
        const response = await axios.post(OAUTH_CONFIGS.github.tokenUrl, {
          client_id: config.client_id,
          client_secret: config.client_secret,
          code: code,
          redirect_uri: redirectUri
        }, { headers: { Accept: 'application/json' } });
        return { accessToken: response.data.access_token };
      }

      case 'wechat': {
        const url = `${OAUTH_CONFIGS.wechat.tokenUrl}?appid=${config.client_id}&secret=${config.client_secret}&code=${code}&grant_type=authorization_code`;
        const response = await axios.get(url);
        const data = response.data;
        // 微信授权码换 token 时响应中直接携带 openid（修复原先误用 client_id 的问题）
        if (!data.access_token) return { accessToken: null };
        return { accessToken: data.access_token, openid: data.openid || null };
      }

      case 'qq': {
        const url = `${OAUTH_CONFIGS.qq.tokenUrl}?client_id=${config.client_id}&client_secret=${config.client_secret}&code=${code}&redirect_uri=${redirectUri}&grant_type=authorization_code&fmt=json`;
        const response = await axios.get(url);
        return { accessToken: response.data.access_token };
      }

      case 'weibo': {
        const response = await axios.post(OAUTH_CONFIGS.weibo.tokenUrl, {
          client_id: config.client_id,
          client_secret: config.client_secret,
          code: code,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code'
        });
        return { accessToken: response.data.access_token };
      }

      case 'google': {
        const response = await axios.post(OAUTH_CONFIGS.google.tokenUrl, {
          client_id: config.client_id,
          client_secret: config.client_secret,
          code: code,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code'
        });
        return { accessToken: response.data.access_token };
      }

      default:
        return { accessToken: null };
    }
  } catch (error) {
    console.error(`[OAuth] 获取 ${provider} access_token 失败:`, error.message);
    return { accessToken: null };
  }
}

// 第三方昵称清洗：剔除 < > " ' ` 与控制字符并截断至 30 字符，防止存储型 XSS
function sanitizeOAuthNickname(raw, fallback) {
  const cleaned = String(raw == null ? '' : raw)
    // eslint-disable-next-line no-control-regex
    .replace(/[<>"'`\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, 30);
  return cleaned || (fallback !== undefined ? fallback : '');
}

// 允许的 source 白名单（防止重定向目标或模板路径拼接异常）
const ALLOWED_OAUTH_SOURCES = ['frontend', 'image-share'];
function normalizeOAuthSource(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return ALLOWED_OAUTH_SOURCES.includes(s) ? s : 'frontend';
}

// 第三方头像统一升级为 https
// QQ/微博/微信等返回的是 http:// 绝对地址，存库后在 HTTPS 页面里会触发浏览器混合内容拦截
// （头像裂开 + console 报 Mixed Content），这些图床均支持 HTTPS，写入前直接改写协议即可
function normalizeAvatarUrl(url) {
  if (typeof url !== 'string' || !url) return '';
  const httpsUrl = url.startsWith('http://') ? 'https://' + url.slice(7) : url;
  // 安全：第三方返回的头像 URL 也可能含引号/尖括号，写库前统一做属性注入校验
  return sanitizeAvatarUrl(httpsUrl);
}

// 获取用户信息
async function getUserInfo(provider, config, accessToken, openid) {
  const axios = require('axios');

  try {
    switch (provider) {
      case 'github': {
        const response = await axios.get(OAUTH_CONFIGS.github.userApi, {
          headers: { Authorization: `token ${accessToken}`, 'User-Agent': 'NodeApp' }
        });
        const data = response.data;

        // 获取已验证的邮箱（防止未验证邮箱导致账号接管）
        let verifiedEmail = null;
        try {
          const emailsResp = await axios.get('https://api.github.com/user/emails', {
            headers: { Authorization: `token ${accessToken}`, 'User-Agent': 'NodeApp' }
          });
          const primary = emailsResp.data.find(e => e.primary && e.verified);
          if (primary) {
            verifiedEmail = primary.email;
          } else {
            const anyVerified = emailsResp.data.find(e => e.verified);
            if (anyVerified) verifiedEmail = anyVerified.email;
          }
        } catch (e) {
          // 获取邮箱列表失败，不使用 email
        }

        return {
          open_id: String(data.id),
          nickname: data.name || data.login,
          avatar: normalizeAvatarUrl(data.avatar_url),
          email: verifiedEmail
        };
      }

      case 'wechat': {
        const url = `${OAUTH_CONFIGS.wechat.userApi}?access_token=${accessToken}&openid=${openid}&lang=zh_CN`;
        const response = await axios.get(url);
        const data = response.data;
        return {
          open_id: data.openid,
          nickname: data.nickname,
          avatar: normalizeAvatarUrl(data.headimgurl),
          email: null
        };
      }

      case 'qq': {
        // QQ需要先获取openid
        const openidUrl = `https://graph.qq.com/oauth2.0/me?access_token=${accessToken}&fmt=json`;
        const openidResponse = await axios.get(openidUrl);
        const openid = openidResponse.data.openid;

        const userInfoUrl = `${OAUTH_CONFIGS.qq.userApi}?access_token=${accessToken}&openid=${openid}&oauth_consumer_key=${config.client_id}&format=json`;
        const response = await axios.get(userInfoUrl);
        const data = response.data;
        return {
          open_id: openid,
          nickname: data.nickname,
          avatar: normalizeAvatarUrl(data.figureurl_qq_2 || data.figureurl_qq),
          email: null
        };
      }

      case 'weibo': {
        const url = `${OAUTH_CONFIGS.weibo.userApi}?access_token=${accessToken}`;
        const response = await axios.get(url);
        const data = response.data;
        return {
          open_id: String(data.id),
          nickname: data.screen_name,
          avatar: normalizeAvatarUrl(data.avatar_large),
          email: null
        };
      }

      case 'google': {
        const response = await axios.get(OAUTH_CONFIGS.google.userApi, {
          headers: { Authorization: `Bearer ${accessToken}` }
        });
        const data = response.data;
        return {
          open_id: data.id,
          nickname: data.name,
          avatar: normalizeAvatarUrl(data.picture),
          email: data.email,
          verified_email: data.verified_email
        };
      }

      default:
        return null;
    }
  } catch (error) {
    console.error(`[OAuth] 获取 ${provider} 用户信息失败:`, error.message);
    return null;
  }
}

// ============ 路由处理 ============

// OAuth回调处理
router.get('/callback/:provider', asyncHandler(async (req, res) => {
  const { provider } = req.params;
  const { code, state } = req.query;
  const db = req.db;

  if (!OAUTH_CONFIGS[provider]) {
    return res.status(400).send('不支持的登录方式');
  }

  // 验证state参数
  if (!req.session.oauthState || req.session.oauthState !== state) {
    return res.status(400).send('无效的请求参数');
  }

  // 清除state
  delete req.session.oauthState;

  // 取并清除绑定意图（/auth-url 时写入，login 为默认）
  const intent = req.session.oauthIntent || 'login';
  delete req.session.oauthIntent;

  const source = normalizeOAuthSource(req.session.oauthSource);
  const redirectBase = source === 'image-share' ? '/image-share' : '/';

  // 获取OAuth配置
  const config = queryOne(db, 'SELECT * FROM oauth_providers WHERE provider = ? AND is_enabled = 1', [provider]);
  if (!config) {
    return res.redirect('/auth/' + source + '/login?error=该登录方式未启用');
  }

  // 解密 client_secret（加密存储以 ENC: 前缀标识）
  if (config.client_secret && config.client_secret.startsWith('ENC:')) {
    try {
      const { decrypt } = require('../config/crypto-secure');
      config.client_secret = decrypt(config.client_secret);
    } catch (e) {
      config.client_secret = '';
    }
  }

  // 获取redirect_uri（与授权链接生成处保持一致）
  const redirectUri = resolveRedirectUri(req, provider, config);

  // 获取access_token
  const tokenResult = await getAccessToken(provider, config, code, redirectUri);
  if (!tokenResult || !tokenResult.accessToken) {
    return res.redirect('/auth/' + source + '/login?error=登录失败，请重试');
  }

  // 获取用户信息
  const userInfo = await getUserInfo(provider, config, tokenResult.accessToken, tokenResult.openid);
  if (!userInfo || !userInfo.open_id) {
    return res.redirect('/auth/' + source + '/login?error=获取用户信息失败');
  }
  const safeOAuthNickname = sanitizeOAuthNickname(userInfo.nickname, '');
  const safeOAuthAvatar = normalizeAvatarUrl(userInfo.avatar);
  userInfo.nickname = safeOAuthNickname;
  userInfo.avatar = safeOAuthAvatar;

  // ============ 绑定意图：将第三方账号绑定到当前登录用户 ============
  if (intent === 'bind') {
    const sessionUser = req.session.user;
    if (!sessionUser) {
      return res.redirect('/auth/' + source + '/login?error=请先登录后再绑定第三方账号');
    }

    const dbUser = queryOne(db, 'SELECT * FROM users WHERE id = ?', [sessionUser.id]);
    if (!dbUser) {
      return res.redirect('/account?error=' + encodeURIComponent('用户不存在，请重新登录'));
    }

    const existingBinding = queryOne(db, 'SELECT * FROM user_oauth_bindings WHERE provider = ? AND open_id = ?', [provider, userInfo.open_id]);

    if (existingBinding) {
      // 该第三方账号已被其他用户绑定：提示且不切换账号
      if (existingBinding.user_id !== dbUser.id) {
        return res.redirect('/account?error=' + encodeURIComponent('该' + (OAUTH_CONFIGS[provider]?.name || provider) + '账号已被其他用户绑定'));
      }
      // 已绑定当前用户：刷新 token 与资料
      db.run('UPDATE user_oauth_bindings SET access_token = ?, nickname = ?, avatar = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [tokenResult.accessToken, userInfo.nickname || '', userInfo.avatar || '', existingBinding.id]);
      saveDatabase();
      return res.redirect('/account?success=' + encodeURIComponent('已绑定 ' + (OAUTH_CONFIGS[provider]?.name || provider) + ' 账号'));
    }

    // 未绑定：写入绑定关系
    db.run('INSERT INTO user_oauth_bindings (user_id, provider, open_id, access_token, nickname, avatar) VALUES (?, ?, ?, ?, ?, ?)',
      [dbUser.id, provider, userInfo.open_id, tokenResult.accessToken, safeOAuthNickname, safeOAuthAvatar]);
    if (safeOAuthAvatar) {
      db.run('UPDATE users SET avatar = ? WHERE id = ?', [safeOAuthAvatar, dbUser.id]);
    }
    if (!dbUser.nickname && safeOAuthNickname) {
      db.run('UPDATE users SET nickname = ? WHERE id = ?', [safeOAuthNickname, dbUser.id]);
    }
    saveDatabase();

    // 记录绑定日志
    try {
      logActivity(db, {
        user_id: dbUser.id,
        username: dbUser.username,
        action: 'oauth_bind',
        target_type: 'auth',
        target_title: OAUTH_CONFIGS[provider]?.name || provider,
        detail: `用户 ${dbUser.username} 绑定 ${OAUTH_CONFIGS[provider]?.name || provider} 账号`,
        ip: req.ip
      });
    } catch (e) { /* 日志记录失败不影响绑定 */ }

    return res.redirect('/account?success=' + encodeURIComponent('已绑定 ' + (OAUTH_CONFIGS[provider]?.name || provider) + ' 账号'));
  }

  // 查找已绑定的用户
  const binding = queryOne(db, 'SELECT * FROM user_oauth_bindings WHERE provider = ? AND open_id = ?', [provider, userInfo.open_id]);

  if (binding) {
    // 已绑定，直接登录
    const user = queryOne(db, 'SELECT * FROM users WHERE id = ?', [binding.user_id]);

    if (!user || user.status === 'disabled' || user.status === 0) {
      return res.redirect('/auth/' + source + '/login?error=账号已被禁用');
    }

    if (user.status === 'pending') {
      return res.redirect('/auth/' + source + '/login?error=账号未激活');
    }

    // 更新token
    db.run('UPDATE user_oauth_bindings SET access_token = ?, nickname = ?, avatar = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [tokenResult.accessToken, safeOAuthNickname, safeOAuthAvatar, binding.id]);

    // 同步头像/昵称到用户资料（头像非空才覆盖，昵称为空才填充）
    if (safeOAuthAvatar) {
      db.run('UPDATE users SET avatar = ? WHERE id = ?', [safeOAuthAvatar, user.id]);
    }
    if (!user.nickname && safeOAuthNickname) {
      db.run('UPDATE users SET nickname = ? WHERE id = ?', [safeOAuthNickname, user.id]);
    }
    saveDatabase();

    // 记录登录日志
    try {
      logActivity(db, {
        user_id: user.id,
        username: user.username,
        action: 'oauth_login',
        target_type: 'auth',
        target_title: OAUTH_CONFIGS[provider]?.name || provider,
        detail: `用户 ${user.username} 通过 ${OAUTH_CONFIGS[provider]?.name || provider} 登录成功`,
        ip: req.ip
      });
    } catch (e) {
      // 日志记录失败不影响登录流程
    }

    return establishSession(req, res, user, redirectBase, source);
  }

  // 未绑定，检查是否有相同邮箱的用户（仅限邮箱已验证的提供商，防止账号接管）
  // Google 需额外校验 verified_email=true（未验证邮箱可能被攻击者注册同名地址）
  if (userInfo.email && (provider === 'github' || (provider === 'google' && userInfo.verified_email === true))) {
    const existingUser = queryOne(db, 'SELECT * FROM users WHERE email = ?', [userInfo.email]);

    if (existingUser && existingUser.status === 'active') {
      // 自动绑定到已有用户
      db.run('INSERT INTO user_oauth_bindings (user_id, provider, open_id, access_token, nickname, avatar) VALUES (?, ?, ?, ?, ?, ?)',
        [existingUser.id, provider, userInfo.open_id, tokenResult.accessToken, safeOAuthNickname, safeOAuthAvatar]);

      // 同步头像/昵称
      if (safeOAuthAvatar) {
        db.run('UPDATE users SET avatar = ? WHERE id = ?', [safeOAuthAvatar, existingUser.id]);
      }
      if (!existingUser.nickname && safeOAuthNickname) {
        db.run('UPDATE users SET nickname = ? WHERE id = ?', [safeOAuthNickname, existingUser.id]);
      }
      saveDatabase();

      // 记录日志
      try {
        logActivity(db, {
          user_id: existingUser.id,
          username: existingUser.username,
          action: 'oauth_bind',
          target_type: 'auth',
          target_title: OAUTH_CONFIGS[provider]?.name || provider,
          detail: `用户 ${existingUser.username} 自动绑定 ${OAUTH_CONFIGS[provider]?.name || provider} 并登录`,
          ip: req.ip
        });
      } catch (e) { /* 日志记录失败不影响登录 */ }

      return establishSession(req, res, existingUser, redirectBase, source);
    }
  }

  // 没有已绑定或相同邮箱的用户：已登录用户不应进入注册流程
  if (req.session.user) {
    const errorRedirect = source === 'image-share' ? '/image-share' : '/account';
    return res.redirect(errorRedirect + '?error=' + encodeURIComponent('该第三方账号未绑定任何用户，请先退出登录后使用第三方账号登录'));
  }

  // 存储OAuth信息到session，跳转选择页（未绑定账号时：直接登录 or 注册）
  req.session.oauthPending = {
    provider: provider,
    providerName: OAUTH_CONFIGS[provider]?.name || provider,
    userInfo: userInfo,
    accessToken: tokenResult.accessToken,
    source: source
  };

  return res.redirect('/auth/' + source + '/register');
}));

/**
 * 建立登录会话（重建 session 防止会话固定攻击，然后写入用户信息并跳转）
 * 维护模式下普通账号无法建立登录会话。
 */
function establishSession(req, res, user, redirectBase, source) {
  if (getMaintenanceStatus().enabled && user.role !== 'super_admin') {
    const loginSource = source === 'image-share' ? 'image-share' : 'frontend';
    return res.redirect('/auth/' + loginSource + '/login?error=' + encodeURIComponent('系统维护中，辛苦等待'));
  }

  req.session.regenerate((err) => {
    if (err) {
      console.error('OAuth 会话重建失败:', err.message);
    }
    req.session.user = {
      id: user.id,
      uid: user.uid || '',
      username: user.username,
      email: user.email,
      nickname: user.nickname || user.username,
      role: user.role,
      avatar: user.avatar || '/assets/images/default-avatar.png'
    };
    // 未绑定邮箱：本次登录后的首个页面导航提示绑定（由 app.js 消费一次）
    req.session.promptBindEmail = !user.email;
    req.session.save(() => res.redirect(redirectBase));
  });
}

/**
 * 根据第三方昵称生成唯一用户名（仅保留中文/字母/数字/下划线，3-20 位，冲突自动加后缀）
 */
function generateOAuthUsername(db, nickname) {
  let base = String(nickname || '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9_]/g, '').trim();
  if (!base) base = '用户';
  if (base.length < 3) base = (base + '用户').slice(0, 20);
  if (base.length > 20) base = base.slice(0, 20);
  if (!/^[\u4e00-\u9fa5a-zA-Z0-9_]{3,20}$/.test(base)) base = ('用户' + base).slice(0, 20);
  let candidate = base;
  let suffix = 2;
  while (queryOne(db, 'SELECT id FROM users WHERE username = ?', [candidate])) {
    const suffixStr = '_' + suffix;
    candidate = base.slice(0, 20 - suffixStr.length) + suffixStr;
    suffix++;
    if (suffix > 9999) {
      candidate = '用户' + crypto.randomBytes(3).toString('hex');
      if (!queryOne(db, 'SELECT id FROM users WHERE username = ?', [candidate])) break;
    }
  }
  return candidate;
}

// 第三方登录未绑定账号时的「直接登录」：自动创建账号并绑定（使用第三方邮箱作为账号邮箱）
router.post('/direct-login', (req, res) => {
  const db = req.db;
  const oauthPending = req.session.oauthPending || null;
  if (!oauthPending || !oauthPending.userInfo || !oauthPending.userInfo.open_id) {
    const fallbackSource = oauthPending && oauthPending.source ? oauthPending.source : 'frontend';
    return res.redirect('/auth/' + fallbackSource + '/login?error=' + encodeURIComponent('登录状态已失效，请重新使用第三方登录'));
  }

  const { provider, providerName, userInfo, accessToken, source } = oauthPending;
  const redirectBase = source === 'image-share' ? '/image-share' : '/';

  // 再次确认该第三方账号未被绑定（防止重复创建账号）
  const existingBinding = queryOne(db, 'SELECT * FROM user_oauth_bindings WHERE provider = ? AND open_id = ?', [provider, userInfo.open_id]);
  if (existingBinding) {
    const existingUser = queryOne(db, 'SELECT * FROM users WHERE id = ?', [existingBinding.user_id]);
    if (existingUser && existingUser.status === 'active') {
      delete req.session.oauthPending;
      return establishSession(req, res, existingUser, redirectBase, source);
    }
    delete req.session.oauthPending;
    return res.redirect('/auth/' + source + '/login?error=' + encodeURIComponent('该账号状态异常，请联系管理员'));
  }

  // 维护模式：不允许通过第三方登录创建新账号（已有账号登录由 establishSession 按角色判断）
  if (getMaintenanceStatus().enabled) {
    delete req.session.oauthPending;
    return res.redirect('/auth/' + source + '/login?error=' + encodeURIComponent('系统维护中，辛苦等待'));
  }

  // 生成唯一用户名
  const username = generateOAuthUsername(db, userInfo.nickname);

  // 邮箱处理：仅采用第三方平台已验证的邮箱；若已被其他账号占用则留空（避免冲突，不覆盖原账号）
  let email = '';
  if (userInfo.email && (provider === 'github' || (provider === 'google' && userInfo.verified_email === true))) {
    const emailTaken = queryOne(db, 'SELECT id FROM users WHERE email = ?', [userInfo.email]);
    if (!emailTaken) email = userInfo.email;
  }

  // 创建账号：随机密码（无密码可登录，通过 OAuth 绑定登录），状态直接激活
  const hashedPassword = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);
  const uid = generateUid(db);
  const safeDirectNickname = sanitizeOAuthNickname(userInfo.nickname, username);
  const safeDirectAvatar = normalizeAvatarUrl(userInfo.avatar);
  db.run("INSERT INTO users (uid, username, password, email, nickname, role, status, avatar) VALUES (?, ?, ?, ?, ?, 'user', 'active', '/assets/images/default-avatar.png')",
    [uid, username, hashedPassword, email, safeDirectNickname]);
  saveDatabase();

  const newUser = queryOne(db, 'SELECT * FROM users WHERE username = ?', [username]);
  if (!newUser) {
    return res.redirect('/auth/' + source + '/register?choice=register&error=' + encodeURIComponent('账号创建失败，请重试'));
  }

  // 绑定 OAuth 并同步头像/昵称
  db.run('INSERT INTO user_oauth_bindings (user_id, provider, open_id, access_token, nickname, avatar) VALUES (?, ?, ?, ?, ?, ?)',
    [newUser.id, provider, userInfo.open_id, accessToken, sanitizeOAuthNickname(userInfo.nickname, ''), safeDirectAvatar]);
  if (safeDirectAvatar) {
    db.run('UPDATE users SET avatar = ? WHERE id = ?', [safeDirectAvatar, newUser.id]);
  }
  grantDefaultPermissions(db, newUser.id, newUser.id);
  saveDatabase();

  // 记录日志
  try {
    logActivity(db, {
      user_id: newUser.id,
      username: username,
      action: 'oauth_register',
      target_type: 'auth',
      target_title: providerName,
      detail: `用户 ${username} 通过 ${providerName} 直接登录创建账号${email ? '（邮箱 ' + email + '）' : ''}`,
      ip: req.ip
    });
  } catch (e) { /* 日志记录失败不影响登录 */ }

  // 清除暂存并建立会话
  delete req.session.oauthPending;
  return establishSession(req, res, newUser, redirectBase, source);
});

// 获取OAuth登录URL (AJAX接口)
router.get('/auth-url/:provider', (req, res) => {
  const { provider } = req.params;
  const { source, intent } = req.query;
  const db = req.db;

  if (!OAUTH_CONFIGS[provider]) {
    return res.status(400).json({ error: '不支持的登录方式' });
  }

  const config = queryOne(db, 'SELECT * FROM oauth_providers WHERE provider = ? AND is_enabled = 1', [provider]);
  if (!config || !config.client_id) {
    return res.status(400).json({ error: '该登录方式未配置或未启用' });
  }

  // 生成state
  const state = generateState();
  req.session.oauthState = state;
  req.session.oauthSource = normalizeOAuthSource(source);
  req.session.oauthIntent = intent === 'bind' ? 'bind' : 'login';

  // 获取redirect_uri（与授权链接生成处保持一致）
  const redirectUri = resolveRedirectUri(req, provider, config);

  // 生成授权URL
  const authUrl = getAuthUrl(provider, config, state, redirectUri);

  if (!authUrl) {
    return res.status(400).json({ error: '生成授权URL失败' });
  }

  res.json({ url: authUrl });
});

module.exports = { router, getEnabledProviders, initDefaultProviders, OAUTH_CONFIGS };
