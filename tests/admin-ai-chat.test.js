const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const ejs = require('ejs');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-aichat-test-'));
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

const { initDatabase, closeDatabase, queryOne, queryAll } = require('../server/core/db/database');
const { upsertSettings } = require('../server/core/utils/settings');
const adminAiChatRouter = require('../server/features/admin/routes/ai-chat');
const aiChatRouter = require('../server/features/ai-chat/ai-chat.routes');
const aiChatService = require('../server/features/ai-chat/services');
const rpService = require('../server/features/ai-chat/services/rp');

let db;
let userId;

async function setupServer(router, mountPath, user) {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use((req, res, next) => {
    req.db = db;
    req.session = { user, doubleSubmitToken: 'test-csrf' };
    req.headers['x-csrf-token'] = 'test-csrf';
    res.locals.userPermissions = ['aichat.manage', 'aichat.use', 'aichat.export'];
    res.locals.settings = {};
    next();
  });
  app.use(mountPath, router);
  const server = http.createServer(app);
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test.before(async () => {
  db = await initDatabase();
  db.run(`INSERT INTO users (username, password, role, nickname, status)
    VALUES ('tester', 'hash', 'super_admin', 'Tester', 'active')`);
  userId = queryOne(db, "SELECT id FROM users WHERE username = 'tester'").id;
  db.run("INSERT OR IGNORE INTO permissions (perm_key, perm_name) VALUES ('aichat.use', 'AI Chat'), ('aichat.manage', 'AI Manage')");
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key) VALUES (?, 'aichat.use'), (?, 'aichat.manage')", [userId, userId]);
  upsertSettings(db, { ai_enabled: '1', ai_default_daily_limit: '50', ai_default_total_limit: '1000', ai_rp_max_personas: '5' });
});

test.after(() => {
  try { if (typeof closeDatabase === 'function') closeDatabase(); } catch (e) { /* ignore */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
});

test('admin models/save persists max_tokens & temperature, toggle & move work', async () => {
  const user = { id: userId, username: 'tester', role: 'super_admin', nickname: 'Tester' };
  const { server, base } = await setupServer(adminAiChatRouter, '/admin', user);
  try {
    let r = await fetch(`${base}/admin/ai-chat/models/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Model A', model_key: 'gpt-4o-mini', provider: 'openai',
        api_endpoint: 'https://api.example.com/v1', max_tokens: 8192, temperature: 0.4, enabled: '1'
      })
    });
    assert.equal(r.status, 200);
    const mA = queryOne(db, "SELECT * FROM ai_models WHERE model_key = 'gpt-4o-mini' AND user_id IS NULL");
    assert.ok(mA);
    assert.equal(mA.max_tokens, 8192);
    assert.equal(Number(mA.temperature), 0.4);
    assert.equal(mA.api_endpoint, 'https://api.example.com/v1');

    // Toggle disabled
    r = await fetch(`${base}/admin/ai-chat/models/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: mA.id, enabled: '0' })
    });
    assert.equal(r.status, 200);
    assert.equal(queryOne(db, 'SELECT is_enabled FROM ai_models WHERE id = ?', [mA.id]).is_enabled, 0);

    // Add second model and move
    await fetch(`${base}/admin/ai-chat/models/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Model B', model_key: 'deepseek-chat', provider: 'deepseek', max_tokens: 4096, temperature: 0.7 })
    });
    const mB = queryOne(db, "SELECT * FROM ai_models WHERE model_key = 'deepseek-chat' AND user_id IS NULL");
    r = await fetch(`${base}/admin/ai-chat/models/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: mB.id, dir: 'up' })
    });
    assert.equal(r.status, 200);
    const ordered = queryAll(db, 'SELECT id, sort_order FROM ai_models WHERE user_id IS NULL ORDER BY sort_order ASC, id ASC');
    assert.equal(ordered[0].id, mB.id);
  } finally {
    server.close();
  }
});

test('default world book timing persists and propagates to new conversations', async () => {
  const user = { id: userId, username: 'tester', role: 'super_admin', nickname: 'Tester' };
  const { server, base } = await setupServer(adminAiChatRouter, '/admin', user);
  try {
    const r = await fetch(`${base}/admin/ai-chat/world-book-defaults/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        key: '龙族', content: '远古巨龙栖息于北境', position: 'before_char',
        enabled: '1', sticky: '3', cooldown: '2', delay: '1', exclude_recursion: '1'
      })
    });
    const j = await r.json();
    assert.equal(j.success, true);
    const defId = j.data.id;
    const defTiming = rpService.getDefaultWorldBookTimingMap(db).get(defId);
    assert.deepEqual(defTiming, { sticky: 3, cooldown: 2, delay: 1, exclude_recursion: 1 });

    // Create a new conversation and verify timing propagated
    const conv = aiChatService.createConversation(db, user, { title: 'Timing Test' });
    const entry = queryOne(db, "SELECT id FROM ai_world_book WHERE conversation_id = ? AND key = '龙族'", [conv.id]);
    assert.ok(entry);
    const convTiming = rpService.getWorldBookTimingMap(db, conv.id).get(entry.id);
    assert.deepEqual(convTiming, { sticky: 3, cooldown: 2, delay: 1, exclude_recursion: 1 });
  } finally {
    server.close();
  }
});

test('admin stats returns 14-day dailyTrend and quota resets today usage', async () => {
  const user = { id: userId, username: 'tester', role: 'super_admin', nickname: 'Tester' };
  db.run('INSERT OR IGNORE INTO ai_quota (user_id, daily_limit, daily_used, total_limit, total_used) VALUES (?, 50, 9, 1000, 9)', [userId]);
  db.run('INSERT OR IGNORE INTO ai_token_quota (user_id, daily_token_limit, daily_tokens_used, total_token_limit, total_tokens_used) VALUES (?, 50000, 1234, 0, 1234)', [userId]);

  const { server, base } = await setupServer(adminAiChatRouter, '/admin', user);
  try {
    const stRes = await fetch(`${base}/admin/ai-chat/stats`);
    const st = await stRes.json();
    assert.equal(st.success, true);
    assert.equal(Array.isArray(st.data.tokenStats.dailyTrend), true);
    assert.equal(st.data.tokenStats.dailyTrend.length, 14);

    const rstRes = await fetch(`${base}/admin/ai-chat/quota/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, reset_daily_used: '1', reset_daily_tokens: '1' })
    });
    assert.equal(rstRes.status, 200);
    assert.equal(queryOne(db, 'SELECT daily_used FROM ai_quota WHERE user_id = ?', [userId]).daily_used, 0);
    assert.equal(queryOne(db, 'SELECT daily_tokens_used FROM ai_token_quota WHERE user_id = ?', [userId]).daily_tokens_used, 0);
  } finally {
    server.close();
  }
});

test('folders CRUD and cross-conversation search work cleanly', async () => {
  const user = { id: userId, username: 'tester', role: 'super_admin', nickname: 'Tester' };
  const conv = aiChatService.createConversation(db, user, { title: '星际探索' });
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, is_active, status) VALUES (?, 0, 'assistant', '我们在木星轨道发现了神秘信号塔。', 1, 'done')", [conv.id]);

  const folder = rpService.saveConvFolder(db, userId, { name: '科幻剧情', color: '#3b82f6' });
  rpService.assignConvFolder(db, userId, conv.id, folder.id);
  const listed = rpService.listConvFolders(db, userId);
  assert.equal(listed.folders.length >= 1, true);
  assert.equal(listed.map[conv.id], folder.id);

  const { server, base } = await setupServer(aiChatRouter, '/', user);
  try {
    const sRes = await fetch(`${base}/ai-chat/api/search?q=${encodeURIComponent('信号塔')}`);
    const sJson = await sRes.json();
    assert.equal(sJson.success, true);
    assert.equal(sJson.data.length >= 1, true);
    assert.equal(sJson.data[0].conversation_id, conv.id);

    const fRes = await fetch(`${base}/ai-chat/api/folders`);
    const fJson = await fRes.json();
    assert.equal(fJson.success, true);
    assert.equal(Array.isArray(fJson.data.folders), true);
  } finally {
    server.close();
  }

  assert.equal(rpService.deleteConvFolder(db, userId, folder.id), true);
});

test('admin/ai-chat.ejs fixes escaped badge HTML and renders all upgraded IDs', () => {
  const tplPath = path.join(__dirname, '../views/admin/ai-chat.ejs');
  const tpl = fs.readFileSync(tplPath, 'utf8');
  const html = ejs.render(tpl, {
    user: { id: 1, username: 'admin', role: 'super_admin' },
    settings: {},
    aiSettings: {},
    models: [{ id: 1, name: 'Test', model_key: 'gpt-4o', provider: 'openai', is_default: 1, is_enabled: 1, has_key: true }],
    modelsSafe: [{ id: 1, name: 'Test', model_key: 'gpt-4o', provider: 'openai', api_endpoint: 'https://api.openai.com/v1', max_tokens: 4096, temperature: 0.7, is_default: 1, is_enabled: 1, sort_order: 0, has_key: true }],
    roles: [],
    roleCategories: [],
    defaultWorldBook: [],
    docs: [],
    quotaRows: [],
    presets: [],
    promptTemplates: [],
    providers: [],
    isSuperAdmin: true,
    hasEmbeddings: false,
    userPermissions: ['aichat.manage'],
    jsJson: (v) => JSON.stringify(v).replace(/</g, '\\u003c')
  });
  assert.equal(html.includes('&lt;span class=&quot;badge-'), false, 'badge HTML must NOT be escaped');
  assert.equal(html.includes('<span class="badge-key">已配置 Key</span>'), true);
  for (const id of ['tokenTrendChart', 'tokenModelAndUserWrap', 'recentConvsWrap', 'quotaSearch', 'dwb_sticky', 's_ai_rp_default_format']) {
    assert.equal(html.includes(`id="${id}"`), true, `missing DOM id: ${id}`);
  }
});

test('frontend ai-chat.ejs renders Stage B workspace DOM IDs and loads ai-chat-workspace.js', () => {
  const tplPath = path.join(__dirname, '../views/frontend/ai-chat.ejs');
  const tpl = fs.readFileSync(tplPath, 'utf8');
  const html = ejs.render(tpl, {
    user: { id: 1, username: 'admin', nickname: 'Admin', role: 'super_admin', avatar: '' },
    settings: { site_name: 'Test' },
    csrfToken: 'tok',
    canPickPrompt: false,
    canShareLink: false,
    canExport: true,
    canGenerateImage: true,
    prompts: [],
    uiSettings: null,
    jsJson: (v) => JSON.stringify(v).replace(/</g, '\\u003c')
  });
  for (const token of ['acGlobalSearchInput', 'acFolderBar', 'acTtsPlayerBar', 'acRoleWbVisualBtn', 'acRoleMacroPreviewBtn', 'ai-chat-workspace.js', 'acMyAvatarUploadBtn', 'acBgModeSelect', 'acBgUseRoleBtn', 'acBgRolePicker', 'acBgOpacity', 'acBgBlur', 'acImageGenCfgBtn', 'acImageGenConfigModal', 'acImgCfgProvider', 'acImgKeySave', 'ai-chat-layout.js']) {
    assert.equal(html.includes(token), true, `missing token: ${token}`);
  }
  assert.equal(html.includes('id="acLayoutEditBtn"'), false, 'layout edit button should be moved into appearance menu');
  const appearanceJs = fs.readFileSync(path.join(__dirname, '../public/js/ai-appearance.js'), 'utf8');
  assert.ok(appearanceJs.includes('acLayoutEditBtn'), 'ai-appearance.js should embed acLayoutEditBtn');
  assert.ok(appearanceJs.includes('ac-layout-editing-change'), 'ai-appearance.js should sync layout edit state');
});

test('layout prefs and shared chat image generation config/keys APIs work cleanly', async () => {
  const imageGen = require('../server/features/ai-image/services');
  db.run(`INSERT OR IGNORE INTO ai_image_providers (provider_key, name, api_base, default_model, models, enabled, sort_order)
    VALUES ('test_img_p', 'Test Img Provider', 'https://api.example.com/v1', 'flux-1', '["flux-1","flux-2"]', 1, 1)`);

  const user = { id: userId, username: 'tester', role: 'super_admin', nickname: 'Tester' };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.db = db;
    req.session = { user, doubleSubmitToken: 'test-csrf' };
    req.headers['x-csrf-token'] = 'test-csrf';
    res.locals.userPermissions = ['aichat.use', 'imagegen.use'];
    res.locals.settings = {};
    next();
  });
  app.use('/', aiChatRouter);
  const server = http.createServer(app);
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Layout prefs save & read
    const lpSave = await fetch(`${base}/ai-chat/api/layout-prefs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layout: { snap: true, sidebarWidth: 280, widgets: { composer: { mode: 'float', x: 100, y: 500, w: 720, h: 140, opacity: 92 } } } })
    });
    assert.equal(lpSave.status, 200);
    const lpGet = await (await fetch(`${base}/ai-chat/api/layout-prefs`)).json();
    assert.equal(lpGet.success, true);
    assert.equal(lpGet.data.sidebarWidth, 280);
    assert.equal(lpGet.data.widgets.composer.opacity, 92);

    // 2. Shared image key save -> visible in image-gen service (same table as /ai-image)
    const kSave = await fetch(`${base}/ai-chat/api/image/keys/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider_key: 'test_img_p', api_key: 'sk-test-shared-key' })
    });
    assert.equal(kSave.status, 200);
    assert.equal(imageGen.getUserProviderKeys(db, userId).includes('test_img_p'), true);

    // 3. Save image prefs
    const pSave = await fetch(`${base}/ai-chat/api/image/prefs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider_key: 'test_img_p', model: 'flux-2', size: '1280x720', style: 'anime', negative_prompt: 'blurry' })
    });
    assert.equal(pSave.status, 200);

    // 4. GET /ai-chat/api/image/config reflects shared key & saved prefs
    const cfg = await (await fetch(`${base}/ai-chat/api/image/config`)).json();
    assert.equal(cfg.success, true);
    assert.equal(cfg.data.userKeys.includes('test_img_p'), true);
    assert.equal(cfg.data.prefs.provider_key, 'test_img_p');
    assert.equal(cfg.data.prefs.model, 'flux-2');
    assert.equal(cfg.data.prefs.size, '1280x720');
    assert.equal(cfg.data.prefs.style, 'anime');

    // 5. Delete shared key
    const kDel = await fetch(`${base}/ai-chat/api/image/keys/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider_key: 'test_img_p' })
    });
    assert.equal(kDel.status, 200);
    assert.equal(imageGen.getUserProviderKeys(db, userId).includes('test_img_p'), false);
  } finally {
    server.close();
  }
});

test('sanitizeAvatar, visualPrefs persistence, and image upload validation', async () => {
  const characters = require('../server/features/ai-chat/services/characters');
  const longBase64 = 'data:image/png;base64,' + 'A'.repeat(3000);
  assert.equal(characters.sanitizeAvatar(longBase64), longBase64);
  assert.equal(characters.sanitizeAvatar('/uploads/ai-avatars/demo.png'), '/uploads/ai-avatars/demo.png');
  assert.equal(characters.sanitizeAvatar('java' + 'script:alert(1)'), '');

  const user = { id: userId, username: 'tester', role: 'super_admin', nickname: 'Tester' };
  const { server, base } = await setupServer(aiChatRouter, '/', user);
  try {
    // Reject non-image bytes
    const badForm = new FormData();
    badForm.append('file', new Blob(['not an image at all'], { type: 'image/png' }), 'fake.png');
    const badRes = await fetch(`${base}/ai-chat/api/media/upload`, { method: 'POST', body: badForm });
    assert.equal(badRes.status, 400);

    // Accept valid PNG magic bytes
    const pngBuf = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52]);
    const okForm = new FormData();
    okForm.append('file', new Blob([pngBuf], { type: 'image/png' }), 'card.png');
    const okRes = await fetch(`${base}/ai-chat/api/media/upload`, { method: 'POST', body: okForm });
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.success, true);
    assert.equal(okJson.data.url.startsWith('/uploads/ai-avatars/'), true);

    // Save & read visual prefs
    const vpRes = await fetch(`${base}/ai-chat/api/visual-prefs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        user_avatar: okJson.data.url,
        bg_mode: 'custom',
        bg_url: okJson.data.url,
        bg_opacity: 35,
        bg_blur: 6
      })
    });
    assert.equal(vpRes.status, 200);
    const vpJson = await vpRes.json();
    assert.equal(vpJson.data.user_avatar, okJson.data.url);
    assert.equal(vpJson.data.bg_mode, 'custom');
    assert.equal(vpJson.data.bg_opacity, 35);
    assert.equal(vpJson.data.bg_blur, 6);
  } finally {
    server.close();
  }
});
