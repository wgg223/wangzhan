/**
 * 全站主题与个性化自定义引擎（服务端单一事实来源）
 * 职责：
 *   - 定义默认大厂极简主题配置与合法枚举/色板白名单
 *   - 对管理员全站配置、用户个人覆盖、方案槽位、后台侧边栏状态进行严格规范化
 *   - 对全站/个人自定义 CSS 进行安全清洗（防 </style>、@import、expression、javascript:、data:text/html 等）
 *   - 读写 user_theme_prefs 伴生表（零 ALTER TABLE）
 */

const { queryOne, saveDatabase } = require('../config/database');

const STYLE_PRESETS = ['enterprise', 'editorial', 'glass', 'anime'];
const THEME_MODES = ['system', 'light', 'dark'];
const RADIUS_OPTIONS = ['sharp', 'default', 'rounded'];
const DENSITY_OPTIONS = ['compact', 'comfortable', 'spacious'];
const FONT_OPTIONS = [
  'default', 'zysdmycy', 'bcmhtt', 'pingfang', 'yahei', 'songti',
  'heiti', 'kaiti', 'fangsong', 'yuanti', 'lishu', 'serif', 'mono'
];
const FONT_SCALES = ['90', '100', '108', '115'];
const CONTENT_WIDTHS = ['1200', '1400', 'full'];
const NAV_STYLES = ['glass', 'minimal', 'compact'];
const BG_TYPES = ['solid', 'gradient', 'image'];
const GRADIENT_KEYS = ['slate', 'ocean', 'aurora', 'sunset', 'midnight'];
const MOTION_OPTIONS = ['full', 'reduced', 'none'];
const ADMIN_SIDEBAR_OPTIONS = ['auto', 'dark', 'light'];

const MAX_SITE_CSS_LEN = 32768;
const MAX_USER_CSS_LEN = 16384;
const MAX_PRESETS = 8;
const MAX_PINNED_NAV = 12;

const ACCENT_PALETTE = [
  { hex: '#2563eb', name: '科技蓝' },
  { hex: '#4f46e5', name: '线性紫' },
  { hex: '#059669', name: '翡翠绿' },
  { hex: '#18181b', name: '石墨黑' },
  { hex: '#d97706', name: '暖琥珀' },
  { hex: '#e11d48', name: '珊瑚红' },
  { hex: '#0891b2', name: '青瓷青' },
  { hex: '#ec4899', name: '樱花粉' }
];

const DEFAULT_SITE_THEME = Object.freeze({
  preset: 'enterprise',
  defaultMode: 'system',
  accent: '#2563eb',
  radius: 'default',
  density: 'comfortable',
  font: 'default',
  fontScale: '100',
  contentWidth: '1200',
  navStyle: 'glass',
  bgType: 'solid',
  bgValue: '',
  bgOpacity: 18,
  bgBlur: 0,
  motion: 'full',
  adminSidebar: 'auto',
  allowUserCustomize: true,
  allowUserCustomCss: true
});

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function pickEnum(val, list, fallback) {
  const s = typeof val === 'string' ? val.trim() : '';
  return list.includes(s) ? s : fallback;
}

function normalizeHex(val, fallback) {
  const s = typeof val === 'string' ? val.trim() : '';
  return HEX_RE.test(s) ? s.toLowerCase() : fallback;
}

function clampInt(val, min, max, fallback) {
  const n = parseInt(val, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseBool(val, fallback) {
  if (val === true || val === 1 || val === '1' || val === 'true' || val === 'on') return true;
  if (val === false || val === 0 || val === '0' || val === 'false' || val === 'off') return false;
  return fallback;
}

/**
 * 校验背景图 URL / 渐变键（阻止 javascript:、data: 等不安全协议）
 */
function sanitizeBgValue(bgType, rawVal) {
  const val = typeof rawVal === 'string' ? rawVal.trim() : '';
  if (bgType === 'gradient') {
    return GRADIENT_KEYS.includes(val) ? val : 'slate';
  }
  if (bgType === 'image') {
    if (!val) return '';
    if (val.length > 500) return '';
    // 禁止包含括号、引号、反斜杠、换行等破坏 CSS url(...) 的字符
    if (/['"()\\<>\r\n]/.test(val)) return '';
    if (/^\/(uploads|assets|images)\/[\w\-./%]+$/i.test(val)) return val;
    if (/^https?:\/\/[^\s]+$/i.test(val)) return val;
    return '';
  }
  return '';
}

function parseJsonSafe(raw, fallback) {
  if (!raw) return fallback;
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch (e) {
    return fallback;
  }
}

/**
 * 规范化全站默认主题配置（总是返回完整字段）
 */
function normalizeSiteTheme(raw) {
  const src = parseJsonSafe(raw, {});
  const bgType = pickEnum(src.bgType, BG_TYPES, DEFAULT_SITE_THEME.bgType);
  return {
    preset: pickEnum(src.preset, STYLE_PRESETS, DEFAULT_SITE_THEME.preset),
    defaultMode: pickEnum(src.defaultMode, THEME_MODES, DEFAULT_SITE_THEME.defaultMode),
    accent: normalizeHex(src.accent, DEFAULT_SITE_THEME.accent),
    radius: pickEnum(src.radius, RADIUS_OPTIONS, DEFAULT_SITE_THEME.radius),
    density: pickEnum(src.density, DENSITY_OPTIONS, DEFAULT_SITE_THEME.density),
    font: pickEnum(src.font, FONT_OPTIONS, DEFAULT_SITE_THEME.font),
    fontScale: pickEnum(src.fontScale !== undefined ? String(src.fontScale) : '', FONT_SCALES, DEFAULT_SITE_THEME.fontScale),
    contentWidth: pickEnum(src.contentWidth !== undefined ? String(src.contentWidth) : '', CONTENT_WIDTHS, DEFAULT_SITE_THEME.contentWidth),
    navStyle: pickEnum(src.navStyle, NAV_STYLES, DEFAULT_SITE_THEME.navStyle),
    bgType,
    bgValue: sanitizeBgValue(bgType, src.bgValue),
    bgOpacity: clampInt(src.bgOpacity, 0, 85, DEFAULT_SITE_THEME.bgOpacity),
    bgBlur: clampInt(src.bgBlur, 0, 24, DEFAULT_SITE_THEME.bgBlur),
    motion: pickEnum(src.motion, MOTION_OPTIONS, DEFAULT_SITE_THEME.motion),
    adminSidebar: pickEnum(src.adminSidebar, ADMIN_SIDEBAR_OPTIONS, DEFAULT_SITE_THEME.adminSidebar),
    allowUserCustomize: parseBool(src.allowUserCustomize, DEFAULT_SITE_THEME.allowUserCustomize),
    allowUserCustomCss: parseBool(src.allowUserCustomCss, DEFAULT_SITE_THEME.allowUserCustomCss)
  };
}

/**
 * 规范化用户个人主题覆盖对象（仅保留合法传入字段，避免覆盖管理员默认值）
 */
function normalizeUserThemePatch(raw) {
  const src = parseJsonSafe(raw, {});
  const out = {};
  if (src.preset !== undefined && STYLE_PRESETS.includes(src.preset)) out.preset = src.preset;
  if (src.mode !== undefined && THEME_MODES.includes(src.mode)) out.mode = src.mode;
  if (src.accent !== undefined && HEX_RE.test(String(src.accent).trim())) {
    out.accent = String(src.accent).trim().toLowerCase();
  }
  if (src.radius !== undefined && RADIUS_OPTIONS.includes(src.radius)) out.radius = src.radius;
  if (src.density !== undefined && DENSITY_OPTIONS.includes(src.density)) out.density = src.density;
  if (src.font !== undefined && FONT_OPTIONS.includes(src.font)) out.font = src.font;
  if (src.fontScale !== undefined && FONT_SCALES.includes(String(src.fontScale))) out.fontScale = String(src.fontScale);
  if (src.contentWidth !== undefined && CONTENT_WIDTHS.includes(String(src.contentWidth))) out.contentWidth = String(src.contentWidth);
  if (src.navStyle !== undefined && NAV_STYLES.includes(src.navStyle)) out.navStyle = src.navStyle;
  if (src.bgType !== undefined && BG_TYPES.includes(src.bgType)) {
    out.bgType = src.bgType;
    if (src.bgValue !== undefined) out.bgValue = sanitizeBgValue(src.bgType, src.bgValue);
  } else if (src.bgValue !== undefined) {
    out.bgValue = sanitizeBgValue('image', src.bgValue);
  }
  if (src.bgOpacity !== undefined) out.bgOpacity = clampInt(src.bgOpacity, 0, 85, 18);
  if (src.bgBlur !== undefined) out.bgBlur = clampInt(src.bgBlur, 0, 24, 0);
  if (src.motion !== undefined && MOTION_OPTIONS.includes(src.motion)) out.motion = src.motion;
  if (src.adminSidebar !== undefined && ADMIN_SIDEBAR_OPTIONS.includes(src.adminSidebar)) out.adminSidebar = src.adminSidebar;
  return out;
}

/**
 * 规范化用户保存的主题方案槽位（最多 8 个）
 */
function normalizePresets(raw) {
  const parsed = typeof raw === 'string' ? parseJsonSafe(raw, []) : raw;
  if (!Array.isArray(parsed)) return [];
  const out = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').trim().slice(0, 32);
    if (!name) continue;
    const id = String(item.id || `preset_${Date.now()}_${out.length}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
    out.push({
      id: id || `preset_${out.length}`,
      name,
      config: normalizeUserThemePatch(item.config || {}),
      updatedAt: String(item.updatedAt || new Date().toISOString()).slice(0, 32)
    });
    if (out.length >= MAX_PRESETS) break;
  }
  return out;
}

/**
 * 规范化后台侧边栏个人偏好（折叠状态、折叠分组、常用收藏菜单路径）
 */
function normalizeAdminNav(raw) {
  const src = parseJsonSafe(raw, {});
  const collapsed = Boolean(src.collapsed);
  const collapsedGroups = Array.isArray(src.collapsedGroups)
    ? [...new Set(src.collapsedGroups.map(g => String(g || '').trim().slice(0, 32)).filter(Boolean))].slice(0, 12)
    : [];
  const pinned = Array.isArray(src.pinned)
    ? [...new Set(
      src.pinned
        .map(p => String(p || '').trim())
        .filter(p => /^\/(admin|permissions)(\/[\w\-/]*)?$/.test(p) && p.length <= 80)
    )].slice(0, MAX_PINNED_NAV)
    : [];
  return { collapsed, collapsedGroups, pinned };
}

/**
 * 安全清洗自定义 CSS（阻止 XSS / 样式逃逸 / 外部资源劫持）
 */
function sanitizeCustomCss(raw, maxLen = MAX_SITE_CSS_LEN) {
  if (raw == null) return '';
  let css = String(raw).replace(/\0/g, '').trim();
  if (!css) return '';
  if (css.length > maxLen) css = css.slice(0, maxLen);

  // 移除 HTML 标签闭合与注释边界（防止逃逸 <style> 标签）
  css = css.replace(/<\/?\s*style\b[^>]*>/gi, '');
  css = css.replace(/<!--|-->/g, '');
  css = css.replace(/[<>]/g, '');

  // 移除危险 at-rules 与表达式/协议
  css = css.replace(/@import\b[^;\n]*;?/gi, '');
  css = css.replace(/@charset\b[^;\n]*;?/gi, '');
  css = css.replace(/expression\s*\(/gi, '/* blocked */(');
  css = css.replace(/(?:java|vb)script\s*:/gi, '/* blocked */:');
  css = css.replace(/behavior\s*:/gi, '/* blocked */:');
  css = css.replace(/-moz-binding\s*:/gi, '/* blocked */:');
  css = css.replace(/url\s*\(\s*['"]?\s*data\s*:\s*text\/html[^)]*\)/gi, 'none');

  return css.trim();
}

/**
 * 从 settings 对象读取全站默认主题与自定义 CSS
 */
function getSiteThemeData(settings) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const siteTheme = normalizeSiteTheme(s.site_theme_config || {});
  const siteCustomCss = sanitizeCustomCss(s.site_custom_css || '', MAX_SITE_CSS_LEN);
  return { siteTheme, siteCustomCss };
}

/**
 * 读取用户云端主题偏好（user_theme_prefs 伴生表）
 */
function getUserThemePrefs(db, userId) {
  const uid = parseInt(userId, 10);
  if (!db || !Number.isFinite(uid) || uid <= 0) return null;
  try {
    const row = queryOne(
      db,
      'SELECT theme_json, custom_css, presets_json, admin_nav_json, updated_at FROM user_theme_prefs WHERE user_id = ?',
      [uid]
    );
    if (!row) {
      return {
        theme: {},
        customCss: '',
        presets: [],
        adminNav: { collapsed: false, collapsedGroups: [], pinned: [] },
        updatedAt: null
      };
    }
    return {
      theme: normalizeUserThemePatch(row.theme_json),
      customCss: sanitizeCustomCss(row.custom_css || '', MAX_USER_CSS_LEN),
      presets: normalizePresets(row.presets_json),
      adminNav: normalizeAdminNav(row.admin_nav_json),
      updatedAt: row.updated_at || null
    };
  } catch (e) {
    // 兼容尚未建表的单元测试或异常场景
    return null;
  }
}

/**
 * 保存/更新用户云端主题偏好（按字段增量合并）
 */
function saveUserThemePrefs(db, userId, payload = {}) {
  const uid = parseInt(userId, 10);
  if (!db || !Number.isFinite(uid) || uid <= 0) {
    throw new Error('无效的用户 ID');
  }
  const current = getUserThemePrefs(db, uid) || {
    theme: {},
    customCss: '',
    presets: [],
    adminNav: { collapsed: false, collapsedGroups: [], pinned: [] }
  };

  const nextTheme = payload.theme !== undefined
    ? normalizeUserThemePatch(payload.replaceTheme ? payload.theme : { ...current.theme, ...payload.theme })
    : current.theme;
  const nextCss = payload.customCss !== undefined
    ? sanitizeCustomCss(payload.customCss, MAX_USER_CSS_LEN)
    : current.customCss;
  const nextPresets = payload.presets !== undefined
    ? normalizePresets(payload.presets)
    : current.presets;
  const nextAdminNav = payload.adminNav !== undefined
    ? normalizeAdminNav({ ...current.adminNav, ...payload.adminNav })
    : current.adminNav;

  db.run(
    `INSERT INTO user_theme_prefs (user_id, theme_json, custom_css, presets_json, admin_nav_json, updated_at)
     VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id) DO UPDATE SET
       theme_json = excluded.theme_json,
       custom_css = excluded.custom_css,
       presets_json = excluded.presets_json,
       admin_nav_json = excluded.admin_nav_json,
       updated_at = CURRENT_TIMESTAMP`,
    [
      uid,
      JSON.stringify(nextTheme),
      nextCss,
      JSON.stringify(nextPresets),
      JSON.stringify(nextAdminNav)
    ]
  );
  saveDatabase();

  return {
    theme: nextTheme,
    customCss: nextCss,
    presets: nextPresets,
    adminNav: nextAdminNav
  };
}

/**
 * 重置用户个性化外观（保留后台侧边栏导航收藏与折叠状态）
 */
function resetUserThemePrefs(db, userId) {
  const uid = parseInt(userId, 10);
  if (!db || !Number.isFinite(uid) || uid <= 0) {
    throw new Error('无效的用户 ID');
  }
  return saveUserThemePrefs(db, uid, {
    theme: {},
    replaceTheme: true,
    customCss: ''
  });
}

/**
 * 将对象安全序列化为内联 <script> 可直接输出的 JSON 字符串
 */
function serializeForScript(obj) {
  return JSON.stringify(obj || {})
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

module.exports = {
  STYLE_PRESETS,
  THEME_MODES,
  RADIUS_OPTIONS,
  DENSITY_OPTIONS,
  FONT_OPTIONS,
  FONT_SCALES,
  CONTENT_WIDTHS,
  NAV_STYLES,
  BG_TYPES,
  GRADIENT_KEYS,
  MOTION_OPTIONS,
  ADMIN_SIDEBAR_OPTIONS,
  ACCENT_PALETTE,
  DEFAULT_SITE_THEME,
  MAX_SITE_CSS_LEN,
  MAX_USER_CSS_LEN,
  MAX_PRESETS,
  MAX_PINNED_NAV,
  normalizeSiteTheme,
  normalizeUserThemePatch,
  normalizePresets,
  normalizeAdminNav,
  sanitizeCustomCss,
  sanitizeBgValue,
  getSiteThemeData,
  getUserThemePrefs,
  saveUserThemePrefs,
  resetUserThemePrefs,
  serializeForScript
};
