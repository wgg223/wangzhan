/**
 * 前台公共页面与工具接口路由（Web 端最大路由模块）
 * 覆盖：
 *   - 首页/文章/页面/搜索/归档等前台浏览页；
 *   - 评论发表/点赞/收藏等互动接口；
 *   - 上传接口（文章封面、正文图片等）；
 *   - 站内通知、关注等社区能力；
 *   - 全局数据（导航、设置、标签云等）渲染辅助。
 * 说明：本文件各功能块已有 // ==== 分段注释，标注每个路由的职责；
 *       安全相关逻辑（权限中间件、XSS 过滤、上传白名单）在对应位置内联标注。
 */
const express = require('express');
const path = require('path');
const router = express.Router();
const { queryAll, queryOne, saveDatabase } = require('../../core/db/database');
const {
  isAuthenticated,
  canEditArticle,
  hasPermission,
  hasFrontendPermission,
  getUserPermKeys,
  resolveUserPermKeys,
  userCanAccess,
  hasPermKey
} = require('../../core/security/auth');
const { clearUploadDecisionCache } = require('../../core/security/upload-protect');
const { queryCache } = require('../../core/infra/cache');
const { createNotification } = require('../../core/infra/notify');
const { notifyAdmins } = require('../../core/infra/notify');
const { importCuratedPromptPack } = require('../ai-image/prompt-pack.service');
const { logActivity } = require('../../core/infra/activity');
const { getSettings } = require('../../core/utils/settings');
const { sanitize } = require('../../core/utils/html-sanitizer');
const { doubleSubmitCookie } = require('../../core/security/security');
const { marked } = require('marked');
const sanitizeHtml = require('sanitize-html');
const multer = require('multer');
const { fileToArticle, univerDocumentToHtml, MAX_IMPORT_BYTES } = require('./article-import');
const { handleRateLimitExceeded } = require('../../core/security/rate-limiter');
const { consumeVerifiedToken } = require('../../core/security/captcha-challenge');
const { cachedQuery } = require('../../core/utils/common');

// Markdown 渲染：marked 输出后过白名单净化，防存储型 XSS
function renderMarkdown(md) {
  if (!md) return '';
  const html = marked.parse(md);
  return sanitizeHtml(html, {
    allowedTags: ['p', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
      'table', 'thead', 'tbody', 'tr', 'th', 'td', 'em', 'strong', 'del', 'a', 'hr', 'img', 'span'],
    allowedAttributes: { a: ['href', 'target', 'rel'], img: ['src', 'alt'] },
    allowedSchemes: ['http', 'https', 'mailto']
  });
}

// 首页根路径 - 未登录游客可直接浏览；已登录用户按文章权限控制文章预览
router.get('/', (req, res) => {
  const db = req.db;

  const settings = getSettings(db);
  const canViewArticles = userCanAccess(req, 'articles.access');
  const articles = canViewArticles
    ? cachedQuery('home_articles', db,
      "SELECT * FROM articles WHERE status = 'published' AND (location = 'home' OR location = 'both') ORDER BY created_at DESC LIMIT 10")
    : [];
  const pages = cachedQuery('nav_pages', db,
    "SELECT * FROM pages WHERE status = 'published' AND parent_id = 0 ORDER BY sort_order ASC");
  let showcaseProjects = [];
  try {
    const pmService = require('../projects/pm.service');
    const sysRuntime = require('../projects/sys-runtime.service');
    const collabShowcases = pmService.listApprovedShowcases(db);
    const sysShowcases = sysRuntime.listHomeSystemProjects(db);
    showcaseProjects = [...collabShowcases, ...sysShowcases];
  } catch (e) {
    showcaseProjects = [];
  }

  res.render('frontend/index', {
    user: req.session.user || null,
    settings: settings,
    articles: articles,
    pages: pages,
    showcaseProjects: showcaseProjects
  });
});

// 首页（/home 重定向到 /）
router.get('/home', (req, res) => {
  res.redirect(301, '/');
});

// ============ AI 提示词库（需查询权限） ============
router.get('/ai-prompts', hasFrontendPermission('prompts.view'), (req, res) => {
  const db = req.db;
  const settings = getSettings(db);

  // 空库首次访问自动幂等导入 6 板块 × 12 分类 × 36 条精选提示词
  const secCntRow = queryOne(db, 'SELECT COUNT(*) AS cnt FROM prompt_sections');
  const prCntRow = queryOne(db, 'SELECT COUNT(*) AS cnt FROM prompts');
  if ((!secCntRow || !secCntRow.cnt) && (!prCntRow || !prCntRow.cnt)) {
    try {
      importCuratedPromptPack(db);
    } catch (seedErr) {
      console.warn('[prompts] 自动导入精选提示词包失败:', seedErr.message);
    }
  }

  const sections = cachedQuery('ai_prompts_sections', db,
    'SELECT * FROM prompt_sections WHERE is_active = 1 ORDER BY sort_order ASC, id ASC');
  const categories = cachedQuery('ai_prompts_categories', db,
    'SELECT * FROM prompt_categories WHERE is_active = 1 ORDER BY sort_order ASC, id ASC');
  const prompts = cachedQuery('ai_prompts_prompts', db,
    'SELECT id, category_id, title, content, excerpt FROM prompts WHERE is_active = 1 ORDER BY sort_order ASC, id ASC');

  let favoriteIds = [];
  if (req.session && req.session.user) {
    try {
      favoriteIds = queryAll(db, 'SELECT prompt_id FROM ai_prompt_favorites WHERE user_id = ?', [req.session.user.id])
        .map(r => r.prompt_id);
    } catch (e) {
      favoriteIds = [];
    }
  }
  const userPerms = res.locals.userPermissions || [];
  const isSuper = req.session && req.session.user && req.session.user.role === 'super_admin';
  const canChat = Boolean(req.session && req.session.user) && (isSuper || hasPermKey(userPerms, 'aichat.use'));
  const canImage = Boolean(req.session && req.session.user) && (isSuper || hasPermKey(userPerms, 'imagegen.use'));

  // 组装 section → category → prompt 树（prompt 携带已净化的 Markdown HTML）
  const catById = new Map();
  categories.forEach(c => catById.set(c.id, { id: c.id, name: c.name, description: c.description, prompts: [] }));
  prompts.forEach(p => {
    const c = catById.get(p.category_id);
    if (c) {
      c.prompts.push({ id: p.id, title: p.title, content: p.content, excerpt: p.excerpt || '', content_html: renderMarkdown(p.content) });
    }
  });
  const tree = sections.map(s => ({
    id: s.id,
    name: s.name,
    icon: s.icon,
    description: s.description,
    categories: categories.filter(c => c.section_id === s.id).map(c => catById.get(c.id)).filter(Boolean)
  }));

  res.render('frontend/ai-prompts', {
    layout: false,
    user: req.session.user || null,
    settings: settings,
    tree: tree,
    favoriteIds,
    canChat,
    canImage,
    stats: { sections: tree.length, categories: categories.length, prompts: prompts.length }
  });
});

// 收藏 / 取消收藏提示词（伴生表 ai_prompt_favorites）
router.post('/ai-prompts/api/favorite', isAuthenticated, hasFrontendPermission('prompts.view'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const promptId = parseInt(req.body && (req.body.prompt_id || req.body.promptId), 10);
  if (!promptId || promptId < 1) {
    return res.status(400).json({ error: '参数错误' });
  }
  const existsPrompt = queryOne(db, 'SELECT id FROM prompts WHERE id = ?', [promptId]);
  if (!existsPrompt) {
    return res.status(404).json({ error: '提示词不存在' });
  }
  const cur = queryOne(db, 'SELECT prompt_id FROM ai_prompt_favorites WHERE user_id = ? AND prompt_id = ?', [userId, promptId]);
  let favorite;
  if (cur) {
    db.run('DELETE FROM ai_prompt_favorites WHERE user_id = ? AND prompt_id = ?', [userId, promptId]);
    favorite = false;
  } else {
    db.run('INSERT OR IGNORE INTO ai_prompt_favorites (user_id, prompt_id) VALUES (?, ?)', [userId, promptId]);
    favorite = true;
  }
  saveDatabase();
  res.json({ success: true, promptId, favorite });
});

// ============ AI 提示词评论 API ============

// 获取某提示词的已审核评论
router.get('/ai-prompts/api/comments/:promptId', hasFrontendPermission('prompts.view'), (req, res) => {
  const db = req.db;
  const promptId = parseInt(req.params.promptId, 10);
  if (!promptId) {
    return res.status(400).json({ error: '参数错误' });
  }
  const prompt = queryOne(db, 'SELECT id FROM prompts WHERE id = ?', [promptId]);
  if (!prompt) {
    return res.status(404).json({ error: '提示词不存在' });
  }
  const comments = queryAll(db, `
    SELECT pc.*, u.username, u.avatar
    FROM prompt_comments pc
    LEFT JOIN users u ON pc.user_id = u.id
    WHERE pc.prompt_id = ? AND pc.status = 'approved'
    ORDER BY pc.created_at DESC, pc.id DESC
  `, [promptId]);
  res.json({ success: true, comments: comments });
});

// 发表评论（登录 + 查询权限；写入后待审核）
router.post('/ai-prompts/api/comments/:promptId', isAuthenticated, hasFrontendPermission('prompts.view'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const promptId = parseInt(req.params.promptId, 10);
  const content = (req.body && typeof req.body.content === 'string') ? req.body.content.trim() : '';

  if (!promptId) {
    return res.status(400).json({ error: '参数错误' });
  }
  if (!content) {
    return res.status(400).json({ error: '评论内容不能为空' });
  }
  if (content.length > 500) {
    return res.status(400).json({ error: '评论内容不能超过 500 字' });
  }
  if (getSettings(db).comment_captcha_enabled === '1') {
    const cToken = (req.body && req.body.captcha_token) || req.headers['x-captcha-token'] || '';
    if (!consumeVerifiedToken(req, String(cToken), 'comment')) {
      return handleRateLimitExceeded(req, res, {
        scope: 'comment',
        purpose: 'comment',
        message: '请先完成安全验证后再发表评论'
      });
    }
  }
  const prompt = queryOne(db, 'SELECT id, title FROM prompts WHERE id = ?', [promptId]);
  if (!prompt) {
    return res.status(404).json({ error: '提示词不存在' });
  }

  db.run("INSERT INTO prompt_comments (prompt_id, user_id, content, status) VALUES (?, ?, ?, 'pending')",
    [promptId, req.session.user.id, content]);
  saveDatabase();

  // 管理员待办通知：提示词评论待审核
  try {
    notifyAdmins(db, {
      type: 'admin_task',
      title: '新提示词评论待审核',
      content: '用户「' + req.session.user.username + '」评论了提示词《' + prompt.title + '》，等待审核。',
      targetType: 'admin_prompts',
      emailOnceKey: 'pending_prompt_comment',
      emailOnceWindowMs: 5 * 60 * 1000,
      emailDetails: [
        { label: '提示词', value: prompt.title },
        { label: '评论用户', value: req.session.user.username },
        { label: '评论内容', value: content }
      ],
      emailActionPath: '/admin/prompts',
      emailActionText: '前往审核'
    });
  } catch (notifyErr) {
    console.error('[prompts] 待审评论通知失败:', notifyErr.message);
  }

  logActivity(db, { user_id: req.session.user.id, username: req.session.user.username, action: 'create', target_type: 'prompt_comment', target_id: promptId, target_title: prompt.title, detail: '评论提示词：' + prompt.title, ip: req.ip });

  res.json({ success: true, message: '评论已提交，等待管理员审核' });
});

// 删除评论（仅作者或管理员）
router.post('/ai-prompts/api/comments/:id/delete', isAuthenticated, hasFrontendPermission('prompts.view'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const commentId = parseInt(req.params.id, 10);
  if (!commentId) {
    return res.status(400).json({ error: '参数错误' });
  }
  const comment = queryOne(db, 'SELECT * FROM prompt_comments WHERE id = ?', [commentId]);
  if (!comment) {
    return res.status(404).json({ error: '评论不存在' });
  }
  const me = req.session.user;
  const canDeleteComment = comment.user_id === me.id || me.role === 'super_admin' ||
    hasPermKey(getUserPermKeys(db, me.id), 'comments.manage');
  if (!canDeleteComment) {
    return res.status(403).json({ error: '无权删除此评论' });
  }
  db.run('DELETE FROM prompt_comments WHERE id = ?', [commentId]);
  saveDatabase();
  res.json({ success: true });
});

// ============ 前端文章管理（登录用户） ============
// 注意：具体路由（/new、/save）必须放在参数化路由（/:id）之前

// 新建文章页面（前端）
router.get('/articles/new', isAuthenticated, hasPermission('articles.create'), (req, res) => {
  const db = req.db;
  const settings = getSettings(db);

  res.render('frontend/article-editor', {
    user: req.session.user || null,
    settings: settings,
    article: null
  });
});

// 校验文章编辑/导入权限的辅助函数
function canWriteArticles(db, user) {
  if (!user) return false;
  if (user.role === 'super_admin') return true;
  const perms = getUserPermKeys(db, user.id);
  return hasPermKey(perms, 'articles.create') ||
    hasPermKey(perms, 'articles.edit.own') ||
    hasPermKey(perms, 'articles.edit.all');
}

// 保存文章（前端）
router.post('/articles/save', isAuthenticated, doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const { id, title, content, category, status, cover_image, location } = req.body;

  if (!title) {
    return res.status(400).json({ error: '文章标题不能为空' });
  }

  const me = req.session.user;
  const isSuperAdmin = me.role === 'super_admin';
  const userPermKeys = isSuperAdmin ? [] : getUserPermKeys(db, me.id);
  const canPublish = isSuperAdmin || hasPermKey(userPermKeys, 'articles.publish');
  const requestedStatus = status || 'published';
  const finalStatus = (requestedStatus === 'published' && !canPublish) ? 'draft' : requestedStatus;

  // 净化富文本，防止存储型 XSS（article-detail 页面原样输出正文）
  const safeContent = sanitize(content);

  let articleId = id;

  if (id) {
    if (!isSuperAdmin && !hasPermKey(userPermKeys, 'articles.edit.own')) {
      return res.status(403).json({ error: '您没有编辑文章的权限' });
    }
    const article = queryOne(db, 'SELECT * FROM articles WHERE id = ?', [id]);
    if (!article) {
      return res.status(404).json({ error: '文章不存在' });
    }
    if (!isSuperAdmin && !hasPermKey(userPermKeys, 'articles.edit.all') && article.author_id !== me.id) {
      return res.status(403).json({ error: '无权编辑此文章' });
    }
    const updateStatus = (requestedStatus === 'published' && !canPublish && article.status !== 'published')
      ? 'draft'
      : finalStatus;
    db.run('UPDATE articles SET title=?, content=?, category=?, location=?, status=?, cover_image=?, updated_at=CURRENT_TIMESTAMP WHERE id=?',
      [title, safeContent, category || '', location || 'home', updateStatus, cover_image || '', id]);
  } else {
    if (!isSuperAdmin && !hasPermKey(userPermKeys, 'articles.create')) {
      return res.status(403).json({ error: '您没有创建文章的权限' });
    }
    db.run('INSERT INTO articles (title, content, category, location, status, cover_image, author_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [title, safeContent, category || '', location || 'home', finalStatus, cover_image || '', me.id]);
    const newArticle = queryOne(db, 'SELECT id FROM articles WHERE title = ? AND author_id = ? ORDER BY id DESC LIMIT 1',
      [title, me.id]);
    if (newArticle) articleId = newArticle.id;
  }

  // 清除相关缓存（键格式为 prefix:sql:params，需按前缀清除）
  queryCache.deleteByPrefix('home_articles:');
  queryCache.deleteByPrefix('articles_list:');

  saveDatabase();
  clearUploadDecisionCache();

  // AJAX请求返回JSON（用于附件关联）
  if (req.xhr || req.headers['x-requested-with'] === 'XMLHttpRequest') {
    return res.json({ success: true, articleId: articleId });
  }

  res.redirect('/articles');
});

// ==== 文章导入：本地文件 / 在线文档 ====
// 支持 md/txt/html/docx/xlsx/xls/csv/json，服务端转成净化后的文章 HTML
const articleImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMPORT_BYTES, files: 1 }
});

router.post('/articles/import/file', isAuthenticated, doubleSubmitCookie, (req, res) => {
  if (!canWriteArticles(req.db, req.session.user)) {
    return res.status(403).json({ error: '您没有创建或编辑文章的权限' });
  }
  articleImportUpload.single('file')(req, res, async (err) => {
    if (err) {
      const message = err && err.code === 'LIMIT_FILE_SIZE' ? '文件超过 20MB 限制' : '文件上传失败，请重试';
      return res.status(400).json({ error: message });
    }
    if (!req.file) return res.status(400).json({ error: '请选择要导入的文件' });
    try {
      const result = await fileToArticle({ buffer: req.file.buffer, filename: req.file.originalname });
      res.json({ ok: true, title: result.title, html: result.html, format: result.format });
    } catch (e) {
      res.status(400).json({ error: e.message || '文件解析失败' });
    }
  });
});

router.get('/articles/import/documents', isAuthenticated, (req, res) => {
  const db = req.db;
  const documents = queryAll(db,
    "SELECT id, name, updated_at FROM spreadsheets WHERE created_by = ? AND doc_type = 'document' ORDER BY updated_at DESC LIMIT 100",
    [req.session.user.id]) || [];
  res.json({ ok: true, documents });
});

router.post('/articles/import/document', isAuthenticated, doubleSubmitCookie, (req, res) => {
  const db = req.db;
  if (!canWriteArticles(db, req.session.user)) {
    return res.status(403).json({ error: '您没有创建或编辑文章的权限' });
  }
  const id = Number(req.body && req.body.id);
  if (!id) return res.status(400).json({ error: '缺少文档 ID' });
  const row = queryOne(db, 'SELECT id, name, created_by, doc_type FROM spreadsheets WHERE id = ?', [id]);
  if (!row) return res.status(404).json({ error: '文档不存在' });
  if (row.doc_type !== 'document') return res.status(400).json({ error: '只能导入「文档」类型的在线文档' });
  const me = req.session.user;
  const canAccessDoc = row.created_by === me.id || me.role === 'super_admin' ||
    hasPermKey(getUserPermKeys(db, me.id), 'spreadsheet.manage');
  if (!canAccessDoc) {
    return res.status(403).json({ error: '无权访问该文档' });
  }
  let entry = null;
  try {
    const { loadDoc } = require('../office/spreadsheet-doc-store');
    entry = loadDoc(db, id);
  } catch (e) {
    console.error('[article-import] 读取在线文档失败:', e.message);
  }
  if (!entry || !entry.doc) return res.status(404).json({ error: '文档内容为空或读取失败' });
  try {
    const html = univerDocumentToHtml(entry.doc);
    res.json({ ok: true, html, title: row.name || '' });
  } catch (e) {
    res.status(400).json({ error: e.message || '文档转换失败' });
  }
});

// 编辑文章页面（前端）
router.get('/articles/:id/edit', isAuthenticated, canEditArticle, (req, res) => {
  const db = req.db;
  const settings = getSettings(db);
  const article = queryOne(db, 'SELECT * FROM articles WHERE id = ?', [req.params.id]);

  if (!article) {
    return res.status(404).render('frontend/error', {
      message: '文章不存在',
      error: '您访问的文章不存在或已被删除',
      settings: settings,
      user: req.session.user || null
    });
  }

  res.render('frontend/article-editor', {
    user: req.session.user || null,
    settings: settings,
    article: article
  });
});

// 文章列表（未登录游客可直接查询；已登录用户按 articles.access 校验）
router.get('/articles', hasFrontendPermission('articles.access'), (req, res) => {
  const db = req.db;

  const settings = getSettings(db);
  const articles = cachedQuery('articles_list', db,
    "SELECT a.*, u.username as author_name, u.uid as author_uid FROM articles a LEFT JOIN users u ON a.author_id = u.id WHERE a.status = 'published' AND (a.location = 'both' OR a.location = 'category' OR a.location = 'home') ORDER BY a.created_at DESC");

  // 获取当前登录用户的文章（含草稿）- 这个不缓存，因为是个人的
  let myArticles = [];
  if (req.session.user) {
    myArticles = queryAll(db, 'SELECT a.*, u.username as author_name FROM articles a LEFT JOIN users u ON a.author_id = u.id WHERE a.author_id = ? ORDER BY a.created_at DESC', [req.session.user.id]);
  }

  res.render('frontend/articles', {
    user: req.session.user || null,
    settings: settings,
    articles: articles,
    myArticles: myArticles
  });
});

// 文章详情（含评论）
router.get('/articles/:id', hasFrontendPermission('articles.detail.access'), (req, res) => {
  const db = req.db;

  const settings = getSettings(db);
  const article = queryOne(db, "SELECT a.*, u.username as author_name, u.uid as author_uid FROM articles a LEFT JOIN users u ON a.author_id = u.id WHERE a.id = ? AND a.status = 'published'", [req.params.id]);

  if (!article) {
    return res.status(404).render('frontend/error', {
      message: '文章不存在',
      error: '您访问的文章不存在或已被删除',
      settings: settings,
      user: req.session.user || null
    });
  }

  // 获取已审核的评论
  const comments = queryAll(db, `
    SELECT c.*, u.username as commenter_name 
    FROM comments c 
    LEFT JOIN users u ON c.user_id = u.id 
    WHERE c.article_id = ? AND c.status = 'approved' AND c.parent_id = 0
    ORDER BY c.created_at ASC
  `, [req.params.id]);

  // 获取子评论
  const allComments = queryAll(db, `
    SELECT c.*, u.username as commenter_name 
    FROM comments c 
    LEFT JOIN users u ON c.user_id = u.id 
    WHERE c.article_id = ? AND c.status = 'approved' AND c.parent_id > 0
    ORDER BY c.created_at ASC
  `, [req.params.id]);

  // 组织评论层级
  const commentMap = {};
  comments.forEach(c => {
    c.replies = [];
    commentMap[c.id] = c;
  });
  allComments.forEach(c => {
    if (commentMap[c.parent_id]) {
      commentMap[c.parent_id].replies.push(c);
    }
  });

  const attachments = queryAll(db,
    'SELECT * FROM article_attachments WHERE article_id = ? ORDER BY created_at ASC',
    [req.params.id]
  );

  res.render('frontend/article-detail', {
    user: req.session.user || null,
    settings: settings,
    article: article,
    comments: comments,
    attachments: attachments,
    error: req.query.error || null,
    success: req.query.success || null,
    currentUserId: req.session.user ? req.session.user.id : null
  });
});

// 提交评论（未登录游客与有权用户均可对已发布文章发表评论）
router.post('/articles/:id/comment', hasFrontendPermission('articles.detail.access'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const articleId = req.params.id;
  const { content, visitor_name, visitor_email, parent_id } = req.body;

  if (!content || content.trim().length === 0) {
    return res.redirect(`/articles/${articleId}?error=评论内容不能为空`);
  }

  if (content.trim().length > 2000) {
    return res.redirect(`/articles/${articleId}?error=评论内容不能超过2000字`);
  }

  if (getSettings(db).comment_captcha_enabled === '1') {
    const cToken = (req.body && req.body.captcha_token) || req.headers['x-captcha-token'] || '';
    if (!consumeVerifiedToken(req, String(cToken), 'comment')) {
      return res.redirect(`/articles/${articleId}?error=请先完成安全验证后再提交评论`);
    }
  }

  // 检查文章是否存在
  const article = queryOne(db, "SELECT id FROM articles WHERE id = ? AND status = 'published'", [articleId]);
  if (!article) {
    return res.status(404).render('frontend/error', {
      message: '文章不存在',
      error: '您访问的文章不存在或已被删除',
      user: req.session.user || null
    });
  }

  if (req.session.user) {
    // 登录用户评论 - 直接通过审核
    db.run("INSERT INTO comments (article_id, user_id, content, status, parent_id) VALUES (?, ?, ?, 'approved', ?)",
      [articleId, req.session.user.id, content.trim(), parent_id || 0]);

    // 触发通知 - 通知文章作者
    const articleInfo = queryOne(db, 'SELECT author_id, title FROM articles WHERE id = ?', [articleId]);
    if (articleInfo && articleInfo.author_id && articleInfo.author_id !== req.session.user.id) {
      createNotification(db, {
        userId: articleInfo.author_id,
        type: 'comment',
        title: '新评论',
        content: `用户 ${req.session.user.username} 评论了你的文章《${articleInfo.title}》`,
        fromUserId: req.session.user.id,
        targetType: 'article',
        targetId: String(articleId)
      });
    }

    // 如果是回复评论，还通知被回复的人
    const parentId = parseInt(parent_id) || 0;
    if (parentId > 0) {
      const parentComment = queryOne(db, 'SELECT user_id FROM comments WHERE id = ?', [parentId]);
      if (parentComment && parentComment.user_id && parentComment.user_id !== req.session.user.id) {
        createNotification(db, {
          userId: parentComment.user_id,
          type: 'comment_reply',
          title: '新回复',
          content: `用户 ${req.session.user.username} 回复了你的评论`,
          fromUserId: req.session.user.id,
          targetType: 'article',
          targetId: String(articleId)
        });
      }
    }
  } else {
    // 访客评论
    if (!visitor_name || !visitor_email) {
      return res.redirect(`/articles/${articleId}?error=访客评论需要填写姓名和邮箱`);
    }
    db.run("INSERT INTO comments (article_id, visitor_name, visitor_email, content, status, parent_id) VALUES (?, ?, ?, ?, 'pending', ?)",
      [articleId, visitor_name, visitor_email, content.trim(), parent_id || 0]);

    // 管理员待办通知：新访客评论待审核（站内每条都通知；邮件 5 分钟内合并一次，防垃圾评论轰炸邮箱）
    try {
      const articleMeta = queryOne(db, 'SELECT title FROM articles WHERE id = ?', [articleId]);
      notifyAdmins(db, {
        type: 'admin_task',
        title: '新评论待审核',
        content: '访客「' + visitor_name + '」在《' + ((articleMeta && articleMeta.title) || '文章') +
          '》发表评论，等待管理员审核。',
        targetType: 'admin_comments',
        emailOnceKey: 'pending_article_comment',
        emailOnceWindowMs: 5 * 60 * 1000,
        emailDetails: [
          { label: '文章', value: (articleMeta && articleMeta.title) || ('#' + articleId) },
          { label: '访客昵称', value: visitor_name },
          { label: '访客邮箱', value: visitor_email },
          { label: '评论内容', value: content.trim() }
        ],
        emailActionPath: '/admin/comments',
        emailActionText: '前往审核'
      });
    } catch (notifyErr) {
      console.error('[comments] 待审评论通知失败:', notifyErr.message);
    }
  }

  saveDatabase();
  const articleSuccessMsg = req.session.user ? '评论提交成功' : '评论提交成功，等待管理员审核';
  res.redirect(`/articles/${articleId}?success=${encodeURIComponent(articleSuccessMsg)}`);
});

// 动态页面（根据 slug）
router.get('/page/:slug', (req, res) => {
  const db = req.db;

  const settings = getSettings(db);
  const page = queryOne(db, "SELECT * FROM pages WHERE slug = ? AND status = 'published'", [req.params.slug]);

  if (!page) {
    return res.status(404).render('frontend/error', {
      message: '页面不存在',
      error: '您访问的页面不存在或已被删除',
      settings: settings,
      user: req.session.user || null
    });
  }

  res.render('frontend/page', {
    user: req.session.user || null,
    settings: settings,
    page: page
  });
});

// ============ 小说（需登录） ============
// 批量/拆分导入会把「第二章 练气六层」这类章节标记一起存进 title，
// 展示时若标题已带章节标记就不要再拼「第 N 章」，避免出现「第 2 章 · 第二章 …」。
const CHAPTER_TITLE_PREFIX = /^\s*(?:第\s*(?:\d+|[零〇一二三四五六七八九十百千万两]+)\s*[章节回卷篇]|chapter\s*\d+)/i;

function chapterLabel(chapter) {
  const title = String((chapter && chapter.title) || '').trim();
  const number = chapter && chapter.chapter_number;
  if (!title) return number ? `第 ${number} 章` : '';
  if (CHAPTER_TITLE_PREFIX.test(title)) return title;
  return number ? `第 ${number} 章 · ${title}` : title;
}

// 小说列表（需登录 + 小说访问权限）
router.get('/novels', isAuthenticated, hasFrontendPermission('novels.access'), (req, res) => {
  const db = req.db;
  const settings = getSettings(db);

  const novels = cachedQuery('novels_list', db, `
    SELECT n.*, u.username as uploader_name,
    (SELECT COUNT(*) FROM novel_chapters WHERE novel_id = n.id) as chapter_count
    FROM novels n
    LEFT JOIN users u ON n.uploaded_by = u.id
    WHERE n.status = 'published'
    ORDER BY n.created_at DESC
  `);

  res.render('frontend/novels', {
    user: req.session.user || null,
    settings: settings,
    novels: novels
  });
});

// 小说详情/阅读页（需登录+权限）
router.get('/novels/:id', hasFrontendPermission('novels.detail.access'), (req, res) => {
  const db = req.db;
  const settings = getSettings(db);

  const novel = queryOne(db, "SELECT * FROM novels WHERE id = ? AND status = 'published'", [req.params.id]);

  if (!novel) {
    return res.status(404).render('frontend/error', {
      message: '小说不存在',
      error: '您访问的小说不存在或已被删除',
      settings: settings,
      user: req.session.user || null
    });
  }

  const chapters = queryAll(db, 'SELECT * FROM novel_chapters WHERE novel_id = ? ORDER BY chapter_number ASC', [req.params.id]);

  res.render('frontend/novel-reader', {
    layout: false,
    user: req.session.user || null,
    settings: settings,
    novel: novel,
    chapters: chapters,
    currentChapter: null,
    chapterIndex: -1,
    chapterLabel
  });
});

// 小说章节阅读（含分页，需登录+权限）
router.get('/novels/:id/chapter/:chapterId', hasFrontendPermission('novels.detail.access'), (req, res) => {
  const db = req.db;
  const settings = getSettings(db);

  const novel = queryOne(db, "SELECT * FROM novels WHERE id = ? AND status = 'published'", [req.params.id]);

  if (!novel) {
    return res.status(404).render('frontend/error', {
      message: '小说不存在',
      error: '您访问的小说不存在或已被删除',
      settings: settings,
      user: req.session.user || null
    });
  }

  const chapters = queryAll(db, 'SELECT * FROM novel_chapters WHERE novel_id = ? ORDER BY chapter_number ASC', [req.params.id]);
  const currentChapter = queryOne(db, 'SELECT * FROM novel_chapters WHERE id = ? AND novel_id = ?', [req.params.chapterId, req.params.id]);

  if (!currentChapter) {
    return res.status(404).render('frontend/error', {
      message: '章节不存在',
      error: '您访问的章节不存在',
      settings: settings,
      user: req.session.user || null
    });
  }

  // 找当前章节索引
  const chapterIndex = chapters.findIndex(ch => ch.id === Number(req.params.chapterId));

  res.render('frontend/novel-reader', {
    layout: false,
    user: req.session.user || null,
    settings: settings,
    novel: novel,
    chapters: chapters,
    currentChapter: currentChapter,
    chapterIndex: chapterIndex,
    chapterLabel
  });
});

// ============ 站内信（用户端） ============

router.get('/messages', isAuthenticated, (req, res) => {
  const db = req.db;
  const settings = getSettings(db);
  const userId = req.session.user.id;

  const messages = queryAll(db, `
    SELECT m.id, m.from_user_id, m.to_user_id, m.title, m.content, m.is_read, m.is_popup, m.created_at,
      COALESCE(u.username, m.from_username) as from_username, l.url as link
    FROM internal_messages m
    LEFT JOIN users u ON m.from_user_id = u.id
    LEFT JOIN internal_message_links l ON l.message_id = m.id
    WHERE m.to_user_id = ?
    ORDER BY m.is_read ASC, m.created_at DESC
  `, [userId]);

  res.render('frontend/messages', {
    user: req.session.user,
    settings: settings,
    messages: messages
  });
});

router.get('/messages/unread-count', isAuthenticated, (req, res) => {
  const db = req.db;
  const count = queryOne(db,
    'SELECT COUNT(*) as count FROM internal_messages WHERE to_user_id = ? AND is_read = 0',
    [req.session.user.id]
  );
  res.json({ count: count ? count.count : 0 });
});

router.get('/messages/check-popup', isAuthenticated, (req, res) => {
  const db = req.db;
  const msg = queryOne(db,
    `SELECT m.*, l.url as link FROM internal_messages m
     LEFT JOIN internal_message_links l ON l.message_id = m.id
     WHERE m.to_user_id = ? AND m.is_read = 0 AND m.is_popup = 1
     ORDER BY m.created_at DESC LIMIT 1`,
    [req.session.user.id]
  );
  if (msg) {
    db.run('UPDATE internal_messages SET is_read = 1 WHERE id = ?', [msg.id]);
    saveDatabase();
    res.json({ hasPopup: true, message: { id: msg.id, title: msg.title, content: msg.content, link: msg.link || '' } });
  } else {
    res.json({ hasPopup: false });
  }
});

router.post('/messages/mark-read/:id', isAuthenticated, doubleSubmitCookie, (req, res) => {
  const db = req.db;
  db.run('UPDATE internal_messages SET is_read = 1 WHERE id = ? AND to_user_id = ?',
    [req.params.id, req.session.user.id]);
  saveDatabase();
  res.json({ success: true });
});

router.post('/messages/mark-all-read', isAuthenticated, doubleSubmitCookie, (req, res) => {
  const db = req.db;
  db.run('UPDATE internal_messages SET is_read = 1 WHERE to_user_id = ? AND is_read = 0',
    [req.session.user.id]);
  saveDatabase();
  res.json({ success: true });
});

router.post('/messages/delete/:id', isAuthenticated, doubleSubmitCookie, (req, res) => {
  const db = req.db;
  // 先校验归属，防止越权删除他人的跳转链接
  const msg = queryOne(db, 'SELECT id FROM internal_messages WHERE id = ? AND to_user_id = ?',
    [req.params.id, req.session.user.id]);
  if (msg) {
    db.run('DELETE FROM internal_message_links WHERE message_id = ?', [msg.id]);
    db.run('DELETE FROM internal_messages WHERE id = ?', [msg.id]);
    saveDatabase();
  }
  res.redirect('/messages');
});

// ============ 搜索功能（未登录游客与拥有文章浏览权的用户可使用） ============
router.get('/search', hasFrontendPermission('articles.access'), (req, res) => {
  const db = req.db;
  const settings = getSettings(db);
  const keyword = (req.query.q || '').trim();

  let articles = [];
  if (keyword && userCanAccess(req, 'articles.access')) {
    articles = queryAll(db, `
      SELECT a.*, u.username as author_name
      FROM articles a
      LEFT JOIN users u ON a.author_id = u.id
      WHERE a.status = 'published' AND (a.title LIKE ? OR a.content LIKE ?)
      ORDER BY a.created_at DESC
      LIMIT 50
    `, [`%${keyword}%`, `%${keyword}%`]);
  }

  res.render('frontend/search', {
    user: req.session.user || null,
    settings: settings,
    articles: articles,
    keyword: keyword
  });
});

// ============ 文章附件下载 ============
router.get('/attachments/download/:id', hasFrontendPermission('articles.detail.access'), (req, res) => {
  const db = req.db;
  const att = queryOne(db, 'SELECT * FROM article_attachments WHERE id = ?', [req.params.id]);

  if (!att) {
    return res.status(404).render('frontend/error', {
      message: '附件不存在',
      error: '您访问的附件不存在或已被删除',
      user: req.session.user || null,
      settings: res.locals.settings || {}
    });
  }

  const article = queryOne(db, 'SELECT id, status FROM articles WHERE id = ?', [att.article_id]);
  if (!article || article.status !== 'published') {
    return res.status(404).render('frontend/error', {
      message: '附件不可用',
      error: '该附件所属文章未发布',
      user: req.session.user || null,
      settings: res.locals.settings || {}
    });
  }

  const publicRoot = path.resolve(require('../../core/infra/app-root').publicDir);
  const relPath = String(att.file_path || '').replace(/^([/\\])+/, '');
  const filePath = path.resolve(publicRoot, relPath);
  if (!filePath.startsWith(publicRoot + path.sep)) {
    return res.status(403).render('frontend/error', {
      message: '非法文件路径',
      error: '附件路径越界',
      user: req.session.user || null,
      settings: res.locals.settings || {}
    });
  }
  if (!require('fs').existsSync(filePath)) {
    return res.status(404).render('frontend/error', {
      message: '文件不存在',
      error: '文件已被删除',
      user: req.session.user || null,
      settings: res.locals.settings || {}
    });
  }

  try {
    db.run('UPDATE article_attachments SET download_count = download_count + 1 WHERE id = ?', [att.id]);
    saveDatabase();
  } catch (e) { /* ignore */ }

  // 文件名净化：防止换行/控制字符注入 Content-Disposition 响应头
  const safeName = String(att.original_name || 'attachment').replace(/[\r\n\0]/g, '').slice(0, 255);
  res.download(filePath, safeName);
});

// ============ 社区主页 ============
router.get('/community', hasFrontendPermission('community.access'), (req, res) => {
  const db = req.db;
  const settings = getSettings(db);
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = 20;
  const offset = (page - 1) * limit;
  const filter = req.query.filter || 'all';

  const user = req.session && req.session.user ? req.session.user : null;
  const userKeys = resolveUserPermKeys(req);
  const isSuper = Boolean(user && user.role === 'super_admin');

  // 各子模块权限精确判定：没有对应权限的用户无法查看且无法在社区流中预览该子功能内容
  const canViewArticles = userCanAccess(req, 'articles.access');
  const canViewNovels = userCanAccess(req, 'novels.access');
  const canViewImages = userCanAccess(req, 'image-share.access');
  const canViewDynamics = userCanAccess(req, 'community.access');
  const canViewDynamicDetail = userCanAccess(req, 'community.detail.access');
  const canPublish = Boolean(user) && (isSuper || hasPermKey(userKeys, 'community.posts.create'));
  const canReviewImages = Boolean(user) && (isSuper || hasPermKey(userKeys, 'image-share.review'));

  const articleQuery = `
    SELECT 'article' as type, a.id, a.title as content, a.cover_image, a.created_at,
      NULL as images, 0 as like_count, 0 as comment_count,
      u.id as user_id, u.uid as user_uid, u.username, u.nickname, u.avatar
    FROM articles a
    JOIN users u ON a.author_id = u.id
    WHERE a.status = 'published'`;

  const novelQuery = `
    SELECT 'novel' as type, n.id, n.title as content, n.cover_image, n.created_at,
      NULL as images, 0 as like_count, 0 as comment_count,
      u.id as user_id, u.uid as user_uid, u.username, u.nickname, u.avatar
    FROM novels n
    JOIN users u ON n.uploaded_by = u.id
    WHERE n.status = 'published'`;

  // 修复图片可见性泄漏：私密/仅指定用户可见图片绝不在社区流中向无关用户展示预览
  let imageVisClause = '';
  const imageParams = [];
  if (!canReviewImages) {
    if (user) {
      imageVisClause = " AND (i.visibility IS NULL OR i.visibility = '' OR i.visibility = 'public' OR i.user_id = ? OR (i.visibility = 'selected' AND EXISTS (SELECT 1 FROM json_each(i.allowed_user_ids) WHERE CAST(value AS TEXT) = ?)))";
      imageParams.push(user.id, String(user.id));
    } else {
      imageVisClause = " AND (i.visibility IS NULL OR i.visibility = '' OR i.visibility = 'public')";
    }
  }
  const imageQuery = `
    SELECT 'image' as type, i.id, i.title as content, i.url as cover_image, i.created_at,
      NULL as images, 0 as like_count, 0 as comment_count,
      u.id as user_id, u.uid as user_uid, u.username, u.nickname, u.avatar
    FROM images i
    JOIN users u ON i.user_id = u.id
    WHERE i.status = 1${imageVisClause}`;

  const postQuery = `
    SELECT 'dynamic' as type, p.id, substr(p.content, 1, 200) as content, NULL as cover_image, p.created_at,
      p.images, p.like_count, p.comment_count,
      u.id as user_id, u.uid as user_uid, u.username, u.nickname, u.avatar
    FROM community_posts p
    JOIN users u ON p.user_id = u.id
    WHERE p.status = 'published'`;

  const branches = [];
  const queryParams = [];
  let deniedFilterPerm = null;

  if (filter === 'article') {
    if (canViewArticles) {
      branches.push(articleQuery);
    } else {
      deniedFilterPerm = { permKey: 'articles.access', label: '文章' };
    }
  } else if (filter === 'novel') {
    if (canViewNovels) {
      branches.push(novelQuery);
    } else {
      deniedFilterPerm = { permKey: 'novels.access', label: '小说' };
    }
  } else if (filter === 'image') {
    if (canViewImages) {
      branches.push(imageQuery);
      queryParams.push(...imageParams);
    } else {
      deniedFilterPerm = { permKey: 'image-share.access', label: '图片分享' };
    }
  } else if (filter === 'dynamic') {
    if (canViewDynamics) {
      branches.push(postQuery);
    } else {
      deniedFilterPerm = { permKey: 'community.access', label: '社区动态' };
    }
  } else {
    if (canViewArticles) branches.push(articleQuery);
    if (canViewNovels) branches.push(novelQuery);
    if (canViewImages) {
      branches.push(imageQuery);
      queryParams.push(...imageParams);
    }
    if (canViewDynamics) branches.push(postQuery);
  }

  let feedItems = [];
  if (branches.length > 0) {
    const unionSQL = branches.join(' UNION ALL ');
    try {
      feedItems = queryAll(db,
        `SELECT * FROM (${unionSQL}) ORDER BY created_at DESC LIMIT ? OFFSET ?`,
        [...queryParams, limit, offset]
      );
    } catch (err) {
      console.error('[社区] 查询失败:', err.message);
      feedItems = [];
    }
  }

  res.render('frontend/community', {
    user: user,
    settings: settings,
    feed: feedItems || [],
    page: page,
    hasMore: (feedItems || []).length === limit,
    filter: filter,
    canPublish: canPublish,
    canViewDynamicDetail: canViewDynamicDetail,
    allowedFilters: {
      article: canViewArticles,
      novel: canViewNovels,
      image: canViewImages,
      dynamic: canViewDynamics
    },
    deniedFilterPerm: deniedFilterPerm
  });
});

// ============ 动态详情页 ============
router.get('/community/post/:id', hasFrontendPermission('community.detail.access'), (req, res) => {
  const db = req.db;
  const settings = getSettings(db);
  const postId = parseInt(req.params.id);
  const user = req.session && req.session.user ? req.session.user : null;

  try {
    const post = queryOne(db,
      `SELECT p.*, u.username, u.nickname, u.avatar, u.uid as user_uid
       FROM community_posts p
       JOIN users u ON p.user_id = u.id
       WHERE p.id = ?`,
      [postId]
    );

    const userKeys = resolveUserPermKeys(req);
    const canViewNonPublished = Boolean(user && (
      user.role === 'super_admin' ||
      (post && post.user_id === user.id) ||
      hasPermKey(userKeys, 'comments.manage') ||
      hasPermKey(userKeys, 'community.notifications.manage')
    ));
    if (!post || (post.status !== 'published' && !canViewNonPublished)) {
      return res.status(404).render('frontend/error', {
        message: '动态不存在',
        error: '您查看的动态已被删除或不存在',
        user: user,
        settings: settings
      });
    }

    // 获取评论
    const comments = queryAll(db,
      `SELECT c.*, u.username, u.nickname, u.avatar, u.uid as user_uid
       FROM community_post_comments c
       JOIN users u ON c.user_id = u.id
       WHERE c.post_id = ? AND c.status = 'approved'
       ORDER BY c.created_at ASC`,
      [postId]
    );

    // 检查当前用户是否点赞
    let isLiked = false;
    if (user) {
      const like = queryOne(db,
        'SELECT id FROM content_likes WHERE user_id = ? AND target_type = ? AND target_id = ?',
        [user.id, 'community_post', postId]
      );
      isLiked = Boolean(like);
    }

    res.render('frontend/community-post-detail', {
      user: user,
      settings: settings,
      post: post,
      comments: comments || [],
      isLiked: isLiked
    });
  } catch (err) {
    console.error('[社区] 动态详情查询失败:', err.message);
    res.status(500).render('frontend/error', {
      message: '加载失败',
      error: '动态详情加载失败，请稍后重试',
      user: user,
      settings: settings
    });
  }
});

// ============ 用户个人主页 ============
router.get('/user/:id', (req, res) => {
  const db = req.db;
  const settings = getSettings(db);
  const param = req.params.id;
  const currentUserId = req.session && req.session.user ? req.session.user.id : null;

  // 支持通过 uid 或数字 id 查找
  let profileUser;
  if (/^\d+$/.test(param)) {
    profileUser = queryOne(db,
      'SELECT id, uid, username, nickname, avatar, bio, created_at FROM users WHERE id = ?',
      [parseInt(param)]
    );
  } else {
    profileUser = queryOne(db,
      'SELECT id, uid, username, nickname, avatar, bio, created_at FROM users WHERE uid = ?',
      [param.toUpperCase()]
    );
  }
  if (!profileUser) {
    return res.status(404).render('frontend/error', {
      message: '用户不存在',
      error: '您访问的用户不存在',
      user: req.session ? req.session.user : null,
      settings: settings
    });
  }

  const profileUserId = profileUser.id;

  const isFollowing = currentUserId ? Boolean(queryOne(db,
    'SELECT id FROM user_follows WHERE follower_id = ? AND following_id = ?',
    [currentUserId, profileUserId]
  )) : false;

  const followerCount = queryOne(db,
    'SELECT COUNT(*) as count FROM user_follows WHERE following_id = ?', [profileUserId]
  ) ? queryOne(db, 'SELECT COUNT(*) as count FROM user_follows WHERE following_id = ?', [profileUserId]).count : 0;

  const followingCount = queryOne(db,
    'SELECT COUNT(*) as count FROM user_follows WHERE follower_id = ?', [profileUserId]
  ) ? queryOne(db, 'SELECT COUNT(*) as count FROM user_follows WHERE follower_id = ?', [profileUserId]).count : 0;

  const canViewProfileArticles = Boolean(
    userCanAccess(req, 'articles.access') || (currentUserId && currentUserId === profileUserId)
  );
  const articles = canViewProfileArticles
    ? queryAll(db,
      'SELECT id, title, created_at FROM articles WHERE author_id = ? AND status = ? ORDER BY created_at DESC LIMIT 10',
      [profileUserId, 'published']
    )
    : [];

  res.render('frontend/user-profile', {
    user: req.session ? req.session.user : null,
    settings: settings,
    profileUser: profileUser,
    isFollowing: isFollowing,
    followerCount: followerCount,
    followingCount: followingCount,
    articles: articles,
    canViewProfileArticles: canViewProfileArticles
  });
});

// ============ 聊天页面 ============
router.get('/chat', isAuthenticated, (req, res) => {
  const db = req.db;
  const settings = getSettings(db);

  res.render('frontend/chat-list', {
    user: req.session.user,
    settings: settings
  });
});

router.get('/chat/:id', isAuthenticated, (req, res) => {
  const db = req.db;
  const settings = getSettings(db);
  const convId = parseInt(req.params.id);
  const userId = req.session.user.id;

  const conv = queryOne(db,
    'SELECT * FROM conversations WHERE id = ? AND (user1_id = ? OR user2_id = ?)',
    [convId, userId, userId]
  );
  if (!conv) {
    return res.redirect('/chat');
  }

  const otherUserId = conv.user1_id === userId ? conv.user2_id : conv.user1_id;
  const otherUser = queryOne(db, 'SELECT id, uid, username, nickname, avatar FROM users WHERE id = ?', [otherUserId]);

  res.render('frontend/chat', {
    user: req.session.user,
    settings: settings,
    conversation: conv,
    otherUser: otherUser
  });
});

module.exports = router;
