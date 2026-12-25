/**
 * AI 主动工具调用引擎（Function Calling / Active Tools）
 * 内置工具：
 *   1. search_chat_history：在当前会话历史（排除 hidden_from_ai）中按关键词检索原文片段
 *   2. random_draw：服务端 crypto.randomInt 真随机整数或候选池抽签
 *   3. web_search：Tavily 联网搜索（用户个人 Key 优先 → 后台全局开启时回退平台 Key）
 *   4. read_webpage：严格 SSRF 防护的公网网页正文读取（仅 http/https 公网 IP，≤512KB）
 */
const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const axios = require('axios');
const { queryAll } = require('../../../core/db/database');
const { resolveUserTavilyKey } = require('./provider');
const { getHiddenMessageSet } = require('./rp');

const MAX_TOOL_ROUNDS = 3;

function isPrivateOrBlockedIp(ip) {
  if (!ip || typeof ip !== 'string') return true;
  const lower = ip.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (lower === '::1' || lower === '::' || lower === 'localhost') return true;
  if (/^(fe80|fc|fd)/.test(lower)) return true;
  const mapped = lower.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateOrBlockedIp(mapped[1]);
  const parts = lower.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => Number.isNaN(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

async function assertPublicWebUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch (e) {
    throw new Error('网页 URL 格式无效');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http/https 网页链接');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('禁止访问内网或本地域名');
  }
  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) throw new Error('禁止访问私有或保留 IP 地址');
    return parsed.toString();
  }
  const addrs = await dns.promises.lookup(host, { all: true });
  if (!addrs || !addrs.length) throw new Error('域名解析失败');
  for (const addr of addrs) {
    if (isPrivateOrBlockedIp(addr.address)) {
      throw new Error('禁止访问解析到内网地址的域名');
    }
  }
  return parsed.toString();
}

const TOOL_DEFINITIONS = {
  search_chat_history: {
    type: 'function',
    function: {
      name: 'search_chat_history',
      description: 'Search earlier messages in the current conversation branch by keywords.',
      parameters: {
        type: 'object',
        properties: {
          keywords: {
            type: 'array',
            items: { type: 'string' },
            description: '1 to 5 keywords or short phrases to match in conversation history.'
          },
          limit: { type: 'integer', description: 'Max snippets to return (1-10, default 5).' }
        },
        required: ['keywords']
      }
    }
  },
  random_draw: {
    type: 'function',
    function: {
      name: 'random_draw',
      description: 'Generate a cryptographically fair random integer or pick randomly from candidates.',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['integer', 'pick'], description: 'integer for [min, max], pick for candidates list.' },
          min: { type: 'integer', description: 'Inclusive minimum integer (default 1).' },
          max: { type: 'integer', description: 'Inclusive maximum integer (default 100).' },
          candidates: { type: 'array', items: { type: 'string' }, description: 'Candidate names to draw from.' },
          count: { type: 'integer', description: 'How many distinct items to pick (default 1).' }
        },
        required: ['mode']
      }
    }
  },
  web_search: {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the live web for up-to-date facts or background information via Tavily.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query string.' },
          topic: { type: 'string', enum: ['general', 'news'], description: 'Optional search topic.' }
        },
        required: ['query']
      }
    }
  },
  read_webpage: {
    type: 'function',
    function: {
      name: 'read_webpage',
      description: 'Fetch and extract readable plain text from a public HTTP/HTTPS web page.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Public http/https URL.' }
        },
        required: ['url']
      }
    }
  }
};

function getActiveToolSchemas(db, userId, enabledList, webEnabledGlobal) {
  const enabled = Array.isArray(enabledList) ? enabledList : [];
  const tavily = resolveUserTavilyKey(db, userId);
  const canWeb = Boolean(tavily.apiKey) && (tavily.isOwn || webEnabledGlobal !== false);
  const schemas = [];
  if (enabled.includes('search_chat_history')) schemas.push(TOOL_DEFINITIONS.search_chat_history);
  if (enabled.includes('random_draw')) schemas.push(TOOL_DEFINITIONS.random_draw);
  if (enabled.includes('web_search') && canWeb) schemas.push(TOOL_DEFINITIONS.web_search);
  if (enabled.includes('read_webpage') && canWeb) schemas.push(TOOL_DEFINITIONS.read_webpage);
  return schemas;
}

function execSearchChatHistory(db, conv, args) {
  const kws = Array.isArray(args.keywords)
    ? args.keywords.map(k => String(k || '').trim().toLowerCase()).filter(Boolean).slice(0, 5)
    : [String(args.keywords || '').trim().toLowerCase()].filter(Boolean);
  if (!kws.length) return { matches: [], note: '未提供有效关键词' };
  const limit = Math.min(Math.max(parseInt(args.limit, 10) || 5, 1), 10);
  const branchId = conv.current_branch_id || 0;
  const hiddenSet = getHiddenMessageSet(db, conv.id);
  const rows = queryAll(db,
    "SELECT id, role, content FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND role IN ('user','assistant') AND (is_active = 1 OR is_active IS NULL) ORDER BY id ASC",
    [conv.id, branchId]
  ).filter(r => !hiddenSet.has(r.id));

  const matches = [];
  rows.forEach((m, idx) => {
    const raw = String(m.content || '');
    const lower = raw.toLowerCase();
    const hitCount = kws.filter(k => lower.includes(k)).length;
    if (hitCount > 0) {
      matches.push({
        floor: idx + 1,
        role: m.role,
        hitCount,
        snippet: raw.slice(0, 320)
      });
    }
  });
  matches.sort((a, b) => b.hitCount - a.hitCount || b.floor - a.floor);
  return { totalMatched: matches.length, matches: matches.slice(0, limit) };
}

function execRandomDraw(args) {
  const mode = args.mode === 'pick' ? 'pick' : 'integer';
  if (mode === 'pick') {
    const unique = Array.from(new Set((Array.isArray(args.candidates) ? args.candidates : [])
      .map(s => String(s || '').trim()).filter(Boolean)));
    if (!unique.length) return { ok: false, error: '候选项列表为空' };
    const count = Math.min(Math.max(parseInt(args.count, 10) || 1, 1), unique.length);
    const pool = unique.slice();
    const picked = [];
    for (let i = 0; i < count; i++) {
      const idx = crypto.randomInt(0, pool.length);
      picked.push(pool.splice(idx, 1)[0]);
    }
    return { ok: true, mode: 'pick', picked, poolSize: unique.length };
  }
  let min = parseInt(args.min, 10);
  let max = parseInt(args.max, 10);
  if (Number.isNaN(min)) min = 1;
  if (Number.isNaN(max)) max = 100;
  if (min > max) [min, max] = [max, min];
  if (max - min > 1000000) max = min + 1000000;
  const value = crypto.randomInt(min, max + 1);
  return { ok: true, mode: 'integer', min, max, value };
}

async function execWebSearch(db, userId, args) {
  const query = String(args.query || '').trim().slice(0, 300);
  if (!query) return { ok: false, error: '搜索关键词为空' };
  const tavily = resolveUserTavilyKey(db, userId);
  if (!tavily.apiKey) return { ok: false, error: '未配置 Tavily 搜索密钥' };
  const resp = await axios.post('https://api.tavily.com/search', {
    api_key: tavily.apiKey,
    query,
    topic: args.topic === 'news' ? 'news' : 'general',
    max_results: 5,
    include_answer: true
  }, { timeout: 12000 });
  const data = resp.data || {};
  const results = Array.isArray(data.results)
    ? data.results.slice(0, 5).map(r => ({
      title: String(r.title || '').slice(0, 120),
      url: String(r.url || ''),
      content: String(r.content || '').slice(0, 400)
    }))
    : [];
  return { ok: true, answer: String(data.answer || '').slice(0, 600), results };
}

function stripHtmlToText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

async function execReadWebpage(args) {
  const safeUrl = await assertPublicWebUrl(args.url);
  const resp = await axios.get(safeUrl, {
    timeout: 10000,
    maxContentLength: 512 * 1024,
    maxBodyLength: 512 * 1024,
    maxRedirects: 2,
    responseType: 'text',
    headers: { 'User-Agent': 'this-web-rp-reader/1.0' }
  });
  const text = stripHtmlToText(resp.data).slice(0, 3500);
  return { ok: true, url: safeUrl, text };
}

async function executeToolCall(db, userId, conv, toolCall) {
  const fnName = toolCall && toolCall.function && toolCall.function.name;
  let args = {};
  try {
    args = JSON.parse((toolCall && toolCall.function && toolCall.function.arguments) || '{}') || {};
  } catch (e) {
    args = {};
  }
  try {
    if (fnName === 'search_chat_history') return execSearchChatHistory(db, conv, args);
    if (fnName === 'random_draw') return execRandomDraw(args);
    if (fnName === 'web_search') return await execWebSearch(db, userId, args);
    if (fnName === 'read_webpage') return await execReadWebpage(args);
    return { ok: false, error: '未知工具: ' + fnName };
  } catch (err) {
    return { ok: false, error: err.message || '工具执行失败' };
  }
}

module.exports = {
  MAX_TOOL_ROUNDS,
  TOOL_DEFINITIONS,
  isPrivateOrBlockedIp,
  assertPublicWebUrl,
  getActiveToolSchemas,
  execSearchChatHistory,
  execRandomDraw,
  executeToolCall
};
