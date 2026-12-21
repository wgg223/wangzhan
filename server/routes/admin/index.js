/**
 * 后台管理路由聚合入口
 * 职责：
 *   1. 全局鉴权链：isAuthenticated（必须登录）→ canAccessAdmin（必须可进后台）
 *      → doubleSubmitCookie（CSRF 双提交 Cookie，所有写操作需带 _csrf / X-CSRF-Token）；
 *   2. 注入模板变量 userPermissions（默认空数组）与 currentPath（侧边栏高亮）；
 *   3. 挂载全部后台子路由模块（各模块内部再按需叠加 hasPermission / isSuperAdmin）。
 * 说明：普通用户访问 /admin 根路径时重定向到 /admin/site-stats（仅超管可见仪表盘）。
 */
const express = require('express');
const router = express.Router();
const { isAuthenticated, canAccessAdmin, isAdmin, isSuperAdmin, hasPermission, hasPermKey } = require('../../middlewares/auth');
const { doubleSubmitCookie } = require('../../middlewares/security');

// 导入子路由模块
const dashboardRouter = require('./dashboard');
const activityLogsRouter = require('./activity-logs');
const settingsRouter = require('./settings');
const pagesRouter = require('./pages');
const articlesRouter = require('./articles');
const usersRouter = require('./users');
const permissionsRouter = require('./permissions');
const commentsRouter = require('./comments');
const profileRouter = require('./profile');
const novelsRouter = require('./novels');
const projectsRouter = require('./projects');
const resetRouter = require('./reset');
const imageShareRouter = require('./image-share');
const mediaRouter = require('./media');
const messagesRouter = require('./messages');
const settingsBasicRouter = require('./settings-basic');
const settingsAppearanceRouter = require('./settings-appearance');
const settingsSmtpRouter = require('./settings-smtp');
const settingsAgreementRouter = require('./settings-agreement');
const settingsPopupRouter = require('./settings-popup');
const systemUpdateRouter = require('./system-update');
const backupRouter = require('./backup');
const maintenanceRouter = require('./maintenance');
const siteStatsRouter = require('./site-stats');
const attachmentsRouter = require('./attachments');
const serverLogsRouter = require('./server-logs');
const promptsRouter = require('./prompts');
const aiImageRouter = require('./ai-image');
const aiChatRouter = require('./ai-chat');
const sharesRouter = require('./shares');
const spreadsheetsRouter = require('./spreadsheets');
const musicRouter = require('./music');

// ---------- Admin 全局中间件 ----------
router.use(isAuthenticated);
router.use(canAccessAdmin);

// multipart/form-data 请求在这里还没被 multer 解析，req.body 是 undefined，
// 读不到表单里的 _csrf 隐藏域，路由级校验会误判 403（小说保存/章节上传即此情况）。
// 以下路径改由 novels 路由在 multer 解析完成后自行调用 doubleSubmitCookie 校验。
const MULTIPART_CSRF_SELF_CHECK = new Set([
  '/novels/save',
  '/novels/upload-chapter',
  '/novels/batch-upload-chapters',
  '/novels/reupload-chapter'
]);

// CSRF 双提交 Cookie 防护：所有 admin 写操作需携带 _csrf 或 X-CSRF-Token
router.use((req, res, next) => {
  if (req.method === 'POST' && MULTIPART_CSRF_SELF_CHECK.has(req.path)) {
    return next();
  }
  doubleSubmitCookie(req, res, next);
});

// 注入侧边栏当前路径标识
router.use((req, res, next) => {
  // 确保 userPermissions 始终有默认值，防止 layout.ejs 报错
  if (!res.locals.userPermissions) {
    res.locals.userPermissions = [];
  }
  // req.path 在挂载于 /admin 的子路由内是相对路径（如 /users），
  // 需拼回 baseUrl 才能与 layout.ejs 中 isActive('/admin/xxx') 的全路径比较
  res.locals.currentPath = (req.baseUrl || '') + (req.path === '/' ? '' : req.path);
  next();
});

// ---------- 挂载子路由 ----------
router.use(siteStatsRouter);

// 非超管访问 /admin 时的智能入口落点：按所持权限依次跳转首个有权管理页
router.get('/', (req, res, next) => {
  if (req.session.user.role !== 'super_admin') {
    const userPerms = res.locals.userPermissions || [];
    const landingOrder = [
      ['site_stats.view', '/admin/site-stats'],
      ['permissions.approve', '/admin/my-approvals'],
      ['users.view', '/admin/users'],
      ['permissions.view', '/admin/permissions'],
      ['articles.view', '/admin/articles'],
      ['novels.view', '/admin/novels'],
      ['image-share.review', '/admin/image-share'],
      ['comments.manage', '/admin/comments'],
      ['messages.manage', '/admin/messages'],
      ['prompts.manage', '/admin/prompts'],
      ['pages.manage', '/admin/pages'],
      ['spreadsheet.manage', '/admin/spreadsheets'],
      ['shares.manage', '/admin/shares'],
      ['settings.manage', '/admin/settings/basic'],
      ['data.manage', '/admin/backup']
    ];
    for (const [pk, dest] of landingOrder) {
      if (hasPermKey(userPerms, pk)) {
        return res.redirect(dest);
      }
    }
    return res.redirect('/permissions/apply');
  }
  next();
});

router.use(dashboardRouter);
router.use(activityLogsRouter);
router.use(settingsRouter);
router.use(pagesRouter);
// ---------- 设置模块子路由（需 settings.manage 权限，与主 settings.js 对齐） ----------
router.use('/settings/basic', hasPermission('settings.manage'), settingsBasicRouter);
router.use('/settings/appearance', hasPermission('settings.manage'), settingsAppearanceRouter);
router.use('/settings/smtp', hasPermission('settings.manage'), settingsSmtpRouter);
router.use('/settings/agreement', hasPermission('settings.manage'), settingsAgreementRouter);
router.use('/settings/popup', hasPermission('settings.manage'), settingsPopupRouter);
router.use(musicRouter);
router.use(articlesRouter);
router.use(promptsRouter);
router.use(aiImageRouter);
router.use(aiChatRouter);
router.use('/attachments', attachmentsRouter);
router.use(usersRouter);
router.use(permissionsRouter);
router.use(commentsRouter);
router.use(profileRouter);
router.use(novelsRouter);
router.use(projectsRouter);
router.use(resetRouter);
router.use(imageShareRouter);
router.use(sharesRouter);
router.use(spreadsheetsRouter);
router.use(mediaRouter);
router.use(messagesRouter);
router.use('/system-update', isSuperAdmin, systemUpdateRouter);
router.use(backupRouter);
router.use(maintenanceRouter);
router.use(serverLogsRouter);

module.exports = router;
