/**
 * AI 图片生成服务 - 公共工具
 * 下载/解码/魔数校验/存盘/错误归一化
 */
const rawAxios = require('axios');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { safeFetchBuffer, getSafeAxiosOptions } = require('../../../core/utils/safe-fetch');
const { sleep } = require('../../../core/utils/common');

const DEFAULT_LOCAL_AI_HOSTS = ['127.0.0.1', 'localhost', '::1'];

function assertAllowedLocalAiUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch (e) {
    throw new Error('本地 AI 服务地址格式不正确');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('本地 AI 服务仅支持 http/https 协议');
  }
  if (parsed.username || parsed.password) {
    throw new Error('本地 AI 服务地址禁止包含账号密码');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === '169.254.169.254' || host.startsWith('169.254.') || /^fe[89ab]/.test(host)) {
    throw new Error('禁止访问链路本地或云元数据地址');
  }
  const rawAllow = String(process.env.ALLOWED_LOCAL_AI_HOSTS || '').trim();
  const allowList = rawAllow
    ? rawAllow.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
    : DEFAULT_LOCAL_AI_HOSTS;
  const hostWithPort = parsed.host.toLowerCase();
  if (!allowList.includes(host) && !allowList.includes(hostWithPort)) {
    throw new Error('本地 AI 服务地址不在白名单中（可通过 ALLOWED_LOCAL_AI_HOSTS 配置）');
  }
  return parsed.toString();
}

function createSafeAxios({ allowPrivate = false } = {}) {
  const client = rawAxios.create();
  client.interceptors.request.use((config) => {
    if (!allowPrivate) {
      // 云端 Provider 永远强制绑定 safeLookup 与禁用重定向，不受 ALLOW_PRIVATE_AI_ENDPOINTS 影响
      return Object.assign({}, config, getSafeAxiosOptions({ allowPrivate: false }));
    }
    const targetUrl = config.baseURL
      ? new URL(String(config.url || ''), String(config.baseURL)).toString()
      : String(config.url || '');
    assertAllowedLocalAiUrl(targetUrl);
    return Object.assign({}, config, getSafeAxiosOptions({ allowPrivate: true }));
  });
  client.isCancel = rawAxios.isCancel;
  return client;
}

const safeAxios = createSafeAxios({ allowPrivate: false });
const localSafeAxios = createSafeAxios({ allowPrivate: true });

// 生成图存储根目录（web 可访问）
const UPLOAD_ROOT = path.join(__dirname, '../../../../public/uploads/ai-images');
const MAX_IMAGE_SIZE = 100 * 1024 * 1024; // 100MB（RunningHub 等超高清模型可生成 1 亿像素大图）

/**
 * 规范化服务商 Base URL，并去掉后台误填的完整接口后缀。
 * 只处理明确端点，不猜测自定义反向代理路径。
 * @param {string} value
 * @param {string[]} [aliases]
 * @returns {string}
 */
function normalizeApiBase(value, aliases = []) {
  const raw = String(value || '').trim();
  let url;
  try {
    url = new URL(raw);
  } catch (e) {
    throw Object.assign(new Error('服务商地址格式不正确，请填写完整的 http(s) 地址'), { code: 'BAD_CONFIG' });
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw Object.assign(new Error('服务商地址仅支持无账号密码、无查询参数的 http(s) 地址'), { code: 'BAD_CONFIG' });
  }
  const suffixes = ['chat/completions', ...aliases]
    .map(item => String(item || '').replace(/^\/+|\/+$/g, ''))
    .filter(Boolean);
  let pathname = url.pathname.replace(/\/+$/, '');
  const matched = suffixes.find(suffix => pathname.endsWith(`/${suffix}`));
  if (matched) pathname = pathname.slice(0, -(matched.length + 1));
  return `${url.origin}${pathname}`;
}

/**
 * 拼接服务商接口；Base URL 已填成完整接口时自动去掉重复后缀。
 * @param {string} baseUrl
 * @param {string} endpoint 相对路径或完整 http(s) URL
 * @param {string[]} [aliases] Base URL 中可识别的其他同族端点
 * @returns {string}
 */
function apiUrl(baseUrl, endpoint, aliases = []) {
  const suffix = String(endpoint || '').trim();
  if (/^https?:\/\//i.test(suffix)) return suffix.replace(/\/+$/, '');
  const cleanPath = suffix.replace(/^\/+|\/+$/g, '');
  if (!cleanPath) return normalizeApiBase(baseUrl, aliases);
  return `${normalizeApiBase(baseUrl, [cleanPath, ...aliases])}/${cleanPath}`;
}

/** 读取本地参考图并转成服务商要求的 Data URL，避免裸 Base64 被拒绝。 */
async function readImageDataUrl(filePath, maxBytes = MAX_IMAGE_SIZE) {
  const buffer = await fs.promises.readFile(filePath);
  if (!buffer.length || buffer.length > maxBytes) {
    throw Object.assign(new Error('参考图为空或超过大小限制'), { code: 'INVALID_IMAGE' });
  }
  const type = sniffImageType(buffer);
  if (!type) {
    throw Object.assign(new Error('参考图不是有效的图片格式'), { code: 'INVALID_IMAGE' });
  }
  return `data:${type.mime};base64,${buffer.toString('base64')}`;
}

/**
 * 通过魔数嗅探图片类型
 * @param {Buffer} buffer
 * @returns {{mime: string, ext: string}|null}
 */
function sniffImageType(buffer) {
  if (!buffer || buffer.length < 12) return null;
  // PNG
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) {
    return { mime: 'image/png', ext: '.png' };
  }
  // JPEG
  if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  // WebP (RIFF....WEBP)
  if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
      buffer.slice(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp' };
  }
  // GIF
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
    return { mime: 'image/gif', ext: '.gif' };
  }
  // BMP（BM）
  if (buffer[0] === 0x42 && buffer[1] === 0x4D) {
    return { mime: 'image/bmp', ext: '.bmp' };
  }
  // TIFF（II*\0 小端 / MM\0* 大端）
  if ((buffer[0] === 0x49 && buffer[1] === 0x49 && buffer[2] === 0x2A && buffer[3] === 0x00) ||
      (buffer[0] === 0x4D && buffer[1] === 0x4D && buffer[2] === 0x00 && buffer[3] === 0x2A)) {
    return { mime: 'image/tiff', ext: '.tiff' };
  }
  // AVIF / HEIC：ISO BMFF，第 4-7 字节为 'ftyp'，品牌在第 8-11 字节
  if (buffer.length >= 12 && buffer.slice(4, 8).toString('ascii') === 'ftyp') {
    const brand = buffer.slice(8, 12).toString('ascii').toLowerCase();
    if (brand === 'avif' || brand === 'avis') return { mime: 'image/avif', ext: '.avif' };
    if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'mif1') {
      return { mime: 'image/heic', ext: '.heic' };
    }
  }
  return null;
}

/**
 * 将生成的图片字节落盘到 public/uploads/ai-images/YYYYMM/
 * @param {Buffer} buffer
 * @param {string} [prefix='ai'] - 文件名前缀（ai=生成图, ref=参考图）
 * @returns {string} web 相对路径，如 /uploads/ai-images/202608/ai-xxx.png
 */
function saveImageBuffer(buffer, prefix = 'ai') {
  const type = sniffImageType(buffer);
  if (!type) {
    const err = new Error('生成结果不是有效的图片文件');
    err.code = 'INVALID_IMAGE';
    throw err;
  }
  if (buffer.length > MAX_IMAGE_SIZE) {
    const err = new Error(`生成图片超过 ${MAX_IMAGE_SIZE / 1024 / 1024}MB 限制`);
    err.code = 'IMAGE_TOO_LARGE';
    throw err;
  }
  const now = new Date();
  const monthDir = String(now.getFullYear()) + String(now.getMonth() + 1).padStart(2, '0');
  const dir = path.join(UPLOAD_ROOT, monthDir);
  fs.mkdirSync(dir, { recursive: true });
  const filename = `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${type.ext}`;
  fs.writeFileSync(path.join(dir, filename), buffer);
  return `/uploads/ai-images/${monthDir}/${filename}`;
}

/**
 * 保存参考图（图生图输入）
 * @param {Buffer} buffer
 * @returns {string} web 相对路径
 */
function saveReferenceImage(buffer) {
  return saveImageBuffer(buffer, 'ref');
}

/**
 * 下载远程图片为 Buffer（arraybuffer）
 * @param {string} url
 * @param {Object} [headers]
 * @returns {Promise<Buffer>}
 */
async function downloadImage(url, headers = {}) {
  return downloadImageSafely(url, { headers });
}

/**
 * 安全下载服务商返回的图片 URL。
 * 与可直接配置内网端点的 generate 请求不同，结果 URL 必须阻止 SSRF 和危险重定向。
 * @param {string} url
 * @param {Object} [options]
 * @returns {Promise<Buffer>}
 */
async function downloadImageSafely(url, options = {}) {
  const result = await safeFetchBuffer(url, {
    maxBytes: MAX_IMAGE_SIZE,
    maxRedirects: 3,
    timeoutMs: 60000,
    headers: { Accept: 'image/*', ...(options.headers || {}) },
    signal: options.signal
  });
  if (result.status < 200 || result.status >= 300) {
    const err = new Error(`结果图片下载失败（HTTP ${result.status}）`);
    err.code = 'FETCH_FAILED';
    throw err;
  }
  return result.buffer;
}

/**
 * 从 OpenAI 兼容响应的 b64_json / url 提取图片 Buffer
 * @param {Object} item - data 数组元素
 * @returns {Promise<Buffer>}
 */
async function resolveImageItem(item) {
  if (!item) {
    const err = new Error('API 未返回图片数据');
    err.code = 'EMPTY_RESPONSE';
    throw err;
  }
  if (item.b64_json || item.b64_image) {
    return Buffer.from(item.b64_json || item.b64_image, 'base64');
  }
  if (item.url) {
    return downloadImageSafely(item.url);
  }
  const err = new Error('API 返回格式无法识别（缺少 url 或 b64_json）');
  err.code = 'BAD_RESPONSE';
  throw err;
}

/**
 * 解析尺寸字符串 '1024x1024' 或 '1024*1024'
 * @param {string} size
 * @returns {{width: number, height: number}}
 */
function parseSize(size) {
  const m = String(size || '').match(/^(\d{1,4})[x*](\d{1,4})$/);
  if (!m) return { width: 1024, height: 1024 };
  return { width: parseInt(m[1], 10), height: parseInt(m[2], 10) };
}

/** 提取服务商 JSON / 纯文本 / Buffer 错误体，避免把上游细节丢成 [object Object]。 */
function providerErrorDetails(data) {
  let body = data;
  if (Buffer.isBuffer(body)) {
    try { body = JSON.parse(body.toString('utf8')); } catch (e) { body = body.toString('utf8'); }
  }
  if (typeof body === 'string') {
    const text = body.trim();
    if (!text) return {};
    try { body = JSON.parse(text); } catch (e) { return { message: text }; }
  }
  if (!body || typeof body !== 'object') return {};

  const nested = body.error && typeof body.error === 'object' ? body.error : {};
  const pick = (...values) => values.find(value => typeof value === 'string' && value.trim());
  return {
    code: pick(body.code, nested.code, body.type, nested.type),
    message: pick(body.message, nested.message, body.detail, body.msg,
      typeof body.error === 'string' ? body.error : '', nested.detail, nested.msg),
    requestId: pick(body.request_id, body.requestId, nested.request_id, nested.requestId)
  };
}

function readableProviderText(text) {
  return String(text || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

function actionableProviderError(status, details) {
  const code = details.code || '';
  if (code === 'ModelNotOpen') {
    return '当前 API Key 所属账号尚未开通该豆包模型服务，请先在火山方舟控制台开通对应模型';
  }
  if (code === 'InvalidEndpointOrModel.ModelIDAccessDisabled') {
    return '当前账号不允许直接通过 Model ID 调用，请在后台将模型改为有权限的推理接入点 ID（ep- 开头）';
  }
  if (code === 'InvalidEndpointOrModel.NotFound') {
    return '豆包模型或推理接入点不存在，或当前 API Key 无权访问；请确认模型已开通，必要时改用推理接入点 ID（ep- 开头）';
  }
  if (code === 'PathNotFound' || code === 'InvalidAction') {
    return '豆包 API 路径无效，请检查服务商地址是否为 https://ark.cn-beijing.volces.com/api/v3';
  }
  return '';
}

/**
 * 归一化 axios/生成错误为中文提示
 * @param {Error} err
 * @returns {string}
 */
function normalizeError(err) {
  if (!err) return '未知错误';
  if (err.code === 'INVALID_IMAGE') return err.message;
  if (err.code === 'IMAGE_TOO_LARGE') return err.message;
  if (err.code === 'EMPTY_RESPONSE') return err.message;
  if (err.code === 'BAD_RESPONSE') return err.message;
  if (err.response) {
    const status = err.response.status;
    const details = providerErrorDetails(err.response.data);
    const upstream = readableProviderText(details.message);
    const suffix = [
      details.code ? `错误码：${details.code}` : '',
      details.requestId ? `请求 ID：${details.requestId.slice(0, 120)}` : ''
    ].filter(Boolean).join('，');
    const withDetails = (message) => [message, upstream, suffix].filter(Boolean).join('；');

    if (status === 401) return withDetails('API Key 无效或未配置，请在后台检查服务商配置');
    if (status === 403) return withDetails('API Key 无权执行此操作，请检查账号权限和服务商配置');
    if (status === 413) return withDetails('上传图片或请求体超出服务商限制（HTTP 413），请压缩图片尺寸后重试');
    if (status === 429) return withDetails('触发服务商限流，请稍后再试');
    if (status === 400 || status === 404 || status === 422) {
      const actionable = actionableProviderError(status, details);
      if (actionable) return withDetails(actionable);
      return withDetails(upstream ? '服务商拒绝请求' : `服务商返回错误（HTTP ${status}）`);
    }
    if (status === 402) return withDetails('服务商账户余额不足');
    return withDetails(`服务商返回错误（HTTP ${status}）`);
  }
  if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') return '连接服务商超时，请稍后再试';
  if (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN' ||
      err.code === 'ECONNRESET' || err.code === 'ENETUNREACH' || err.code === 'ERR_NETWORK') {
    return '无法连接服务商，请检查网络或服务商配置';
  }
  if (err.code === 'TIMEOUT') return '生成超时，请稍后再试';
  if (err.code === 'CANCELLED' || err.code === 'ERR_CANCELED' || err.name === 'CanceledError') return '任务已取消';
  if (err.code === 'BAD_CONFIG') return err.message;
  if (err.code === 'AUTH_FAILED') return err.message;
  if (err.code === 'PROVIDER_FAILED') return err.message;
  if (err.code === 'FETCH_FAILED') return err.message;
  if (err.message && err.message !== '') return err.message;
  return '生成失败，请稍后再试';
}

module.exports = {
  UPLOAD_ROOT,
  MAX_IMAGE_SIZE,
  normalizeApiBase,
  apiUrl,
  readImageDataUrl,
  sniffImageType,
  saveImageBuffer,
  saveReferenceImage,
  downloadImage,
  downloadImageSafely,
  resolveImageItem,
  parseSize,
  normalizeError,
  sleep,
  createSafeAxios,
  assertAllowedLocalAiUrl,
  safeAxios,
  localSafeAxios
};
