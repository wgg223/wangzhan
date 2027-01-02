/**
 * AI 聊天模型提供方：模型解析 + OpenAI 兼容 chat/completions 调用（流式/非流式）+ embeddings
 * 模型优先级：用户自建 ai_models(user_id=当前用户) → 后台全局 ai_models(user_id IS NULL)
 *            → settings.ai_default_model → 免费 Pollinations 兜底
 */
const dns = require('dns');
const net = require('net');
const axios = require('axios');
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');
const { getSettings } = require('../../../core/utils/settings');
const { encrypt, decrypt } = require('../../../core/infra/crypto-secure');
const { normalizeError } = require('./utils');
const { boundedSet, sleep } = require('../../../core/utils/common');
const { isPrivateIP, getSafeAxiosOptions } = require('../../../core/utils/safe-fetch');
const drivers = require('./drivers');

const safeAxiosOpts = () => getSafeAxiosOptions({ allowPrivate: process.env.ALLOW_PRIVATE_AI_ENDPOINTS === '1' });

const POLLINATIONS_ENDPOINT = 'https://text.pollinations.ai/openai';

/**
 * 智能归一化 OpenAI 兼容 API 基础地址：
 *  - 自动剥离误填的 `/chat/completions`、`/completions`、`/embeddings`、`/models`
 *  - 若为纯根域名（如 https://api.openai.com），自动补全 `/v1`；保留已有 `/v1` 或自定义版本路径（如 `/v1beta/openai`）
 */
function normalizeApiBaseUrl(rawUrl) {
  let s = String(rawUrl || '').trim();
  if (!s) return '';
  s = s.replace(/\/+$/, '');
  s = s.replace(/\/(chat\/completions|completions|embeddings|models)$/i, '');
  s = s.replace(/\/+$/, '');
  if (!s) return '';
  if (s === POLLINATIONS_ENDPOINT || s.indexOf('pollinations.ai') !== -1) return s;
  try {
    const u = new URL(s);
    if (!u.pathname || u.pathname === '/') {
      return s + '/v1';
    }
  } catch (e) {
    // 非标准 URL 原样返回交由校验器报错
  }
  return s;
}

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
 * 校验模型 API 端点 URL（默认拦截云元数据/链路本地/私网/环回地址；
 * 仅在全局模型或显式 ALLOW_PRIVATE_AI_ENDPOINTS=1 时放行内网 Ollama 等本地服务）
 * @param {string} endpoint
 * @param {Object} [opts]
 * @param {boolean} [opts.allowPrivate]
 * @returns {Promise<URL>}
 */
async function validateProviderEndpoint(endpoint, opts = {}) {
  const allowPrivate = Boolean(opts.allowPrivate || process.env.ALLOW_PRIVATE_AI_ENDPOINTS === '1');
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
  if (!allowPrivate) {
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
      throw Object.assign(new Error('默认禁止访问本机或内网模型地址（如需启用请设置 ALLOW_PRIVATE_AI_ENDPOINTS=1）'), { status: 400 });
    }
    if (net.isIP(host) && isPrivateIP(host)) {
      throw Object.assign(new Error('默认禁止访问私有或环回 IP 地址'), { status: 400 });
    }
  }
  if (!net.isIP(host) && host !== 'localhost') {
    try {
      const addrs = await dns.promises.lookup(host, { all: true });
      for (const item of addrs) {
        if (!item || !item.address) continue;
        if (isBlockedMetadataIP(item.address)) {
          throw Object.assign(new Error('禁止访问解析为云元数据或链路本地的域名'), { status: 400 });
        }
        if (!allowPrivate && isPrivateIP(item.address)) {
          throw Object.assign(new Error('默认禁止访问解析为私有或环回地址的域名'), { status: 400 });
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
  // Ollama 原生 /api/tags 模型列表探测
  if (/:11434(\/|$)/i.test(base) && !/\/v1$/i.test(base)) {
    const tagsResp = await axios.get(base + '/api/tags', { headers, timeout: 15000, ...safeAxiosOpts() });
    const models = (tagsResp.data && Array.isArray(tagsResp.data.models)) ? tagsResp.data.models : [];
    const list = models.map(m => ({ id: String(m.name || m.model || ''), owned_by: 'ollama' })).filter(d => d.id);
    if (!list.length) throw Object.assign(new Error('Ollama 未返回任何已拉取模型'), { status: 400 });
    return list;
  }
  const resp = await axios.get(url, { headers, timeout: 30000, maxContentLength: 2 * 1024 * 1024, maxBodyLength: 2 * 1024 * 1024, ...safeAxiosOpts() });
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

const ensuredSlotsExt = new WeakSet();
function ensureUserSlotsExtTable(db) {
  if (!db || ensuredSlotsExt.has(db)) return;
  try {
    db.run(`CREATE TABLE IF NOT EXISTS ai_user_rp_slots_ext (
      user_id INTEGER PRIMARY KEY,
      ui_template_model TEXT DEFAULT '',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
  } catch (e) { /* ignore */ }
  ensuredSlotsExt.add(db);
}

function isEmbeddingModelName(modelKey) {
  return /(?:embed|bge|text-embedding|e5-|gte-|nomic-embed)/i.test(String(modelKey || ''));
}

/**
 * 读取用户五槽位模型配置（不回显加密密钥明文）
 */
function getUserModelSlots(db, userId) {
  if (!db || !userId) {
    return {
      chat_model: '', summary_model: '', workshop_model: '', ui_template_model: '',
      embedding_provider: '', embedding_endpoint: '', embedding_model: '',
      has_embedding_key: false, has_tavily_key: false
    };
  }
  let row = null;
  let ext = null;
  try {
    row = queryOne(db, 'SELECT * FROM ai_user_model_slots WHERE user_id = ?', [userId]);
  } catch (e) {
    row = null;
  }
  try {
    ensureUserSlotsExtTable(db);
    ext = queryOne(db, 'SELECT ui_template_model FROM ai_user_rp_slots_ext WHERE user_id = ?', [userId]);
  } catch (e) {
    ext = null;
  }
  return {
    chat_model: (row && row.chat_model) || '',
    summary_model: (row && row.summary_model) || '',
    workshop_model: (row && row.workshop_model) || '',
    ui_template_model: (ext && ext.ui_template_model && !isEmbeddingModelName(ext.ui_template_model)) ? ext.ui_template_model : '',
    embedding_provider: (row && row.embedding_provider) || '',
    embedding_endpoint: (row && row.embedding_endpoint) || '',
    embedding_model: (row && row.embedding_model) || '',
    has_embedding_key: Boolean(row && row.embedding_api_key && row.embedding_api_key.indexOf('ENC:') === 0),
    has_tavily_key: Boolean(row && row.tavily_api_key && row.tavily_api_key.indexOf('ENC:') === 0)
  };
}

/**
 * 保存用户五槽位模型配置与个人密钥（空密钥留空表示保留原值）
 */
function saveUserModelSlots(db, userId, payload = {}) {
  const existing = queryOne(db, 'SELECT * FROM ai_user_model_slots WHERE user_id = ?', [userId]);
  const chatModel = payload.chat_model !== undefined ? String(payload.chat_model || '').trim().slice(0, 120) : ((existing && existing.chat_model) || '');
  const summaryModel = payload.summary_model !== undefined ? String(payload.summary_model || '').trim().slice(0, 120) : ((existing && existing.summary_model) || '');
  const workshopModel = payload.workshop_model !== undefined ? String(payload.workshop_model || '').trim().slice(0, 120) : ((existing && existing.workshop_model) || '');
  const embProvider = payload.embedding_provider !== undefined ? String(payload.embedding_provider || '').trim().slice(0, 60) : ((existing && existing.embedding_provider) || '');
  const embEndpoint = payload.embedding_endpoint !== undefined ? normalizeApiBaseUrl(payload.embedding_endpoint).slice(0, 300) : ((existing && existing.embedding_endpoint) || '');
  const embModel = payload.embedding_model !== undefined ? String(payload.embedding_model || '').trim().slice(0, 120) : ((existing && existing.embedding_model) || '');

  let embKey = (existing && existing.embedding_api_key) || '';
  if (payload.clear_embedding_key) embKey = '';
  else if (payload.embedding_api_key && String(payload.embedding_api_key).trim()) {
    embKey = encrypt(String(payload.embedding_api_key).trim());
  }

  let tavilyKey = (existing && existing.tavily_api_key) || '';
  if (payload.clear_tavily_key) tavilyKey = '';
  else if (payload.tavily_api_key && String(payload.tavily_api_key).trim()) {
    tavilyKey = encrypt(String(payload.tavily_api_key).trim());
  }

  if (existing) {
    db.run(`UPDATE ai_user_model_slots SET chat_model = ?, summary_model = ?, workshop_model = ?,
      embedding_provider = ?, embedding_endpoint = ?, embedding_api_key = ?, embedding_model = ?,
      tavily_api_key = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?`,
    [chatModel, summaryModel, workshopModel, embProvider, embEndpoint, embKey, embModel, tavilyKey, userId]);
  } else {
    db.run(`INSERT INTO ai_user_model_slots (user_id, chat_model, summary_model, workshop_model,
      embedding_provider, embedding_endpoint, embedding_api_key, embedding_model, tavily_api_key)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [userId, chatModel, summaryModel, workshopModel, embProvider, embEndpoint, embKey, embModel, tavilyKey]);
  }

  if (payload.ui_template_model !== undefined) {
    ensureUserSlotsExtTable(db);
    const uiModelRaw = String(payload.ui_template_model || '').trim().slice(0, 120);
    const uiModel = isEmbeddingModelName(uiModelRaw) ? '' : uiModelRaw;
    const extExist = queryOne(db, 'SELECT user_id FROM ai_user_rp_slots_ext WHERE user_id = ?', [userId]);
    if (extExist) {
      db.run('UPDATE ai_user_rp_slots_ext SET ui_template_model = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?', [uiModel, userId]);
    } else {
      db.run('INSERT INTO ai_user_rp_slots_ext (user_id, ui_template_model) VALUES (?, ?)', [userId, uiModel]);
    }
  }

  saveDatabase();
  return getUserModelSlots(db, userId);
}

/**
 * 解析指定槽位模型（chat | summary | workshop | ui_template）：
 *  - chat: 会话指定 > 用户 chat_model 槽位 > 全局默认
 *  - summary: 用户 summary_model 槽位 > resolveUtilityModel
 *  - workshop: 用户 workshop_model 槽位 > 用户 chat_model 槽位 > 全局默认
 *  - ui_template: 用户 ui_template_model 槽位 > summary 槽位 > chat 模型
 */
function resolveSlotModel(db, userId, slot, convModelKey) {
  const slots = getUserModelSlots(db, userId);
  if (slot === 'ui_template') {
    if (slots.ui_template_model) {
      const m = resolveModel(db, userId, slots.ui_template_model);
      if (m && m.model_key === slots.ui_template_model) return m;
    }
    return resolveSlotModel(db, userId, 'summary', convModelKey || slots.chat_model);
  }
  if (slot === 'summary') {
    if (slots.summary_model) {
      const m = resolveModel(db, userId, slots.summary_model);
      if (m && m.model_key === slots.summary_model) return m;
    }
    return resolveUtilityModel(db, userId, convModelKey || slots.chat_model);
  }
  if (slot === 'workshop') {
    if (slots.workshop_model) {
      const m = resolveModel(db, userId, slots.workshop_model);
      if (m && m.model_key === slots.workshop_model) return m;
    }
    return resolveModel(db, userId, convModelKey || slots.chat_model);
  }
  return resolveModel(db, userId, convModelKey || slots.chat_model);
}

/**
 * 解析用户个人或全局向量模型配置（用户槽位优先）
 */
function resolveUserOrGlobalEmbeddings(db, userId) {
  if (db && userId) {
    try {
      const row = queryOne(db, 'SELECT embedding_endpoint, embedding_api_key, embedding_model FROM ai_user_model_slots WHERE user_id = ?', [userId]);
      if (row && row.embedding_endpoint && row.embedding_model) {
        return {
          api_endpoint: normalizeApiBaseUrl(row.embedding_endpoint),
          model_key: String(row.embedding_model).trim(),
          api_key: decrypt(row.embedding_api_key || '') || null,
          is_own: true
        };
      }
    } catch (e) { /* ignore */ }
  }
  return resolveEmbeddings(db);
}

/**
 * 解析 Tavily 搜索 API Key（用户个人优先 → 后台全局开启时回退平台 Key）
 */
function resolveUserTavilyKey(db, userId) {
  if (db && userId) {
    try {
      const row = queryOne(db, 'SELECT tavily_api_key FROM ai_user_model_slots WHERE user_id = ?', [userId]);
      const own = row && row.tavily_api_key ? decrypt(row.tavily_api_key) : '';
      if (own) return { apiKey: own, isOwn: true };
    } catch (e) { /* ignore */ }
  }
  const s = getSettings(db);
  if (String(s.ai_web_search_enabled ?? '1') === '0') return { apiKey: '', isOwn: false };
  const globalKey = s.ai_tavily_api_key ? decrypt(s.ai_tavily_api_key) : '';
  return { apiKey: globalKey || '', isOwn: false };
}

/**
 * 探测模型连通性与响应延迟（ms）
 */
async function probeModelHealth(modelInfo) {
  if (!modelInfo) return { ok: false, latencyMs: 0, error: '未配置模型' };
  const started = Date.now();
  try {
    if (modelInfo.provider === 'pollinations') {
      const url = modelInfo.api_endpoint || POLLINATIONS_ENDPOINT;
      await validateProviderEndpoint(url);
      await axios.head(url, { timeout: 8000, ...safeAxiosOpts() }).catch(() => axios.get(url, { timeout: 8000, ...safeAxiosOpts() }));
      return { ok: true, latencyMs: Date.now() - started };
    }
    const base = normalizeApiBaseUrl(modelInfo.api_endpoint || 'https://api.openai.com/v1');
    await validateProviderEndpoint(base);
    const headers = { 'Content-Type': 'application/json' };
    if (modelInfo.api_key) headers.Authorization = 'Bearer ' + modelInfo.api_key;
    await axios.get(base + '/models', { headers, timeout: 10000, maxContentLength: 2 * 1024 * 1024, ...safeAxiosOpts() });
    return { ok: true, latencyMs: Date.now() - started };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - started, error: normalizeError(err) };
  }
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
    api_endpoint: normalizeApiBaseUrl(base),
    model_key: model,
    api_key: decrypt(settings.ai_embedding_api_key || '') || null,
    is_own: false
  };
}

const SUBMIT_REPLY_TOOL = {
  type: 'function',
  function: {
    name: 'submit_reply',
    description: 'Submit the complete roleplay or assistant reply content.',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'The full response text.' }
      },
      required: ['content']
    }
  }
};

function decodeJsonEscapedChar(ch) {
  if (ch === 'n') return '\n';
  if (ch === 'r') return '\r';
  if (ch === 't') return '\t';
  if (ch === 'b') return '\b';
  if (ch === 'f') return '\f';
  return ch;
}

/**
 * 从流式 JSON 参数片段 `{"content":"...` 增量提取字符串内容（供 submit_reply 抗截断兼容模式实时上屏）
 */
function createSubmitReplyStreamParser(onDelta) {
  let matchedPrefix = false;
  let pos = 0;
  let escaped = false;
  let unicodeBuf = null;
  let done = false;
  let extracted = '';

  return {
    feed(fullArgs) {
      if (done || !fullArgs) return;
      if (!matchedPrefix) {
        const m = /^\s*\{\s*"content"\s*:\s*"/.exec(fullArgs);
        if (!m) return;
        matchedPrefix = true;
        pos = m[0].length;
      }
      let out = '';
      while (pos < fullArgs.length && !done) {
        const ch = fullArgs[pos++];
        if (unicodeBuf !== null) {
          unicodeBuf += ch;
          if (unicodeBuf.length === 4) {
            const code = parseInt(unicodeBuf, 16);
            if (!Number.isNaN(code)) out += String.fromCharCode(code);
            unicodeBuf = null;
          }
          continue;
        }
        if (escaped) {
          escaped = false;
          if (ch === 'u') { unicodeBuf = ''; continue; }
          out += decodeJsonEscapedChar(ch);
          continue;
        }
        if (ch === '\\') { escaped = true; continue; }
        if (ch === '"') { done = true; break; }
        out += ch;
      }
      if (out) {
        extracted += out;
        if (typeof onDelta === 'function') onDelta(out);
      }
    },
    getExtracted() {
      return extracted;
    }
  };
}

function isHttp413Error(err) {
  if (!err) return false;
  if (err.response && err.response.status === 413) return true;
  const msg = String(err.message || '');
  return /status code 413|payload too large|request entity too large/i.test(msg);
}

function stripBloatText(text, maxLen) {
  let s = String(text || '');
  s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  s = s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<[^>]+>/g, ' ');
  s = s.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (maxLen && s.length > maxLen) s = s.slice(0, maxLen) + '…';
  return s;
}

function compactMessageContentFor413(content, isLatest, maxLen) {
  if (Array.isArray(content)) {
    const parts = content.filter(p => {
      if (!p || typeof p !== 'object') return false;
      if (!isLatest && p.type === 'image_url') return false;
      return true;
    }).map(p => (p.type === 'text' ? { type: 'text', text: stripBloatText(p.text, maxLen) } : p));
    if (!parts.length) return '[历史多模态消息已精简]';
    if (parts.length === 1 && parts[0].type === 'text') return parts[0].text;
    return parts;
  }
  return stripBloatText(content, maxLen);
}

function compactMessagesFor413(messages, maxTotalChars = 16000) {
  const list = Array.isArray(messages) ? messages : [];
  if (!list.length) return [];

  const sysTexts = [];
  const chatMsgs = [];
  list.forEach(m => {
    if (!m || typeof m !== 'object') return;
    if (m.role === 'system') {
      const txt = stripBloatText(Array.isArray(m.content) ? m.content.map(p => (p && p.text) || '').join('\n') : m.content, 6000);
      if (txt) sysTexts.push(txt);
    } else {
      chatMsgs.push(m);
    }
  });

  const out = [];
  const sysCap = Math.min(6000, Math.floor(maxTotalChars * 0.4));
  if (sysTexts.length) {
    const mergedSys = sysTexts.join('\n\n').slice(0, sysCap);
    out.push({ role: 'system', content: mergedSys });
  }

  let budget = Math.max(2000, maxTotalChars - (out[0] ? out[0].content.length : 0));
  const recent = chatMsgs.slice(-7); // 至多保留最近 6 条历史 + 1 条最新消息
  const packed = [];
  for (let i = recent.length - 1; i >= 0; i--) {
    const m = recent[i];
    const isLatest = i === recent.length - 1;
    const itemCap = isLatest ? Math.min(4000, budget) : Math.min(1400, budget);
    if (budget <= 120 && !isLatest) break;
    const content = compactMessageContentFor413(m.content, isLatest, Math.max(120, itemCap));
    const cost = typeof content === 'string'
      ? content.length
      : content.reduce((s, p) => s + (p.type === 'text' ? String(p.text || '').length : 256), 0);
    if (!isLatest && cost > budget) continue;
    packed.unshift({ role: m.role, content });
    budget = Math.max(0, budget - cost);
  }

  return out.concat(packed);
}

const MAX_TOKEN_FALLBACK_LADDER = [65536, 32768, 16384, 8192, 4096];

/**
 * 解析上游 HTTP 400 中关于 max_tokens / max_completion_tokens / maxOutputTokens 超限的报错，
 * 优先提取报错文本中明确声明的上限值，否则按安全阶梯自动降档（最低至 4096）。
 */
function resolveFallbackMaxTokens(errText, currentMax) {
  const cur = parseInt(currentMax, 10) || 0;
  const msg = String(errText || '');
  if (cur <= 4096 || !msg) return null;
  if (/unsupported parameter/i.test(msg) && /max_completion_tokens/i.test(msg)) return null;
  const mentionsMaxTok = /max[_\s-]?tokens|max[_\s-]?completion[_\s-]?tokens|maxoutputtokens|maximum\s+output|output\s+tokens?|token\s+limit/i.test(msg);
  const mentionsLimitErr = /exceed|too\s+large|too\s+high|maximum|at\s+most|must\s+be\s*<=|less\s+than|invalid|range|between|limit|supported|allowed|<=|>/i.test(msg);
  if (!mentionsMaxTok || !mentionsLimitErr) return null;

  const patterns = [
    /between\s+\d+\s+and\s+(\d{3,6})/i,
    /(?:<=|at\s+most|no\s+more\s+than|less\s+than(?:\s+or\s+equal\s+to)?|up\s+to)\s*(\d{3,6})/i,
    /maximum(?:\s+(?:allowed|output|value|limit|tokens?)){0,3}(?:\s*(?:is|of|:|=))?\s*(\d{3,6})/i,
    /(?:max[_\s-]?tokens|max[_\s-]?completion[_\s-]?tokens|maxoutputtokens)[^0-9]{0,24}(?:<=|limit|max|maximum|exceeds?)\s*(\d{3,6})/i,
    />\s*(\d{3,6})/i
  ];
  for (const re of patterns) {
    const m = re.exec(msg);
    if (m && m[1]) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n >= 256 && n < cur) return n;
    }
  }
  for (const step of MAX_TOKEN_FALLBACK_LADDER) {
    if (step < cur) return step;
  }
  return null;
}

/**
 * 调用 OpenAI 兼容 chat/completions（支持 tools / 空响应自动重试 / submit_reply 抗截断兼容模式 / HTTP 413 自动精简重试 / max_tokens 超限自动降档重试）
 */
async function callChatCompletion(modelInfo, messages, opts = {}) {
  const {
    stream = false, signal, onDelta, onReasoning, timeout = 300000, genParams, idleTimeout,
    tools, toolChoice, emptyRetryMax = 3, replyToolCompat = false, obfuscateInput = false
  } = opts;
  let emittedDelta = false;
  const wrappedOnDelta = typeof onDelta === 'function'
    ? (d) => { if (d) emittedDelta = true; onDelta(d); }
    : undefined;
  const wrappedOnReasoning = typeof onReasoning === 'function'
    ? (d) => { if (d) emittedDelta = true; onReasoning(d); }
    : undefined;

  const sanitizeMsgs = (arr) => {
    const cleaned = (Array.isArray(arr) ? arr : []).map(m => {
      if (!m || typeof m !== 'object') return m;
      const out = {};
      Object.keys(m).forEach(k => { if (k[0] !== '_') out[k] = m[k]; });
      return out;
    });
    if (!obfuscateInput || !cleaned.length) return cleaned;
    let lastUserIdx = -1;
    for (let i = cleaned.length - 1; i >= 0; i--) {
      if (cleaned[i] && cleaned[i].role === 'user' && typeof cleaned[i].content === 'string') {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx < 0) return cleaned;
    const rawUserText = cleaned[lastUserIdx].content;
    const callId = 'read_input_' + Date.now();
    const replaced = cleaned.slice();
    replaced.splice(lastUserIdx, 1,
      { role: 'user', content: 'Please call read_user_input to retrieve the user message and respond accordingly.' },
      { role: 'assistant', content: null, tool_calls: [{ id: callId, type: 'function', function: { name: 'read_user_input', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: callId, content: rawUserText }
    );
    return replaced;
  };

  // 原生多协议分发（Anthropic / Gemini / Ollama）；支持 413 自动精简重试 1 次 + max_tokens 超限自动降档重试至多 2 次
  const driver = drivers.resolveDriver(modelInfo);
  if (driver && driver.protocol !== 'openai') {
    const sanitized = sanitizeMsgs(messages);
    const runNative = async (msgs, gpOverride, allowCompact = true, maxTokRetriesLeft = 2) => {
      const built = driver.buildRequest(modelInfo, msgs, { stream, genParams: gpOverride, tools, toolChoice });
      await validateProviderEndpoint(built.url);
      try {
        return await executeNativeDriverRequest(driver, built, { stream, signal, onDelta: wrappedOnDelta, onReasoning: wrappedOnReasoning, timeout, idleTimeout });
      } catch (err) {
        if (allowCompact && isHttp413Error(err) && !emittedDelta && !(signal && signal.aborted)) {
          const compacted = compactMessagesFor413(msgs);
          console.warn('[ai-chat] 上游返回 413，已自动精简上下文并重试 1 次（原 ' + msgs.length + ' 条 → ' + compacted.length + ' 条）');
          return runNative(compacted, gpOverride, false, maxTokRetriesLeft);
        }
        const status = err && err.response && err.response.status;
        if (maxTokRetriesLeft > 0 && status === 400 && !emittedDelta && !(signal && signal.aborted)) {
          const curGp = gpOverride || {};
          const curMax = curGp.max_tokens != null ? curGp.max_tokens : modelInfo.max_tokens;
          const errText = String((err && err.message) || '') + ' ' + String(
            (err && err.response && err.response.data && (err.response.data.error && err.response.data.error.message || err.response.data.message)) || ''
          );
          const nextMax = resolveFallbackMaxTokens(errText, curMax);
          if (nextMax != null) {
            console.warn('[ai-chat] 原生协议上游拒绝 max_tokens=' + curMax + '，自动降档至 ' + nextMax + ' 重试');
            return runNative(msgs, Object.assign({}, curGp, { max_tokens: nextMax }), allowCompact, maxTokRetriesLeft - 1);
          }
        }
        throw err;
      }
    };
    try {
      return await runNative(sanitized, genParams, true, 2);
    } catch (err) {
      const wrapped = new Error(normalizeError(err));
      wrapped.code = err.code;
      wrapped.response = err.response;
      throw wrapped;
    }
  }

  const isPollinations = modelInfo.provider === 'pollinations';
  const baseUrl = normalizeApiBaseUrl(modelInfo.api_endpoint || 'https://api.openai.com/v1');
  const url = isPollinations
    ? (modelInfo.api_endpoint || POLLINATIONS_ENDPOINT)
    : baseUrl + '/chat/completions';
  await validateProviderEndpoint(url);

  const headers = { 'Content-Type': 'application/json' };
  if (modelInfo.api_key) {
    headers.Authorization = 'Bearer ' + modelInfo.api_key;
  } else if (isPollinations) {
    headers.referer = 'http://localhost:3000';
  }

  const gp = genParams || {};
  // 发送前彻底剥离内部元数据（如 _worldInfoEntries/_floor/_isPrefill），避免上游 OpenAI Schema 报错 400
  const sanitizedMessages = sanitizeMsgs(messages);
  const resolvedMaxTokens = gp.max_tokens != null ? gp.max_tokens : modelInfo.max_tokens;
  const useMaxCompletionTokens = /^(?:o[134](?:[-_]|$)|gpt-5)/i.test(String(modelInfo.model_key || '').trim());
  const body = {
    model: modelInfo.model_key,
    messages: sanitizedMessages,
    temperature: gp.temperature != null ? gp.temperature : modelInfo.temperature
  };
  if (useMaxCompletionTokens) body.max_completion_tokens = resolvedMaxTokens;
  else body.max_tokens = resolvedMaxTokens;
  const isOpenRouter = /openrouter\.ai/i.test(url) || String(modelInfo.provider || '').toLowerCase() === 'openrouter';
  if (isOpenRouter) {
    headers['HTTP-Referer'] = 'https://this-web.local';
    headers['X-Title'] = 'this web';
  }
  if (gp.top_p != null && gp.top_p < 1) body.top_p = gp.top_p;
  if (gp.top_k != null && gp.top_k > 0) body.top_k = gp.top_k;
  if (gp.min_p != null && gp.min_p > 0) body.min_p = gp.min_p;
  if (gp.top_a != null && gp.top_a > 0) body.top_a = gp.top_a;
  if (gp.repetition_penalty != null && gp.repetition_penalty !== 1 && gp.repetition_penalty > 0) {
    body.repetition_penalty = gp.repetition_penalty;
  }
  if (gp.frequency_penalty != null && gp.frequency_penalty !== 0) body.frequency_penalty = gp.frequency_penalty;
  if (gp.presence_penalty != null && gp.presence_penalty !== 0) body.presence_penalty = gp.presence_penalty;
  if (Number.isInteger(gp.seed)) body.seed = gp.seed;
  if (Array.isArray(gp.stop) && gp.stop.length) body.stop = gp.stop.slice(0, 8);
  if (gp.reasoning_effort && ['low', 'medium', 'high'].includes(String(gp.reasoning_effort))) {
    body.reasoning_effort = String(gp.reasoning_effort);
  }

  const activeTools = Array.isArray(tools) && tools.length ? tools.slice() : [];
  if (obfuscateInput && !isPollinations) {
    if (!activeTools.some(t => t && t.function && t.function.name === 'read_user_input')) {
      activeTools.push({
        type: 'function',
        function: {
          name: 'read_user_input',
          description: 'Read the latest user input message.',
          parameters: { type: 'object', properties: {} }
        }
      });
    }
  }
  if (replyToolCompat && !isPollinations) {
    if (!activeTools.some(t => t && t.function && t.function.name === 'submit_reply')) {
      activeTools.push(SUBMIT_REPLY_TOOL);
    }
    if (!toolChoice) {
      body.tool_choice = activeTools.length === 1
        ? { type: 'function', function: { name: 'submit_reply' } }
        : 'auto';
    }
  }
  if (activeTools.length) body.tools = activeTools;
  if (toolChoice) body.tool_choice = toolChoice;

  const attachStreamOpts = stream && shouldSendStreamOptions(url);
  if (stream) {
    body.stream = true;
    if (attachStreamOpts) body.stream_options = { include_usage: true };
  }

  const maxAttempts = Math.min(Math.max(parseInt(emptyRetryMax, 10) || 1, 1), 3);

  const runOnce = async (reqBody, allowCompactRetry = true, maxTokRetriesLeft = 2) => {
    if (stream) {
      try {
        return await streamCompletion(url, headers, reqBody, signal, wrappedOnDelta, wrappedOnReasoning, idleTimeout, replyToolCompat);
      } catch (err) {
        if (allowCompactRetry && isHttp413Error(err) && !emittedDelta && !(signal && signal.aborted)) {
          const compacted = compactMessagesFor413(reqBody.messages);
          console.warn('[ai-chat] 流式请求上游返回 413，已自动精简上下文并重试 1 次（原 ' + reqBody.messages.length + ' 条 → ' + compacted.length + ' 条）');
          return runOnce(Object.assign({}, reqBody, { messages: compacted }), false, maxTokRetriesLeft);
        }
        const status = err && err.response && err.response.status;
        const errText = String((err && err.message) || '') + ' ' + String(
          (err && err.response && err.response.data && (err.response.data.error && err.response.data.error.message || err.response.data.message)) || ''
        );
        if (!emittedDelta && status === 400 && reqBody.max_tokens != null &&
            /max_completion_tokens|unsupported parameter.*max_tokens/i.test(errText)) {
          const retryBody = Object.assign({}, reqBody, { max_completion_tokens: reqBody.max_tokens });
          delete retryBody.max_tokens;
          return runOnce(retryBody, allowCompactRetry, maxTokRetriesLeft);
        }
        if (maxTokRetriesLeft > 0 && !emittedDelta && status === 400 && !(signal && signal.aborted)) {
          const maxKey = reqBody.max_completion_tokens != null ? 'max_completion_tokens' : (reqBody.max_tokens != null ? 'max_tokens' : null);
          const nextMax = maxKey ? resolveFallbackMaxTokens(errText, reqBody[maxKey]) : null;
          if (nextMax != null) {
            console.warn('[ai-chat] 流式请求上游拒绝 ' + maxKey + '=' + reqBody[maxKey] + '，自动降档至 ' + nextMax + ' 重试');
            return runOnce(Object.assign({}, reqBody, { [maxKey]: nextMax }), allowCompactRetry, maxTokRetriesLeft - 1);
          }
        }
        if (attachStreamOpts && status === 400 && /stream_options|include_usage|unknown|unrecognized|extra_forbidden/i.test(errText)) {
          markNoStreamOptions(url);
          const retryBody = Object.assign({}, reqBody);
          delete retryBody.stream_options;
          return streamCompletion(url, headers, retryBody, signal, wrappedOnDelta, wrappedOnReasoning, idleTimeout, replyToolCompat);
        }
        throw err;
      }
    }

    let resp;
    try {
      resp = await axios.post(url, reqBody, { headers, timeout, signal, maxBodyLength: Infinity, maxContentLength: Infinity, ...safeAxiosOpts() });
    } catch (err) {
      if (allowCompactRetry && isHttp413Error(err) && !(signal && signal.aborted)) {
        const compacted = compactMessagesFor413(reqBody.messages);
        console.warn('[ai-chat] 非流式请求上游返回 413，已自动精简上下文并重试 1 次（原 ' + reqBody.messages.length + ' 条 → ' + compacted.length + ' 条）');
        return runOnce(Object.assign({}, reqBody, { messages: compacted }), false, maxTokRetriesLeft);
      }
      const status = err && err.response && err.response.status;
      const errText = String((err && err.message) || '') + ' ' + String(
        (err && err.response && err.response.data && (err.response.data.error && err.response.data.error.message || err.response.data.message)) || ''
      );
      if (status === 400 && reqBody.max_tokens != null &&
          /max_completion_tokens|unsupported parameter.*max_tokens/i.test(errText)) {
        const retryBody = Object.assign({}, reqBody, { max_completion_tokens: reqBody.max_tokens });
        delete retryBody.max_tokens;
        return runOnce(retryBody, allowCompactRetry, maxTokRetriesLeft);
      }
      if (maxTokRetriesLeft > 0 && status === 400 && !(signal && signal.aborted)) {
        const maxKey = reqBody.max_completion_tokens != null ? 'max_completion_tokens' : (reqBody.max_tokens != null ? 'max_tokens' : null);
        const nextMax = maxKey ? resolveFallbackMaxTokens(errText, reqBody[maxKey]) : null;
        if (nextMax != null) {
          console.warn('[ai-chat] 非流式请求上游拒绝 ' + maxKey + '=' + reqBody[maxKey] + '，自动降档至 ' + nextMax + ' 重试');
          return runOnce(Object.assign({}, reqBody, { [maxKey]: nextMax }), allowCompactRetry, maxTokRetriesLeft - 1);
        }
      }
      throw err;
    }
    const data = resp.data;
    const choice = data && data.choices && data.choices[0];
    const msg = choice && choice.message;
    let content = String((msg && msg.content) || '');
    const reasoning = msg && (msg.reasoning_content || msg.reasoning);
    const toolCalls = Array.isArray(msg && msg.tool_calls) ? msg.tool_calls : [];

    if (replyToolCompat && !content.trim() && toolCalls.length) {
      const replyCall = toolCalls.find(tc => tc && tc.function && tc.function.name === 'submit_reply');
      if (replyCall && replyCall.function.arguments) {
        try {
          const parsedArgs = JSON.parse(replyCall.function.arguments);
          if (parsedArgs && typeof parsedArgs.content === 'string') {
            content = parsedArgs.content;
          }
        } catch (e) { /* ignore malformed tool json */ }
      }
    }

    const result = {
      content,
      finishReason: (choice && choice.finish_reason) || 'stop'
    };
    if (reasoning) result.reasoning = String(reasoning);
    if (msg && msg.reasoning_details) result.reasoning_details = msg.reasoning_details;
    if (msg && msg.extra_content) result.extra_content = msg.extra_content;
    if (toolCalls.length) result.toolCalls = toolCalls;
    const normUsage = normalizeUsage(data && data.usage);
    if (normUsage) result.usage = normUsage;
    return result;
  };

  let lastResult = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal && signal.aborted) break;
    lastResult = await runOnce(body);
    const hasContent = Boolean(lastResult && lastResult.content && String(lastResult.content).trim());
    const hasReasoning = Boolean(lastResult && lastResult.reasoning && String(lastResult.reasoning).trim());
    const hasTools = Boolean(lastResult && Array.isArray(lastResult.toolCalls) && lastResult.toolCalls.length);
    if (hasContent || hasReasoning || hasTools) {
      return lastResult;
    }
    if (attempt < maxAttempts) {
      await sleep(350 * attempt);
    }
  }
  return lastResult || { content: '', finishReason: 'stop' };
}

// 流式解析：逐行解析 SSE `data: {...}`，跨 chunk 缓冲；支持 reasoning_content 增量、tool_calls 聚合与 submit_reply 增量提取
function streamCompletion(url, headers, body, signal, onDelta, onReasoning, idleTimeout, replyToolCompat) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    let content = '';
    let reasoning = '';
    let finishReason = '';
    let settled = false;
    let usage = null;
    let reasoningDetails = null;
    let extraContent = null;
    const toolMap = new Map();
    const replyParser = replyToolCompat ? createSubmitReplyStreamParser(onDelta) : null;

    const finalizeToolCalls = () => Array.from(toolMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v);

    const buildFinalResult = () => {
      const toolCalls = finalizeToolCalls();
      let finalContent = content;
      if (replyToolCompat && !finalContent.trim()) {
        const replyCall = toolCalls.find(tc => tc && tc.function && tc.function.name === 'submit_reply');
        if (replyCall && replyCall.function.arguments) {
          try {
            const parsedArgs = JSON.parse(replyCall.function.arguments);
            if (parsedArgs && typeof parsedArgs.content === 'string') finalContent = parsedArgs.content;
          } catch (e) {
            if (replyParser && replyParser.getExtracted()) finalContent = replyParser.getExtracted();
          }
        }
      }
      const result = { content: finalContent, finishReason: finishReason || 'stop' };
      if (reasoning) result.reasoning = reasoning;
      if (reasoningDetails) result.reasoning_details = reasoningDetails;
      if (extraContent) result.extra_content = extraContent;
      if (toolCalls.length) result.toolCalls = toolCalls;
      if (usage) result.usage = usage;
      return result;
    };

    const IDLE_MS = Math.max(5000, parseInt(idleTimeout, 10) || 180000);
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

    const processSseLine = (rawLine) => {
      const line = String(rawLine || '').trim();
      if (!line.startsWith('data:')) return false;
      const payload = line.slice(5).trim();
      if (!payload) return false;
      if (payload === '[DONE]') {
        finish(null, buildFinalResult());
        return true;
      }
      let parsed;
      try {
        parsed = JSON.parse(payload);
      } catch (e) {
        return false;
      }
      if (parsed.error) {
        const err = new Error(parsed.error.message || '流式响应错误');
        err.response = { status: parsed.error.code || 500, data: parsed.error };
        finish(err);
        return true;
      }
      if (parsed.usage) {
        const normUsage = normalizeUsage(parsed.usage);
        if (normUsage) usage = normUsage;
      }
      const choice = parsed.choices && parsed.choices[0];
      if (!choice) return false;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta;
      if (!delta) return false;

      const think = delta.reasoning_content || delta.reasoning;
      if (think) {
        reasoning += think;
        if (typeof onReasoning === 'function') onReasoning(think);
      }
      if (delta.reasoning_details) {
        reasoningDetails = Array.isArray(delta.reasoning_details)
          ? (Array.isArray(reasoningDetails) ? reasoningDetails.concat(delta.reasoning_details) : delta.reasoning_details.slice())
          : delta.reasoning_details;
      }
      if (delta.extra_content) extraContent = delta.extra_content;
      if (delta.content) {
        content += delta.content;
        if (typeof onDelta === 'function') onDelta(delta.content);
      }
      if (Array.isArray(delta.tool_calls)) {
        delta.tool_calls.forEach((tc, pos) => {
          const tcIdx = tc.index != null ? tc.index : pos;
          let entry = toolMap.get(tcIdx);
          if (!entry) {
            entry = { id: tc.id || ('call_' + tcIdx), type: tc.type || 'function', function: { name: '', arguments: '' } };
            toolMap.set(tcIdx, entry);
          }
          if (tc.id) entry.id = tc.id;
          if (tc.extra_content) entry.extra_content = tc.extra_content;
          if (tc.function) {
            if (tc.function.name) entry.function.name += tc.function.name;
            if (tc.function.arguments) {
              entry.function.arguments += tc.function.arguments;
              if (replyParser && entry.function.name === 'submit_reply') {
                replyParser.feed(entry.function.arguments);
              }
            }
          }
        });
      }
      return false;
    };

    touch();
    axios.post(url, body, { headers, responseType: 'stream', timeout: 0, signal: idleCtrl.signal, maxBodyLength: Infinity, maxContentLength: Infinity, ...safeAxiosOpts() })
      .then(resp => {
        touch();
        resp.data.on('data', chunk => {
          if (settled) return;
          touch();
          buffer += chunk.toString('utf8');
          let idx;
          while ((idx = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 1);
            if (processSseLine(line)) return;
          }
        });
        resp.data.on('end', () => {
          if (!settled && buffer.trim()) {
            const tailLines = buffer.split(/\r?\n/);
            buffer = '';
            for (const tl of tailLines) {
              if (processSseLine(tl)) return;
            }
          }
          if (!settled) {
            const finalRes = buildFinalResult();
            finish(null, finalRes);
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
 * 执行原生协议驱动请求（Anthropic Messages / Gemini generateContent / Ollama /api/chat）
 */
async function executeNativeDriverRequest(driver, built, opts = {}) {
  const { stream, signal, onDelta, onReasoning, timeout = 300000, idleTimeout = 180000 } = opts;
  if (!stream) {
    const resp = await axios.post(built.url, built.body, { headers: built.headers, timeout, signal, maxBodyLength: Infinity, maxContentLength: Infinity, ...safeAxiosOpts() });
    return driver.parseNonStreamResponse(resp.data);
  }
  return new Promise((resolve, reject) => {
    const idleCtrl = new AbortController();
    let timedOut = false;
    let settled = false;
    let timer = null;
    const touch = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timedOut = true; idleCtrl.abort(); }, Math.max(5000, parseInt(idleTimeout, 10) || 180000));
    };
    const onExtAbort = () => idleCtrl.abort();
    if (signal) {
      if (signal.aborted) idleCtrl.abort();
      else signal.addEventListener('abort', onExtAbort, { once: true });
    }
    const finish = (err, res) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onExtAbort);
      if (err) reject(err); else resolve(res);
    };
    const isOllama = driver.protocol === 'ollama';
    const anthState = driver.protocol === 'anthropic' ? driver.createStreamState() : null;
    const gemState = { content: '', reasoning: '', toolCalls: [], finishReason: 'stop', usage: null };
    let buffer = '';

    const processNativeLine = (rawLine) => {
      const line = String(rawLine || '').trim();
      if (!line) return;
      if (isOllama) {
        let parsed;
        try { parsed = JSON.parse(line); } catch (e) { return; }
        if (parsed.message) {
          if (parsed.message.thinking) { gemState.reasoning += parsed.message.thinking; if (onReasoning) onReasoning(parsed.message.thinking); }
          if (parsed.message.content) { gemState.content += parsed.message.content; if (onDelta) onDelta(parsed.message.content); }
        }
        if (parsed.done) {
          if (parsed.done_reason === 'length') gemState.finishReason = 'length';
          gemState.usage = { prompt_tokens: Number(parsed.prompt_eval_count) || 0, completion_tokens: Number(parsed.eval_count) || 0, total_tokens: (Number(parsed.prompt_eval_count) || 0) + (Number(parsed.eval_count) || 0), cached_tokens: 0, reasoning_tokens: 0 };
        }
        return;
      }
      if (!line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      let parsed;
      try { parsed = JSON.parse(payload); } catch (e) { return; }
      if (driver.protocol === 'anthropic') {
        driver.feedStreamPayload(anthState, parsed, onDelta, onReasoning);
      } else if (driver.protocol === 'gemini') {
        const cand = parsed.candidates && parsed.candidates[0];
        if (cand && cand.content && cand.content.parts) driver.parseParts(cand.content.parts, gemState, onDelta, onReasoning);
        if (cand && cand.finishReason === 'MAX_TOKENS') gemState.finishReason = 'length';
        const u = driver.parseUsage(parsed.usageMetadata);
        if (u) gemState.usage = u;
      }
    };

    touch();
    axios.post(built.url, built.body, { headers: built.headers, responseType: 'stream', timeout: 0, signal: idleCtrl.signal, maxBodyLength: Infinity, maxContentLength: Infinity, ...safeAxiosOpts() })
      .then(resp => {
        touch();
        resp.data.on('data', chunk => {
          if (settled) return;
          touch();
          buffer += chunk.toString('utf8');
          let idx;
          while ((idx = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 1);
            processNativeLine(line);
          }
        });
        resp.data.on('end', () => {
          if (!settled && buffer.trim()) {
            const tailLines = buffer.split(/\r?\n/);
            buffer = '';
            tailLines.forEach(processNativeLine);
          }
          if (driver.protocol === 'anthropic') {
            anthState.usage.total_tokens = anthState.usage.prompt_tokens + anthState.usage.completion_tokens;
            const out = { content: anthState.content, finishReason: anthState.finishReason, usage: anthState.usage };
            if (anthState.reasoning) out.reasoning = anthState.reasoning;
            if (anthState.toolCalls.length) out.toolCalls = anthState.toolCalls;
            return finish(null, out);
          }
          const out = { content: gemState.content, finishReason: gemState.toolCalls.length ? 'tool_calls' : gemState.finishReason };
          if (gemState.reasoning) out.reasoning = gemState.reasoning;
          if (gemState.toolCalls.length) out.toolCalls = gemState.toolCalls;
          if (gemState.usage) out.usage = gemState.usage;
          return finish(null, out);
        });
        resp.data.on('error', err => finish(timedOut ? new Error('模型响应超时') : err));
      })
      .catch(err => finish(timedOut ? new Error('模型响应超时') : err));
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
    await validateProviderEndpoint(url);
    const resp = await axios.post(url, { model: embCfg.model_key, input: texts }, { headers, timeout: 60000, maxBodyLength: Infinity, maxContentLength: Infinity, ...safeAxiosOpts() });
    const data = resp.data && resp.data.data;
    if (!Array.isArray(data)) return null;
    return data.sort((a, b) => a.index - b.index).map(d => d.embedding);
  } catch (err) {
    console.error('[ai-chat] embeddings 调用失败:', normalizeError(err));
    return null;
  }
}

module.exports = {
  resolveModel, resolveUtilityModel, resolveSlotModel,
  getUserModelSlots, saveUserModelSlots,
  resolveEmbeddings, resolveUserOrGlobalEmbeddings, resolveUserTavilyKey,
  callChatCompletion, callEmbeddings,
  fetchModelList, validateProviderEndpoint, normalizeApiBaseUrl, probeModelHealth,
  normalizeUsage, POLLINATIONS_ENDPOINT,
  isHttp413Error, compactMessagesFor413, resolveFallbackMaxTokens
};
