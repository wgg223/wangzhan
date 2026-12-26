/**
 * OpenAI 兼容协议驱动（OpenAI / DeepSeek / OpenRouter / Qwen / 各类兼容代理）
 */
function sanitizeMessages(messages) {
  return (Array.isArray(messages) ? messages : []).map(m => {
    if (!m || typeof m !== 'object') return m;
    const out = {};
    Object.keys(m).forEach(k => { if (k[0] !== '_') out[k] = m[k]; });
    return out;
  });
}

function buildRequest(modelInfo, messages, opts = {}) {
  const gp = opts.genParams || {};
  const baseUrl = String(modelInfo.api_endpoint || 'https://api.openai.com/v1').trim().replace(/\/+$/, '')
    .replace(/\/(chat\/completions|completions|embeddings|models)$/i, '').replace(/\/+$/, '');
  const isOpenRouter = /openrouter\.ai/i.test(baseUrl) || String(modelInfo.provider || '').toLowerCase() === 'openrouter';
  const headers = { 'Content-Type': 'application/json' };
  if (modelInfo.api_key) headers.Authorization = 'Bearer ' + modelInfo.api_key;
  if (isOpenRouter) {
    headers['HTTP-Referer'] = 'https://this-web.local';
    headers['X-Title'] = 'this web';
  }
  const body = {
    model: modelInfo.model_key,
    messages: sanitizeMessages(messages),
    temperature: gp.temperature != null ? gp.temperature : modelInfo.temperature,
    max_tokens: gp.max_tokens != null ? gp.max_tokens : modelInfo.max_tokens
  };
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
  if (Array.isArray(opts.tools) && opts.tools.length) body.tools = opts.tools;
  if (opts.toolChoice) body.tool_choice = opts.toolChoice;
  if (opts.stream) {
    body.stream = true;
    if (opts.includeUsage !== false) body.stream_options = { include_usage: true };
  }
  return { url: `${baseUrl}/chat/completions`, headers, body };
}

function parseNonStreamResponse(data) {
  const choice = data && data.choices && data.choices[0];
  const msg = choice && choice.message;
  const result = {
    content: String((msg && msg.content) || ''),
    finishReason: (choice && choice.finish_reason) || 'stop'
  };
  const reasoning = msg && (msg.reasoning_content || msg.reasoning);
  if (reasoning) result.reasoning = String(reasoning);
  if (msg && msg.reasoning_details) result.reasoning_details = msg.reasoning_details;
  if (msg && msg.extra_content) result.extra_content = msg.extra_content;
  if (Array.isArray(msg && msg.tool_calls) && msg.tool_calls.length) result.toolCalls = msg.tool_calls;
  if (data && data.usage) {
    const u = data.usage;
    result.usage = {
      prompt_tokens: Number(u.prompt_tokens) || 0,
      completion_tokens: Number(u.completion_tokens) || 0,
      total_tokens: Number(u.total_tokens) || ((Number(u.prompt_tokens) || 0) + (Number(u.completion_tokens) || 0)),
      cached_tokens: Number((u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) || u.prompt_cache_hit_tokens || u.cached_tokens || 0),
      reasoning_tokens: Number((u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens) || u.reasoning_tokens || 0)
    };
  }
  return result;
}

module.exports = {
  protocol: 'openai',
  buildRequest,
  parseNonStreamResponse,
  sanitizeMessages
};
