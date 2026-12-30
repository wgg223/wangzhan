const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'split-routes-auth-'));
const testPublicDir = path.join(tmpDir, 'public');
const testUploadsDir = path.join(testPublicDir, 'uploads');
const testBackupDir = path.join(tmpDir, 'backups');
const testDataDir = path.join(tmpDir, 'data');
const testDbPath = path.join(tmpDir, 'test.sqlite');

fs.mkdirSync(testUploadsDir, { recursive: true });
fs.mkdirSync(testBackupDir, { recursive: true });
fs.mkdirSync(testDataDir, { recursive: true });

const appRootPath = require.resolve('../server/core/infra/app-root');
require.cache[appRootPath] = {
  id: appRootPath,
  filename: appRootPath,
  loaded: true,
  exports: {
    projectRoot: tmpDir,
    publicDir: testPublicDir,
    uploadsDir: testUploadsDir,
    backupDir: testBackupDir,
    databasePath: testDbPath,
    dataDir: testDataDir,
    officeDocsDir: path.join(testDataDir, 'office-docs')
  }
};

const { initDatabase, closeDatabase, queryOne } = require('../server/core/db/database');
const { invalidateUserPermCache } = require('../server/core/security/auth');

function seedFixtureData(db) {
  invalidateUserPermCache();
  // Seed users: 1=owner, 2=outsider (has feature perms), 3=no-perm user, 4=super_admin
  db.run("INSERT INTO users (id, username, email, password, nickname, role, status) VALUES (1, 'owner', 'o@test.local', 'h', 'Owner', 'user', 'active')");
  db.run("INSERT INTO users (id, username, email, password, nickname, role, status) VALUES (2, 'outsider', 'x@test.local', 'h', 'Outsider', 'user', 'active')");
  db.run("INSERT INTO users (id, username, email, password, nickname, role, status) VALUES (3, 'noperm', 'n@test.local', 'h', 'NoPerm', 'user', 'active')");
  db.run("INSERT INTO users (id, username, email, password, nickname, role, status) VALUES (4, 'rootadmin', 'a@test.local', 'h', 'Admin', 'super_admin', 'active')");

  // Grant permissions
  for (const uid of [1, 2]) {
    for (const perm of ['images.detail.access', 'spreadsheet.access', 'aichat.use']) {
      db.run('INSERT INTO user_permissions (user_id, perm_key) VALUES (?, ?)', [uid, perm]);
    }
  }

  // Seed image category, image & comment owned by user 1
  db.run("INSERT INTO image_categories (id, name) VALUES (1, 'Default')");
  db.run("INSERT INTO images (id, user_id, cate_id, title, url, status, visibility) VALUES (1, 1, 1, 'Owner Image', '/uploads/images/demo.png', 1, 'public')");
  db.run("INSERT INTO image_comments (id, image_id, user_id, content, status) VALUES (10, 1, 1, 'owner comment', 'approved')");

  // Seed private spreadsheet owned by user 1
  db.run(
    "INSERT INTO spreadsheets (id, name, created_by, status, doc_type, is_public_read, doc_version, doc_data) VALUES (1, 'Private Sheet', 1, 'active', 'spreadsheet', 0, 1, ?)",
    [JSON.stringify({ id: 'wb1', name: 'Private Sheet', sheetOrder: ['s1'], sheets: { s1: { id: 's1', name: 'Sheet1', cellData: {} } } })]
  );

  // Seed AI chat folder owned by user 1
  db.run("INSERT INTO ai_conv_folders (id, user_id, name) VALUES (1, 1, 'Owner Folder')");
}

function startTestServer(db, mountFn) {
  const sessions = {
    owner: { user: { id: 1, username: 'owner', role: 'user' }, doubleSubmitToken: 'csrf-owner-token' },
    outsider: { user: { id: 2, username: 'outsider', role: 'user' }, doubleSubmitToken: 'csrf-outsider-token' },
    noperm: { user: { id: 3, username: 'noperm', role: 'user' }, doubleSubmitToken: 'csrf-noperm-token' },
    admin: { user: { id: 4, username: 'rootadmin', role: 'super_admin' }, doubleSubmitToken: 'csrf-admin-token' }
  };

  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use((req, res, next) => {
    const key = req.headers['x-test-session'];
    req.session = key && sessions[key] ? sessions[key] : {};
    req.db = db;
    res.locals.settings = {};
    res.locals.user = req.session.user || null;
    const origRender = res.render.bind(res);
    res.render = (view, locals = {}) => {
      if (req.headers['x-test-render-json'] === '1') {
        const status = res.statusCode >= 400 ? res.statusCode : 200;
        return res.status(status).json({ __view: view, message: locals.message, type: locals.type, error: locals.error });
      }
      return origRender(view, locals);
    };
    next();
  });

  mountFn(app);

  const server = http.createServer(app);
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise(r => { server.close(r); })
      });
    });
  });
}

test('split routes HTTP auth, IDOR & CSRF regression suite', async () => {
  const db = await initDatabase({ skipSeed: true });
  seedFixtureData(db);

  const imageShareRouter = require('../server/features/image-share/image-share.routes');
  const spreadsheetRouter = require('../server/features/office/spreadsheet.routes');
  const aiChatRouter = require('../server/features/ai-chat/ai-chat.routes');

  const srv = await startTestServer(db, (app) => {
    app.use('/image-share', imageShareRouter);
    app.use('/', spreadsheetRouter);
    app.use('/', aiChatRouter);
  });

  const reqJson = (method, p, { session, csrf, body } = {}) => {
    const headers = {
      Accept: 'application/json',
      'x-test-render-json': '1'
    };
    if (session) headers['x-test-session'] = session;
    if (csrf) headers['x-csrf-token'] = csrf;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(srv.baseUrl + p, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'manual'
    });
  };

  try {
    // ---- 1. image-share split routes ----
    const imgGuest = await reqJson('POST', '/image-share/api/image/1/favorite');
    assert.ok([302, 401, 403].includes(imgGuest.status), `guest favorite must be blocked, got ${imgGuest.status}`);

    const imgNoPerm = await reqJson('POST', '/image-share/api/image/1/favorite', { session: 'noperm', csrf: 'csrf-noperm-token' });
    assert.ok([302, 403].includes(imgNoPerm.status), `noperm favorite must be blocked, got ${imgNoPerm.status}`);

    const imgNoCsrf = await reqJson('POST', '/image-share/api/image/1/favorite', { session: 'owner' });
    assert.equal(imgNoCsrf.status, 403);

    const imgBadCsrf = await reqJson('POST', '/image-share/api/image/1/favorite', { session: 'owner', csrf: 'wrong-token' });
    assert.equal(imgBadCsrf.status, 403);

    const imgOk = await reqJson('POST', '/image-share/api/image/1/favorite', { session: 'owner', csrf: 'csrf-owner-token' });
    assert.equal(imgOk.status, 200);
    assert.equal((await imgOk.json()).data.favorited, true);

    const delOther = await reqJson('POST', '/image-share/comment/delete', {
      session: 'outsider',
      csrf: 'csrf-outsider-token',
      body: { id: 10, image_id: 1 }
    });
    const delOtherBody = await delOther.json();
    assert.equal(delOtherBody.type, 'error');
    assert.ok(queryOne(db, 'SELECT id FROM image_comments WHERE id = 10'), 'outsider must not delete owner comment');

    const delOwner = await reqJson('POST', '/image-share/comment/delete', {
      session: 'owner',
      csrf: 'csrf-owner-token',
      body: { id: 10, image_id: 1 }
    });
    assert.equal(delOwner.status, 302);
    assert.equal(queryOne(db, 'SELECT id FROM image_comments WHERE id = 10'), null, 'owner must be able to delete own comment');

    // ---- 2. office/spreadsheet split routes ----
    const ssGuest = await reqJson('GET', '/api/spreadsheet/1/versions');
    assert.ok([302, 401, 403].includes(ssGuest.status), `guest versions must be blocked, got ${ssGuest.status}`);

    const ssNoPerm = await reqJson('GET', '/api/spreadsheet/1/versions', { session: 'noperm' });
    assert.ok([302, 403].includes(ssNoPerm.status), `noperm versions must be blocked, got ${ssNoPerm.status}`);

    const ssOutsider = await reqJson('GET', '/api/spreadsheet/1/versions', { session: 'outsider' });
    assert.equal(ssOutsider.status, 403, 'outsider must not view private spreadsheet versions');

    const ssOwnerGet = await reqJson('GET', '/api/spreadsheet/1/versions', { session: 'owner' });
    assert.equal(ssOwnerGet.status, 200);

    const ssAdminGet = await reqJson('GET', '/api/spreadsheet/1/versions', { session: 'admin' });
    assert.equal(ssAdminGet.status, 200);

    const ssNoCsrf = await reqJson('POST', '/api/spreadsheet/1/versions', { session: 'owner', body: { changeDesc: 'no csrf' } });
    assert.equal(ssNoCsrf.status, 403);

    const ssBadCsrf = await reqJson('POST', '/api/spreadsheet/1/versions', { session: 'owner', csrf: 'wrong', body: { changeDesc: 'bad csrf' } });
    assert.equal(ssBadCsrf.status, 403);

    const ssOwnerPost = await reqJson('POST', '/api/spreadsheet/1/versions', {
      session: 'owner',
      csrf: 'csrf-owner-token',
      body: { changeDesc: 'valid snapshot' }
    });
    assert.equal(ssOwnerPost.status, 200);
    assert.equal((await ssOwnerPost.json()).success, true);

    // ---- 3. ai-chat split routes ----
    const aiGuest = await reqJson('GET', '/ai-chat/api/personas');
    assert.ok([302, 401, 403].includes(aiGuest.status), `guest personas must be blocked, got ${aiGuest.status}`);

    const aiNoPerm = await reqJson('GET', '/ai-chat/api/personas', { session: 'noperm' });
    assert.ok([302, 403].includes(aiNoPerm.status), `noperm personas must be blocked, got ${aiNoPerm.status}`);

    const aiOk = await reqJson('GET', '/ai-chat/api/personas', { session: 'owner' });
    assert.equal(aiOk.status, 200);
    assert.equal((await aiOk.json()).success, true);

    const aiNoCsrf = await reqJson('POST', '/ai-chat/api/personas', { session: 'owner', body: { name: 'Hero' } });
    assert.equal(aiNoCsrf.status, 403);

    const aiBadCsrf = await reqJson('POST', '/ai-chat/api/personas', { session: 'owner', csrf: 'bad', body: { name: 'Hero' } });
    assert.equal(aiBadCsrf.status, 403);

    const aiPostOk = await reqJson('POST', '/ai-chat/api/personas', { session: 'owner', csrf: 'csrf-owner-token', body: { name: 'Hero' } });
    assert.equal(aiPostOk.status, 200);
    assert.equal((await aiPostOk.json()).success, true);

    const aiDelOtherFolder = await reqJson('POST', '/ai-chat/api/folders/delete', {
      session: 'outsider',
      csrf: 'csrf-outsider-token',
      body: { id: 1 }
    });
    assert.equal(aiDelOtherFolder.status, 404, 'outsider must not delete owner folder');
    assert.ok(queryOne(db, 'SELECT id FROM ai_conv_folders WHERE id = 1'));
  } finally {
    await srv.close();
    invalidateUserPermCache();
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
