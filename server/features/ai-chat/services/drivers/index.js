/**
 * 多协议 LLM 驱动注册表
 * 统一路由 OpenAI 兼容 / Anthropic 原生 / Gemini 原生 / Ollama 原生，新增协议不改路由
 */
const openai = require('./openai');
const anthropic = require('./anthropic');
const gemini = require('./gemini');
const ollama = require('./ollama');

const registry = new Map([
  ['openai', openai],
  ['anthropic', anthropic],
  ['gemini', gemini],
  ['ollama', ollama]
]);

function registerDriver(protocol, driver) {
  if (!protocol || !driver) return;
  registry.set(String(protocol).toLowerCase(), driver);
}

function detectProtocol(modelInfo) {
  if (!modelInfo) return 'openai';
  const explicit = String(modelInfo.protocol || '').trim().toLowerCase();
  if (explicit && registry.has(explicit)) return explicit;
  const pv = String(modelInfo.provider || '').trim().toLowerCase();
  const ep = String(modelInfo.api_endpoint || '').trim().toLowerCase();
  // 端点显式走了 OpenAI 兼容路径时优先使用 OpenAI 驱动
  if (/\/openai(\/|$)|\/compatible-mode\//i.test(ep)) return 'openai';
  if (pv === 'anthropic' || pv === 'claude' || /api\.anthropic\.com/i.test(ep)) return 'anthropic';
  if (pv === 'gemini' || pv === 'google' || /generativelanguage\.googleapis\.com/i.test(ep)) return 'gemini';
  if (pv === 'ollama' || /:11434(\/|$)/i.test(ep)) return 'ollama';
  return 'openai';
}

function resolveDriver(modelInfo) {
  const proto = detectProtocol(modelInfo);
  return registry.get(proto) || openai;
}

function listProtocols() {
  return Array.from(registry.keys());
}

module.exports = {
  registerDriver,
  detectProtocol,
  resolveDriver,
  listProtocols
};
