/**
 * 在线 Office 模块共享常量、权限检查与文档校验辅助
 */
const { queryAll, queryOne } = require('../../../core/db/database');
const { getUserPermKeys, hasPermKey } = require('../../../core/security/auth');
const { logActivity } = require('../../../core/infra/activity');
const { getClientIp } = require('../../../core/utils/client-ip');


const MAX_DOC_SIZE = 50 * 1024 * 1024; // 文档 JSON 上限
const MAX_CELLS_PER_BATCH = 500; // 单次变更批次单元格上限
const MAX_CELL_JSON = 4 * 1024; // 单格数据上限

// ============ 权限辅助 ============

// 文档级权限等级：manage > edit > comment/download/copy > view
const PERM_LEVEL = { view: 1, comment: 2, download: 2, copy: 2, edit: 3, manage: 4 };
const PERM_TYPES = ['view', 'comment', 'edit', 'download', 'copy'];
const PERM_NAMES = { view: '查看', comment: '评论', edit: '编辑', download: '下载', copy: '创建副本' };
// 文档类型中文名（三种类型共用 spreadsheets 表，提示文案需按类型区分）
const DOC_TYPE_NAMES = { spreadsheet: '在线表格', document: '在线文档', presentation: '演示文稿' };
function docTypeName(t) { return DOC_TYPE_NAMES[t] || DOC_TYPE_NAMES.spreadsheet; }

// 全局管理权限（管理员或 spreadsheet.manage 权限持有者）
function canManageSpreadsheet(req) {
  if (!req.session || !req.session.user) return false;
  const user = req.session.user;
  if (user.role === 'super_admin') return true;
  const db = req.db;
  if (!db) return false;
  const keys = getUserPermKeys(db, user.id);
  return hasPermKey(keys, 'spreadsheet.manage');
}

/**
 * 获取用户对某文档的权限等级（0 无权限；1 查看；2 评论；3 编辑；4 管理）
 * - 管理员 / spreadsheet.manage 持有者 / 创建者 = 4
 * - 文档级授权取最高值；默认 0（私有模型：无授权即不可访问，需经申请/授权获得查看权限）
 * - 公开只读（is_public_read=1）：所有登录用户至少拥有等级 1（只读查看，不可编辑）
 */
function getDocPermLevel(req, sheetId, sheetRow) {
  const user = req.session && req.session.user;
  if (!user) return 0;
  if (canManageSpreadsheet(req)) return 4;
  const db = req.db;
  if (!db) return 0;
  const row = sheetRow || queryOne(db, 'SELECT id, created_by, is_public_read FROM spreadsheets WHERE id = ?', [sheetId]);
  if (!row) return 0;
  if (row.created_by === user.id) return 4; // 创建者可管理自己的文档
  const perms = queryAll(db, 'SELECT perm_type FROM spreadsheet_user_permissions WHERE spreadsheet_id = ? AND user_id = ?', [sheetId, user.id]);
  let level = 0;
  perms.forEach(p => { level = Math.max(level, PERM_LEVEL[p.perm_type] || 0); });
  if (level < 1 && row.is_public_read === 1) level = 1; // 公开只读兜底
  return level;
}

function requireDocPerm(level) {
  return (req, res, next) => {
    const sheetId = parseInt(req.params.id, 10);
    if (!sheetId) return res.status(400).json({ success: false, error: '表格ID无效' });
    const sheet = queryOne(req.db, 'SELECT * FROM spreadsheets WHERE id = ? AND status = ?', [sheetId, 'active']);
    if (!sheet) return res.status(404).json({ success: false, error: '表格不存在' });
    const lvl = getDocPermLevel(req, sheetId, sheet);
    if (lvl < level) {
      // 审计：记录被拒绝的访问尝试
      const denyUser = req.session && req.session.user;
      logActivity(req.db, {
        user_id: denyUser ? denyUser.id : null, username: denyUser ? denyUser.username : '',
        action: 'access_denied', target_type: 'spreadsheet', target_id: sheetId,
        target_title: sheet.name,
        detail: `访问被拒绝：需要权限等级 ${level}，实际 ${lvl}`, ip: getClientIp(req)
      });
      return res.status(403).json({ success: false, error: '您没有执行此操作的权限' });
    }
    req.spreadsheet = sheet;
    req.docPermLevel = lvl;
    next();
  };
}

/** 轻量加载：仅校验表格存在（active），不做权限拦截（供无权限用户也需触达的路由：申请权限/查询状态） */
function loadSheetForRequest(req, res, next) {
  const sheetId = parseInt(req.params.id, 10);
  if (!sheetId) return res.status(400).json({ success: false, error: '表格ID无效' });
  const sheet = queryOne(req.db, 'SELECT * FROM spreadsheets WHERE id = ? AND status = ?', [sheetId, 'active']);
  if (!sheet) return res.status(404).json({ success: false, error: '表格不存在' });
  req.spreadsheet = sheet;
  req.docPermLevel = getDocPermLevel(req, sheetId, sheet);
  next();
}

// ============ 文档内存缓存 / 落库 / 快照 / 广播 / 定时清理 ============
// 全部位于共享模块 server/utils/spreadsheet-doc-store.js（前台 + 后台共用，保证缓存一致）

// ============ 文档结构校验 ============

function validateUniverDoc(doc, docType) {
  if (!doc || typeof doc !== 'object') return '文档必须是对象';
  if (docType === 'document') {
    if (!doc.body || typeof doc.body !== 'object') return '缺少 body';
    if (typeof doc.body.dataStream !== 'string') return '缺少 dataStream';
    return null;
  }
  if (docType === 'presentation') {
    if (!Array.isArray(doc.slides) || doc.slides.length === 0) return '缺少 slides';
    return null;
  }
  // spreadsheet (default)
  if (!doc.sheets || typeof doc.sheets !== 'object') return '缺少 sheets';
  if (!Array.isArray(doc.sheetOrder) || doc.sheetOrder.length === 0) return '缺少 sheetOrder';
  if (doc.sheetOrder.length > 100) return '工作表数量超过上限（100）';
  for (const sid of doc.sheetOrder) {
    const sheet = doc.sheets[sid];
    if (!sheet || typeof sheet !== 'object') return `工作表 ${sid} 缺失`;
    if (!sheet.cellData || typeof sheet.cellData !== 'object') return `工作表 ${sid} 缺少 cellData`;
  }
  return null;
}

module.exports = {
  MAX_DOC_SIZE,
  MAX_CELLS_PER_BATCH,
  MAX_CELL_JSON,
  PERM_LEVEL,
  PERM_TYPES,
  PERM_NAMES,
  DOC_TYPE_NAMES,
  docTypeName,
  canManageSpreadsheet,
  getDocPermLevel,
  requireDocPerm,
  loadSheetForRequest,
  validateUniverDoc
};
