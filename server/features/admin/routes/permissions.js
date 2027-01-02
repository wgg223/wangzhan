/**
 * 权限管理路由（后台）
 * 能力：
 *   GET  /admin/permissions            —— 权限管理页（权限点列表、用户权限矩阵、申请审核）
 *   POST /admin/permissions/grant      —— 授予权限（分级：持 permissions.manage 可授基础权限；高危权限仅超管；目标用户操作校验）
 *   POST /admin/permissions/revoke     —— 撤销权限（分级，与 grant 权限矩阵对称）
 *   POST /admin/permissions/approve   —— 审批通过（按审批链授权，见下方流程说明）
 *   POST /admin/permissions/reject     —— 拒绝权限申请（记录驳回原因；同样按审批链授权）
 *   GET  /admin/my-approvals           —— 我的审批页（当前用户作为指定审批人的待办列表）
 * 安全要点：授予/撤销/批准均校验 perm_key 真实存在、目标用户可操作
 *           （canOperateUser：不能操作自己/超管保护/同级不可动）。
 *
 * 二级审批流程（server/utils/permission-flow.js 共享逻辑）：
 *   基础权限：用户申请 → 对应管理员（superior_id）审批 → 系统自动确认生效
 *   高危权限：用户申请 → 对应管理员审批 → 管理员的上级审批 → 生效
 *   审批链缺失（未指定对应管理员/审批人无上级）时由超级管理员兜底审批；
 *   已指定审批人时超级管理员不可越级审批，保证二级审批语义。
 */

const express = require('express');
const router = express.Router();
const { isAuthenticated, hasPermission, hasAnyPermission, canOperateUser, hasPermKey, invalidateUserPermCache, isSuperAdminOnlyPerm } = require('../../../core/security/auth');
const { clearUploadDecisionCache } = require('../../../core/security/upload-protect');
const { saveDatabase, queryAll, queryOne } = require('../../../core/db/database');
const { logActivity } = require('../../../core/infra/activity');
const { createNotification } = require('../../../core/infra/notify');
const {
  isHighRiskPerm,
  isUltraHighRiskPerm,
  getVisibleUserIds,
  getCurrentApproverName,
  canApproveApplication,
  getApplicationMeta,
  getApplicationMetaMap,
  upsertApplicationMeta,
  sendPermissionLifecycleNotice,
  grantApplicationPermission,
  sweepExpiredPermissions,
  notifyStageApprover,
  notifyApplicant
} = require('../../permissions/permission-flow');
const {
  DURATION_PRESETS,
  getBundleByKey,
  parseDurationHours,
  formatDurationHours,
  computeExpiresAtUtc,
  formatUtcToLocal
} = require('../../permissions/permission-groups');

// 审批由细粒度权限 permissions.approve 驱动（晋升 admin 时默认授予，permissions.manage / super_admin 均覆盖）
const requireApprovePerm = hasPermission('permissions.approve');

// ============ 权限管理 ============

function decorateApplicationMeta(app, meta) {
  const isHigh = Boolean(app.high_risk) || Number(app.perm_ultra_high_risk) === 1;
  if (!meta) {
    app.meta = {
      bundle_key: '',
      bundle_name: '',
      requested_hours: null,
      granted_hours: null,
      expires_at: null,
      effective_hours: null,
      requestedLabel: isHigh ? '未指定' : '永久有效',
      grantedLabel: app.status === 'approved' ? '永久有效' : '',
      effectiveLabel: isHigh ? '未指定' : '永久有效',
      expiresAtLocal: ''
    };
    return app;
  }
  const bundleObj = meta.bundle_key ? getBundleByKey(meta.bundle_key) : null;
  const effHours = (meta.granted_hours !== null && meta.granted_hours !== undefined)
    ? meta.granted_hours
    : meta.requested_hours;
  app.meta = {
    bundle_key: meta.bundle_key || '',
    bundle_name: bundleObj ? bundleObj.name : '',
    requested_hours: meta.requested_hours,
    granted_hours: meta.granted_hours,
    expires_at: meta.expires_at,
    effective_hours: effHours,
    requestedLabel: meta.requested_hours ? formatDurationHours(meta.requested_hours) : (isHigh ? '未指定' : '永久有效'),
    grantedLabel: (meta.granted_hours !== null && meta.granted_hours !== undefined) ? formatDurationHours(meta.granted_hours) : (app.status === 'approved' ? '永久有效' : ''),
    effectiveLabel: effHours ? formatDurationHours(effHours) : (isHigh ? '未指定' : '永久有效'),
    expiresAtLocal: meta.expires_at ? formatUtcToLocal(meta.expires_at) : ''
  };
  return app;
}

// 权限管理页：权限点 + 全部用户权限矩阵 + 待审/全部申请
router.get('/permissions', isAuthenticated, hasAnyPermission(['permissions.view', 'permissions.grant', 'permissions.revoke', 'permissions.manage'], 'permissions.view'), (req, res) => {
  const db = req.db;

  // 进入后台权限页先扫描并回收已过期临时权限
  sweepExpiredPermissions(db);

  // 行级数据权限：非超管仅可见自己 + 下级树用户（用户矩阵与申请记录同范围）
  const visibleIds = getVisibleUserIds(db, req.session.user);
  const scopeSql = visibleIds
    ? ' AND u.id IN (' + Array.from(visibleIds).map(function () { return '?'; }).join(',') + ')'
    : '';
  const scopeParams = visibleIds ? Array.from(visibleIds) : [];

  const allPermissions = queryAll(db, 'SELECT * FROM permissions ORDER BY id ASC').map(p => ({
    ...p,
    super_admin_only: isSuperAdminOnlyPerm(p.perm_key) ? 1 : 0
  }));

  // 单次聚合查询用户有效权限（过滤已过期权限，替代逐用户 N+1 查询）
  const users = queryAll(db,
    `SELECT u.id, u.username, u.email, u.role, u.status, GROUP_CONCAT(up.perm_key) AS perms
     FROM users u
     LEFT JOIN user_permissions up ON up.user_id = u.id AND (up.expires_at IS NULL OR up.expires_at > datetime('now'))
     WHERE 1=1${scopeSql}
     GROUP BY u.id
     ORDER BY u.created_at DESC`,
    scopeParams);
  const userPerms = {};
  users.forEach(u => {
    userPerms[u.id] = u.perms ? u.perms.split(',') : [];
  });

  // 单次查询所有有效临时权限的到期时间
  const userPermExpiryMap = {};
  try {
    const expRows = queryAll(db,
      `SELECT up.user_id, up.perm_key, up.expires_at
       FROM user_permissions up
       INNER JOIN users u ON u.id = up.user_id
       WHERE up.expires_at IS NOT NULL AND up.expires_at > datetime('now')${scopeSql}`,
      scopeParams);
    (expRows || []).forEach(r => {
      if (!userPermExpiryMap[r.user_id]) userPermExpiryMap[r.user_id] = {};
      userPermExpiryMap[r.user_id][r.perm_key] = {
        raw: r.expires_at,
        local: formatUtcToLocal(r.expires_at)
      };
    });
  } catch (e) { /* ignore */ }

  // 获取待审核的权限申请（关联申请人、权限名、申请人对应管理员、一级/二级审批人）
  const pendingApplications = queryAll(db,
    `SELECT pa.*, u.username, u.email, p.perm_name, p.description, p.ultra_high_risk AS perm_ultra_high_risk,
            s.username AS superior_name, a1.username AS admin_approver_name, a2.username AS superior_approver_name
     FROM permission_applications pa
     LEFT JOIN users u ON pa.user_id = u.id
     LEFT JOIN permissions p ON pa.perm_key = p.perm_key
     LEFT JOIN users s ON u.superior_id = s.id
     LEFT JOIN users a1 ON pa.approved_by_admin = a1.id
     LEFT JOIN users a2 ON pa.approved_by_superior = a2.id
     WHERE pa.status = 'pending'${scopeSql}
     ORDER BY pa.created_at DESC`,
    scopeParams
  );
  const pendingMetaMap = getApplicationMetaMap(db, pendingApplications.map(a => a.id));
  pendingApplications.forEach(app => {
    if (isSuperAdminOnlyPerm(app.perm_key)) {
      app.canApprove = false;
      app.canApproveReason = '系统设置/运维权限已禁止申请，请直接拒绝';
    } else {
      const check = canApproveApplication(db, req.session.user, app);
      app.canApprove = check.ok;
      app.canApproveReason = check.ok ? '' : check.reason;
    }
    app.currentApproverName = getCurrentApproverName(db, app);
    decorateApplicationMeta(app, pendingMetaMap.get(Number(app.id)));
  });

  // 获取申请记录（含一级/二级审批人、系统确认时间；限最近 200 条）
  const allApplications = queryAll(db,
    `SELECT pa.*, u.username, u.email, p.perm_name, p.description, p.ultra_high_risk AS perm_ultra_high_risk,
     r.username as reviewer_name,
     a1.username as admin_approver_name,
     a2.username as superior_approver_name,
     s.username as superior_name
     FROM permission_applications pa
     LEFT JOIN users u ON pa.user_id = u.id
     LEFT JOIN permissions p ON pa.perm_key = p.perm_key
     LEFT JOIN users r ON pa.reviewed_by = r.id
     LEFT JOIN users a1 ON pa.approved_by_admin = a1.id
     LEFT JOIN users a2 ON pa.approved_by_superior = a2.id
     LEFT JOIN users s ON u.superior_id = s.id
     WHERE 1=1${scopeSql}
     ORDER BY pa.created_at DESC
     LIMIT 200`,
    scopeParams
  );
  const allMetaMap = getApplicationMetaMap(db, allApplications.map(a => a.id));
  allApplications.forEach(app => {
    if (app.reject_reason === undefined) app.reject_reason = '';
    if (app.status === 'pending') {
      app.currentApproverName = getCurrentApproverName(db, app);
    }
    decorateApplicationMeta(app, allMetaMap.get(Number(app.id)));
  });

  const userPermsList = res.locals.userPermissions || [];
  const isSuper = req.session.user.role === 'super_admin';
  res.render('admin/permissions', {
    user: req.session.user,
    permissions: allPermissions,
    users: users,
    userPerms: userPerms,
    userPermExpiryMap: userPermExpiryMap,
    durationPresets: DURATION_PRESETS,
    pendingApplications: pendingApplications,
    allApplications: allApplications,
    canGrant: isSuper || hasPermKey(userPermsList, 'permissions.grant'),
    canRevoke: isSuper || hasPermKey(userPermsList, 'permissions.revoke'),
    canApproveHere: isSuper || hasPermKey(userPermsList, 'permissions.approve'),
    highlightUserId: parseInt(req.query.user, 10) || 0,
    settings: res.locals.settings || {}
  });
});

// 我的审批页：当前用户作为指定审批人的待办申请（需 permissions.approve 或 super_admin）
router.get('/my-approvals', isAuthenticated, requireApprovePerm, (req, res) => {
  const db = req.db;

  sweepExpiredPermissions(db);

  // 行级数据权限：与用户管理同范围（仅见自己 + 下级树用户的申请），超管全量
  const visibleIds = getVisibleUserIds(db, req.session.user);
  const scopeSql = visibleIds
    ? ' AND u.id IN (' + Array.from(visibleIds).map(function () { return '?'; }).join(',') + ')'
    : '';
  const scopeParams = visibleIds ? Array.from(visibleIds) : [];

  const pending = queryAll(db,
    `SELECT pa.*, u.username, u.email, p.perm_name, p.description, p.ultra_high_risk AS perm_ultra_high_risk
     FROM permission_applications pa
     LEFT JOIN users u ON pa.user_id = u.id
     LEFT JOIN permissions p ON pa.perm_key = p.perm_key
     WHERE pa.status = 'pending'${scopeSql}
     ORDER BY pa.created_at DESC`,
    scopeParams
  );

  // 仅保留当前用户有权审批的申请（审批链命中，或链缺失时超管兜底）
  const myPending = pending.filter(app => canApproveApplication(db, req.session.user, app).ok);
  const metaMap = getApplicationMetaMap(db, myPending.map(a => a.id));
  myPending.forEach(app => {
    app.currentApproverName = getCurrentApproverName(db, app);
    decorateApplicationMeta(app, metaMap.get(Number(app.id)));
  });

  res.render('admin/my-approvals', {
    user: req.session.user,
    myPendingApplications: myPending,
    durationPresets: DURATION_PRESETS,
    settings: res.locals.settings || {}
  });
});

// 授予权限（分级：基础权限需 permissions.grant 即可授予；高危权限仅超级管理员可授予；支持可选有效期续期/覆盖）
router.post('/permissions/grant', isAuthenticated, hasPermission('permissions.grant'), (req, res) => {
  const db = req.db;
  const { user_id, perm_key, duration_hours } = req.body;

  if (!user_id || !perm_key) {
    return res.status(400).json({ error: '参数不完整' });
  }

  const permRow = queryOne(db, 'SELECT id, perm_name, high_risk, ultra_high_risk FROM permissions WHERE perm_key = ?', [perm_key]);
  if (!permRow) {
    return res.status(400).json({ error: '非法的权限项' });
  }
  if (isSuperAdminOnlyPerm(perm_key)) {
    return res.status(403).json({ error: '系统设置和运维权限仅超级管理员默认拥有，不支持授予其他用户' });
  }
  if (permRow.high_risk === 1 && req.session.user.role !== 'super_admin') {
    return res.status(403).json({ error: '高危权限仅超级管理员可授予' });
  }

  const parsedDuration = parseDurationHours(duration_hours, { required: false, allowPermanent: true });
  if (!parsedDuration.ok) {
    return res.status(400).json({ error: parsedDuration.error });
  }
  const expiresAt = computeExpiresAtUtc(parsedDuration.hours);

  const targetUser = queryOne(db, 'SELECT id, role, username FROM users WHERE id = ?', [user_id]);
  if (!targetUser) {
    return res.status(404).json({ error: '用户不存在' });
  }
  const check = canOperateUser(req.session.user, targetUser);
  if (!check.ok) {
    return res.status(403).json({ error: check.reason });
  }

  const existing = queryOne(db, 'SELECT id FROM user_permissions WHERE user_id = ? AND perm_key = ?', [user_id, perm_key]);
  if (existing) {
    db.run('UPDATE user_permissions SET granted_by = ?, expires_at = ? WHERE id = ?',
      [req.session.user.id, expiresAt, existing.id]);
  } else {
    db.run('INSERT INTO user_permissions (user_id, perm_key, granted_by, expires_at) VALUES (?, ?, ?, ?)',
      [user_id, perm_key, req.session.user.id, expiresAt]);
  }
  saveDatabase();
  invalidateUserPermCache(user_id);
  clearUploadDecisionCache(user_id);
  logActivity(db, {
    user_id: req.session.user.id,
    username: req.session.user.username,
    action: 'grant',
    target_type: 'permission',
    target_id: parseInt(user_id, 10),
    target_title: targetUser.username,
    detail: (existing ? '更新权限有效期 ' : '授予权限 ') + perm_key + ' 给用户：' + targetUser.username +
      '（' + (parsedDuration.hours ? formatDurationHours(parsedDuration.hours) : '永久有效') + '）' +
      (permRow.ultra_high_risk === 1 ? '（超高危权限）' : (permRow.high_risk === 1 ? '（高危权限）' : '')),
    ip: req.ip
  });

  if (req.xhr || (req.headers.accept && req.headers.accept.includes('json'))) {
    return res.json({ success: true, message: existing ? '已更新权限有效期' : '授予权限成功', expires_at: expiresAt });
  }
  res.redirect('/admin/permissions');
});

// 批量授予权限（支持可选统一有效期；若已拥有则更新有效期）
router.post('/permissions/batch-grant', isAuthenticated, hasPermission('permissions.grant'), (req, res) => {
  const db = req.db;
  const userId = parseInt(req.body.user_id, 10);
  const permKeys = Array.isArray(req.body.perm_keys) ? req.body.perm_keys : [];

  if (!userId || permKeys.length === 0) {
    return res.status(400).json({ error: '参数不完整：请选择目标用户与权限项' });
  }
  if (permKeys.length > 100) {
    return res.status(400).json({ error: '单次最多批量授予 100 项权限' });
  }

  const parsedDuration = parseDurationHours(req.body.duration_hours, { required: false, allowPermanent: true });
  if (!parsedDuration.ok) {
    return res.status(400).json({ error: parsedDuration.error });
  }
  const expiresAt = computeExpiresAtUtc(parsedDuration.hours);

  const targetUser = queryOne(db, 'SELECT id, role, username FROM users WHERE id = ?', [userId]);
  if (!targetUser) return res.status(404).json({ error: '用户不存在' });

  const check = canOperateUser(req.session.user, targetUser);
  if (!check.ok) return res.status(403).json({ error: check.reason });

  const isSuper = req.session.user.role === 'super_admin';
  const granted = [];
  const updated = [];
  const skipped = [];

  const uniqKeys = Array.from(new Set(permKeys));
  const ph = uniqKeys.map(() => '?').join(',');
  const permMap = new Map(
    queryAll(db, `SELECT perm_key, high_risk FROM permissions WHERE perm_key IN (${ph})`, uniqKeys)
      .map(r => [r.perm_key, r])
  );
  const ownedMap = new Map(
    queryAll(db, 'SELECT id, perm_key FROM user_permissions WHERE user_id = ?', [userId])
      .map(r => [r.perm_key, r.id])
  );

  for (const pk of uniqKeys) {
    const permRow = permMap.get(pk);
    if (!permRow) {
      skipped.push({ perm_key: pk, reason: '权限不存在' });
      continue;
    }
    if (isSuperAdminOnlyPerm(pk)) {
      skipped.push({ perm_key: pk, reason: '系统设置和运维权限仅超级管理员默认拥有，禁止授予' });
      continue;
    }
    if (permRow.high_risk === 1 && !isSuper) {
      skipped.push({ perm_key: pk, reason: '高危权限仅超级管理员可授予' });
      continue;
    }
    const existingId = ownedMap.get(pk);
    if (existingId) {
      db.run('UPDATE user_permissions SET granted_by = ?, expires_at = ? WHERE id = ?',
        [req.session.user.id, expiresAt, existingId]);
      updated.push(pk);
      continue;
    }
    db.run('INSERT INTO user_permissions (user_id, perm_key, granted_by, expires_at) VALUES (?, ?, ?, ?)',
      [userId, pk, req.session.user.id, expiresAt]);
    granted.push(pk);
  }

  if (granted.length > 0 || updated.length > 0) {
    saveDatabase();
    invalidateUserPermCache(userId);
    clearUploadDecisionCache(userId);
    logActivity(db, {
      user_id: req.session.user.id,
      username: req.session.user.username,
      action: 'grant',
      target_type: 'permission',
      target_id: userId,
      target_title: targetUser.username,
      detail: '批量授予权限 (新增 ' + granted.length + ' / 更新 ' + updated.length + '): ' +
        granted.concat(updated).join(', ') +
        '（' + (parsedDuration.hours ? formatDurationHours(parsedDuration.hours) : '永久有效') + '）',
      ip: req.ip
    });
  }

  res.json({
    success: true,
    granted,
    updated,
    skipped,
    expires_at: expiresAt,
    message: `成功授予 ${granted.length} 项权限` + (updated.length > 0 ? `，更新有效期 ${updated.length} 项` : '')
  });
});

// 修改已有权限的有效期（支持调整临时时长或设为永久）
router.post('/permissions/update-expiry', isAuthenticated, hasPermission('permissions.grant'), (req, res) => {
  const db = req.db;
  const userId = parseInt(req.body.user_id, 10);
  const permKey = String(req.body.perm_key || '').trim();
  const durationMode = String(req.body.duration_mode || 'custom');

  if (!userId || !permKey) {
    return res.status(400).json({ error: '参数不完整' });
  }

  const permRow = queryOne(db, 'SELECT id, perm_name, high_risk, ultra_high_risk FROM permissions WHERE perm_key = ?', [permKey]);
  if (!permRow) return res.status(400).json({ error: '非法的权限项' });
  if (isSuperAdminOnlyPerm(permKey)) {
    return res.status(403).json({ error: '系统设置和运维权限仅超级管理员默认拥有，不支持修改其他用户有效期' });
  }

  const isSuper = req.session.user.role === 'super_admin';
  if ((permRow.high_risk === 1 || permRow.ultra_high_risk === 1) && !isSuper) {
    return res.status(403).json({ error: '高危权限有效期仅超级管理员可修改' });
  }

  const targetUser = queryOne(db, 'SELECT id, role, username FROM users WHERE id = ?', [userId]);
  if (!targetUser) return res.status(404).json({ error: '用户不存在' });

  const check = canOperateUser(req.session.user, targetUser);
  if (!check.ok) return res.status(403).json({ error: check.reason });

  const existing = queryOne(db, 'SELECT id FROM user_permissions WHERE user_id = ? AND perm_key = ?', [userId, permKey]);
  if (!existing) return res.status(404).json({ error: '该用户当前未持有此权限' });

  let newExpiresAt = null;
  let label = '永久有效';
  if (durationMode !== 'permanent') {
    const parsed = parseDurationHours(req.body.duration_hours, { required: true, allowPermanent: false });
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    newExpiresAt = computeExpiresAtUtc(parsed.hours);
    label = formatDurationHours(parsed.hours);
  }

  db.run('UPDATE user_permissions SET granted_by = ?, expires_at = ? WHERE id = ?',
    [req.session.user.id, newExpiresAt, existing.id]);
  saveDatabase();
  invalidateUserPermCache(userId);
  clearUploadDecisionCache(userId);

  logActivity(db, {
    user_id: req.session.user.id,
    username: req.session.user.username,
    action: 'grant',
    target_type: 'permission',
    target_id: userId,
    target_title: targetUser.username,
    detail: `修改权限有效期: ${permKey} → ${label}${newExpiresAt ? '（至 ' + formatUtcToLocal(newExpiresAt) + '）' : ''}`,
    ip: req.ip
  });

  res.json({
    success: true,
    expires_at: newExpiresAt,
    expires_at_local: newExpiresAt ? formatUtcToLocal(newExpiresAt) : '',
    message: `已将「${permRow.perm_name}」有效期调整为：${label}`
  });
});

// 撤销权限（分级：高危权限仅超级管理员可撤销；实际移除后触发三通道通知）
router.post('/permissions/revoke', isAuthenticated, hasPermission('permissions.revoke'), (req, res) => {
  const db = req.db;
  const { user_id, perm_key, reason } = req.body;
  const reasonText = String(reason || '').trim().slice(0, 300);

  if (!user_id || !perm_key) {
    return res.status(400).json({ error: '参数不完整' });
  }

  const permRow = queryOne(db, 'SELECT id, perm_key, perm_name, high_risk, ultra_high_risk FROM permissions WHERE perm_key = ?', [perm_key]);
  if (!permRow) {
    return res.status(400).json({ error: '非法的权限项' });
  }
  if (permRow.high_risk === 1 && req.session.user.role !== 'super_admin') {
    return res.status(403).json({ error: '高危权限仅超级管理员可撤销' });
  }

  const targetUser = queryOne(db, 'SELECT id, role, username FROM users WHERE id = ?', [user_id]);
  if (!targetUser) {
    return res.status(404).json({ error: '用户不存在' });
  }
  const check = canOperateUser(req.session.user, targetUser);
  if (!check.ok) {
    return res.status(403).json({ error: check.reason });
  }

  const ownedRow = queryOne(db, 'SELECT id FROM user_permissions WHERE user_id = ? AND perm_key = ?', [user_id, perm_key]);
  if (ownedRow) {
    db.run('DELETE FROM user_permissions WHERE id = ?', [ownedRow.id]);
    saveDatabase();
    invalidateUserPermCache(user_id);
    clearUploadDecisionCache(user_id);
    sendPermissionLifecycleNotice(db, {
      userId: parseInt(user_id, 10),
      eventType: 'revoked',
      perms: [{ perm_key: permRow.perm_key, perm_name: permRow.perm_name }],
      operatorName: req.session.user.username,
      reason: reasonText,
      fromUserId: req.session.user.id
    });
    saveDatabase();
    logActivity(db, {
      user_id: req.session.user.id,
      username: req.session.user.username,
      action: 'revoke',
      target_type: 'permission',
      target_id: parseInt(user_id, 10),
      target_title: targetUser.username,
      detail: '撤销权限 ' + perm_key + ' 从用户：' + targetUser.username +
        (reasonText ? ' 原因：' + reasonText : '') +
        (permRow.ultra_high_risk === 1 ? '（超高危权限）' : (permRow.high_risk === 1 ? '（高危权限）' : '')),
      ip: req.ip
    });
  }
  if (req.xhr || (req.headers.accept && req.headers.accept.includes('json'))) {
    return res.json({ success: true, message: ownedRow ? '撤销权限成功，已通知用户' : '该用户未持有此权限' });
  }
  res.redirect('/admin/permissions');
});

// 批量撤销权限（实际移除后合并发送一条三通道站内信/通知/邮件）
router.post('/permissions/batch-revoke', isAuthenticated, hasPermission('permissions.revoke'), (req, res) => {
  const db = req.db;
  const userId = parseInt(req.body.user_id, 10);
  const permKeys = Array.isArray(req.body.perm_keys) ? req.body.perm_keys : [];
  const reasonText = String(req.body.reason || '').trim().slice(0, 300);

  if (!userId || permKeys.length === 0) {
    return res.status(400).json({ error: '参数不完整：请选择目标用户与权限项' });
  }

  const targetUser = queryOne(db, 'SELECT id, role, username FROM users WHERE id = ?', [userId]);
  if (!targetUser) return res.status(404).json({ error: '用户不存在' });

  const check = canOperateUser(req.session.user, targetUser);
  if (!check.ok) return res.status(403).json({ error: check.reason });

  const isSuper = req.session.user.role === 'super_admin';
  const revoked = [];
  const revokedItems = [];
  const skipped = [];

  const uniqKeys = Array.from(new Set(permKeys));
  const ph = uniqKeys.map(() => '?').join(',');
  const permMap = new Map(
    queryAll(db, `SELECT perm_key, perm_name, high_risk FROM permissions WHERE perm_key IN (${ph})`, uniqKeys)
      .map(r => [r.perm_key, r])
  );
  const ownedSet = new Set(
    queryAll(db, 'SELECT perm_key FROM user_permissions WHERE user_id = ?', [userId]).map(r => r.perm_key)
  );

  for (const pk of uniqKeys) {
    const permRow = permMap.get(pk);
    if (permRow && permRow.high_risk === 1 && !isSuper) {
      skipped.push({ perm_key: pk, reason: '高危权限仅超级管理员可撤销' });
      continue;
    }
    if (!ownedSet.has(pk)) {
      skipped.push({ perm_key: pk, reason: '用户未持有此权限' });
      continue;
    }
    db.run('DELETE FROM user_permissions WHERE user_id = ? AND perm_key = ?', [userId, pk]);
    revoked.push(pk);
    revokedItems.push({ perm_key: pk, perm_name: permRow ? permRow.perm_name : pk });
  }

  if (revoked.length > 0) {
    invalidateUserPermCache(userId);
    clearUploadDecisionCache(userId);
    sendPermissionLifecycleNotice(db, {
      userId,
      eventType: 'revoked',
      perms: revokedItems,
      operatorName: req.session.user.username,
      reason: reasonText,
      fromUserId: req.session.user.id
    });
    saveDatabase();
    logActivity(db, {
      user_id: req.session.user.id,
      username: req.session.user.username,
      action: 'revoke',
      target_type: 'permission',
      target_id: userId,
      target_title: targetUser.username,
      detail: '批量撤销权限 (' + revoked.length + ' 项): ' + revoked.join(', ') + (reasonText ? ' 原因：' + reasonText : ''),
      ip: req.ip
    });
  }

  res.json({ success: true, revoked, skipped, message: `成功撤销 ${revoked.length} 项权限` + (revoked.length > 0 ? '，已通知用户' : '') });
});

/**
 * 共享审批执行器（供单个批准与批量批准复用）
 * 支持 durationMode: 'keep'（沿用已记录的申请/前序批准时长） | 'custom'（指定小时数） | 'permanent'（永久有效，高危仅超管）
 */
function approveSingleApplication(db, req, application, options) {
  const opts = options || {};
  const durationMode = String(opts.durationMode || 'keep');
  const grantedHoursRaw = opts.grantedHoursRaw;
  const applicationId = application.id;

  if (isSuperAdminOnlyPerm(application.perm_key)) {
    return { ok: false, status: 403, error: '系统设置和运维权限已禁止申请，无法批准，请拒绝该申请' };
  }

  const check = canApproveApplication(db, req.session.user, application);
  if (!check.ok) {
    return { ok: false, status: 403, error: check.reason };
  }

  const applicant = queryOne(db, 'SELECT id, username, role FROM users WHERE id = ?', [application.user_id]);
  const perm = queryOne(db, 'SELECT perm_name FROM permissions WHERE perm_key = ?', [application.perm_key]);
  const permName = perm ? perm.perm_name : application.perm_key;
  const stage = application.approval_stage || 1;
  const highRisk = Boolean(application.high_risk) || isHighRiskPerm(db, application.perm_key, applicant ? applicant.role : '');
  const ultraHighRisk = isUltraHighRiskPerm(db, application.perm_key);
  const existingMeta = getApplicationMeta(db, applicationId);
  const isSuper = req.session.user.role === 'super_admin';

  // 计算本次审批后生效/传递的 granted_hours
  let effectiveHours = null;
  if (durationMode === 'permanent') {
    if ((highRisk || ultraHighRisk) && !isSuper) {
      return { ok: false, status: 403, error: '仅超级管理员可将高危权限设为永久有效' };
    }
    effectiveHours = null;
  } else if (durationMode === 'custom') {
    const parsed = parseDurationHours(grantedHoursRaw, { required: true, allowPermanent: false });
    if (!parsed.ok) {
      return { ok: false, status: 400, error: parsed.error };
    }
    effectiveHours = parsed.hours;
  } else {
    // keep：优先沿用前序审批修改后的 granted_hours，其次沿用申请人提交的 requested_hours
    if (existingMeta && existingMeta.granted_hours !== null && existingMeta.granted_hours !== undefined) {
      effectiveHours = existingMeta.granted_hours;
    } else if (existingMeta && existingMeta.requested_hours !== null && existingMeta.requested_hours !== undefined) {
      effectiveHours = existingMeta.requested_hours;
    } else {
      effectiveHours = null;
    }
  }

  const isFinalStage = !((stage === 1 && highRisk) || (stage === 2 && highRisk && ultraHighRisk));
  if (isFinalStage && (highRisk || ultraHighRisk) && effectiveHours === null && !isSuper && durationMode !== 'permanent') {
    // 兼容旧申请（未填时长）：终审时非超管必须指定有效期
    if (existingMeta && existingMeta.requested_hours) {
      effectiveHours = existingMeta.requested_hours;
    } else {
      return { ok: false, status: 400, error: '高危权限必须指定有效期（1小时至365天）' };
    }
  }

  const durationLabel = effectiveHours ? formatDurationHours(effectiveHours) : '永久有效';

  // 非终审：保存修改后的 granted_hours 并推进审批阶段
  if (stage === 1 && highRisk) {
    upsertApplicationMeta(db, applicationId, { grantedHours: effectiveHours });
    db.run(`UPDATE permission_applications
            SET approval_stage = 2, approved_by_admin = ?, approved_by_admin_at = CURRENT_TIMESTAMP
            WHERE id = ?`,
      [req.session.user.id, applicationId]);
    const advanced = Object.assign({}, application, { approval_stage: 2, approved_by_admin: req.session.user.id });
    notifyStageApprover(db, createNotification, advanced, applicant ? applicant.username : '', permName, req.session.user.id, {
      grantedHours: effectiveHours,
      bundleKey: existingMeta ? existingMeta.bundle_key : ''
    });
    logActivity(db, {
      user_id: req.session.user.id,
      username: req.session.user.username,
      action: 'approve',
      target_type: 'permission_application',
      target_id: applicationId,
      target_title: applicant ? applicant.username : '',
      detail: `一级审批通过(高危): ${application.perm_key}（建议时长：${durationLabel}），已转交上级管理员终审`,
      ip: req.ip
    });
    return { ok: true, advanced: true, granted_hours: effectiveHours, message: `一级审批已通过（给予时长：${durationLabel}），已转交上级管理员终审` };
  }

  if (stage === 2 && highRisk && ultraHighRisk) {
    upsertApplicationMeta(db, applicationId, { grantedHours: effectiveHours });
    db.run(`UPDATE permission_applications
            SET approval_stage = 3, approved_by_superior = ?, approved_by_superior_at = CURRENT_TIMESTAMP
            WHERE id = ?`,
      [req.session.user.id, applicationId]);
    const advanced = Object.assign({}, application, { approval_stage: 3, approved_by_superior: req.session.user.id });
    notifyStageApprover(db, createNotification, advanced, applicant ? applicant.username : '', permName, req.session.user.id, {
      grantedHours: effectiveHours,
      bundleKey: existingMeta ? existingMeta.bundle_key : ''
    });
    logActivity(db, {
      user_id: req.session.user.id,
      username: req.session.user.username,
      action: 'approve',
      target_type: 'permission_application',
      target_id: applicationId,
      target_title: applicant ? applicant.username : '',
      detail: `二级审批通过(超高危): ${application.perm_key}（建议时长：${durationLabel}），已转交超级管理员终审`,
      ip: req.ip
    });
    return { ok: true, advanced: true, granted_hours: effectiveHours, message: `二级审批已通过（给予时长：${durationLabel}），已转交超级管理员终审` };
  }

  // 终审生效：计算 UTC 到期时间，写入/续期 user_permissions 并持久化元数据
  const expiresAt = computeExpiresAtUtc(effectiveHours);
  grantApplicationPermission(db, application, req.session.user.id, expiresAt);
  upsertApplicationMeta(db, applicationId, { grantedHours: effectiveHours, expiresAt });

  if (stage === 1) {
    db.run(`UPDATE permission_applications
            SET status = 'approved', reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP,
                approved_by_admin = ?, approved_by_admin_at = CURRENT_TIMESTAMP,
                system_confirmed_at = CURRENT_TIMESTAMP
            WHERE id = ?`,
      [req.session.user.id, req.session.user.id, applicationId]);
  } else if (stage === 3) {
    db.run(`UPDATE permission_applications
            SET status = 'approved', reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP,
                system_confirmed_at = CURRENT_TIMESTAMP
            WHERE id = ?`,
      [req.session.user.id, applicationId]);
  } else {
    db.run(`UPDATE permission_applications
            SET status = 'approved', reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP,
                approved_by_superior = ?, approved_by_superior_at = CURRENT_TIMESTAMP,
                system_confirmed_at = CURRENT_TIMESTAMP
            WHERE id = ?`,
      [req.session.user.id, req.session.user.id, applicationId]);
  }
  invalidateUserPermCache(application.user_id);
  clearUploadDecisionCache(application.user_id);

  if (applicant) {
    notifyApplicant(db, createNotification, application, applicant.id, permName, true, '', req.session.user.id, {
      grantedHours: effectiveHours,
      expiresAt
    });
  }

  logActivity(db, {
    user_id: req.session.user.id,
    username: req.session.user.username,
    action: 'approve',
    target_type: 'permission_application',
    target_id: applicationId,
    target_title: applicant ? applicant.username : '',
    detail: (stage === 1 ? '审批通过并系统确认生效: ' : (stage === 3 ? '三级终审通过(超高危)并生效: ' : '二级审批通过(高危)并生效: ')) +
      application.perm_key + `（有效期：${durationLabel}${expiresAt ? '，至 ' + formatUtcToLocal(expiresAt) : ''}）`,
    ip: req.ip
  });

  return {
    ok: true,
    advanced: false,
    granted_hours: effectiveHours,
    expires_at: expiresAt,
    message: `已批准权限申请（有效期：${durationLabel}），权限即时生效`
  };
}

// 批准单个权限申请（支持修改给予时间）
router.post('/permissions/approve', isAuthenticated, requireApprovePerm, (req, res) => {
  const db = req.db;
  const { application_id, duration_mode, granted_hours } = req.body;

  if (!application_id) {
    return res.status(400).json({ error: '参数不完整' });
  }

  const application = queryOne(db, 'SELECT * FROM permission_applications WHERE id = ? AND status = ?', [application_id, 'pending']);
  if (!application) {
    return res.status(404).json({ error: '申请不存在或已处理' });
  }

  const result = approveSingleApplication(db, req, application, {
    durationMode: duration_mode || 'keep',
    grantedHoursRaw: granted_hours
  });
  if (!result.ok) {
    return res.status(result.status || 400).json({ error: result.error });
  }

  saveDatabase();
  res.json({
    success: true,
    advanced: result.advanced,
    granted_hours: result.granted_hours,
    expires_at: result.expires_at || null,
    message: result.message
  });
});

// 批量批准权限申请（单次 1~50 项；支持沿用原时长 / 统一修改给予时长 / 设为永久）
router.post('/permissions/batch-approve', isAuthenticated, requireApprovePerm, (req, res) => {
  const db = req.db;
  const rawIds = Array.isArray(req.body.application_ids) ? req.body.application_ids : [];
  const durationMode = String(req.body.duration_mode || 'keep');
  const grantedHoursRaw = req.body.granted_hours;

  const ids = Array.from(new Set(rawIds.map(v => parseInt(v, 10)).filter(n => Number.isFinite(n) && n > 0)));
  if (ids.length === 0) {
    return res.status(400).json({ error: '请至少勾选一条待审批申请' });
  }
  if (ids.length > 50) {
    return res.status(400).json({ error: '单次批量审批最多处理 50 条申请' });
  }
  if (durationMode === 'custom') {
    const preCheck = parseDurationHours(grantedHoursRaw, { required: true, allowPermanent: false });
    if (!preCheck.ok) return res.status(400).json({ error: preCheck.error });
  }

  const approved = [];
  const advanced = [];
  const skipped = [];

  for (const id of ids) {
    const application = queryOne(db, 'SELECT * FROM permission_applications WHERE id = ? AND status = ?', [id, 'pending']);
    if (!application) {
      skipped.push({ id, reason: '申请不存在或已处理' });
      continue;
    }
    const result = approveSingleApplication(db, req, application, { durationMode, grantedHoursRaw });
    if (!result.ok) {
      skipped.push({ id, perm_key: application.perm_key, reason: result.error });
    } else if (result.advanced) {
      advanced.push({ id, perm_key: application.perm_key, granted_hours: result.granted_hours });
    } else {
      approved.push({ id, perm_key: application.perm_key, granted_hours: result.granted_hours, expires_at: result.expires_at });
    }
  }

  if (approved.length > 0 || advanced.length > 0) {
    saveDatabase();
  }

  res.json({
    success: true,
    approved,
    advanced,
    skipped,
    message: `批量批准完成：生效 ${approved.length} 项` +
      (advanced.length > 0 ? `，流转上级审批 ${advanced.length} 项` : '') +
      (skipped.length > 0 ? `，跳过 ${skipped.length} 项` : '')
  });
});

// 拒绝权限申请（按审批链授权；记录驳回原因并通知申请人）
router.post('/permissions/reject', isAuthenticated, requireApprovePerm, (req, res) => {
  const db = req.db;
  const { application_id, reason } = req.body;

  if (!application_id) {
    return res.status(400).json({ error: '参数不完整' });
  }

  const application = queryOne(db, 'SELECT * FROM permission_applications WHERE id = ? AND status = ?', [application_id, 'pending']);
  if (!application) {
    return res.status(404).json({ error: '申请不存在或已处理' });
  }

  const check = canApproveApplication(db, req.session.user, application);
  if (!check.ok) {
    return res.status(403).json({ error: check.reason });
  }

  const safeReason = String(reason || '').trim().slice(0, 500);
  db.run('UPDATE permission_applications SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP, reject_reason = ? WHERE id = ?',
    ['rejected', req.session.user.id, safeReason, application_id]);
  saveDatabase();

  const applicant = queryOne(db, 'SELECT id, username FROM users WHERE id = ?', [application.user_id]);
  const perm = queryOne(db, 'SELECT perm_name FROM permissions WHERE perm_key = ?', [application.perm_key]);
  if (applicant) {
    notifyApplicant(db, createNotification, application, applicant.id, perm ? perm.perm_name : application.perm_key, false, safeReason, req.session.user.id);
    logActivity(db, {
      user_id: req.session.user.id,
      username: req.session.user.username,
      action: 'reject',
      target_type: 'permission_application',
      target_id: application_id,
      target_title: applicant.username,
      detail: '拒绝权限申请: ' + application.perm_key + ' 用户：' + applicant.username + (safeReason ? ' 原因：' + safeReason : ''),
      ip: req.ip
    });
  }

  res.json({ success: true, message: '已拒绝权限申请' });
});

// 批量拒绝权限申请（单次 1~50 项）
router.post('/permissions/batch-reject', isAuthenticated, requireApprovePerm, (req, res) => {
  const db = req.db;
  const rawIds = Array.isArray(req.body.application_ids) ? req.body.application_ids : [];
  const safeReason = String(req.body.reason || '').trim().slice(0, 500);

  const ids = Array.from(new Set(rawIds.map(v => parseInt(v, 10)).filter(n => Number.isFinite(n) && n > 0)));
  if (ids.length === 0) {
    return res.status(400).json({ error: '请至少勾选一条待审批申请' });
  }
  if (ids.length > 50) {
    return res.status(400).json({ error: '单次批量拒绝最多处理 50 条申请' });
  }

  const rejected = [];
  const skipped = [];

  for (const id of ids) {
    const application = queryOne(db, 'SELECT * FROM permission_applications WHERE id = ? AND status = ?', [id, 'pending']);
    if (!application) {
      skipped.push({ id, reason: '申请不存在或已处理' });
      continue;
    }
    const check = canApproveApplication(db, req.session.user, application);
    if (!check.ok) {
      skipped.push({ id, perm_key: application.perm_key, reason: check.reason });
      continue;
    }
    db.run('UPDATE permission_applications SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP, reject_reason = ? WHERE id = ?',
      ['rejected', req.session.user.id, safeReason, id]);
    const applicant = queryOne(db, 'SELECT id, username FROM users WHERE id = ?', [application.user_id]);
    const perm = queryOne(db, 'SELECT perm_name FROM permissions WHERE perm_key = ?', [application.perm_key]);
    if (applicant) {
      notifyApplicant(db, createNotification, application, applicant.id, perm ? perm.perm_name : application.perm_key, false, safeReason, req.session.user.id);
    }
    logActivity(db, {
      user_id: req.session.user.id,
      username: req.session.user.username,
      action: 'reject',
      target_type: 'permission_application',
      target_id: id,
      target_title: applicant ? applicant.username : '',
      detail: '批量拒绝权限申请: ' + application.perm_key + (safeReason ? ' 原因：' + safeReason : ''),
      ip: req.ip
    });
    rejected.push({ id, perm_key: application.perm_key });
  }

  if (rejected.length > 0) {
    saveDatabase();
  }

  res.json({
    success: true,
    rejected,
    skipped,
    message: `批量拒绝完成：已拒绝 ${rejected.length} 项` + (skipped.length > 0 ? `，跳过 ${skipped.length} 项` : '')
  });
});

module.exports = router;
