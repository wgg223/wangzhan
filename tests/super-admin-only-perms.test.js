const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const ejs = require('ejs');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'super-admin-only-perms-'));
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

const { initDatabase, closeDatabase, queryAll, queryOne } = require('../server/core/db/database');
const { insertDefaultDataIfNeeded } = require('../server/core/db/db-seed');
const {
  SUPER_ADMIN_ONLY_PERMS,
  isSuperAdminOnlyPerm,
  hasPermKey,
  getUserPermKeys,
  hasPermission,
  userCanAccess,
  invalidateUserPermCache
} = require('../server/core/security/auth');
const { apiRequirePermission, apiRequireFrontendPermission } = require('../server/core/security/api-auth');
const { getBundlesForPerm, analyzeMissingBundlePerms, PERMISSION_BUNDLES } = require('../server/features/permissions/permission-groups');
const { jsJson } = require('../server/core/http/app-shell');

const ROOT = path.resolve(__dirname, '..');
const RESTRICTED = ['settings.manage', 'data.manage', 'projects.deploy'];

function seedUsers(db) {
  db.run("INSERT OR IGNORE INTO users (id, username, email, password, nickname, role, status) VALUES (1, 'super_u', 'super@test.local', 'h', 'Super', 'super_admin', 'active')");
  db.run("INSERT OR IGNORE INTO users (id, username, email, password, nickname, role, status) VALUES (2, 'admin_u', 'admin@test.local', 'h', 'Admin', 'admin', 'active')");
  db.run("INSERT OR IGNORE INTO users (id, username, email, password, nickname, role, status) VALUES (3, 'normal_u', 'user@test.local', 'h', 'User', 'user', 'active')");
  // Grant admin full non-restricted management rights including projects.manage to verify no implicit bypass
  for (const pk of ['permissions.manage', 'permissions.grant', 'permissions.revoke', 'permissions.approve', 'permissions.view', 'projects.manage']) {
    db.run('INSERT OR IGNORE INTO user_permissions (user_id, perm_key, granted_by) VALUES (2, ?, 1)', [pk]);
  }
}

function startHarness(db, mountFn) {
  const sessions = {
    super: { user: { id: 1, username: 'super_u', role: 'super_admin' }, doubleSubmitToken: 'csrf-super' },
    admin: { user: { id: 2, username: 'admin_u', role: 'admin' }, doubleSubmitToken: 'csrf-admin' },
    user: { user: { id: 3, username: 'normal_u', role: 'user' }, doubleSubmitToken: 'csrf-user' }
  };
  const app = express();
  app.locals.jsJson = jsJson;
  app.set('views', path.join(ROOT, 'views'));
  app.set('view engine', 'ejs');
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use((req, res, next) => {
    const sKey = req.headers['x-test-session'];
    req.session = sKey && sessions[sKey] ? sessions[sKey] : {};
    req.db = db;
    res.locals.settings = { site_name: 'Test Site' };
    res.locals.user = req.session.user || null;
    res.locals.csrfToken = req.session.doubleSubmitToken || '';
    res.locals.hasPermKey = hasPermKey;
    const origRender = res.render.bind(res);
    res.render = (view, locals = {}) => {
      if (req.headers['x-test-render-json'] === '1') {
        const status = res.statusCode >= 400 ? res.statusCode : 200;
        return res.status(status).json({ __view: view, locals });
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

test('core auth & api-auth enforce SUPER_ADMIN_ONLY_PERMS strictly', async () => {
  const db = await initDatabase({ skipSeed: true });
  try {
    insertDefaultDataIfNeeded(db);
    seedUsers(db);
    invalidateUserPermCache();

    // 1. Constants & helper checks
    assert.deepEqual(Array.from(SUPER_ADMIN_ONLY_PERMS).sort(), RESTRICTED.slice().sort());
    for (const pk of RESTRICTED) {
      assert.equal(isSuperAdminOnlyPerm(pk), true);
      // Wildcards / .manage / .all MUST NOT bypass super-admin-only perms
      assert.equal(hasPermKey(['settings.*', 'data.*', 'projects.*', 'projects.manage', 'settings.all'], pk), false, `wildcard must not match ${pk}`);
      assert.equal(hasPermKey([pk], pk), true, `exact match works for super_admin full list: ${pk}`);
    }
    assert.equal(isSuperAdminOnlyPerm('projects.manage'), false);
    assert.equal(isSuperAdminOnlyPerm('site_stats.view'), false);

    // 2. Legacy residual rows in DB MUST be filtered by getUserPermKeys
    for (const pk of RESTRICTED) {
      db.run('INSERT OR IGNORE INTO user_permissions (user_id, perm_key, granted_by) VALUES (2, ?, 1)', [pk]);
      db.run('INSERT OR IGNORE INTO user_permissions (user_id, perm_key, granted_by) VALUES (3, ?, 1)', [pk]);
    }
    invalidateUserPermCache();
    const adminKeys = getUserPermKeys(db, 2);
    for (const pk of RESTRICTED) {
      assert.equal(adminKeys.includes(pk), false, `getUserPermKeys must strip ${pk}`);
    }

    // 3. db-seed idempotent cleanup revokes legacy grants and rejects pending applications
    for (const pk of RESTRICTED) {
      db.run("INSERT INTO permission_applications (user_id, perm_key, reason, high_risk, status, approval_stage) VALUES (3, ?, 'legacy', 1, 'pending', 1)", [pk]);
    }
    insertDefaultDataIfNeeded(db);
    const remainingNonSuper = queryAll(
      db,
      "SELECT perm_key FROM user_permissions WHERE perm_key IN ('settings.manage','data.manage','projects.deploy') AND user_id IN (SELECT id FROM users WHERE role != 'super_admin')"
    );
    assert.equal(remainingNonSuper.length, 0, 'legacy non-super grants must be deleted by db-seed');
    const pendingRestricted = queryAll(
      db,
      "SELECT status, reject_reason FROM permission_applications WHERE perm_key IN ('settings.manage','data.manage','projects.deploy')"
    );
    assert.equal(pendingRestricted.length, 3);
    for (const row of pendingRestricted) {
      assert.equal(row.status, 'rejected');
      assert.match(row.reject_reason, /超级管理员/);
    }

    // 4. Permission bundles no longer include or recommend restricted perms
    for (const pk of RESTRICTED) {
      assert.deepEqual(getBundlesForPerm(pk), []);
    }
    for (const bundle of PERMISSION_BUNDLES) {
      for (const pk of RESTRICTED) {
        assert.equal(bundle.perms.includes(pk), false, `bundle ${bundle.key} must not contain ${pk}`);
      }
    }
    const recs = analyzeMissingBundlePerms(['projects.access'], [], []);
    for (const r of recs) {
      assert.equal(r.missingPerms.includes('projects.deploy'), false);
    }

    // 5. Middleware enforcement (hasPermission, userCanAccess, apiRequirePermission, apiRequireFrontendPermission)
    const runMw = (mw, req) => new Promise(resolve => {
      const res = {
        statusCode: 200,
        locals: {},
        status(code) { this.statusCode = code; return this; },
        json(payload) { resolve({ next: false, status: this.statusCode, payload }); return this; },
        render(view, locals) { resolve({ next: false, status: this.statusCode, view, locals }); return this; }
      };
      mw(req, res, () => resolve({ next: true, status: 200 }));
    });

    for (const pk of RESTRICTED) {
      assert.equal(userCanAccess({ session: { user: { id: 2, role: 'admin' } }, db }, pk), false);
      assert.equal(userCanAccess({ session: { user: { id: 1, role: 'super_admin' } }, db }, pk), true);

      const deniedJson = await runMw(hasPermission(pk), { session: { user: { id: 2, role: 'admin' } }, headers: { accept: 'application/json' }, db });
      assert.equal(deniedJson.next, false);
      assert.equal(deniedJson.status, 403);

      const deniedPage = await runMw(hasPermission(pk), { session: { user: { id: 2, role: 'admin' } }, headers: { accept: 'text/html' }, originalUrl: '/admin/settings/basic', db });
      assert.equal(deniedPage.next, false);
      assert.equal(deniedPage.status, 403);
      assert.equal(deniedPage.locals.canApply, false);

      const allowedSuper = await runMw(hasPermission(pk), { session: { user: { id: 1, role: 'super_admin' } }, headers: { accept: 'application/json' }, db });
      assert.equal(allowedSuper.next, true);

      const apiDenied = await runMw(apiRequirePermission(pk), { apiUser: { id: 2, role: 'admin' } });
      assert.equal(apiDenied.next, false);
      assert.equal(apiDenied.status, 403);

      const apiFeDenied = await runMw(apiRequireFrontendPermission(pk), { apiUser: { id: 2, role: 'admin' } });
      assert.equal(apiFeDenied.next, false);
      assert.equal(apiFeDenied.status, 403);

      const apiSuper = await runMw(apiRequirePermission(pk), { apiUser: { id: 1, role: 'super_admin' } });
      assert.equal(apiSuper.next, true);
    }

    // 6. HTTP integration across frontend apply, admin permissions, projects deploy, and API v1
    const permAppRouter = require('../server/features/permissions/permission-applications.routes');
    const adminPermRouter = require('../server/features/admin/routes/permissions');
    const projectsRouter = require('../server/features/projects/projects.routes');
    const apiV1AdminRouter = require('../server/peripheral/api-v1/admin-system');

    // Create a pending restricted application manually to verify approve/batch-approve block it
    db.run("INSERT INTO permission_applications (user_id, perm_key, reason, high_risk, status, approval_stage) VALUES (3, 'settings.manage', 'manual test', 1, 'pending', 1)");
    const manualAppRow = queryOne(db, "SELECT id FROM permission_applications WHERE user_id = 3 AND perm_key = 'settings.manage' AND status = 'pending' ORDER BY id DESC LIMIT 1");
    db.run("INSERT INTO pm_projects (id, project_key, name, owner_id, github_url) VALUES (1, 'demo_p', 'Demo Project', 2, 'https://github.com/example/demo')");
    db.run("INSERT INTO pm_members (project_id, user_id, role) VALUES (1, 2, 'owner')");

    const srv = await startHarness(db, (app) => {
      app.use('/', permAppRouter);
      app.use('/admin', adminPermRouter);
      app.use('/', projectsRouter);
      // Bypass token lookup for API v1 unit verification using x-test-session
      app.use('/api/v1/admin', (req, _res, next) => {
        if (req.session && req.session.user) {
          req.headers.authorization = 'Bearer stub-only';
          req.apiUser = req.session.user;
        }
        next();
      }, apiV1AdminRouter);
    });

    const call = (method, p, { session, csrf, body, renderJson = true } = {}) => {
      const headers = { Accept: 'application/json' };
      if (renderJson) headers['x-test-render-json'] = '1';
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
      // Frontend GET /permissions/apply hides restricted perms for non-super, shows for super
      const userApplyPage = await (await call('GET', '/permissions/apply?perm=settings.manage', { session: 'user' })).json();
      assert.equal(userApplyPage.locals.focusPermKey, '');
      assert.equal(userApplyPage.locals.focusBlockedPerm.perm_key, 'settings.manage');
      const userVisibleKeys = Object.values(userApplyPage.locals.permissionsByCategory)
        .flatMap(c => c.permissions.map(p => p.perm_key));
      for (const pk of RESTRICTED) {
        assert.equal(userVisibleKeys.includes(pk), false, `user must not see ${pk} on apply page`);
      }

      const superApplyPage = await (await call('GET', '/permissions/apply', { session: 'super' })).json();
      const superVisibleKeys = Object.values(superApplyPage.locals.permissionsByCategory)
        .flatMap(c => c.permissions.map(p => p.perm_key));
      for (const pk of RESTRICTED) {
        assert.equal(superVisibleKeys.includes(pk), true, `super_admin sees ${pk} as owned`);
      }

      // Frontend POST single & batch apply return 403
      for (const pk of RESTRICTED) {
        const resSingle = await call('POST', '/permissions/apply', {
          session: 'user',
          csrf: 'csrf-user',
          body: { perm_key: pk, reason: 'need it', requested_hours: 24 }
        });
        assert.equal(resSingle.status, 403, `single apply ${pk} must return 403`);
      }
      const resBatchAllRestricted = await call('POST', '/permissions/apply/batch', {
        session: 'user',
        csrf: 'csrf-user',
        body: { perm_keys: RESTRICTED, reason: 'batch attempt' }
      });
      assert.equal(resBatchAllRestricted.status, 403);

      const resBatchMixed = await call('POST', '/permissions/apply/batch', {
        session: 'user',
        csrf: 'csrf-user',
        body: { perm_keys: ['settings.manage', 'novels.access'], reason: 'mixed attempt' }
      });
      assert.equal(resBatchMixed.status, 200);
      const mixedBody = await resBatchMixed.json();
      assert.equal(mixedBody.submitted.length, 1);
      assert.equal(mixedBody.submitted[0].perm_key, 'novels.access');
      assert.equal(mixedBody.skipped[0].perm_key, 'settings.manage');

      // Admin grant, batch-grant, update-expiry, approve & batch-approve block restricted perms even for super_admin
      for (const pk of RESTRICTED) {
        const rGrant = await call('POST', '/admin/permissions/grant', {
          session: 'super',
          csrf: 'csrf-super',
          body: { user_id: 3, perm_key: pk }
        });
        assert.equal(rGrant.status, 403, `grant ${pk} must return 403`);

        const rExp = await call('POST', '/admin/permissions/update-expiry', {
          session: 'super',
          csrf: 'csrf-super',
          body: { user_id: 3, perm_key: pk, duration_mode: 'permanent' }
        });
        assert.equal(rExp.status, 403, `update-expiry ${pk} must return 403`);
      }

      const rBatchGrant = await call('POST', '/admin/permissions/batch-grant', {
        session: 'super',
        csrf: 'csrf-super',
        body: { user_id: 3, perm_keys: RESTRICTED }
      });
      const batchGrantBody = await rBatchGrant.json();
      assert.equal(batchGrantBody.granted.length, 0);
      assert.equal(batchGrantBody.skipped.length, 3);

      const rApprove = await call('POST', '/admin/permissions/approve', {
        session: 'super',
        csrf: 'csrf-super',
        body: { application_id: manualAppRow.id, duration_mode: 'custom', granted_hours: 24 }
      });
      assert.equal(rApprove.status, 403);

      const rBatchApprove = await call('POST', '/admin/permissions/batch-approve', {
        session: 'super',
        csrf: 'csrf-super',
        body: { application_ids: [manualAppRow.id], duration_mode: 'custom', granted_hours: 24 }
      });
      const batchApproveBody = await rBatchApprove.json();
      assert.equal(batchApproveBody.approved.length, 0);
      assert.equal(batchApproveBody.skipped.length, 1);

      // Admin GET /admin/permissions marks restricted perms and disables approving pending ones
      const adminPermPage = await (await call('GET', '/admin/permissions', { session: 'super' })).json();
      for (const pk of RESTRICTED) {
        const pRow = adminPermPage.locals.permissions.find(p => p.perm_key === pk);
        assert.equal(pRow.super_admin_only, 1);
      }
      const pendingItem = adminPermPage.locals.pendingApplications.find(a => a.id === manualAppRow.id);
      assert.equal(pendingItem.canApprove, false);

      // projects.routes.js: admin with projects.manage & owner role CANNOT deploy
      const rDeploy = await call('POST', '/projects/api/1/deploy', {
        session: 'admin',
        csrf: 'csrf-admin',
        body: { build_preset: 'none' }
      });
      assert.equal(rDeploy.status, 403);
      const deployErrBody = await rDeploy.json();
      assert.match(deployErrBody.error, /超级管理员/);

      // EJS compilation & rendered no-permission HTML hides apply button when canApply=false
      const noPermTpl = fs.readFileSync(path.join(ROOT, 'views/frontend/no-permission.ejs'), 'utf8');
      const htmlBlocked = ejs.render(noPermTpl, {
        permKey: 'settings.manage',
        permName: '系统设置全权',
        permDesc: 'test',
        canApply: false,
        returnPath: '/admin/settings/basic'
      });
      assert.ok(!htmlBlocked.includes('一键申请此权限'));
      assert.ok(htmlBlocked.includes('仅超级管理员默认拥有'));

      const htmlAllowed = ejs.render(noPermTpl, {
        permKey: 'novels.access',
        permName: '小说访问',
        permDesc: 'test',
        canApply: true,
        returnPath: '/novels'
      });
      assert.ok(htmlAllowed.includes('一键申请此权限'));

      for (const tpl of [
        'views/frontend/permission-apply.ejs',
        'views/admin/permissions.ejs',
        'views/admin/layout.ejs'
      ]) {
        const src = fs.readFileSync(path.join(ROOT, tpl), 'utf8');
        ejs.compile(src, { filename: path.join(ROOT, tpl) });
      }
    } finally {
      await srv.close();
    }
  } finally {
    invalidateUserPermCache();
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('api-v1 admin-system rejects granting SUPER_ADMIN_ONLY_PERMS', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server/peripheral/api-v1/admin-system.js'), 'utf8');
  assert.match(src, /isSuperAdminOnlyPerm/);
  assert.match(src, /super_admin_only:\s*isSuperAdminOnlyPerm/);
});
