const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const express = require('express');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wangzhan-phase1-'));
const testPublicDir = path.join(tmpRoot, 'public');
const testUploadsDir = path.join(testPublicDir, 'uploads');
const testBackupDir = path.join(tmpRoot, 'backups');
const testDbPath = path.join(tmpRoot, 'test.sqlite');

fs.mkdirSync(path.join(testUploadsDir, 'images'), { recursive: true });
fs.mkdirSync(path.join(testUploadsDir, 'dynamics'), { recursive: true });
fs.mkdirSync(testBackupDir, { recursive: true });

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

const { initDatabase, closeDatabase } = require('../server/core/db/database');
const { getUserPermKeys, invalidateUserPermCache } = require('../server/core/security/auth');
const { compressionMiddleware } = require('../server/core/http/compression');
const { asyncHandler } = require('../server/core/utils/async-handler');
const { boundedSet } = require('../server/core/utils/common');
const { SqliteSessionStore } = require('../server/core/db/session-store');
const { protectUploads } = require('../server/core/security/upload-protect');

let db;

function rawRequest(port, reqPath, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: reqPath,
      method,
      headers
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks)
        });
      });
    });
    req.on('error', reject);
    req.end();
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

test('1. compressionMiddleware: Brotli / Gzip 压缩、小响应跳过、SSE 跳过与 HEAD 跳过', async () => {
  const app = express();
  app.use(compressionMiddleware);

  const bigObj = { items: Array.from({ length: 120 }, (_, i) => ({ id: i, text: 'hello compression benchmark ' + i })) };
  app.get('/big-json', (req, res) => res.json(bigObj));
  app.get('/small-json', (req, res) => res.json({ ok: true }));
  app.get('/sse', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.write('data: ' + 'x'.repeat(2048) + '\n\n');
    res.end();
  });

  const server = http.createServer(app);
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  try {
    const port = server.address().port;

    const brRes = await rawRequest(port, '/big-json', { 'Accept-Encoding': 'gzip, deflate, br' });
    assert.equal(brRes.status, 200);
    assert.equal(brRes.headers['content-encoding'], 'br');
    assert.match(String(brRes.headers.vary || ''), /Accept-Encoding/i);
    const brDecoded = JSON.parse(zlib.brotliDecompressSync(brRes.body).toString('utf8'));
    assert.equal(brDecoded.items.length, 120);
    assert.ok(brRes.body.length < JSON.stringify(bigObj).length * 0.5);

    const gzRes = await rawRequest(port, '/big-json', { 'Accept-Encoding': 'gzip, deflate' });
    assert.equal(gzRes.status, 200);
    assert.equal(gzRes.headers['content-encoding'], 'gzip');
    const gzDecoded = JSON.parse(zlib.gunzipSync(gzRes.body).toString('utf8'));
    assert.equal(gzDecoded.items.length, 120);

    const smallRes = await rawRequest(port, '/small-json', { 'Accept-Encoding': 'br, gzip' });
    assert.equal(smallRes.status, 200);
    assert.equal(smallRes.headers['content-encoding'], undefined);

    const sseRes = await rawRequest(port, '/sse', { 'Accept-Encoding': 'br, gzip' });
    assert.equal(sseRes.status, 200);
    assert.equal(sseRes.headers['content-encoding'], undefined);

    const headRes = await rawRequest(port, '/big-json', { 'Accept-Encoding': 'br' }, 'HEAD');
    assert.equal(headRes.status, 200);
    assert.equal(headRes.body.length, 0);
  } finally {
    await new Promise((resolve) => { server.close(resolve); });
  }
});

test('2. 公开静态资源快路径绕开 Session，同时保留 /uploads 鉴权保护', async () => {
  const realPublic = path.join(__dirname, '..', 'public');
  const secretImg = path.join(testUploadsDir, 'images', 'priv-check.png');
  fs.writeFileSync(secretImg, Buffer.from([0x89, 0x50, 0x4E, 0x47]));

  let sessionReads = 0;
  const app = express();
  app.use(compressionMiddleware);

  const publicPrefix = ['/css/', '/js/', '/fonts/', '/vendor/', '/pwa/', '/assets/'];
  const publicStatic = express.static(realPublic, { etag: true });
  app.use((req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !publicPrefix.some(p => req.path.startsWith(p))) {
      return next();
    }
    return publicStatic(req, res, next);
  });

  app.use((req, res, next) => {
    sessionReads++;
    req.session = {};
    next();
  });
  app.use(protectUploads);
  app.use(express.static(testPublicDir));

  const server = http.createServer(app);
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  try {
    const port = server.address().port;
    const cssRes = await rawRequest(port, '/css/variables.css', { 'Accept-Encoding': 'br' });
    assert.equal(cssRes.status, 200);
    assert.equal(sessionReads, 0, '公开静态资源不能触发 session 读取');
    assert.equal(cssRes.headers['content-encoding'], 'br');

    const uploadRes = await rawRequest(port, '/uploads/images/priv-check.png', { 'Accept-Encoding': 'br' });
    assert.equal(sessionReads, 1, 'uploads 资源必须走 session + protectUploads');
    assert.equal(uploadRes.status, 403);
  } finally {
    await new Promise((resolve) => { server.close(resolve); });
  }
});

test('3. RBAC 权限缓存命中、主动失效、db.run 自动失效与 expires_at 到期自动失效', () => {
  db.run("INSERT INTO users (id, uid, username, password, role, status) VALUES (901, 'P1U1', 'perm_cache_u', 'h', 'user', 'active')");
  db.run("INSERT INTO user_permissions (user_id, perm_key) VALUES (901, 'community.access')");
  invalidateUserPermCache();

  const keys1 = getUserPermKeys(db, 901);
  assert.deepEqual(keys1, ['community.access']);

  // 绕过 db.run 直接用底层 prepare 改库 → 证明期间读取命中内存缓存
  db.prepare("INSERT INTO user_permissions (user_id, perm_key) VALUES (901, 'novels.access')").run();
  const keysCached = getUserPermKeys(db, 901);
  assert.equal(keysCached.includes('novels.access'), false);

  // 调用精准失效 → 立即读取最新权限
  invalidateUserPermCache(901);
  const keysFresh = getUserPermKeys(db, 901);
  assert.equal(keysFresh.includes('novels.access'), true);

  // 通过 db.run 写入权限 → 自动失效缓存并立即读取最新权限
  db.run("INSERT INTO user_permissions (user_id, perm_key) VALUES (901, 'image-share.access')");
  assert.equal(getUserPermKeys(db, 901).includes('image-share.access'), true);

  // 验证过期权限不会写入长缓存（过去时间立即无效）
  db.run("INSERT INTO user_permissions (user_id, perm_key, expires_at) VALUES (901, 'ai.access', '2020-01-01 00:00:00')");
  assert.equal(getUserPermKeys(db, 901).includes('ai.access'), false);
});

test('4. asyncHandler 将 async 路由异常转发至 Express 错误处理中间件', async () => {
  const app = express();
  app.get('/boom', asyncHandler(async () => {
    await Promise.resolve();
    throw new Error('async-boom-ok');
  }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    res.status(500).json({ caught: err.message });
  });

  const server = http.createServer(app);
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  try {
    const port = server.address().port;
    const res = await rawRequest(port, '/boom');
    assert.equal(res.status, 500);
    assert.equal(JSON.parse(res.body.toString('utf8')).caught, 'async-boom-ok');
  } finally {
    await new Promise((resolve) => { server.close(resolve); });
  }
});

test('5. boundedSet 优先淘汰过期条目且严格遵守容量上限', () => {
  const m = new Map();
  for (let i = 0; i < 60; i++) {
    boundedSet(m, 'k' + i, { v: i, expired: i < 20 }, 50, item => item.expired);
  }
  assert.equal(m.size, 50);
  // k0..k19 应先被过期淘汰掉一部分，k59 最新元素必然保留
  assert.equal(m.has('k59'), true);
});

test('6. SqliteSessionStore 读缓存命中、destroy 失效与 touch 写节流', async () => {
  const store = new SqliteSessionStore(() => db, { cleanupIntervalMs: 60 * 60 * 1000 });
  try {
    await new Promise((resolve, reject) => {
      store.set('sid-1', { cookie: { maxAge: 3600000 }, user: { id: 1 } }, err => (err ? reject(err) : resolve()));
    });

    // 统计 touch prepared statement 调用次数
    store._db();
    let touchRuns = 0;
    const origTouch = store._stmts.touch;
    store._stmts.touch = {
      run(...args) {
        touchRuns++;
        return origTouch.run(...args);
      }
    };

    // 第一次 touch 在刚 set 后 5 分钟内应被节流跳过
    await new Promise((resolve, reject) => {
      store.touch('sid-1', { cookie: { maxAge: 3600000 } }, err => (err ? reject(err) : resolve()));
    });
    assert.equal(touchRuns, 0);

    // 验证读缓存命中（直接删除库内行但未超 5s TTL 且未调 destroy 时仍命中缓存）
    db.run("DELETE FROM sessions WHERE sid = 'sid-1'");
    const hit = await new Promise((resolve, reject) => {
      store.get('sid-1', (err, sess) => (err ? reject(err) : resolve(sess)));
    });
    assert.equal(hit.user.id, 1);

    // destroy 必须清理缓存
    await new Promise((resolve, reject) => {
      store.destroy('sid-1', err => (err ? reject(err) : resolve()));
    });
    const miss = await new Promise((resolve, reject) => {
      store.get('sid-1', (err, sess) => (err ? reject(err) : resolve(sess)));
    });
    assert.equal(miss, null);
  } finally {
    store.close();
  }
});

test('7. compressionMiddleware 流式压缩大于 16KB 的 express.static 文件无背压死锁', async () => {
  const staticDir = path.join(tmpRoot, 'static-large');
  fs.mkdirSync(staticDir, { recursive: true });
  const largeCss = 'body { color: #333; }\n'.repeat(6000); // ~132KB > 64KB stream chunk & 16KB zlib highWaterMark
  fs.writeFileSync(path.join(staticDir, 'large.css'), largeCss, 'utf8');

  const app = express();
  app.use(compressionMiddleware);
  app.use(express.static(staticDir));

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => { resolve(s); });
  });
  const port = server.address().port;

  try {
    const brRes = await rawRequest(port, '/large.css', { 'Accept-Encoding': 'br, gzip' });
    assert.equal(brRes.status, 200);
    assert.equal(brRes.headers['content-encoding'], 'br');
    assert.equal(zlib.brotliDecompressSync(brRes.body).toString('utf8'), largeCss);

    const gzRes = await rawRequest(port, '/large.css', { 'Accept-Encoding': 'gzip' });
    assert.equal(gzRes.status, 200);
    assert.equal(gzRes.headers['content-encoding'], 'gzip');
    assert.equal(zlib.gunzipSync(gzRes.body).toString('utf8'), largeCss);
  } finally {
    await new Promise((resolve) => { server.close(resolve); });
  }
});

test('8. compressionMiddleware 挂载于 express-session 之前时不丢失 Set-Cookie 与登录态', async () => {
  const session = require('express-session');
  const store = new SqliteSessionStore(() => db, { cleanupIntervalMs: 60 * 60 * 1000 });
  const app = express();
  app.use(compressionMiddleware);
  app.use(session({
    secret: 'test-session-secret',
    store,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    name: 'connect.sid',
    cookie: {
      secure: 'auto',
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 24 * 60 * 60 * 1000
    }
  }));

  app.post('/login-small', (req, res) => {
    req.session.regenerate((err) => {
      if (err) return res.status(500).json({ ok: false });
      req.session.user = { id: 1, username: 'wang' };
      return res.json({ ok: true, redirect: '/' });
    });
  });

  app.post('/login-large', (req, res) => {
    req.session.regenerate((err) => {
      if (err) return res.status(500).json({ ok: false });
      req.session.user = { id: 2, username: 'wang_br' };
      return res.json({ ok: true, pad: 'x'.repeat(2048) });
    });
  });

  app.get('/me', (req, res) => {
    res.json({ user: req.session.user || null });
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => { resolve(s); });
  });
  const port = server.address().port;

  try {
    // 1. 小响应 (<1KB 未压缩)：仍须保留 express-session Set-Cookie
    const smallRes = await rawRequest(port, '/login-small', { 'Accept-Encoding': 'br, gzip' }, 'POST');
    assert.equal(smallRes.status, 200);
    const smallCookies = smallRes.headers['set-cookie'] || [];
    const smallSidCookie = smallCookies.find(c => c.startsWith('connect.sid='));
    assert.ok(smallSidCookie, '小响应登录后必须携带 Set-Cookie connect.sid');

    const meSmall = await rawRequest(port, '/me', {
      Cookie: smallSidCookie.split(';')[0],
      'Accept-Encoding': 'br'
    });
    assert.equal(JSON.parse(meSmall.body.toString('utf8')).user.username, 'wang');

    // 2. 大响应 (>1KB Brotli 压缩)：也须保留 Set-Cookie 且保持压缩正常
    const largeRes = await rawRequest(port, '/login-large', { 'Accept-Encoding': 'br, gzip' }, 'POST');
    assert.equal(largeRes.status, 200);
    assert.equal(largeRes.headers['content-encoding'], 'br');
    const largeCookies = largeRes.headers['set-cookie'] || [];
    const largeSidCookie = largeCookies.find(c => c.startsWith('connect.sid='));
    assert.ok(largeSidCookie, '压缩响应登录后必须携带 Set-Cookie connect.sid');
    assert.equal(JSON.parse(zlib.brotliDecompressSync(largeRes.body).toString('utf8')).ok, true);

    const meLarge = await rawRequest(port, '/me', {
      Cookie: largeSidCookie.split(';')[0],
      'Accept-Encoding': 'br'
    });
    assert.equal(JSON.parse(meLarge.body.toString('utf8')).user.username, 'wang_br');
  } finally {
    await new Promise((resolve) => { server.close(resolve); });
    store.close();
  }
});
