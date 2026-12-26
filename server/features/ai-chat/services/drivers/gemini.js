/**
 * Google Gemini 原生 API 驱动（/v1beta/models/{model}:generateContent | :streamGenerateContent）
 */
function parseDataUri(url) {
  const m = String(url || '').match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) return null;
  return { mimeType: m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase(), data: m[2] };
}

function toGeminiParts(content) {
  if (Array.isArray(content)) {
    const parts = [];
    content.forEach(p => {
      if (!p) return;
      if (p.type === 'text' && p.text) parts.push({ text: String(p.text) });
      else if (p.type === 'image_url' && p.image_url && p.image_url.url) {
        const parsed = parseDataUri(p.image_url.url);
        if (parsed) parts.push({ inlineData: parsed });
      }
    });
    return parts.length ? parts : [{ text: '' }];
  }
  return [{ text: String(content == null ? '' : content) }];
}

function convertMessages(messages) {
  const systemParts = [];
  const contents = [];
  (Array.isArray(messages) ? messages : []).forEach(m => {
    if (!m) return;
    if (m.role === 'system') {
      const t = Array.isArray(m.content) ? m.content.filter(p => p && p.type === 'text').map(p => p.text).join('\n') : String(m.content || '');
      if (t.trim()) systemParts.push({ text: t.trim() });
      return;
    }
    if (m.role === 'tool') {
      let respObj = {};
      try { respObj = JSON.parse(m.content || '{}'); } catch (e) { respObj = { result: String(m.content || '') }; }
      contents.push({
        role: 'user',
        parts: [{ functionResponse: { name: m.name || 'tool', response: respObj } }]
      });
      return;
    }
    const role = m.role === 'assistant' ? 'model' : 'user';
    const parts = toGeminiParts(m.content);
    if (role === 'model' && Array.isArray(m.tool_calls)) {
      m.tool_calls.forEach(tc => {
        if (!tc || !tc.function) return;
        let args = {};
        try { args = JSON.parse(tc.function.arguments || '{}'); } catch (e) { args = {}; }
        parts.push({ functionCall: { name: tc.function.name, args } });
      });
    }
    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) prev.parts = prev.parts.concat(parts);
    else contents.push({ role, parts });
  });
  return { systemInstruction: systemParts.length ? { parts: systemParts } : undefined, contents };
}

function buildRequest(modelInfo, messages, opts = {}) {
  const gp = opts.genParams || {};
  let baseUrl = String(modelInfo.api_endpoint || 'https://generativelanguage.googleapis.com/v1beta').trim().replace(/\/+$/, '');
  baseUrl = baseUrl.replace(/\/openai$/i, '').replace(/\/+$/, '');
  if (!/\/v1(?:beta|alpha)?$/i.test(baseUrl)) baseUrl += '/v1beta';
  const action = opts.stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
  const url = `${baseUrl}/models/${encodeURIComponent(modelInfo.model_key)}:${action}`;
  const headers = { 'Content-Type': 'application/json' };
  if (modelInfo.api_key) headers['x-goog-api-key'] = modelInfo.api_key;
  const conv = convertMessages(messages);
  const generationConfig = {
    maxOutputTokens: parseInt(gp.max_tokens != null ? gp.max_tokens : modelInfo.max_tokens, 10) || 4096
  };
  if (gp.temperature != null) generationConfig.temperature = Number(gp.temperature);
  if (gp.top_p != null && gp.top_p < 1) generationConfig.topP = Number(gp.top_p);
  if (gp.top_k != null && gp.top_k > 0) generationConfig.topK = parseInt(gp.top_k, 10);
  if (Number.isInteger(gp.seed)) generationConfig.seed = gp.seed;
  if (Array.isArray(gp.stop) && gp.stop.length) generationConfig.stopSequences = gp.stop.slice(0, 5);
  if (gp.reasoning_effort) {
    const budgetMap = { low: 1024, medium: 4096, high: 8192 };
    generationConfig.thinkingConfig = { thinkingBudget: budgetMap[gp.reasoning_effort] || 1024 };
  }
  const body = { contents: conv.contents, generationConfig };
  if (conv.systemInstruction) body.systemInstruction = conv.systemInstruction;
  if (Array.isArray(opts.tools) && opts.tools.length) {
    body.tools = [{
      functionDeclarations: opts.tools.filter(t => t && t.function).map(t => ({
        name: t.function.name,
        description: t.function.description || '',
        parameters: t.function.parameters || { type: 'object', properties: {} }
      }))
    }];
  }
  return { url, headers, body };
}

function parseParts(parts, state, onDelta, onReasoning) {
  (Array.isArray(parts) ? parts : []).forEach(p => {
    if (!p) return;
    if (p.thought && p.text) {
      state.reasoning += p.text;
      if (onReasoning) onReasoning(p.text);
    } else if (p.text) {
      state.content += p.text;
      if (onDelta) onDelta(p.text);
    } else if (p.functionCall) {
      state.toolCalls.push({
        id: 'call_' + state.toolCalls.length,
        type: 'function',
        function: { name: p.functionCall.name, arguments: JSON.stringify(p.functionCall.args || {}) }
      });
    }
  });
}

function parseUsage(meta) {
  if (!meta) return null;
  const prompt = Number(meta.promptTokenCount) || 0;
  const completion = Number(meta.candidatesTokenCount) || 0;
  const reasoning = Number(meta.thoughtsTokenCount) || 0;
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: Number(meta.totalTokenCount) || (prompt + completion + reasoning),
    cached_tokens: Number(meta.cachedContentTokenCount) || 0,
    reasoning_tokens: reasoning
  };
}

function parseNonStreamResponse(data) {
  const state = { content: '', reasoning: '', toolCalls: [] };
  const cand = data && data.candidates && data.candidates[0];
  if (cand && cand.content && cand.content.parts) parseParts(cand.content.parts, state);
  const fr = cand && cand.finishReason;
  const result = {
    content: state.content,
    finishReason: fr === 'MAX_TOKENS' ? 'length' : (state.toolCalls.length ? 'tool_calls' : 'stop')
  };
  if (state.reasoning) result.reasoning = state.reasoning;
  if (state.toolCalls.length) result.toolCalls = state.toolCalls;
  const usage = parseUsage(data && data.usageMetadata);
  if (usage) result.usage = usage;
  return result;
}

module.exports = {
  protocol: 'gemini',
  buildRequest,
  parseNonStreamResponse,
  parseParts,
  parseUsage,
  convertMessages
};
