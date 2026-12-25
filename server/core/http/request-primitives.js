/**
 * Core HTTP 请求参数防呆原语
 * 统一处理分页上下限、布尔解析、保留 0 值的数值解析、ID 数组校验与字符串数组清洗。
 */

function parsePagination(query = {}, opts = {}) {
  const defaultLimit = Number.isInteger(opts.defaultLimit) && opts.defaultLimit > 0 ? opts.defaultLimit : 20;
  const maxLimit = Number.isInteger(opts.maxLimit) && opts.maxLimit > 0 ? opts.maxLimit : 100;

  const rawPage = parseInt(query.page, 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;

  const rawLimit = parseInt(query.limit, 10);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1
    ? Math.min(rawLimit, maxLimit)
    : defaultLimit;

  const rawOffset = parseInt(query.offset, 10);
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0
    ? rawOffset
    : (page - 1) * limit;

  return { page, limit, offset };
}

function parseBool(val, fallback = false) {
  if (val === undefined || val === null || val === '') return fallback;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const s = String(val).trim().toLowerCase();
  if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return true;
  if (s === '0' || s === 'false' || s === 'no' || s === 'off') return false;
  return fallback;
}

function parseIntSafe(val, fallback = 0, min = -Infinity, max = Infinity) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = typeof val === 'number' ? Math.trunc(val) : parseInt(String(val).trim(), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseFloatSafe(val, fallback = 0, min = -Infinity, max = Infinity) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = typeof val === 'number' ? val : parseFloat(String(val).trim());
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function validateIdList(raw, opts = {}) {
  const max = Number.isInteger(opts.max) && opts.max > 0 ? opts.max : 500;
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const ids = [];
  for (const item of raw) {
    const id = parseInt(item, 10);
    if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
      if (ids.length >= max) break;
    }
  }
  return ids;
}

function sanitizeStringArray(raw, opts = {}) {
  const max = Number.isInteger(opts.max) && opts.max > 0 ? opts.max : 100;
  const maxLen = Number.isInteger(opts.maxLen) && opts.maxLen > 0 ? opts.maxLen : 120;
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, maxLen);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= max) break;
  }
  return out;
}

module.exports = {
  parsePagination,
  parseBool,
  parseIntSafe,
  parseFloatSafe,
  validateIdList,
  sanitizeStringArray
};
