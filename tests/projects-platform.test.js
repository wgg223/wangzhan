const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ejs = require('ejs');
const { Writable } = require('stream');

const { setUseNativeSql, queryOne, clearStmtCache } = require('../server/core/db/db-helpers');
const { createTables } = require('../server/core/db/db-schema');
const pm = require('../server/features/projects/pm.service');
const ai = require('../server/features/projects/ai-assistant.service');
const devops = require('../server/features/projects/devops.service');
const runtime = require('../server/features/projects/runtime.service');
const automation = require('../server/features/projects/automation.service');

async function createTestDb() {
  clearStmtCache();
  let db;
  let close = () => {};
  try {
    const Database = require('better-sqlite3');
    const raw = new Database(':memory:');
    raw.pragma('foreign_keys = ON');
    setUseNativeSql(true);
    raw.run = (sql, params = []) => {
      const info = raw.prepare(sql).run(params);
      return { lastInsertRowid: Number(info.lastInsertRowid), changes: info.changes };
    };
    db = raw;
    close = () => {
      clearStmtCache();
      raw.close();
    };
  } catch (e) {
    const initSqlJs = require('sql.js');
    const SQL = await initSqlJs();
    const raw = new SQL.Database();
    setUseNativeSql(false);
    const origRun = raw.run.bind(raw);
    raw.run = (sql, params = []) => {
      origRun(sql, params);
      const stmt = raw.prepare('SELECT last_insert_rowid() AS id, changes() AS n');
      let lastInsertRowid = 0;
      let changes = 0;
      if (stmt.step()) {
        const v = stmt.get();
        lastInsertRowid = v[0];
        changes = v[1];
      }
      stmt.free();
      return { lastInsertRowid, changes };
    };
    db = raw;
    close = () => raw.close();
  }

  createTables(db);

  // Seed test users
  db.run(
    "INSERT INTO users (id, username, email, password, nickname, role) VALUES (1, 'owner_u', 'owner@example.com', 'hash', 'Owner', 'user')"
  );
  db.run(
    "INSERT INTO users (id, username, email, password, nickname, role) VALUES (2, 'member_u', 'member@example.com', 'hash', 'Member', 'user')"
  );
  db.run(
    "INSERT INTO users (id, username, email, password, nickname, role) VALUES (3, 'outsider_u', 'out@example.com', 'hash', 'Outsider', 'user')"
  );
  db.run(
    "INSERT INTO users (id, username, email, password, nickname, role) VALUES (4, 'admin_u', 'admin@example.com', 'hash', 'SuperAdmin', 'super_admin')"
  );

  // Seed a system project row for snapshot test
  db.run(
    "INSERT INTO projects (id, name, description, tables, icon) VALUES ('demo_sys', '演示系统模块', 'test', '[\"projects\"]', '🧩')"
  );

  return { db, close };
}

function makeMockRes() {
  const chunks = [];
  let statusCode = 200;
  const headers = {};
  const writable = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.from(chunk));
      cb();
    }
  });
  writable.setHeader = (k, v) => { headers[k.toLowerCase()] = v; };
  writable.status = code => { statusCode = code; return writable; };
  writable.send = body => { chunks.push(Buffer.from(String(body))); writable.end(); return writable; };
  writable.getStatus = () => statusCode;
  writable.getHeaders = () => headers;
  writable.getBody = () => Buffer.concat(chunks).toString('utf8');
  return writable;
}

test('PM project CRUD, RBAC levels, tasks, batch ops, checklist automation, DFS cycles, mentions, burndown, exports', async () => {
  const { db, close } = await createTestDb();
  try {
    const owner = { id: 1, username: 'owner_u', role: 'user' };
    const member = { id: 2, username: 'member_u', role: 'user' };
    const outsider = { id: 3, username: 'outsider_u', role: 'user' };
    const superAdmin = { id: 4, username: 'admin_u', role: 'super_admin' };

    const proj = pm.createProject(db, owner, {
      name: '下一代协作项目',
      project_key: 'NEXT',
      description: '验证双模项目管理核心引擎',
      visibility: 'private'
    });
    assert.equal(proj.project_key, 'NEXT');

    const bundle = pm.getWorkspaceBundle(db, proj.id, owner);
    assert.equal(bundle.columns.length, 5, 'Should seed 5 default columns');
    assert.ok(bundle.rules.length >= 1, 'Should seed default automation rule');
    assert.ok(queryOne(db, 'SELECT * FROM pm_runtime_configs WHERE project_id = ?', [proj.id]), 'Should seed runtime config');

    // RBAC checks
    assert.equal(pm.canProjectRole(db, proj.id, owner, 'owner'), true);
    assert.equal(pm.canProjectRole(db, proj.id, outsider, 'viewer'), false);
    assert.equal(pm.canProjectRole(db, proj.id, superAdmin, 'owner'), true);

    db.run("INSERT INTO pm_members (project_id, user_id, role) VALUES (?, ?, 'member')", [proj.id, member.id]);
    assert.equal(pm.canProjectRole(db, proj.id, member, 'member'), true);
    assert.equal(pm.canProjectRole(db, proj.id, member, 'maintainer'), false);

    // Task creation & issue key sequence
    const todoCol = bundle.columns.find(c => c.category === 'todo');
    const doneCol = bundle.columns.find(c => c.category === 'done');
    const t1 = pm.createTask(db, proj.id, owner, {
      title: '任务 A',
      column_id: todoCol.id,
      priority: 'P1',
      estimate_hours: 4,
      assignee_ids: [member.id],
      checklist: [{ text: '步骤1', done: false }, { text: '步骤2', done: false }]
    });
    const t2 = pm.createTask(db, proj.id, owner, {
      title: '任务 B',
      column_id: todoCol.id,
      priority: 'P2',
      estimate_hours: 6,
      due_date: new Date().toISOString().slice(0, 10)
    });
    assert.equal(t1.issue_key, 'NEXT-1');
    assert.equal(t2.issue_key, 'NEXT-2');

    // Checklist 100% completion triggers automation moving t1 -> done column
    const updatedT1 = pm.updateTask(db, proj.id, t1.id, member, {
      checklist: [{ text: '步骤1', done: true }, { text: '步骤2', done: true }]
    });
    assert.equal(updatedT1.column_id, doneCol.id, 'Automation should auto-move task when all checklist items are done');
    assert.ok(updatedT1.completed_at, 'Auto-moved done task should have completed_at');

    // DFS cycle detection
    pm.addTaskDependency(db, proj.id, t2.id, t1.id, owner); // t2 depends on t1
    assert.equal(pm.hasDependencyCycle(db, proj.id, t1.id, t2.id), true);
    assert.throws(() => pm.addTaskDependency(db, proj.id, t1.id, t2.id, owner), /循环依赖/);
    assert.throws(() => pm.addTaskDependency(db, proj.id, t1.id, t1.id, owner), /循环依赖/);

    // @mention comment creates notification
    const cmt = pm.addTaskComment(db, proj.id, t2.id, owner, '请 @member_u 跟进一下');
    assert.ok(cmt && cmt.id);
    const notif = queryOne(db, "SELECT * FROM notifications WHERE user_id = ? AND type = 'project_mention'", [member.id]);
    assert.ok(notif, 'Expected @mention notification for member_u');

    // Due task sweep (t2 due today, assigned to owner indirectly via project owner)
    const sweepRes = automation.sweepDueTasks(db);
    assert.ok(sweepRes.notified >= 1, 'sweepDueTasks should notify due task');

    // Batch update
    const batchRes = pm.batchUpdateTasks(db, proj.id, owner, { task_ids: [t2.id], action: 'set_priority', priority: 'P0' });
    assert.equal(batchRes.affected, 1);
    assert.equal(queryOne(db, 'SELECT priority FROM pm_tasks WHERE id = ?', [t2.id]).priority, 'P0');

    // Burndown series
    const burndown = pm.getBurndownData(db, proj.id);
    assert.equal(burndown.totalPoints, 10);
    assert.ok(Array.isArray(burndown.series) && burndown.series.length >= 2);

    // Exports
    const jsonExp = pm.exportProject(db, proj.id, owner, 'json');
    assert.equal(JSON.parse(jsonExp.body).project.project_key, 'NEXT');
    const csvExp = pm.exportProject(db, proj.id, owner, 'csv');
    assert.ok(csvExp.body.includes('NEXT-1') && csvExp.body.includes('NEXT-2'));
    const mdExp = pm.exportProject(db, proj.id, owner, 'markdown');
    assert.ok(mdExp.body.includes('# 🚀 下一代协作项目'));

    // Public share + standalone EJS render (must omit secrets/emails)
    const shareRes = pm.toggleProjectShare(db, proj.id, owner, true);
    assert.equal(shareRes.share_enabled, true);
    assert.ok(shareRes.share_token.startsWith('pm_'));
    const pubData = pm.getPublicSharedProject(db, shareRes.share_token);
    assert.ok(pubData);
    assert.equal(pubData.project.webhook_secret, undefined);
    assert.equal(pubData.project.ai_config_json, undefined);

    const shareTpl = path.resolve(__dirname, '../views/share/project.ejs');
    const html = await ejs.renderFile(shareTpl, { data: pubData, siteTitle: 'this web' });
    assert.ok(html.includes('NEXT-1') && html.includes('下一代协作项目'));
  } finally {
    close();
  }
});

test('Project AI config encrypts key, masks output, and heuristic fallbacks work offline', async () => {
  const { db, close } = await createTestDb();
  try {
    const owner = { id: 1, username: 'owner_u', role: 'user' };
    const proj = pm.createProject(db, owner, { name: 'AI Test Project', project_key: 'AITEST' });
    const rawKey = 'sk-super-secret-project-key-123456';
    const saved = ai.saveProjectAiConfig(db, proj.id, {
      mode: 'custom',
      apiBase: 'https://example.invalid/v1',
      model: 'mock-model',
      apiKey: rawKey,
      temperature: 0.3
    });
    assert.equal(saved.hasKey, true);
    assert.equal(JSON.stringify(saved).includes(rawKey), false, 'Masked config must never expose plaintext key');

    const dbRow = queryOne(db, 'SELECT * FROM pm_projects WHERE id = ?', [proj.id]);
    assert.equal(dbRow.ai_config_json.includes(rawKey), false, 'Stored DB JSON must encrypt apiKey');

    // Point apiBase to invalid domain? No, test heuristic directly by clearing key so no network call is attempted
    ai.saveProjectAiConfig(db, proj.id, { mode: 'site_model', clearKey: true });
    const unconfiguredRow = queryOne(db, 'SELECT * FROM pm_projects WHERE id = ?', [proj.id]);
    assert.equal(ai.getSanitizedAiConfig(unconfiguredRow).hasKey, false);

    const dec = await ai.decomposeRequirement(db, unconfiguredRow, '完成登录鉴权；实现看板拖拽；补全自动化测试');
    assert.equal(dec.source, 'heuristic');
    assert.ok(Array.isArray(dec.tasks) && dec.tasks.length >= 3);

    pm.createTask(db, proj.id, owner, {
      title: '逾期阻塞任务',
      priority: 'P0',
      due_date: '2020-01-01',
      estimate_hours: 12
    });
    const risks = ai.analyzeRisks(db, unconfiguredRow);
    assert.ok(risks.score < 100 && risks.risks.length >= 1);

    const sched = ai.suggestSchedule(db, unconfiguredRow);
    assert.ok(Array.isArray(sched.plan) && sched.plan.length >= 1);

    const report = await ai.generateWeeklyReport(db, unconfiguredRow, 7);
    assert.equal(report.source, 'template');
    assert.ok(report.markdown.includes('AI Test Project'));
  } finally {
    close();
  }
});

test('DevOps env vars encryption, webhook HMAC verification, and module snapshot backup/restore', async () => {
  const { db, close } = await createTestDb();
  let snapFile = '';
  try {
    const owner = { id: 1, username: 'owner_u', role: 'user' };
    const proj = pm.createProject(db, owner, { name: 'DevOps Proj', project_key: 'OPS' });

    // Encrypted env vars round-trip
    const setRes = devops.setEnvVar(db, proj.id, 'db_token', 's3cr3t-value-xyz', 'prod', owner.id);
    assert.equal(setRes.env_key, 'DB_TOKEN');
    assert.equal(setRes.value_masked, '••••••••');

    const rawRow = queryOne(db, 'SELECT env_value_enc FROM pm_env_vars WHERE project_id = ?', [proj.id]);
    assert.equal(rawRow.env_value_enc.includes('s3cr3t-value-xyz'), false, 'Env value must be encrypted at rest');

    const list = devops.listEnvVars(db, proj.id, 'prod');
    assert.equal(list.length, 1);
    assert.equal(list[0].env_value_enc, undefined);

    const map = devops.getDecryptedEnvMap(db, proj.id, 'prod');
    assert.equal(map.DB_TOKEN, 's3cr3t-value-xyz');

    const envId = list[0].id;
    devops.deleteEnvVar(db, proj.id, envId);
    assert.equal(devops.listEnvVars(db, proj.id, 'prod').length, 0);

    // Webhook HMAC-SHA256 verification
    const secret = 'whsec_test_98765';
    const bodyBuf = Buffer.from(JSON.stringify({ ref: 'refs/heads/main' }));
    const goodSig = 'sha256=' + crypto.createHmac('sha256', secret).update(bodyBuf).digest('hex');
    const badSig = 'sha256=' + '0'.repeat(64);
    assert.equal(devops.verifyGithubWebhookSignature(secret, bodyBuf, goodSig), true);
    assert.equal(devops.verifyGithubWebhookSignature(secret, bodyBuf, badSig), false);
    assert.equal(devops.verifyGithubWebhookSignature(secret, bodyBuf, 'invalid'), false);

    // Module snapshot backup & restore
    const snap = devops.createModuleSnapshot(db, 'demo_sys', ['projects'], '单元测试快照', owner);
    assert.ok(snap && snap.id);
    snapFile = path.join(devops.SNAPSHOT_DIR, snap.snapshot_path);
    assert.ok(fs.existsSync(snapFile));

    db.run("DELETE FROM projects WHERE id = 'demo_sys'");
    assert.equal(queryOne(db, "SELECT id FROM projects WHERE id = 'demo_sys'"), null);

    const restoreRes = devops.restoreModuleSnapshot(db, snap.id);
    assert.equal(restoreRes.ok, true);
    assert.equal(queryOne(db, "SELECT name FROM projects WHERE id = 'demo_sys'").name, '演示系统模块');
  } finally {
    if (snapFile && fs.existsSync(snapFile)) {
      try { fs.unlinkSync(snapFile); } catch (e) { /* ignore */ }
    }
    close();
  }
});

test('Runtime validateControlledCommand, detectProjectRuntime, and static preview path traversal defense', async () => {
  // Command validation — must accept normal commands containing r/n (regression test for FORBIDDEN_CMD_RE!)
  assert.equal(runtime.validateControlledCommand('node server.js').ok, true);
  assert.equal(runtime.validateControlledCommand('npm start').ok, true);
  assert.equal(runtime.validateControlledCommand('npx serve dist -l 4100').ok, true);
  assert.equal(runtime.validateControlledCommand('node a.js; rm -rf /').ok, false);
  assert.equal(runtime.validateControlledCommand('node a.js && whoami').ok, false);
  assert.equal(runtime.validateControlledCommand('node a.js | cat').ok, false);
  assert.equal(runtime.validateControlledCommand('bash -c id').ok, false);
  assert.equal(runtime.validateControlledCommand('node a.js\necho hi').ok, false);

  // Runtime detection on temp dirs
  const tmpStatic = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-rt-static-'));
  const tmpNode = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-rt-node-'));
  const fakeKey = 'TESTRT_' + Date.now();
  const fakeProjectDir = runtime.getProjectDir(fakeKey);
  try {
    fs.mkdirSync(path.join(tmpStatic, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(tmpStatic, 'dist', 'index.html'), '<h1>Static App</h1>');
    const detStatic = runtime.detectProjectRuntime(tmpStatic);
    assert.equal(detStatic.type, 'static');
    assert.equal(detStatic.staticDir, 'dist');

    fs.writeFileSync(path.join(tmpNode, 'package.json'), JSON.stringify({ scripts: { start: 'node server.js' } }));
    const detNode = runtime.detectProjectRuntime(tmpNode);
    assert.equal(detNode.type, 'node');
    assert.equal(detNode.entry, 'npm start');

    // Static preview + path traversal rejection
    fs.mkdirSync(fakeProjectDir, { recursive: true });
    fs.writeFileSync(path.join(fakeProjectDir, 'index.html'), '<h1>Hello Preview</h1>');

    const okRes = makeMockRes();
    await new Promise(resolve => {
      okRes.on('finish', resolve);
      runtime.handleAppPreviewRequest({ params: [''] }, okRes, { project_key: fakeKey, name: 'Test' }, { runtime_type: 'static', static_dir: '.' });
    });
    assert.equal(okRes.getStatus(), 200);
    assert.ok(okRes.getBody().includes('Hello Preview'));

    const badRes = makeMockRes();
    runtime.handleAppPreviewRequest(
      { params: ['../../package.json'] },
      badRes,
      { project_key: fakeKey, name: 'Test' },
      { runtime_type: 'static', static_dir: '.' }
    );
    assert.equal(badRes.getStatus(), 403);
  } finally {
    fs.rmSync(tmpStatic, { recursive: true, force: true });
    fs.rmSync(tmpNode, { recursive: true, force: true });
    fs.rmSync(fakeProjectDir, { recursive: true, force: true });
  }
});

test('Admin reset modals avoid opacity-0/disabled/confirm traps, hoist to body, hydrate server data, include CSRF, and compile cleanly', async () => {
  const resetTpl = path.resolve(__dirname, '../views/admin/reset.ejs');
  const projectsTpl = path.resolve(__dirname, '../views/admin/projects.ejs');
  const factoryTpl = path.resolve(__dirname, '../views/admin/reset-factory.ejs');
  const resetSrc = fs.readFileSync(resetTpl, 'utf8');
  const projectsSrc = fs.readFileSync(projectsTpl, 'utf8');
  const factorySrc = fs.readFileSync(factoryTpl, 'utf8');
  const projectsRouteSrc = fs.readFileSync(path.resolve(__dirname, '../server/features/admin/routes/projects.js'), 'utf8');
  const { DEPENDENT_TABLES } = require('../server/core/infra/constants');

  for (const [name, src] of [['reset.ejs', resetSrc], ['projects.ejs', projectsSrc]]) {
    const overlayMatch = src.match(/\.modal-overlay\s*\{([^}]*)\}/);
    assert.ok(overlayMatch, `${name} should define .modal-overlay`);
    assert.equal(/opacity\s*:\s*0\b/.test(overlayMatch[1]), false, `${name} .modal-overlay must not default to opacity: 0`);
    assert.ok(src.includes('x-csrf-token'), `${name} should send x-csrf-token`);
    assert.ok(src.includes('document.body.appendChild'), `${name} should hoist modals to document.body`);
    assert.ok(src.includes('jsJson('), `${name} should hydrate server-side project data via jsJson`);
    assert.equal(/window\.confirm\(|\bconfirm\(/.test(src.replace(/function\s+deployProject[\s\S]*$/m, '')), false,
      `${name} reset flows should not rely on blocking confirm()`);
    ejs.compile(src, { filename: name });
  }
  ejs.compile(factorySrc, { filename: 'reset-factory.ejs' });
  assert.equal(/id="(?:project-reset-btn|selective-reset-btn|pr-confirm-btn|sr-confirm-btn|reset-btn)"[^>]*\bdisabled\b/.test(resetSrc), false,
    'reset.ejs must not put static disabled trap on reset buttons');
  assert.equal(/id="reset-confirm-btn"[^>]*\bdisabled\b/.test(projectsSrc), false,
    'projects.ejs must not put static disabled trap on reset confirm button');
  assert.equal(/id="reset-btn"[^>]*\bdisabled\b/.test(factorySrc), false,
    'reset-factory.ejs must not put static disabled trap on factory reset button');
  assert.ok(factorySrc.includes('document.body.appendChild') && factorySrc.includes('factory-reset-status'));
  assert.equal(/\bconfirm\(/.test(factorySrc), false, 'reset-factory.ejs should use inline two-step confirmation');

  assert.ok(projectsSrc.includes("'/admin/projects/api/' + encodeURIComponent(currentResetProjectId) + '/reset'"));
  assert.ok(projectsSrc.includes('getCsrfTokenSafe()'));
  assert.ok(projectsSrc.includes('openSnapshotModal') && projectsSrc.includes('restoreModuleSnapshotUI'));
  assert.ok(resetSrc.includes('loadProjectsForSelect(resetProjectId)'));
  assert.ok(resetSrc.includes("classList.add('active')"));
  assert.ok(projectsSrc.includes("classList.add('active')"));
  assert.ok(projectsRouteSrc.includes('failedTables'), 'admin projects reset API should report failedTables');

  for (const child of ['ai_messages', 'image_favorites', 'pm_tasks', 'pm_task_comments', 'spreadsheet_versions']) {
    assert.ok(DEPENDENT_TABLES.includes(child), `DEPENDENT_TABLES missing child table: ${child}`);
  }
});

test('AI image share-link uses /ai-canvas/api/share-link and json.url; package.json has no broken scripts', () => {
  const aiImageSrc = fs.readFileSync(path.resolve(__dirname, '../public/js/ai-image.js'), 'utf8');
  assert.equal(aiImageSrc.includes('/image-share/api/share-link'), false,
    'ai-image.js must not call nonexistent /image-share/api/share-link');
  assert.ok(aiImageSrc.includes("'/ai-canvas/api/share-link'"), 'ai-image.js should call /ai-canvas/api/share-link');
  assert.ok(aiImageSrc.includes('json.url'), 'ai-image.js should read json.url from share-link response');

  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
  const scriptsStr = JSON.stringify(pkg.scripts || {});
  assert.equal(scriptsStr.includes('build-univer.mjs'), false, 'broken build:univer script should be removed');
  assert.equal(scriptsStr.includes('security-config.json'), false, 'broken security:check script should be removed');
  assert.ok(pkg.scripts && pkg.scripts.test, 'package.json should configure npm test');
});

test('PM project completion, admin showcase approval, homepage display, reopen, and deletion cascade', async () => {
  const { db, close } = await createTestDb();
  try {
    const owner = { id: 1, username: 'owner_u', role: 'user' };
    const admin = { id: 4, username: 'admin_u', role: 'super_admin' };

    // URL validation
    assert.equal(pm.validateDemoUrl('https://example.com/demo'), 'https://example.com/demo');
    assert.equal(pm.validateDemoUrl('http://127.0.0.1:4100/app'), 'http://127.0.0.1:4100/app');
    assert.equal(pm.validateDemoUrl('/projects/app/DEMO/'), '/projects/app/DEMO/');
    const xssUrl = 'java' + 'script:alert(1)';
    assert.equal(pm.validateDemoUrl(xssUrl), '');
    assert.equal(pm.validateDemoUrl('data:text/html,<h1>x</h1>'), '');
    assert.equal(pm.validateDemoUrl('//evil.com/x'), '');

    const proj = pm.createProject(db, owner, {
      name: '可完工展示项目',
      project_key: 'SHOW1',
      description: '用于验证首页展示审批流程'
    });
    pm.createTask(db, proj.id, owner, { title: '收尾任务', priority: 'P1' });

    // Submit completion with invalid URL rejected
    assert.throws(() => pm.completeProjectAndSubmitShowcase(db, proj.id, owner, {
      demo_url: xssUrl
    }), /体验地址/);

    // Submit valid completion -> pending, NOT visible on homepage yet, notifies super_admin
    const completed = pm.completeProjectAndSubmitShowcase(db, proj.id, owner, {
      showcase_title: '可体验的 Demo 项目',
      showcase_summary: '点击直达在线体验',
      demo_url: '/projects/app/SHOW1/'
    });
    assert.equal(completed.status, 'completed');
    assert.equal(completed.showcase.approval_status, 'pending');
    assert.equal(pm.listApprovedShowcases(db).length, 0, 'Pending project must not appear on homepage before approval');
    const adminNotif = queryOne(db, "SELECT * FROM notifications WHERE user_id = 4 AND type = 'project_showcase'");
    assert.ok(adminNotif, 'Expected notification to super_admin on completion submit');

    // Admin approves -> visible on homepage & auto-enables preview_public for /projects/app/
    const approved = pm.reviewProjectShowcase(db, proj.id, admin, { action: 'approve', review_note: '准予上线' });
    assert.equal(approved.showcase.approval_status, 'approved');
    assert.equal(queryOne(db, 'SELECT preview_public FROM pm_runtime_configs WHERE project_id = ?', [proj.id]).preview_public, 1);
    const list = pm.listApprovedShowcases(db);
    assert.equal(list.length, 1);
    assert.equal(list[0].showcase_title, '可体验的 Demo 项目');

    const ownerNotif = queryOne(db, "SELECT * FROM notifications WHERE user_id = 1 AND type = 'project_showcase'");
    assert.ok(ownerNotif, 'Expected approval notification to project owner');

    // Render homepage views/frontend/index.ejs and verify inside 网站页面 section
    const indexHtml = await ejs.renderFile(path.resolve(__dirname, '../views/frontend/index.ejs'), {
      settings: { site_name: 'this web', site_description: 'test' },
      articles: [],
      pages: [],
      showcaseProjects: list
    });
    assert.ok(indexHtml.includes('可体验的 Demo 项目'));
    assert.ok(indexHtml.includes('/projects/app/SHOW1/'));
    assert.ok(indexHtml.includes('homeShowcaseSearch'));

    // Reject/offline removes from homepage
    pm.reviewProjectShowcase(db, proj.id, admin, { action: 'offline', review_note: '维护下架' });
    assert.equal(pm.listApprovedShowcases(db).length, 0);

    // Reopen clears showcase & sets status back to active
    const reopened = pm.reopenProject(db, proj.id, owner);
    assert.equal(reopened.status, 'active');
    assert.equal(reopened.showcase, null);

    // Delete cascades cleanly
    pm.completeProjectAndSubmitShowcase(db, proj.id, owner, { demo_url: 'https://example.com/live' });
    const delRes = pm.deleteProject(db, proj.id, owner);
    assert.equal(delRes.deleted, true);
    assert.equal(queryOne(db, 'SELECT id FROM pm_projects WHERE id = ?', [proj.id]), null);
    assert.equal(queryOne(db, 'SELECT id FROM pm_project_showcases WHERE project_id = ?', [proj.id]), null);
    assert.equal(queryOne(db, 'SELECT id FROM pm_tasks WHERE project_id = ?', [proj.id]), null);
  } finally {
    close();
  }
});

test('System module runtime entry URL, access levels (public/login/admin), static preview traversal guard, and homepage showcase', async () => {
  const sysRuntime = require('../server/features/projects/sys-runtime.service');
  const { db, close } = await createTestDb();
  const fakeId = 'sysdemo_' + Date.now();
  const fakeDir = sysRuntime.getSysProjectDir(fakeId);
  try {
    // Entry URL validation
    assert.equal(sysRuntime.validateEntryUrl(''), '');
    assert.equal(sysRuntime.validateEntryUrl('/custom/path'), '/custom/path');
    assert.equal(sysRuntime.validateEntryUrl('https://example.com/app'), 'https://example.com/app');
    assert.equal(sysRuntime.validateEntryUrl('java' + 'script:alert(1)'), null);
    assert.equal(sysRuntime.validateEntryUrl('//evil.com'), null);
    assert.equal(sysRuntime.validateEntryUrl('data:text/html,hi'), null);

    // Resolution priority: custom > github/deployed > builtin
    assert.equal(sysRuntime.resolveSysProjectEntryUrl({ id: 'blog', github_url: '' }, { entry_url: '' }), '/articles');
    assert.equal(sysRuntime.resolveSysProjectEntryUrl({ id: 'blog', github_url: '' }, { entry_url: '/custom-blog' }), '/custom-blog');
    assert.equal(sysRuntime.resolveSysProjectEntryUrl({ id: 'mytool', github_url: 'https://github.com/a/b' }, { entry_url: '' }), '/projects/sys/mytool/');

    // Save config + listHomeSystemProjects
    db.run(
      "INSERT INTO projects (id, name, description, tables, icon, github_url, is_active) VALUES (?, '演示系统工具', '在线静态工具', '[]', '🛠️', 'https://github.com/a/b', 1)",
      [fakeId]
    );
    const savedCfg = sysRuntime.saveSysConfig(db, fakeId, {
      runtime_type: 'static',
      build_preset: 'none',
      access_level: 'public',
      show_on_home: true,
      auto_start: true
    });
    assert.equal(savedCfg.show_on_home, 1);
    assert.equal(savedCfg.access_level, 'public');

    const homeList = sysRuntime.listHomeSystemProjects(db);
    assert.ok(homeList.some(p => p.project_key === fakeId && p.demo_url === `/projects/sys/${fakeId}/`));

    // Render homepage with system module showcase
    const idxHtml = await ejs.renderFile(path.resolve(__dirname, '../views/frontend/index.ejs'), {
      settings: { site_name: 'this web', site_description: 'desc' },
      articles: [],
      pages: [],
      showcaseProjects: homeList
    });
    assert.ok(idxHtml.includes('演示系统工具') && idxHtml.includes(`/projects/sys/${fakeId}/`));

    // Static serving + path traversal + access level enforcement
    fs.mkdirSync(fakeDir, { recursive: true });
    fs.writeFileSync(path.join(fakeDir, 'index.html'), '<h1>Sys Demo App</h1>');
    const proj = { id: fakeId, name: '演示系统工具' };

    // 1) public allows guest
    const pubRes = makeMockRes();
    await new Promise(resolve => {
      pubRes.on('finish', resolve);
      sysRuntime.handleSysProjectRequest({ params: [''], session: {} }, pubRes, proj, { runtime_type: 'static', access_level: 'public' });
    });
    assert.equal(pubRes.getStatus(), 200);
    assert.ok(pubRes.getBody().includes('Sys Demo App'));

    // 2) path traversal rejected with 403
    const travRes = makeMockRes();
    sysRuntime.handleSysProjectRequest({ params: ['../../package.json'], session: {} }, travRes, proj, { runtime_type: 'static', access_level: 'public' });
    assert.equal(travRes.getStatus(), 403);

    // 3) login redirects guest to /auth/frontend/login
    let redirectedTo = '';
    const loginRes = { redirect: url => { redirectedTo = url; } };
    sysRuntime.handleSysProjectRequest({ params: [''], session: {} }, loginRes, proj, { runtime_type: 'static', access_level: 'login' });
    assert.equal(redirectedTo, '/auth/frontend/login');

    // 4) admin rejects normal user with 403
    const denyRes = makeMockRes();
    denyRes.type = () => denyRes;
    sysRuntime.handleSysProjectRequest({ params: [''], session: { user: { id: 2, role: 'user' } } }, denyRes, proj, { runtime_type: 'static', access_level: 'admin' });
    assert.equal(denyRes.getStatus(), 403);

    // 5) admin allows super_admin
    const allowRes = makeMockRes();
    await new Promise(resolve => {
      allowRes.on('finish', resolve);
      sysRuntime.handleSysProjectRequest({ params: [''], session: { user: { id: 4, role: 'super_admin' } } }, allowRes, proj, { runtime_type: 'static', access_level: 'admin' });
    });
    assert.equal(allowRes.getStatus(), 200);
    assert.ok(allowRes.getBody().includes('Sys Demo App'));
  } finally {
    fs.rmSync(fakeDir, { recursive: true, force: true });
    close();
  }
});
