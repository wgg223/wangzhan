/**
 * 在线 Office 子路由：文档级权限管理、AI 智能功能与公开分享链接
 */
const express = require('express');
const crypto = require('crypto');
const { isAuthenticated, hasFrontendPermission } = require('../../../core/security/auth');
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');
const { logActivity } = require('../../../core/infra/activity');
const { createNotification, sendEmailsToUsers } = require('../../../core/infra/notify');
const { resolveModel, callChatCompletion } = require('../../ai-chat/services/provider');
const { getClientIp } = require('../../../core/utils/client-ip');
const { loadDoc } = require('../spreadsheet-doc-store');
const { PERM_LEVEL, PERM_TYPES, PERM_NAMES, docTypeName, canManageSpreadsheet, getDocPermLevel, requireDocPerm, loadSheetForRequest } = require('./shared');
const router = express.Router();

// ============ 文档级权限管理 ============

// 我的权限（无权限用户也可查询，返回等级 0 与待审批申请状态）
router.get('/api/spreadsheet/:id(\\d+)/permission/my', isAuthenticated, hasFrontendPermission('spreadsheet.access'), loadSheetForRequest, (req, res) => {
  const pending = queryOne(req.db,
    'SELECT perm_type, status, created_at FROM spreadsheet_permission_applications WHERE spreadsheet_id = ? AND user_id = ? AND status = ? ORDER BY id DESC LIMIT 1',
    [req.spreadsheet.id, req.session.user.id, 'pending']);
  res.json({
    success: true,
    data: {
      permLevel: req.docPermLevel,
      isAdmin: req.docPermLevel >= 4,
      canEdit: req.docPermLevel >= 3,
      canComment: req.docPermLevel >= 2,
      pendingApp: pending || null
    }
  });
});

// 申请权限（无权限用户可申请 view 只读访问；管理员/创建者审批）
router.post('/api/spreadsheet/:id(\\d+)/permission/apply', isAuthenticated, hasFrontendPermission('spreadsheet.access'), loadSheetForRequest, (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  const userId = req.session.user.id;
  const { perm_type, reason } = req.body;
  if (!perm_type || !PERM_TYPES.includes(perm_type)) {
    return res.status(400).json({ success: false, error: '无效的权限类型' });
  }
  // 已有同级或更高权限则无需申请
  const level = getDocPermLevel(req, sheetId, req.spreadsheet);
  if (level >= (PERM_LEVEL[perm_type] || 1)) {
    return res.status(400).json({ success: false, error: '您已拥有该权限' });
  }
  const existing = queryOne(db,
    'SELECT id FROM spreadsheet_permission_applications WHERE spreadsheet_id = ? AND user_id = ? AND perm_type = ? AND status = ?',
    [sheetId, userId, perm_type, 'pending']
  );
  if (existing) {
    return res.status(400).json({ success: false, error: '已有待处理的申请，请等待审批' });
  }
  db.run('INSERT INTO spreadsheet_permission_applications (spreadsheet_id, user_id, perm_type, reason) VALUES (?, ?, ?, ?)',
    [sheetId, userId, perm_type, String(reason || '').slice(0, 500)]);
  saveDatabase(db);
  // 审计：记录权限申请
  logActivity(db, {
    user_id: userId, username: req.session.user.username,
    action: 'perm_apply', target_type: 'spreadsheet', target_id: sheetId,
    target_title: req.spreadsheet.name,
    detail: `申请${PERM_NAMES[perm_type]}权限${reason ? '：' + String(reason).slice(0, 100) : ''}`, ip: getClientIp(req)
  });

  // 通知管理员与创建者
  const admins = queryAll(db, `
    SELECT DISTINCT u.id FROM users u
    WHERE u.role IN ('super_admin', 'admin')
    OR u.id IN (SELECT user_id FROM user_permissions WHERE perm_key IN ('spreadsheet.manage', 'spreadsheet.*'))
    OR u.id = ?
  `, [req.spreadsheet.created_by]);
  admins.forEach(admin => {
    createNotification(db, {
      userId: admin.id, type: 'permission_apply', title: '在线Office权限申请',
      content: `${req.session.user.username} 申请${docTypeName(req.spreadsheet.doc_type)}「${req.spreadsheet.name}」的${PERM_NAMES[perm_type]}权限${reason ? '：' + String(reason).slice(0, 100) : ''}`,
      fromUserId: userId, targetType: 'spreadsheet', targetId: String(sheetId)
    });
  });

  // 邮件通知：仅发给有绑定邮箱的管理员/创建者，未绑定的自动跳过
  if (admins.length > 0) {
    sendEmailsToUsers(db, admins.map(admin => admin.id), {
      subject: '在线Office权限申请待审批',
      title: '在线Office权限申请',
      content: `${req.session.user.username} 申请${docTypeName(req.spreadsheet.doc_type)}「${req.spreadsheet.name}」的${PERM_NAMES[perm_type]}权限`,
      details: [
        { label: '申请人', value: req.session.user.username },
        { label: '文档类型', value: docTypeName(req.spreadsheet.doc_type) },
        { label: '文档名称', value: req.spreadsheet.name },
        { label: '申请权限', value: PERM_NAMES[perm_type] },
        { label: '申请理由', value: reason ? String(reason).slice(0, 200) : '未填写' }
      ],
      actionPath: '/office/' + sheetId,
      actionText: '前往处理'
    }).catch(err => console.error('[spreadsheet] 权限申请邮件通知失败:', err.message));
  }

  res.json({ success: true, message: '申请已提交，等待审批' });
});

// 权限列表（管理员）
router.get('/api/spreadsheet/:id(\\d+)/permissions', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(4), (req, res) => {
  const perms = queryAll(req.db, `
    SELECT p.id, p.user_id, p.perm_type, p.granted_by, p.created_at, u.username, u.email
    FROM spreadsheet_user_permissions p
    LEFT JOIN users u ON p.user_id = u.id
    WHERE p.spreadsheet_id = ?
    ORDER BY p.created_at DESC
  `, [req.spreadsheet.id]);
  res.json({ success: true, data: { permissions: perms } });
});

// 可选用户列表（用于指派/授权选择/@提及）
router.get('/api/spreadsheet/:id(\\d+)/users', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(2), (req, res) => {
  const users = queryAll(req.db, "SELECT id, username, nickname, avatar, email FROM users WHERE status = 'active' ORDER BY username ASC LIMIT 500");
  res.json({ success: true, data: { users } });
});

// 申请列表（管理员）
router.get('/api/spreadsheet/:id(\\d+)/permission/applications', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(4), (req, res) => {
  const apps = queryAll(req.db, `
    SELECT a.id, a.user_id, a.perm_type, a.reason, a.status, a.created_at, a.handled_at, u.username, u.email
    FROM spreadsheet_permission_applications a
    LEFT JOIN users u ON a.user_id = u.id
    WHERE a.spreadsheet_id = ?
    ORDER BY a.created_at DESC LIMIT 50
  `, [req.spreadsheet.id]);
  res.json({ success: true, data: { applications: apps } });
});

// 审批申请
router.post('/api/spreadsheet/:id(\\d+)/permission/approve', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(4), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  const { application_id, approved } = req.body;
  const app = queryOne(db, 'SELECT * FROM spreadsheet_permission_applications WHERE id = ? AND spreadsheet_id = ?', [parseInt(application_id, 10), sheetId]);
  if (!app) return res.status(404).json({ success: false, error: '申请不存在' });
  if (app.status !== 'pending') return res.status(400).json({ success: false, error: '申请已处理' });
  if (!PERM_TYPES.includes(app.perm_type)) {
    return res.status(400).json({ success: false, error: '无效的权限类型' });
  }
  db.run('UPDATE spreadsheet_permission_applications SET status = ?, handled_by = ?, handled_at = CURRENT_TIMESTAMP WHERE id = ?',
    [approved ? 'approved' : 'rejected', req.session.user.id, app.id]);
  if (approved) {
    db.run('INSERT OR IGNORE INTO spreadsheet_user_permissions (spreadsheet_id, user_id, perm_type, granted_by) VALUES (?, ?, ?, ?)',
      [sheetId, app.user_id, app.perm_type, req.session.user.id]);
  }
  saveDatabase(db);
  // 审计：记录审批结果
  const applicant = queryOne(db, 'SELECT username FROM users WHERE id = ?', [app.user_id]);
  logActivity(db, {
    user_id: req.session.user.id, username: req.session.user.username,
    action: approved ? 'perm_approve' : 'perm_reject', target_type: 'spreadsheet', target_id: sheetId,
    target_title: req.spreadsheet.name,
    detail: `${approved ? '通过' : '拒绝'} ${(applicant && applicant.username) || ('用户#' + app.user_id)} 的${PERM_NAMES[app.perm_type]}权限申请`,
    ip: getClientIp(req)
  });
  createNotification(db, {
    userId: app.user_id, type: 'permission_result',
    title: approved ? '权限申请已通过' : '权限申请被拒绝',
    content: `您申请的${docTypeName(req.spreadsheet.doc_type)}「${req.spreadsheet.name}」的${PERM_NAMES[app.perm_type]}权限${approved ? '已通过' : '被拒绝'}`,
    fromUserId: req.session.user.id, targetType: 'spreadsheet', targetId: String(sheetId)
  });
  res.json({ success: true, message: approved ? '已通过申请' : '已拒绝申请' });
});

// 跨文档待审批申请（入口页审批面板）：管理员看全部，普通用户只看自己创建的文档
router.get('/api/office/permission/pending', isAuthenticated, hasFrontendPermission('spreadsheet.access'), (req, res) => {
  const db = req.db;
  const manageAll = canManageSpreadsheet(req);
  const where = manageAll ? '' : 'AND s.created_by = ?';
  const apps = queryAll(db, `
    SELECT a.id, a.spreadsheet_id, a.user_id, a.perm_type, a.reason, a.created_at,
           s.name AS doc_name, s.doc_type,
           COALESCE(NULLIF(u.nickname, ''), u.username, '') AS applicant
    FROM spreadsheet_permission_applications a
    JOIN spreadsheets s ON s.id = a.spreadsheet_id AND s.status = 'active'
    LEFT JOIN users u ON u.id = a.user_id
    WHERE a.status = 'pending' ${where}
    ORDER BY a.created_at DESC LIMIT 100
  `, manageAll ? [] : [req.session.user.id]);
  res.json({
    success: true,
    data: {
      scope: manageAll ? 'all' : 'own',
      applications: apps.map(a => ({
        id: a.id,
        spreadsheetId: a.spreadsheet_id,
        applicant: a.applicant || ('用户#' + a.user_id),
        permType: a.perm_type,
        permName: PERM_NAMES[a.perm_type] || a.perm_type,
        reason: a.reason || '',
        createdAt: a.created_at,
        docName: a.doc_name,
        docType: a.doc_type || 'spreadsheet',
        docTypeName: docTypeName(a.doc_type)
      }))
    }
  });
});

// 撤销用户权限
router.delete('/api/spreadsheet/:id(\\d+)/permission/:userId(\\d+)', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(4), (req, res) => {
  const db = req.db;
  const userId = parseInt(req.params.userId, 10);
  const { perm_type } = req.body || {};
  if (perm_type) {
    if (!PERM_TYPES.includes(perm_type)) return res.status(400).json({ success: false, error: '无效的权限类型' });
    db.run('DELETE FROM spreadsheet_user_permissions WHERE spreadsheet_id = ? AND user_id = ? AND perm_type = ?', [req.spreadsheet.id, userId, perm_type]);
  } else {
    db.run('DELETE FROM spreadsheet_user_permissions WHERE spreadsheet_id = ? AND user_id = ?', [req.spreadsheet.id, userId]);
  }
  saveDatabase(db);
  // 审计：记录权限撤销
  const target = queryOne(db, 'SELECT username FROM users WHERE id = ?', [userId]);
  logActivity(db, {
    user_id: req.session.user.id, username: req.session.user.username,
    action: 'perm_revoke', target_type: 'spreadsheet', target_id: req.spreadsheet.id,
    target_title: req.spreadsheet.name,
    detail: `撤销 ${(target && target.username) || ('用户#' + userId)} 的${perm_type ? PERM_NAMES[perm_type] : '全部'}权限`,
    ip: getClientIp(req)
  });
  res.json({ success: true, message: '权限已撤销' });
});

// 直接授予用户权限（管理员/创建者绕过申请流程；可授予只读查看等全部权限类型）
router.post('/api/spreadsheet/:id(\\d+)/permissions', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(4), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  const { username, user_id, perm_type } = req.body || {};
  if (!PERM_TYPES.includes(perm_type)) return res.status(400).json({ success: false, error: '无效的权限类型' });

  // 支持按用户 ID（下拉选择）或用户名/邮箱（手动输入）定位用户
  let target = null;
  if (user_id) {
    target = queryOne(db, 'SELECT id, username, status FROM users WHERE id = ?', [parseInt(user_id, 10)]);
    if (!target) return res.status(404).json({ success: false, error: '用户不存在' });
  } else {
    const kw = String(username || '').trim();
    if (!kw) return res.status(400).json({ success: false, error: '请选择或输入用户' });
    target = queryOne(db, 'SELECT id, username, status FROM users WHERE username = ? OR email = ?', [kw, kw]);
    if (!target) return res.status(404).json({ success: false, error: '用户不存在' });
  }
  if (target.status !== 'active') return res.status(400).json({ success: false, error: '该用户已被禁用或注销' });
  if (target.id === req.spreadsheet.created_by) return res.status(400).json({ success: false, error: '该用户是文档创建者，无需授权' });

  db.run('INSERT OR IGNORE INTO spreadsheet_user_permissions (spreadsheet_id, user_id, perm_type, granted_by) VALUES (?, ?, ?, ?)',
    [sheetId, target.id, perm_type, req.session.user.id]);
  // 该用户如有同类待审批申请，自动置为已通过
  db.run("UPDATE spreadsheet_permission_applications SET status = 'approved', handled_by = ?, handled_at = CURRENT_TIMESTAMP WHERE spreadsheet_id = ? AND user_id = ? AND perm_type = ? AND status = 'pending'",
    [req.session.user.id, sheetId, target.id, perm_type]);
  saveDatabase(db);

  // 审计：记录直接授予
  logActivity(db, {
    user_id: req.session.user.id, username: req.session.user.username,
    action: 'perm_grant', target_type: 'spreadsheet', target_id: sheetId,
    target_title: req.spreadsheet.name,
    detail: `直接授予 ${target.username} ${PERM_NAMES[perm_type]}权限`,
    ip: getClientIp(req)
  });
  createNotification(db, {
    userId: target.id, type: 'permission_result',
    title: '权限已授予',
    content: `您获得了${docTypeName(req.spreadsheet.doc_type)}「${req.spreadsheet.name}」的${PERM_NAMES[perm_type]}权限`,
    fromUserId: req.session.user.id, targetType: 'spreadsheet', targetId: String(sheetId)
  });
  res.json({ success: true, message: `已授予 ${target.username} ${PERM_NAMES[perm_type]}权限` });
});

// ============ AI 智能功能 ============

// 从文档提取数据矩阵（供 AI 上下文）
function extractSheetMatrix(doc, sheetId, maxRows, maxCols) {
  const sheet = (sheetId && doc.sheets[sheetId]) || doc.sheets[doc.sheetOrder[0]];
  if (!sheet) return null;
  const cd = sheet.cellData || {};
  const rowKeys = Object.keys(cd).map(Number).sort((a, b) => a - b).slice(0, maxRows);
  let maxC = 0;
  const rows = rowKeys.map(r => {
    const rowArr = [];
    Object.keys(cd[r]).forEach(ck => {
      const c = Number(ck);
      const cell = cd[r][ck];
      const v = cell && cell.v !== undefined && cell.v !== null ? cell.v : (cell && cell.f ? cell.f : '');
      rowArr[c] = String(v).slice(0, 200);
      if (c > maxC) maxC = c;
    });
    return rowArr;
  });
  const width = Math.min(maxCols, maxC + 1);
  return {
    name: sheet.name,
    rowCount: sheet.rowCount,
    columnCount: sheet.columnCount,
    rows: rows.map(r => {
      const out = [];
      for (let c = 0; c < width; c++) out.push(r[c] === undefined ? '' : r[c]);
      return out;
    })
  };
}

// 从 AI 回复中提取 JSON
function extractJsonText(text) {
  if (!text) return null;
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fence ? fence[1] : text;
  try { return JSON.parse(raw.trim()); } catch (e) { /* 继续尝试 */ }
  const s = raw.indexOf('{');
  const e = raw.lastIndexOf('}');
  if (s !== -1 && e > s) { try { return JSON.parse(raw.slice(s, e + 1)); } catch (e2) { /* 继续尝试 */ } }
  const s2 = raw.indexOf('[');
  const e2 = raw.lastIndexOf(']');
  if (s2 !== -1 && e2 > s2) { try { return JSON.parse(raw.slice(s2, e2 + 1)); } catch (e3) { /* 失败 */ } }
  return null;
}

// 统一 AI 调用入口
async function aiCall(db, userId, messages) {
  const model = resolveModel(db, userId, null);
  const { content } = await callChatCompletion(model, messages, { timeout: 90000 });
  return String(content || '');
}

// 自然语言生成公式
router.post('/api/spreadsheet/:id(\\d+)/ai/formula', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(2), async (req, res) => {
  try {
    const db = req.db;
    const prompt = String(req.body.prompt || '').trim().slice(0, 2000);
    if (!prompt) return res.status(400).json({ success: false, error: '请描述您想要的公式' });
    const entry = loadDoc(db, req.spreadsheet.id);
    const matrix = extractSheetMatrix(entry.doc, req.body.sheetId, 30, 20);
    const context = matrix
      ? `工作表「${matrix.name}」前几行数据（第一行通常是表头）：\n${matrix.rows.slice(0, 15).map(r => r.join(' | ')).join('\n')}`
      : '工作表为空';
    const messages = [
      { role: 'system', content: '你是 Excel/电子表格公式专家。用户描述需求，你返回一个可直接使用的公式。只输出公式本身（以 = 开头），不要解释。使用标准电子表格函数语法（SUM/IF/VLOOKUP/XLOOKUP/INDEX/MATCH 等），列引用用 A1 样式。' },
      { role: 'user', content: `${context}\n\n用户需求：${prompt}\n\n当前选中的单元格：${req.body.currentCell || '未知'}。请返回公式：` }
    ];
    let formula = (await aiCall(db, req.session.user.id, messages)).trim();
    // 清理常见包裹
    formula = formula.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').trim();
    if (!formula.startsWith('=')) formula = '=' + formula;
    res.json({ success: true, data: { formula: formula.slice(0, 1000) } });
  } catch (e) {
    res.status(502).json({ success: false, error: 'AI 服务调用失败：' + (e.message || '未知错误') });
  }
});

// 校验 AI 生成的表格数据结构，返回规范化后的 { name, data } 数组或 null
function sanitizeAiSheets(parsed, maxRows, maxCols) {
  let sheets = null;
  if (Array.isArray(parsed)) {
    sheets = [{ name: 'Sheet1', data: parsed }];
  } else if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.sheets)) sheets = parsed.sheets;
    else if (Array.isArray(parsed.data)) sheets = [{ name: parsed.name || 'Sheet1', data: parsed.data }];
  }
  if (!sheets || !sheets.length) return null;
  const out = [];
  for (const s of sheets.slice(0, 20)) {
    if (!Array.isArray(s.data) || !s.data.length) continue;
    const rows = [];
    for (const row of s.data.slice(0, maxRows)) {
      if (!Array.isArray(row)) continue;
      rows.push(row.slice(0, maxCols).map(v => {
        if (v === null || v === undefined) return '';
        if (typeof v === 'number' && isFinite(v)) return v;
        if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
        return String(v).slice(0, 500);
      }));
    }
    if (rows.length) out.push({ name: String(s.name || ('Sheet' + (out.length + 1))).slice(0, 30), data: rows });
  }
  return out.length ? out : null;
}

// AI 生成表格内容与数据结构
router.post('/api/spreadsheet/:id(\\d+)/ai/generate', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(3), async (req, res) => {
  try {
    const db = req.db;
    const prompt = String(req.body.prompt || '').trim().slice(0, 2000);
    if (!prompt) return res.status(400).json({ success: false, error: '请描述要生成的表格内容' });
    const messages = [
      { role: 'system', content: '你是电子表格数据生成助手。根据用户需求生成表格数据，严格返回 JSON（不要多余文字）：{"sheets":[{"name":"工作表名","data":[["表头1","表头2"],[...数据行...]]}]}。数据要真实合理、符合常识，数字保持数字类型，一个工作表不超过 100 行 50 列。除非用户要求多个工作表，否则只生成一个。' },
      { role: 'user', content: '需求：' + prompt }
    ];
    const content = await aiCall(db, req.session.user.id, messages);
    const sheets = sanitizeAiSheets(extractJsonText(content), 200, 60);
    if (!sheets) return res.status(502).json({ success: false, error: 'AI 未返回有效的表格数据，请重试或换个描述' });
    res.json({ success: true, data: { sheets } });
  } catch (e) {
    res.status(502).json({ success: false, error: 'AI 服务调用失败：' + (e.message || '未知错误') });
  }
});

// AI 数据清洗 / 分析 / 总结
router.post('/api/spreadsheet/:id(\\d+)/ai/analyze', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(2), async (req, res) => {
  try {
    const db = req.db;
    const task = String(req.body.task || 'analyze').trim();
    if (!['clean', 'analyze', 'summarize'].includes(task)) {
      return res.status(400).json({ success: false, error: '无效的分析任务' });
    }
    const entry = loadDoc(db, req.spreadsheet.id);
    const matrix = extractSheetMatrix(entry.doc, req.body.sheetId, 200, 50);
    if (!matrix) return res.status(404).json({ success: false, error: '工作表不存在' });
    const tableText = matrix.rows.slice(0, 100).map(r => r.join(' | ')).join('\n');
    if (!tableText.trim()) return res.status(400).json({ success: false, error: '工作表没有数据可分析' });
    const context = `工作表「${matrix.name}」（${matrix.rowCount} 行 × ${matrix.columnCount} 列），数据预览：\n${tableText}`;
    let messages;
    if (task === 'clean') {
      messages = [
        { role: 'system', content: '你是数据清洗专家。分析用户提供的表格数据，找出缺失值、重复行、格式不一致、类型错误等问题，并返回清洗后的完整数据。严格返回 JSON：{"sheets":[{"name":"原工作表名","data":[[...清洗后的数据...]]}],"notes":"清洗说明（列出做了哪些修改，简短）"}。保持原有列结构，不要增删列。' },
        { role: 'user', content: context }
      ];
      const content = await aiCall(db, req.session.user.id, messages);
      const parsed = extractJsonText(content);
      const sheets = sanitizeAiSheets(parsed, 500, 60);
      if (!sheets) return res.status(502).json({ success: false, error: 'AI 未返回有效的清洗数据，请重试' });
      res.json({ success: true, data: { task, sheets, notes: parsed && typeof parsed.notes === 'string' ? parsed.notes.slice(0, 2000) : '' } });
    } else if (task === 'summarize') {
      messages = [
        { role: 'system', content: '你是数据分析专家。用简洁的中文对表格数据进行总结，输出 Markdown 格式：先用 2-3 句话概括数据内容，再用要点列表列出关键发现（总计/均值/极值/分布/趋势/异常）。不要罗列原始数据，给出提炼后的结论。' },
        { role: 'user', content: context }
      ];
      const report = await aiCall(db, req.session.user.id, messages);
      res.json({ success: true, data: { task, report: report.slice(0, 8000) } });
    } else {
      messages = [
        { role: 'system', content: '你是数据分析专家。对表格数据进行深入分析，输出 Markdown 格式报告，包含：## 数据概览（行数/列数/数据类型）、## 统计特征（关键数值列的总和/均值/最大最小值，能算的要算出来）、## 数据质量（缺失/重复/异常）、## 洞察与建议（3-5 条可执行的结论）。计算要准确。' },
        { role: 'user', content: context }
      ];
      const report = await aiCall(db, req.session.user.id, messages);
      res.json({ success: true, data: { task, report: report.slice(0, 12000) } });
    }
  } catch (e) {
    res.status(502).json({ success: false, error: 'AI 服务调用失败：' + (e.message || '未知错误') });
  }
});

// AI 智能图表推荐
router.post('/api/spreadsheet/:id(\\d+)/ai/chart', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(2), async (req, res) => {
  try {
    const db = req.db;
    const entry = loadDoc(db, req.spreadsheet.id);
    const matrix = extractSheetMatrix(entry.doc, req.body.sheetId, 30, 20);
    if (!matrix) return res.status(404).json({ success: false, error: '工作表不存在' });
    const tableText = matrix.rows.map(r => r.join(' | ')).join('\n');
    if (!tableText.trim()) return res.status(400).json({ success: false, error: '工作表没有数据可用于生成图表' });
    const messages = [
      { role: 'system', content: '你是图表推荐专家。根据表格数据推荐最合适的可视化图表。可选类型：bar（柱状图）、line（折线图）、pie（饼图）、scatter（散点图）、area（面积图）、radar（雷达图）、combo（组合图）。严格返回 JSON：{"chartType":"类型","name":"图表标题","reason":"推荐理由（一句话）","config":{"categories":[第1列起非数值列或标签列的取值数组],"series":[{"name":"系列名（来自表头）","type":"与chartType一致","data":[对应列的数值数组]}]}。第一行通常是表头，系列名取表头，categories 取标签列去重后的值，data 必须全部是数字。饼图只需 1 个系列。' },
      { role: 'user', content: `工作表「${matrix.name}」数据：\n${tableText}` }
    ];
    const content = await aiCall(db, req.session.user.id, messages);
    const parsed = extractJsonText(content);
    const CHART_TYPES = ['bar', 'line', 'pie', 'scatter', 'area', 'radar', 'combo'];
    if (!parsed || typeof parsed !== 'object' || !CHART_TYPES.includes(parsed.chartType)) {
      return res.status(502).json({ success: false, error: 'AI 未返回有效的图表配置，请重试' });
    }
    const config = parsed.config && typeof parsed.config === 'object' ? parsed.config : {};
    const json = JSON.stringify(config);
    if (json.length > 64 * 1024) return res.status(502).json({ success: false, error: 'AI 返回的图表配置过大' });
    res.json({
      success: true,
      data: {
        chartType: parsed.chartType,
        name: String(parsed.name || 'AI 推荐图表').slice(0, 100),
        reason: String(parsed.reason || '').slice(0, 500),
        config: config,
        sheetId: req.body.sheetId ? String(req.body.sheetId).slice(0, 50) : ''
      }
    });
  } catch (e) {
    res.status(502).json({ success: false, error: 'AI 服务调用失败：' + (e.message || '未知错误') });
  }
});

// ============ 分享链接（image_shares 通用表，source_type = 'spreadsheet'） ============

// 查询文档当前分享状态（无分享返回 shared: false）
router.get('/api/spreadsheet/:id(\\d+)/share', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(4), (req, res) => {
  const db = req.db;
  const share = queryOne(db,
    'SELECT share_token, status, view_count, created_at FROM image_shares WHERE source_type = ? AND source_id = ?',
    ['spreadsheet', req.spreadsheet.id]
  );
  if (!share) return res.json({ success: true, data: { shared: false } });
  res.json({
    success: true,
    data: {
      shared: true,
      status: share.status,
      token: share.share_token,
      url: '/share/' + share.share_token,
      embedUrl: '/share/' + share.share_token + '/embed',
      viewCount: share.view_count || 0,
      createdAt: share.created_at
    }
  });
});

// 创建 / 启用分享链接（文档管理权限：管理员 / spreadsheet.manage / 创建者）
router.post('/api/spreadsheet/:id(\\d+)/share', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(4), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  if (req.spreadsheet.status !== 'active') {
    return res.status(400).json({ success: false, error: '仅 active 状态的表格可分享' });
  }
  let share = queryOne(db, 'SELECT * FROM image_shares WHERE source_type = ? AND source_id = ?', ['spreadsheet', sheetId]);
  if (!share) {
    const token = crypto.randomBytes(12).toString('base64url');
    db.run('INSERT INTO image_shares (source_type, source_id, share_token, status, created_by) VALUES (?, ?, ?, 1, ?)',
      ['spreadsheet', sheetId, token, req.session.user.id]);
  } else if (share.status !== 1) {
    db.run('UPDATE image_shares SET status = 1 WHERE id = ?', [share.id]);
  }
  saveDatabase(db);
  logActivity(db, {
    user_id: req.session.user.id, username: req.session.user.username,
    action: 'create', target_type: 'spreadsheet', target_id: sheetId,
    target_title: req.spreadsheet.name, detail: share ? '启用分享链接' : '创建分享链接', ip: getClientIp(req)
  });
  const row = queryOne(db, 'SELECT share_token FROM image_shares WHERE source_type = ? AND source_id = ?', ['spreadsheet', sheetId]);
  res.json({
    success: true,
    data: {
      shared: true,
      status: 1,
      token: row.share_token,
      url: '/share/' + row.share_token,
      embedUrl: '/share/' + row.share_token + '/embed'
    }
  });
});

// 取消分享（删除记录，链接立即失效）
router.delete('/api/spreadsheet/:id(\\d+)/share', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(4), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  db.run('DELETE FROM image_shares WHERE source_type = ? AND source_id = ?', ['spreadsheet', sheetId]);
  saveDatabase(db);
  logActivity(db, {
    user_id: req.session.user.id, username: req.session.user.username,
    action: 'delete', target_type: 'spreadsheet', target_id: sheetId,
    target_title: req.spreadsheet.name, detail: '取消分享链接', ip: getClientIp(req)
  });
  res.json({ success: true, data: { shared: false } });
});


module.exports = router;
