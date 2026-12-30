const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const {
  parsePagination,
  parseBool,
  parseIntSafe,
  parseFloatSafe,
  validateIdList,
  sanitizeStringArray
} = require('../server/core/http/request-primitives');
const { FeatureRegistry } = require('../server/core/framework/feature-registry');
const { safeUnlinkUnder } = require('../server/core/utils/fs-safe');
const imageGen = require('../server/features/ai-image/services');

test('request primitives prevent limit=-1 dump, preserve 0, and sanitize arrays', () => {
  assert.deepEqual(parsePagination({ limit: '-1', page: '-3' }, { maxLimit: 50 }), { page: 1, limit: 20, offset: 0 });
  assert.equal(parsePagination({ limit: '999' }, { maxLimit: 50 }).limit, 50);

  assert.equal(parseBool('0', true), false);
  assert.equal(parseBool('false', true), false);
  assert.equal(parseBool('1', false), true);
  assert.equal(parseBool('true', false), true);

  assert.equal(parseIntSafe(0, 100), 0);
  assert.equal(parseIntSafe('0', 100), 0);
  assert.equal(parseFloatSafe(0, 0.7), 0);
  assert.equal(parseFloatSafe('0', 0.7), 0);

  assert.deepEqual(validateIdList(['abc', null, -5, '12', 12, '34']), [12, 34]);
  assert.deepEqual(sanitizeStringArray([123, null, '  foo  ', '', 'foo', 'bar']), ['foo', 'bar']);
});

test('FeatureRegistry auto-discovers all 10 features and resolves layouts', () => {
  const reg = new FeatureRegistry();
  const featuresDir = path.resolve(__dirname, '../server/features');
  reg.loadFromDir(featuresDir);
  const names = reg.features.map(f => f.name);
  ['auth', 'permissions', 'admin', 'image-share', 'ai-image', 'ai-chat', 'content', 'office', 'community', 'projects'].forEach(n => {
    assert.ok(names.includes(n), `Missing feature: ${n}`);
  });
  assert.equal(reg.resolveLayout('/admin/users'), 'admin/layout');
  assert.equal(reg.resolveLayout('/ai-chat'), false);
  assert.equal(reg.resolveLayout('/ai-canvas'), false);
  assert.equal(reg.resolveLayout('/share/abc'), false);
  assert.equal(reg.resolveLayout('/articles'), 'frontend/layout');
  assert.equal(reg.resolveLayout('/projects'), 'frontend/layout');
});

test('safeUnlinkUnder blocks path traversal and deletes files inside allowed root', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-safe-test-'));
  try {
    const publicRoot = path.join(tmp, 'public');
    const uploadsRoot = path.join(publicRoot, 'uploads');
    const outsideFile = path.join(tmp, 'secret.txt');
    const insideFile = path.join(uploadsRoot, 'img.png');
    fs.mkdirSync(uploadsRoot, { recursive: true });
    fs.writeFileSync(outsideFile, 'keep');
    fs.writeFileSync(insideFile, 'delete-me');

    assert.equal(safeUnlinkUnder(uploadsRoot, publicRoot, '../secret.txt'), false);
    assert.equal(fs.existsSync(outsideFile), true);

    assert.equal(safeUnlinkUnder(uploadsRoot, publicRoot, '/uploads/img.png'), true);
    assert.equal(fs.existsSync(insideFile), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('image-gen exports resolveEffectiveProvider and getImageQuota for ai-chat illustrate', () => {
  assert.equal(typeof imageGen.resolveEffectiveProvider, 'function');
  assert.equal(typeof imageGen.getImageQuota, 'function');
});

test('new-feature scaffolder dry-run generates standard module layout', () => {
  const out = execFileSync(process.execPath, [path.resolve(__dirname, '../scripts/new-feature.js'), 'demo-widget', '--dry-run'], {
    encoding: 'utf8'
  });
  assert.ok(out.includes('demo-widget\\feature.js') || out.includes('demo-widget/feature.js'));
  assert.ok(out.includes('demo-widget.routes.js'));
});

test('official seed characters load cleanly from migrated path', () => {
  const characterCards = require('../server/features/ai-chat/services/characters');
  const cards = characterCards.loadSeedCards();
  assert.ok(Array.isArray(cards) && cards.length > 0, 'Expected official seed cards to be found');
});

test('architecture invariants: 0 broken requires, 0 CORE->UPPER violations, 0 bad __dirname paths, valid PM2 scripts', () => {
  const root = path.resolve(__dirname, '..');
  const serverDir = path.join(root, 'server');
  const broken = [];
  const coreViolations = [];
  const badDirname = [];

  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith('.js')) {
        const src = fs.readFileSync(p, 'utf8');
        const reReq = /require(?:\.resolve)?\(\s*['"](\.[^'"]+)['"]\s*\)/g;
        let m;
        while ((m = reReq.exec(src))) {
          const cand = path.resolve(path.dirname(p), m[1]);
          const found = [cand, cand + '.js', cand + '.json', path.join(cand, 'index.js')].find(
            x => fs.existsSync(x) && fs.statSync(x).isFile()
          );
          if (!found) {
            broken.push(`${path.relative(root, p)} -> ${m[1]}`);
            continue;
          }
          const relFrom = path.relative(serverDir, p).replace(/\\/g, '/');
          const relTo = path.relative(serverDir, found).replace(/\\/g, '/');
          if (relFrom.startsWith('core/') && (relTo.startsWith('features/') || relTo.startsWith('peripheral/'))) {
            coreViolations.push(`${relFrom} -> ${relTo}`);
          }
        }
        const reDir = /path(?:Mod)?\.(?:join|resolve)\(\s*__dirname\s*,\s*['"](\.\.[^'"]*)['"](?:\s*,\s*['"]([^'"]*)['"])?/g;
        let dm;
        while ((dm = reDir.exec(src))) {
          const arg1 = dm[1];
          const arg2 = dm[2] || '';
          const resolved = arg2 && !arg2.startsWith('..')
            ? path.resolve(path.dirname(p), arg1, arg2)
            : path.resolve(path.dirname(p), arg1);
          const relRoot = path.relative(root, resolved).replace(/\\/g, '/');
          if (/^server\/(public|views|logs|data|\.env|\.session_secret|deploy|package\.json|peripheral\/\.env)/.test(relRoot)) {
            badDirname.push(`${path.relative(root, p)} -> ${relRoot}`);
          }
        }
      }
    }
  }

  walk(serverDir);
  walk(path.join(root, 'tests'));
  // Also verify root-level JS files (e.g. cdn-config.js, ecosystem.config.js)
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!ent.isFile() || !ent.name.endsWith('.js')) continue;
    const p = path.join(root, ent.name);
    const src = fs.readFileSync(p, 'utf8');
    const reReq = /require(?:\.resolve)?\(\s*['"](\.[^'"]+)['"]\s*\)/g;
    let m;
    while ((m = reReq.exec(src))) {
      const cand = path.resolve(path.dirname(p), m[1]);
      const found = [cand, cand + '.js', cand + '.json', path.join(cand, 'index.js')].find(
        x => fs.existsSync(x) && fs.statSync(x).isFile()
      );
      if (!found) broken.push(`${ent.name} -> ${m[1]}`);
    }
  }

  assert.deepEqual(broken, []);
  assert.deepEqual(coreViolations, []);
  assert.deepEqual(badDirname, []);

  assert.ok(fs.existsSync(path.join(root, 'server', 'ai-service.js')));
  const eco = require('../ecosystem.config.js');
  for (const appCfg of eco.apps) {
    assert.ok(fs.existsSync(path.join(root, appCfg.script)), `Missing PM2 script: ${appCfg.script}`);
  }
});

test('new-feature scaffolder creates a feature that loads cleanly and passes its generated test', () => {
  const root = path.resolve(__dirname, '..');
  const tmpName = 'tmp-scaffold-check';
  const featDir = path.join(root, 'server', 'features', tmpName);
  const testFile = path.join(root, 'tests', `${tmpName}.feature.test.js`);
  try {
    execFileSync(process.execPath, [path.join(root, 'scripts', 'new-feature.js'), tmpName], { encoding: 'utf8' });
    const reg = new FeatureRegistry();
    reg.loadFromDir(path.join(root, 'server', 'features'));
    assert.ok(reg.features.some(f => f.name === tmpName));
    execFileSync(process.execPath, ['--test', testFile], { encoding: 'utf8' });
  } finally {
    if (fs.existsSync(featDir)) fs.rmSync(featDir, { recursive: true, force: true });
    if (fs.existsSync(testFile)) fs.unlinkSync(testFile);
  }
});

test('cdnConfig.loadFromDatabase works with migrated db-helpers path', () => {
  const cdnConfig = require('../cdn-config');
  const { queryAll } = require('../server/core/db/db-helpers');
  assert.equal(typeof queryAll, 'function');
  const mockDb = {
    prepare: () => ({
      all: () => [
        { setting_key: 'cdn_enabled', setting_value: '0' },
        { setting_key: 'cdn_provider', setting_value: 'custom' },
        { setting_key: 'cdn_base_url', setting_value: '' },
        { setting_key: 'cdn_version', setting_value: '1.0.0' }
      ]
    })
  };
  let errMsg = '';
  const origErr = console.error;
  console.error = (...args) => { errMsg += args.join(' '); };
  try {
    cdnConfig.loadFromDatabase(mockDb);
  } finally {
    console.error = origErr;
  }
  assert.equal(errMsg, '', `cdnConfig.loadFromDatabase logged error: ${errMsg}`);
});

test('monitor reports heapLimit and calculates heapUsedPercent against heap_size_limit', () => {
  const { monitor } = require('../server/core/infra/monitor');
  const info = monitor.getSystemInfo();
  assert.ok(info.processMemory.heapLimit, 'heapLimit should be present');
  const pct = parseFloat(info.processMemory.heapUsedPercent);
  assert.ok(Number.isFinite(pct) && pct < 50, `Expected low heap percentage against limit, got ${pct}%`);
});
