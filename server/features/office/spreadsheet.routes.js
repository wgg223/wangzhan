/**
 * 在线 Office 路由入口（表格 / 文档 / 演示文稿）
 * 子路由拆分：
 *   - routes/shared.js   ：共享常量、权限等级与文档结构校验
 *   - routes/io.routes.js ：导入导出、只读视图、PDF、页面设置与媒体上传
 *   - routes/collab.routes.js ：版本历史、批注任务、图表、实时协同与锁定
 *   - routes/admin-ai.routes.js ：文档级权限管理、AI 智能功能与公开分享链接
 */
'use strict';
const express = require('express');
const { isAuthenticated, hasFrontendPermission } = require('../../core/security/auth');
const { doubleSubmitCookie } = require('../../core/security/security');
const { queryAll, queryOne, saveDatabase } = require('../../core/db/database');
const { logActivity } = require('../../core/infra/activity');
const { createEmptyUniverDoc } = require('./spreadsheet-migrate');
const { SUPPORTED_EXTENSIONS, MAX_IMPORT_MB } = require('./office-import');
const docStore = require('./spreadsheet-doc-store');
const { getClientIp } = require('../../core/utils/client-ip');
const { MAX_DOC_SIZE, canManageSpreadsheet, getDocPermLevel, requireDocPerm, validateUniverDoc } = require('./routes/shared');
const ioRoutes = require('./routes/io.routes');
const collabRoutes = require('./routes/collab.routes');
const adminAiRoutes = require('./routes/admin-ai.routes');
const { loadDoc, persistDocEntry, writeSnapshot, shouldAutoSnapshot, broadcast, evictDoc, presenceMap, changeQueues } = docStore;
const router = express.Router();

// CSRF 双提交校验：/api/spreadsheet 下所有写操作（POST/PUT/DELETE）必须携带
// X-CSRF-Token 请求头或 body._csrf（sendBeacon 自动保存走后者）。
// 三个编辑器（spreadsheet/document/presentation）的 csrfFetch 封装与 multipart
// 导入/配图上传均已携带请求头令牌；安全方法中间件内部自动跳过。
router.use('/api/spreadsheet', doubleSubmitCookie);


// ============ 页面路由 ============

// 表格列表页（兼容旧链接）
router.get('/spreadsheet', isAuthenticated, hasFrontendPermission('spreadsheet.access'), (req, res) => {
  return res.redirect('/office');
});

// 在线Office统一列表页（文档/表格/演示文稿）
router.get('/office', isAuthenticated, hasFrontendPermission('spreadsheet.access'), (req, res) => {
  const db = req.db;
  const sheets = queryAll(db,
    "SELECT s.id, s.name, s.description, s.created_by, s.status, s.doc_version, s.doc_type, s.updated_at, s.created_at, s.is_public_read, u.username AS creator_name FROM spreadsheets s LEFT JOIN users u ON s.created_by = u.id WHERE s.status = 'active' ORDER BY s.updated_at DESC"
  );
  const rows = sheets.map(s => ({ ...s, permLevel: getDocPermLevel(req, s.id, s) }));
  // 我提交的待审批申请：列表页卡片标「⏳ 审批中」，避免重复申请
  const pendingRows = queryAll(db,
    "SELECT spreadsheet_id, perm_type FROM spreadsheet_permission_applications WHERE user_id = ? AND status = 'pending'",
    [req.session.user.id]);
  const myPending = {};
  pendingRows.forEach(p => { myPending[p.spreadsheet_id] = p.perm_type; });
  res.render('frontend/office-list', {
    user: req.session.user,
    docs: rows,
    myPending,
    canManage: canManageSpreadsheet(req),
    // 进入本页说明已持有 spreadsheet.access，任何登录用户都可新建/导入自己的文档
    canCreate: true,
    importLimits: { maxMb: MAX_IMPORT_MB, accept: SUPPORTED_EXTENSIONS.map(e => '.' + e) },
    settings: res.locals.settings || {}
  });
});

// 在线表格编辑器页（兼容旧链接，根据 doc_type 分发）
router.get('/spreadsheet/:id(\\d+)', isAuthenticated, hasFrontendPermission('spreadsheet.access'), (req, res) => {
  return res.redirect('/office/' + req.params.id);
});

// 在线Office统一编辑器页（根据 doc_type 分发到不同编辑器）
router.get('/office/:id(\\d+)', isAuthenticated, hasFrontendPermission('spreadsheet.access'), (req, res) => {
  const db = req.db;
  const docId = parseInt(req.params.id, 10);
  const doc = queryOne(db, 'SELECT id, name, description, is_locked, is_public_read, doc_version, doc_type, updated_at, created_by FROM spreadsheets WHERE id = ? AND status = ?', [docId, 'active']);
  if (!doc) {
    return res.status(404).render('frontend/error', { message: '页面未找到', error: '文档不存在或已被删除', user: req.session.user, settings: res.locals.settings || {} });
  }
  const permLevel = getDocPermLevel(req, docId, doc);
  // 私有模型：无查看权限 → 渲染无权限页
  if (permLevel < 1) {
    const pendingApp = queryOne(db,
      'SELECT perm_type, status, reason, created_at FROM spreadsheet_permission_applications WHERE spreadsheet_id = ? AND user_id = ? AND status = ? ORDER BY id DESC LIMIT 1',
      [docId, req.session.user.id, 'pending']);
    const owner = queryOne(db, 'SELECT nickname, username FROM users WHERE id = ?', [doc.created_by]);
    logActivity(db, {
      user_id: req.session.user.id, username: req.session.user.username,
      action: 'access_denied', target_type: 'spreadsheet', target_id: docId,
      target_title: doc.name,
      detail: '无访问权限用户尝试打开文档（已引导至申请页）', ip: getClientIp(req)
    });
    return res.render('frontend/spreadsheet-noaccess', {
      user: req.session.user,
      sheet: doc,
      ownerName: (owner && (owner.nickname || owner.username)) || '未知',
      pendingApp,
      settings: res.locals.settings || {}
    });
  }

  const docType = doc.doc_type || 'spreadsheet';
  const commonOpts = {
    layout: false,
    user: req.session.user,
    doc: doc,
    permLevel,
    canManage: permLevel >= 4,
    canEdit: permLevel >= 3,
    clientIp: getClientIp(req),
    settings: res.locals.settings || {}
  };

  if (docType === 'document') {
    return res.render('frontend/document-editor', commonOpts);
  } else if (docType === 'presentation') {
    return res.render('frontend/presentation-editor', commonOpts);
  } else {
    // spreadsheet (default)
    return res.render('frontend/spreadsheet-editor', {
      ...commonOpts,
      sheet: doc // 兼容旧模板使用 sheet 变量名
    });
  }
});

// ============ 文档 CRUD ============

// 新建空白文档（支持 spreadsheet/document/presentation 三种类型）
router.post('/api/spreadsheet', isAuthenticated, hasFrontendPermission('spreadsheet.access'), (req, res) => {
  const db = req.db;
  if (!canManageSpreadsheet(req)) {
    return res.status(403).json({ success: false, error: '您没有创建文档的权限' });
  }
  const docType = String(req.body.docType || 'spreadsheet').trim();
  const validTypes = ['spreadsheet', 'document', 'presentation'];
  if (!validTypes.includes(docType)) {
    return res.status(400).json({ success: false, error: '无效的文档类型' });
  }
  const name = String(req.body.name || '').trim().slice(0, 100) || '未命名文档';
  const description = String(req.body.description || '').trim().slice(0, 500);

  let doc;
  if (docType === 'document') {
    doc = docStore.createEmptyDocument(name);
  } else if (docType === 'presentation') {
    doc = docStore.createEmptyPresentation(name);
  } else {
    doc = createEmptyUniverDoc(name);
  }

  const result = db.run(
    'INSERT INTO spreadsheets (name, description, created_by, doc_data, doc_version, doc_type) VALUES (?, ?, ?, ?, 1, ?)',
    [name, description, req.session.user.id, JSON.stringify(doc), docType]
  );
  saveDatabase(db);
  const typeNames = { spreadsheet: '在线表格', document: '在线文档', presentation: '演示文稿' };
  logActivity(db, {
    user_id: req.session.user.id,
    username: req.session.user.username,
    action: 'create',
    target_type: 'spreadsheet',
    target_id: result.lastInsertRowid,
    target_title: name,
    detail: '新建' + (typeNames[docType] || '在线表格'),
    ip: getClientIp(req)
  });
  res.json({ success: true, data: { id: result.lastInsertRowid, docType: docType } });
});

// 获取 Univer 文档（惰性迁移）
router.get('/api/spreadsheet/:id(\\d+)/doc', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), (req, res) => {
  const entry = loadDoc(req.db, req.spreadsheet.id);
  res.json({
    success: true,
    data: { doc: entry.doc, version: entry.version, locked: req.spreadsheet.is_locked === 1 }
  });
});

// 全量保存（乐观锁 + 自动版本快照 + 广播 docReload）
router.put('/api/spreadsheet/:id(\\d+)/doc', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(3), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  if (req.spreadsheet.is_locked === 1) {
    return res.status(403).json({ success: false, error: '文档已锁定，无法保存' });
  }
  const doc = req.body.doc;
  const docType = req.spreadsheet.doc_type || 'spreadsheet';
  const err = validateUniverDoc(doc, docType);
  if (err) return res.status(400).json({ success: false, error: '文档数据无效：' + err });

  let json;
  try { json = JSON.stringify(doc); } catch (e) { return res.status(400).json({ success: false, error: '文档序列化失败' }); }
  if (json.length > MAX_DOC_SIZE) {
    return res.status(400).json({ success: false, error: '数据过大，超过50MB限制' });
  }

  const entry = loadDoc(db, sheetId);
  // 乐观锁：服务器版本超前则拒绝，让客户端拉最新文档合并
  const baseVersion = parseInt(req.body.baseVersion, 10);
  if (!isNaN(baseVersion) && entry.version > baseVersion) {
    return res.status(409).json({ success: false, error: '文档已被他人更新，请刷新同步', serverVersion: entry.version });
  }

  const structural = Boolean(req.body.structural);
  if (docType === 'document') docStore.preservePageSetup(doc, entry.doc);
  // 旧客户端可能把 Univer 的 resources 回传成字符串，落库前收敛成数组
  if (docType !== 'presentation') docStore.normalizeDocResources(doc);
  entry.doc = doc;
  entry.version += 1;
  entry.dirty = false;
  persistDocEntry(db, sheetId, entry);
  if (shouldAutoSnapshot(entry, structural || req.body.snapshot === true)) {
    writeSnapshot(db, sheetId, entry, req.body.changeDesc || (structural ? '结构性变更' : '自动保存'), req.session.user.id, req.session.user.username);
  }
  saveDatabase(db);
  broadcast(sheetId, 'docReload', req.session.user.id, req.session.user.username, { version: entry.version });
  res.json({ success: true, data: { version: entry.version } });
});

// 更新元数据（名称/描述）
router.put('/api/spreadsheet/:id(\\d+)/meta', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(4), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  const updates = [];
  const params = [];
  const name = req.body.name;
  const description = req.body.description;
  if (name !== undefined) {
    const n = String(name).trim().slice(0, 100);
    if (!n) return res.status(400).json({ success: false, error: '名称不能为空' });
    updates.push('name = ?'); params.push(n);
  }
  if (description !== undefined) {
    updates.push('description = ?'); params.push(String(description).trim().slice(0, 500));
  }
  if (!updates.length) return res.status(400).json({ success: false, error: '没有要更新的字段' });
  updates.push('updated_at = CURRENT_TIMESTAMP');
  params.push(sheetId);
  db.run('UPDATE spreadsheets SET ' + updates.join(', ') + ' WHERE id = ?', params);
  saveDatabase(db);
  logActivity(db, {
    user_id: req.session.user.id, username: req.session.user.username,
    action: 'update', target_type: 'spreadsheet', target_id: sheetId,
    target_title: req.spreadsheet.name, detail: '更新表格信息', ip: getClientIp(req)
  });
  res.json({ success: true });
});

// 复制表格
router.post('/api/spreadsheet/:id(\\d+)/duplicate', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(2), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  const newName = String(req.body.name || (req.spreadsheet.name + ' (副本)')).trim().slice(0, 100) || '未命名表格';
  const entry = loadDoc(db, sheetId);
  const docCopy = JSON.parse(JSON.stringify(entry.doc));
  docCopy.id = `wb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  docCopy.name = newName;
  const docType = req.spreadsheet.doc_type || 'spreadsheet';
  const result = db.run(
    'INSERT INTO spreadsheets (name, description, doc_type, created_by, doc_data, doc_version) VALUES (?, ?, ?, ?, ?, 1)',
    [newName, req.spreadsheet.description || '', docType, req.session.user.id, JSON.stringify(docCopy)]
  );
  // 图表一并复制
  db.run(
    'INSERT INTO spreadsheet_charts (spreadsheet_id, sheet_id, name, chart_type, config, anchor, created_by) SELECT ?, sheet_id, name, chart_type, config, anchor, ? FROM spreadsheet_charts WHERE spreadsheet_id = ?',
    [result.lastInsertRowid, req.session.user.id, sheetId]
  );
  saveDatabase(db);
  logActivity(db, {
    user_id: req.session.user.id, username: req.session.user.username,
    action: 'create', target_type: 'spreadsheet', target_id: result.lastInsertRowid,
    target_title: newName, detail: `复制自表格 #${sheetId}`, ip: getClientIp(req)
  });
  res.json({ success: true, data: { id: result.lastInsertRowid } });
});

// 删除（软删）
router.delete('/api/spreadsheet/:id(\\d+)', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(4), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  db.run("UPDATE spreadsheets SET status = 'deleted', updated_at = CURRENT_TIMESTAMP WHERE id = ?", [sheetId]);
  evictDoc(sheetId, true);
  presenceMap.delete(sheetId);
  changeQueues.delete(sheetId);
  saveDatabase(db);
  logActivity(db, {
    user_id: req.session.user.id, username: req.session.user.username,
    action: 'delete', target_type: 'spreadsheet', target_id: sheetId,
    target_title: req.spreadsheet.name, detail: '删除在线表格', ip: getClientIp(req)
  });
  res.json({ success: true });
});


router.use(ioRoutes);
router.use(collabRoutes);
router.use(adminAiRoutes);

module.exports = router;
