/**
 * 小说管理路由（后台）
 * 能力：
 *   GET  /admin/novels                       —— 小说列表（含章节数）
 *   GET  /admin/novels/new                   —— 新建小说编辑器
 *   GET  /admin/novels/edit/:id              —— 编辑小说（含章节列表）
 *   POST /admin/novels/save                  —— 保存/更新小说（封面可选上传）
 *   POST /admin/novels/upload-chapter        —— 单文件上传章节（TXT/JSON，自动提取标题）
 *   POST /admin/novels/batch-upload-chapters —— 批量上传章节（≤100个）
 *   POST /admin/novels/delete-chapter/:id    —— 删除章节（同时删文件）
 *   POST /admin/novels/batch-delete-chapters —— 批量删除章节
 *   POST /admin/novels/reupload-chapter/:id  —— 重新上传章节内容
 *   POST /admin/novels/delete/:id            —— 删除整本小说及其章节文件
 * 安全要点：上传经 novelUpload/imageUpload 白名单过滤；删除文件走 fsSafe.safeUnlinkSync
 *           （限制在 public 目录内，防路径穿越）。
 */

const express = require('express');
const router = express.Router();
const path = require('path');
const { isAuthenticated, hasPermission, hasAnyPermission, hasPermKey } = require('../../../core/security/auth');
const { clearUploadDecisionCache } = require('../../../core/security/upload-protect');
const { saveDatabase, queryAll, queryOne } = require('../../../core/db/database');
const { logActivity } = require('../../../core/infra/activity');
const { readTextFileContent } = require('../../../core/utils/file-utils');
const fsSafe = require('../../../core/utils/fs-safe');
const { novelUpload, imageUpload, verifyUploadedMagicBytes, MAX_NOVEL_BATCH_FILES, MAX_NOVEL_BATCH_TOTAL_BYTES } = require('./upload');
const { doubleSubmitCookie } = require('../../../core/security/security');
const { renderError } = require('../../../core/utils/response');

function cleanupUploadedFiles(req) {
  const seen = new Set();
  const remove = (p) => {
    if (!p || seen.has(p)) return;
    seen.add(p);
    fsSafe.safeUnlinkSync(p);
  };
  if (req && req.file && req.file.path) remove(req.file.path);
  if (req && Array.isArray(req.files)) {
    req.files.forEach(f => {
      if (f && f.path) remove(f.path);
    });
  }
  if (req && Array.isArray(req._batchTrackedPaths)) {
    req._batchTrackedPaths.forEach(remove);
    req._batchTrackedPaths.length = 0;
  }
}

// multipart 表单的 _csrf 隐藏域只有 multer 解析后才进入 req.body。
// admin 路由级 CSRF 已对这里的 4 个上传路径放行（见 admin/index.js），
// 由本函数在上传解析完成后补做校验，失败时立即清理已落盘文件。
function csrfAfterUpload(uploadMiddleware) {
  const maxMultipartBytes = MAX_NOVEL_BATCH_TOTAL_BYTES + 2 * 1024 * 1024;
  return function (req, res, next) {
    const contentLength = Number(req.headers && req.headers['content-length']);
    if (Number.isFinite(contentLength) && contentLength > maxMultipartBytes) {
      return res.status(413).json({ error: '单次批量上传总大小超出 50MB 上限' });
    }
    uploadMiddleware(req, res, function (err) {
      if (err) {
        cleanupUploadedFiles(req);
        const isTooLarge = err.status === 413 || err.code === 'LIMIT_BATCH_TOTAL_SIZE' || err.code === 'LIMIT_FILE_SIZE';
        return res.status(isTooLarge ? 413 : 400).json({ error: '文件上传失败: ' + err.message });
      }
      let csrfPassed = false;
      doubleSubmitCookie(req, res, () => { csrfPassed = true; });
      if (!csrfPassed) {
        cleanupUploadedFiles(req);
        return;
      }
      next();
    });
  };
}

// ============ 小说管理 ============

// 小说列表：拥有 novels.edit.all/delete.all（含 novels.manage）看全部，其余仅看自己上传的
router.get('/novels', isAuthenticated, hasAnyPermission(['novels.view', 'novels.create', 'novels.edit.own', 'novels.edit.all', 'novels.delete.own', 'novels.delete.all', 'novels.chapters.manage', 'novels.manage'], 'novels.view'), (req, res) => {
  const db = req.db;
  const userPermKeys = res.locals.userPermissions || [];
  const canSeeAll = req.session.user.role === 'super_admin' ||
    hasPermKey(userPermKeys, 'novels.edit.all') ||
    hasPermKey(userPermKeys, 'novels.delete.all') ||
    hasPermKey(userPermKeys, 'novels.chapters.manage');
  const novels = canSeeAll
    ? queryAll(db, `
        SELECT n.*, u.username as uploader_name,
        (SELECT COUNT(*) FROM novel_chapters WHERE novel_id = n.id) as chapter_count
        FROM novels n
        LEFT JOIN users u ON n.uploaded_by = u.id
        ORDER BY n.created_at DESC
      `)
    : queryAll(db, `
        SELECT n.*, u.username as uploader_name,
        (SELECT COUNT(*) FROM novel_chapters WHERE novel_id = n.id) as chapter_count
        FROM novels n
        LEFT JOIN users u ON n.uploaded_by = u.id
        WHERE n.uploaded_by = ?
        ORDER BY n.created_at DESC
      `, [req.session.user.id]);

  res.render('admin/novels', {
    user: req.session.user,
    novels: novels,
    settings: res.locals.settings || {}
  });
});

// 新建小说页（novel=null 表示新建模式）
router.get('/novels/new', isAuthenticated, hasPermission('novels.create'), (req, res) => {
  res.render('admin/novel-editor', {
    user: req.session.user,
    novel: null,
    settings: res.locals.settings || {}
  });
});

// 编辑小说页（带章节列表；校验归属或 edit.all）
router.get('/novels/edit/:id', isAuthenticated, hasAnyPermission(['novels.edit.own', 'novels.chapters.manage', 'novels.manage'], 'novels.edit.own'), (req, res) => {
  const db = req.db;
  const novel = queryOne(db, 'SELECT * FROM novels WHERE id = ?', [req.params.id]);
  const chapters = queryAll(db, 'SELECT * FROM novel_chapters WHERE novel_id = ? ORDER BY chapter_number ASC', [req.params.id]);

  if (!novel) {
    return renderError(res, 404, '小说不存在', req);
  }

  const userPermKeys = res.locals.userPermissions || [];
  const canEditAny = req.session.user.role === 'super_admin' ||
    hasPermKey(userPermKeys, 'novels.edit.all') ||
    hasPermKey(userPermKeys, 'novels.chapters.manage');
  if (!canEditAny && novel.uploaded_by !== req.session.user.id) {
    return renderError(res, 403, '权限不足', req, '您只能编辑自己上传的小说');
  }

  res.render('admin/novel-editor', {
    user: req.session.user,
    novel: novel,
    chapters: chapters,
    settings: res.locals.settings || {}
  });
});

// 保存小说（有 id 则校验 novels.edit.own，否则校验 novels.create；封面可选上传）
router.post('/novels/save', isAuthenticated, hasAnyPermission(['novels.create', 'novels.edit.own', 'novels.edit.all', 'novels.manage'], 'novels.create'), imageUpload.single('cover_image'), doubleSubmitCookie, verifyUploadedMagicBytes(['jpeg', 'png', 'gif', 'webp']), (req, res) => {
  try {
    const db = req.db;
    const { id, title, author, description, status } = req.body;
    const userPermKeys = res.locals.userPermissions || [];
    const isSuper = req.session.user.role === 'super_admin';

    if (!title) {
      if (req.file && req.file.path) fsSafe.safeUnlinkSync(req.file.path);
      return res.status(400).json({ error: '小说标题不能为空' });
    }

    let cover_image = req.body.cover_image || '';
    if (req.file) {
      cover_image = '/uploads/images/' + req.file.filename;
    }

    if (id) {
      if (!isSuper && !hasPermKey(userPermKeys, 'novels.edit.own')) {
        if (req.file && req.file.path) fsSafe.safeUnlinkSync(req.file.path);
        return res.status(403).json({ error: '您没有编辑小说的权限' });
      }
      const existing = queryOne(db, 'SELECT uploaded_by FROM novels WHERE id = ?', [id]);
      if (existing && !isSuper && !hasPermKey(userPermKeys, 'novels.edit.all') && existing.uploaded_by !== req.session.user.id) {
        if (req.file && req.file.path) fsSafe.safeUnlinkSync(req.file.path);
        return res.status(403).json({ error: '无权编辑此小说' });
      }
      db.run('UPDATE novels SET title=?, author=?, description=?, cover_image=?, status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?',
        [title, author || '', description || '', cover_image, status || 'published', id]);
    } else {
      if (!isSuper && !hasPermKey(userPermKeys, 'novels.create')) {
        if (req.file && req.file.path) fsSafe.safeUnlinkSync(req.file.path);
        return res.status(403).json({ error: '您没有创建小说的权限' });
      }
      db.run('INSERT INTO novels (title, author, description, cover_image, status, uploaded_by) VALUES (?, ?, ?, ?, ?, ?)',
        [title, author || '', description || '', cover_image, status || 'published', req.session.user.id]);
    }

    saveDatabase();
    clearUploadDecisionCache();
    logActivity(db, { user_id: req.session.user.id, username: req.session.user.username, action: id ? 'update' : 'create', target_type: 'novel', target_id: id || null, target_title: title, detail: (id ? '更新' : '创建') + '小说：' + title, ip: req.ip });
    res.redirect('/admin/novels');
  } catch (err) {
    console.error('❌ novels/save 错误:', err.message);
    res.status(500).json({ error: '保存小说失败: ' + err.message });
  }
});

// 单文件上传章节：读取文本内容入库，章节号自动递增
router.post('/novels/upload-chapter', isAuthenticated, hasPermission('novels.chapters.manage'), csrfAfterUpload(novelUpload.single('chapter_file')), (req, res) => {
  const db = req.db;
  const { novel_id, chapter_title } = req.body;

  if (!req.file) {
    return res.status(400).json({ error: '请上传TXT文件' });
  }

  if (!novel_id) {
    cleanupUploadedFiles(req);
    return res.status(400).json({ error: '小说ID不能为空' });
  }

  const novelInfo = queryOne(db, 'SELECT title FROM novels WHERE id = ?', [novel_id]);
  if (!novelInfo) {
    cleanupUploadedFiles(req);
    return res.status(404).json({ error: '小说不存在' });
  }

  // 读取上传的文本文件内容（自动探测 UTF-8/GBK 编码）
  const filePath = path.join(__dirname, '../../../../public/uploads/novels', req.file.filename);
  let content = '';
  try {
    content = readTextFileContent(filePath);
  } catch (err) {
    cleanupUploadedFiles(req);
    return res.status(500).json({ error: '读取文件失败' });
  }

  // 章节号 = 现有最大章节号 + 1
  const maxChapter = queryOne(db, 'SELECT MAX(chapter_number) as max_num FROM novel_chapters WHERE novel_id = ?', [novel_id]);
  const chapterNumber = (maxChapter?.max_num || 0) + 1;

  const chapterTitle = chapter_title || path.parse(req.file.originalname).name;
  const relativePath = '/uploads/novels/' + req.file.filename;

  try {
    db.run('INSERT INTO novel_chapters (novel_id, title, file_path, content, chapter_number, file_size) VALUES (?, ?, ?, ?, ?, ?)',
      [novel_id, chapterTitle, relativePath, content, chapterNumber, req.file.size]);
    saveDatabase();
  } catch (err) {
    cleanupUploadedFiles(req);
    return res.status(500).json({ error: '保存章节失败' });
  }

  logActivity(db, { user_id: req.session.user.id, username: req.session.user.username, action: 'create', target_type: 'novel_chapter', target_id: null, target_title: novelInfo.title + ' - ' + chapterTitle, detail: '上传小说章节：' + novelInfo.title + ' -> ' + chapterTitle, ip: req.ip });
  res.redirect('/admin/novels/edit/' + novel_id);
});

// 批量上传章节（≤50 个文件、总体积 ≤50MB；自动从正文提取章节标题）
router.post('/novels/batch-upload-chapters', isAuthenticated, hasPermission('novels.chapters.manage'), csrfAfterUpload(novelUpload.array('chapter_files', MAX_NOVEL_BATCH_FILES)), (req, res) => {
  const committedPaths = new Set();
  try {
    const db = req.db;
    const { novel_id } = req.body;

    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ error: '请选择要上传的TXT文件' });
    }

    const totalBytes = req.files.reduce((sum, f) => sum + (Number(f && f.size) || 0), 0);
    if (totalBytes > MAX_NOVEL_BATCH_TOTAL_BYTES) {
      cleanupUploadedFiles(req);
      return res.status(413).json({ error: '单次批量上传总大小超出 50MB 上限' });
    }

    if (!novel_id) {
      cleanupUploadedFiles(req);
      return res.status(400).json({ error: '小说ID不能为空' });
    }

    const novelInfo = queryOne(db, 'SELECT title FROM novels WHERE id = ?', [novel_id]);
    if (!novelInfo) {
      cleanupUploadedFiles(req);
      return res.status(404).json({ error: '小说不存在' });
    }

    const maxChapter = queryOne(db, 'SELECT MAX(chapter_number) as max_num FROM novel_chapters WHERE novel_id = ?', [novel_id]);
    let chapterNumber = (maxChapter?.max_num || 0) + 1;

    const results = { success: [], errors: [] };

    // 逐个文件处理：读内容 → 提取标题 → 入库
    req.files.forEach((file) => {
      try {
        const filePath = path.join(__dirname, '../../../../public/uploads/novels', file.filename);
        let content = readTextFileContent(filePath);

        // 章节标题自动提取：优先匹配「第N章/节/卷/篇/部分」，其次英文 Chapter N，再退回首行/文件名
        let chapterTitle = '';
        const titleMatch = content.match(/(第[\s]*(?:\d+|[一二三四五六七八九十百千万]+)[\s]*(?:章|节|卷|篇|部分)[\s]*[^\n]{0,50})/);
        if (titleMatch) {
          chapterTitle = titleMatch[1].trim();
        } else {
          const enMatch = content.match(/(?:Chapter|CHAPTER|chapter)\s*\d+[^\n]{0,50}/);
          if (enMatch) {
            chapterTitle = enMatch[0].trim();
          } else {
            const lines = content.split('\n').filter(l => l.trim().length > 0);
            if (lines.length > 0 && lines[0].length < 100) {
              chapterTitle = lines[0].trim();
            } else {
              chapterTitle = path.parse(file.originalname).name;
            }
          }
        }

        const relativePath = '/uploads/novels/' + file.filename;

        db.run('INSERT INTO novel_chapters (novel_id, title, file_path, content, chapter_number, file_size) VALUES (?, ?, ?, ?, ?, ?)',
          [novel_id, chapterTitle, relativePath, content, chapterNumber, file.size]);

        committedPaths.add(file.path);
        results.success.push({ originalName: file.originalname, title: chapterTitle, chapterNumber: chapterNumber });
        chapterNumber++;
      } catch (err) {
        if (file && file.path) fsSafe.safeUnlinkSync(file.path);
        results.errors.push({ originalName: file.originalname, error: err.message });
      }
    });

    saveDatabase();

    logActivity(db, { user_id: req.session.user.id, username: req.session.user.username, action: 'create', target_type: 'novel_chapter', target_id: null, target_title: novelInfo.title + ' 批量上传', detail: '批量上传 ' + results.success.length + ' 个章节到小说：' + novelInfo.title, ip: req.ip });

    if (results.errors.length === 0) {
      res.json({ success: true, message: '成功上传 ' + results.success.length + ' 个章节', results });
    } else {
      res.json({ success: true, message: '上传完成：' + results.success.length + ' 成功，' + results.errors.length + ' 失败', results });
    }
  } catch (err) {
    if (Array.isArray(req.files)) {
      req.files.forEach(f => {
        if (f && f.path && !committedPaths.has(f.path)) fsSafe.safeUnlinkSync(f.path);
      });
    }
    console.error('❌ Batch upload error:', err);
    return res.status(500).json({ error: '服务器处理上传时发生错误: ' + err.message });
  }
});

// 删除单个章节（连同上传的文件）
router.post('/novels/delete-chapter/:id', isAuthenticated, hasPermission('novels.chapters.manage'), (req, res) => {
  const db = req.db;
  const chapter = queryOne(db, 'SELECT * FROM novel_chapters WHERE id = ?', [req.params.id]);

  if (!chapter) {
    return res.status(404).json({ error: '章节不存在' });
  }

  const filePath = path.join(__dirname, '../../../../public', chapter.file_path);
  fsSafe.safeUnlinkSync(filePath);

  db.run('DELETE FROM novel_chapters WHERE id = ?', [req.params.id]);
  saveDatabase();
  logActivity(db, { user_id: req.session.user.id, username: req.session.user.username, action: 'delete', target_type: 'novel_chapter', target_id: chapter.id, target_title: chapter.title, detail: '删除小说章节：' + chapter.title, ip: req.ip });
  res.redirect('/admin/novels/edit/' + chapter.novel_id);
});

// 批量删除章节（逐个校验存在性；失败计数）
router.post('/novels/batch-delete-chapters', isAuthenticated, hasPermission('novels.chapters.manage'), (req, res) => {
  const db = req.db;
  const { ids, novel_id } = req.body;

  if (!ids || !Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: '请选择要删除的章节' });
  }

  let deletedCount = 0;
  let failCount = 0;

  ids.forEach(id => {
    const chapter = queryOne(db, 'SELECT * FROM novel_chapters WHERE id = ?', [id]);
    if (!chapter) {
      failCount++;
      return;
    }

    const filePath = path.join(__dirname, '../../../../public', chapter.file_path);
    fsSafe.safeUnlinkSync(filePath);

    db.run('DELETE FROM novel_chapters WHERE id = ?', [id]);
    deletedCount++;
  });

  saveDatabase();

  const novelInfo = queryOne(db, 'SELECT title FROM novels WHERE id = ?', [novel_id]);
  if (novelInfo) {
    logActivity(db, {
      user_id: req.session.user.id,
      username: req.session.user.username,
      action: 'delete',
      target_type: 'novel_chapter',
      target_id: null,
      target_title: novelInfo.title,
      detail: '批量删除 ' + deletedCount + ' 个章节（小说：' + novelInfo.title + '）',
      ip: req.ip
    });
  }

  res.json({ success: true, message: '成功删除 ' + deletedCount + ' 个章节' + (failCount > 0 ? '，' + failCount + ' 个失败' : '') });
});

// 重新上传章节内容（替换文件与正文）
router.post('/novels/reupload-chapter/:id', isAuthenticated, hasPermission('novels.chapters.manage'), csrfAfterUpload(novelUpload.single('chapter_file')), (req, res) => {
  const db = req.db;
  const chapterId = req.params.id;
  const chapter = queryOne(db, 'SELECT * FROM novel_chapters WHERE id = ?', [chapterId]);

  if (!chapter) {
    cleanupUploadedFiles(req);
    return res.status(404).json({ error: '章节不存在' });
  }

  if (!req.file) {
    return res.status(400).json({ error: '请上传TXT文件' });
  }

  const newFilePath = path.join(__dirname, '../../../../public/uploads/novels', req.file.filename);
  let content = '';
  try {
    content = readTextFileContent(newFilePath);
  } catch (err) {
    cleanupUploadedFiles(req);
    return res.status(500).json({ error: '读取文件失败' });
  }

  const oldFilePath = path.join(__dirname, '../../../../public', chapter.file_path);
  const relativePath = '/uploads/novels/' + req.file.filename;
  try {
    db.run('UPDATE novel_chapters SET file_path=?, content=?, file_size=? WHERE id=?',
      [relativePath, content, req.file.size, chapterId]);
    saveDatabase();
  } catch (err) {
    cleanupUploadedFiles(req);
    return res.status(500).json({ error: '更新章节失败' });
  }
  fsSafe.safeUnlinkSync(oldFilePath);
  logActivity(db, { user_id: req.session.user.id, username: req.session.user.username, action: 'update', target_type: 'novel_chapter', target_id: chapter.id, target_title: chapter.title, detail: '重新上传章节内容：' + chapter.title, ip: req.ip });
  res.redirect('/admin/novels/edit/' + chapter.novel_id);
});

// 删除整本小说（需 novels.delete.own 且校验归属，或 novels.delete.all）
router.post('/novels/delete/:id', isAuthenticated, hasPermission('novels.delete.own'), (req, res) => {
  const db = req.db;
  const novelInfo = queryOne(db, 'SELECT title, uploaded_by FROM novels WHERE id = ?', [req.params.id]);
  if (novelInfo && req.session.user.role !== 'super_admin') {
    const userPermKeys = res.locals.userPermissions || [];
    if (!hasPermKey(userPermKeys, 'novels.delete.all') && novelInfo.uploaded_by !== req.session.user.id) {
      return res.status(403).json({ error: '无权删除此小说' });
    }
  }

  const chapters = queryAll(db, 'SELECT file_path FROM novel_chapters WHERE novel_id = ?', [req.params.id]);
  chapters.forEach(ch => {
    const filePath = path.join(__dirname, '../../../../public', ch.file_path);
    fsSafe.safeUnlinkSync(filePath);
  });

  db.run('DELETE FROM novels WHERE id = ?', [req.params.id]);
  db.run('DELETE FROM novel_chapters WHERE novel_id = ?', [req.params.id]);
  saveDatabase();
  if (novelInfo) {
    logActivity(db, { user_id: req.session.user.id, username: req.session.user.username, action: 'delete', target_type: 'novel', target_id: parseInt(req.params.id), target_title: novelInfo.title, detail: '删除整本小说及其所有章节：' + novelInfo.title, ip: req.ip });
  }
  res.redirect('/admin/novels');
});

module.exports = router;
