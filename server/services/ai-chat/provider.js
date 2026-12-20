/**
 * AI 聊天模型提供方：模型解析 + OpenAI 兼容 chat/completions 调用（流式/非流式）+ embeddings
 * 模型优先级：用户自建 ai_models(user_id=当前用户) → 后台全局 ai_models(user_id IS NULL)
 *            → settings.ai_default_model → 免费 Pollinations 兜底
 */
const dns = require('dns');
const net = require('net');
const axios = require('axios');
const { queryAll, queryOne } = require('../../config/database');
const { getSettings } = require('../../utils/settings');
const { decrypt } = require('../../config/crypto-secure');
const { normalizeError } = require('./utils');
const { boundedSet } = require('../../utils/common');

const POLLINATIONS_ENDPOINT = 'https://text.pollinations.ai/openai';

// 记录不支持 stream_options.include_usage 的端点（30 分钟 TTL，避免每次多发一次 400 往返）
const noStreamOptionsEndpoints = new Map();
const NO_STREAM_OPTS_TTL = 30 * 60 * 1000;

function shouldSendStreamOptions(url) {
  const ts = noStreamOptionsEndpoints.get(url);
  if (!ts) return true;
  if (Date.now() - ts >= NO_STREAM_OPTS_TTL) {
    noStreamOptionsEndpoints.delete(url);
    return true;
  }
  return false;
}

function markNoStreamOptions(url) {
  const now = Date.now();
  boundedSet(noStreamOptionsEndpoints, url, now, 200, v => now - v >= NO_STREAM_OPTS_TTL);
}

// 统一归一化 usage 字段（兼容 OpenAI / DeepSeek / Anthropic 代理的 cached_tokens 与 reasoning_tokens）
function normalizeUsage(u) {
  if (!u || typeof u !== 'object') return null;
  const prompt = Number(u.prompt_tokens) || 0;
  const completion = Number(u.completion_tokens) || 0;
  const total = Number(u.total_tokens) || (prompt + completion);
  const cached = Number(
    (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) ||
    u.prompt_cache_hit_tokens ||
    u.cached_tokens || 0
  );
  const reasoning = Number(
    (u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens) ||
    u.reasoning_tokens || 0
  );
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: total,
    cached_tokens: cached,
    reasoning_tokens: reasoning
  };
}

const BLOCKED_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata.aws.internal',
  '169.254.169.254',
  'fd00:ec2::254'
]);

function isBlockedMetadataIP(ip) {
  if (!ip || typeof ip !== 'string') return false;
  const lower = ip.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (lower === 'fd00:ec2::254') return true;
  if (/^fe[89ab]/.test(lower)) return true; // fe80::/10 链路本地
  // 点分 IPv4-mapped / compatible
  const mappedDot = lower.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (mappedDot) return isBlockedMetadataIP(mappedDot[1]);
  // 十六进制 IPv4-mapped（如 ::ffff:a9fe:a9fe）
  const mappedHex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isBlockedMetadataIP(v4);
  }
  const nat64Dot = lower.match(/^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/);
  if (nat64Dot) return isBlockedMetadataIP(nat64Dot[1]);
  const nat64Hex = lower.match(/^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (nat64Hex) {
    const hi = parseInt(nat64Hex[1], 16);
    const lo = parseInt(nat64Hex[2], 16);
    const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isBlockedMetadataIP(v4);
  }
  // 169.254.0.0/16 云元数据与链路本地
  const parts = lower.split('.');
  if (parts.length === 4 && Number(parts[0]) === 169 && Number(parts[1]) === 254) {
    return true;
  }
  return false;
}

/**
 * 校验模型 API 端点 URL（允许 localhost/内网 Ollama 等本地服务，拦截协议滥用、凭据与云元数据/链路本地地址）
 * @param {string} endpoint
 * @returns {Promise<URL>}
 */
async function validateProviderEndpoint(endpoint) {
  const raw = String(endpoint || '').trim();
  if (!raw) throw Object.assign(new Error('请先填写 API 端点'), { status: 400 });
  let parsed;
  try {
    parsed = new URL(raw);
  } catch (e) {
    throw Object.assign(new Error('API 端点 URL 格式不正确'), { status: 400 });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw Object.assign(new Error('API 端点仅支持 http/https 协议'), { status: 400 });
  }
  if (parsed.username || parsed.password) {
    throw Object.assign(new Error('API 端点不允许包含账号密码'), { status: 400 });
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || BLOCKED_METADATA_HOSTS.has(host) || isBlockedMetadataIP(host)) {
    throw Object.assign(new Error('禁止访问云元数据或链路本地地址'), { status: 400 });
  }
  if (!net.isIP(host) && host !== 'localhost') {
    try {
      const addrs = await dns.promises.lookup(host, { all: true });
      for (const item of addrs) {
        if (item && item.address && isBlockedMetadataIP(item.address)) {
          throw Object.assign(new Error('禁止访问解析为云元数据或链路本地的域名'), { status: 400 });
        }
      }
    } catch (e) {
      if (e && e.status === 400) throw e;
      // 离线/代理场景下 DNS 不可达时交由下游网络层处理
    }
  }
  return parsed;
}

/**
 * 解析当前用户可用的模型配置
 * @param {Object} db
 * @param {number} userId
 * @param {string} [convModel] 会话指定模型 model_key（空则按默认优先级）
 * @returns {Object|null} { id, name, provider, model_key, api_endpoint, api_key, max_tokens, temperature }
 */
function resolveModel(db, userId, convModel) {
  const settings = getSettings(db);
  const allowUserModels = String(settings.ai_allow_user_models || '1') !== '0';

  let rows;
  if (allowUserModels && userId) {
    rows = queryAll(db, `SELECT * FROM ai_models WHERE is_enabled = 1 AND (user_id = ? OR user_id IS NULL)
      ORDER BY is_default DESC, sort_order ASC, id ASC`, [userId]);
  } else {
    rows = queryAll(db, 'SELECT * FROM ai_models WHERE is_enabled = 1 AND user_id IS NULL ORDER BY is_default DESC, sort_order ASC, id ASC');
  }

  // 会话指定模型：按 model_key 匹配，用户自建优先于全局
  const convModelKey = String(convModel || '').trim();
  if (convModelKey) {
    const userRow = rows.find(r => String(r.user_id) === String(userId) && r.model_key === convModelKey);
    const globalRow = userRow ? null : rows.find(r => (r.user_id === null || r.user_id === undefined) && r.model_key === convModelKey);
    if (userRow || globalRow) return modelInfoFromRow(userRow || globalRow);
  }

  const defaultModelKey = String(settings.ai_default_model || '').trim();

  // 1. 优先级最高的行；2. model_key 匹配默认设置的行；3. 任意启用行
  let row = rows[0] || null;
  if (defaultModelKey && rows.length > 1) {
    const matched = rows.find(r => r.model_key === defaultModelKey);
    if (matched) row = matched;
  }
  if (!row) row = rows[0] || null;

  if (row) return modelInfoFromRow(row);

  // 3. settings.ai_default_model（无对应行时，作为 pollinations 免费兜底模型名）
  // 4. 完全无配置 → Pollinations 免费接口
  return {
    id: null,
    name: 'Pollinations',
    provider: 'pollinations',
    model_key: defaultModelKey || 'openai',
    api_endpoint: POLLINATIONS_ENDPOINT,
    api_key: null,
    max_tokens: 4096,
    temperature: 0.7,
    owner_id: null,
    is_own: false
  };
}

function modelInfoFromRow(row) {
  return {
    id: row.id,
    name: row.name || row.model_key,
    provider: row.provider || 'openai',
    model_key: row.model_key,
    api_endpoint: row.api_endpoint || '',
    api_key: decrypt(row.api_key || '') || null,
    max_tokens: parseInt(row.max_tokens, 10) || 4096,
    temperature: parseFloat(row.temperature) || 0.7,
    // 用户自填模型（user_id 非空）= 走自己的 API，不受站内配额/条数限制
    owner_id: row.user_id != null ? row.user_id : null,
    is_own: row.user_id != null
  };
}

/**
 * 获取 OpenAI 兼容 /models 模型列表（用户填写 API Key / 端点后自动拉取可用模型）
 * @param {string} apiEndpoint - OpenAI 兼容端点（如 https://api.deepseek.com/v1）
 * @param {string|null} apiKey - Bearer Key（可为空，部分免费端点无需 Key）
 * @returns {Promise<Array<{id: string, owned_by: string}>>}
 */
async function fetchModelList(apiEndpoint, apiKey) {
  const base = String(apiEndpoint || '').trim().replace(/\/+$/, '');
  if (!base) throw Object.assign(new Error('请先填写 API 端点'), { status: 400 });
  await validateProviderEndpoint(base);
  const url = base + '/models';
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  // 限制响应体积与重定向次数，防止恶意端点无界缓冲打爆内存
  // （端点为用户自填 AI API，可能合法位于内网如本机 Ollama，故不做内网拦截）
  const resp = await axios.get(url, { headers, timeout: 30000, maxContentLength: 2 * 1024 * 1024, maxBodyLength: 2 * 1024 * 1024, maxRedirects: 3 });
  const data = resp.data && resp.data.data;
  if (!Array.isArray(data)) throw Object.assign(new Error('接口未返回模型列表（非 OpenAI 兼容）'), { status: 400 });
  const list = data
    .map(d => ({ id: String(d.id || ''), owned_by: String(d.owned_by || '') }))
    .filter(d => d.id)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (!list.length) throw Object.assign(new Error('模型列表为空'), { status: 400 });
  return list;
}

/**
 * 解析轻量辅助模型（用于标题生成 / 记忆总结 / 预测建议回复）
 * 规则：若当前会话使用用户自有 API（is_own），始终尊重用户自有模型不切站内 Key；
 *      否则若后台配置了 settings.ai_utility_model 且匹配已启用的全局模型，则优先使用该轻量模型。
 */
function resolveUtilityModel(db, userId, convModelKey) {
  const primary = resolveModel(db, userId, convModelKey);
  if (primary && primary.is_own) return primary;
  const settings = getSettings(db);
  const utilKey = String(settings.ai_utility_model || '').trim();
  if (utilKey) {
    const row = queryOne(db, 'SELECT * FROM ai_models WHERE user_id IS NULL AND is_enabled = 1 AND model_key = ? LIMIT 1', [utilKey]);
    if (row) return modelInfoFromRow(row);
  }
  return primary;
}

/**
 * 解析 embeddings 配置（向量记忆/RAG 用；未配置返回 null 表示降级）
 */
function resolveEmbeddings(db) {
  const settings = getSettings(db);
  const base = String(settings.ai_embedding_api_base || '').trim();
  const model = String(settings.ai_embedding_model || '').trim();
  if (!base || !model) return null;
  return {
    api_endpoint: base.replace(/\/+$/, ''),
    model_key: model,
    api_key: decrypt(settings.ai_embedding_api_key || '') || null
  };
}

/**
 * 调用 OpenAI 兼容 chat/completions
 * @param {Object} modelInfo - resolveModel 返回值
 * @param {Array} messages
 * @param {Object} opts - { stream, signal, onDelta, onReasoning, timeout, genParams }
 *   genParams: { temperature, top_p, top_k, frequency_penalty, presence_penalty, max_tokens } 覆盖模型默认值
 *   onReasoning: (deltaText) => void 推理过程增量回调（DeepSeek/R1 类模型 reasoning_content）
 * @returns {Promise<{content: string, reasoning?: string, finishReason: string, usage?: {prompt_tokens: number, completion_tokens: number, total_tokens: number}}>}
 */
async function callChatCompletion(modelInfo, messages, opts = {}) {
  const { stream = false, signal, onDelta, onReasoning, timeout = 90000, genParams, idleTimeout } = opts;
  const isPollinations = modelInfo.provider === 'pollinations';
  // Pollinations 免费接口直接 POST 端点本身；其余 OpenAI 兼容端点拼 /chat/completions
  const url = isPollinations
    ? (modelInfo.api_endpoint || POLLINATIONS_ENDPOINT)
    : (modelInfo.api_endpoint || 'https://api.openai.com/v1').replace(/\/+$/, '') + '/chat/completions';
  await validateProviderEndpoint(url);

  const headers = { 'Content-Type': 'application/json' };
  if (modelInfo.api_key) {
    headers.Authorization = 'Bearer ' + modelInfo.api_key;
  } else if (isPollinations) {
    headers.referer = 'http://localhost:3000';
  }

  const gp = genParams || {};
  const body = {
    model: modelInfo.model_key,
    messages,
    temperature: gp.temperature != null ? gp.temperature : modelInfo.temperature,
    max_tokens: gp.max_tokens != null ? gp.max_tokens : modelInfo.max_tokens
  };
  if (gp.top_p != null && gp.top_p < 1) body.top_p = gp.top_p;
  if (gp.top_k != null && gp.top_k > 0) body.top_k = gp.top_k;
  if (gp.frequency_penalty != null && gp.frequency_penalty !== 0) body.frequency_penalty = gp.frequency_penalty;
  if (gp.presence_penalty != null && gp.presence_penalty !== 0) body.presence_penalty = gp.presence_penalty;
  // stream_options 只能随 stream=true 发送，否则服务商会直接报错（预测是非流式请求）
  const attachStreamOpts = stream && shouldSendStreamOptions(url);
  if (stream) {
    body.stream = true;
    if (attachStreamOpts) body.stream_options = { include_usage: true };
  }

  if (stream) {
    try {
      return await streamCompletion(url, headers, body, signal, onDelta, onReasoning, idleTimeout);
    } catch (err) {
      const status = err && err.response && err.response.status;
      const errText = String(
        (err && err.message) || ''
      ) + ' ' + String(
        (err && err.response && err.response.data && (err.response.data.error && err.response.data.error.message || err.response.data.message)) || ''
      );
      if (attachStreamOpts && status === 400 && /stream_options|include_usage|unknown|unrecognized|extra_forbidden/i.test(errText)) {
        markNoStreamOptions(url);
        const retryBody = Object.assign({}, body);
        delete retryBody.stream_options;
        return streamCompletion(url, headers, retryBody, signal, onDelta, onReasoning, idleTimeout);
      }
      throw err;
    }
  }

  const resp = await axios.post(url, body, { headers, timeout, signal });
  const data = resp.data;
  const choice = data && data.choices && data.choices[0];
  const content = choice && choice.message && choice.message.content;
  // 推理模型（DeepSeek-R1 等）：reasoning_content 思考过程
  const reasoning = choice && choice.message && (choice.message.reasoning_content || choice.message.reasoning);

  const result = {
    content: String(content || ''),
    finishReason: (choice && choice.finish_reason) || 'stop'
  };
  if (reasoning) result.reasoning = String(reasoning);

  // 提取 usage 信息（含 prompt/completion/total/cached/reasoning）
  const normUsage = normalizeUsage(data && data.usage);
  if (normUsage) result.usage = normUsage;

  return result;
}

// 流式解析：逐行解析 SSE `data: {...}`，跨 chunk 缓冲；支持 reasoning_content 增量与真实 finish_reason
function streamCompletion(url, headers, body, signal, onDelta, onReasoning, idleTimeout) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    let content = '';
    let reasoning = '';
    let finishReason = '';
    let settled = false;
    let usage = null; // 存储 usage 信息

    // 空闲超时（RP-Hub api-utils.js:80 式）：每收到一块数据重置计时，持续输出的长回复
    // 不会被总时长打断；仅当上游超过 IDLE_MS 没有任何数据（挂死）才中止请求。
    const IDLE_MS = Math.max(5000, parseInt(idleTimeout, 10) || 120000);
    const idleCtrl = new AbortController();
    let timedOut = false;
    let idleTimer = null;
    const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
    const touch = () => {
      clearIdle();
      idleTimer = setTimeout(() => { timedOut = true; idleCtrl.abort(); }, IDLE_MS);
    };
    const onExternalAbort = () => idleCtrl.abort();
    if (signal) {
      if (signal.aborted) idleCtrl.abort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearIdle();
      if (signal) signal.removeEventListener('abort', onExternalAbort);
      if (err) reject(err); else resolve(result);
    };
    const timeoutError = () => {
      const e = new Error('模型响应超时（' + Math.round(IDLE_MS / 1000) + 's 无数据），请稍后重试');
      e.name = 'TimeoutError';
      e.code = 'ETIMEDOUT';
      return e;
    };

    touch(); // 从发起请求开始计时（含连接与首字节等待）
    axios.post(url, body, { headers, responseType: 'stream', timeout: 0, signal: idleCtrl.signal })
      .then(resp => {
        touch();
        resp.data.on('data', chunk => {
          if (settled) return;
          touch();
          buffer += chunk.toString('utf8');
          let idx;
          while ((idx = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (payload === '[DONE]') {
              const result = { content, finishReason: finishReason || 'stop' };
              if (reasoning) result.reasoning = reasoning;
              if (usage) result.usage = usage;
              finish(null, result);
              return;
            }
            let parsed;
            try {
              parsed = JSON.parse(payload);
            } catch (e) {
              continue;
            }
            if (parsed.error) {
              const err = new Error(parsed.error.message || '流式响应错误');
              err.response = { status: parsed.error.code || 500, data: parsed.error };
              finish(err);
              return;
            }
            // 提取 usage 信息（通常在最后一个 chunk 中，兼容 cached_tokens 与 reasoning_tokens）
            if (parsed.usage) {
              const normUsage = normalizeUsage(parsed.usage);
              if (normUsage) usage = normUsage;
            }
            const choice = parsed.choices && parsed.choices[0];
            if (!choice) continue;
            if (choice.finish_reason) finishReason = choice.finish_reason;
            const delta = choice.delta;
            if (!delta) continue;
            // 推理过程增量（DeepSeek-R1 / QwQ 等思考型模型）
            const think = delta.reasoning_content || delta.reasoning;
            if (think) {
              reasoning += think;
              if (typeof onReasoning === 'function') onReasoning(think);
            }
            if (delta.content) {
              content += delta.content;
              if (typeof onDelta === 'function') onDelta(delta.content);
            }
          }
        });
        resp.data.on('end', () => {
          if (!settled) {
            if (content || reasoning) {
              const result = { content, finishReason: finishReason || 'stop' };
              if (reasoning) result.reasoning = reasoning;
              if (usage) result.usage = usage;
              finish(null, result);
            } else {
              finish(new Error('流式响应意外结束'));
            }
          }
        });
        resp.data.on('error', err => {
          finish(timedOut ? timeoutError() : err);
        });
      })
      .catch(err => {
        if (settled) return;
        if (timedOut) return finish(timeoutError());
        const wrapped = new Error(normalizeError(err));
        wrapped.code = err.code;
        wrapped.response = err.response;
        finish(wrapped);
      });
  });
}

/**
 * 调用 embeddings 接口
 * @param {Object} embCfg - resolveEmbeddings 返回值
 * @param {Array<string>} texts
 * @returns {Promise<Array<Array<number>>|null>} 失败返回 null（调用方降级）
 */
async function callEmbeddings(embCfg, texts) {
  if (!embCfg || !Array.isArray(texts) || texts.length === 0) return null;
  const url = embCfg.api_endpoint.replace(/\/+$/, '') + '/embeddings';
  const headers = { 'Content-Type': 'application/json' };
  if (embCfg.api_key) headers.Authorization = 'Bearer ' + embCfg.api_key;
  try {
    const resp = await axios.post(url, { model: embCfg.model_key, input: texts }, { headers, timeout: 60000 });
    const data = resp.data && resp.data.data;
    if (!Array.isArray(data)) return null;
    return data.sort((a, b) => a.index - b.index).map(d => d.embedding);
  } catch (err) {
    console.error('[ai-chat] embeddings 调用失败:', normalizeError(err));
    return null;
  }
}

module.exports = {
  resolveModel, resolveUtilityModel, resolveEmbeddings, callChatCompletion, callEmbeddings,
  fetchModelList, validateProviderEndpoint, normalizeUsage, POLLINATIONS_ENDPOINT
};
