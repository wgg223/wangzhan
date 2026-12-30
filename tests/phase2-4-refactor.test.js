const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const express = require('express');

const projectRootDir = path.join(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wangzhan-phase2-4-'));
const testPublicDir = path.join(tmpRoot, 'public');
const testUploadsDir = path.join(testPublicDir, 'uploads');
const testBackupDir = path.join(tmpRoot, 'backups');
const testLogsDir = path.join(tmpRoot, 'logs');
const testDbPath = path.join(tmpRoot, 'test.sqlite');

fs.mkdirSync(path.join(testUploadsDir, 'images'), { recursive: true });
fs.mkdirSync(testBackupDir, { recursive: true });
fs.mkdirSync(testLogsDir, { recursive: true });

// 隔离项目根目录，避免测试读写工作区数据库或真实备份
const appRootPath = require.resolve('../server/core/infra/app-root');
require.cache[appRootPath] = {
  id: appRootPath,
  filename: appRootPath,
  loaded: true,
  exports: {
    projectRoot: tmpRoot,
    publicDir: testPublicDir,
    uploadsDir: testUploadsDir,
    backupDir: testBackupDir,
    databasePath: testDbPath,
    dataDir: path.join(tmpRoot, 'data'),
    officeDocsDir: path.join(tmpRoot, 'data', 'office-docs')
  }
};

// 在加载 logger / server-logs 之前重写 LOG_DIR，隔离日志读写
const loggerPath = require.resolve('../server/core/utils/logger');
const realLogger = require('../server/core/utils/logger');
require.cache[loggerPath] = {
  id: loggerPath,
  filename: loggerPath,
  loaded: true,
  exports: {
    ...realLogger,
    LOG_DIR: testLogsDir,
    logFilePath: (d = new Date()) => path.join(testLogsDir, `runtime-${d.toISOString().slice(0, 10)}.log`)
  }
};

const { initDatabase, closeDatabase } = require('../server/core/db/database');
const { parsePagination } = require('../server/core/utils/common');
const authRouter = require('../server/features/auth/auth.routes');
const serverLogsRouter = require('../server/features/admin/routes/server-logs');
const backupRouter = require('../server/features/admin/routes/backup');

let db;

function httpRequest(port, reqPath, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method: options.method || 'GET',
      headers: options.headers || {}
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

function createTestServer(mountFn) {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(projectRootDir, 'views'));
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  mountFn(app);
  app.use((err, req, res, _next) => {
    res.status(500).json({ success: false, error: err.message });
  });
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

test.before(async () => {
  db = await initDatabase();
});

test.after(async () => {
  try {
    await closeDatabase();
  } catch (e) { /* ignore */ }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('1. parsePagination 统一钳位与默认偏移量', () => {
  assert.deepEqual(parsePagination(null), { page: 1, limit: 20, offset: 0 });
  assert.deepEqual(parsePagination({ page: '0', limit: '-5' }, 10, 50), { page: 1, limit: 1, offset: 0 });
  assert.deepEqual(parsePagination({ page: '3', limit: '999' }, 20, 100), { page: 3, limit: 100, offset: 200 });
  assert.deepEqual(parsePagination({ page: '2', limit: '15' }), { page: 2, limit: 15, offset: 15 });
});

test('2. auth.js 登录/注册页渲染、图形验证码与空表单校验', async () => {
  const sessionStore = new Map();
  const { server, port } = await createTestServer((app) => {
    app.use((req, res, next) => {
      const sid = req.headers['x-test-sid'] || 'anon';
      if (!sessionStore.has(sid)) sessionStore.set(sid, {});
      req.session = sessionStore.get(sid);
      req.session.save = (cb) => { if (cb) cb(); };
      req.db = db;
      res.locals = { settings: { site_name: 'TestSite', allow_register: '1' }, csrfToken: 't', currentPath: req.path, user: null };
      next();
    });
    app.use('/', authRouter);
  });

  try {
    const loginRes = await httpRequest(port, '/frontend/login');
    assert.equal(loginRes.status, 200);
    assert.ok(loginRes.body.includes('<form'), '登录页应正常渲染表单');

    const regRes = await httpRequest(port, '/frontend/register');
    assert.equal(regRes.status, 200);
    assert.ok(regRes.body.includes('<form'), '注册页应正常渲染表单');

    const capRes = await httpRequest(port, '/captcha/json', { headers: { 'x-test-sid': 'cap1' } });
    assert.equal(capRes.status, 200);
    const capJson = JSON.parse(capRes.body);
    assert.ok(typeof capJson.svg === 'string' && capJson.svg.startsWith('data:image/svg+xml;base64,'));
    assert.ok(typeof capJson.expires === 'number' && capJson.expires > Date.now() - 1000);

    const postRes = await httpRequest(port, '/frontend/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-sid': 'cap1', Accept: 'application/json' },
      body: JSON.stringify({ username: '', password: '' })
    });
    assert.ok(postRes.status >= 200 && postRes.status < 500, '空提交不应触发 500');
    assert.ok(postRes.body.length > 0);
  } finally {
    await new Promise((r) => { server.close(r); });
  }
});

test('3. server-logs.js 异步读取运行日志与路径穿越拦截', async () => {
  const todayFile = `runtime-${new Date().toISOString().slice(0, 10)}.log`;
  fs.writeFileSync(path.join(testLogsDir, todayFile), '[INFO] line1\n[ERROR] boom\n[INFO] tail-ok\n', 'utf8');

  const { server, port } = await createTestServer((app) => {
    app.use((req, res, next) => {
      req.session = { user: { id: 1, username: 'admin', role: 'super_admin' } };
      req.db = db;
      res.locals = { settings: {}, userPermissions: [] };
      next();
    });
    app.use('/admin', serverLogsRouter);
  });

  try {
    const okRes = await httpRequest(port, '/admin/server-logs/api/runtime?lines=2');
    assert.equal(okRes.status, 200);
    const okJson = JSON.parse(okRes.body);
    assert.equal(okJson.success, true);
    assert.deepEqual(okJson.lines, ['[ERROR] boom', '[INFO] tail-ok']);
    assert.equal(okJson.total, 2);

    const filtRes = await httpRequest(port, '/admin/server-logs/api/runtime?lines=1&level=INFO');
    assert.equal(filtRes.status, 200);
    const filtJson = JSON.parse(filtRes.body);
    assert.equal(filtJson.success, true);
    assert.deepEqual(filtJson.lines, ['[INFO] tail-ok']);
    assert.equal(filtJson.total, 2);

    const traversalRes = await httpRequest(port, '/admin/server-logs/api/runtime?file=../../etc/passwd');
    assert.equal(traversalRes.status, 400);
    const badJson = JSON.parse(traversalRes.body);
    assert.equal(badJson.success, false);
  } finally {
    await new Promise((r) => { server.close(r); });
  }
});

test('4. backup.js 异步备份列表与更新自动备份列表接口', async () => {
  const sampleBackup = path.join(testBackupDir, 'backup-manual-1');
  fs.mkdirSync(sampleBackup, { recursive: true });
  fs.writeFileSync(path.join(sampleBackup, 'backup-meta.json'), JSON.stringify({
    name: 'backup-manual-1',
    type: 'database',
    createdAt: '2026-01-01T00:00:00.000Z'
  }));
  fs.writeFileSync(path.join(sampleBackup, 'database.sqlite'), 'abcde');

  const updateDir = path.join(tmpRoot, 'backup_1700000001');
  fs.mkdirSync(updateDir, { recursive: true });
  fs.writeFileSync(path.join(updateDir, 'marker.txt'), '123456');

  const { server, port } = await createTestServer((app) => {
    app.use((req, res, next) => {
      req.session = { user: { id: 1, username: 'admin', role: 'super_admin' } };
      req.db = db;
      res.locals = { settings: {}, userPermissions: [] };
      next();
    });
    app.use('/admin', backupRouter);
  });

  try {
    const listRes = await httpRequest(port, '/admin/backup/list');
    assert.equal(listRes.status, 200);
    const listJson = JSON.parse(listRes.body);
    assert.equal(listJson.success, true);
    assert.equal(listJson.data.length, 1);
    assert.equal(listJson.data[0].name, 'backup-manual-1');
    assert.ok(listJson.data[0].size > 0);

    const updRes = await httpRequest(port, '/admin/backup/update-backups');
    assert.equal(updRes.status, 200);
    const updJson = JSON.parse(updRes.body);
    assert.equal(updJson.success, true);
    assert.equal(updJson.data.length, 1);
    assert.equal(updJson.data[0].name, 'backup_1700000001');
    assert.equal(updJson.data[0].size, 6);
  } finally {
    await new Promise((r) => { server.close(r); });
  }
});

test('5. public/js/office-common.js 工具、csrfFetch、在线协作栏与模态框行为', async () => {
  const elements = new Map();
  function makeNode(tag) {
    const node = {
      tagName: tag.toUpperCase(),
      children: [],
      listeners: {},
      style: {},
      className: '',
      textContent: '',
      _innerHTML: '',
      parentNode: null,
      title: '',
      type: '',
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) this.children.splice(idx, 1);
        child.parentNode = null;
      },
      addEventListener(evt, fn) {
        if (!this.listeners[evt]) this.listeners[evt] = [];
        this.listeners[evt].push(fn);
      },
      trigger(evt, eventObj) {
        (this.listeners[evt] || []).forEach(fn => fn(eventObj || { target: this }));
      },
      querySelector() { return null; }
    };
    Object.defineProperty(node, 'innerHTML', {
      get() { return this._innerHTML; },
      set(v) {
        this._innerHTML = String(v);
        if (v === '') this.children = [];
      }
    });
    return node;
  }

  const presenceBar = makeNode('div');
  const modalRoot = makeNode('div');
  elements.set('ssPresenceBar', presenceBar);
  elements.set('ssModalRoot', modalRoot);

  const fetchCalls = [];
  const sandbox = {
    window: null,
    location: { origin: 'http://127.0.0.1' },
    document: {
      getElementById: (id) => elements.get(id) || null,
      createElement: (tag) => makeNode(tag)
    },
    navigator: {},
    fetch: async (url, opt) => {
      fetchCalls.push({ url, opt });
      if (url.endsWith('/fail')) {
        return { ok: false, status: 403, json: async () => ({ error: '无权限' }) };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, ok: 1 }) };
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(projectRootDir, 'public/js/office-common.js'), 'utf8'), sandbox);

  const OC = sandbox.OfficeCommon;
  assert.ok(OC);
  assert.equal(OC.escapeHtml('<script>"x" & \'y\''), '&lt;script&gt;&quot;x&quot; &amp; &#39;y&#39;');
  assert.equal(OC.fmtTime('2026-03-05 09:07:00'), '3-05 09:07');
  assert.ok(OC.AVATAR_COLORS.includes(OC.hashColor('alice')));

  // debounce 测试
  let debouncedCount = 0;
  const dFn = OC.debounce(() => { debouncedCount++; }, 15);
  dFn(); dFn(); dFn();
  await new Promise((r) => { setTimeout(r, 40); });
  assert.equal(debouncedCount, 1);

  // createCsrfFetch 成功与错误分支
  const csrfFetch = OC.createCsrfFetch({ csrf: 'csrf-xyz' });
  const okData = await csrfFetch('/api/test', { method: 'POST', body: '{}' });
  assert.equal(okData.ok, 1);
  assert.equal(fetchCalls[0].opt.headers['X-CSRF-Token'], 'csrf-xyz');
  await assert.rejects(
    () => csrfFetch('/api/fail'),
    (err) => err.status === 403 && err.data.error === '无权限' && err.message === '无权限'
  );

  // renderPresenceBar +9 在线人数折叠
  const users = Array.from({ length: 10 }, (_, i) => ({ username: `u${i}`, mode: i === 0 ? 'edit' : 'view' }));
  OC.renderPresenceBar(users);
  assert.equal(presenceBar.children.length, 9);
  assert.equal(presenceBar.children[8].textContent, '+2');

  // openModal 返回契约与关闭回调
  let closedCalled = false;
  const modalCtx = OC.openModal({
    title: '测试弹窗',
    body: '<p>hello</p>',
    onClose: () => { closedCalled = true; }
  });
  assert.ok(modalCtx.root && modalCtx.body && typeof modalCtx.close === 'function');
  assert.equal(modalRoot.children.length, 1);
  modalCtx.close();
  assert.equal(closedCalled, true);
  assert.equal(modalRoot.children.length, 0);
});
