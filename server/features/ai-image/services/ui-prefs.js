/**
 * AI 生图双工作区偏好与安全本地路径工具
 * - 伴生表 ai_user_image_ui_prefs：默认入口（standard | canvas）、是否自动跳转、首次引导状态、画廊视图
 * - 纯函数 resolveWorkspaceRedirect：集中处理 ?stay=1 / ?choose=1 / ?import= / ?share= / ?project= 防循环规则
 * - 纯函数 resolveSafeLocalUploadPath：校验站内图片路径防路径穿越 / SSRF
 */
const fs = require('fs');
const path = require('path');
const { queryOne, saveDatabase } = require('../../../core/db/database');

const DEFAULT_PREFS = Object.freeze({
  default_workspace: 'standard',
  auto_redirect: true,
  onboarded: false,
  gallery_view: 'grid'
});

const ALLOWED_WORKSPACES = new Set(['standard', 'canvas']);
const ALLOWED_VIEWS = new Set(['grid', 'masonry', 'list']);
const ALLOWED_UPLOAD_PREFIXES = ['/uploads/ai-images/', '/uploads/canvas/'];

function normalizePrefsRow(row) {
  if (!row) return { ...DEFAULT_PREFS };
  return {
    default_workspace: ALLOWED_WORKSPACES.has(row.default_workspace) ? row.default_workspace : 'standard',
    auto_redirect: row.auto_redirect === undefined ? true : Boolean(row.auto_redirect),
    onboarded: Boolean(row.onboarded),
    gallery_view: ALLOWED_VIEWS.has(row.gallery_view) ? row.gallery_view : 'grid'
  };
}

function getUserImageUiPrefs(db, userId) {
  if (!db || !userId) return { ...DEFAULT_PREFS };
  try {
    const row = queryOne(
      db,
      'SELECT default_workspace, auto_redirect, onboarded, gallery_view FROM ai_user_image_ui_prefs WHERE user_id = ?',
      [userId]
    );
    return normalizePrefsRow(row);
  } catch (e) {
    return { ...DEFAULT_PREFS };
  }
}

function saveUserImageUiPrefs(db, userId, patch) {
  const current = getUserImageUiPrefs(db, userId);
  const src = patch && typeof patch === 'object' ? patch : {};
  const next = {
    default_workspace: src.default_workspace !== undefined && ALLOWED_WORKSPACES.has(String(src.default_workspace))
      ? String(src.default_workspace)
      : current.default_workspace,
    auto_redirect: src.auto_redirect !== undefined ? Boolean(src.auto_redirect) : current.auto_redirect,
    onboarded: src.onboarded !== undefined ? Boolean(src.onboarded) : current.onboarded,
    gallery_view: src.gallery_view !== undefined && ALLOWED_VIEWS.has(String(src.gallery_view))
      ? String(src.gallery_view)
      : current.gallery_view
  };

  db.run(
    `INSERT INTO ai_user_image_ui_prefs (user_id, default_workspace, auto_redirect, onboarded, gallery_view, updated_at)
     VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id) DO UPDATE SET
       default_workspace = excluded.default_workspace,
       auto_redirect = excluded.auto_redirect,
       onboarded = excluded.onboarded,
       gallery_view = excluded.gallery_view,
       updated_at = CURRENT_TIMESTAMP`,
    [userId, next.default_workspace, next.auto_redirect ? 1 : 0, next.onboarded ? 1 : 0, next.gallery_view]
  );
  saveDatabase();
  return next;
}

/**
 * 判断是否需要将用户 302 跳转至其默认工作区
 * @param {object} prefs getUserImageUiPrefs 返回值
 * @param {'standard'|'canvas'} currentPage 当前所在页面
 * @param {object} query req.query
 * @returns {string|null} 目标路径，null 表示不跳转
 */
function resolveWorkspaceRedirect(prefs, currentPage, query) {
  const q = query && typeof query === 'object' ? query : {};
  const stayVal = String(q.stay || '').toLowerCase();
  const chooseVal = String(q.choose || '').toLowerCase();
  if (stayVal === '1' || stayVal === 'true') return null;
  if (chooseVal === '1' || chooseVal === 'true') return null;
  if (q.import || q.share || q.project) return null;

  if (!prefs || !prefs.onboarded || !prefs.auto_redirect) return null;
  if (currentPage === 'standard' && prefs.default_workspace === 'canvas') return '/ai-canvas';
  if (currentPage === 'canvas' && prefs.default_workspace === 'standard') return '/ai-image';
  return null;
}

/**
 * 校验站内上传图片路径，防路径穿越、空字节与外部 URL
 * @param {string} publicRoot 项目 public 目录绝对路径
 * @param {string} urlPath 前端传入的相对 URL（如 /uploads/ai-images/xxx.png）
 * @returns {{ok: boolean, absPath?: string, relUrl?: string, error?: string}}
 */
function resolveSafeLocalUploadPath(publicRoot, urlPath) {
  const raw = String(urlPath || '').trim();
  if (!raw) return { ok: false, error: '图片路径不能为空' };
  if (raw.indexOf('\0') !== -1) return { ok: false, error: '图片路径非法' };
  // 去掉查询串与锚点后再校验
  const cleanUrl = raw.split('?')[0].split('#')[0];
  let decoded = cleanUrl;
  try {
    decoded = decodeURIComponent(cleanUrl);
  } catch (e) {
    return { ok: false, error: '图片路径编码非法' };
  }
  if (decoded.indexOf('\0') !== -1 || decoded.indexOf('\\') !== -1 || decoded.indexOf('..') !== -1) {
    return { ok: false, error: '图片路径包含非法字符' };
  }
  const allowedPrefix = ALLOWED_UPLOAD_PREFIXES.find(prefix => decoded.startsWith(prefix));
  if (!allowedPrefix) {
    return { ok: false, error: '仅支持站内 AI 生图或画布上传图片' };
  }
  const uploadsRoot = path.resolve(publicRoot, 'uploads');
  const absPath = path.resolve(publicRoot, decoded.slice(1));
  if (!absPath.startsWith(uploadsRoot + path.sep)) {
    return { ok: false, error: '图片路径越界' };
  }
  if (!fs.existsSync(absPath)) {
    return { ok: false, error: '图片文件不存在' };
  }
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) return { ok: false, error: '目标不是有效文件' };
  } catch (e) {
    return { ok: false, error: '无法读取图片文件' };
  }
  return { ok: true, absPath, relUrl: decoded };
}

module.exports = {
  DEFAULT_PREFS,
  ALLOWED_WORKSPACES,
  ALLOWED_VIEWS,
  getUserImageUiPrefs,
  saveUserImageUiPrefs,
  resolveWorkspaceRedirect,
  resolveSafeLocalUploadPath
};
