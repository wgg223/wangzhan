/**
 * Anthropic Claude 原生 Messages API 驱动（/v1/messages）
 */
function parseDataUri(url) {
  const m = String(url || '').match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) return null;
  return { media_type: m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase(), data: m[2] };
}

function toAnthropicContent(content) {
  if (Array.isArray(content)) {
    const parts = [];
    content.forEach(p => {
      if (!p) return;
      if (p.type === 'text' && p.text) parts.push({ type: 'text', text: String(p.text) });
      else if (p.type === 'image_url' && p.image_url && p.image_url.url) {
        const parsed = parseDataUri(p.image_url.url);
        if (parsed) parts.push({ type: 'image', source: { type: 'base64', media_type: parsed.media_type, data: parsed.data } });
        else if (/^https:\/\//.test(p.image_url.url)) parts.push({ type: 'image', source: { type: 'url', url: p.image_url.url } });
      }
    });
    return parts.length ? parts : [{ type: 'text', text: '' }];
  }
  return [{ type: 'text', text: String(content == null ? '' : content) }];
}

function convertMessages(messages) {
  const systemParts = [];
  const out = [];
  (Array.isArray(messages) ? messages : []).forEach(m => {
    if (!m) return;
    if (m.role === 'system') {
      const text = Array.isArray(m.content) ? m.content.filter(p => p && p.type === 'text').map(p => p.text).join('\n') : String(m.content || '');
      if (text.trim()) systemParts.push(text.trim());
      return;
    }
    if (m.role === 'tool') {
      const toolBlock = { type: 'tool_result', tool_use_id: m.tool_call_id || 'call_0', content: String(m.content || '') };
      const last = out[out.length - 1];
      if (last && last.role === 'user') last.content.push(toolBlock);
      else out.push({ role: 'user', content: [toolBlock] });
      return;
    }
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const blocks = toAnthropicContent(m.content);
    if (role === 'assistant' && Array.isArray(m.tool_calls)) {
      m.tool_calls.forEach(tc => {
        if (!tc || !tc.function) return;
        let inputObj = {};
        try { inputObj = JSON.parse(tc.function.arguments || '{}'); } catch (e) { inputObj = {}; }
        blocks.push({ type: 'tool_use', id: tc.id || 'call_0', name: tc.function.name, input: inputObj });
      });
    }
    // 合并相邻同角色消息（Anthropic 强制要求 user/assistant 交替）
    const prev = out[out.length - 1];
    if (prev && prev.role === role) {
      prev.content = prev.content.concat(blocks);
    } else {
      out.push({ role, content: blocks });
    }
  });
  if (!out.length) out.push({ role: 'user', content: [{ type: 'text', text: '' }] });
  return { system: systemParts.join('\n\n'), messages: out };
}

function buildRequest(modelInfo, messages, opts = {}) {
  const gp = opts.genParams || {};
  let baseUrl = String(modelInfo.api_endpoint || 'https://api.anthropic.com/v1').trim().replace(/\/+$/, '');
  baseUrl = baseUrl.replace(/\/messages$/i, '').replace(/\/+$/, '');
  if (!/\/v1$/i.test(baseUrl)) baseUrl += '/v1';
  const conv = convertMessages(messages);
  const headers = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01'
  };
  if (modelInfo.api_key) headers['x-api-key'] = modelInfo.api_key;
  const maxTokens = Math.max(1, parseInt(gp.max_tokens != null ? gp.max_tokens : modelInfo.max_tokens, 10) || 4096);
  const body = {
    model: modelInfo.model_key,
    max_tokens: maxTokens,
    messages: conv.messages,
    stream: Boolean(opts.stream)
  };
  if (conv.system) body.system = conv.system;
  if (gp.temperature != null) body.temperature = Math.min(1, Math.max(0, Number(gp.temperature)));
  if (gp.top_p != null && gp.top_p < 1) body.top_p = Number(gp.top_p);
  if (gp.top_k != null && gp.top_k > 0) body.top_k = parseInt(gp.top_k, 10);
  if (Array.isArray(gp.stop) && gp.stop.length) body.stop_sequences = gp.stop.slice(0, 8);
  if (gp.reasoning_effort && maxTokens > 1024) {
    const budgetMap = { low: 2048, medium: 4096, high: 8192 };
    const maxSafeThinking = Math.max(1024, Math.min(maxTokens - 1024, Math.floor(maxTokens * 0.6)));
    const tb = Math.min(budgetMap[gp.reasoning_effort] || 2048, maxSafeThinking);
    if (tb >= 1024 && maxTokens - tb >= 1024) {
      body.thinking = { type: 'enabled', budget_tokens: tb };
      delete body.temperature;
    }
  }
  if (Array.isArray(opts.tools) && opts.tools.length) {
    body.tools = opts.tools.filter(t => t && t.function).map(t => ({
      name: t.function.name,
      description: t.function.description || '',
      input_schema: t.function.parameters || { type: 'object', properties: {} }
    }));
  }
  return { url: `${baseUrl}/messages`, headers, body };
}

function parseNonStreamResponse(data) {
  let content = '';
  let reasoning = '';
  const toolCalls = [];
  (Array.isArray(data && data.content) ? data.content : []).forEach(block => {
    if (!block) return;
    if (block.type === 'text') content += block.text || '';
    else if (block.type === 'thinking') reasoning += block.thinking || '';
    else if (block.type === 'tool_use') {
      toolCalls.push({
        id: block.id || ('call_' + toolCalls.length),
        type: 'function',
        function: { name: block.name, arguments: JSON.stringify(block.input || {}) }
      });
    }
  });
  const stopMap = { end_turn: 'stop', max_tokens: 'length', stop_sequence: 'stop', tool_use: 'tool_calls' };
  const result = {
    content,
    finishReason: stopMap[data && data.stop_reason] || 'stop'
  };
  if (reasoning) result.reasoning = reasoning;
  if (toolCalls.length) result.toolCalls = toolCalls;
  if (data && data.usage) {
    const u = data.usage;
    const prompt = (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
    const completion = Number(u.output_tokens) || 0;
    result.usage = {
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: prompt + completion,
      cached_tokens: Number(u.cache_read_input_tokens) || 0,
      reasoning_tokens: 0
    };
  }
  return result;
}

function createStreamState() {
  return { content: '', reasoning: '', toolCalls: [], curToolIdx: -1, finishReason: 'stop', usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, cached_tokens: 0, reasoning_tokens: 0 } };
}

function feedStreamPayload(state, parsed, onDelta, onReasoning) {
  if (!parsed || typeof parsed !== 'object') return;
  if (parsed.type === 'message_start' && parsed.message && parsed.message.usage) {
    const u = parsed.message.usage;
    state.usage.cached_tokens = Number(u.cache_read_input_tokens) || 0;
    state.usage.prompt_tokens = (Number(u.input_tokens) || 0) + state.usage.cached_tokens;
  } else if (parsed.type === 'content_block_start' && parsed.content_block && parsed.content_block.type === 'tool_use') {
    state.toolCalls.push({
      id: parsed.content_block.id || ('call_' + state.toolCalls.length),
      type: 'function',
      function: { name: parsed.content_block.name || '', arguments: '' }
    });
    state.curToolIdx = state.toolCalls.length - 1;
  } else if (parsed.type === 'content_block_delta' && parsed.delta) {
    if (parsed.delta.type === 'text_delta' && parsed.delta.text) {
      state.content += parsed.delta.text;
      if (onDelta) onDelta(parsed.delta.text);
    } else if (parsed.delta.type === 'thinking_delta' && parsed.delta.thinking) {
      state.reasoning += parsed.delta.thinking;
      if (onReasoning) onReasoning(parsed.delta.thinking);
    } else if (parsed.delta.type === 'input_json_delta' && parsed.delta.partial_json && state.curToolIdx >= 0) {
      state.toolCalls[state.curToolIdx].function.arguments += parsed.delta.partial_json;
    }
  } else if (parsed.type === 'message_delta') {
    if (parsed.delta && parsed.delta.stop_reason) {
      state.finishReason = parsed.delta.stop_reason === 'max_tokens' ? 'length' : (parsed.delta.stop_reason === 'tool_use' ? 'tool_calls' : 'stop');
    }
    if (parsed.usage && parsed.usage.output_tokens != null) {
      state.usage.completion_tokens = Number(parsed.usage.output_tokens) || 0;
    }
  }
}

module.exports = {
  protocol: 'anthropic',
  buildRequest,
  parseNonStreamResponse,
  createStreamState,
  feedStreamPayload,
  convertMessages
};
