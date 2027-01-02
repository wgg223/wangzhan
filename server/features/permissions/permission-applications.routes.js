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
const { isAuthenticated, getUserPermKeys, hasPermKey, isSuperAdminOnlyPerm } = require('../../core/security/auth');
const { doubleSubmitCookie } = require('../../core/security/security');
const { saveDatabase, queryAll, queryOne } = require('../../core/db/database');
const { logActivity } = require('../../core/infra/activity');
const { createNotification } = require('../../core/infra/notify');
const {
  isHighRiskPerm,
  isUltraHighRiskPerm,
  notifyStageApprover,
  getCurrentApproverName,
  getApplicationMetaMap,
  upsertApplicationMeta,
  sweepExpiredPermissions
} = require('./permission-flow');
const {
  DURATION_PRESETS,
  PERMISSION_BUNDLES,
  getBundleByKey,
  parseDurationHours,
  formatDurationHours,
  formatUtcToLocal
} = require('./permission-groups');
const { handleRateLimitExceeded } = require('../../core/security/rate-limiter');
const { verifyRateLimitPass } = require('../../core/security/captcha-challenge');
const { boundedSet } = require('../../core/utils/common');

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
  const focusPermKeyRaw = typeof req.query.perm === 'string' ? req.query.perm.trim().slice(0, 80) : '';
  const returnPath = typeof req.query.from === 'string' && req.query.from.startsWith('/') ? req.query.from : '';

  // 打开申请页时先巡检一次到期权限，确保用户看到最新的过期/可重申状态
  sweepExpiredPermissions(db);

  const allPermissions = queryAll(db, 'SELECT * FROM permissions ORDER BY sort_order ASC, id ASC');
  const permMap = new Map(allPermissions.map(p => [p.perm_key, p]));

  let focusPermKey = focusPermKeyRaw;
  let focusBlockedPerm = null;
  if (focusPermKeyRaw && isSuperAdminOnlyPerm(focusPermKeyRaw) && userRole !== 'super_admin') {
    const blockedRow = permMap.get(focusPermKeyRaw);
    focusBlockedPerm = {
      perm_key: focusPermKeyRaw,
      perm_name: blockedRow ? blockedRow.perm_name : focusPermKeyRaw
    };
    focusPermKey = '';
  }

  // 获取有效权限及到期时间（过滤已过期权限）
  const activePermRows = userRole === 'super_admin'
    ? allPermissions.map(p => ({ perm_key: p.perm_key, expires_at: null }))
    : queryAll(db, "SELECT perm_key, expires_at FROM user_permissions WHERE user_id = ? AND (expires_at IS NULL OR expires_at > datetime('now'))", [userId]);
  const userPermKeys = userRole === 'super_admin'
    ? allPermissions.map(p => p.perm_key)
    : getUserPermKeys(db, userId);
  const userPermExpiryMap = {};
  (activePermRows || []).forEach(r => {
    if (r.expires_at) {
      userPermExpiryMap[r.perm_key] = {
        raw: r.expires_at,
        local: formatUtcToLocal(r.expires_at)
      };
    }
  });

  const pendingApps = queryAll(db,
    'SELECT * FROM permission_applications WHERE user_id = ? AND status = ? ORDER BY created_at DESC',
    [userId, 'pending']
  );
  const pendingPermKeys = pendingApps.map(a => a.perm_key);

  const allApps = queryAll(db,
    'SELECT pa.*, p.perm_name, p.description, p.ultra_high_risk AS perm_ultra_high_risk FROM permission_applications pa LEFT JOIN permissions p ON pa.perm_key = p.perm_key WHERE pa.user_id = ? ORDER BY pa.created_at DESC',
    [userId]
  );
  const metaMap = getApplicationMetaMap(db, allApps.map(a => a.id));

  const permissionsByCategory = {};
  Object.keys(PERMISSION_CATEGORIES).forEach(catKey => {
    permissionsByCategory[catKey] = {
      ...PERMISSION_CATEGORIES[catKey],
      permissions: []
    };
  });

  allPermissions.forEach(perm => {
    const isSuperOnly = isSuperAdminOnlyPerm(perm.perm_key);
    // 非超管不展示禁止申请的系统设置与运维权限卡片
    if (isSuperOnly && userRole !== 'super_admin') {
      return;
    }
    const category = getPermCategory(perm);
    if (!permissionsByCategory[category]) {
      permissionsByCategory[category] = {
        ...(PERMISSION_CATEGORIES[category] || { name: category, description: '' }),
        permissions: []
      };
    }
    const isOwned = userPermKeys.includes(perm.perm_key);
    const coveredBy = isOwned ? '' : findCoveringPerm(db, userPermKeys, userRole, perm.perm_key);
    const isHigh = Number(perm.high_risk) === 1 || (userRole === 'admin' && String(perm.perm_key || '').endsWith('.manage'));
    permissionsByCategory[category].permissions.push({
      ...perm,
      isSuperAdminOnly: isSuperOnly,
      isOwned: isOwned,
      expiresAtLocal: userPermExpiryMap[perm.perm_key] ? userPermExpiryMap[perm.perm_key].local : '',
      coveredBy: coveredBy,
      isCovered: Boolean(coveredBy),
      isPending: pendingPermKeys.includes(perm.perm_key),
      isHighRiskEffective: isHigh,
      approvalFlowLabel: isSuperOnly ? '仅超级管理员默认拥有（禁止申请）' : getApprovalFlowLabel(perm, userRole)
    });
  });

  Object.keys(permissionsByCategory).forEach(catKey => {
    if (permissionsByCategory[catKey].permissions.length === 0) {
      delete permissionsByCategory[catKey];
    }
  });

  // 组装推荐功能权限组（附带每个权限点的名称、高危标记、拥有/待审/可申请状态）
  const permissionBundles = PERMISSION_BUNDLES.map(bundle => {
    const items = bundle.perms
      .filter(pk => !isSuperAdminOnlyPerm(pk))
      .map(pk => permMap.get(pk))
      .filter(Boolean)
      .map(p => {
        const isOwned = userPermKeys.includes(p.perm_key);
        const coveredBy = isOwned ? '' : findCoveringPerm(db, userPermKeys, userRole, p.perm_key);
        const isPending = pendingPermKeys.includes(p.perm_key);
        const isHigh = Number(p.high_risk) === 1 || (userRole === 'admin' && String(p.perm_key || '').endsWith('.manage'));
        return {
          perm_key: p.perm_key,
          perm_name: p.perm_name,
          high_risk: isHigh ? 1 : 0,
          ultra_high_risk: Number(p.ultra_high_risk) === 1 ? 1 : 0,
          isOwned,
          isCovered: Boolean(coveredBy),
          isPending,
          canApply: !isOwned && !coveredBy && !isPending
        };
      });
    const ownedCount = items.filter(it => it.isOwned || it.isCovered).length;
    const pendingCount = items.filter(it => it.isPending).length;
    const applicableKeys = items.filter(it => it.canApply).map(it => it.perm_key);
    const hasHighRisk = items.some(it => it.high_risk === 1 || it.ultra_high_risk === 1);
    const hasUltraHighRisk = items.some(it => it.ultra_high_risk === 1);
    return {
      key: bundle.key,
      name: bundle.name,
      category: bundle.category,
      icon: bundle.icon,
      description: bundle.description,
      warningTip: bundle.warningTip,
      perms: items.map(it => it.perm_key),
      items,
      totalCount: items.length,
      ownedCount,
      pendingCount,
      applicableKeys,
      hasHighRisk,
      hasUltraHighRisk
    };
  }).filter(b => b.totalCount > 0);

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
    const meta = metaMap.get(Number(app.id));
    const bundleObj = meta && meta.bundle_key ? getBundleByKey(meta.bundle_key) : null;
    app.meta = meta ? {
      bundle_key: meta.bundle_key || '',
      bundle_name: bundleObj ? bundleObj.name : '',
      requested_hours: meta.requested_hours,
      granted_hours: meta.granted_hours,
      expires_at: meta.expires_at,
      requestedLabel: meta.requested_hours ? formatDurationHours(meta.requested_hours) : (app.high_risk ? '未指定' : '永久有效'),
      grantedLabel: meta.granted_hours !== null && meta.granted_hours !== undefined ? formatDurationHours(meta.granted_hours) : (app.status === 'approved' ? '永久有效' : ''),
      expiresAtLocal: meta.expires_at ? formatUtcToLocal(meta.expires_at) : ''
    } : {
      bundle_key: '',
      bundle_name: '',
      requested_hours: null,
      granted_hours: null,
      expires_at: null,
      requestedLabel: '永久有效',
      grantedLabel: app.status === 'approved' ? '永久有效' : '',
      expiresAtLocal: ''
    };
  });

  const mySuperior = queryOne(db,
    'SELECT s.username AS superior_username FROM users u LEFT JOIN users s ON u.superior_id = s.id WHERE u.id = ?',
    [userId]);

  res.render('frontend/permission-apply', {
    user: req.session.user,
    permissionsByCategory: permissionsByCategory,
    allPermissions: allPermissions,
    userPermKeys: userPermKeys,
    userPermExpiryMap: userPermExpiryMap,
    pendingPermKeys: pendingPermKeys,
    permissionBundles: permissionBundles,
    durationPresets: DURATION_PRESETS,
    applications: allApps,
    rateLimitInfo: rateLimitInfo,
    focusPermKey: focusPermKey,
    focusBlockedPerm: focusBlockedPerm,
    returnPath: returnPath,
    mySuperiorName: mySuperior ? mySuperior.superior_username : null,
    settings: res.locals.settings || {}
  });
});

function createSingleApplication(db, user, permKey, reasonText, options) {
  const opts = options || {};
  const perm = queryOne(db, 'SELECT * FROM permissions WHERE perm_key = ?', [permKey]);
  if (!perm) return { ok: false, reason: '权限不存在' };
  if (isSuperAdminOnlyPerm(permKey)) {
    return { ok: false, status: 403, reason: '系统设置和运维权限仅超级管理员默认拥有，禁止申请' };
  }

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
  const reqHours = opts.requestedHours === undefined ? null : opts.requestedHours;
  const bundleKey = opts.bundleKey ? String(opts.bundleKey).trim().slice(0, 64) : '';

  if (highRisk || ultraHighRisk) {
    const parsed = parseDurationHours(reqHours, { required: true, allowPermanent: false });
    if (!parsed.ok) {
      return { ok: false, reason: '高危权限申请必须填写申请时长（1小时至365天）' };
    }
  }

  db.run(
    'INSERT INTO permission_applications (user_id, perm_key, reason, high_risk, approval_stage) VALUES (?, ?, ?, ?, 1)',
    [user.id, permKey, reasonText, highRisk]
  );

  const newApp = queryOne(db,
    'SELECT * FROM permission_applications WHERE user_id = ? AND perm_key = ? AND status = ? ORDER BY id DESC LIMIT 1',
    [user.id, permKey, 'pending']
  );

  const savedHours = (highRisk || ultraHighRisk) ? reqHours : (opts.applyDurationToBasic ? reqHours : null);
  if (newApp) {
    upsertApplicationMeta(db, newApp.id, {
      bundleKey,
      requestedHours: savedHours,
      grantedHours: null,
      expiresAt: null
    });
  }

  return {
    ok: true,
    perm,
    highRisk,
    ultraHighRisk,
    requestedHours: savedHours,
    bundleKey,
    app: newApp
  };
}

// 用户提交单个权限申请
router.post('/permissions/apply', isAuthenticated, doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const { perm_key, reason, requested_hours, bundle_key } = req.body;

  if (!perm_key) {
    return res.status(400).json({ error: '请选择要申请的权限' });
  }
  if (reason && reason.length > 500) {
    return res.status(400).json({ error: '申请原因不能超过500字' });
  }

  const parsedDuration = parseDurationHours(requested_hours, { required: false, allowPermanent: true });
  if (!parsedDuration.ok) {
    return res.status(400).json({ error: parsedDuration.error });
  }
  const safeBundleKey = bundle_key && getBundleByKey(bundle_key) ? String(bundle_key).trim() : '';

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

  const created = createSingleApplication(db, req.session.user, String(perm_key).trim(), String(reason || '').trim(), {
    requestedHours: parsedDuration.hours,
    bundleKey: safeBundleKey,
    applyDurationToBasic: parsedDuration.hours !== null
  });
  if (!created.ok) {
    return res.status(created.status || 400).json({ error: created.reason });
  }

  saveDatabase();
  if (created.app) {
    notifyStageApprover(db, createNotification, created.app, req.session.user.username, created.perm.perm_name, userId, {
      requestedHours: created.requestedHours,
      bundleKey: created.bundleKey
    });
  }

  const durationNote = created.requestedHours ? ('，申请时长：' + formatDurationHours(created.requestedHours)) : '';
  logActivity(db, {
    user_id: userId,
    username: req.session.user.username,
    action: 'apply',
    target_type: 'permission',
    target_id: created.app ? created.app.id : 0,
    target_title: created.perm.perm_name,
    detail: '申请权限: ' + created.perm.perm_name + (created.ultraHighRisk ? '（超高危三级审批）' : (created.highRisk ? '（高危二级审批）' : '')) + durationNote,
    ip: req.ip
  });

  res.json({
    success: true,
    requested_hours: created.requestedHours,
    message: created.ultraHighRisk
      ? `申请已提交（时长：${formatDurationHours(created.requestedHours)}）：该权限属于超高危流程，需经对应管理员、上级管理员及超级管理员三级审批`
      : (created.highRisk
        ? `申请已提交（时长：${formatDurationHours(created.requestedHours)}）：该权限属于高危流程，需经对应管理员及其上级两级审批`
        : '申请已提交，等待您的对应管理员审批后系统将自动确认生效')
  });
});

// 用户批量提交权限申请（支持整组申请，单次最多 20 项）
router.post('/permissions/apply/batch', isAuthenticated, doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const rawKeys = Array.isArray(req.body.perm_keys) ? req.body.perm_keys : [];
  const reasonText = String(req.body.reason || '').trim();
  const applyDurationToBasic = req.body.apply_duration_to_basic === true || req.body.apply_duration_to_basic === 'true' || req.body.apply_duration_to_basic === '1' || req.body.apply_duration_to_basic === 1;
  const safeBundleKey = req.body.bundle_key && getBundleByKey(req.body.bundle_key) ? String(req.body.bundle_key).trim() : '';

  const permKeys = [];
  rawKeys.forEach(k => {
    const s = String(k || '').trim();
    if (s && !permKeys.includes(s)) permKeys.push(s);
  });

  if (permKeys.length === 0) {
    return res.status(400).json({ error: '请至少选择一项要申请的权限' });
  }
  if (permKeys.length > 20) {
    return res.status(400).json({ error: '单次批量申请最多选择 20 项权限' });
  }
  if (reasonText.length > 500) {
    return res.status(400).json({ error: '申请原因不能超过500字' });
  }

  const parsedDuration = parseDurationHours(req.body.requested_hours, { required: false, allowPermanent: true });
  if (!parsedDuration.ok) {
    return res.status(400).json({ error: parsedDuration.error });
  }

  // 若全部都是禁止申请的系统设置/运维权限，直接返回 403（避免提示误导性的“必须填时长”）
  if (permKeys.every(pk => isSuperAdminOnlyPerm(pk))) {
    return res.status(403).json({
      error: '系统设置和运维权限仅超级管理员默认拥有，禁止申请',
      skipped: permKeys.map(pk => ({ perm_key: pk, status: 403, reason: '系统设置和运维权限仅超级管理员默认拥有，禁止申请' }))
    });
  }

  // 检查批量中是否包含高危/超高危权限；如有则必填申请时长
  const allowedKeys = permKeys.filter(pk => !isSuperAdminOnlyPerm(pk));
  const hasAnyHighRisk = allowedKeys.some(pk => isHighRiskPerm(db, pk, req.session.user.role) || isUltraHighRiskPerm(db, pk));
  if (hasAnyHighRisk && !parsedDuration.hours) {
    return res.status(400).json({ error: '所选权限包含高危权限，必须填写申请时长（1小时至365天）' });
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
    const created = createSingleApplication(db, req.session.user, pk, reasonText, {
      requestedHours: parsedDuration.hours,
      bundleKey: safeBundleKey,
      applyDurationToBasic
    });
    if (created.ok) {
      submitted.push(created);
    } else {
      skipped.push({ perm_key: pk, status: created.status || 400, reason: created.reason });
    }
  }

  if (submitted.length === 0) {
    const hasForbidden = skipped.some(s => s.status === 403);
    return res.status(hasForbidden ? 403 : 400).json({
      error: skipped[0] ? ('没有可提交的权限：' + skipped[0].reason) : '没有可提交的权限',
      skipped
    });
  }

  saveDatabase();
  submitted.forEach(item => {
    if (item.app) {
      notifyStageApprover(db, createNotification, item.app, req.session.user.username, item.perm.perm_name, userId, {
        requestedHours: item.requestedHours,
        bundleKey: item.bundleKey
      });
    }
  });

  logActivity(db, {
    user_id: userId,
    username: req.session.user.username,
    action: 'apply',
    target_type: 'permission',
    target_id: submitted[0].app ? submitted[0].app.id : 0,
    target_title: '批量申请 ' + submitted.length + ' 项权限',
    detail: '批量申请权限 (' + submitted.length + ' 项)' + (safeBundleKey ? ` [组:${safeBundleKey}]` : '') + ': ' + submitted.map(s => s.perm.perm_key).join(', ') + (parsedDuration.hours ? `（高危时长：${formatDurationHours(parsedDuration.hours)}）` : ''),
    ip: req.ip
  });

  res.json({
    success: true,
    submitted: submitted.map(s => ({ perm_key: s.perm.perm_key, perm_name: s.perm.perm_name, requested_hours: s.requestedHours })),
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
