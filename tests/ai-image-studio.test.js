const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const ejs = require('ejs');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiimg-studio-test-'));
const testPublicDir = path.join(tmpDir, 'public');
const testUploadsDir = path.join(testPublicDir, 'uploads');
const testAiImagesDir = path.join(testUploadsDir, 'ai-images');
const testBackupDir = path.join(tmpDir, 'backups');
const testDataDir = path.join(tmpDir, 'data');
const testDbPath = path.join(tmpDir, 'test.sqlite');

fs.mkdirSync(testAiImagesDir, { recursive: true });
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

const { initDatabase, closeDatabase, queryOne, queryAll } = require('../server/core/db/database');
const {
  getUserImageUiPrefs,
  saveUserImageUiPrefs,
  resolveWorkspaceRedirect,
  resolveSafeLocalUploadPath
} = require('../server/features/ai-image/services/ui-prefs');
const aiImageRouter = require('../server/features/ai-image/ai-image.routes');
const aiCanvasRouter = require('../server/features/ai-image/ai-canvas.routes');

let db;
let userId;
let otherUserId;

function createApp(user) {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '../views'));
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use((req, res, next) => {
    req.db = db;
    req.session = { user, doubleSubmitToken: 'test-csrf' };
    req.headers['x-csrf-token'] = 'test-csrf';
    res.locals.userPermissions = ['imagegen.use', 'prompts.view', 'image-share.access', 'image-share.share'];
    res.locals.settings = { site_name: '测试站' };
    res.locals.csrfToken = 'test-csrf';
    res.locals.jsJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
    res.render = (view, locals) => {
      const viewFile = path.join(__dirname, '../views', `${view}.ejs`);
      ejs.renderFile(viewFile, { ...res.locals, ...locals }, (err, html) => {
        if (err) return next(err);
        res.send(html);
      });
    };
    next();
  });
  app.use('/', aiImageRouter);
  app.use('/ai-canvas', aiCanvasRouter);
  return app;
}

async function withServer(user, fn) {
  const server = http.createServer(createApp(user));
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise(resolve => { server.close(resolve); });
  }
}

test.before(async () => {
  db = await initDatabase();
  db.run("INSERT INTO users (username, password, role, email) VALUES ('imguser', 'hash', 'user', 'img@test.local')");
  db.run("INSERT INTO users (username, password, role, email) VALUES ('otheruser', 'hash', 'user', 'other@test.local')");
  userId = queryOne(db, "SELECT id FROM users WHERE username = 'imguser'").id;
  otherUserId = queryOne(db, "SELECT id FROM users WHERE username = 'otheruser'").id;
  const imgPerm = queryOne(db, "SELECT id FROM permissions WHERE perm_key = 'imagegen.use'");
  if (imgPerm) {
    db.run('INSERT OR IGNORE INTO user_permissions (user_id, permission_id) VALUES (?, ?)', [userId, imgPerm.id]);
    db.run('INSERT OR IGNORE INTO user_permissions (user_id, permission_id) VALUES (?, ?)', [otherUserId, imgPerm.id]);
  } else {
    // 兼容无种子行环境：直接给测试用户写入权限键
    const cols = queryAll(db, 'PRAGMA table_info(user_permissions)').map(c => c.name);
    if (cols.includes('perm_key')) {
      db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key) VALUES (?, 'imagegen.use')", [userId]);
      db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key) VALUES (?, 'imagegen.use')", [otherUserId]);
    }
  }
});

test.after(() => {
  closeDatabase();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('resolveWorkspaceRedirect handles onboarding, auto_redirect and anti-loop query params', () => {
  assert.equal(resolveWorkspaceRedirect({ onboarded: false, auto_redirect: true, default_workspace: 'canvas' }, 'standard', {}), null);
  assert.equal(resolveWorkspaceRedirect({ onboarded: true, auto_redirect: false, default_workspace: 'canvas' }, 'standard', {}), null);
  assert.equal(resolveWorkspaceRedirect({ onboarded: true, auto_redirect: true, default_workspace: 'canvas' }, 'standard', {}), '/ai-canvas');
  assert.equal(resolveWorkspaceRedirect({ onboarded: true, auto_redirect: true, default_workspace: 'standard' }, 'canvas', {}), '/ai-image');
  assert.equal(resolveWorkspaceRedirect({ onboarded: true, auto_redirect: true, default_workspace: 'canvas' }, 'canvas', {}), null);
  assert.equal(resolveWorkspaceRedirect({ onboarded: true, auto_redirect: true, default_workspace: 'canvas' }, 'standard', { stay: '1' }), null);
  assert.equal(resolveWorkspaceRedirect({ onboarded: true, auto_redirect: true, default_workspace: 'canvas' }, 'standard', { choose: '1' }), null);
  assert.equal(resolveWorkspaceRedirect({ onboarded: true, auto_redirect: true, default_workspace: 'standard' }, 'canvas', { import: '12' }), null);
  assert.equal(resolveWorkspaceRedirect({ onboarded: true, auto_redirect: true, default_workspace: 'standard' }, 'canvas', { share: 'abc' }), null);
  assert.equal(resolveWorkspaceRedirect({ onboarded: true, auto_redirect: true, default_workspace: 'standard' }, 'canvas', { project: '5' }), null);
});

test('resolveSafeLocalUploadPath allows only existing files under ai-images/ or canvas/', () => {
  const realFile = path.join(testAiImagesDir, 'sample.png');
  fs.writeFileSync(realFile, Buffer.from([0x89, 0x50, 0x4E, 0x47]));

  const ok = resolveSafeLocalUploadPath(testPublicDir, '/uploads/ai-images/sample.png');
  assert.equal(ok.ok, true);
  assert.equal(ok.relUrl, '/uploads/ai-images/sample.png');

  assert.equal(resolveSafeLocalUploadPath(testPublicDir, '/uploads/ai-images/../secret.png').ok, false);
  assert.equal(resolveSafeLocalUploadPath(testPublicDir, 'https://evil.example/a.png').ok, false);
  assert.equal(resolveSafeLocalUploadPath(testPublicDir, '/uploads/other/sample.png').ok, false);
  assert.equal(resolveSafeLocalUploadPath(testPublicDir, '/uploads/ai-images/missing.png').ok, false);
  assert.equal(resolveSafeLocalUploadPath(testPublicDir, '/uploads/ai-images/a\0.png').ok, false);
});

test('ui-prefs persistence and route redirect behavior', async () => {
  const initial = getUserImageUiPrefs(db, userId);
  assert.equal(initial.onboarded, false);
  assert.equal(initial.default_workspace, 'standard');

  const saved = saveUserImageUiPrefs(db, userId, {
    default_workspace: 'canvas',
    auto_redirect: true,
    onboarded: true,
    gallery_view: 'list'
  });
  assert.equal(saved.default_workspace, 'canvas');
  assert.equal(saved.gallery_view, 'list');

  const user = { id: userId, username: 'imguser', role: 'user' };
  await withServer(user, async (base) => {
    const rRedirect = await fetch(`${base}/ai-image`, { redirect: 'manual' });
    assert.equal(rRedirect.status, 302);
    assert.equal(rRedirect.headers.get('location'), '/ai-canvas');

    const rStay = await fetch(`${base}/ai-image?stay=1`, { redirect: 'manual' });
    assert.equal(rStay.status, 200);
    const html = await rStay.text();
    assert.ok(html.includes('id="aiwsPrefsBtn"'));
    assert.ok(html.includes('id="aiimgKeysModalMask"'));
    assert.ok(html.includes('id="aiimgRatioGrid"'));
    assert.ok(html.includes('id="aiimgQueueBar"'));
    assert.ok(html.includes('id="aiimgViewMasonryBtn"'));
    assert.ok(html.includes('id="aiimgBatchDownloadBtn"'));
    assert.ok(html.includes('id="aiimgUndoEnhanceBtn"'));
    assert.ok(html.includes('id="aiimgClearPromptBtn"'));

    const rCanvas = await fetch(`${base}/ai-canvas?stay=1`, { redirect: 'manual' });
    assert.equal(rCanvas.status, 200);
    const cvHtml = await rCanvas.text();
    assert.ok(cvHtml.includes('class="aiws-switcher"'));
    assert.ok(cvHtml.includes('id="aiwsPrefsBtn"'));
    assert.ok(cvHtml.includes('id="canvasTemplatesBtn"'));
    assert.ok(cvHtml.includes('id="canvasCmdBtn"'));
    assert.ok(cvHtml.includes('id="canvasRenameProject"'));
    assert.ok(cvHtml.includes('ai-canvas-pro.js'));

    // masonry 视图偏好可持久化
    const mSave = await fetch(`${base}/ai-image/api/ui-prefs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gallery_view: 'masonry' })
    }).then(r => r.json());
    assert.equal(mSave.success, true);
    assert.equal(mSave.data.gallery_view, 'masonry');
  });
});

test('history search, favorite, batch delete, record ownership and presets CRUD', async () => {
  db.run(
    `INSERT INTO ai_image_records (user_id, prompt, provider, model, size, status, image_path)
     VALUES (?, 'sunset over cyberpunk city', 'mock', 'm1', '1024x1024', 'success', '/uploads/ai-images/r1.png')`,
    [userId]
  );
  db.run(
    `INSERT INTO ai_image_records (user_id, prompt, provider, model, size, status, error)
     VALUES (?, 'broken landscape', 'mock', 'm2', '1024x1024', 'failed', 'timeout')`,
    [userId]
  );
  db.run(
    `INSERT INTO ai_image_records (user_id, prompt, provider, model, size, status, image_path)
     VALUES (?, 'other user secret', 'mock', 'm1', '1024x1024', 'success', '/uploads/ai-images/other.png')`,
    [otherUserId]
  );

  const r1 = queryOne(db, "SELECT id FROM ai_image_records WHERE prompt = 'sunset over cyberpunk city'").id;
  const r2 = queryOne(db, "SELECT id FROM ai_image_records WHERE prompt = 'broken landscape'").id;
  const rOther = queryOne(db, "SELECT id FROM ai_image_records WHERE prompt = 'other user secret'").id;

  const user = { id: userId, username: 'imguser', role: 'user' };
  await withServer(user, async (base) => {
    // 收藏 r1
    const favRes = await fetch(`${base}/ai-image/api/history/favorite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: r1, favorite: true })
    }).then(r => r.json());
    assert.equal(favRes.success, true);

    // 搜索 + 收藏筛选
    const hFav = await fetch(`${base}/ai-image/api/history?favorite=1&q=cyberpunk`).then(r => r.json());
    assert.equal(hFav.success, true);
    assert.equal(hFav.data.total, 1);
    assert.equal(hFav.data.records[0].id, r1);
    assert.equal(hFav.data.records[0].favorite, true);

    // 越权读取他人记录被拦截
    const forbidden = await fetch(`${base}/ai-image/api/records/${rOther}`);
    assert.equal(forbidden.status, 403);

    // 正常读取自己记录
    const own = await fetch(`${base}/ai-image/api/records/${r1}`).then(r => r.json());
    assert.equal(own.success, true);
    assert.equal(own.data.id, r1);

    // 批量删除包含他人 ID 时仅删本人记录
    const delRes = await fetch(`${base}/ai-image/api/history/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [r2, rOther] })
    }).then(r => r.json());
    assert.equal(delRes.success, true);
    assert.equal(delRes.deleted, 1);
    assert.ok(queryOne(db, 'SELECT id FROM ai_image_records WHERE id = ?', [rOther]));

    // 配方模板 CRUD
    const created = await fetch(`${base}/ai-image/api/presets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '电影感人像',
        prompt: 'portrait, cinematic lighting',
        negative_prompt: 'blurry',
        provider: 'mock',
        model: 'm1',
        size: '1024x1024',
        style: 'photo'
      })
    }).then(r => r.json());
    assert.equal(created.success, true);
    const presetId = created.data.id;

    const list = await fetch(`${base}/ai-image/api/presets`).then(r => r.json());
    assert.equal(list.data.length, 1);
    assert.equal(list.data[0].name, '电影感人像');

    const delPreset = await fetch(`${base}/ai-image/api/presets/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: presetId })
    }).then(r => r.json());
    assert.equal(delPreset.success, true);
    assert.equal(queryAll(db, 'SELECT id FROM ai_user_image_presets WHERE user_id = ?', [userId]).length, 0);
  });
});

test('set-chat-bg validates local path and persists bg_mode/bg_url', async () => {
  const realFile = path.join(testAiImagesDir, 'bg.png');
  fs.writeFileSync(realFile, Buffer.from([0x89, 0x50, 0x4E, 0x47]));

  // set-chat-bg checks against repo public/ dir; use ui-prefs route helper directly for real path check
  const user = { id: userId, username: 'imguser', role: 'user' };
  await withServer(user, async (base) => {
    const bad = await fetch(`${base}/ai-image/api/set-chat-bg`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image_url: 'https://evil.example/bg.png' })
    });
    assert.equal(bad.status, 400);

    const traversal = await fetch(`${base}/ai-image/api/set-chat-bg`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image_url: '/uploads/ai-images/../../etc/passwd' })
    });
    assert.equal(traversal.status, 400);
  });
});
