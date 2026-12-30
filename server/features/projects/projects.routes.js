/**
 * 项目管理路由（前台协作工作台 + 项目级 AI + 安全 DevOps 部署/运行时托管 + Webhook + 双通道预览）
 */
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { queryAll, queryOne, saveDatabase } = require('../../core/db/database');
const { isAuthenticated, hasPermKey, getUserPermKeys } = require('../../core/security/auth');
const { doubleSubmitCookie } = require('../../core/security/security');
const { encrypt, decrypt } = require('../../core/infra/crypto-secure');
const { asyncHandler } = require('../../core/utils/async-handler');
const { parseBool, parseIntSafe } = require('../../core/http/request-primitives');
const pm = require('./pm.service');
const ai = require('./ai-assistant.service');
const devops = require('./devops.service');
const runtime = require('./runtime.service');
const sysRuntime = require('./sys-runtime.service');
const { canExecuteProjectCode, isOsIsolationConfigured } = require('./managed-runtime.core');
const { getProjectInfo } = require('../content/project-utils');
const { recordActivity } = require('./automation.service');

function canAccessProjects(req) {
  const user = req.session && req.session.user;
  if (!user) return false;
  if (user.role === 'super_admin' || user.role === 'admin') return true;
  const keys = getUserPermKeys(req.db, user.id);
  return hasPermKey(keys, 'projects.access') || hasPermKey(keys, 'projects.create') || hasPermKey(keys, 'projects.manage');
}

function canCreateProjects(req) {
  const user = req.session && req.session.user;
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  const keys = getUserPermKeys(req.db, user.id);
  return hasPermKey(keys, 'projects.create') || hasPermKey(keys, 'projects.manage');
}

function canDeployProjects(req) {
  const user = req.session && req.session.user;
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  const keys = getUserPermKeys(req.db, user.id);
  return hasPermKey(keys, 'projects.deploy') || hasPermKey(keys, 'projects.manage');
}

function requireProjectAccess(req, res, next) {
  if (!canAccessProjects(req)) {
    if (req.path.includes('/api/')) return res.status(403).json({ success: false, error: '无权访问项目管理功能，请先申请 projects.access 权限' });
    return res.status(403).render('frontend/no-permission', {
      user: req.session.user,
      settings: res.locals.settings || {},
      requiredPerm: 'projects.access'
    });
  }
  next();
}

function requireRole(minRole) {
  return (req, res, next) => {
    const projectId = parseIntSafe(req.params.id, 0, 1);
    if (!projectId) return res.status(400).json({ success: false, error: '无效的项目 ID' });
    if (!pm.canProjectRole(req.db, projectId, req.session.user, minRole)) {
      return res.status(403).json({ success: false, error: '当前项目角色权限不足' });
    }
    req.pmProject = queryOne(req.db, 'SELECT * FROM pm_projects WHERE id = ?', [projectId]);
    if (!req.pmProject) return res.status(404).json({ success: false, error: '项目不存在' });
    next();
  };
}

// ==================== 公开/登录托管应用双通道预览 ====================
function servePreview(req, res) {
  const key = String(req.params.key || '').trim().toUpperCase();
  const proj = queryOne(req.db, 'SELECT * FROM pm_projects WHERE project_key = ?', [key]);
  if (!proj) return res.status(404).send('托管项目不存在');
  const cfg = runtime.getOrCreateRuntimeConfig(req.db, proj.id);
  if (!cfg.preview_public) {
    const user = req.session && req.session.user;
    if (!user || !pm.canProjectRole(req.db, proj.id, user, 'viewer')) {
      return res.status(403).send('该预览需要登录且为项目成员，或请管理员开启公开预览');
    }
  }
  return runtime.handleAppPreviewRequest(req, res, proj, cfg);
}
router.all('/projects/app/:key', servePreview);
router.all('/projects/app/:key/*', servePreview);

// 系统模块托管项目统一访问入口（权限由单模块 access_level: public / login / admin 控制）
function serveSysPreview(req, res) {
  const project = getProjectInfo(req.db, req.params.id);
  if (!project) return res.status(404).send('系统模块项目不存在');
  const cfg = sysRuntime.getOrCreateSysConfig(req.db, project.id);
  return sysRuntime.handleSysProjectRequest(req, res, project, cfg);
}
router.all('/projects/sys/:id', serveSysPreview);
router.all('/projects/sys/:id/*', serveSysPreview);

// ==================== GitHub Webhook（HMAC-SHA256 验签，免浏览器 CSRF） ====================
router.post('/projects/webhook/:projectId(\\d+)', (req, res) => {
  const projectId = parseIntSafe(req.params.projectId, 0, 1);
  const proj = queryOne(req.db, 'SELECT * FROM pm_projects WHERE id = ?', [projectId]);
  if (!proj || !proj.webhook_enabled || !proj.webhook_secret_enc) {
    return res.status(404).json({ ok: false, error: 'Webhook 未启用' });
  }
  const secret = decrypt(proj.webhook_secret_enc);
  const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
  const sig = req.headers['x-hub-signature-256'] || '';
  if (!devops.verifyGithubWebhookSignature(secret, rawBody, sig)) {
    return res.status(401).json({ ok: false, error: 'Webhook 签名校验失败' });
  }
  const ref = String((req.body && req.body.ref) || '');
  const expectedRef = `refs/heads/${proj.default_branch || 'main'}`;
  if (ref && ref !== expectedRef) {
    return res.json({ ok: true, skipped: true, reason: `分支 ${ref} 不匹配默认分支 ${expectedRef}` });
  }
  if (!isOsIsolationConfigured() && process.env.ALLOW_UNTRUSTED_PROJECT_RUNTIME !== '1') {
    const owner = queryOne(req.db, 'SELECT role FROM users WHERE id = ?', [proj.owner_id]);
    if (!owner || owner.role !== 'super_admin') {
      return res.status(403).json({ ok: false, error: '未配置进程隔离时仅允许超级管理员名下项目通过 Webhook 自动构建' });
    }
  }
  try {
    const dep = devops.startDeployment(req.db, proj, null, { triggerSource: 'webhook' });
    return res.json({ ok: true, deployment: dep });
  } catch (err) {
    return res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

// ==================== 前台页面 ====================
router.get('/projects', isAuthenticated, requireProjectAccess, (req, res) => {
  const projects = pm.listAccessibleProjects(req.db, req.session.user);
  const sysProjects = queryAll(req.db, 'SELECT id, name, icon FROM projects WHERE is_active = 1 ORDER BY created_at ASC');
  res.render('frontend/projects', {
    user: req.session.user,
    settings: res.locals.settings || {},
    projects,
    sysProjects,
    canCreate: canCreateProjects(req),
    canDeploy: canDeployProjects(req)
  });
});

router.get('/projects/:id(\\d+)', isAuthenticated, requireProjectAccess, requireRole('viewer'), (req, res) => {
  const bundle = pm.getWorkspaceBundle(req.db, req.pmProject.id, req.session.user);
  const siteModels = queryAll(req.db, 'SELECT id, name, model_key, provider FROM ai_models WHERE is_enabled = 1 ORDER BY sort_order ASC, id ASC');
  const officeDocs = queryAll(req.db, 'SELECT id, name, doc_type FROM spreadsheets ORDER BY updated_at DESC LIMIT 50');
  const myChats = queryAll(req.db, 'SELECT id, title FROM ai_conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50', [req.session.user.id]);
  const sysProjects = queryAll(req.db, 'SELECT id, name, icon FROM projects WHERE is_active = 1 ORDER BY created_at ASC');
  res.render('frontend/project-workspace', {
    user: req.session.user,
    settings: res.locals.settings || {},
    projectId: req.pmProject.id,
    bundle,
    aiConfig: ai.getSanitizedAiConfig(req.pmProject),
    siteModels,
    officeDocs,
    myChats,
    sysProjects,
    buildPresets: devops.BUILD_PRESETS,
    canDeploy: canDeployProjects(req)
  });
});

// ==================== 项目 CRUD ====================
router.get('/projects/api/list', isAuthenticated, requireProjectAccess, (req, res) => {
  res.json({ success: true, data: pm.listAccessibleProjects(req.db, req.session.user) });
});

router.post('/projects/api/create', isAuthenticated, requireProjectAccess, doubleSubmitCookie, (req, res) => {
  if (!canCreateProjects(req)) return res.status(403).json({ success: false, error: '无创建项目权限（需要 projects.create）' });
  try {
    const project = pm.createProject(req.db, req.session.user, req.body || {});
    res.json({ success: true, data: project });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

router.get('/projects/api/:id(\\d+)/workspace', isAuthenticated, requireProjectAccess, requireRole('viewer'), (req, res) => {
  const bundle = pm.getWorkspaceBundle(req.db, req.pmProject.id, req.session.user);
  res.json({
    success: true,
    data: {
      ...bundle,
      aiConfig: ai.getSanitizedAiConfig(req.pmProject),
      runtime: runtime.getRuntimeStatus(req.db, req.pmProject)
    }
  });
});

router.put('/projects/api/:id(\\d+)', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), (req, res) => {
  const p = req.pmProject;
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 80) : p.name;
  const description = b.description !== undefined ? String(b.description).trim().slice(0, 1000) : p.description;
  const icon = b.icon !== undefined ? (String(b.icon).trim().slice(0, 10) || '🚀') : p.icon;
  const color = b.color && /^#[0-9a-fA-F]{3,8}$/.test(b.color) ? b.color : p.color;
  const visibility = b.visibility === 'public' ? 'public' : (b.visibility === 'private' ? 'private' : p.visibility);
  const status = ['active', 'paused', 'completed', 'archived'].includes(b.status) ? b.status : p.status;
  const githubUrl = b.github_url !== undefined ? String(b.github_url).trim().slice(0, 300) : p.github_url;
  const defaultBranch = b.default_branch !== undefined ? (String(b.default_branch).trim().slice(0, 80) || 'main') : p.default_branch;
  const buildPreset = devops.BUILD_PRESETS[b.build_preset] ? b.build_preset : p.build_preset;
  const linkedSysId = b.linked_system_project_id !== undefined ? String(b.linked_system_project_id).trim().slice(0, 64) : p.linked_system_project_id;

  if (githubUrl && !devops.isValidGithubUrl(githubUrl)) {
    return res.status(400).json({ success: false, error: '无效的 GitHub HTTPS 仓库 URL' });
  }
  req.db.run(
    `UPDATE pm_projects SET name=?, description=?, icon=?, color=?, visibility=?, status=?,
      github_url=?, default_branch=?, build_preset=?, linked_system_project_id=?, updated_at=CURRENT_TIMESTAMP
     WHERE id=?`,
    [name, description, icon, color, visibility, status, githubUrl, defaultBranch, buildPreset, linkedSysId, p.id]
  );
  recordActivity(req.db, p.id, null, req.session.user.id, 'project_updated', { name });
  saveDatabase();
  const updated = queryOne(req.db, 'SELECT * FROM pm_projects WHERE id = ?', [p.id]);
  res.json({ success: true, data: pm.enrichProjectSummary(req.db, updated, req.session.user) });
});

router.post('/projects/api/:id(\\d+)/complete', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), (req, res) => {
  try {
    const data = pm.completeProjectAndSubmitShowcase(req.db, req.pmProject.id, req.session.user, req.body || {});
    res.json({ success: true, data });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

router.post('/projects/api/:id(\\d+)/reopen', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), (req, res) => {
  try {
    const data = pm.reopenProject(req.db, req.pmProject.id, req.session.user);
    res.json({ success: true, data });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

router.delete('/projects/api/:id(\\d+)', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('owner'), asyncHandler(async (req, res) => {
  await runtime.stopProjectApp(req.db, req.pmProject.id);
  const data = pm.deleteProject(req.db, req.pmProject.id, req.session.user);
  res.json({ success: true, data });
}));

// ==================== 成员与自定义列 ====================
const PM_ROLE_RANK = { viewer: 1, member: 2, maintainer: 3, owner: 4 };

router.post('/projects/api/:id(\\d+)/members', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), (req, res) => {
  const username = String(req.body.username || '').trim();
  const role = ['viewer', 'member', 'maintainer', 'owner'].includes(req.body.role) ? req.body.role : 'member';
  const caller = req.session.user;
  const isSiteSuper = caller.role === 'super_admin';
  const isProjectOwner = Number(req.pmProject.owner_id) === Number(caller.id);
  const callerRank = (isSiteSuper || isProjectOwner) ? PM_ROLE_RANK.owner : (PM_ROLE_RANK[req.pmRole] || 0);
  const requestedRank = PM_ROLE_RANK[role] || 0;

  if (requestedRank > callerRank) {
    return res.status(403).json({ success: false, error: '不能授予高于自身权限的项目角色' });
  }
  if (role === 'owner' && !isSiteSuper && !isProjectOwner) {
    return res.status(403).json({ success: false, error: '仅项目所有者或超级管理员可授予 Owner 角色' });
  }

  const target = queryOne(req.db, 'SELECT id, username, nickname, avatar FROM users WHERE username = ?', [username]);
  if (!target) return res.status(404).json({ success: false, error: '用户不存在' });

  if (Number(target.id) === Number(req.pmProject.owner_id) && !isSiteSuper) {
    return res.status(403).json({ success: false, error: '无权修改项目创建者角色' });
  }
  const existingMember = queryOne(req.db, 'SELECT role FROM pm_members WHERE project_id = ? AND user_id = ?', [req.pmProject.id, target.id]);
  if (existingMember && !isSiteSuper && !isProjectOwner && (PM_ROLE_RANK[existingMember.role] || 0) >= callerRank) {
    return res.status(403).json({ success: false, error: '无权修改同级或更高权限成员的角色' });
  }

  req.db.run(
    `INSERT INTO pm_members (project_id, user_id, role) VALUES (?, ?, ?)
     ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role`,
    [req.pmProject.id, target.id, role]
  );
  recordActivity(req.db, req.pmProject.id, null, caller.id, 'member_added', { username, role });
  saveDatabase();
  res.json({ success: true, data: { user_id: target.id, username: target.username, nickname: target.nickname || target.username, role } });
});

router.delete('/projects/api/:id(\\d+)/members/:userId(\\d+)', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), (req, res) => {
  const uid = parseIntSafe(req.params.userId, 0, 1);
  if (uid === Number(req.pmProject.owner_id)) return res.status(400).json({ success: false, error: '不能移除项目创建者' });
  const caller = req.session.user;
  const isSiteSuper = caller.role === 'super_admin';
  const isProjectOwner = Number(req.pmProject.owner_id) === Number(caller.id);
  const callerRank = (isSiteSuper || isProjectOwner) ? PM_ROLE_RANK.owner : (PM_ROLE_RANK[req.pmRole] || 0);
  const existingMember = queryOne(req.db, 'SELECT role FROM pm_members WHERE project_id = ? AND user_id = ?', [req.pmProject.id, uid]);
  if (!existingMember) return res.status(404).json({ success: false, error: '成员不存在' });
  if (!isSiteSuper && !isProjectOwner && (PM_ROLE_RANK[existingMember.role] || 0) >= callerRank) {
    return res.status(403).json({ success: false, error: '无权移除同级或更高权限成员' });
  }
  req.db.run('DELETE FROM pm_members WHERE project_id = ? AND user_id = ?', [req.pmProject.id, uid]);
  recordActivity(req.db, req.pmProject.id, null, caller.id, 'member_removed', { user_id: uid, previous_role: existingMember.role });
  saveDatabase();
  res.json({ success: true });
});

router.post('/projects/api/:id(\\d+)/columns', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 40);
  if (!name) return res.status(400).json({ success: false, error: '列名不能为空' });
  const category = pm.COL_CATEGORIES.has(req.body.category) ? req.body.category : 'todo';
  const color = /^#[0-9a-fA-F]{3,8}$/.test(String(req.body.color || '')) ? String(req.body.color) : '#64748b';
  const wipLimit = parseIntSafe(req.body.wip_limit, 0, 0, 999);
  const colKey = `col_${Date.now().toString(36)}`;
  const maxSort = (queryOne(req.db, 'SELECT MAX(sort_order) AS m FROM pm_columns WHERE project_id = ?', [req.pmProject.id]) || {}).m || 0;
  const r = req.db.run(
    'INSERT INTO pm_columns (project_id, col_key, name, category, color, wip_limit, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [req.pmProject.id, colKey, name, category, color, wipLimit, Number(maxSort) + 1]
  );
  saveDatabase();
  res.json({ success: true, data: queryOne(req.db, 'SELECT * FROM pm_columns WHERE id = ?', [r.lastInsertRowid]) });
});

// ==================== 里程碑 / 迭代 / 燃尽图 ====================
router.post('/projects/api/:id(\\d+)/milestones', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('member'), (req, res) => {
  const title = String(req.body.title || '').trim().slice(0, 100);
  if (!title) return res.status(400).json({ success: false, error: '里程碑标题不能为空' });
  const r = req.db.run(
    'INSERT INTO pm_milestones (project_id, title, description, start_date, due_date, created_by) VALUES (?, ?, ?, ?, ?, ?)',
    [req.pmProject.id, title, String(req.body.description || '').slice(0, 500), String(req.body.start_date || ''), String(req.body.due_date || ''), req.session.user.id]
  );
  saveDatabase();
  res.json({ success: true, data: queryOne(req.db, 'SELECT * FROM pm_milestones WHERE id = ?', [r.lastInsertRowid]) });
});

router.post('/projects/api/:id(\\d+)/sprints', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('member'), (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 100);
  if (!name) return res.status(400).json({ success: false, error: '迭代名称不能为空' });
  const status = ['planned', 'active', 'closed'].includes(req.body.status) ? req.body.status : 'planned';
  const r = req.db.run(
    'INSERT INTO pm_sprints (project_id, name, goal, start_date, end_date, status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [req.pmProject.id, name, String(req.body.goal || '').slice(0, 500), String(req.body.start_date || ''), String(req.body.end_date || ''), status, req.session.user.id]
  );
  saveDatabase();
  res.json({ success: true, data: queryOne(req.db, 'SELECT * FROM pm_sprints WHERE id = ?', [r.lastInsertRowid]) });
});

router.get('/projects/api/:id(\\d+)/burndown', isAuthenticated, requireProjectAccess, requireRole('viewer'), (req, res) => {
  const sprintId = parseIntSafe(req.query.sprint_id, 0, 0) || null;
  res.json({ success: true, data: pm.getBurndownData(req.db, req.pmProject.id, sprintId) });
});

// ==================== 任务 CRUD / 批量 / 依赖 / 评论 ====================
router.post('/projects/api/:id(\\d+)/tasks', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('member'), (req, res) => {
  try {
    const task = pm.createTask(req.db, req.pmProject.id, req.session.user, req.body || {});
    res.json({ success: true, data: task });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

router.put('/projects/api/:id(\\d+)/tasks/:taskId(\\d+)', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('member'), (req, res) => {
  try {
    const task = pm.updateTask(req.db, req.pmProject.id, parseIntSafe(req.params.taskId, 0, 1), req.session.user, req.body || {});
    res.json({ success: true, data: task });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

router.delete('/projects/api/:id(\\d+)/tasks/:taskId(\\d+)', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('member'), (req, res) => {
  const tid = parseIntSafe(req.params.taskId, 0, 1);
  req.db.run('DELETE FROM pm_tasks WHERE id = ? AND project_id = ?', [tid, req.pmProject.id]);
  recordActivity(req.db, req.pmProject.id, tid, req.session.user.id, 'task_deleted', { taskId: tid });
  saveDatabase();
  res.json({ success: true });
});

router.post('/projects/api/:id(\\d+)/tasks/batch', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('member'), (req, res) => {
  try {
    res.json({ success: true, data: pm.batchUpdateTasks(req.db, req.pmProject.id, req.session.user, req.body || {}) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

router.post('/projects/api/:id(\\d+)/tasks/:taskId(\\d+)/dependencies', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('member'), (req, res) => {
  try {
    const data = pm.addTaskDependency(
      req.db, req.pmProject.id, parseIntSafe(req.params.taskId, 0, 1),
      parseIntSafe(req.body.depends_on_task_id, 0, 1), req.session.user
    );
    res.json({ success: true, data });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

router.delete('/projects/api/:id(\\d+)/tasks/:taskId(\\d+)/dependencies/:depId(\\d+)', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('member'), (req, res) => {
  req.db.run('DELETE FROM pm_task_dependencies WHERE task_id = ? AND depends_on_task_id = ?', [
    parseIntSafe(req.params.taskId, 0, 1), parseIntSafe(req.params.depId, 0, 1)
  ]);
  saveDatabase();
  res.json({ success: true });
});

router.get('/projects/api/:id(\\d+)/tasks/:taskId(\\d+)/comments', isAuthenticated, requireProjectAccess, requireRole('viewer'), (req, res) => {
  const rows = queryAll(
    req.db,
    `SELECT c.*, u.username, u.nickname, u.avatar
       FROM pm_task_comments c JOIN users u ON u.id = c.user_id
       JOIN pm_tasks t ON t.id = c.task_id
      WHERE c.task_id = ? AND t.project_id = ?
      ORDER BY c.id ASC`,
    [parseIntSafe(req.params.taskId, 0, 1), req.pmProject.id]
  );
  res.json({ success: true, data: rows });
});

router.post('/projects/api/:id(\\d+)/tasks/:taskId(\\d+)/comments', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('member'), (req, res) => {
  try {
    const comment = pm.addTaskComment(req.db, req.pmProject.id, parseIntSafe(req.params.taskId, 0, 1), req.session.user, req.body.content);
    res.json({ success: true, data: comment });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// ==================== 联动 / 自动化 / 导出 / 分享 ====================
router.post('/projects/api/:id(\\d+)/links', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('member'), (req, res) => {
  try {
    res.json({ success: true, data: pm.addProjectLink(req.db, req.pmProject.id, req.session.user, req.body || {}) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

router.delete('/projects/api/:id(\\d+)/links/:linkId(\\d+)', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('member'), (req, res) => {
  req.db.run('DELETE FROM pm_links WHERE id = ? AND project_id = ?', [parseIntSafe(req.params.linkId, 0, 1), req.pmProject.id]);
  saveDatabase();
  res.json({ success: true });
});

router.post('/projects/api/:id(\\d+)/automations', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 100);
  const triggerType = ['all_subtasks_done', 'status_changed'].includes(req.body.trigger_type) ? req.body.trigger_type : 'all_subtasks_done';
  const actionType = ['move_column', 'notify'].includes(req.body.action_type) ? req.body.action_type : 'move_column';
  const enabled = parseBool(req.body.enabled, true) ? 1 : 0;
  const r = req.db.run(
    'INSERT INTO pm_automation_rules (project_id, name, trigger_type, action_type, action_config_json, enabled) VALUES (?, ?, ?, ?, ?, ?)',
    [req.pmProject.id, name || '新建规则', triggerType, actionType, JSON.stringify(req.body.action_config || { category: 'done' }), enabled]
  );
  saveDatabase();
  res.json({ success: true, data: queryOne(req.db, 'SELECT * FROM pm_automation_rules WHERE id = ?', [r.lastInsertRowid]) });
});

router.put('/projects/api/:id(\\d+)/automations/:ruleId(\\d+)', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), (req, res) => {
  const enabled = parseBool(req.body.enabled, true) ? 1 : 0;
  req.db.run('UPDATE pm_automation_rules SET enabled = ? WHERE id = ? AND project_id = ?', [
    enabled, parseIntSafe(req.params.ruleId, 0, 1), req.pmProject.id
  ]);
  saveDatabase();
  res.json({ success: true });
});

router.get('/projects/api/:id(\\d+)/export', isAuthenticated, requireProjectAccess, requireRole('viewer'), (req, res) => {
  try {
    const out = pm.exportProject(req.db, req.pmProject.id, req.session.user, String(req.query.format || 'json'));
    res.setHeader('Content-Type', out.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(out.filename)}"`);
    res.send(out.body);
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

router.post('/projects/api/:id(\\d+)/share', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), (req, res) => {
  try {
    res.json({ success: true, data: pm.toggleProjectShare(req.db, req.pmProject.id, req.session.user, req.body.enabled) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

// ==================== 项目独立 AI 助手 ====================
router.get('/projects/api/:id(\\d+)/ai/config', isAuthenticated, requireProjectAccess, requireRole('viewer'), (req, res) => {
  res.json({ success: true, data: ai.getSanitizedAiConfig(req.pmProject) });
});

router.put('/projects/api/:id(\\d+)/ai/config', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), (req, res) => {
  try {
    res.json({ success: true, data: ai.saveProjectAiConfig(req.db, req.pmProject.id, req.body || {}) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

router.post('/projects/api/:id(\\d+)/ai/decompose', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('member'), asyncHandler(async (req, res) => {
  const data = await ai.decomposeRequirement(req.db, req.pmProject, req.body.requirement);
  res.json({ success: true, data });
}));

router.post('/projects/api/:id(\\d+)/ai/risks', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('viewer'), (req, res) => {
  res.json({ success: true, data: ai.analyzeRisks(req.db, req.pmProject) });
});

router.post('/projects/api/:id(\\d+)/ai/schedule', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('viewer'), (req, res) => {
  res.json({ success: true, data: ai.suggestSchedule(req.db, req.pmProject) });
});

router.post('/projects/api/:id(\\d+)/ai/weekly-report', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('viewer'), asyncHandler(async (req, res) => {
  const data = await ai.generateWeeklyReport(req.db, req.pmProject, parseIntSafe(req.body.days, 7, 1, 90));
  res.json({ success: true, data });
}));

// ==================== DevOps 异步构建部署 / 回滚 / 加密环境变量 / 运行时托管 ====================
function requireDeployPerm(req, res, next) {
  if (!canDeployProjects(req)) {
    return res.status(403).json({ success: false, error: '需要 projects.deploy 权限或超级管理员身份' });
  }
  next();
}

function requireCodeExecutionPerm(req, res, next) {
  if (!canExecuteProjectCode(req.session && req.session.user)) {
    return res.status(403).json({
      success: false,
      error: '当前宿主机未配置操作系统级进程隔离，仅超级管理员可执行项目构建/部署/启动（请配置独立容器或低权限运行用户后启用）'
    });
  }
  next();
}

router.post('/projects/api/:id(\\d+)/deploy', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), requireDeployPerm, requireCodeExecutionPerm, (req, res) => {
  try {
    const dep = devops.startDeployment(req.db, req.pmProject, req.session.user, {
      targetRef: req.body.target_ref,
      buildPreset: req.body.build_preset,
      autoStart: req.body.auto_start !== false,
      triggerSource: 'manual'
    });
    res.json({ success: true, data: dep });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

router.get('/projects/api/:id(\\d+)/deployments', isAuthenticated, requireProjectAccess, requireRole('viewer'), (req, res) => {
  const rows = queryAll(req.db, 'SELECT * FROM pm_deployments WHERE project_id = ? ORDER BY id DESC LIMIT 25', [req.pmProject.id]);
  res.json({ success: true, data: rows });
});

router.get('/projects/api/:id(\\d+)/deployments/:deployId(\\d+)/stream', isAuthenticated, requireProjectAccess, requireRole('viewer'), (req, res) => {
  devops.subscribeDeployLogs(req.db, req.pmProject.id, parseIntSafe(req.params.deployId, 0, 1), res);
});

router.get('/projects/api/:id(\\d+)/commits', isAuthenticated, requireProjectAccess, requireRole('viewer'), asyncHandler(async (req, res) => {
  const commits = await devops.listRepoCommits(req.pmProject.project_key);
  res.json({ success: true, data: commits });
}));

router.post('/projects/api/:id(\\d+)/rollback', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), requireDeployPerm, requireCodeExecutionPerm, (req, res) => {
  try {
    const dep = devops.startDeployment(req.db, req.pmProject, req.session.user, {
      rollbackSha: String(req.body.commit_sha || '').trim(),
      buildPreset: req.body.build_preset || req.pmProject.build_preset,
      autoStart: true,
      triggerSource: 'rollback'
    });
    res.json({ success: true, data: dep });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

router.get('/projects/api/:id(\\d+)/env', isAuthenticated, requireProjectAccess, requireRole('maintainer'), requireDeployPerm, (req, res) => {
  res.json({ success: true, data: devops.listEnvVars(req.db, req.pmProject.id, req.query.scope || null) });
});

router.post('/projects/api/:id(\\d+)/env', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), requireDeployPerm, (req, res) => {
  try {
    const data = devops.setEnvVar(req.db, req.pmProject.id, req.body.env_key, req.body.env_value, req.body.scope || 'prod', req.session.user.id);
    res.json({ success: true, data });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message });
  }
});

router.delete('/projects/api/:id(\\d+)/env/:envId(\\d+)', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), requireDeployPerm, (req, res) => {
  devops.deleteEnvVar(req.db, req.pmProject.id, parseIntSafe(req.params.envId, 0, 1));
  res.json({ success: true });
});

router.post('/projects/api/:id(\\d+)/webhook/rotate', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), requireDeployPerm, (req, res) => {
  const secret = crypto.randomBytes(24).toString('hex');
  const enc = encrypt(secret);
  const enabled = parseBool(req.body.enabled, true) ? 1 : 0;
  req.db.run('UPDATE pm_projects SET webhook_secret_enc = ?, webhook_enabled = ? WHERE id = ?', [enc, enabled, req.pmProject.id]);
  saveDatabase();
  res.json({ success: true, data: { secret, webhook_url: `/projects/webhook/${req.pmProject.id}`, enabled: Boolean(enabled) } });
});

// 运行时托管控制
router.get('/projects/api/:id(\\d+)/runtime', isAuthenticated, requireProjectAccess, requireRole('viewer'), (req, res) => {
  res.json({ success: true, data: runtime.getRuntimeStatus(req.db, req.pmProject) });
});

router.put('/projects/api/:id(\\d+)/runtime', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), requireDeployPerm, (req, res) => {
  const cfg = runtime.getOrCreateRuntimeConfig(req.db, req.pmProject.id);
  const b = req.body || {};
  const rtType = ['auto', 'node', 'static', 'custom'].includes(b.runtime_type) ? b.runtime_type : cfg.runtime_type;
  let startCmd = cfg.start_command || '';
  if (b.start_command !== undefined) {
    startCmd = String(b.start_command || '').trim();
    if (startCmd) {
      if (req.session.user.role !== 'super_admin') {
        return res.status(403).json({ success: false, error: '自定义受控启动命令仅超级管理员可配置' });
      }
      const check = runtime.validateControlledCommand(startCmd);
      if (!check.ok) return res.status(400).json({ success: false, error: check.error });
    }
  }
  const staticDir = b.static_dir !== undefined ? String(b.static_dir || '').trim().slice(0, 120) : cfg.static_dir;
  const autoStart = b.auto_start !== undefined ? (parseBool(b.auto_start, true) ? 1 : 0) : cfg.auto_start;
  const previewPublic = b.preview_public !== undefined ? (parseBool(b.preview_public, false) ? 1 : 0) : cfg.preview_public;
  const envScope = ['dev', 'staging', 'prod'].includes(b.env_scope) ? b.env_scope : cfg.env_scope;

  req.db.run(
    `UPDATE pm_runtime_configs SET runtime_type=?, start_command=?, static_dir=?, auto_start=?, preview_public=?, env_scope=?, updated_at=CURRENT_TIMESTAMP
     WHERE project_id=?`,
    [rtType, startCmd, staticDir, autoStart, previewPublic, envScope, req.pmProject.id]
  );
  saveDatabase();
  res.json({ success: true, data: runtime.getRuntimeStatus(req.db, req.pmProject) });
});

router.post('/projects/api/:id(\\d+)/runtime/start', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), requireDeployPerm, requireCodeExecutionPerm, asyncHandler(async (req, res) => {
  const cfg = runtime.getOrCreateRuntimeConfig(req.db, req.pmProject.id);
  const envMap = devops.getDecryptedEnvMap(req.db, req.pmProject.id, cfg.env_scope || 'prod');
  const result = await runtime.startProjectApp(req.db, req.pmProject, envMap);
  res.json({ success: result.ok, data: result, error: result.error });
}));

router.post('/projects/api/:id(\\d+)/runtime/stop', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), requireDeployPerm, asyncHandler(async (req, res) => {
  const result = await runtime.stopProjectApp(req.db, req.pmProject.id);
  res.json({ success: true, data: result });
}));

router.post('/projects/api/:id(\\d+)/runtime/restart', isAuthenticated, requireProjectAccess, doubleSubmitCookie, requireRole('maintainer'), requireDeployPerm, requireCodeExecutionPerm, asyncHandler(async (req, res) => {
  const cfg = runtime.getOrCreateRuntimeConfig(req.db, req.pmProject.id);
  const envMap = devops.getDecryptedEnvMap(req.db, req.pmProject.id, cfg.env_scope || 'prod');
  const result = await runtime.startProjectApp(req.db, req.pmProject, envMap);
  res.json({ success: result.ok, data: result, error: result.error });
}));

router.get('/projects/api/:id(\\d+)/runtime/logs/stream', isAuthenticated, requireProjectAccess, requireRole('viewer'), (req, res) => {
  runtime.subscribeRuntimeLogs(req.pmProject.id, res);
});

module.exports = router;
