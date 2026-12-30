const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const http = require('node:http');

// 隔离测试目录：在加载 database.js 之前替换 app-root 缓存，确保不触碰工作区真实数据库与备份目录
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wangzhan-perm-dedup-'));
const testPublicDir = path.join(tmpRoot, 'public');
const testUploadsDir = path.join(testPublicDir, 'uploads');
const testBackupDir = path.join(tmpRoot, 'backups');
const testDbPath = path.join(tmpRoot, 'test.sqlite');

fs.mkdirSync(path.join(testUploadsDir, 'dynamics'), { recursive: true });
fs.mkdirSync(path.join(testUploadsDir, 'images'), { recursive: true });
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
const { grantDefaultPermissions, grantAdminDefaultPermissions, setUseNativeSql } = require('../server/core/db/db-helpers');
const { createTables } = require('../server/core/db/db-schema');
const { createIndexes } = require('../server/core/db/db-indexes');
const {
  hasPermKey,
  hasFrontendPermission,
  userCanAccess,
  resolveUserPermKeys,
  GUEST_PUBLIC_PERMS
} = require('../server/core/security/auth');
const { protectUploads, clearUploadDecisionCache } = require('../server/core/security/upload-protect');
const { scanDuplicates, executeDeduplication } = require('../server/features/admin/db-dedup.service');

let db;

function makeMockReq(user) {
  return {
    db,
    session: user ? { user, doubleSubmitToken: 'test-csrf' } : { doubleSubmitToken: 'test-csrf' },
    headers: { accept: 'application/json' },
    xhr: true,
    originalUrl: '/test',
    path: '/test',
    query: {},
    body: {},
    params: {}
  };
}

function runMiddleware(mw, req) {
  return new Promise((resolve) => {
    let statusCode = 200;
    let bodyData = null;
    let redirected = null;
    const res = {
      locals: { settings: {} },
      status(code) {
        statusCode = code;
        return this;
      },
      json(data) {
        bodyData = data;
        resolve({ next: false, statusCode, bodyData, redirected });
        return this;
      },
      redirect(target) {
        redirected = target;
        resolve({ next: false, statusCode: 302, bodyData, redirected });
        return this;
      },
      render(view, data) {
        bodyData = { view, data };
        resolve({ next: false, statusCode, bodyData, redirected });
        return this;
      },
      send(txt) {
        bodyData = txt;
        resolve({ next: false, statusCode, bodyData, redirected });
        return this;
      },
      end() {
        resolve({ next: false, statusCode, bodyData, redirected });
        return this;
      }
    };
    mw(req, res, () => resolve({ next: true, statusCode: 200, res }));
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

test('1. RBAC 权限匹配与未登录公开集（主页/文章直查，其余隔离）', async () => {
  assert.equal(GUEST_PUBLIC_PERMS.has('homepage.access'), true);
  assert.equal(GUEST_PUBLIC_PERMS.has('articles.access'), true);
  assert.equal(GUEST_PUBLIC_PERMS.has('articles.detail.access'), true);
  assert.equal(GUEST_PUBLIC_PERMS.has('community.access'), false);
  assert.equal(GUEST_PUBLIC_PERMS.has('novels.access'), false);
  assert.equal(GUEST_PUBLIC_PERMS.has('image-share.access'), false);

  // 跨前缀模块全权覆盖：image-share.manage 应覆盖 images.detail.access
  assert.equal(hasPermKey(['image-share.manage'], 'images.detail.access'), true);
  assert.equal(hasPermKey(['image-share.*'], 'images.detail.access'), true);
  assert.equal(hasPermKey(['articles.manage'], 'articles.publish'), true);
  assert.equal(hasPermKey(['articles.edit.all'], 'articles.edit.own'), true);
  assert.equal(hasPermKey(['articles.access'], 'community.access'), false);

  // 游客可直接访问文章列表与详情，不可访问社区/小说/图片分享
  const guestReq = makeMockReq(null);
  assert.equal(userCanAccess(guestReq, 'articles.access'), true);
  assert.equal(userCanAccess(guestReq, 'articles.detail.access'), true);
  assert.equal(userCanAccess(guestReq, 'community.access'), false);

  const rArt = await runMiddleware(hasFrontendPermission('articles.access'), makeMockReq(null));
  assert.equal(rArt.next, true);

  const rComm = await runMiddleware(hasFrontendPermission('community.access'), makeMockReq(null));
  assert.equal(rComm.next, false);
  assert.equal(rComm.statusCode, 401);
});

test('2. 新用户默认权限与管理员晋升仅默认授予审批权（无 users.manage / site_stats.view）', async () => {
  db.run("INSERT INTO users (uid, username, password, role, status) VALUES ('U001', 'normal_user', 'hash', 'user', 'active')");
  const normalUser = queryOne(db, "SELECT id, role FROM users WHERE username = 'normal_user'");
  grantDefaultPermissions(db, normalUser.id, 1);

  const normalKeys = resolveUserPermKeys(makeMockReq(normalUser));
  assert.deepEqual(normalKeys.sort(), ['articles.access', 'articles.detail.access', 'homepage.access']);

  db.run("INSERT INTO users (uid, username, password, role, status) VALUES ('U002', 'promoted_admin', 'hash', 'admin', 'active')");
  const promotedAdmin = queryOne(db, "SELECT id, role FROM users WHERE username = 'promoted_admin'");
  grantAdminDefaultPermissions(db, promotedAdmin.id, 1);

  const adminKeys = resolveUserPermKeys(makeMockReq(promotedAdmin));
  assert.deepEqual(adminKeys.sort(), [
    'articles.access',
    'articles.detail.access',
    'homepage.access',
    'permissions.approve'
  ]);
  assert.equal(hasPermKey(adminKeys, 'users.manage'), false);
  assert.equal(hasPermKey(adminKeys, 'site_stats.view'), false);
  assert.equal(hasPermKey(adminKeys, 'permissions.approve'), true);
});

test('3. 社区动态图片与图片分享上传直链保护及权限撤销缓存即时失效', async () => {
  db.run("INSERT INTO users (uid, username, password, role, status) VALUES ('U003', 'author_u', 'hash', 'user', 'active')");
  db.run("INSERT INTO users (uid, username, password, role, status) VALUES ('U004', 'no_perm_u', 'hash', 'user', 'active')");
  db.run("INSERT INTO users (uid, username, password, role, status) VALUES ('U005', 'comm_perm_u', 'hash', 'user', 'active')");

  const author = queryOne(db, "SELECT id, role FROM users WHERE username = 'author_u'");
  const noPerm = queryOne(db, "SELECT id, role FROM users WHERE username = 'no_perm_u'");
  const commPerm = queryOne(db, "SELECT id, role FROM users WHERE username = 'comm_perm_u'");
  grantDefaultPermissions(db, noPerm.id, 1);
  grantDefaultPermissions(db, commPerm.id, 1);
  db.run("INSERT INTO user_permissions (user_id, perm_key, granted_by) VALUES (?, 'community.access', 1)", [commPerm.id]);

  // 创建一个带配图的社区动态 & 一张私密图片 & 一张小说封面
  const dynImgPath = '/uploads/dynamics/test-dyn.png';
  db.run("INSERT INTO community_posts (user_id, content, images, status) VALUES (?, '动态测试内容', ?, 'published')",
    [author.id, JSON.stringify([dynImgPath])]);

  db.run("INSERT OR IGNORE INTO image_categories (name, sort, status, is_guest) VALUES ('默认测试分类', 1, 1, 1)");
  const cate = queryOne(db, 'SELECT id FROM image_categories LIMIT 1');
  const privImgPath = '/uploads/images/test-priv.png';
  db.run("INSERT INTO images (title, url, cate_id, user_id, status, visibility) VALUES ('私密图', ?, ?, ?, 1, 'private')",
    [privImgPath, cate.id, author.id]);

  const novelCoverPath = '/uploads/images/test-novel-cover.png';
  db.run("INSERT INTO novels (title, cover_image, status, uploaded_by) VALUES ('测试小说', ?, 'published', ?)",
    [novelCoverPath, author.id]);

  // 1) 游客与无 community.access 用户均无法通过直链预览动态图片
  let res = await runMiddleware(protectUploads, { path: dynImgPath, session: {} });
  assert.equal(res.next, false);
  assert.equal(res.statusCode, 403);

  res = await runMiddleware(protectUploads, { path: dynImgPath, session: { user: noPerm } });
  assert.equal(res.next, false);
  assert.equal(res.statusCode, 403);

  // 2) 持有 community.access 用户 & 作者本人可看动态图
  res = await runMiddleware(protectUploads, { path: dynImgPath, session: { user: commPerm } });
  assert.equal(res.next, true);

  // 3) 撤销 commPerm 的 community.access 并清理上传判定缓存 → 立即 403 生效
  db.run("DELETE FROM user_permissions WHERE user_id = ? AND perm_key = 'community.access'", [commPerm.id]);
  clearUploadDecisionCache(commPerm.id);
  res = await runMiddleware(protectUploads, { path: dynImgPath, session: { user: commPerm } });
  assert.equal(res.next, false);
  assert.equal(res.statusCode, 403);

  // 4) 私密图片对非作者/非审图员拒绝直链预览
  res = await runMiddleware(protectUploads, { path: privImgPath, session: { user: noPerm } });
  assert.equal(res.next, false);
  assert.equal(res.statusCode, 403);

  // 5) 小说封面无 novels.access 拒绝直链预览
  res = await runMiddleware(protectUploads, { path: novelCoverPath, session: { user: noPerm } });
  assert.equal(res.next, false);
  assert.equal(res.statusCode, 403);
});

test('4. 社区路由在无对应子功能权限时不返回他人发布内容的标题或图片预览', async () => {
  const frontendRouter = require('../server/features/content/frontend.routes');
  const app = express();
  app.use((req, res, next) => {
    req.db = db;
    req.session = {
      user: queryOne(db, "SELECT id, username, role FROM users WHERE username = 'no_perm_u'"),
      doubleSubmitToken: 't'
    };
    res.locals = { settings: {} };
    // 捕获 render 上下文替代真实 HTML 渲染以精确断言模型数据
    res.render = (view, data) => res.json({ view, data });
    next();
  });
  app.use(frontendRouter);

  const u = queryOne(db, "SELECT id FROM users WHERE username = 'no_perm_u'");
  db.run("INSERT OR IGNORE INTO user_permissions (user_id, perm_key, granted_by) VALUES (?, 'community.access', 1)", [u.id]);

  // 该用户仅有 articles.access + community.access，没有 novels.access 与 image-share.access
  const server = http.createServer(app);
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  try {
    const port = server.address().port;
    const resp = await fetch(`http://127.0.0.1:${port}/community?filter=all`);
    assert.equal(resp.status, 200);
    const payload = await resp.json();
    const feedTypes = new Set(payload.data.feed.map(item => item.type));
    assert.equal(feedTypes.has('novel'), false, '无 novels.access 不应出现小说预览');
    assert.equal(feedTypes.has('image'), false, '无 image-share.access 不应出现图片预览');
    assert.equal(payload.data.allowedFilters.novel, false);
    assert.equal(payload.data.allowedFilters.image, false);

    // 显式筛选 ?filter=novel 应返回空列表并给出 deniedFilterPerm
    const respNovel = await fetch(`http://127.0.0.1:${port}/community?filter=novel`);
    const novelPayload = await respNovel.json();
    assert.equal(novelPayload.data.feed.length, 0);
    assert.equal(novelPayload.data.deniedFilterPerm.permKey, 'novels.access');
  } finally {
    await new Promise((resolve) => { server.close(resolve); });
  }
});

test('5. 数据库去重扫描与单事务安全执行（含外键重绑定、唯一索引建立及幂等性）', async () => {
  // 构造一个独立包含重复脏数据的测试库，验证去重前可检出，去重后外键完好、索引成功建立且二次扫描归零
  const Database = require('better-sqlite3');
  const dedupDbPath = path.join(tmpRoot, 'dedup-verify.sqlite');
  const testDb = new Database(dedupDbPath);
  testDb.run = function (sql, params) {
    return this.prepare(sql).run(params || []);
  };
  createTables(testDb);

  // 制造用户
  testDb.run("INSERT INTO users (id, uid, username, password, role, status) VALUES (1, 'A1', 'alice', 'h', 'user', 'active')");
  testDb.run("INSERT INTO users (id, uid, username, password, role, status) VALUES (2, 'B2', 'bob', 'h', 'user', 'active')");

  // 1) 正反重复私信会话 + 各自的消息
  testDb.run("INSERT INTO conversations (id, user1_id, user2_id, last_message_at) VALUES (10, 1, 2, '2026-01-01 10:00:00')");
  testDb.run("INSERT INTO conversations (id, user1_id, user2_id, last_message_at) VALUES (11, 2, 1, '2026-01-01 12:00:00')");
  testDb.run("INSERT INTO private_messages (conversation_id, sender_id, content) VALUES (10, 1, 'msg from 10')");
  testDb.run("INSERT INTO private_messages (conversation_id, sender_id, content) VALUES (11, 2, 'msg from 11')");

  // 2) 重复图片分类 + 关联图片
  testDb.run("INSERT INTO image_categories (id, name, sort, status, is_guest) VALUES (20, 'Anime', 1, 1, 1)");
  testDb.run("INSERT INTO image_categories (id, name, sort, status, is_guest) VALUES (21, ' anime ', 2, 1, 1)");
  testDb.run("INSERT INTO images (id, title, url, cate_id, user_id, status) VALUES (30, 'pic1', '/uploads/images/1.png', 21, 1, 1)");

  // 3) 重复社区动态 + 评论 + 点赞
  testDb.run("INSERT INTO community_posts (id, user_id, content, images, status) VALUES (40, 1, 'hello world', '[]', 'published')");
  testDb.run("INSERT INTO community_posts (id, user_id, content, images, status) VALUES (41, 1, 'hello world', '[]', 'published')");
  testDb.run("INSERT INTO community_post_comments (post_id, user_id, content, status) VALUES (41, 2, 'nice!', 'approved')");
  testDb.run("INSERT INTO content_likes (user_id, target_type, target_id) VALUES (2, 'community_post', 41)");

  // 4) 重复 user_permissions（一永久 + 一即将过期，应优先保留永久）
  testDb.run("INSERT INTO user_permissions (id, user_id, perm_key, expires_at) VALUES (50, 1, 'community.access', '2027-01-01 00:00:00')");
  testDb.run("INSERT INTO user_permissions (id, user_id, perm_key, expires_at) VALUES (51, 1, 'community.access', NULL)");

  // 5) 重复通知
  testDb.run("INSERT INTO notifications (id, user_id, type, title, content, is_read) VALUES (60, 1, 'system', '欢迎', '欢迎使用', 0)");
  testDb.run("INSERT INTO notifications (id, user_id, type, title, content, is_read) VALUES (61, 1, 'system', '欢迎', '欢迎使用', 1)");

  // 切换测试库前用模块导出执行扫描（scanDuplicates/executeDeduplication 兼容任意 better-sqlite3 实例）
  // 为了让 queryOne/queryAll 识别该 better-sqlite3 实例，临时替换全局 db 引用无需，只需借助 testDb 上调用 prepare/all/get？
  // 注意 db-dedup 内部使用 database.js 的 queryOne/queryAll（即当前 useNativeSql=true 时直接使用传入的 dbInstance！）。
  const beforeScan = scanDuplicates(testDb);
  assert.equal(beforeScan.affectedTables, 5);
  assert.equal(beforeScan.totalDuplicateGroups, 5);
  assert.equal(beforeScan.totalRemovableRows, 5);

  const execRes = executeDeduplication(testDb, { strategy: 'default', dryRun: false });
  assert.equal(execRes.totalGroupsMerged, 5);
  assert.equal(execRes.totalDeletedRows, 5);
  assert.equal(execRes.totalReboundRows, 4);

  // 验证外键重绑定完整，无孤儿数据
  const convCount = queryOne(testDb, 'SELECT COUNT(*) AS c FROM conversations').c;
  assert.equal(convCount, 1);
  const keptConv = queryOne(testDb, 'SELECT * FROM conversations LIMIT 1');
  const msgsInKeptConv = queryAll(testDb, 'SELECT * FROM private_messages WHERE conversation_id = ?', [keptConv.id]);
  assert.equal(msgsInKeptConv.length, 2, '两条私信必须全部保留并合并到同一会话');

  const imgRow = queryOne(testDb, 'SELECT cate_id FROM images WHERE id = 30');
  assert.equal(imgRow.cate_id, 20, '图片必须重绑定到保留分类 #20');

  const commentRow = queryOne(testDb, 'SELECT post_id FROM community_post_comments LIMIT 1');
  assert.equal(commentRow.post_id, 40, '动态评论必须迁移至首发动态 #40');
  const keptPost = queryOne(testDb, 'SELECT like_count, comment_count FROM community_posts WHERE id = 40');
  assert.equal(keptPost.like_count, 1);
  assert.equal(keptPost.comment_count, 1);

  const keptPerm = queryOne(testDb, "SELECT expires_at FROM user_permissions WHERE user_id = 1 AND perm_key = 'community.access'");
  assert.equal(keptPerm.expires_at, null, '去重应优先保留永不过期的授权记录');

  // 二次扫描必须完全幂等（0 重复）
  const afterScan = scanDuplicates(testDb);
  assert.equal(afterScan.totalRemovableRows, 0);

  // 验证唯一索引已真正阻止重复插入
  assert.throws(() => {
    testDb.run('INSERT INTO conversations (user1_id, user2_id) VALUES (2, 1)');
  }, /UNIQUE constraint failed/);

  testDb.close();
});

test('6. sql.js (WASM 回退引擎) 兼容去重唯一索引与单事务去重执行', async () => {
  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs();
  const sqlDb = new SQL.Database();
  setUseNativeSql(false);
  try {
    createTables(sqlDb);
    createIndexes(sqlDb);

    sqlDb.run("INSERT INTO users (id, uid, username, password, role, status) VALUES (1, 'SA1', 'sql_a', 'h', 'user', 'active')");
    sqlDb.run("INSERT INTO users (id, uid, username, password, role, status) VALUES (2, 'SB2', 'sql_b', 'h', 'user', 'active')");
    sqlDb.run('INSERT INTO conversations (id, user1_id, user2_id) VALUES (10, 1, 2)');

    // 验证 CASE WHEN 无序对唯一索引在 sql.js 生效
    assert.throws(() => {
      sqlDb.run('INSERT INTO conversations (id, user1_id, user2_id) VALUES (11, 2, 1)');
    }, /UNIQUE constraint failed/);

    // 模拟历史存量库重复：先删索引写入正反重复会话 + 部分唯一草稿重复
    sqlDb.run('DROP INDEX idx_conversations_pair_unique');
    sqlDb.run('DROP INDEX idx_article_drafts_user_article_unique');
    sqlDb.run('INSERT INTO conversations (id, user1_id, user2_id) VALUES (11, 2, 1)');
    sqlDb.run("INSERT INTO private_messages (conversation_id, sender_id, content) VALUES (11, 2, 'wasm msg')");
    sqlDb.run("INSERT INTO article_drafts (id, user_id, article_id, title, content) VALUES (1, 1, 99, 'd1', 'c1')");
    sqlDb.run("INSERT INTO article_drafts (id, user_id, article_id, title, content) VALUES (2, 1, 99, 'd2', 'c2')");
    // 新建文章草稿 (article_id IS NULL) 应允许同用户保留多条，不触发部分唯一索引误合并
    sqlDb.run("INSERT INTO article_drafts (id, user_id, article_id, title, content) VALUES (3, 1, NULL, 'new1', 'c3')");
    sqlDb.run("INSERT INTO article_drafts (id, user_id, article_id, title, content) VALUES (4, 1, NULL, 'new2', 'c4')");

    const scan1 = scanDuplicates(sqlDb);
    assert.equal(scan1.totalRemovableRows, 2);

    const execRes = executeDeduplication(sqlDb, { strategy: 'default', dryRun: false });
    assert.equal(execRes.totalDeletedRows, 2);
    assert.equal(execRes.totalReboundRows, 1);
    assert.equal(execRes.indexResults.every(item => item.ok), true);

    const msgs = queryAll(sqlDb, 'SELECT conversation_id FROM private_messages');
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].conversation_id, 10);

    const scan2 = scanDuplicates(sqlDb);
    assert.equal(scan2.totalRemovableRows, 0);
  } finally {
    setUseNativeSql(true);
    sqlDb.close();
  }
});
