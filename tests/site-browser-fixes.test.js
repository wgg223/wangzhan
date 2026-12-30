const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const { createRateLimiter } = require(path.join(root, 'server', 'core', 'security', 'rate-limiter.js'));
const charactersRouter = require(path.join(root, 'server', 'features', 'ai-chat', 'characters.routes.js'));

describe('Global browser audit fixes', () => {
  it('rate limiter counts each HTTP request only once per scope even across multiple mounted routers', () => {
    const limiter = createRateLimiter({
      scope: 'test_dedupe_scope',
      windowMs: 60000,
      max: 2,
      challengeOnLimit: false
    });
    const makeRes = () => ({ headers: {}, setHeader(k, v) { this.headers[k] = v; }, status() { return this; }, json() { return this; } });

    // 同一请求穿过 10 次挂载路由，仅应计为 1 次
    const req1 = { ip: '127.0.0.1' };
    let nextCount = 0;
    const onNext = () => { nextCount++; };
    for (let i = 0; i < 10; i++) {
      limiter(req1, makeRes(), onNext);
    }
    assert.equal(nextCount, 10);
    assert.equal(limiter._rateLimits.get('127.0.0.1').count, 1);

    // 第 2 个请求也正常通过（总计 2 次）
    const req2 = { ip: '127.0.0.1' };
    let passed2 = false;
    limiter(req2, makeRes(), () => { passed2 = true; });
    assert.equal(passed2, true);
    assert.equal(limiter._rateLimits.get('127.0.0.1').count, 2);

    // 第 3 个请求才触发 429
    const req3 = { ip: '127.0.0.1' };
    let status3 = 200;
    const res3 = {
      setHeader() {},
      status(code) { status3 = code; return this; },
      json() { return this; }
    };
    limiter(req3, res3, () => { status3 = 200; });
    assert.equal(status3, 429);
    clearInterval(limiter._cleanupTimer);
  });

  it('normalizes duplicate Chinese/English character categories and expands aliases for SQL filtering', () => {
    const { normalizeCategoryKey, expandCategoryAliases } = charactersRouter._test;
    assert.equal(normalizeCategoryKey('写作'), 'writing');
    assert.equal(normalizeCategoryKey(' writing '), 'writing');
    assert.equal(normalizeCategoryKey('RP'), 'rp');
    assert.equal(normalizeCategoryKey(''), 'default');
    assert.equal(normalizeCategoryKey('自定义分类'), '自定义分类');

    const writingAliases = expandCategoryAliases('writing');
    assert.ok(writingAliases.includes('writing'));
    assert.ok(writingAliases.includes('写作'));
  });

  it('verifies /projects pm-topbar, missing /uploads fast-404, /ai-canvas counter layout, and /ai-image onerror fallback', () => {
    const appJs = fs.readFileSync(path.join(root, 'server', 'peripheral', 'bootstrap', 'app.js'), 'utf8');
    const projectsEjs = fs.readFileSync(path.join(root, 'views', 'frontend', 'projects.ejs'), 'utf8');
    const projectWsEjs = fs.readFileSync(path.join(root, 'views', 'frontend', 'project-workspace.ejs'), 'utf8');
    const projectsCss = fs.readFileSync(path.join(root, 'public', 'css', 'projects.css'), 'utf8');
    const canvasJs = fs.readFileSync(path.join(root, 'public', 'js', 'ai-image-canvas.js'), 'utf8');
    const aiImageJs = fs.readFileSync(path.join(root, 'public', 'js', 'ai-image.js'), 'utf8');

    assert.match(appJs, /app\.use\('\/uploads',\s*\(req,\s*res,\s*next\)\s*=>\s*\{[\s\S]*?res\.status\(404\)\.end\(\)/);
    assert.doesNotMatch(projectsEjs, /<header\s+class="pm-topbar"/);
    assert.doesNotMatch(projectWsEjs, /<header\s+class="pm-topbar"/);
    assert.match(projectsCss, /\.pm-topbar\s*\{[^}]*position:\s*static;/);
    assert.match(canvasJs, /\.aic-prompt-count\{[^}]*align-self:flex-end/);
    assert.doesNotMatch(canvasJs, /\.aic-prompt-count\{[^}]*position:absolute/);
    assert.match(aiImageJs, /aiimg-history-thumb[\s\S]*?onerror=/);
    assert.match(aiImageJs, /图片已失效/);
  });
});
