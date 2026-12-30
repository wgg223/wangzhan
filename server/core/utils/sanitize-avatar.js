/**
 * 统一头像 URL 安全校验（防属性注入型存储 XSS）
 * 规则：
 *   - 本地路径：仅允许 /uploads/ 与 /assets/ 下的安全字符（字母数字 . _ - /），禁止 ..
 *   - 外部 URL：仅允许 https://（或可选 allowDataImage 下的 data:image/），不含引号/尖括号/空白/反斜杠
 *   - 其余一律视为非法，返回 ''（调用方回退默认头像）
 */
const DEFAULT_AVATAR_URL = '/assets/images/default-avatar.png';

function sanitizeAvatarUrl(value, opts = {}) {
  const v = String(value == null ? '' : value).trim();
  if (!v) return '';
  if (v.includes('..')) return '';
  if (opts.allowUploadsRoot) {
    if (/^\/(uploads|assets)\/[A-Za-z0-9._\-/]+$/.test(v)) return v;
  } else if (/^\/(uploads\/avatars|assets)\/[A-Za-z0-9._\-/]+$/.test(v)) {
    return v;
  }
  if (/^https:\/\/[A-Za-z0-9._~:/?#[\]@!$&()*+,;=%-]+$/.test(v)) return v;
  if (opts.allowHttp && /^http:\/\/[A-Za-z0-9._~:/?#[\]@!$&()*+,;=%-]+$/.test(v)) return v;
  if (opts.allowDataImage && /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(v)) return v;
  return '';
}

function avatarOf(user) {
  const raw = user && user.avatar ? String(user.avatar).trim() : '';
  return sanitizeAvatarUrl(raw, { allowUploadsRoot: true, allowHttp: true }) || DEFAULT_AVATAR_URL;
}

module.exports = { sanitizeAvatarUrl, avatarOf, DEFAULT_AVATAR_URL };
