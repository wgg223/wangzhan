/**
 * 协作项目管理核心领域服务
 * 覆盖：项目 CRUD、项目级 RBAC、自定义工作流列、里程碑/迭代/燃尽图、任务 CRUD/拖拽/批量、
 *       Checklist 子任务、DFS 前置依赖环检测、@提及评论、跨模块联动、公开分享与导出。
 */
const crypto = require('crypto');
const { queryAll, queryOne, saveDatabase } = require('../../core/db/database');
const { hasPermKey, getUserPermKeys } = require('../../core/security/auth');
const { createNotification } = require('../../core/infra/notify');
const { parseIntSafe, parseFloatSafe, parseBool, validateIdList, sanitizeStringArray } = require('../../core/http/request-primitives');
const { recordActivity, onTaskChecklistUpdated, onTaskStatusChanged } = require('./automation.service');

const ROLE_LEVEL = {
  viewer: 1,
  member: 2,
  maintainer: 3,
  owner: 4
};

const PRIORITY_SET = new Set(['P0', 'P1', 'P2', 'P3']);
const COL_CATEGORIES = new Set(['backlog', 'todo', 'in_progress', 'review', 'done', 'cancelled']);

function safeJson(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

function isGlobalProjectAdmin(db, user) {
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  try {
    const keys = getUserPermKeys(db, user.id);
    return hasPermKey(keys, 'projects.manage');
  } catch (e) {
    return false;
  }
}

function getProjectRole(db, projectId, user) {
  if (!user) return null;
  if (isGlobalProjectAdmin(db, user)) return 'owner';
  const mem = queryOne(db, 'SELECT role FROM pm_members WHERE project_id = ? AND user_id = ?', [projectId, user.id]);
  if (mem && ROLE_LEVEL[mem.role]) return mem.role;
  const proj = queryOne(db, 'SELECT owner_id, visibility FROM pm_projects WHERE id = ?', [projectId]);
  if (!proj) return null;
  if (Number(proj.owner_id) === Number(user.id)) return 'owner';
  if (proj.visibility === 'public') return 'viewer';
  return null;
}

function canProjectRole(db, projectId, user, minRole = 'viewer') {
  const actual = getProjectRole(db, projectId, user);
  if (!actual) return false;
  return (ROLE_LEVEL[actual] || 0) >= (ROLE_LEVEL[minRole] || 1);
}

function normalizeProjectKey(raw, fallbackName = '') {
  let s = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (!s || !/^[A-Z]/.test(s)) {
    const ascii = String(fallbackName || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    s = ascii ? ('P' + ascii) : ('PRJ' + Math.floor(100 + Math.random() * 900));
  }
  return s.slice(0, 16);
}

function ensureUniqueProjectKey(db, baseKey) {
  let key = baseKey;
  let suffix = 1;
  while (queryOne(db, 'SELECT id FROM pm_projects WHERE project_key = ?', [key])) {
    key = `${baseKey.slice(0, 12)}-${suffix++}`;
  }
  return key;
}

function listAccessibleProjects(db, user) {
  let projects;
  if (isGlobalProjectAdmin(db, user)) {
    projects = queryAll(db, 'SELECT * FROM pm_projects ORDER BY updated_at DESC, id DESC');
  } else {
    projects = queryAll(
      db,
      `SELECT DISTINCT p.*
         FROM pm_projects p
         LEFT JOIN pm_members m ON m.project_id = p.id AND m.user_id = ?
        WHERE p.owner_id = ? OR m.user_id = ? OR p.visibility = 'public'
        ORDER BY p.updated_at DESC, p.id DESC`,
      [user.id, user.id, user.id]
    );
  }
  return projects.map(p => enrichProjectSummary(db, p, user));
}

function enrichProjectSummary(db, p, user) {
  const taskStats = queryOne(
    db,
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN c.category = 'done' THEN 1 ELSE 0 END) AS done,
            SUM(CASE WHEN t.due_date != '' AND t.due_date < date('now') AND c.category NOT IN ('done','cancelled') THEN 1 ELSE 0 END) AS overdue
       FROM pm_tasks t
       JOIN pm_columns c ON c.id = t.column_id
      WHERE t.project_id = ?`,
    [p.id]
  ) || { total: 0, done: 0, overdue: 0 };
  const memberCount = (queryOne(db, 'SELECT COUNT(*) AS c FROM pm_members WHERE project_id = ?', [p.id]) || {}).c || 0;
  const rt = queryOne(db, 'SELECT runtime_type, port, status, preview_public FROM pm_runtime_configs WHERE project_id = ?', [p.id]);
  let showcase = null;
  try {
    showcase = queryOne(
      db,
      'SELECT id, project_id, showcase_title, showcase_summary, demo_url, approval_status, submitted_by, submitted_at, reviewed_by, reviewed_at, review_note, sort_order, updated_at FROM pm_project_showcases WHERE project_id = ?',
      [p.id]
    );
  } catch (e) {
    showcase = null;
  }
  const total = Number(taskStats.total || 0);
  const done = Number(taskStats.done || 0);
  return {
    id: p.id,
    project_key: p.project_key,
    name: p.name,
    description: p.description || '',
    icon: p.icon || '🚀',
    color: p.color || '#2563eb',
    status: p.status || 'active',
    visibility: p.visibility || 'private',
    linked_system_project_id: p.linked_system_project_id || '',
    github_url: p.github_url || '',
    default_branch: p.default_branch || 'main',
    build_preset: p.build_preset || 'none',
    webhook_enabled: Boolean(p.webhook_enabled),
    share_token: p.share_enabled ? (p.share_token || '') : '',
    share_enabled: Boolean(p.share_enabled),
    owner_id: p.owner_id,
    role: getProjectRole(db, p.id, user),
    member_count: memberCount,
    task_total: total,
    task_done: done,
    task_overdue: Number(taskStats.overdue || 0),
    progress: total > 0 ? Math.round((done / total) * 100) : 0,
    runtime: rt || { runtime_type: 'auto', port: 0, status: 'stopped', preview_public: 0 },
    showcase: showcase || null,
    created_at: p.created_at,
    updated_at: p.updated_at
  };
}

function createProject(db, user, payload = {}) {
  const name = String(payload.name || '').trim().slice(0, 80);
  if (!name) throw Object.assign(new Error('项目名称不能为空'), { status: 400 });

  const projectKey = ensureUniqueProjectKey(db, normalizeProjectKey(payload.project_key, name));
  const description = String(payload.description || '').trim().slice(0, 1000);
  const icon = String(payload.icon || '🚀').trim().slice(0, 10) || '🚀';
  const color = /^#[0-9a-fA-F]{3,8}$/.test(String(payload.color || '')) ? String(payload.color) : '#2563eb';
  const visibility = payload.visibility === 'public' ? 'public' : 'private';
  const linkedSysId = String(payload.linked_system_project_id || '').trim().slice(0, 64);
  const githubUrl = String(payload.github_url || '').trim().slice(0, 300);
  const defaultBranch = String(payload.default_branch || 'main').trim().slice(0, 80) || 'main';
  const buildPreset = ['none', 'npm-ci', 'npm-build', 'npm-test'].includes(payload.build_preset) ? payload.build_preset : 'none';

  const res = db.run(
    `INSERT INTO pm_projects (
      project_key, name, description, icon, color, visibility, linked_system_project_id,
      github_url, default_branch, build_preset, owner_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [projectKey, name, description, icon, color, visibility, linkedSysId, githubUrl, defaultBranch, buildPreset, user.id]
  );
  const projectId = Number(res.lastInsertRowid);

  db.run('INSERT OR IGNORE INTO pm_members (project_id, user_id, role) VALUES (?, ?, ?)', [projectId, user.id, 'owner']);

  // Seed default 5 workflow columns
  const defaultCols = [
    ['backlog', '待规划', 'backlog', '#94a3b8', 0, 1],
    ['todo', '待处理', 'todo', '#3b82f6', 0, 2],
    ['in_progress', '进行中', 'in_progress', '#f59e0b', 5, 3],
    ['review', '评审中', 'review', '#8b5cf6', 0, 4],
    ['done', '已完成', 'done', '#10b981', 0, 5]
  ];
  for (const [colKey, colName, cat, colColor, wip, sort] of defaultCols) {
    db.run(
      'INSERT INTO pm_columns (project_id, col_key, name, category, color, wip_limit, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [projectId, colKey, colName, cat, colColor, wip, sort]
    );
  }

  // Default automation rule: all subtasks done -> move to done
  db.run(
    `INSERT INTO pm_automation_rules (project_id, name, trigger_type, trigger_config_json, action_type, action_config_json, enabled)
     VALUES (?, ?, 'all_subtasks_done', '{}', 'move_column', ?, 1)`,
    [projectId, '子任务全部完成自动移至已完成', JSON.stringify({ category: 'done' })]
  );

  // Default runtime hosting config
  db.run(
    'INSERT OR IGNORE INTO pm_runtime_configs (project_id, runtime_type, auto_start, preview_public, env_scope, status) VALUES (?, ?, 1, 0, ?, ?)',
    [projectId, 'auto', 'prod', 'stopped']
  );

  recordActivity(db, projectId, null, user.id, 'project_created', { name, projectKey });
  saveDatabase();
  const created = queryOne(db, 'SELECT * FROM pm_projects WHERE id = ?', [projectId]);
  return enrichProjectSummary(db, created, user);
}

function getWorkspaceBundle(db, projectId, user) {
  const proj = queryOne(db, 'SELECT * FROM pm_projects WHERE id = ?', [projectId]);
  if (!proj) return null;

  const columns = queryAll(db, 'SELECT * FROM pm_columns WHERE project_id = ? ORDER BY sort_order ASC, id ASC', [projectId]);
  const milestones = queryAll(db, 'SELECT * FROM pm_milestones WHERE project_id = ? ORDER BY due_date ASC, id ASC', [projectId]);
  const sprints = queryAll(db, 'SELECT * FROM pm_sprints WHERE project_id = ? ORDER BY start_date DESC, id DESC', [projectId]);
  const members = queryAll(
    db,
    `SELECT m.id, m.user_id, m.role, m.joined_at, u.username, u.nickname, u.avatar
       FROM pm_members m
       JOIN users u ON u.id = m.user_id
      WHERE m.project_id = ?
      ORDER BY m.id ASC`,
    [projectId]
  );
  const rawTasks = queryAll(db, 'SELECT * FROM pm_tasks WHERE project_id = ? ORDER BY position ASC, id ASC', [projectId]);
  const assigneeRows = queryAll(
    db,
    `SELECT ta.task_id, ta.user_id, u.username, u.nickname, u.avatar
       FROM pm_task_assignees ta
       JOIN pm_tasks t ON t.id = ta.task_id
       JOIN users u ON u.id = ta.user_id
      WHERE t.project_id = ?`,
    [projectId]
  );
  const depRows = queryAll(
    db,
    `SELECT d.task_id, d.depends_on_task_id, dt.issue_key, dt.title, dt.completed_at
       FROM pm_task_dependencies d
       JOIN pm_tasks t ON t.id = d.task_id
       JOIN pm_tasks dt ON dt.id = d.depends_on_task_id
      WHERE t.project_id = ?`,
    [projectId]
  );
  const commentCounts = queryAll(
    db,
    `SELECT c.task_id, COUNT(*) AS cnt
       FROM pm_task_comments c
       JOIN pm_tasks t ON t.id = c.task_id
      WHERE t.project_id = ?
      GROUP BY c.task_id`,
    [projectId]
  );

  const assigneesByTask = new Map();
  for (const r of assigneeRows) {
    if (!assigneesByTask.has(r.task_id)) assigneesByTask.set(r.task_id, []);
    assigneesByTask.get(r.task_id).push({ user_id: r.user_id, username: r.username, nickname: r.nickname || r.username, avatar: r.avatar || '' });
  }
  const depsByTask = new Map();
  for (const r of depRows) {
    if (!depsByTask.has(r.task_id)) depsByTask.set(r.task_id, []);
    depsByTask.get(r.task_id).push({ id: r.depends_on_task_id, issue_key: r.issue_key, title: r.title, done: Boolean(r.completed_at) });
  }
  const cmtMap = new Map(commentCounts.map(r => [r.task_id, Number(r.cnt || 0)]));

  const tasks = rawTasks.map(t => ({
    ...t,
    labels: safeJson(t.labels_json, []),
    checklist: safeJson(t.checklist_json, []),
    assignees: assigneesByTask.get(t.id) || [],
    dependencies: depsByTask.get(t.id) || [],
    comment_count: cmtMap.get(t.id) || 0
  }));

  const links = queryAll(db, 'SELECT * FROM pm_links WHERE project_id = ? ORDER BY id DESC', [projectId])
    .map(l => ({ ...l, meta: safeJson(l.meta_json, {}) }));
  const rules = queryAll(db, 'SELECT * FROM pm_automation_rules WHERE project_id = ? ORDER BY id ASC', [projectId])
    .map(r => ({
      ...r,
      trigger_config: safeJson(r.trigger_config_json, {}),
      action_config: safeJson(r.action_config_json, {}),
      enabled: Boolean(r.enabled)
    }));
  const activities = queryAll(
    db,
    `SELECT a.*, u.username, u.nickname
       FROM pm_activities a
       LEFT JOIN users u ON u.id = a.user_id
      WHERE a.project_id = ?
      ORDER BY a.id DESC
      LIMIT 60`,
    [projectId]
  ).map(a => ({ ...a, detail: safeJson(a.detail_json, {}) }));

  return {
    project: enrichProjectSummary(db, proj, user),
    columns,
    milestones,
    sprints,
    members,
    tasks,
    links,
    rules,
    activities
  };
}

function createTask(db, projectId, user, payload = {}) {
  const title = String(payload.title || '').trim().slice(0, 200);
  if (!title) throw Object.assign(new Error('任务标题不能为空'), { status: 400 });

  const proj = queryOne(db, 'SELECT id, project_key FROM pm_projects WHERE id = ?', [projectId]);
  if (!proj) throw Object.assign(new Error('项目不存在'), { status: 404 });

  let columnId = parseIntSafe(payload.column_id, 0, 0);
  let col = columnId ? queryOne(db, 'SELECT * FROM pm_columns WHERE id = ? AND project_id = ?', [columnId, projectId]) : null;
  if (!col) {
    col = queryOne(db, "SELECT * FROM pm_columns WHERE project_id = ? AND category = 'todo' ORDER BY sort_order ASC LIMIT 1", [projectId])
      || queryOne(db, 'SELECT * FROM pm_columns WHERE project_id = ? ORDER BY sort_order ASC LIMIT 1', [projectId]);
  }
  if (!col) throw Object.assign(new Error('项目缺少状态列'), { status: 400 });

  const maxRow = queryOne(db, 'SELECT MAX(issue_num) AS maxNum FROM pm_tasks WHERE project_id = ?', [projectId]);
  const issueNum = Number((maxRow && maxRow.maxNum) || 0) + 1;
  const issueKey = `${proj.project_key}-${issueNum}`;

  const priority = PRIORITY_SET.has(payload.priority) ? payload.priority : 'P2';
  const description = String(payload.description || '').slice(0, 10000);
  const milestoneId = parseIntSafe(payload.milestone_id, 0, 0) || null;
  const sprintId = parseIntSafe(payload.sprint_id, 0, 0) || null;
  const estimateHours = parseFloatSafe(payload.estimate_hours, 0, 0, 9999);
  const spentHours = parseFloatSafe(payload.spent_hours, 0, 0, 9999);
  const startDate = String(payload.start_date || '').trim().slice(0, 20);
  const dueDate = String(payload.due_date || '').trim().slice(0, 20);
  const labels = sanitizeStringArray(payload.labels || [], { max: 20, maxLen: 32 });
  const checklist = normalizeChecklist(payload.checklist || []);
  const posRow = queryOne(db, 'SELECT MAX(position) AS maxPos FROM pm_tasks WHERE project_id = ? AND column_id = ?', [projectId, col.id]);
  const position = Number((posRow && posRow.maxPos) || 0) + 100;
  const completedAt = col.category === 'done' ? new Date().toISOString().replace('T', ' ').slice(0, 19) : null;

  const res = db.run(
    `INSERT INTO pm_tasks (
      project_id, issue_num, issue_key, title, description, column_id, priority,
      milestone_id, sprint_id, estimate_hours, spent_hours, start_date, due_date,
      position, labels_json, checklist_json, created_by, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [projectId, issueNum, issueKey, title, description, col.id, priority,
      milestoneId, sprintId, estimateHours, spentHours, startDate, dueDate,
      position, JSON.stringify(labels), JSON.stringify(checklist), user.id, completedAt]
  );
  const taskId = Number(res.lastInsertRowid);

  if (Array.isArray(payload.assignee_ids)) {
    for (const uid of validateIdList(payload.assignee_ids)) {
      db.run('INSERT OR IGNORE INTO pm_task_assignees (task_id, user_id) VALUES (?, ?)', [taskId, uid]);
    }
  }
  db.run('UPDATE pm_projects SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [projectId]);
  recordActivity(db, projectId, taskId, user.id, 'task_created', { issueKey, title });
  saveDatabase();
  return queryOne(db, 'SELECT * FROM pm_tasks WHERE id = ?', [taskId]);
}

function normalizeChecklist(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 100).map((item, idx) => ({
    id: String((item && item.id) || `sub_${idx}_${Date.now().toString(36)}`).slice(0, 40),
    text: String((item && (item.text || item.title)) || '').trim().slice(0, 200),
    done: Boolean(item && item.done)
  })).filter(it => it.text);
}

function updateTask(db, projectId, taskId, user, payload = {}) {
  const existing = queryOne(db, 'SELECT * FROM pm_tasks WHERE id = ? AND project_id = ?', [taskId, projectId]);
  if (!existing) throw Object.assign(new Error('任务不存在'), { status: 404 });

  const oldCol = queryOne(db, 'SELECT * FROM pm_columns WHERE id = ?', [existing.column_id]);
  const title = payload.title !== undefined ? String(payload.title).trim().slice(0, 200) : existing.title;
  if (!title) throw Object.assign(new Error('任务标题不能为空'), { status: 400 });

  const description = payload.description !== undefined ? String(payload.description).slice(0, 10000) : existing.description;
  const priority = payload.priority !== undefined && PRIORITY_SET.has(payload.priority) ? payload.priority : existing.priority;
  const columnId = payload.column_id !== undefined ? parseIntSafe(payload.column_id, existing.column_id, 1) : existing.column_id;
  const newCol = queryOne(db, 'SELECT * FROM pm_columns WHERE id = ? AND project_id = ?', [columnId, projectId]) || oldCol;
  const milestoneId = payload.milestone_id !== undefined ? (parseIntSafe(payload.milestone_id, 0, 0) || null) : existing.milestone_id;
  const sprintId = payload.sprint_id !== undefined ? (parseIntSafe(payload.sprint_id, 0, 0) || null) : existing.sprint_id;
  const estimateHours = payload.estimate_hours !== undefined ? parseFloatSafe(payload.estimate_hours, existing.estimate_hours, 0, 9999) : existing.estimate_hours;
  const spentHours = payload.spent_hours !== undefined ? parseFloatSafe(payload.spent_hours, existing.spent_hours, 0, 9999) : existing.spent_hours;
  const startDate = payload.start_date !== undefined ? String(payload.start_date || '').trim().slice(0, 20) : existing.start_date;
  const dueDate = payload.due_date !== undefined ? String(payload.due_date || '').trim().slice(0, 20) : existing.due_date;
  const position = payload.position !== undefined ? parseIntSafe(payload.position, existing.position, 0) : existing.position;
  const labelsJson = payload.labels !== undefined ? JSON.stringify(sanitizeStringArray(payload.labels, { max: 20, maxLen: 32 })) : existing.labels_json;
  const checklistChanged = payload.checklist !== undefined;
  const checklistJson = checklistChanged ? JSON.stringify(normalizeChecklist(payload.checklist)) : existing.checklist_json;

  const completedAt = newCol && newCol.category === 'done'
    ? (existing.completed_at || new Date().toISOString().replace('T', ' ').slice(0, 19))
    : null;
  const resetDueNotified = dueDate !== existing.due_date ? null : existing.due_notified_at;

  db.run(
    `UPDATE pm_tasks SET title = ?, description = ?, column_id = ?, priority = ?,
      milestone_id = ?, sprint_id = ?, estimate_hours = ?, spent_hours = ?,
      start_date = ?, due_date = ?, position = ?, labels_json = ?, checklist_json = ?,
      completed_at = ?, due_notified_at = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND project_id = ?`,
    [title, description, newCol.id, priority, milestoneId, sprintId, estimateHours, spentHours,
      startDate, dueDate, position, labelsJson, checklistJson, completedAt, resetDueNotified, taskId, projectId]
  );

  if (Array.isArray(payload.assignee_ids)) {
    db.run('DELETE FROM pm_task_assignees WHERE task_id = ?', [taskId]);
    for (const uid of validateIdList(payload.assignee_ids)) {
      db.run('INSERT OR IGNORE INTO pm_task_assignees (task_id, user_id) VALUES (?, ?)', [taskId, uid]);
    }
  }

  db.run('UPDATE pm_projects SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [projectId]);
  recordActivity(db, projectId, taskId, user.id, 'task_updated', { issueKey: existing.issue_key, title });
  saveDatabase();

  let updated = queryOne(db, 'SELECT * FROM pm_tasks WHERE id = ?', [taskId]);
  if (oldCol && newCol && oldCol.id !== newCol.id) {
    onTaskStatusChanged(db, projectId, updated, oldCol, newCol, user);
  }
  if (checklistChanged) {
    const autoRes = onTaskChecklistUpdated(db, projectId, updated, user);
    if (autoRes && autoRes.triggered) {
      updated = queryOne(db, 'SELECT * FROM pm_tasks WHERE id = ?', [taskId]);
    }
  }
  return updated;
}

/**
 * DFS 检测前置依赖是否形成环（禁止 taskId 依赖自身或依赖链指回 taskId）
 */
function hasDependencyCycle(db, projectId, taskId, dependsOnId) {
  if (Number(taskId) === Number(dependsOnId)) return true;
  const edges = queryAll(
    db,
    `SELECT d.task_id, d.depends_on_task_id
       FROM pm_task_dependencies d
       JOIN pm_tasks t ON t.id = d.task_id
      WHERE t.project_id = ?`,
    [projectId]
  );
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.task_id)) adj.set(e.task_id, []);
    adj.get(e.task_id).push(e.depends_on_task_id);
  }
  // Check if dependsOnId can already reach taskId
  const stack = [Number(dependsOnId)];
  const visited = new Set();
  while (stack.length) {
    const cur = stack.pop();
    if (cur === Number(taskId)) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const nexts = adj.get(cur) || [];
    for (const nx of nexts) stack.push(Number(nx));
  }
  return false;
}

function addTaskDependency(db, projectId, taskId, dependsOnId, user) {
  const t1 = queryOne(db, 'SELECT id, issue_key FROM pm_tasks WHERE id = ? AND project_id = ?', [taskId, projectId]);
  const t2 = queryOne(db, 'SELECT id, issue_key FROM pm_tasks WHERE id = ? AND project_id = ?', [dependsOnId, projectId]);
  if (!t1 || !t2) throw Object.assign(new Error('任务不存在'), { status: 404 });
  if (hasDependencyCycle(db, projectId, taskId, dependsOnId)) {
    throw Object.assign(new Error('检测到循环依赖，无法建立 A→B→A 的前置关系'), { status: 400 });
  }
  db.run('INSERT OR IGNORE INTO pm_task_dependencies (task_id, depends_on_task_id) VALUES (?, ?)', [taskId, dependsOnId]);
  recordActivity(db, projectId, taskId, user.id, 'dependency_added', { issueKey: t1.issue_key, dependsOn: t2.issue_key });
  saveDatabase();
  return { task_id: taskId, depends_on_task_id: dependsOnId, issue_key: t2.issue_key };
}

function addTaskComment(db, projectId, taskId, user, rawContent) {
  const task = queryOne(db, 'SELECT * FROM pm_tasks WHERE id = ? AND project_id = ?', [taskId, projectId]);
  if (!task) throw Object.assign(new Error('任务不存在'), { status: 404 });
  const content = String(rawContent || '').trim().slice(0, 4000);
  if (!content) throw Object.assign(new Error('评论内容不能为空'), { status: 400 });

  // Extract @username mentions
  const mentionNames = Array.from(new Set((content.match(/@([\w\u4e00-\u9fa5-]{2,30})/g) || []).map(s => s.slice(1))));
  const mentionedUsers = [];
  for (const name of mentionNames) {
    const u = queryOne(db, 'SELECT id, username FROM users WHERE username = ?', [name]);
    if (u && u.id !== user.id) {
      mentionedUsers.push(u);
      try {
        createNotification(db, {
          userId: u.id,
          type: 'project_mention',
          title: `${user.username} 在 ${task.issue_key} 中提到了你`,
          content: content.slice(0, 120),
          fromUserId: user.id,
          targetType: 'project_task',
          targetId: `${projectId}:${taskId}`
        });
      } catch (e) { /* ignore */ }
    }
  }

  const res = db.run(
    'INSERT INTO pm_task_comments (task_id, user_id, content, mentions_json) VALUES (?, ?, ?, ?)',
    [taskId, user.id, content, JSON.stringify(mentionedUsers.map(u => u.username))]
  );
  recordActivity(db, projectId, taskId, user.id, 'comment_added', { issueKey: task.issue_key });
  saveDatabase();
  return queryOne(
    db,
    'SELECT c.*, u.username, u.nickname, u.avatar FROM pm_task_comments c JOIN users u ON u.id = c.user_id WHERE c.id = ?',
    [res.lastInsertRowid]
  );
}

function batchUpdateTasks(db, projectId, user, payload = {}) {
  const ids = validateIdList(payload.task_ids);
  if (!ids.length) throw Object.assign(new Error('请选择至少一个任务'), { status: 400 });
  const action = String(payload.action || '');
  let affected = 0;

  if (action === 'delete') {
    for (const tid of ids) {
      db.run('DELETE FROM pm_tasks WHERE id = ? AND project_id = ?', [tid, projectId]);
      affected++;
    }
  } else if (action === 'move_column') {
    const colId = parseIntSafe(payload.column_id, 0, 1);
    const col = queryOne(db, 'SELECT * FROM pm_columns WHERE id = ? AND project_id = ?', [colId, projectId]);
    if (!col) throw Object.assign(new Error('目标列不存在'), { status: 404 });
    const completedAt = col.category === 'done' ? new Date().toISOString().replace('T', ' ').slice(0, 19) : null;
    for (const tid of ids) {
      db.run('UPDATE pm_tasks SET column_id = ?, completed_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?',
        [col.id, completedAt, tid, projectId]);
      affected++;
    }
  } else if (action === 'set_priority') {
    if (!PRIORITY_SET.has(payload.priority)) throw Object.assign(new Error('无效优先级'), { status: 400 });
    for (const tid of ids) {
      db.run('UPDATE pm_tasks SET priority = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?',
        [payload.priority, tid, projectId]);
      affected++;
    }
  } else if (action === 'assign_sprint') {
    const sid = parseIntSafe(payload.sprint_id, 0, 0) || null;
    for (const tid of ids) {
      db.run('UPDATE pm_tasks SET sprint_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?',
        [sid, tid, projectId]);
      affected++;
    }
  } else {
    throw Object.assign(new Error('不支持的批量操作'), { status: 400 });
  }
  recordActivity(db, projectId, null, user.id, 'batch_' + action, { count: affected });
  saveDatabase();
  return { affected };
}

function getBurndownData(db, projectId, sprintId) {
  const sprint = sprintId
    ? queryOne(db, 'SELECT * FROM pm_sprints WHERE id = ? AND project_id = ?', [sprintId, projectId])
    : queryOne(db, "SELECT * FROM pm_sprints WHERE project_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1", [projectId]);
  const tasks = sprint
    ? queryAll(db, 'SELECT estimate_hours, completed_at, created_at FROM pm_tasks WHERE project_id = ? AND sprint_id = ?', [projectId, sprint.id])
    : queryAll(db, 'SELECT estimate_hours, completed_at, created_at FROM pm_tasks WHERE project_id = ?', [projectId]);

  const totalPoints = tasks.reduce((sum, t) => sum + (Number(t.estimate_hours) || 1), 0);
  const startStr = (sprint && sprint.start_date) || new Date(Date.now() - 13 * 86400000).toISOString().slice(0, 10);
  const endStr = (sprint && sprint.end_date) || new Date().toISOString().slice(0, 10);
  const startMs = Date.parse(startStr) || (Date.now() - 13 * 86400000);
  const endMs = Math.max(startMs + 86400000, Date.parse(endStr) || Date.now());
  const days = Math.min(31, Math.max(2, Math.round((endMs - startMs) / 86400000) + 1));

  const series = [];
  for (let i = 0; i < days; i++) {
    const dayDate = new Date(startMs + i * 86400000).toISOString().slice(0, 10);
    const ideal = Math.max(0, Number((totalPoints * (1 - i / (days - 1))).toFixed(2)));
    const donePoints = tasks
      .filter(t => t.completed_at && String(t.completed_at).slice(0, 10) <= dayDate)
      .reduce((sum, t) => sum + (Number(t.estimate_hours) || 1), 0);
    const remaining = Math.max(0, Number((totalPoints - donePoints).toFixed(2)));
    series.push({ date: dayDate, ideal, remaining });
  }
  return { sprint: sprint || null, totalPoints, series };
}

function csvCell(val) {
  const s = String(val === null || val === undefined ? '' : val);
  return `"${s.replace(/"/g, '""')}"`;
}

function exportProject(db, projectId, user, format = 'json') {
  const bundle = getWorkspaceBundle(db, projectId, user);
  if (!bundle) throw Object.assign(new Error('项目不存在'), { status: 404 });
  const colNameMap = new Map(bundle.columns.map(c => [c.id, c.name]));

  if (format === 'csv') {
    const header = ['编号', '标题', '状态', '优先级', '预估工时', '实际工时', '开始日期', '截止日期', '负责人', '标签'].map(csvCell).join(',');
    const rows = bundle.tasks.map(t => [
      t.issue_key, t.title, colNameMap.get(t.column_id) || '', t.priority,
      t.estimate_hours, t.spent_hours, t.start_date, t.due_date,
      t.assignees.map(a => a.nickname).join('/'), t.labels.join('/')
    ].map(csvCell).join(','));
    return {
      contentType: 'text/csv; charset=utf-8',
      filename: `${bundle.project.project_key}-tasks.csv`,
      body: '\uFEFF' + [header, ...rows].join('\n')
    };
  }
  if (format === 'markdown' || format === 'md') {
    const lines = [
      `# ${bundle.project.icon} ${bundle.project.name} (${bundle.project.project_key})`,
      '',
      `> ${bundle.project.description || '无描述'}`,
      `> 进度：${bundle.project.task_done} / ${bundle.project.task_total} (${bundle.project.progress}%)`,
      ''
    ];
    for (const col of bundle.columns) {
      const colTasks = bundle.tasks.filter(t => t.column_id === col.id);
      lines.push(`## ${col.name} (${colTasks.length})`);
      if (!colTasks.length) lines.push('- （暂无任务）');
      for (const t of colTasks) {
        const mark = col.category === 'done' ? 'x' : ' ';
        lines.push(`- [${mark}] **${t.issue_key}** [${t.priority}] ${t.title}${t.due_date ? `（截止：${t.due_date}）` : ''}`);
      }
      lines.push('');
    }
    return {
      contentType: 'text/markdown; charset=utf-8',
      filename: `${bundle.project.project_key}-report.md`,
      body: lines.join('\n')
    };
  }
  return {
    contentType: 'application/json; charset=utf-8',
    filename: `${bundle.project.project_key}-export.json`,
    body: JSON.stringify(bundle, null, 2)
  };
}

function toggleProjectShare(db, projectId, user, enabled) {
  const proj = queryOne(db, 'SELECT * FROM pm_projects WHERE id = ?', [projectId]);
  if (!proj) throw Object.assign(new Error('项目不存在'), { status: 404 });
  const enableFlag = parseBool(enabled, false) ? 1 : 0;
  let token = proj.share_token || '';
  if (enableFlag && !token) {
    token = 'pm_' + crypto.randomBytes(12).toString('hex');
  }
  db.run('UPDATE pm_projects SET share_token = ?, share_enabled = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [token, enableFlag, projectId]);
  recordActivity(db, projectId, null, user.id, enableFlag ? 'share_enabled' : 'share_disabled', {});
  saveDatabase();
  return { share_enabled: Boolean(enableFlag), share_token: enableFlag ? token : '', share_url: enableFlag ? `/share/${token}` : '' };
}

function getPublicSharedProject(db, token) {
  if (!token || typeof token !== 'string') return null;
  const proj = queryOne(db, 'SELECT id, project_key, name, description, icon, color, status, share_token, share_enabled, updated_at FROM pm_projects WHERE share_token = ? AND share_enabled = 1', [token]);
  if (!proj) return null;
  const columns = queryAll(db, 'SELECT id, col_key, name, category, color, sort_order FROM pm_columns WHERE project_id = ? ORDER BY sort_order ASC', [proj.id]);
  const milestones = queryAll(db, 'SELECT id, title, due_date, status FROM pm_milestones WHERE project_id = ? ORDER BY due_date ASC', [proj.id]);
  const tasks = queryAll(
    db,
    'SELECT id, issue_key, title, column_id, priority, milestone_id, start_date, due_date, labels_json, completed_at FROM pm_tasks WHERE project_id = ? ORDER BY position ASC, id ASC',
    [proj.id]
  ).map(t => ({ ...t, labels: safeJson(t.labels_json, []) }));
  const doneColIds = new Set(columns.filter(c => c.category === 'done').map(c => c.id));
  const doneCount = tasks.filter(t => doneColIds.has(t.column_id)).length;
  return {
    project: {
      ...proj,
      task_total: tasks.length,
      task_done: doneCount,
      progress: tasks.length ? Math.round((doneCount / tasks.length) * 100) : 0
    },
    columns,
    milestones,
    tasks
  };
}

function addProjectLink(db, projectId, user, payload = {}) {
  const linkType = ['office_doc', 'ai_chat', 'github_pr', 'github_commit', 'url'].includes(payload.link_type) ? payload.link_type : 'url';
  let targetId = String(payload.target_id || '').trim().slice(0, 80);
  let title = String(payload.title || '').trim().slice(0, 150);
  let url = String(payload.url || '').trim().slice(0, 400);

  if (linkType === 'office_doc') {
    const doc = queryOne(db, 'SELECT id, name, doc_type FROM spreadsheets WHERE id = ?', [parseIntSafe(targetId, 0, 1)]);
    if (!doc) throw Object.assign(new Error('关联的在线文档/表格不存在'), { status: 404 });
    targetId = String(doc.id);
    if (!title) title = doc.name;
    url = `/spreadsheet/${doc.id}`;
  } else if (linkType === 'ai_chat') {
    const conv = queryOne(db, 'SELECT id, title, user_id FROM ai_conversations WHERE id = ?', [parseIntSafe(targetId, 0, 1)]);
    if (!conv || (conv.user_id !== user.id && !isGlobalProjectAdmin(db, user))) {
      throw Object.assign(new Error('关联的 AI 会话不存在或无权访问'), { status: 404 });
    }
    targetId = String(conv.id);
    if (!title) title = conv.title || `AI 会话 #${conv.id}`;
    url = `/ai-chat?conv=${conv.id}`;
  } else {
    if (!/^https?:\/\//i.test(url)) throw Object.assign(new Error('链接必须以 http:// 或 https:// 开头'), { status: 400 });
    if (!title) title = url;
  }

  const res = db.run(
    'INSERT INTO pm_links (project_id, task_id, link_type, target_id, title, url, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [projectId, parseIntSafe(payload.task_id, 0, 0) || null, linkType, targetId, title, url, user.id]
  );
  recordActivity(db, projectId, parseIntSafe(payload.task_id, 0, 0) || null, user.id, 'link_added', { linkType, title });
  saveDatabase();
  return queryOne(db, 'SELECT * FROM pm_links WHERE id = ?', [res.lastInsertRowid]);
}

function validateDemoUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s || s.length > 400 || /[\r\n\t\0]/.test(s)) return '';
  if (/^https?:\/\/[a-zA-Z0-9][^\s]*$/i.test(s)) return s;
  if (/^\/projects\/app\/[A-Za-z0-9_-]+(?:\/[^\s]*)?$/.test(s)) return s;
  return '';
}

function completeProjectAndSubmitShowcase(db, projectId, user, payload = {}) {
  const proj = queryOne(db, 'SELECT * FROM pm_projects WHERE id = ?', [projectId]);
  if (!proj) throw Object.assign(new Error('项目不存在'), { status: 404 });

  const rt = queryOne(db, 'SELECT status, port, runtime_type FROM pm_runtime_configs WHERE project_id = ?', [projectId]);
  let demoUrl = '';
  if (payload.demo_url !== undefined && String(payload.demo_url).trim() !== '') {
    demoUrl = validateDemoUrl(payload.demo_url);
    if (!demoUrl) {
      throw Object.assign(new Error('体验地址仅支持 http(s):// 网址或站内预览路径 /projects/app/<Key>/'), { status: 400 });
    }
  } else if (rt && (rt.status === 'running' || Number(rt.port) > 0 || proj.github_url)) {
    demoUrl = `/projects/app/${proj.project_key}/`;
  } else if (proj.github_url) {
    demoUrl = validateDemoUrl(proj.github_url);
  }
  if (!demoUrl) {
    throw Object.assign(new Error('请填写可访问的项目体验网址（如 https://... 或 /projects/app/' + proj.project_key + '/）'), { status: 400 });
  }

  const title = String(payload.showcase_title || proj.name || '').trim().slice(0, 80) || proj.name;
  const summary = String(payload.showcase_summary !== undefined ? payload.showcase_summary : (proj.description || '')).trim().slice(0, 400);

  db.run("UPDATE pm_projects SET status = 'completed', updated_at = CURRENT_TIMESTAMP WHERE id = ?", [projectId]);
  db.run(
    `INSERT INTO pm_project_showcases (
      project_id, showcase_title, showcase_summary, demo_url, approval_status,
      submitted_by, submitted_at, reviewed_by, reviewed_at, review_note, updated_at
    ) VALUES (?, ?, ?, ?, 'pending', ?, CURRENT_TIMESTAMP, NULL, NULL, '', CURRENT_TIMESTAMP)
    ON CONFLICT(project_id) DO UPDATE SET
      showcase_title = excluded.showcase_title,
      showcase_summary = excluded.showcase_summary,
      demo_url = excluded.demo_url,
      approval_status = 'pending',
      submitted_by = excluded.submitted_by,
      submitted_at = CURRENT_TIMESTAMP,
      reviewed_by = NULL,
      reviewed_at = NULL,
      review_note = '',
      updated_at = CURRENT_TIMESTAMP`,
    [projectId, title, summary, demoUrl, user.id]
  );

  recordActivity(db, projectId, null, user.id, 'project_completed', { title, demoUrl });

  // 通知所有超级管理员审核上线首页展示
  const admins = queryAll(db, "SELECT id FROM users WHERE role = 'super_admin'");
  for (const adm of admins) {
    if (Number(adm.id) === Number(user.id)) continue;
    try {
      createNotification(db, {
        userId: adm.id,
        type: 'project_showcase',
        title: `项目完工待审批：${title}`,
        content: `协作项目「${proj.name}」（${proj.project_key}）已申请完工展示至网站首页，体验地址：${demoUrl}`,
        fromUserId: user.id,
        targetType: 'project_showcase',
        targetId: String(projectId)
      });
    } catch (e) { /* ignore single notification error */ }
  }

  saveDatabase();
  const updated = queryOne(db, 'SELECT * FROM pm_projects WHERE id = ?', [projectId]);
  return enrichProjectSummary(db, updated, user);
}

function reopenProject(db, projectId, user) {
  const proj = queryOne(db, 'SELECT * FROM pm_projects WHERE id = ?', [projectId]);
  if (!proj) throw Object.assign(new Error('项目不存在'), { status: 404 });
  db.run("UPDATE pm_projects SET status = 'active', updated_at = CURRENT_TIMESTAMP WHERE id = ?", [projectId]);
  db.run('DELETE FROM pm_project_showcases WHERE project_id = ?', [projectId]);
  recordActivity(db, projectId, null, user.id, 'project_reopened', {});
  saveDatabase();
  const updated = queryOne(db, 'SELECT * FROM pm_projects WHERE id = ?', [projectId]);
  return enrichProjectSummary(db, updated, user);
}

function reviewProjectShowcase(db, projectId, reviewer, payload = {}) {
  const proj = queryOne(db, 'SELECT * FROM pm_projects WHERE id = ?', [projectId]);
  if (!proj) throw Object.assign(new Error('项目不存在'), { status: 404 });
  const showcase = queryOne(db, 'SELECT * FROM pm_project_showcases WHERE project_id = ?', [projectId]);
  if (!showcase) throw Object.assign(new Error('该项目尚未提交完工展示审批'), { status: 404 });

  const action = String(payload.action || '').trim();
  const note = String(payload.review_note || '').trim().slice(0, 300);
  if (!['approve', 'reject', 'offline'].includes(action)) {
    throw Object.assign(new Error('无效审批操作'), { status: 400 });
  }

  const nextStatus = action === 'approve' ? 'approved' : 'rejected';
  db.run(
    `UPDATE pm_project_showcases
        SET approval_status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP, review_note = ?, updated_at = CURRENT_TIMESTAMP
      WHERE project_id = ?`,
    [nextStatus, reviewer.id, note, projectId]
  );

  // 审核通过且为站内托管预览地址时，自动开启免登录公开预览便于首页访客直接体验
  if (action === 'approve' && String(showcase.demo_url || '').startsWith('/projects/app/')) {
    db.run(
      'INSERT OR IGNORE INTO pm_runtime_configs (project_id, runtime_type, auto_start, preview_public, env_scope, status) VALUES (?, ?, 1, 1, ?, ?)',
      [projectId, 'auto', 'prod', 'stopped']
    );
    db.run('UPDATE pm_runtime_configs SET preview_public = 1, updated_at = CURRENT_TIMESTAMP WHERE project_id = ?', [projectId]);
  }

  const recipients = new Set([Number(proj.owner_id), Number(showcase.submitted_by)].filter(n => Number.isInteger(n) && n > 0));
  recipients.delete(Number(reviewer.id));
  const labelMap = { approve: '已通过并展示于网站首页', reject: '审批未通过（已驳回）', offline: '已从首页下架' };
  for (const uid of recipients) {
    try {
      createNotification(db, {
        userId: uid,
        type: 'project_showcase',
        title: `项目展示审批结果：${showcase.showcase_title}`,
        content: `您的完工项目「${proj.name}」${labelMap[action]}${note ? '，备注：' + note : ''}`,
        fromUserId: reviewer.id,
        targetType: 'project_showcase',
        targetId: String(projectId)
      });
    } catch (e) { /* ignore */ }
  }

  recordActivity(db, projectId, null, reviewer.id, 'showcase_' + action, { note });
  saveDatabase();
  const updated = queryOne(db, 'SELECT * FROM pm_projects WHERE id = ?', [projectId]);
  return enrichProjectSummary(db, updated, reviewer);
}

function listApprovedShowcases(db) {
  return queryAll(
    db,
    `SELECT s.id, s.project_id, s.showcase_title, s.showcase_summary, s.demo_url, s.reviewed_at, s.sort_order,
            p.project_key, p.name, p.icon, p.color, p.updated_at,
            r.status AS runtime_status, r.port AS runtime_port
       FROM pm_project_showcases s
       JOIN pm_projects p ON p.id = s.project_id
       LEFT JOIN pm_runtime_configs r ON r.project_id = p.id
      WHERE s.approval_status = 'approved' AND p.status = 'completed'
      ORDER BY s.sort_order ASC, s.reviewed_at DESC, s.id DESC`
  );
}

function deleteProject(db, projectId, actor) {
  const proj = queryOne(db, 'SELECT id, project_key, name FROM pm_projects WHERE id = ?', [projectId]);
  if (!proj) throw Object.assign(new Error('项目不存在'), { status: 404 });
  // 显式清理可能未开启外键级联的 SQLite 旧连接子表
  db.run('DELETE FROM pm_project_showcases WHERE project_id = ?', [projectId]);
  db.run('DELETE FROM pm_task_assignees WHERE task_id IN (SELECT id FROM pm_tasks WHERE project_id = ?)', [projectId]);
  db.run('DELETE FROM pm_task_dependencies WHERE task_id IN (SELECT id FROM pm_tasks WHERE project_id = ?)', [projectId]);
  db.run('DELETE FROM pm_task_comments WHERE task_id IN (SELECT id FROM pm_tasks WHERE project_id = ?)', [projectId]);
  db.run('DELETE FROM pm_tasks WHERE project_id = ?', [projectId]);
  db.run('DELETE FROM pm_columns WHERE project_id = ?', [projectId]);
  db.run('DELETE FROM pm_milestones WHERE project_id = ?', [projectId]);
  db.run('DELETE FROM pm_sprints WHERE project_id = ?', [projectId]);
  db.run('DELETE FROM pm_members WHERE project_id = ?', [projectId]);
  db.run('DELETE FROM pm_links WHERE project_id = ?', [projectId]);
  db.run('DELETE FROM pm_automation_rules WHERE project_id = ?', [projectId]);
  db.run('DELETE FROM pm_activities WHERE project_id = ?', [projectId]);
  db.run('DELETE FROM pm_env_vars WHERE project_id = ?', [projectId]);
  db.run('DELETE FROM pm_deployments WHERE project_id = ?', [projectId]);
  db.run('DELETE FROM pm_runtime_configs WHERE project_id = ?', [projectId]);
  db.run('DELETE FROM pm_projects WHERE id = ?', [projectId]);
  saveDatabase();
  return { deleted: true, id: proj.id, project_key: proj.project_key, name: proj.name, deletedBy: actor ? actor.id : null };
}

module.exports = {
  ROLE_LEVEL,
  COL_CATEGORIES,
  PRIORITY_SET,
  isGlobalProjectAdmin,
  getProjectRole,
  canProjectRole,
  listAccessibleProjects,
  enrichProjectSummary,
  createProject,
  getWorkspaceBundle,
  createTask,
  updateTask,
  hasDependencyCycle,
  addTaskDependency,
  addTaskComment,
  batchUpdateTasks,
  getBurndownData,
  exportProject,
  toggleProjectShare,
  getPublicSharedProject,
  addProjectLink,
  validateDemoUrl,
  completeProjectAndSubmitShowcase,
  reopenProject,
  reviewProjectShowcase,
  listApprovedShowcases,
  deleteProject
};
