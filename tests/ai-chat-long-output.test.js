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

  it('releases extended default maxOutputTokens for modern models when DB still holds default 4096', () => {
    const conv = { id: 0, model: 'gemini-2.5-pro' };
    const gemini = contextProfileSvc.resolveContextProfile(null, conv, { model_key: 'gemini-2.5-pro', provider: 'google', max_tokens: 4096 }, {});
    const claude = contextProfileSvc.resolveContextProfile(null, conv, { model_key: 'claude-3.7-sonnet', provider: 'anthropic', max_tokens: 4096 }, {});
    const deepseek = contextProfileSvc.resolveContextProfile(null, conv, { model_key: 'deepseek-reasoner', provider: 'deepseek', max_tokens: 4096 }, {});
    const gpt41 = contextProfileSvc.resolveContextProfile(null, conv, { model_key: 'gpt-4.1', provider: 'openai', max_tokens: 4096 }, {});
    assert.equal(gemini.maxOutputTokens, 65536);
    assert.equal(claude.maxOutputTokens, 64000);
    assert.equal(deepseek.maxOutputTokens, 32768);
    assert.equal(gpt41.maxOutputTokens, 32768);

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
    assert.match(chatEjs, /id="acGenMax" min="0" max="131072"/);
  });

  it('auto-downgrades max_tokens on HTTP 400 limit errors and raises auto-continue bounds', async () => {
    const resolveFallback = providerSvc.resolveFallbackMaxTokens;
    assert.equal(typeof resolveFallback, 'function');
    assert.equal(resolveFallback('max_tokens must be <= 8192', 65536), 8192);
    assert.equal(resolveFallback('Maximum allowed output tokens is 16384', 65536), 16384);
    assert.equal(resolveFallback('Invalid max_tokens value, range exceeded', 65536), 32768);
    assert.equal(resolveFallback('Unsupported parameter: max_tokens is not supported, use max_completion_tokens', 65536), null);
    assert.equal(resolveFallback('max_tokens too large', 4096), null);

    // parseAutoContinueMax 默认 8、上限 20、0 关闭
    assert.equal(aiChatSvc.parseAutoContinueMax(undefined), 8);
    assert.equal(aiChatSvc.parseAutoContinueMax(0), 0);
    assert.equal(aiChatSvc.parseAutoContinueMax('0'), 0);
    assert.equal(aiChatSvc.parseAutoContinueMax(15), 15);
    assert.equal(aiChatSvc.parseAutoContinueMax(99), 20);

    // 端到端模拟：首次请求 65536 被上游 400 拒绝（上限 8192），自动降档重试成功
    const seenMax = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', chunk => { raw += chunk; });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        seenMax.push(body.max_tokens);
        if (body.max_tokens > 8192) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'max_tokens must be <= 8192 for this model' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '降档重试成功' }, finish_reason: 'stop' }] }));
      });
    });
    await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
    const port = server.address().port;
    const prevAllow = process.env.ALLOW_PRIVATE_AI_ENDPOINTS;
    process.env.ALLOW_PRIVATE_AI_ENDPOINTS = '1';
    try {
      const result = await providerSvc.callChatCompletion(
        { provider: 'openai', model_key: 'compat-model', api_endpoint: `http://127.0.0.1:${port}/v1`, api_key: 'sk-test', max_tokens: 65536, temperature: 0.7 },
        [{ role: 'user', content: 'hello' }],
        { stream: false, emptyRetryMax: 1 }
      );
      assert.equal(result.content, '降档重试成功');
      assert.deepEqual(seenMax, [65536, 8192]);
    } finally {
      if (prevAllow === undefined) delete process.env.ALLOW_PRIVATE_AI_ENDPOINTS;
      else process.env.ALLOW_PRIVATE_AI_ENDPOINTS = prevAllow;
      server.close();
    }
  });

  it('normalizes CJK/trailing-space bold markdown, formats HTML card text nodes, and removes empty button assignments', () => {
    const vm = require('node:vm');
    const artifactsJs = fs.readFileSync(path.join(root, 'public', 'js', 'ai-chat-artifacts.js'), 'utf8');
    const chatJs = fs.readFileSync(path.join(root, 'public', 'js', 'ai-chat.js'), 'utf8');

    assert.match(artifactsJs, /function normalizeCjkMarkdownBold/);
    assert.match(artifactsJs, /function formatInlineMarkdownInDom/);
    assert.match(artifactsJs, /formatInlineMarkdownInDom\(el\);/);
    assert.match(chatJs, /m\.role === 'assistant' && m\.status !== 'error' && displayBodyText/);

    const sandbox = {
      window: {},
      document: { addEventListener: () => {} },
      console
    };
    sandbox.global = sandbox.window;
    vm.runInNewContext(artifactsJs, sandbox);
    const norm = sandbox.window.AiChatRenderer.normalizeCjkMarkdownBold;
    assert.equal(typeof norm, 'function');

    assert.equal(norm('靠**热胀冷缩**的本能'), '靠<strong>热胀冷缩</strong>的本能');
    assert.equal(norm('**第二阶段：肢体的“分化”与“抓爪” **'), '<strong>第二阶段：肢体的“分化”与“抓爪”</strong>');
    assert.equal(norm('开始**“分化”**。'), '开始<strong>“分化”</strong>。');
    assert.equal(norm('像是**冰钉**般'), '像是<strong>冰钉</strong>般');
    // 代码块和行内代码必须保持原样
    assert.equal(norm('`**保持原样**`'), '`**保持原样**`');
    assert.equal(norm('```md\n**代码块内**\n```'), '```md\n**代码块内**\n```');
    // 转义防 XSS
    assert.equal(norm('**<img src=x onerror=alert(1)>加粗**'), '<strong>&lt;img src=x onerror=alert(1)&gt;加粗</strong>');

    // 验证全站 public/js/ 不再存在 ? '' : '' 空图标死分支
    const jsDir = path.join(root, 'public', 'js');
    for (const file of fs.readdirSync(jsDir).filter(f => f.endsWith('.js'))) {
      const code = fs.readFileSync(path.join(jsDir, file), 'utf8');
      assert.doesNotMatch(code, /\?\s*''\s*:\s*''|\?\s*""\s*:\s*""/, `empty ternary found in public/js/${file}`);
    }
  });
});
