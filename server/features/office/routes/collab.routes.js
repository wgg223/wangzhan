/**
 * 在线 Office 子路由：版本历史、批注任务、图表、实时协同与锁定
 */
const express = require('express');
const { parseBool } = require('../../../core/http/request-primitives');
const { isAuthenticated, hasFrontendPermission } = require('../../../core/security/auth');
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');
const { logActivity } = require('../../../core/infra/activity');
const { createNotification } = require('../../../core/infra/notify');
const docStore = require('../spreadsheet-doc-store');
const { getClientIp } = require('../../../core/utils/client-ip');
const { PRESENCE_TTL_MS, CHANGE_TTL_MS, KEEP_VERSIONS, loadDoc, persistDocEntry, schedulePersist, writeSnapshot, broadcast, docCache, presenceMap, changeQueues } = docStore;
const { MAX_CELLS_PER_BATCH, MAX_CELL_JSON, requireDocPerm } = require('./shared');
const router = express.Router();

// ============ 版本历史 ============

// 版本列表（不含 doc_data）
router.get('/api/spreadsheet/:id(\\d+)/versions', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), (req, res) => {
  const versions = queryAll(req.db,
    `SELECT id, version, change_desc, sheet_count, size_bytes, user_id, username, created_at
     FROM spreadsheet_versions WHERE spreadsheet_id = ? ORDER BY version DESC LIMIT ${KEEP_VERSIONS}`,
    [req.spreadsheet.id]
  );
  res.json({ success: true, data: { versions, currentVersion: req.spreadsheet.doc_version || 0 } });
});

// 手动快照
router.post('/api/spreadsheet/:id(\\d+)/versions', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(3), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  const entry = loadDoc(db, sheetId);
  const version = writeSnapshot(db, sheetId, entry, req.body.changeDesc || '手动保存版本', req.session.user.id, req.session.user.username);
  saveDatabase(db);
  logActivity(db, {
    user_id: req.session.user.id, username: req.session.user.username,
    action: 'create', target_type: 'spreadsheet_version', target_id: sheetId,
    target_title: req.spreadsheet.name, detail: `创建版本 v${version}`, ip: getClientIp(req)
  });
  res.json({ success: true, data: { version } });
});

// 获取某版本文档
router.get('/api/spreadsheet/:id(\\d+)/versions/:version(\\d+)', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), (req, res) => {
  const v = queryOne(req.db, 'SELECT version, doc_data, change_desc, sheet_count, user_id, username, created_at FROM spreadsheet_versions WHERE spreadsheet_id = ? AND version = ?', [req.spreadsheet.id, parseInt(req.params.version, 10)]);
  if (!v || !v.doc_data) return res.status(404).json({ success: false, error: '版本不存在' });
  let versionDoc;
  try {
    versionDoc = JSON.parse(v.doc_data);
  } catch (parseErr) {
    return res.status(500).json({ success: false, error: '版本快照数据已损坏' });
  }
  // 旧版本快照里的 resources 可能是字符串，直接喂给 Univer 会崩
  if ((req.spreadsheet.doc_type || 'spreadsheet') !== 'presentation') docStore.normalizeDocResources(versionDoc);
  res.json({
    success: true,
    data: {
      version: v.version,
      doc: versionDoc,
      changeDesc: v.change_desc,
      username: v.username,
      createdAt: v.created_at
    }
  });
});

// 恢复到某版本
router.post('/api/spreadsheet/:id(\\d+)/versions/:version(\\d+)/restore', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(3), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  if (req.spreadsheet.is_locked === 1) {
    return res.status(403).json({ success: false, error: '表格已锁定，无法恢复' });
  }
  const v = queryOne(db, 'SELECT version, doc_data FROM spreadsheet_versions WHERE spreadsheet_id = ? AND version = ?', [sheetId, parseInt(req.params.version, 10)]);
  if (!v || !v.doc_data) return res.status(404).json({ success: false, error: '版本不存在' });
  try {
    const doc = JSON.parse(v.doc_data);
    if ((req.spreadsheet.doc_type || 'spreadsheet') !== 'presentation') docStore.normalizeDocResources(doc);
    const entry = loadDoc(db, sheetId);
    entry.doc = doc;
    entry.version += 1;
    entry.dirty = false;
    persistDocEntry(db, sheetId, entry);
    writeSnapshot(db, sheetId, entry, `恢复到 v${v.version}`, req.session.user.id, req.session.user.username);
    saveDatabase(db);
    broadcast(sheetId, 'docReload', req.session.user.id, req.session.user.username, { version: entry.version });
    logActivity(db, {
      user_id: req.session.user.id, username: req.session.user.username,
      action: 'update', target_type: 'spreadsheet', target_id: sheetId,
      target_title: req.spreadsheet.name, detail: `恢复到版本 v${v.version}`, ip: getClientIp(req)
    });
    res.json({ success: true, data: { version: entry.version } });
  } catch (e) {
    return res.status(500).json({ success: false, error: '版本数据损坏，无法恢复' });
  }
});

// ============ 批注（评论 / @提及 / 任务指派） ============

// 批注列表（含回复，前端按 parent_id 分组）
router.get('/api/spreadsheet/:id(\\d+)/comments', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), (req, res) => {
  const comments = queryAll(req.db,
    `SELECT c.*, u.username AS author_name, a.username AS assignee_name
     FROM spreadsheet_comments c
     LEFT JOIN users u ON c.user_id = u.id
     LEFT JOIN users a ON c.assigned_to = a.id
     WHERE c.spreadsheet_id = ?
     ORDER BY c.id DESC LIMIT 500`,
    [req.spreadsheet.id]
  );
  const rows = comments.map(c => ({
    id: c.id, sheetId: c.sheet_id, row: c.row, col: c.col, parentId: c.parent_id,
    userId: c.user_id, username: c.author_name || c.username, content: c.content,
    mentions: safeParseJson(c.mentions, []), assignedTo: c.assigned_to, assigneeName: c.assignee_name,
    taskStatus: c.task_status, resolved: c.resolved === 1,
    createdAt: c.created_at, updatedAt: c.updated_at
  }));
  res.json({ success: true, data: { comments: rows } });
});

function safeParseJson(text, fallback) {
  try { return JSON.parse(text); } catch (e) { return fallback; }
}

// 添加批注 / 回复（可 @提及、指派任务）
router.post('/api/spreadsheet/:id(\\d+)/comments', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(2), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  const content = String(req.body.content || '').trim();
  if (!content) return res.status(400).json({ success: false, error: '评论内容不能为空' });
  if (content.length > 2000) return res.status(400).json({ success: false, error: '评论内容不能超过2000字符' });

  const univerSheetId = String(req.body.sheetId || '').slice(0, 50);
  const row = parseInt(req.body.row, 10);
  const col = parseInt(req.body.col, 10);
  const parentId = req.body.parentId ? parseInt(req.body.parentId, 10) : null;
  if (isNaN(row) || isNaN(col) || row < 0 || col < 0) {
    return res.status(400).json({ success: false, error: '单元格坐标无效' });
  }
  if (parentId) {
    const parent = queryOne(db, 'SELECT id FROM spreadsheet_comments WHERE id = ? AND spreadsheet_id = ?', [parentId, sheetId]);
    if (!parent) return res.status(404).json({ success: false, error: '被回复的评论不存在' });
  }

  // @提及：前端传 userId 数组（已校验存在），后端再核对一次
  let mentions = [];
  if (Array.isArray(req.body.mentions)) {
    mentions = req.body.mentions.map(Number).filter(n => !isNaN(n) && queryOne(db, 'SELECT id FROM users WHERE id = ?', [n]));
  }
  // 任务指派
  let assignedTo = null;
  if (req.body.assignedTo) {
    const uid = parseInt(req.body.assignedTo, 10);
    if (isNaN(uid) || !queryOne(db, 'SELECT id FROM users WHERE id = ?', [uid])) {
      return res.status(400).json({ success: false, error: '被指派用户不存在' });
    }
    assignedTo = uid;
  }

  const result = db.run(
    'INSERT INTO spreadsheet_comments (spreadsheet_id, sheet_id, row, col, parent_id, user_id, username, content, mentions, assigned_to, task_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [sheetId, univerSheetId, row, col, parentId, req.session.user.id, req.session.user.username, content,
      JSON.stringify(mentions), assignedTo, assignedTo ? 'open' : 'none']
  );
  saveDatabase(db);

  // 通知被提及用户与被指派人
  const notifyIds = new Set(mentions);
  if (assignedTo) notifyIds.add(assignedTo);
  notifyIds.delete(req.session.user.id);
  notifyIds.forEach(uid => {
    createNotification(db, {
      userId: uid,
      type: 'spreadsheet_comment',
      title: assignedTo === uid ? '表格任务指派' : '表格评论提及',
      content: `${req.session.user.username} 在表格「${req.spreadsheet.name}」中${assignedTo === uid ? '指派任务给您' : '@提及您'}：${content.slice(0, 100)}`,
      fromUserId: req.session.user.id,
      targetType: 'spreadsheet',
      targetId: String(sheetId)
    });
  });

  broadcast(sheetId, 'comments', req.session.user.id, req.session.user.username, { commentId: result.lastInsertRowid });
  res.json({ success: true, data: { id: result.lastInsertRowid } });
});

// 更新批注（内容 / 解决状态 / 任务状态 / 指派人）
router.put('/api/spreadsheet/:id(\\d+)/comments/:commentId(\\d+)', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), (req, res) => {
  const db = req.db;
  const comment = queryOne(db, 'SELECT * FROM spreadsheet_comments WHERE id = ? AND spreadsheet_id = ?', [parseInt(req.params.commentId, 10), req.spreadsheet.id]);
  if (!comment) return res.status(404).json({ success: false, error: '评论不存在' });

  const uid = req.session.user.id;
  const isAuthor = comment.user_id === uid;
  const isAssignee = comment.assigned_to === uid;
  const isAdminLevel = req.docPermLevel >= 4;

  const updates = [];
  const params = [];
  if (req.body.content !== undefined) {
    if (!isAuthor && !isAdminLevel) return res.status(403).json({ success: false, error: '只能编辑自己的评论' });
    const content = String(req.body.content).trim().slice(0, 2000);
    if (!content) return res.status(400).json({ success: false, error: '评论内容不能为空' });
    updates.push('content = ?'); params.push(content);
  }
  if (req.body.resolved !== undefined) {
    if (!isAuthor && !isAssignee && !isAdminLevel && req.docPermLevel < 2) {
      return res.status(403).json({ success: false, error: '没有权限操作' });
    }
    updates.push('resolved = ?'); params.push(req.body.resolved ? 1 : 0);
  }
  if (req.body.taskStatus !== undefined) {
    if (!isAssignee && !isAdminLevel && !isAuthor) {
      return res.status(403).json({ success: false, error: '只有被指派人或管理员可更新任务状态' });
    }
    const status = String(req.body.taskStatus);
    if (!['open', 'done', 'none'].includes(status)) {
      return res.status(400).json({ success: false, error: '无效的任务状态' });
    }
    updates.push('task_status = ?'); params.push(status);
  }
  if (req.body.assignedTo !== undefined) {
    if (!isAuthor && !isAdminLevel) return res.status(403).json({ success: false, error: '没有权限变更指派人' });
    if (req.body.assignedTo === null || req.body.assignedTo === '') {
      updates.push('assigned_to = NULL'); updates.push("task_status = 'none'");
    } else {
      const newAssignee = parseInt(req.body.assignedTo, 10);
      if (isNaN(newAssignee) || !queryOne(db, 'SELECT id FROM users WHERE id = ?', [newAssignee])) {
        return res.status(400).json({ success: false, error: '被指派用户不存在' });
      }
      updates.push('assigned_to = ?'); params.push(newAssignee);
      if (!updates.some(u => u.startsWith('task_status'))) { updates.push("task_status = 'open'"); }
      // 新指派通知
      if (newAssignee !== uid) {
        createNotification(db, {
          userId: newAssignee, type: 'spreadsheet_comment', title: '表格任务指派',
          content: `${req.session.user.username} 在表格「${req.spreadsheet.name}」中指派任务给您`,
          fromUserId: uid, targetType: 'spreadsheet', targetId: String(req.spreadsheet.id)
        });
      }
    }
  }
  if (!updates.length) return res.status(400).json({ success: false, error: '没有要更新的字段' });
  updates.push('updated_at = CURRENT_TIMESTAMP');
  params.push(comment.id);
  db.run('UPDATE spreadsheet_comments SET ' + updates.join(', ') + ' WHERE id = ?', params);
  saveDatabase(db);
  broadcast(req.spreadsheet.id, 'comments', uid, req.session.user.username, { commentId: comment.id });
  res.json({ success: true });
});

// 删除批注（连同回复）
router.delete('/api/spreadsheet/:id(\\d+)/comments/:commentId(\\d+)', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), (req, res) => {
  const db = req.db;
  const commentId = parseInt(req.params.commentId, 10);
  const comment = queryOne(db, 'SELECT * FROM spreadsheet_comments WHERE id = ? AND spreadsheet_id = ?', [commentId, req.spreadsheet.id]);
  if (!comment) return res.status(404).json({ success: false, error: '评论不存在' });
  if (comment.user_id !== req.session.user.id && req.docPermLevel < 4) {
    return res.status(403).json({ success: false, error: '只能删除自己的评论' });
  }
  db.run('DELETE FROM spreadsheet_comments WHERE id = ? OR parent_id = ?', [commentId, commentId]);
  saveDatabase(db);
  broadcast(req.spreadsheet.id, 'comments', req.session.user.id, req.session.user.username, { commentId, deleted: true });
  res.json({ success: true });
});

// 我的待办任务（跨表格）
router.get('/api/spreadsheet/my-tasks', isAuthenticated, hasFrontendPermission('spreadsheet.access'), (req, res) => {
  const tasks = queryAll(req.db,
    `SELECT c.id, c.spreadsheet_id, c.sheet_id, c.row, c.col, c.content, c.task_status, c.resolved, c.created_at,
            s.name AS spreadsheet_name, u.username AS author_name
     FROM spreadsheet_comments c
     JOIN spreadsheets s ON c.spreadsheet_id = s.id AND s.status = 'active'
     LEFT JOIN users u ON c.user_id = u.id
     WHERE c.assigned_to = ? AND c.task_status = 'open' AND c.resolved = 0
     ORDER BY c.id DESC LIMIT 200`,
    [req.session.user.id]
  );
  res.json({ success: true, data: { tasks } });
});

// ============ 图表 ============

function validateChartConfig(config) {
  if (!config || typeof config !== 'object') return '图表配置必须是对象';
  const json = JSON.stringify(config);
  if (json.length > 64 * 1024) return '图表配置过大';
  return null;
}

router.get('/api/spreadsheet/:id(\\d+)/charts', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), (req, res) => {
  const charts = queryAll(req.db,
    'SELECT id, sheet_id, name, chart_type, config, anchor, created_by, created_at, updated_at FROM spreadsheet_charts WHERE spreadsheet_id = ? ORDER BY id ASC',
    [req.spreadsheet.id]
  );
  const chartsData = charts.map(c => ({
    ...c,
    config: safeParseJson(c.config, {}),
    anchor: safeParseJson(c.anchor, {})
  }));
  res.json({ success: true, data: { charts: chartsData } });
});

router.post('/api/spreadsheet/:id(\\d+)/charts', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(3), (req, res) => {
  const db = req.db;
  const chartType = String(req.body.chartType || '').trim();
  const CHART_TYPES = ['bar', 'line', 'pie', 'scatter', 'area', 'radar', 'combo'];
  if (!CHART_TYPES.includes(chartType)) {
    return res.status(400).json({ success: false, error: '无效的图表类型' });
  }
  const configErr = validateChartConfig(req.body.config);
  if (configErr) return res.status(400).json({ success: false, error: configErr });
  const anchor = req.body.anchor && typeof req.body.anchor === 'object' ? req.body.anchor : {};
  const result = db.run(
    'INSERT INTO spreadsheet_charts (spreadsheet_id, sheet_id, name, chart_type, config, anchor, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [req.spreadsheet.id, String(req.body.sheetId || '').slice(0, 50), String(req.body.name || '').trim().slice(0, 100),
      chartType, JSON.stringify(req.body.config), JSON.stringify(anchor), req.session.user.id]
  );
  saveDatabase(db);
  broadcast(req.spreadsheet.id, 'charts', req.session.user.id, req.session.user.username, { chartId: result.lastInsertRowid });
  res.json({ success: true, data: { id: result.lastInsertRowid } });
});

router.put('/api/spreadsheet/:id(\\d+)/charts/:chartId(\\d+)', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(3), (req, res) => {
  const db = req.db;
  const chartId = parseInt(req.params.chartId, 10);
  const chart = queryOne(db, 'SELECT id FROM spreadsheet_charts WHERE id = ? AND spreadsheet_id = ?', [chartId, req.spreadsheet.id]);
  if (!chart) return res.status(404).json({ success: false, error: '图表不存在' });
  const updates = [];
  const params = [];
  if (req.body.name !== undefined) { updates.push('name = ?'); params.push(String(req.body.name).trim().slice(0, 100)); }
  if (req.body.chartType !== undefined) { updates.push('chart_type = ?'); params.push(String(req.body.chartType)); }
  if (req.body.config !== undefined) {
    const configErr = validateChartConfig(req.body.config);
    if (configErr) return res.status(400).json({ success: false, error: configErr });
    updates.push('config = ?'); params.push(JSON.stringify(req.body.config));
  }
  if (req.body.anchor !== undefined) {
    updates.push('anchor = ?'); params.push(JSON.stringify(req.body.anchor && typeof req.body.anchor === 'object' ? req.body.anchor : {}));
  }
  if (!updates.length) return res.status(400).json({ success: false, error: '没有要更新的字段' });
  updates.push('updated_at = CURRENT_TIMESTAMP');
  params.push(chartId);
  db.run('UPDATE spreadsheet_charts SET ' + updates.join(', ') + ' WHERE id = ?', params);
  saveDatabase(db);
  broadcast(req.spreadsheet.id, 'charts', req.session.user.id, req.session.user.username, { chartId });
  res.json({ success: true });
});

router.delete('/api/spreadsheet/:id(\\d+)/charts/:chartId(\\d+)', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(3), (req, res) => {
  const db = req.db;
  const chartId = parseInt(req.params.chartId, 10);
  const chart = queryOne(db, 'SELECT id FROM spreadsheet_charts WHERE id = ? AND spreadsheet_id = ?', [chartId, req.spreadsheet.id]);
  if (!chart) return res.status(404).json({ success: false, error: '图表不存在' });
  db.run('DELETE FROM spreadsheet_charts WHERE id = ?', [chartId]);
  saveDatabase(db);
  broadcast(req.spreadsheet.id, 'charts', req.session.user.id, req.session.user.username, { chartId, deleted: true });
  res.json({ success: true });
});

// ============ 实时协同 ============

// 上报光标/选区/编辑状态
router.post('/api/spreadsheet/:id(\\d+)/presence', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), (req, res) => {
  const sheetId = req.spreadsheet.id;
  const uid = req.session.user.id;
  if (!presenceMap.has(sheetId)) presenceMap.set(sheetId, new Map());
  const userMap = presenceMap.get(sheetId);
  const range = req.body.range || {};
  userMap.set(uid, {
    username: req.session.user.username || '用户',
    sheetId: String(req.body.sheetId || '').slice(0, 50),
    row: parseInt(range.row, 10) || 0,
    col: parseInt(range.col, 10) || 0,
    endRow: parseInt(range.endRow, 10) || parseInt(range.row, 10) || 0,
    endCol: parseInt(range.endCol, 10) || parseInt(range.col, 10) || 0,
    mode: ['cursor', 'select', 'edit'].includes(req.body.mode) ? req.body.mode : 'cursor',
    ts: Date.now()
  });
  res.json({ success: true });
});

// 获取在线用户（含光标/选区）
router.get('/api/spreadsheet/:id(\\d+)/presence', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), (req, res) => {
  const sheetId = req.spreadsheet.id;
  const userMap = presenceMap.get(sheetId);
  const now = Date.now();
  const users = [];
  if (userMap) {
    userMap.forEach((info, uid) => {
      if (now - info.ts > PRESENCE_TTL_MS) return;
      if (uid === req.session.user.id) return;
      users.push({
        userId: uid,
        username: info.username,
        sheetId: info.sheetId,
        range: { row: info.row, col: info.col, endRow: info.endRow, endCol: info.endCol },
        mode: info.mode
      });
    });
  }
  const entry = docCache.get(sheetId);
  res.json({ success: true, data: { users, docVersion: entry ? entry.version : (req.spreadsheet.doc_version || 0) } });
});

/**
 * 提交单元格值变更批次（实时协同主通道）
 * body: { sheetId: 'sheet-1', cells: [{ r, c, cell: ICellData|null }] }
 * 仅用于纯值/公式变更；结构性变更（样式/行列/合并/sheet）请走 PUT /doc 全量保存
 */
router.post('/api/spreadsheet/:id(\\d+)/changes', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(3), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  if (req.spreadsheet.is_locked === 1) {
    return res.status(403).json({ success: false, error: '表格已锁定，无法编辑' });
  }
  const univerSheetId = String(req.body.sheetId || '');
  const cells = req.body.cells;
  if (!Array.isArray(cells) || cells.length === 0) {
    return res.status(400).json({ success: false, error: '变更内容无效' });
  }
  if (cells.length > MAX_CELLS_PER_BATCH) {
    return res.status(400).json({ success: false, error: `单次变更不能超过 ${MAX_CELLS_PER_BATCH} 个单元格` });
  }

  const entry = loadDoc(db, sheetId);
  const sheet = entry.doc.sheets[univerSheetId];
  if (!sheet) return res.status(400).json({ success: false, error: '工作表不存在' });

  // 校验 + 应用
  const applied = [];
  const editRows = [];
  for (const op of cells) {
    const r = parseInt(op.r, 10);
    const c = parseInt(op.c, 10);
    if (isNaN(r) || isNaN(c) || r < 0 || c < 0 || r >= 200000 || c >= 10000) {
      return res.status(400).json({ success: false, error: '单元格坐标无效' });
    }
    let cell = op.cell === undefined ? undefined : op.cell;
    if (cell === null) { cell = null; } else if (cell && typeof cell === 'object') {
      const json = JSON.stringify(cell);
      if (json.length > MAX_CELL_JSON) {
        return res.status(400).json({ success: false, error: '单元格数据过大' });
      }
    } else if (cell !== undefined) {
      return res.status(400).json({ success: false, error: '单元格数据类型无效' });
    }
    const cellData = sheet.cellData;
    if (!cellData[r]) cellData[r] = {};
    const oldValue = cellData[r][c] || null;
    if (cell === null) delete cellData[r][c];
    else if (cell !== undefined) cellData[r][c] = cell;
    applied.push({ r, c, cell: cell === undefined ? null : cell });
    if (editRows.length < 200) {
      editRows.push([sheetId, univerSheetId, r, c, req.session.user.id, req.session.user.username,
        oldValue ? JSON.stringify(oldValue).slice(0, 500) : null,
        cell === null || cell === undefined ? null : JSON.stringify(cell).slice(0, 500)]);
    }
  }

  entry.dirty = true;
  schedulePersist(sheetId);
  // 记录单元格级编辑历史（审计用）
  editRows.forEach(row => {
    db.run('INSERT INTO spreadsheet_cell_edits (spreadsheet_id, sheet_index, row, col, user_id, username, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', row);
  });
  const seq = broadcast(sheetId, 'cells', req.session.user.id, req.session.user.username, { sheetId: univerSheetId, cells: applied });
  res.json({ success: true, data: { seq } });
});

// 拉取增量变更（基于 seq 序号）
router.get('/api/spreadsheet/:id(\\d+)/changes', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), (req, res) => {
  const sheetId = req.spreadsheet.id;
  const since = parseInt(req.query.since, 10) || 0;
  const queue = changeQueues.get(sheetId) || [];
  const now = Date.now();
  const changes = queue
    .filter(ch => ch.seq > since && ch.ts > now - CHANGE_TTL_MS && ch.userId !== req.session.user.id)
    .map(ch => ({ seq: ch.seq, kind: ch.kind, username: ch.username, ts: ch.ts, payload: ch.payload }));
  const maxSeq = queue.length > 0 ? queue[queue.length - 1].seq : since;
  const entry = docCache.get(sheetId);
  res.json({
    success: true,
    data: {
      since: maxSeq,
      changes,
      docVersion: entry ? entry.version : (req.spreadsheet.doc_version || 0)
    }
  });
});

// ============ 表格锁定 ============

router.get('/api/spreadsheet/:id(\\d+)/lock', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), (req, res) => {
  res.json({ success: true, data: { locked: req.spreadsheet.is_locked === 1, lockedBy: req.spreadsheet.locked_by } });
});

router.post('/api/spreadsheet/:id(\\d+)/lock', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(4), (req, res) => {
  const db = req.db;
  const locked = parseBool(req.body.locked, false) ? 1 : 0;
  db.run('UPDATE spreadsheets SET is_locked = ?, locked_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [locked, locked ? req.session.user.id : null, req.spreadsheet.id]);
  saveDatabase(db);
  broadcast(req.spreadsheet.id, 'docReload', req.session.user.id, req.session.user.username, { locked });
  logActivity(db, {
    user_id: req.session.user.id, username: req.session.user.username,
    action: locked ? 'lock' : 'unlock', target_type: 'spreadsheet', target_id: req.spreadsheet.id,
    target_title: req.spreadsheet.name, detail: locked ? '锁定在线表格' : '解锁在线表格', ip: getClientIp(req)
  });
  res.json({ success: true, data: { locked: locked === 1 } });
});

// 公开只读开关：开启后所有登录用户至少拥有只读查看权限（等级 1，内容保护与水印仍生效）
router.get('/api/spreadsheet/:id(\\d+)/public-read', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(4), (req, res) => {
  res.json({ success: true, data: { enabled: req.spreadsheet.is_public_read === 1 } });
});
router.post('/api/spreadsheet/:id(\\d+)/public-read', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(4), (req, res) => {
  const db = req.db;
  const enabled = parseBool(req.body.enabled, false) ? 1 : 0;
  db.run('UPDATE spreadsheets SET is_public_read = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [enabled, req.spreadsheet.id]);
  saveDatabase(db);
  // 通知在线编辑端刷新（元数据 + 权限态变化）
  broadcast(req.spreadsheet.id, 'docReload', req.session.user.id, req.session.user.username, { meta: true, publicRead: enabled === 1 });
  logActivity(db, {
    user_id: req.session.user.id, username: req.session.user.username,
    action: 'perm_public', target_type: 'spreadsheet', target_id: req.spreadsheet.id,
    target_title: req.spreadsheet.name,
    detail: enabled ? '开启公开只读：所有登录用户可查看' : '关闭公开只读：恢复私有模型（仅授权用户可访问）',
    ip: getClientIp(req)
  });
  res.json({ success: true, data: { enabled: enabled === 1 } });
});


module.exports = router;
