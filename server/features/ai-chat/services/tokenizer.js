/**
 * 精确 Tokenizer 计量服务（基于纯 JS BPE `gpt-tokenizer`，零原生编译依赖）
 * - OpenAI / DeepSeek / 通用模型：精确 BPE token 计数
 * - Claude / Gemini / Qwen 等：BPE + 家族校准系数
 * - 内置轻量 LRU 缓存（避免大上下文/世界书反复分词）
 */
let gptEncode = null;
try {
  const pkg = require('gpt-tokenizer');
  if (pkg && typeof pkg.encode === 'function') gptEncode = pkg.encode;
} catch (e) {
  gptEncode = null;
}

const cache = new Map();
const CACHE_LIMIT = 1000;

function fallbackEstimate(str) {
  let tokens = 0;
  const cjk = (str.match(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  tokens += cjk * 1.5;
  const emoji = (str.match(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{2600}-\u{26FF}]/gu) || []).length;
  tokens += emoji * 2;
  const nums = str.match(/\d+/g) || [];
  nums.forEach(n => { tokens += Math.ceil(n.length / 3.5); });
  const rest = str
    .replace(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/g, '')
    .replace(/\d+/g, '');
  const words = rest.match(/[a-zA-Z]+/g) || [];
  tokens += words.length * 1.3;
  const punct = (str.match(/[.,!?;:'"()[\]{}<>/\\|`~@#$%^&*_+=-]/g) || []).length;
  tokens += punct;
  const ws = (str.match(/\s/g) || []).length;
  tokens += ws * 0.3;
  return Math.ceil(tokens);
}

function getCalibrationFactor(modelKey) {
  const mk = String(modelKey || '').toLowerCase();
  if (/claude/i.test(mk)) return 1.05;
  if (/gemini/i.test(mk)) return 0.96;
  if (/qwen|glm|moonshot|kimi/i.test(mk)) return 0.98;
  return 1.0;
}

function countTokens(text, modelKey) {
  if (!text) return 0;
  const str = String(text);
  const factor = getCalibrationFactor(modelKey);
  const cacheKey = `${str.length}:${str.slice(0, 24)}:${str.slice(-16)}:${factor}`;
  if (cache.has(cacheKey)) {
    const hit = cache.get(cacheKey);
    cache.delete(cacheKey);
    cache.set(cacheKey, hit);
    return hit;
  }
  let count;
  if (gptEncode) {
    try {
      const raw = gptEncode(str).length;
      count = Math.max(1, Math.round(raw * factor));
    } catch (e) {
      count = fallbackEstimate(str);
    }
  } else {
    count = fallbackEstimate(str);
  }
  if (cache.size >= CACHE_LIMIT) {
    const first = cache.keys().next().value;
    cache.delete(first);
  }
  cache.set(cacheKey, count);
  return count;
}

function countMessagesTokens(messages, modelKey) {
  const list = Array.isArray(messages) ? messages : [];
  let total = 0;
  list.forEach(m => {
    if (!m) return;
    total += 4; // per-message framing overhead
    if (Array.isArray(m.content)) {
      m.content.forEach(p => {
        if (!p) return;
        if (p.type === 'text') total += countTokens(p.text || '', modelKey);
        else if (p.type === 'image_url') total += 256;
      });
    } else {
      total += countTokens(m.content || '', modelKey);
    }
  });
  return total;
}

function isExactTokenizerAvailable() {
  return Boolean(gptEncode);
}

module.exports = {
  countTokens,
  countMessagesTokens,
  getCalibrationFactor,
  isExactTokenizerAvailable
};
