/**
 * 用户权限申请路由（前台）
 * 页面/接口：
 *   GET  /permissions/apply        —— 权限申请页（按分类展示全部权限 + 搜索/筛选 + 已拥有/已覆盖/待审核状态 + 批量选择）
 *   POST /permissions/apply        —— 提交单个权限申请（每用户每小时限 5 次；校验存在/未拥有/未覆盖/无待审重复）
 *   POST /permissions/apply/batch  —— 批量提交权限申请（单次最多 10 项，逐项校验并合并通知审批人）
 *   POST /permissions/cancel       —— 取消待审核的申请（仅本人、仅 pending 状态）
 */
const express = require('express');
const router = express.Router();
const { isAuthenticated, getUserPermKeys, hasPermKey } = require('../middlewares/auth');
const { doubleSubmitCookie } = require('../middlewares/security');
const { saveDatabase, queryAll, queryOne } = require('../config/database');
const { logActivity } = require('../config/activity');
const { createNotification } = require('./community');
const {
  isHighRiskPerm,
  isUltraHighRiskPerm,
  notifyStageApprover,
  getCurrentApproverName
} = require('../utils/permission-flow');
const { handleRateLimitExceeded } = require('../middlewares/rate-limiter');
const { verifyRateLimitPass } = require('../services/captcha-challenge');
const { boundedSet } = require('../utils/common');

// 简单的速率限制：每个用户每小时最多提交5次申请请求（批量按1次计）
const applicationRateLimit = new Map();
const RATE_LIMIT_WINDOW = 60 * 60 * 1000; // 1小时
const MAX_APPLICATIONS_PER_WINDOW = 5;

function checkRateLimit(userId) {
  const now = Date.now();
  const userRecord = applicationRateLimit.get(userId) || { count: 0, windowStart: now };

  if (now - userRecord.windowStart > RATE_LIMIT_WINDOW) {
    userRecord.count = 0;
    userRecord.windowStart = now;
  }

  if (userRecord.count >= MAX_APPLICATIONS_PER_WINDOW) {
    return false;
  }

  userRecord.count++;
  boundedSet(applicationRateLimit, userId, userRecord, 5000, r => (now - r.windowStart) > RATE_LIMIT_WINDOW);
  return true;
}

const appRateCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [userId, record] of applicationRateLimit.entries()) {
    if (now - record.windowStart > RATE_LIMIT_WINDOW) {
      applicationRateLimit.delete(userId);
    }
  }
}, 10 * 60 * 1000);
if (appRateCleanupTimer.unref) appRateCleanupTimer.unref();

// 权限分类定义（与 permissions 表 category 列一致；用于申请页分组展示）
const PERMISSION_CATEGORIES = {
  'basic': { name: '前端访问', description: '网站前台功能模块访问与动态发布权限' },
  'content': { name: '内容管理', description: '文章、小说、页面等内容的查看、创作与管理' },
  'community': { name: '社区与消息', description: '评论、站内信等社区治理权限' },
  'image': { name: '图片分享', description: '图片上传、审核、分类与评论管理' },
  'ai': { name: 'AI 应用', description: 'AI 生图、AI 聊天的后台配置与导出管理' },
  'spreadsheet': { name: '在线表格', description: '在线表格的管理权限' },
  'system': { name: '系统管理', description: '审批、用户、权限、设置、数据备份等核心管理权限' }
};

function findCoveringPerm(db, userPermKeys, userRole, targetPermKey) {
  if (userRole === 'super_admin') return '超级管理员';
  if (!Array.isArray(userPermKeys) || userPermKeys.includes(targetPermKey)) return '';
  for (const owned of userPermKeys) {
    if (hasPermKey([owned], targetPermKey)) {
      const info = queryOne(db, 'SELECT perm_name FROM permissions WHERE perm_key = ?', [owned]);
      return info ? info.perm_name : owned;
    }
  }
  return '';
}

function getApprovalFlowLabel(perm, userRole) {
  const high = Number(perm.high_risk) === 1 || (userRole === 'admin' && String(perm.perm_key || '').endsWith('.manage'));
  const ultra = Number(perm.ultra_high_risk) === 1;
  if (ultra) return '三级审批（对应管理员 → 上级 → 超管）';
  if (high) return '二级审批（对应管理员 → 上级终审）';
  return '一级审批（对应管理员批准即生效）';
}

function getPermCategory(perm) {
  const permKey = typeof perm === 'string' ? perm : (perm && perm.perm_key);
  if (!permKey) return 'system';
  if (perm && typeof perm === 'object' && perm.category) return perm.category;
  if (permKey.endsWith('.access') || permKey.endsWith('.view') || permKey.endsWith('.use')) return 'basic';
  return 'system';
}

// 用户申请权限页面
router.get('/permissions/apply', isAuthenticated, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const userRole = req.session.user.role;
  const focusPermKey = typeof req.query.perm === 'string' ? req.query.perm.trim().slice(0, 80) : '';
  const returnPath = typeof req.query.from === 'string' && req.query.from.startsWith('/') ? req.query.from : '';

  const allPermissions = queryAll(db, 'SELECT * FROM permissions ORDER BY sort_order ASC, id ASC');

  // 获取有效权限（过滤已过期权限）
  const userPermKeys = userRole === 'super_admin'
    ? allPermissions.map(p => p.perm_key)
    : getUserPermKeys(db, userId);

  const pendingApps = queryAll(db,
    'SELECT * FROM permission_applications WHERE user_id = ? AND status = ? ORDER BY created_at DESC',
    [userId, 'pending']
  );
  const pendingPermKeys = pendingApps.map(a => a.perm_key);

  const allApps = queryAll(db,
    'SELECT pa.*, p.perm_name, p.description, p.ultra_high_risk AS perm_ultra_high_risk FROM permission_applications pa LEFT JOIN permissions p ON pa.perm_key = p.perm_key WHERE pa.user_id = ? ORDER BY pa.created_at DESC',
    [userId]
  );

  const permissionsByCategory = {};
  Object.keys(PERMISSION_CATEGORIES).forEach(catKey => {
    permissionsByCategory[catKey] = {
      ...PERMISSION_CATEGORIES[catKey],
      permissions: []
    };
  });

  allPermissions.forEach(perm => {
    const category = getPermCategory(perm);
    if (!permissionsByCategory[category]) {
      permissionsByCategory[category] = {
        ...(PERMISSION_CATEGORIES[category] || { name: category, description: '' }),
        permissions: []
      };
    }
    const isOwned = userPermKeys.includes(perm.perm_key);
    const coveredBy = isOwned ? '' : findCoveringPerm(db, userPermKeys, userRole, perm.perm_key);
    permissionsByCategory[category].permissions.push({
      ...perm,
      isOwned: isOwned,
      coveredBy: coveredBy,
      isCovered: Boolean(coveredBy),
      isPending: pendingPermKeys.includes(perm.perm_key),
      approvalFlowLabel: getApprovalFlowLabel(perm, userRole)
    });
  });

  Object.keys(permissionsByCategory).forEach(catKey => {
    if (permissionsByCategory[catKey].permissions.length === 0) {
      delete permissionsByCategory[catKey];
    }
  });

  const userRecord = applicationRateLimit.get(userId);
  const rateLimitInfo = {
    remaining: userRecord ? Math.max(0, MAX_APPLICATIONS_PER_WINDOW - userRecord.count) : MAX_APPLICATIONS_PER_WINDOW,
    max: MAX_APPLICATIONS_PER_WINDOW,
    resetAt: userRecord ? new Date(userRecord.windowStart + RATE_LIMIT_WINDOW).toISOString() : null
  };

  allApps.forEach(app => {
    if (app.status === 'pending') {
      app.currentApproverName = getCurrentApproverName(db, app);
    }
  });

  const mySuperior = queryOne(db,
    'SELECT s.username AS superior_username FROM users u LEFT JOIN users s ON u.superior_id = s.id WHERE u.id = ?',
    [userId]);

  res.render('frontend/permission-apply', {
    user: req.session.user,
    permissionsByCategory: permissionsByCategory,
    allPermissions: allPermissions,
    userPermKeys: userPermKeys,
    pendingPermKeys: pendingPermKeys,
    applications: allApps,
    rateLimitInfo: rateLimitInfo,
    focusPermKey: focusPermKey,
    returnPath: returnPath,
    mySuperiorName: mySuperior ? mySuperior.superior_username : null,
    settings: res.locals.settings || {}
  });
});

function createSingleApplication(db, user, permKey, reasonText) {
  const perm = queryOne(db, 'SELECT * FROM permissions WHERE perm_key = ?', [permKey]);
  if (!perm) return { ok: false, reason: '权限不存在' };

  const activeKeys = getUserPermKeys(db, user.id);
  if (user.role === 'super_admin' || activeKeys.includes(permKey)) {
    return { ok: false, reason: '您已拥有此权限' };
  }
  const covered = findCoveringPerm(db, activeKeys, user.role, permKey);
  if (covered) {
    return { ok: false, reason: '您持有的上位权限「' + covered + '」已自动覆盖此权限' };
  }

  const pendingApp = queryOne(db,
    'SELECT id FROM permission_applications WHERE user_id = ? AND perm_key = ? AND status = ?',
    [user.id, permKey, 'pending']
  );
  if (pendingApp) {
    return { ok: false, reason: '该权限已有待审核的申请' };
  }

  const highRisk = isHighRiskPerm(db, permKey, user.role) ? 1 : 0;
  const ultraHighRisk = isUltraHighRiskPerm(db, permKey) ? 1 : 0;
  db.run(
    'INSERT INTO permission_applications (user_id, perm_key, reason, high_risk, approval_stage) VALUES (?, ?, ?, ?, 1)',
    [user.id, permKey, reasonText, highRisk]
  );

  const newApp = queryOne(db,
    'SELECT * FROM permission_applications WHERE user_id = ? AND perm_key = ? AND status = ? ORDER BY id DESC LIMIT 1',
    [user.id, permKey, 'pending']
  );
  return { ok: true, perm, highRisk, ultraHighRisk, app: newApp };
}

// 用户提交单个权限申请
router.post('/permissions/apply', isAuthenticated, doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const { perm_key, reason } = req.body;

  if (!perm_key) {
    return res.status(400).json({ error: '请选择要申请的权限' });
  }
  if (reason && reason.length > 500) {
    return res.status(400).json({ error: '申请原因不能超过500字' });
  }

  if (!checkRateLimit(userId)) {
    if (verifyRateLimitPass(req, 'permission_apply')) {
      applicationRateLimit.set(userId, { count: 1, windowStart: Date.now() });
    } else {
      return handleRateLimitExceeded(req, res, {
        scope: 'permission_apply',
        message: '申请过于频繁，请完成安全验证后继续提交'
      });
    }
  }

  const created = createSingleApplication(db, req.session.user, String(perm_key).trim(), String(reason || '').trim());
  if (!created.ok) {
    return res.status(400).json({ error: created.reason });
  }

  saveDatabase();
  if (created.app) {
    notifyStageApprover(db, createNotification, created.app, req.session.user.username, created.perm.perm_name, userId);
  }

  logActivity(db, {
    user_id: userId,
    username: req.session.user.username,
    action: 'apply',
    target_type: 'permission',
    target_id: created.app ? created.app.id : 0,
    target_title: created.perm.perm_name,
    detail: '申请权限: ' + created.perm.perm_name + (created.ultraHighRisk ? '（超高危三级审批）' : (created.highRisk ? '（高危二级审批）' : '')),
    ip: req.ip
  });

  res.json({
    success: true,
    message: created.ultraHighRisk
      ? '申请已提交：该权限属于超高危流程，需经对应管理员、上级管理员及超级管理员三级审批'
      : (created.highRisk
        ? '申请已提交：该权限属于高危流程，需经对应管理员及其上级两级审批'
        : '申请已提交，等待您的对应管理员审批后系统将自动确认生效')
  });
});

// 用户批量提交权限申请（单次最多 10 项）
router.post('/permissions/apply/batch', isAuthenticated, doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const rawKeys = Array.isArray(req.body.perm_keys) ? req.body.perm_keys : [];
  const reasonText = String(req.body.reason || '').trim();

  const permKeys = [];
  rawKeys.forEach(k => {
    const s = String(k || '').trim();
    if (s && !permKeys.includes(s)) permKeys.push(s);
  });

  if (permKeys.length === 0) {
    return res.status(400).json({ error: '请至少选择一项要申请的权限' });
  }
  if (permKeys.length > 10) {
    return res.status(400).json({ error: '单次批量申请最多选择 10 项权限' });
  }
  if (reasonText.length > 500) {
    return res.status(400).json({ error: '申请原因不能超过500字' });
  }

  if (!checkRateLimit(userId)) {
    if (verifyRateLimitPass(req, 'permission_apply')) {
      applicationRateLimit.set(userId, { count: 1, windowStart: Date.now() });
    } else {
      return handleRateLimitExceeded(req, res, {
        scope: 'permission_apply',
        message: '申请过于频繁，请完成安全验证后继续提交'
      });
    }
  }

  const submitted = [];
  const skipped = [];

  for (const pk of permKeys) {
    const created = createSingleApplication(db, req.session.user, pk, reasonText);
    if (created.ok) {
      submitted.push(created);
    } else {
      skipped.push({ perm_key: pk, reason: created.reason });
    }
  }

  if (submitted.length === 0) {
    return res.status(400).json({
      error: skipped[0] ? ('没有可提交的权限：' + skipped[0].reason) : '没有可提交的权限',
      skipped
    });
  }

  saveDatabase();
  submitted.forEach(item => {
    if (item.app) {
      notifyStageApprover(db, createNotification, item.app, req.session.user.username, item.perm.perm_name, userId);
    }
  });

  logActivity(db, {
    user_id: userId,
    username: req.session.user.username,
    action: 'apply',
    target_type: 'permission',
    target_id: submitted[0].app ? submitted[0].app.id : 0,
    target_title: '批量申请 ' + submitted.length + ' 项权限',
    detail: '批量申请权限 (' + submitted.length + ' 项): ' + submitted.map(s => s.perm.perm_key).join(', '),
    ip: req.ip
  });

  res.json({
    success: true,
    submitted: submitted.map(s => ({ perm_key: s.perm.perm_key, perm_name: s.perm.perm_name })),
    skipped,
    message: `成功提交 ${submitted.length} 项权限申请` + (skipped.length > 0 ? `，已跳过 ${skipped.length} 项` : '')
  });
});

// 用户取消权限申请
router.post('/permissions/cancel', isAuthenticated, doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const { application_id } = req.body;

  if (!application_id) {
    return res.status(400).json({ error: '参数不完整' });
  }

  const app = queryOne(db,
    'SELECT * FROM permission_applications WHERE id = ? AND user_id = ? AND status = ?',
    [application_id, userId, 'pending']
  );

  if (!app) {
    return res.status(404).json({ error: '申请不存在或已处理' });
  }

  db.run('DELETE FROM permission_applications WHERE id = ?', [application_id]);
  saveDatabase();

  res.json({ success: true, message: '申请已取消' });
});

module.exports = router;
