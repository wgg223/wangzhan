#!/usr/bin/env node
/**
 * 功能模块脚手架：一键生成符合三层架构规范的新功能模块
 * 用法：node scripts/new-feature.js <feature-name> [--mount=/custom] [--dry-run]
 */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const mountArg = args.find(a => a.startsWith('--mount='));
const rawName = args.find(a => !a.startsWith('--'));

if (!rawName || !/^[a-z][a-z0-9-]{1,31}$/.test(rawName)) {
  console.error('用法: node scripts/new-feature.js <feature-name> [--mount=/path] [--dry-run]');
  console.error('名称规范: 小写字母开头，仅含小写字母/数字/连字符，长度 2-32');
  process.exit(1);
}

const name = rawName;
const mountPath = mountArg ? mountArg.slice('--mount='.length) : `/${name}`;
const root = path.resolve(__dirname, '..');
const featureDir = path.join(root, 'server', 'features', name);

const files = {
  [path.join(featureDir, 'feature.js')]: `const { defineFeature } = require('../../core/framework/feature-registry');

module.exports = defineFeature({
  name: '${name}',
  order: 100,
  maintenanceProtected: true,
  mounts: [
    { path: '${mountPath}', router: require('./${name}.routes') }
  ]
});
`,
  [path.join(featureDir, `${name}.service.js`)]: `/**
 * ${name} 领域服务（仅依赖 core/*，不直接耦合其他功能路由）
 */
const { parsePagination } = require('../../core/http/request-primitives');

function listItems(db, query) {
  const { page, limit, offset } = parsePagination(query, { defaultLimit: 20, maxLimit: 50 });
  return { page, limit, offset, items: [] };
}

function createItem(_db, payload = {}) {
  return { created: true, payload };
}

module.exports = {
  listItems,
  createItem
};
`,
  [path.join(featureDir, `${name}.routes.js`)]: `const express = require('express');
const { asyncHandler } = require('../../core/utils/async-handler');
const { isAuthenticated, hasFrontendPermission } = require('../../core/security/auth');
const { doubleSubmitCookie } = require('../../core/security/security');
const service = require('./${name}.service');

const router = express.Router();

// 安全默认：所有数据读取需登录与模块访问权限，所有写操作额外挂载双提交 CSRF 校验
router.get('/api/list', isAuthenticated, hasFrontendPermission('${name}.access'), asyncHandler(async (req, res) => {
  const data = service.listItems(req.db, req.query);
  res.json({ success: true, data });
}));

router.post('/api/items', isAuthenticated, hasFrontendPermission('${name}.manage'), doubleSubmitCookie, asyncHandler(async (req, res) => {
  const data = service.createItem(req.db, req.body);
  res.status(201).json({ success: true, data });
}));

module.exports = router;
`,
  [path.join(root, 'tests', `${name}.feature.test.js`)]: `const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const feature = require('../server/features/${name}/feature');

test('${name} feature manifest loads cleanly', () => {
  assert.equal(feature.name, '${name}');
  assert.ok(Array.isArray(feature.mounts) && feature.mounts.length > 0);
});

test('${name} routes require authentication by default', async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = {};
    req.db = { prepare: () => ({ get: () => null, all: () => [], run: () => ({ changes: 0 }) }) };
    next();
  });
  for (const mount of feature.mounts) {
    app.use(mount.path, mount.router);
  }
  const server = http.createServer(app);
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  try {
    const port = server.address().port;
    const getRes = await fetch(\`http://127.0.0.1:\${port}${mountPath}/api/list\`, {
      headers: { Accept: 'application/json' },
      redirect: 'manual'
    });
    assert.ok([302, 401, 403].includes(getRes.status), \`expected 302/401/403 on GET, got \${getRes.status}\`);
    const postRes = await fetch(\`http://127.0.0.1:\${port}${mountPath}/api/items\`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: '{}',
      redirect: 'manual'
    });
    assert.ok([302, 401, 403].includes(postRes.status), \`expected 302/401/403 on POST, got \${postRes.status}\`);
  } finally {
    await new Promise(resolve => { server.close(resolve); });
  }
});
`
};

if (fs.existsSync(featureDir) && !dryRun) {
  console.error(`功能目录已存在: ${featureDir}`);
  process.exit(1);
}

for (const [filePath, content] of Object.entries(files)) {
  if (dryRun) {
    console.log('[dry-run] would create:', path.relative(root, filePath));
  } else {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, 'utf8');
    console.log('created:', path.relative(root, filePath));
  }
}
