/**
 * Ollama 本地原生 API 驱动（/api/chat NDJSON 流 + /api/tags 模型列表）
 */
function parseBase64Image(url) {
  const m = String(url || '').match(/^data:image\/[^;]+;base64,([A-Za-z0-9+/=]+)$/i);
  return m ? m[1] : null;
}

function convertMessages(messages) {
  return (Array.isArray(messages) ? messages : []).map(m => {
    if (!m) return null;
    const role = m.role === 'assistant' ? 'assistant' : (m.role === 'system' ? 'system' : 'user');
    if (Array.isArray(m.content)) {
      const texts = [];
      const images = [];
      m.content.forEach(p => {
        if (!p) return;
        if (p.type === 'text' && p.text) texts.push(String(p.text));
        else if (p.type === 'image_url' && p.image_url && p.image_url.url) {
          const b64 = parseBase64Image(p.image_url.url);
          if (b64) images.push(b64);
        }
      });
      const item = { role, content: texts.join('\n') };
      if (images.length) item.images = images;
      return item;
    }
    return { role, content: String(m.content == null ? '' : m.content) };
  }).filter(Boolean);
}

function buildRequest(modelInfo, messages, opts = {}) {
  const gp = opts.genParams || {};
  let baseUrl = String(modelInfo.api_endpoint || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
  baseUrl = baseUrl.replace(/\/(api\/chat|v1|chat\/completions)$/i, '').replace(/\/+$/, '');
  const options = {};
  if (gp.temperature != null) options.temperature = Number(gp.temperature);
  if (gp.top_p != null && gp.top_p < 1) options.top_p = Number(gp.top_p);
  if (gp.top_k != null && gp.top_k > 0) options.top_k = parseInt(gp.top_k, 10);
  if (gp.min_p != null && gp.min_p > 0) options.min_p = Number(gp.min_p);
  if (gp.repetition_penalty != null && gp.repetition_penalty > 0) options.repeat_penalty = Number(gp.repetition_penalty);
  if (Number.isInteger(gp.seed)) options.seed = gp.seed;
  if (Array.isArray(gp.stop) && gp.stop.length) options.stop = gp.stop.slice(0, 8);
  const maxTokens = parseInt(gp.max_tokens != null ? gp.max_tokens : modelInfo.max_tokens, 10);
  if (maxTokens > 0) options.num_predict = maxTokens;
  const body = {
    model: modelInfo.model_key,
    messages: convertMessages(messages),
    stream: Boolean(opts.stream),
    options
  };
  return { url: `${baseUrl}/api/chat`, tagsUrl: `${baseUrl}/api/tags`, headers: { 'Content-Type': 'application/json' }, body };
}

function parseNonStreamResponse(data) {
  const msg = (data && data.message) || {};
  const result = {
    content: String(msg.content || ''),
    finishReason: (data && data.done_reason === 'length') ? 'length' : 'stop'
  };
  if (msg.thinking) result.reasoning = String(msg.thinking);
  if (data && (data.prompt_eval_count != null || data.eval_count != null)) {
    const prompt = Number(data.prompt_eval_count) || 0;
    const completion = Number(data.eval_count) || 0;
    result.usage = {
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: prompt + completion,
      cached_tokens: 0,
      reasoning_tokens: 0
    };
  }
  return result;
}

module.exports = {
  protocol: 'ollama',
  buildRequest,
  parseNonStreamResponse,
  convertMessages
};
