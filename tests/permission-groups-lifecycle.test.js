const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const ejs = require('ejs');

// 隔离测试目录：在加载 database.js 之前替换 app-root 缓存
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wangzhan-perm-lifecycle-'));
const testPublicDir = path.join(tmpRoot, 'public');
const testUploadsDir = path.join(testPublicDir, 'uploads');
const testBackupDir = path.join(tmpRoot, 'backups');
const testDbPath = path.join(tmpRoot, 'test.sqlite');

fs.mkdirSync(testUploadsDir, { recursive: true });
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

const { initDatabase, closeDatabase, queryAll, queryOne } = require('../server/core/db/database');
const { grantDefaultPermissions, grantAdminDefaultPermissions } = require('../server/core/db/db-helpers');
const { insertDefaultDataIfNeeded } = require('../server/core/db/db-seed');
const {
  PERMISSION_BUNDLES,
  analyzeMissingBundlePerms,
  parseDurationHours,
  formatDurationHours,
  computeExpiresAtUtc
} = require('../server/features/permissions/permission-groups');
const { sweepExpiredPermissions } = require('../server/features/permissions/permission-flow');
const permAppRouter = require('../server/features/permissions/permission-applications.routes');
const adminPermRouter = require('../server/features/admin/routes/permissions');

let db;
let server;
let baseUrl;
let activeSessionUser = null;

function createTestServer() {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use((req, res, next) => {
    req.db = db;
    req.headers['x-csrf-token'] = 'test-csrf';
    req.cookies = { csrf_token: 'test-csrf' };
    req.session = {
      user: activeSessionUser,
      doubleSubmitToken: 'test-csrf'
    };
    res.locals = { settings: {} };
    next();
  });
  app.use(permAppRouter);
  app.use('/admin', adminPermRouter);
  return app;
}

async function apiJson(method, urlPath, body, user) {
  activeSessionUser = user || null;
  const resp = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-CSRF-Token': 'test-csrf',
      Cookie: 'csrf_token=test-csrf'
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await resp.json();
  return { status: resp.status, data };
}

test.before(async () => {
  db = await initDatabase();
  insertDefaultDataIfNeeded(db);

  // 准备角色链：super_admin -> superior_admin -> manager_admin -> member_user
  db.run("INSERT INTO users (id, uid, username, email, password, role, status) VALUES (10, 'SA10', 'sa_boss', '', 'h', 'super_admin', 'active')");
  db.run("INSERT INTO users (id, uid, username, email, password, role, status, superior_id) VALUES (11, 'AD11', 'sup_admin', '', 'h', 'admin', 'active', 10)");
  db.run("INSERT INTO users (id, uid, username, email, password, role, status, superior_id) VALUES (12, 'AD12', 'mgr_admin', '', 'h', 'admin', 'active', 11)");
  db.run("INSERT INTO users (id, uid, username, email, password, role, status, superior_id) VALUES (13, 'US13', 'member_u', '', 'h', 'user', 'active', 12)");
  db.run("INSERT INTO users (id, uid, username, email, password, role, status, superior_id) VALUES (14, 'US14', 'other_u', '', 'h', 'user', 'active', 10)");

  grantAdminDefaultPermissions(db, 11, 10);
  grantAdminDefaultPermissions(db, 12, 10);
  grantDefaultPermissions(db, 13, 12);
  grantDefaultPermissions(db, 14, 10);

  // 确保所有推荐权限组里的权限键均存在于 permissions 表
  const allDbKeys = new Set(queryAll(db, 'SELECT perm_key FROM permissions').map(r => r.perm_key));
  for (const bundle of PERMISSION_BUNDLES) {
    for (const pk of bundle.perms) {
      assert.equal(allDbKeys.has(pk), true, `权限组 ${bundle.key} 引用了不存在的权限键: ${pk}`);
    }
  }

  server = http.createServer(createTestServer());
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) {
    await new Promise(resolve => { server.close(resolve); });
  }
  try {
    await closeDatabase();
  } catch (e) { /* ignore */ }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('1. permission-groups 工具函数：成组缺失分析、时长解析、格式化与 UTC 计算', () => {
  const recs = analyzeMissingBundlePerms(['novels.access'], ['articles.access'], []);
  assert.ok(recs.length >= 1);
  const novelBundle = recs.find(r => r.key === 'novel_reader');
  assert.ok(novelBundle, '单选 novels.access 应推荐补齐 novel_reader 组');
  assert.deepEqual(novelBundle.missingPerms, ['novels.detail.access']);

  // 已拥有或待审核的同组权限不再提示缺失
  assert.equal(analyzeMissingBundlePerms(['novels.access'], ['novels.detail.access'], []).some(r => r.key === 'novel_reader'), false);
  assert.equal(analyzeMissingBundlePerms(['novels.access'], [], ['novels.detail.access']).some(r => r.key === 'novel_reader'), false);

  // parseDurationHours
  assert.deepEqual(parseDurationHours('', { required: true, allowPermanent: false }).ok, false);
  assert.deepEqual(parseDurationHours('', { required: false, allowPermanent: true }), { ok: true, hours: null });
  assert.deepEqual(parseDurationHours('0', { required: true, allowPermanent: false }).ok, false);
  assert.deepEqual(parseDurationHours('8761', { required: true, allowPermanent: false }).ok, false);
  assert.deepEqual(parseDurationHours('abc', { required: false, allowPermanent: true }).ok, false);
  assert.deepEqual(parseDurationHours('72', { required: true, allowPermanent: false }), { ok: true, hours: 72 });

  // formatDurationHours
  assert.equal(formatDurationHours(null), '永久有效');
  assert.equal(formatDurationHours(2), '2 小时');
  assert.equal(formatDurationHours(168), '7 天');
  assert.equal(formatDurationHours(27), '1 天 3 小时');

  // computeExpiresAtUtc
  const base = new Date('2026-01-01T00:00:00Z');
  assert.equal(computeExpiresAtUtc(null, base), null);
  assert.equal(computeExpiresAtUtc(24, base), '2026-01-02 00:00:00');
  assert.equal(computeExpiresAtUtc(2, base), '2026-01-01 02:00:00');
});

test('2. 高危权限单个与批量申请时长必填校验与元数据持久化', async () => {
  const member = queryOne(db, 'SELECT id, username, role FROM users WHERE id = 13');

  // 高危权限不填时长 -> 400
  const badSingle = await apiJson('POST', '/permissions/apply', {
    perm_key: 'articles.publish',
    reason: '发布测试'
  }, member);
  assert.equal(badSingle.status, 400);
  assert.match(badSingle.data.error, /时长/);

  // 填写合法时长 -> 200 且写入 permission_application_meta
  const okSingle = await apiJson('POST', '/permissions/apply', {
    perm_key: 'articles.publish',
    reason: '申请发布稿件',
    requested_hours: 168,
    bundle_key: 'article_editor'
  }, member);
  assert.equal(okSingle.status, 200);
  assert.equal(okSingle.data.success, true);
  assert.equal(okSingle.data.requested_hours, 168);

  const singleApp = queryOne(db, "SELECT * FROM permission_applications WHERE user_id = 13 AND perm_key = 'articles.publish'");
  const singleMeta = queryOne(db, 'SELECT * FROM permission_application_meta WHERE application_id = ?', [singleApp.id]);
  assert.equal(singleMeta.requested_hours, 168);
  assert.equal(singleMeta.bundle_key, 'article_editor');

  // 批量申请包含高危权限但不填时长 -> 400
  const badBatch = await apiJson('POST', '/permissions/apply/batch', {
    perm_keys: ['novels.view', 'novels.chapters.manage'],
    bundle_key: 'novel_editor'
  }, member);
  assert.equal(badBatch.status, 400);
  assert.match(badBatch.data.error, /时长/);

  // 批量申请：高危必须记录时长，基础权限不勾选 apply_duration_to_basic 时默认永久
  const okBatch = await apiJson('POST', '/permissions/apply/batch', {
    perm_keys: ['novels.view', 'novels.chapters.manage'],
    bundle_key: 'novel_editor',
    requested_hours: 72,
    apply_duration_to_basic: false
  }, member);
  assert.equal(okBatch.status, 200);
  assert.equal(okBatch.data.submitted.length, 2);

  const basicApp = queryOne(db, "SELECT id FROM permission_applications WHERE user_id = 13 AND perm_key = 'novels.view'");
  const highApp = queryOne(db, "SELECT id FROM permission_applications WHERE user_id = 13 AND perm_key = 'novels.chapters.manage'");
  assert.equal(queryOne(db, 'SELECT requested_hours FROM permission_application_meta WHERE application_id = ?', [basicApp.id]).requested_hours, null);
  assert.equal(queryOne(db, 'SELECT requested_hours FROM permission_application_meta WHERE application_id = ?', [highApp.id]).requested_hours, 72);
});

test('3. 多级审批修改给予时间传递至最终生效 user_permissions.expires_at', async () => {
  const mgr = queryOne(db, 'SELECT id, username, role FROM users WHERE id = 12');
  const sup = queryOne(db, 'SELECT id, username, role FROM users WHERE id = 11');
  const appRow = queryOne(db, "SELECT * FROM permission_applications WHERE user_id = 13 AND perm_key = 'articles.publish'");

  // 普通管理员不能将高危权限设为永久
  const denyPerm = await apiJson('POST', '/admin/permissions/approve', {
    application_id: appRow.id,
    duration_mode: 'permanent'
  }, mgr);
  assert.equal(denyPerm.status, 403);

  // 一级审批人将 168h 修改为 48h -> 流转至二级
  const stage1 = await apiJson('POST', '/admin/permissions/approve', {
    application_id: appRow.id,
    duration_mode: 'custom',
    granted_hours: 48
  }, mgr);
  assert.equal(stage1.status, 200);
  assert.equal(stage1.data.advanced, true);
  assert.equal(stage1.data.granted_hours, 48);

  const midMeta = queryOne(db, 'SELECT * FROM permission_application_meta WHERE application_id = ?', [appRow.id]);
  assert.equal(midMeta.granted_hours, 48);

  // 二级审批人选择 keep 沿用一级修改后的 48h -> 最终生效并写入 expires_at
  const stage2 = await apiJson('POST', '/admin/permissions/approve', {
    application_id: appRow.id,
    duration_mode: 'keep'
  }, sup);
  assert.equal(stage2.status, 200);
  assert.equal(stage2.data.advanced, false);
  assert.equal(stage2.data.granted_hours, 48);
  assert.ok(stage2.data.expires_at, '终审应写入 UTC expires_at');

  const up = queryOne(db, "SELECT expires_at FROM user_permissions WHERE user_id = 13 AND perm_key = 'articles.publish'");
  assert.equal(up.expires_at, stage2.data.expires_at);
  const finalMeta = queryOne(db, 'SELECT expires_at, granted_hours FROM permission_application_meta WHERE application_id = ?', [appRow.id]);
  assert.equal(finalMeta.granted_hours, 48);
  assert.equal(finalMeta.expires_at, stage2.data.expires_at);
});

test('4. 后台批量批准与批量拒绝（含越权/已处理项 skipped）', async () => {
  const mgr = queryOne(db, 'SELECT id, username, role FROM users WHERE id = 12');
  const member = queryOne(db, 'SELECT id, username, role FROM users WHERE id = 13');
  const other = queryOne(db, 'SELECT id, username, role FROM users WHERE id = 14');

  // 为 other 创建一个属于 super_admin 审批链的申请（mgr 无权审批）
  await apiJson('POST', '/permissions/apply', { perm_key: 'novels.access', reason: '其他分支' }, other);
  const otherApp = queryOne(db, "SELECT id FROM permission_applications WHERE user_id = 14 AND perm_key = 'novels.access'");

  const novelViewApp = queryOne(db, "SELECT id FROM permission_applications WHERE user_id = 13 AND perm_key = 'novels.view'");
  const novelChapApp = queryOne(db, "SELECT id FROM permission_applications WHERE user_id = 13 AND perm_key = 'novels.chapters.manage'");

  // mgr 批量批准：novels.view 直接生效，novels.chapters.manage 流转二级，otherApp 被跳过
  const batchApprove = await apiJson('POST', '/admin/permissions/batch-approve', {
    application_ids: [novelViewApp.id, novelChapApp.id, otherApp.id, 999999],
    duration_mode: 'custom',
    granted_hours: 24
  }, mgr);
  assert.equal(batchApprove.status, 200);
  assert.equal(batchApprove.data.approved.length, 1);
  assert.equal(batchApprove.data.advanced.length, 1);
  assert.equal(batchApprove.data.skipped.length, 2);

  // 为 member 再创建两条待审基础权限，验证批量拒绝
  await apiJson('POST', '/permissions/apply', { perm_key: 'image-share.access', reason: 'batch reject 1' }, member);
  await apiJson('POST', '/permissions/apply', { perm_key: 'images.detail.access', reason: 'batch reject 2' }, member);
  const r1 = queryOne(db, "SELECT id FROM permission_applications WHERE user_id = 13 AND perm_key = 'image-share.access'");
  const r2 = queryOne(db, "SELECT id FROM permission_applications WHERE user_id = 13 AND perm_key = 'images.detail.access'");

  const batchReject = await apiJson('POST', '/admin/permissions/batch-reject', {
    application_ids: [r1.id, r2.id, otherApp.id],
    reason: '暂不符合开通条件'
  }, mgr);
  assert.equal(batchReject.status, 200);
  assert.equal(batchReject.data.rejected.length, 2);
  assert.equal(batchReject.data.skipped.length, 1);
  assert.equal(queryOne(db, 'SELECT status, reject_reason FROM permission_applications WHERE id = ?', [r1.id]).reject_reason, '暂不符合开通条件');
});

test('5. 权限撤销自动发送正式站内信（含链接）与顶栏通知', async () => {
  const sa = queryOne(db, 'SELECT id, username, role FROM users WHERE id = 10');

  const beforeMsgCount = queryOne(db, 'SELECT COUNT(*) AS c FROM internal_messages WHERE to_user_id = 13').c;
  const beforeNotifCount = queryOne(db, 'SELECT COUNT(*) AS c FROM notifications WHERE user_id = 13').c;

  const revokeRes = await apiJson('POST', '/admin/permissions/revoke', {
    user_id: 13,
    perm_key: 'novels.view',
    reason: '项目周期结束回收'
  }, sa);
  assert.equal(revokeRes.status, 200);
  assert.equal(revokeRes.data.success, true);

  const afterMsg = queryAll(db, 'SELECT * FROM internal_messages WHERE to_user_id = 13 ORDER BY id DESC LIMIT 1');
  assert.equal(queryOne(db, 'SELECT COUNT(*) AS c FROM internal_messages WHERE to_user_id = 13').c, beforeMsgCount + 1);
  assert.match(afterMsg[0].title, /撤销/);
  assert.match(afterMsg[0].content, /项目周期结束回收/);

  const linkRow = queryOne(db, 'SELECT url FROM internal_message_links WHERE message_id = ?', [afterMsg[0].id]);
  assert.equal(linkRow.url, '/permissions/apply?perm=novels.view');

  assert.equal(queryOne(db, 'SELECT COUNT(*) AS c FROM notifications WHERE user_id = 13').c, beforeNotifCount + 1);
});

test('6. sweepExpiredPermissions 自动清理到期权限、写审计日志并发送三通道提醒且幂等', () => {
  // 插入一条已过期的临时权限
  db.run("INSERT INTO user_permissions (user_id, perm_key, granted_by, expires_at) VALUES (13, 'spreadsheet.access', 10, datetime('now', '-2 hour'))");

  const beforeMsgs = queryOne(db, 'SELECT COUNT(*) AS c FROM internal_messages WHERE to_user_id = 13').c;
  const beforeNotifs = queryOne(db, 'SELECT COUNT(*) AS c FROM notifications WHERE user_id = 13').c;
  const beforeLogs = queryOne(db, 'SELECT COUNT(*) AS c FROM permission_expiry_logs WHERE user_id = 13').c;

  const first = sweepExpiredPermissions(db);
  assert.ok(first.expiredCount >= 1);
  assert.ok(first.notifiedUsers >= 1);

  assert.equal(queryOne(db, "SELECT COUNT(*) AS c FROM user_permissions WHERE user_id = 13 AND perm_key = 'spreadsheet.access'").c, 0);
  assert.equal(queryOne(db, 'SELECT COUNT(*) AS c FROM permission_expiry_logs WHERE user_id = 13').c, beforeLogs + 1);
  assert.equal(queryOne(db, 'SELECT COUNT(*) AS c FROM internal_messages WHERE to_user_id = 13').c, beforeMsgs + 1);
  assert.equal(queryOne(db, 'SELECT COUNT(*) AS c FROM notifications WHERE user_id = 13').c, beforeNotifs + 1);

  const latestMsg = queryOne(db, 'SELECT * FROM internal_messages WHERE to_user_id = 13 ORDER BY id DESC LIMIT 1');
  assert.match(latestMsg.title, /到期/);
  const latestLink = queryOne(db, 'SELECT url FROM internal_message_links WHERE message_id = ?', [latestMsg.id]);
  assert.equal(latestLink.url, '/permissions/apply?perm=spreadsheet.access');

  // 二次扫描完全幂等，不重复通知
  const second = sweepExpiredPermissions(db);
  assert.equal(second.expiredCount, 0);
  assert.equal(second.notifiedUsers, 0);
});

test('7. 相关 EJS 模板均可无语法错误编译', () => {
  const templates = [
    path.join(__dirname, '..', 'views', 'frontend', 'permission-apply.ejs'),
    path.join(__dirname, '..', 'views', 'admin', 'my-approvals.ejs'),
    path.join(__dirname, '..', 'views', 'admin', 'permissions.ejs')
  ];
  for (const tpl of templates) {
    const src = fs.readFileSync(tpl, 'utf8');
    assert.doesNotThrow(() => ejs.compile(src, { filename: tpl }), `模板编译失败: ${tpl}`);
  }
});
