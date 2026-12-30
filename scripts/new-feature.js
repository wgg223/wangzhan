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

module.exports = {
  listItems
};
`,
  [path.join(featureDir, `${name}.routes.js`)]: `const express = require('express');
const { asyncHandler } = require('../../core/utils/async-handler');
const service = require('./${name}.service');

const router = express.Router();

router.get('/api/list', asyncHandler(async (req, res) => {
  const data = service.listItems(req.db, req.query);
  res.json({ success: true, data });
}));

module.exports = router;
`,
  [path.join(root, 'tests', `${name}.feature.test.js`)]: `const test = require('node:test');
const assert = require('node:assert/strict');
const feature = require('../server/features/${name}/feature');

test('${name} feature manifest loads cleanly', () => {
  assert.equal(feature.name, '${name}');
  assert.ok(Array.isArray(feature.mounts) && feature.mounts.length > 0);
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
