/**
 * 项目管理自动化规则引擎与定时到期提醒服务
 */
const { queryAll, queryOne, saveDatabase } = require('../../core/db/database');
const { createNotification, sendEmailsToUsers } = require('../../core/infra/notify');

function parseJson(raw, fallback = {}) {
  if (!raw) return fallback;
  try {
    const val = JSON.parse(raw);
    return val && typeof val === 'object' ? val : fallback;
  } catch (e) {
    return fallback;
  }
}

function recordActivity(db, projectId, taskId, userId, action, detail = {}) {
  try {
    db.run(
      'INSERT INTO pm_activities (project_id, task_id, user_id, action, detail_json) VALUES (?, ?, ?, ?, ?)',
      [projectId, taskId || null, userId || null, String(action), JSON.stringify(detail)]
    );
  } catch (e) {
    // 审计日志失败不阻断主流程
  }
}

function getTaskRecipientIds(db, projectId, taskId) {
  const ids = new Set();
  const assignees = queryAll(db, 'SELECT user_id FROM pm_task_assignees WHERE task_id = ?', [taskId]);
  assignees.forEach(a => ids.add(Number(a.user_id)));
  const proj = queryOne(db, 'SELECT owner_id FROM pm_projects WHERE id = ?', [projectId]);
  if (proj && proj.owner_id) ids.add(Number(proj.owner_id));
  return Array.from(ids).filter(id => Number.isInteger(id) && id > 0);
}

/**
 * 子任务 Checklist 更新后触发自动化规则（如全部勾选自动流转至已完成列）
 */
function onTaskChecklistUpdated(db, projectId, task, actor) {
  const checklist = parseJson(task.checklist_json, []);
  if (!Array.isArray(checklist) || checklist.length === 0) return { triggered: false };
  const allDone = checklist.every(item => Boolean(item && item.done));
  if (!allDone) return { triggered: false };

  const rules = queryAll(
    db,
    "SELECT * FROM pm_automation_rules WHERE project_id = ? AND trigger_type = 'all_subtasks_done' AND enabled = 1",
    [projectId]
  );
  if (!rules.length) return { triggered: false };

  let movedToCol = null;
  for (const rule of rules) {
    if (rule.action_type === 'move_column') {
      const cfg = parseJson(rule.action_config_json, {});
      let targetCol = null;
      if (cfg.column_id) {
        targetCol = queryOne(db, 'SELECT * FROM pm_columns WHERE id = ? AND project_id = ?', [parseInt(cfg.column_id, 10), projectId]);
      }
      if (!targetCol) {
        const cat = cfg.category || 'done';
        targetCol = queryOne(
          db,
          'SELECT * FROM pm_columns WHERE project_id = ? AND category = ? ORDER BY sort_order ASC LIMIT 1',
          [projectId, cat]
        );
      }
      if (targetCol && targetCol.id !== task.column_id) {
        const isDone = targetCol.category === 'done';
        db.run(
          `UPDATE pm_tasks SET column_id = ?, completed_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
          [targetCol.id, isDone ? new Date().toISOString().replace('T', ' ').slice(0, 19) : null, task.id]
        );
        recordActivity(db, projectId, task.id, actor ? actor.id : null, 'automation_moved', {
          rule: rule.name,
          fromColumnId: task.column_id,
          toColumnId: targetCol.id,
          toColumnName: targetCol.name
        });
        movedToCol = targetCol;
      }
    }
  }
  if (movedToCol) saveDatabase();
  return { triggered: Boolean(movedToCol), movedToCol };
}

/**
 * 任务状态变更通知规则
 */
function onTaskStatusChanged(db, projectId, task, fromCol, toCol, actor) {
  if (!toCol || (fromCol && fromCol.id === toCol.id)) return;
  const rules = queryAll(
    db,
    "SELECT * FROM pm_automation_rules WHERE project_id = ? AND trigger_type = 'status_changed' AND enabled = 1",
    [projectId]
  );
  if (!rules.length) return;

  const recipients = getTaskRecipientIds(db, projectId, task.id)
    .filter(uid => !actor || uid !== Number(actor.id));
  if (!recipients.length) return;

  for (const uid of recipients) {
    try {
      createNotification(db, {
        userId: uid,
        type: 'project',
        title: `任务状态更新：${task.issue_key}`,
        content: `「${task.title}」已由「${fromCol ? fromCol.name : '未知'}」移至「${toCol.name}」`,
        fromUserId: actor ? actor.id : null,
        targetType: 'project_task',
        targetId: `${projectId}:${task.id}`
      });
    } catch (e) { /* ignore single notification error */ }
  }
}

/**
 * 定时巡检：24 小时内到期或已逾期且未通知的任务 → 站内信 + 邮件提醒
 */
function sweepDueTasks(db) {
  if (!db) return { notified: 0 };
  const now = new Date();
  const soon = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const soonDate = soon.toISOString().slice(0, 10);

  const tasks = queryAll(
    db,
    `SELECT t.*, p.name AS project_name, c.category AS col_category
       FROM pm_tasks t
       JOIN pm_projects p ON p.id = t.project_id
       JOIN pm_columns c ON c.id = t.column_id
      WHERE t.due_date IS NOT NULL AND t.due_date != ''
        AND t.due_date <= ?
        AND t.completed_at IS NULL
        AND t.due_notified_at IS NULL
        AND c.category NOT IN ('done', 'cancelled')
      LIMIT 100`,
    [soonDate]
  );

  let notified = 0;
  for (const task of tasks) {
    const recipients = getTaskRecipientIds(db, task.project_id, task.id);
    if (!recipients.length) continue;
    const isOverdue = task.due_date < now.toISOString().slice(0, 10);
    const title = isOverdue ? `任务已逾期：${task.issue_key}` : `任务即将到期：${task.issue_key}`;
    const content = `项目「${task.project_name}」中的任务「${task.title}」截止日期为 ${task.due_date}，请及时处理。`;

    for (const uid of recipients) {
      try {
        createNotification(db, {
          userId: uid,
          type: 'project_due',
          title,
          content,
          fromUserId: null,
          targetType: 'project_task',
          targetId: `${task.project_id}:${task.id}`
        });
      } catch (e) { /* ignore */ }
    }
    try {
      sendEmailsToUsers(db, recipients, {
        subject: title,
        title,
        content,
        details: [
          { label: '所属项目', value: task.project_name },
          { label: '任务编号', value: task.issue_key },
          { label: '截止日期', value: task.due_date }
        ],
        actionPath: `/projects/${task.project_id}`,
        actionText: '打开项目工作台'
      });
    } catch (e) { /* SMTP 未配置时静默跳过 */ }

    db.run('UPDATE pm_tasks SET due_notified_at = CURRENT_TIMESTAMP WHERE id = ?', [task.id]);
    notified++;
  }
  if (notified > 0) saveDatabase();
  return { notified };
}

module.exports = {
  recordActivity,
  onTaskChecklistUpdated,
  onTaskStatusChanged,
  sweepDueTasks
};
