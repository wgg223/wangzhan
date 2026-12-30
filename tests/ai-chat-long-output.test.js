const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const aiChatSvc = require(path.join(root, 'server', 'features', 'ai-chat', 'services', 'index.js'));
const contextProfileSvc = require(path.join(root, 'server', 'features', 'ai-chat', 'services', 'context-profile.js'));
const anthropicDriver = require(path.join(root, 'server', 'features', 'ai-chat', 'services', 'drivers', 'anthropic.js'));
const providerSvc = require(path.join(root, 'server', 'features', 'ai-chat', 'services', 'provider.js'));

describe('AI chat long-output anti-truncation suite', () => {
  it('recognizes length truncation finish reasons across OpenAI, Anthropic, Gemini, and Ollama', () => {
    assert.equal(aiChatSvc.isLengthTruncated('length'), true);
    assert.equal(aiChatSvc.isLengthTruncated('LENGTH'), true);
    assert.equal(aiChatSvc.isLengthTruncated('max_tokens'), true);
    assert.equal(aiChatSvc.isLengthTruncated('MAX_TOKENS'), true);
    assert.equal(aiChatSvc.isLengthTruncated('model_length'), true);
    assert.equal(aiChatSvc.isLengthTruncated('stop'), false);
    assert.equal(aiChatSvc.isLengthTruncated('end_turn'), false);
    assert.equal(aiChatSvc.isLengthTruncated(''), false);
    assert.equal(aiChatSvc.normalizeFinishReason('MAX_TOKENS'), 'length');
  });

  it('dedupes overlapping continuation seams without eating short words', () => {
    // 明确句尾重叠
    assert.equal(
      aiChatSvc.dedupeContinueOverlap('她推开沉重的木门，看见窗外正下着倾盆大雨。', '看见窗外正下着倾盆大雨。远处的钟楼响了起来。'),
      '远处的钟楼响了起来。'
    );
    // 带前导换行重叠
    assert.equal(
      aiChatSvc.dedupeContinueOverlap('第一段结束于此处。', '\n\n结束于此处。第二段由此开始。'),
      '第二段由此开始。'
    );
    // 无重叠保持原样
    assert.equal(
      aiChatSvc.dedupeContinueOverlap('天色渐渐暗了下来', '，街道两侧亮起了路灯。'),
      '，街道两侧亮起了路灯。'
    );
    // 小于 4 字短重叠不误裁
    assert.equal(
      aiChatSvc.dedupeContinueOverlap('abcdef', 'defghi'),
      'defghi'
    );
  });

  it('buildContinueMessages never stacks duplicate assistant turns and strips trailing prefill', () => {
    const base = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: '请写一篇长故事' },
      { role: 'assistant', content: '第一章：' }
    ];
    const pass1 = aiChatSvc.buildContinueMessages(base, '第一章：很久很久以前');
    const pass2 = aiChatSvc.buildContinueMessages(base, '第一章：很久很久以前，在一座高山上');

    for (const msgs of [pass1, pass2]) {
      assert.equal(msgs.length, 4);
      assert.equal(msgs[0].role, 'system');
      assert.equal(msgs[1].role, 'user');
      assert.equal(msgs[2].role, 'assistant');
      assert.equal(msgs[3].role, 'user');
      assert.match(msgs[3].content, /无缝继续/);
    }
    assert.equal(pass2[2].content, '第一章：很久很久以前，在一座高山上');
    // 原数组未被污染
    assert.equal(base.length, 3);
  });

  it('releases 16384 default maxOutputTokens for modern models when DB still holds default 4096', () => {
    const conv = { id: 0, model: 'gemini-2.5-pro' };
    const gemini = contextProfileSvc.resolveContextProfile(null, conv, { model_key: 'gemini-2.5-pro', provider: 'google', max_tokens: 4096 }, {});
    const claude = contextProfileSvc.resolveContextProfile(null, conv, { model_key: 'claude-3.7-sonnet', provider: 'anthropic', max_tokens: 4096 }, {});
    const deepseek = contextProfileSvc.resolveContextProfile(null, conv, { model_key: 'deepseek-reasoner', provider: 'deepseek', max_tokens: 4096 }, {});
    assert.equal(gemini.maxOutputTokens, 16384);
    assert.equal(claude.maxOutputTokens, 16384);
    assert.equal(deepseek.maxOutputTokens, 16384);

    // 显式非 4096 值（如 2048）必须被严格尊重
    const explicit = contextProfileSvc.resolveContextProfile(null, conv, { model_key: 'gemini-2.5-pro', provider: 'google', max_tokens: 2048 }, {});
    assert.equal(explicit.maxOutputTokens, 2048);
  });

  it('reserves visible output space when Anthropic thinking is enabled at max_tokens=4096', () => {
    const req = anthropicDriver.buildRequest(
      { model_key: 'claude-3-7-sonnet', api_key: 'sk-test', max_tokens: 4096 },
      [{ role: 'user', content: 'hi' }],
      { genParams: { reasoning_effort: 'high' } }
    );
    assert.ok(req.body.thinking && req.body.thinking.type === 'enabled');
    assert.ok(req.body.max_tokens - req.body.thinking.budget_tokens >= 1024,
      `visible budget too small: max=${req.body.max_tokens}, thinking=${req.body.thinking.budget_tokens}`);
  });

  it('parses trailing SSE chunk without ending newline to preserve finish_reason=length and usage', async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"长文前半段"}}]}\n\n');
      // 故意不加尾随换行且不发 [DONE]
      res.end('data: {"choices":[{"delta":{"content":"尾段"},"finish_reason":"length"}],"usage":{"prompt_tokens":10,"completion_tokens":50,"total_tokens":60}}');
    });
    await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
    const port = server.address().port;
    const prevAllow = process.env.ALLOW_PRIVATE_AI_ENDPOINTS;
    process.env.ALLOW_PRIVATE_AI_ENDPOINTS = '1';
    try {
      let streamed = '';
      const result = await providerSvc.callChatCompletion(
        { provider: 'openai', model_key: 'test-model', api_endpoint: `http://127.0.0.1:${port}/v1`, api_key: 'sk-test', max_tokens: 1024, temperature: 0.7 },
        [{ role: 'user', content: 'hello' }],
        { stream: true, emptyRetryMax: 1, onDelta: d => { streamed += d; } }
      );
      assert.equal(result.content, '长文前半段尾段');
      assert.equal(streamed, '长文前半段尾段');
      assert.equal(result.finishReason, 'length');
      assert.equal(result.usage.total_tokens, 60);
    } finally {
      if (prevAllow === undefined) delete process.env.ALLOW_PRIVATE_AI_ENDPOINTS;
      else process.env.ALLOW_PRIVATE_AI_ENDPOINTS = prevAllow;
      server.close();
    }
  });

  it('verifies HTTP requestTimeout=0, SSE CRLF/tail flush, and non-clipping HTML cards', () => {
    const appJs = fs.readFileSync(path.join(root, 'server', 'peripheral', 'bootstrap', 'app.js'), 'utf8');
    const chatJs = fs.readFileSync(path.join(root, 'public', 'js', 'ai-chat.js'), 'utf8');
    const htmlCardJs = fs.readFileSync(path.join(root, 'public', 'js', 'ai-chat-html-card.js'), 'utf8');
    const chatCss = fs.readFileSync(path.join(root, 'public', 'css', 'ai-chat.css'), 'utf8');
    const chatEjs = fs.readFileSync(path.join(root, 'views', 'frontend', 'ai-chat.ejs'), 'utf8');

    assert.match(appJs, /s\.requestTimeout\s*=\s*0/);
    assert.match(chatJs, /buffer\.split\(\/\\r\?\\n\\r\?\\n\/\)/);
    assert.match(chatJs, /decoder\.decode\(\)/);
    assert.match(chatJs, /ac-msg-truncated-bar/);
    assert.match(htmlCardJs, /Math\.min\(16000,\s*Math\.ceil\(h\)\)/);
    assert.match(htmlCardJs, /overflow-y:auto!important/);
    assert.match(htmlCardJs, /sandbox['"],\s*['"]allow-scripts allow-forms allow-popups allow-modals['"]/);
    assert.doesNotMatch(htmlCardJs, /setAttribute\(['"]sandbox['"],[^)]*allow-same-origin/);
    assert.match(chatCss, /\.ac-msg-truncated-bar/);
    assert.match(chatEjs, /id="acGenMax" min="0" max="65536"/);
  });
});
