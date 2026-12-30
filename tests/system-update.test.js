const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const express = require('express');
const ejs = require('ejs');

const systemUpdateRouter = require('../server/features/admin/routes/system-update');
const appRootMod = require('../server/core/infra/app-root');

const {
  normalizeVersion,
  isValidVersion,
  parseVersion,
  compareVersions,
  isValidDownloadUrl,
  pickDownloadSources,
  listBackups,
  SKIP_UPDATE_ITEMS,
  BACKUP_ITEMS,
  detectProcessManager,
  buildStandaloneRespawnScript,
  buildPm2RestartPlan
} = systemUpdateRouter._internals;

test('version parsing and revision comparison', () => {
  assert.equal(normalizeVersion('v2026.12.20-2'), '2026.12.20-2');
  assert.equal(normalizeVersion('V2026.12.21'), '2026.12.21');

  assert.equal(isValidVersion('2026.12.20'), true);
  assert.equal(isValidVersion('2026.12.20-1'), true);
  assert.equal(isValidVersion('v2026.12.20-2'), true);
  assert.equal(isValidVersion('2026.12.20-alpha'), false);
  assert.equal(isValidVersion('../1.0.0'), false);

  assert.deepEqual(parseVersion('v2026.12.20-2'), { nums: [2026, 12, 20], rev: 2 });
  assert.deepEqual(parseVersion('2026.12.20'), { nums: [2026, 12, 20], rev: 0 });

  assert.equal(compareVersions('2026.12.20-1', '2026.12.20'), 1);
  assert.equal(compareVersions('2026.12.20-2', '2026.12.20-1'), 1);
  assert.equal(compareVersions('2026.12.21', '2026.12.20-9'), 1);
  assert.equal(compareVersions('v2026.12.20-2', '2026.12.20-2'), 0);
  assert.equal(compareVersions('2026.12.20', '2026.12.20-1'), -1);
});

test('download URL validation enforces HTTPS, repo path, and redirect CDN allowlist', () => {
  assert.equal(
    isValidDownloadUrl('https://api.github.com/repos/wgg223/wangzhan/zipball/v2026.12.20-2'),
    true
  );
  assert.equal(
    isValidDownloadUrl('https://github.com/wgg223/wangzhan/releases/download/v2026.12.20-2/wangzhan-v2026.12.20-2.zip'),
    true
  );
  // CDN allowed ONLY on redirect hops
  assert.equal(
    isValidDownloadUrl('https://objects.githubusercontent.com/github-production-release-asset/123/abc', false),
    false
  );
  assert.equal(
    isValidDownloadUrl('https://objects.githubusercontent.com/github-production-release-asset/123/abc', true),
    true
  );
  assert.equal(
    isValidDownloadUrl('https://release-assets.githubusercontent.com/123/abc', true),
    true
  );
  // Reject HTTP, other repos, and untrusted hosts
  assert.equal(
    isValidDownloadUrl('http://api.github.com/repos/wgg223/wangzhan/zipball/v2026.12.20-2'),
    false
  );
  assert.equal(
    isValidDownloadUrl('https://api.github.com/repos/other/repo/zipball/v1.0.0'),
    false
  );
  assert.equal(
    isValidDownloadUrl('https://evil.example.com/wgg223/wangzhan/update.zip', true),
    false
  );
});

test('pickDownloadSources prefers release zip asset and falls back to zipball_url', () => {
  const sources = pickDownloadSources({
    assets: [
      { name: 'notes.txt', browser_download_url: 'https://github.com/wgg223/wangzhan/releases/download/v2026.12.20-2/notes.txt', size: 10 },
      { name: 'wangzhan-v2026.12.20-2.zip', browser_download_url: 'https://github.com/wgg223/wangzhan/releases/download/v2026.12.20-2/wangzhan-v2026.12.20-2.zip', size: 123456 }
    ],
    zipball_url: 'https://api.github.com/repos/wgg223/wangzhan/zipball/v2026.12.20-2'
  });
  assert.equal(sources.length, 2);
  assert.equal(sources[0].label, 'wangzhan-v2026.12.20-2.zip');
  assert.equal(sources[0].size, 123456);
  assert.equal(sources[1].label, 'GitHub zipball');
});

test('SKIP_UPDATE_ITEMS and BACKUP_ITEMS protect critical runtime files', () => {
  for (const name of ['node_modules', '.git', 'data', 'uploads', 'logs', 'backups', '.env', '.env.ai', 'tests']) {
    assert.equal(SKIP_UPDATE_ITEMS.has(name), true, `missing skip item: ${name}`);
  }
  for (const name of ['package.json', 'package-lock.json', 'ecosystem.config.js', 'server', 'public', 'views', 'scripts']) {
    assert.equal(BACKUP_ITEMS.includes(name), true, `missing backup item: ${name}`);
  }
});

test('HTTP routes: status, backups, rollback validation, and history', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sysupd-test-'));
  const origRoot = appRootMod.projectRoot;
  appRootMod.projectRoot = tmpRoot;

  try {
    fs.writeFileSync(path.join(tmpRoot, 'package.json'), JSON.stringify({ version: '2026.12.20-2' }));
    const bDir = path.join(tmpRoot, 'backup_1700000000000');
    fs.mkdirSync(path.join(bDir, 'server'), { recursive: true });
    fs.writeFileSync(path.join(bDir, 'package.json'), JSON.stringify({ version: '2026.12.20-1' }));
    fs.writeFileSync(path.join(bDir, 'backup-meta.json'), JSON.stringify({
      version: '2026.12.20-1',
      targetVersion: '2026.12.20-2',
      reason: 'update',
      createdAt: '2026-12-20T12:00:00.000Z'
    }));

    const backups = await listBackups(tmpRoot);
    assert.equal(backups.length, 1);
    assert.equal(backups[0].version, '2026.12.20-1');

    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.session = { user: { id: 1, username: 'admin' } };
      req.db = { all: () => [] };
      next();
    });
    app.use('/admin/system-update', systemUpdateRouter);

    const server = http.createServer(app);
    await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    try {
      const stRes = await fetch(`${base}/admin/system-update/status`);
      assert.equal(stRes.status, 200);
      const st = await stRes.json();
      assert.equal(st.success, true);
      assert.equal(st.data.currentVersion, '2026.12.20-2');
      assert.equal(st.data.backupCount, 1);
      assert.equal(typeof st.data.pm2Managed, 'boolean');

      const bkRes = await fetch(`${base}/admin/system-update/backups`);
      assert.equal(bkRes.status, 200);
      const bk = await bkRes.json();
      assert.equal(bk.success, true);
      assert.equal(bk.data.length, 1);
      assert.equal(bk.data[0].name, 'backup_1700000000000');

      const travRes = await fetch(`${base}/admin/system-update/rollback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backupName: '../backup_1700000000000' })
      });
      assert.equal(travRes.status, 400);

      const missRes = await fetch(`${base}/admin/system-update/rollback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backupName: 'backup_9999999999999' })
      });
      assert.equal(missRes.status, 404);
    } finally {
      server.close();
    }
  } finally {
    appRootMod.projectRoot = origRoot;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('views/admin/system-update.ejs renders cleanly with all upgraded UI IDs', () => {
  const tplPath = path.join(__dirname, '../views/admin/system-update.ejs');
  const tpl = fs.readFileSync(tplPath, 'utf8');
  const html = ejs.render(tpl, { user: { username: 'admin' }, userPermissions: [] });
  for (const id of ['updateStepper', 'backupsList', 'progressPercent', 'forceUpdateBtn', 'runMode', 'memoryRss', 'backupCount']) {
    assert.equal(html.includes(`id="${id}"`), true, `missing DOM id: ${id}`);
  }
});

test('detectProcessManager and buildStandaloneRespawnScript behave safely', () => {
  assert.equal(detectProcessManager({ pm_id: '0' }), 'pm2');
  assert.equal(detectProcessManager({ PM2_HOME: '/root/.pm2' }), 'pm2');
  assert.equal(detectProcessManager({ INVOCATION_ID: 'abc123' }), 'systemd');
  assert.equal(detectProcessManager({}), 'standalone');

  const script = buildStandaloneRespawnScript(12345, 'C:\\Program Files\\nodejs\\node.exe', ['server/app.js'], 'd:\\桌面\\wangzhan');
  assert.ok(script.includes('12345'));
  assert.ok(script.includes('server/app.js'));
  // 确保生成的引导脚本是合法 JS 语法且安全转义了 Windows 路径
  assert.doesNotThrow(() => new vm.Script(script));

  // 双进程 PM2 重启计划：主站先重启 this-web-ai 再重启自身 pm_id
  const mainPlan = buildPm2RestartPlan({ pm_id: '0', name: 'this-web' }, 'linux');
  assert.equal(mainPlan.companionCmd, 'pm2 restart this-web-ai');
  assert.equal(mainPlan.selfCmd, 'pm2 restart 0');

  const winPlan = buildPm2RestartPlan({ pm_id: '2', name: 'this-web' }, 'win32');
  assert.equal(winPlan.companionCmd, 'pm2.cmd restart this-web-ai');
  assert.equal(winPlan.selfCmd, 'pm2.cmd restart 2');

  const aiSelfPlan = buildPm2RestartPlan({ pm_id: '1', name: 'this-web-ai' }, 'linux');
  assert.equal(aiSelfPlan.companionCmd, '');
  assert.equal(aiSelfPlan.selfCmd, 'pm2 restart 1');
});
