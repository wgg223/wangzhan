/**
 * 权限审批流共享工具
 * 供 server/routes/admin/permissions.js（后台审批）与
 *     server/routes/permission-applications.js（前台提交申请）
 * 复用，保证两条路径的高危判定与审批链解析口径一致。
 *
 * 流程设计（二级审批）：
 *   基础权限：用户申请 → 对应管理员（superior_id）审批 → 系统自动确认生效
 *   高危权限：用户申请 → 对应管理员审批 → 管理员的上级审批 → 生效
 *   链路缺失兜底：申请人未指定对应管理员（或审批人无上级）时，由超级管理员代为审批。
 */

const { queryOne, queryAll, saveDatabase } = require('../../core/db/database');
const { createNotification, sendEmailsToUsers } = require('../../core/infra/notify');
const { logActivity } = require('../../core/infra/activity');
const { formatDurationHours, formatUtcToLocal, getBundleByKey } = require('./permission-groups');

// 高危权限兜底清单（兼容旧库：permissions 表缺少 high_risk 标记或尚未被 seed 覆盖时仍生效）
const HIGH_RISK_PERMS = [
  'users.manage',
  'permissions.manage',
  'settings.manage',
  'data.manage'
];

// 超高危权限兜底清单（兼容旧库：permissions 表缺少 ultra_high_risk 标记或尚未被 seed 覆盖时仍生效）
// 超高危 = 账号/权限/设置/数据核心治理类：申请走三级审批链（对应管理员 → 上级管理员 → 超级管理员终审）
const ULTRA_HIGH_RISK_PERMS = [
  'users.manage',
  'users.role.manage',
  'users.delete',
  'users.create',
  'permissions.manage',
  'permissions.grant',
  'permissions.revoke',
  'settings.manage',
  'data.manage'
];

/**
 * 判定一次权限申请是否属于高危流程（表驱动 v2）。
 * 规则（任一命中即高危）：
 *  1. permissions 表 high_risk = 1（重建后的权限列表已为账号/权限/设置/数据/
 *     密钥类及可批量删除内容的权限点标记高危，见 db-seed defaultPermissions）
 *  2. 兜底清单 HIGH_RISK_PERMS 命中（旧库尚未标记时）
 *  3. 高危用户：管理员角色申请任何管理类权限（防止管理员自我扩权）
 * @param {object} db 数据库实例
 * @param {string} permKey 权限键
 * @param {string} applicantRole 申请人角色
 * @returns {boolean}
 */
function isHighRiskPerm(db, permKey, applicantRole) {
  if (!permKey) return false;
  if (HIGH_RISK_PERMS.includes(permKey)) return true;
  // 表驱动：优先读 permissions.high_risk 标记
  try {
    if (db) {
      const row = queryOne(db, 'SELECT high_risk FROM permissions WHERE perm_key = ?', [permKey]);
      if (row && Number(row.high_risk) === 1) return true;
    }
  } catch (e) {
    // 表结构不兼容时忽略，回退到角色规则与兜底清单
  }
  // 高危用户：管理员角色申请任何管理类权限（防止管理员自我扩权）
  if (applicantRole === 'admin' && typeof permKey === 'string' && permKey.endsWith('.manage')) return true;
  return false;
}

/**
 * 判定一次权限申请是否属于超高危流程（表驱动 + 兜底清单）。
 * 超高危权限的申请必须由超级管理员终审（三级链：对应管理员 → 上级管理员 → 超管）。
 * @param {object} db 数据库实例
 * @param {string} permKey 权限键
 * @returns {boolean}
 */
function isUltraHighRiskPerm(db, permKey) {
  if (!permKey) return false;
  if (ULTRA_HIGH_RISK_PERMS.includes(permKey)) return true;
  // 表驱动：优先读 permissions.ultra_high_risk 标记
  try {
    if (db) {
      const row = queryOne(db, 'SELECT ultra_high_risk FROM permissions WHERE perm_key = ?', [permKey]);
      if (row && Number(row.ultra_high_risk) === 1) return true;
    }
  } catch (e) {
    // 表结构不兼容时忽略，回退到兜底清单
  }
  return false;
}

/**
 * 行级数据权限：当前用户可见的用户 id 集合（用户管理 / 权限管理页数据范围）
 * 规则：
 *  - super_admin：全量可见（返回 null 表示不限制）
 *  - admin：仅可见自己 + 直接下级 + 递归再下级（其审批队列子树）；
 *           不可见同级管理员、上级、其他分支与孤立用户
 *  - 普通用户：仅可见自己
 * 实现：沿 superior_id 递归收集子树（防环：已访问集合）
 * @param {object} db 数据库实例
 * @param {object} user 当前用户（含 id / role）
 * @returns {Set<number>|null} null=全量；Set=允许的用户 id 集合
 */
function getVisibleUserIds(db, user) {
  if (!user) return new Set();
  if (user.role === 'super_admin') return null;
  const ids = new Set([user.id]);
  const queue = [user.id];
  while (queue.length) {
    const pid = queue.shift();
    const children = queryAll(db, 'SELECT id FROM users WHERE superior_id = ?', [pid]);
    (children || []).forEach(function (c) {
      if (!ids.has(c.id)) {
        ids.add(c.id);
        queue.push(c.id);
      }
    });
  }
  return ids;
}

/**
 * 查询全部在职超级管理员 id（链路缺失时的兜底审批人）
 * @returns {number[]}
 */
function getSuperAdminIds(db) {
  const rows = queryAll(db, "SELECT id FROM users WHERE role = 'super_admin' AND status = 'active'");
  return (rows || []).map(r => r.id);
}

/**
 * 解析申请当前阶段的审批人
 * @param {object} app permission_applications 行（需含 user_id / approval_stage / approved_by_admin）
 * @returns {{approverId: number|null, anySuperAdmin: boolean}}
 *   approverId 非空 → 仅该用户可审批；anySuperAdmin=true → 任意超级管理员可审批
 */
/**
 * 沿上级链解析第一个"有效审批人"（异常账户自动流转）
 * 异常账户 = 用户不存在（已被删除）/ 状态非 active（已禁用）/ 角色不再是管理员或超管（已降级）
 * 规则：从 startUserId 沿 superior_id 向上，跳过异常账户，取第一个有效审批人；
 *       链到头 / 形成环 / 链路信息不可恢复（中间节点被删除）时返回 null（由超管兜底）。
 * @returns {number|null} 有效审批人 id；null = 需超管兜底
 */
function resolveActiveApprover(db, startUserId) {
  let curId = startUserId || null;
  const visited = new Set();
  while (curId && !visited.has(curId)) {
    visited.add(curId);
    const u = queryOne(db, 'SELECT id, superior_id, role, status FROM users WHERE id = ?', [curId]);
    if (!u) return null; // 用户已被删除：上级链信息不可恢复 → 超管兜底
    if (u.status === 'active' && (u.role === 'admin' || u.role === 'super_admin')) return u.id;
    curId = u.superior_id; // 禁用 / 降级 → 继续向上流转
  }
  return null; // 环 / 链到头 → 超管兜底
}

function getStageApprover(db, app) {
  const stage = app.approval_stage || 1;
  if (stage === 1) {
    // 一级审批人 = 申请人的对应管理员（异常自动流转到其有效上级）
    const applicant = queryOne(db, 'SELECT superior_id FROM users WHERE id = ?', [app.user_id]);
    const startId = applicant ? (applicant.superior_id || null) : null;
    if (!startId) return { approverId: null, anySuperAdmin: true };
    const id = resolveActiveApprover(db, startId);
    return id ? { approverId: id, anySuperAdmin: false } : { approverId: null, anySuperAdmin: true };
  } else if (stage === 2) {
    // 二级审批人 = 一级审批人的上级（异常自动流转到其有效上级）
    const stage1 = queryOne(db, 'SELECT superior_id FROM users WHERE id = ?', [app.approved_by_admin]);
    const startId = stage1 ? (stage1.superior_id || null) : null;
    if (!startId) return { approverId: null, anySuperAdmin: true };
    const id = resolveActiveApprover(db, startId);
    return id ? { approverId: id, anySuperAdmin: false } : { approverId: null, anySuperAdmin: true };
  } else if (stage === 3) {
    // 三级审批人 = 任意超级管理员（超高危终审）
    return { approverId: null, anySuperAdmin: true };
  }
  return { approverId: null, anySuperAdmin: true };
}

/**
 * 当前阶段待审批人展示名（供进度查询）
 * @returns {string} 用户名 / '超级管理员'（兜底或终审）/ '超管兜底'
 */
function getCurrentApproverName(db, app) {
  const stage = getStageApprover(db, app);
  if (stage.anySuperAdmin) return '超级管理员';
  const u = queryOne(db, 'SELECT username FROM users WHERE id = ?', [stage.approverId]);
  return u ? u.username : '超管兜底';
}

/**
 * 校验当前用户是否为申请当前阶段的合法审批人
 * @returns {{ok: boolean, reason?: string}}
 */
function canApproveApplication(db, currentUser, app) {
  if (!app || app.status !== 'pending') {
    return { ok: false, reason: '申请不存在或已处理' };
  }
  const stage = getStageApprover(db, app);
  if (stage.anySuperAdmin) {
    if (currentUser.role === 'super_admin') return { ok: true };
    return { ok: false, reason: '该申请需由超级管理员审批' };
  }
  if (currentUser.id === stage.approverId) return { ok: true };
  if (currentUser.role === 'super_admin') {
    // 超管可见全貌但不能越过指定审批链（保证二级审批语义）
    const st = app.approval_stage || 1;
    const stageName = st === 1 ? '对应管理员' : (st === 2 ? '上级管理员' : '超级管理员');
    return { ok: false, reason: '该申请需由申请人的' + stageName + '审批' };
  }
  return { ok: false, reason: '您不是该申请的指定审批人' };
}

/**
 * 读取单条申请的扩展元数据（所属功能组、申请时长、批准时长、到期时间）
 */
function getApplicationMeta(db, applicationId) {
  if (!db || !applicationId) return null;
  try {
    return queryOne(db, 'SELECT * FROM permission_application_meta WHERE application_id = ?', [applicationId]) || null;
  } catch (e) {
    return null;
  }
}

/**
 * 批量读取申请扩展元数据映射（application_id -> meta）
 */
function getApplicationMetaMap(db, applicationIds) {
  const map = new Map();
  if (!db || !Array.isArray(applicationIds) || applicationIds.length === 0) return map;
  const ids = Array.from(new Set(applicationIds.map(id => Number(id)).filter(n => Number.isFinite(n) && n > 0)));
  if (ids.length === 0) return map;
  try {
    const ph = ids.map(() => '?').join(',');
    const rows = queryAll(db, `SELECT * FROM permission_application_meta WHERE application_id IN (${ph})`, ids);
    (rows || []).forEach(r => map.set(Number(r.application_id), r));
  } catch (e) {
    // 兼容旧库尚未创建伴生表
  }
  return map;
}

/**
 * 写入或更新申请扩展元数据（未传字段保留原有值）
 */
function upsertApplicationMeta(db, applicationId, fields) {
  if (!db || !applicationId) return false;
  const f = fields || {};
  try {
    const existing = getApplicationMeta(db, applicationId);
    if (existing) {
      const bundleKey = f.bundleKey !== undefined ? String(f.bundleKey || '') : (existing.bundle_key || '');
      const requestedHours = f.requestedHours !== undefined ? f.requestedHours : existing.requested_hours;
      const grantedHours = f.grantedHours !== undefined ? f.grantedHours : existing.granted_hours;
      const expiresAt = f.expiresAt !== undefined ? f.expiresAt : existing.expires_at;
      db.run(
        `UPDATE permission_application_meta
         SET bundle_key = ?, requested_hours = ?, granted_hours = ?, expires_at = ?, updated_at = CURRENT_TIMESTAMP
         WHERE application_id = ?`,
        [bundleKey, requestedHours === undefined ? null : requestedHours, grantedHours === undefined ? null : grantedHours, expiresAt === undefined ? null : expiresAt, applicationId]
      );
    } else {
      db.run(
        `INSERT INTO permission_application_meta (application_id, bundle_key, requested_hours, granted_hours, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
        [
          applicationId,
          f.bundleKey ? String(f.bundleKey) : '',
          f.requestedHours === undefined ? null : f.requestedHours,
          f.grantedHours === undefined ? null : f.grantedHours,
          f.expiresAt === undefined ? null : f.expiresAt
        ]
      );
    }
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * 发送正式站内信（写入 internal_messages + internal_message_links）
 * 兼容 better-sqlite3 与 sql.js
 */
function sendInternalMessage(db, { fromUserId, fromUsername, toUserId, title, content, link, isPopup }) {
  if (!db || !toUserId) return null;
  try {
    const safeTitle = String(title || '').slice(0, 200);
    const safeContent = String(content || '');
    db.run(
      `INSERT INTO internal_messages (from_user_id, from_username, to_user_id, title, content, is_popup)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [fromUserId || null, fromUsername || '系统', toUserId, safeTitle, safeContent, isPopup ? 1 : 0]
    );
    const row = queryOne(db, 'SELECT last_insert_rowid() AS id');
    const msgId = row && row.id ? Number(row.id) : null;
    if (msgId && link && String(link).startsWith('/')) {
      db.run('INSERT OR REPLACE INTO internal_message_links (message_id, url) VALUES (?, ?)', [msgId, String(link)]);
    }
    return msgId;
  } catch (e) {
    console.error('[权限通知] 写入站内信失败:', e.message);
    return null;
  }
}

/**
 * 权限撤销 / 到期三通道触达：
 *   1. 正式站内信（internal_messages + internal_message_links）
 *   2. 顶栏通知中心（notifications）
 *   3. 绑定邮箱邮件（sendEmailsToUsers；未绑定或未配 SMTP 自动跳过）
 * @param {object} db
 * @param {object} opts { userId, eventType: 'revoked'|'expired', perms: Array<{perm_key, perm_name, expired_at?}>, operatorName, reason, fromUserId }
 */
function sendPermissionLifecycleNotice(db, opts) {
  if (!db || !opts || !opts.userId) return;
  const userId = opts.userId;
  const eventType = opts.eventType === 'expired' ? 'expired' : 'revoked';
  const rawPerms = Array.isArray(opts.perms) ? opts.perms : [];
  if (rawPerms.length === 0) return;

  const permNames = rawPerms.map(p => p.perm_name || p.perm_key);
  const permKeys = rawPerms.map(p => p.perm_key);
  const permSummary = permNames.length <= 5
    ? permNames.join('、')
    : `${permNames.slice(0, 5).join('、')} 等共 ${permNames.length} 项权限`;
  const reason = String(opts.reason || '').trim();
  const operatorName = String(opts.operatorName || '系统').trim();
  const actionPath = rawPerms.length === 1
    ? `/permissions/apply?perm=${encodeURIComponent(permKeys[0])}`
    : '/permissions/apply';

  const isRevoked = eventType === 'revoked';
  const title = isRevoked
    ? `权限已被撤销：${permNames.length === 1 ? permNames[0] : permNames.length + ' 项权限'}`
    : `权限已到期失效：${permNames.length === 1 ? permNames[0] : permNames.length + ' 项权限'}`;

  const timeLines = [];
  if (eventType === 'expired') {
    const firstExp = rawPerms.find(p => p.expired_at);
    if (firstExp && firstExp.expired_at) {
      timeLines.push(`到期时间：${formatUtcToLocal(firstExp.expired_at)}`);
    }
  }
  const detailLines = [
    `涉及权限：${permNames.join('、')}`,
    isRevoked ? `操作人：${operatorName}` : '触发方式：系统自动到期回收',
    ...timeLines
  ];
  if (reason) detailLines.push(`原因说明：${reason}`);
  detailLines.push('如需继续使用对应功能，请点击链接重新提交权限申请。');

  const content = (isRevoked
    ? `您的以下权限已被「${operatorName}」撤销：`
    : '您的以下临时权限已到期并自动失效：') +
    permSummary +
    (reason ? `。原因：${reason}` : '') +
    '。如需继续使用，请前往权限申请页面重新申请。';
  const mailContent = detailLines.join('\n');

  // 1. 正式站内信
  sendInternalMessage(db, {
    fromUserId: opts.fromUserId || null,
    fromUsername: isRevoked ? (operatorName || '系统管理员') : '系统',
    toUserId: userId,
    title,
    content: mailContent,
    link: actionPath,
    isPopup: 0
  });

  // 2. 顶栏通知中心
  createNotification(db, {
    userId,
    type: 'permission',
    title,
    content,
    fromUserId: opts.fromUserId || null,
    targetType: 'permission',
    targetId: permKeys[0] || ''
  });

  // 3. 邮件通知
  try {
    const details = [
      { label: '涉及权限', value: permSummary },
      { label: '变更类型', value: isRevoked ? '管理员撤销' : '临时权限到期' },
      { label: isRevoked ? '操作人' : '处理方式', value: isRevoked ? operatorName : '系统自动回收' }
    ];
    if (reason) details.push({ label: '说明原因', value: reason });
    sendEmailsToUsers(db, [userId], {
      subject: isRevoked ? `【权限通知】${title}` : `【权限到期】${title}`,
      title,
      content,
      details,
      actionPath,
      actionText: '重新申请权限'
    }).catch(() => {});
  } catch (e) { /* 邮件失败不影响站内信与通知 */ }
}

/**
 * 授予申请的权限（支持续期/修改到期时间）
 * 若 (user_id, perm_key) 已存在则更新 granted_by 与 expires_at，避免续期被静默跳过。
 * @param {object} db
 * @param {object} app permission_applications 行
 * @param {number} granterId 审批人 id
 * @param {string|null} [expiresAt] UTC DATETIME 字符串；null/undefined 表示永久有效
 * @returns {boolean} true=新插入或更新了有效期；false=无变更
 */
function grantApplicationPermission(db, app, granterId, expiresAt) {
  const normalizedExpiresAt = expiresAt === undefined ? null : (expiresAt || null);
  const existing = queryOne(db, 'SELECT id, expires_at FROM user_permissions WHERE user_id = ? AND perm_key = ?',
    [app.user_id, app.perm_key]);
  if (existing) {
    db.run('UPDATE user_permissions SET granted_by = ?, expires_at = ? WHERE id = ?',
      [granterId, normalizedExpiresAt, existing.id]);
    try { require('../../core/security/auth').invalidateUserPermCache(app.user_id); } catch (e) { /* ignore */ }
    return true;
  }
  db.run('INSERT INTO user_permissions (user_id, perm_key, granted_by, expires_at) VALUES (?, ?, ?, ?)',
    [app.user_id, app.perm_key, granterId, normalizedExpiresAt]);
  try { require('../../core/security/auth').invalidateUserPermCache(app.user_id); } catch (e) { /* ignore */ }
  return true;
}

/**
 * 扫描并清理已过期的临时权限，按用户聚合发送三通道到期提醒（站内信 + 顶栏通知 + 邮件）。
 * 幂等：先删除过期行再发送通知，并记录 permission_expiry_logs，不会重复推送。
 * @returns {{expiredCount: number, notifiedUsers: number}}
 */
function sweepExpiredPermissions(db) {
  if (!db) return { expiredCount: 0, notifiedUsers: 0 };
  let expiredRows = [];
  try {
    expiredRows = queryAll(db,
      `SELECT up.id, up.user_id, up.perm_key, up.expires_at, p.perm_name
       FROM user_permissions up
       LEFT JOIN permissions p ON up.perm_key = p.perm_key
       WHERE up.expires_at IS NOT NULL AND up.expires_at <= datetime('now')`
    ) || [];
  } catch (e) {
    return { expiredCount: 0, notifiedUsers: 0 };
  }
  if (expiredRows.length === 0) return { expiredCount: 0, notifiedUsers: 0 };

  const byUser = new Map();
  const deleteIds = [];
  expiredRows.forEach(row => {
    deleteIds.push(row.id);
    if (!byUser.has(row.user_id)) byUser.set(row.user_id, []);
    byUser.get(row.user_id).push(row);
  });

  // 批量删除过期权限行
  const ph = deleteIds.map(() => '?').join(',');
  db.run(`DELETE FROM user_permissions WHERE id IN (${ph})`, deleteIds);

  // 记录到期审计日志
  expiredRows.forEach(row => {
    try {
      db.run('INSERT INTO permission_expiry_logs (user_id, perm_key, expired_at) VALUES (?, ?, ?)',
        [row.user_id, row.perm_key, row.expires_at]);
    } catch (e) { /* 兼容旧库 */ }
  });

  // 失效缓存 + 写活动日志 + 三通道提醒
  let authMod = null;
  let uploadProtectMod = null;
  try { authMod = require('../../core/security/auth'); } catch (e) { /* ignore */ }
  try { uploadProtectMod = require('../../core/security/upload-protect'); } catch (e) { /* ignore */ }

  for (const [uid, perms] of byUser.entries()) {
    if (authMod && authMod.invalidateUserPermCache) authMod.invalidateUserPermCache(uid);
    if (uploadProtectMod && uploadProtectMod.clearUploadDecisionCache) uploadProtectMod.clearUploadDecisionCache(uid);
    try {
      sendPermissionLifecycleNotice(db, {
        userId: uid,
        eventType: 'expired',
        perms,
        operatorName: '系统',
        reason: '已到达批准的有效期限，系统自动回收该权限',
        fromUserId: null
      });
    } catch (e) {
      console.error('[权限过期] 发送通知失败 user=' + uid + ':', e.message);
    }
    try {
      const userRow = queryOne(db, 'SELECT username FROM users WHERE id = ?', [uid]);
      logActivity(db, {
        user_id: uid,
        username: userRow ? userRow.username : String(uid),
        action: 'expire',
        target_type: 'permission',
        target_id: uid,
        target_title: userRow ? userRow.username : String(uid),
        detail: '临时权限到期自动回收 (' + perms.length + ' 项): ' + perms.map(p => p.perm_key).join(', '),
        ip: 'system'
      });
    } catch (e) { /* ignore */ }
  }

  saveDatabase();
  return { expiredCount: expiredRows.length, notifiedUsers: byUser.size };
}

/**
 * 向申请当前阶段的审批人发送站内通知
 * @param {Function} notifyFn 通知创建函数
 * @param {object} [meta] 可选扩展信息 { requestedHours, grantedHours, expiresAt, bundleKey }
 */
function notifyStageApprover(db, notifyFn, app, applicantName, permName, fromUserId, meta) {
  const stage = getStageApprover(db, app);
  const st = app.approval_stage || 1;
  const stageLabel = st === 1 ? '对应管理员' : (st === 2 ? '上级管理员' : '超级管理员');
  const effMeta = meta || getApplicationMeta(db, app.id) || {};
  const effHours = effMeta.grantedHours !== undefined
    ? effMeta.grantedHours
    : (effMeta.granted_hours !== null && effMeta.granted_hours !== undefined ? effMeta.granted_hours : (effMeta.requestedHours !== undefined ? effMeta.requestedHours : effMeta.requested_hours));
  const durationText = effHours ? formatDurationHours(effHours) : '永久有效';
  const bundleObj = getBundleByKey(effMeta.bundleKey || effMeta.bundle_key);
  const title = '有新的权限申请待您审批';
  const content = '用户「' + applicantName + '」申请权限「' + (permName || app.perm_key) + '」' +
    (bundleObj ? `（组：${bundleObj.name}）` : '') +
    `（申请时长：${durationText}）` +
    '，您是其' + stageLabel + '，请前往 后台 → 我的审批 处理。';

  const targets = stage.anySuperAdmin ? getSuperAdminIds(db) : [stage.approverId];
  const fn = notifyFn || createNotification;
  targets.forEach(uid => {
    fn(db, {
      userId: uid, type: 'permission', title: title, content: content,
      fromUserId: fromUserId, targetType: 'permission_application', targetId: String(app.id)
    });
  });

  // 邮件提醒：仅发送给绑定邮箱的审批人（未绑定/未配 SMTP 自动跳过）
  try {
    const details = [
      { label: '申请人', value: applicantName },
      { label: '申请权限', value: permName || app.perm_key },
      { label: '申请/建议时长', value: durationText },
      { label: '审批阶段', value: stageLabel },
      { label: '申请编号', value: String(app.id) }
    ];
    if (bundleObj) details.splice(2, 0, { label: '所属功能组', value: bundleObj.name });
    sendEmailsToUsers(db, targets, {
      subject: '【权限审批】有新的权限申请待处理',
      title: title,
      content: content,
      details,
      actionPath: '/admin/my-approvals?id=' + encodeURIComponent(String(app.id)),
      actionText: '前往审批'
    }).catch(() => {});
  } catch (e) { /* 邮件失败不影响站内通知 */ }
}

/**
 * 通知申请人审批结果
 * @param {object} [meta] 可选扩展信息 { requestedHours, grantedHours, expiresAt }
 */
function notifyApplicant(db, notifyFn, app, applicantId, permName, approved, reason, fromUserId, meta) {
  const permText = permName || app.perm_key;
  const effMeta = meta || getApplicationMeta(db, app.id) || {};
  const grantedHours = effMeta.grantedHours !== undefined ? effMeta.grantedHours : effMeta.granted_hours;
  const expiresAt = effMeta.expiresAt !== undefined ? effMeta.expiresAt : effMeta.expires_at;
  const durationText = grantedHours ? formatDurationHours(grantedHours) : '永久有效';
  const expireText = expiresAt ? formatUtcToLocal(expiresAt) : '';
  const title = approved ? '权限申请已通过' : '权限申请已被拒绝';
  const content = approved
    ? `您申请的权限「${permText}」已审批通过并生效（有效期：${durationText}${expireText ? '，至 ' + expireText : ''}）。`
    : '您申请的权限「' + permText + '」被拒绝。' + (reason ? '原因：' + reason : '');
  const fn = notifyFn || createNotification;
  fn(db, {
    userId: applicantId, type: 'permission', title: title, content: content,
    fromUserId: fromUserId, targetType: 'permission_application', targetId: String(app.id)
  });

  // 邮件通知申请人审批结果（未绑定邮箱/未配 SMTP 自动跳过）
  try {
    const details = [
      { label: '申请权限', value: permText },
      { label: '审批结果', value: approved ? '已通过并生效' : '已拒绝' }
    ];
    if (approved) {
      details.push({ label: '批准有效期', value: durationText + (expireText ? `（至 ${expireText}）` : '') });
    }
    if (reason) details.push({ label: '处理说明', value: reason });
    details.push({ label: '申请编号', value: String(app.id) });
    sendEmailsToUsers(db, [applicantId], {
      subject: approved ? '【权限审批】您的权限申请已通过' : '【权限审批】您的权限申请被拒绝',
      title: title,
      content: content,
      details,
      actionPath: '/permissions/apply',
      actionText: '查看我的申请'
    }).catch(() => {});
  } catch (e) { /* 邮件失败不影响站内通知 */ }
}

/**
 * 校验上级链路设置（超管指定上级 / 批量导入时使用）：
 * 上级必须存在、角色为管理员/超管、不能是自己、不能形成循环链
 * @returns {{ok: boolean, reason?: string}}
 */
function validateSuperior(db, targetUserId, superiorId) {
  if (!superiorId) return { ok: true };
  if (superiorId === targetUserId) {
    return { ok: false, reason: '不能将自己设为自己的上级' };
  }
  const superior = queryOne(db, 'SELECT id, username, role, superior_id FROM users WHERE id = ?', [superiorId]);
  if (!superior) {
    return { ok: false, reason: '指定的上级用户不存在' };
  }
  if (superior.role !== 'admin' && superior.role !== 'super_admin') {
    return { ok: false, reason: '上级必须是管理员或超级管理员角色' };
  }
  // 沿上级链向上查找，若回到目标用户则形成循环
  let cur = superior;
  const visited = new Set([targetUserId, superiorId]);
  while (cur && cur.superior_id) {
    if (cur.superior_id === targetUserId) {
      return { ok: false, reason: '设置该上级会形成循环审批链' };
    }
    if (visited.has(cur.superior_id)) break; // 防御：已有环则直接拦截
    visited.add(cur.superior_id);
    cur = queryOne(db, 'SELECT id, superior_id FROM users WHERE id = ?', [cur.superior_id]);
  }
  return { ok: true };
}

module.exports = {
  HIGH_RISK_PERMS,
  ULTRA_HIGH_RISK_PERMS,
  isHighRiskPerm,
  isUltraHighRiskPerm,
  getVisibleUserIds,
  getSuperAdminIds,
  getStageApprover,
  getCurrentApproverName,
  canApproveApplication,
  getApplicationMeta,
  getApplicationMetaMap,
  upsertApplicationMeta,
  sendInternalMessage,
  sendPermissionLifecycleNotice,
  grantApplicationPermission,
  sweepExpiredPermissions,
  notifyStageApprover,
  notifyApplicant,
  validateSuperior
};
