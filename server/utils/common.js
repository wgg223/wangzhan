/**
 * 全站公共无状态纯工具函数库（收敛重复实现）
 */
'use strict';

const { formatBytes } = require('./format');
const { queryAll } = require('../config/database');
const { queryCache } = require('../config/cache');

function first(value) {
  return Array.isArray(value) ? (value[0] || '') : (value || '');
}

function toInt(value, fallback = 0) {
  const n = parseInt(value, 10);
  return Number.isNaN(n) ? fallback : n;
}

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

const HTML_ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const XML_ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, ch => HTML_ESCAPE_MAP[ch]);
}

function escXml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, ch => XML_ESCAPE_MAP[ch]);
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function extOfUrl(url) {
  const ext = (String(url || '').split('.').pop() || '').split('?')[0].toLowerCase();
  return ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext) ? ext : 'png';
}

function getSafeReturnTo(rawUrl, fallback = '/', maxLen = 1000) {
  const s = typeof rawUrl === 'string' ? rawUrl : '';
  if (
    s.length > 0 &&
    s.length <= maxLen &&
    s.startsWith('/') &&
    !s.startsWith('//') &&
    !s.includes('\\') &&
    !s.includes('://')
  ) {
    return s;
  }
  return fallback;
}

/**
 * 有界 Map 写入：到达上限前先清过期项，仍超上限则按 FIFO 淘汰最老条目，防止常驻进程内存泄漏。
 */
function boundedSet(map, key, val, maxSize = 5000, isExpiredFn = null) {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    if (typeof isExpiredFn === 'function') {
      for (const [k, v] of map.entries()) {
        if (isExpiredFn(v, k)) map.delete(k);
        if (map.size < maxSize) break;
      }
    }
    while (map.size >= maxSize) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }
  map.set(key, val);
  return val;
}

/** 短 TTL（默认 10s）SQLite 列表查询缓存 */
function cachedQuery(cacheKey, db, sql, params = [], ttlSeconds = 10) {
  const key = `${cacheKey}:${sql}:${JSON.stringify(params)}`;
  let result = queryCache.get(key);
  if (result === null) {
    result = queryAll(db, sql, params);
    queryCache.set(key, result, ttlSeconds);
  }
  return result;
}

/** 统一解析分页参数（页码 >= 1，limit 限制在 1..maxLimit） */
function parsePagination(query, defaultLimit = 20, maxLimit = 100) {
  const q = query || {};
  const page = Math.max(1, toInt(q.page, 1));
  const limit = Math.min(maxLimit, Math.max(1, toInt(q.limit, defaultLimit)));
  return { page, limit, offset: (page - 1) * limit };
}

module.exports = {
  first,
  toInt,
  num,
  esc,
  escXml,
  sleep,
  extOfUrl,
  formatSize: formatBytes,
  formatBytes,
  getSafeReturnTo,
  boundedSet,
  cachedQuery,
  parsePagination
};
