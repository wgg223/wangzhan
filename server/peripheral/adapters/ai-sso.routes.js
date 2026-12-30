/**
 * AI 微服务单点登录（SSO）路由
 * 目标：AI 聊天 / 生图 / 画布 / 角色卡广场运行在独立进程、独立端口或独立站点，
 *       但账号体系仍完全使用主站（同一 users 表 + 同一 SESSION_SECRET + 同一 SQLite 会话库）。
 *
 * 两种部署形态：
 *   1) 同机不同端口 / 同一主域名反代：浏览器 Cookie 天然共用（Cookie 不区分端口），
 *      主站登录后直接访问 AI 站即可，无需走票据；
 *   2) 独立 IP / 独立域名：Cookie 不互通，通过一次性票据跳转建立 AI 站本地会话：
 *      浏览器 → 主站 /auth/ai-handoff（登录后签发 60 秒单次票据）
 *             → AI 站 /auth/ai-login?token=…（核销票据，regenerate 会话）
 *             → 目标页面。
 *
 * 安全约束：
 *   - 票据只落库 SHA-256 摘要，明文只在跳转 URL 中出现一次，60 秒过期、核销即作废；
 *   - target 仅允许站内路径（以 / 开头，禁止 //、反斜杠、协议），防开放重定向；
 *   - 仅 status=active 的账号可换取 AI 站会话；
 *   - 所有票据核销都不记录到访问日志，避免日志泄露。
 */

const express = require('express');
const crypto = require('crypto');
const { queryOne, saveDatabase } = require('../../core/db/database');
const { doubleSubmitCookie } = require('../../core/security/security');
const { logActivity } = require('../../core/infra/activity');

const router = express.Router();          // 主站：/auth/ai-handoff
const aiBridgeRouter = express.Router();  // AI 站：/auth/ai-login 等

const TOKEN_TTL_MS = 60 * 1000;
const DEFAULT_TARGET = '/ai-chat';

/** 主站对外地址：环境变量优先，其次后台「站点地址」设置（兼容未生成 .env.ai 的在线更新部署） */
function mainSiteUrl(db) {
  let raw = process.env.MAIN_SITE_URL || process.env.SITE_URL || '';
  if (!raw && db) {
    try {
      const row = queryOne(db, "SELECT setting_value FROM settings WHERE setting_key = 'site_url'");
      raw = (row && row.setting_value) || '';
    } catch (e) { /* 数据库未就绪时忽略 */ }
  }
  return String(raw || '').replace(/\/+$/, '');
}

/** AI 站对外地址：未显式配置时回退主站地址（同域路径分流部署） */
function aiServiceUrl(db) {
  const raw = process.env.AI_SERVICE_URL || mainSiteUrl(db) || '';
  return String(raw || '').replace(/\/+$/, '');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/** 只允许站内相对路径，防开放重定向 */
function safeTarget(raw) {
  const value = typeof raw === 'string' ? raw : '';
  if (!value || value.length > 500) return DEFAULT_TARGET;
  if (!value.startsWith('/') || value.startsWith('//')) return DEFAULT_TARGET;
  if (value.includes('\\') || value.includes('://')) return DEFAULT_TARGET;
  return value;
}

function handoffPath(target) {
  return '/auth/ai-handoff?target=' + encodeURIComponent(safeTarget(target));
}

function buildSessionUser(user) {
  return {
    id: user.id,
    uid: user.uid || '',
    username: user.username,
    email: user.email,
    nickname: user.nickname || user.username,
    role: user.role,
    avatar: user.avatar || '/assets/images/default-avatar.png',
    token_version: Number(user.token_version || 0)
  };
}

// ============================================================
// 主站：签发一次性票据并跳转 AI 站
// ============================================================
router.get('/ai-handoff', (req, res) => {
  const db = req.db;
  const target = safeTarget(req.query.target);

  if (!req.session || !req.session.user) {
    return res.redirect('/auth/frontend/login?returnTo=' + encodeURIComponent(handoffPath(target)));
  }

  const aiUrl = aiServiceUrl(db);
  if (!aiUrl) {
    return res.status(503).type('text/plain; charset=utf-8')
      .send('AI 站点地址未配置：请在服务器 .env.ai 或环境变量中设置 AI_SERVICE_URL 后重启服务。');
  }

  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  try {
    // 顺带清理过期/已核销票据（避免表无限增长）
    db.run('DELETE FROM ai_sso_tokens WHERE expires_at < ? OR used_at IS NOT NULL', [now - 5 * 60 * 1000]);
    db.run('INSERT INTO ai_sso_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
      [hashToken(token), req.session.user.id, now + TOKEN_TTL_MS]);
    saveDatabase();
  } catch (err) {
    console.error('[ai-sso] 票据写入失败:', err.message);
    return res.status(500).type('text/plain; charset=utf-8').send('登录跳转失败，请稍后重试。');
  }

  res.redirect(aiUrl + '/auth/ai-login?token=' + encodeURIComponent(token) +
    '&target=' + encodeURIComponent(target));
});

// ============================================================
// AI 站：接收票据，建立本服务会话
// ============================================================
function handleAiLogin(req, res) {
  const target = safeTarget(req.query.target);
  const token = String(req.query.token || '');

  const fail = (message) => {
    // 票据无效时回到主站重新签发；主站会按登录态决定是否要求先登录
    const main = mainSiteUrl(req.db);
    if (main) {
      return res.redirect(main + '/auth/ai-handoff?target=' + encodeURIComponent(target));
    }
    return res.status(400).type('text/plain; charset=utf-8').send(message || '登录票据无效或已过期，请返回主站重新登录。');
  };

  if (token.length < 32) return fail();

  const db = req.db;
  const now = Date.now();
  let row;
  let user;
  try {
    row = queryOne(db, 'SELECT id, user_id, expires_at, used_at FROM ai_sso_tokens WHERE token_hash = ?', [hashToken(token)]);
    if (!row || row.used_at || Number(row.expires_at) < now) return fail();
    // 先核销（单次使用），再建会话，检查受影响行数防并发重放
    const upd = db.run('UPDATE ai_sso_tokens SET used_at = datetime(\'now\') WHERE id = ? AND used_at IS NULL', [row.id]);
    if (upd && typeof upd.changes === 'number' && upd.changes !== 1) return fail();
    saveDatabase();
    user = queryOne(db, 'SELECT * FROM users WHERE id = ?', [row.user_id]);
  } catch (err) {
    console.error('[ai-sso] 票据核销失败:', err.message);
    return fail('登录票据核销失败，请返回主站重试。');
  }

  if (!user || user.status === 'disabled' || user.status === 0 || user.status === 'pending') {
    return fail('账号不可用，请返回主站检查账号状态。');
  }

  req.session.regenerate((err) => {
    if (err) {
      console.error('[ai-sso] 会话重建失败:', err.message);
      return fail('登录状态创建失败，请重试。');
    }
    req.session.user = buildSessionUser(user);
    // AI 站不承载绑定邮箱页面，不触发主站的绑定提醒
    req.session.promptBindEmail = false;
    req.session.save((saveErr) => {
      if (saveErr) {
        console.error('[ai-sso] 会话保存失败:', saveErr.message);
        return fail('登录状态保存失败，请重试。');
      }
      try {
        if (db) {
          logActivity(db, {
            user_id: user.id,
            username: user.username,
            action: 'login',
            target_type: 'auth',
            target_title: 'AI 微服务',
            detail: `用户 ${user.username} 通过主站票据登录 AI 微服务`,
            ip: req.ip
          });
        }
      } catch (logErr) { console.error('[ai-sso] logActivity 错误:', logErr.message); }
      return res.redirect(target);
    });
  });
}

aiBridgeRouter.get('/ai-login', handleAiLogin);

// 主站兜底：未生成 .env.ai / 未配置 Nginx 分流时，同一个 /auth/ai-login 也能在主站核销。
// 只挂这一条路由，避免把 aiBridge 的其他「跳回主站」路由挂到主站后形成自我重定向循环。
const aiLoginRouter = express.Router();
aiLoginRouter.get('/ai-login', handleAiLogin);

// AI 站：把用户引导回主站登录（登录成功后自动回到 AI 站对应页面）
aiBridgeRouter.get(['/frontend/login', '/login'], (req, res) => {
  const main = mainSiteUrl(req.db);
  const target = safeTarget(req.query.returnTo || req.query.redirect || req.query.target || DEFAULT_TARGET);
  if (req.session && req.session.user) {
    return res.redirect(target);
  }
  if (!main) {
    return res.status(503).type('text/plain; charset=utf-8')
      .send('主站地址未配置：请设置 MAIN_SITE_URL 后重启 AI 服务。');
  }
  return res.redirect(main + '/auth/ai-handoff?target=' + encodeURIComponent(target));
});

// AI 站：注册 / 找回密码 / 改密等主站流程一律跳回主站
aiBridgeRouter.get(['/register', '/:source/register', '/forgot-password', '/:source/forgot-password',
  '/change-password', '/:source/change-password', '/change-username', '/:source/change-username',
  '/force-change-password', '/:source/force-change-password'], (req, res) => {
  const main = mainSiteUrl(req.db);
  if (!main) return res.status(503).type('text/plain; charset=utf-8').send('主站地址未配置。');
  return res.redirect(main + req.path);
});

// AI 站：注销当前 AI 站会话并回主站
aiBridgeRouter.post('/logout', doubleSubmitCookie, (req, res) => {
  const main = mainSiteUrl(req.db);
  const done = () => {
    if (main) return res.redirect(main + '/');
    return res.type('text/plain; charset=utf-8').send('已退出登录');
  };
  if (!req.session) return done();
  req.session.destroy(() => done());
});

// AI 站若被直接访问 /auth/ai-handoff，转交主站处理
aiBridgeRouter.get('/ai-handoff', (req, res) => {
  const main = mainSiteUrl(req.db);
  const target = safeTarget(req.query.target);
  if (!main) return res.status(503).type('text/plain; charset=utf-8').send('主站地址未配置。');
  return res.redirect(main + '/auth/ai-handoff?target=' + encodeURIComponent(target));
});

module.exports = {
  router,
  aiBridgeRouter,
  aiLoginRouter
};
