/**
 * AI 聊天子路由：AI 角色卡工坊、小说抽取与迁移快照包
 */
const express = require('express');
const { queryAll, queryOne } = require('../../../core/db/database');
const { isAuthenticated, hasFrontendPermission, hasPermKey } = require('../../../core/security/auth');
const aiChatService = require('../services');
const characterCards = require('../services/characters');
const workshopService = require('../services/workshop');
const transferPackService = require('../services/transfer-pack');
const { aiChatSendLimiter, aiChatOpLimiter, aiChatRoleLimiter, csrfCheck, canExportRoleCards } = require('./shared');
const router = express.Router();

// AI 角色卡工坊：概念生卡 / 局部改卡 Diff / 立绘生图
router.post('/ai-chat/api/workshop/character/generate', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatRoleLimiter, async (req, res) => {
  try {
    const out = await workshopService.generateCharacterDraft(req.db, req.session.user, req.body || {});
    res.json({ success: true, data: out });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || '角色卡生成失败' });
  }
});

router.post('/ai-chat/api/workshop/character/diff', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatRoleLimiter, async (req, res) => {
  try {
    const roleId = parseInt(req.body.role_id, 10) || 0;
    let baseCard = req.body.card || {};
    if (roleId) {
      const r = queryOne(req.db, 'SELECT * FROM ai_roles WHERE id = ? AND user_id = ?', [roleId, req.session.user.id]);
      if (!r) return res.status(404).json({ error: '角色卡不存在或无权修改' });
      if (r.source_type === 'hub') return res.status(403).json({ error: '从广场导入的角色卡禁止修改/二次导出' });
      const wb = characterCards.parseWorldBook(r);
      baseCard = Object.assign({}, r, {
        alternate_greetings: characterCards.strArray(r.alternate_greetings, 2000, 5),
        tags: characterCards.strArray(r.tags, 30, 10),
        world_book_entries: wb ? wb.entries : []
      });
    }
    const out = await workshopService.generateCharacterDiff(req.db, req.session.user, baseCard, req.body.instruction, req.body.model);
    res.json({ success: true, data: out });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || '局部改卡失败' });
  }
});

// 对话转小说 & 三视角书评团工坊
router.get('/ai-chat/api/workshop/novels', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const projects = workshopService.listNovelProjects(req.db, req.session.user.id);
  const myNovels = queryAll(req.db, 'SELECT id, title FROM novels WHERE uploaded_by = ? ORDER BY id DESC', [req.session.user.id]);
  res.json({ success: true, data: { projects, myNovels } });
});

router.post('/ai-chat/api/workshop/novels/project', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const proj = workshopService.createNovelProject(req.db, req.session.user.id, req.body || {});
    res.json({ success: true, data: proj });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

router.post('/ai-chat/api/workshop/novels/extract', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatSendLimiter, async (req, res) => {
  try {
    const db = req.db;
    const user = req.session.user;
    let project = req.body.project_id
      ? queryOne(db, 'SELECT * FROM ai_novel_projects WHERE id = ? AND user_id = ?', [parseInt(req.body.project_id, 10), user.id])
      : null;
    const conv = aiChatService.getOwnConversation(db, user, parseInt(req.body.conversation_id, 10));
    if (!conv) return res.status(404).json({ error: '会话不存在' });
    if (!project) {
      project = workshopService.createNovelProject(db, user.id, {
        title: req.body.project_title || (conv.title + ' · 小说版'),
        conversation_id: conv.id,
        style_prompt: req.body.style_prompt || ''
      });
    }
    const chapter = await workshopService.extractChapterFromConversation(db, user, project, conv, req.body || {});
    res.json({ success: true, data: { project, chapter } });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || '章节提炼失败' });
  }
});

router.post('/ai-chat/api/workshop/novels/review', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, async (req, res) => {
  try {
    const db = req.db;
    const chapId = parseInt(req.body.chapter_id, 10);
    const chap = queryOne(db, 'SELECT c.* FROM ai_novel_draft_chapters c INNER JOIN ai_novel_projects p ON p.id = c.project_id WHERE c.id = ? AND p.user_id = ?', [chapId, req.session.user.id]);
    if (!chap) return res.status(404).json({ error: '草稿章节不存在' });
    const reviews = await workshopService.generateThreePerspectiveReviews(db, req.session.user, chap, req.body.model);
    res.json({ success: true, data: reviews });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || '书评生成失败' });
  }
});

router.post('/ai-chat/api/workshop/novels/publish', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const user = req.session.user;
  const userPerms = res.locals.userPermissions || [];
  const canPublish = user.role === 'super_admin' || hasPermKey(userPerms, 'novels.create') || hasPermKey(userPerms, 'novels.manage');
  if (!canPublish) {
    return res.status(403).json({ error: '发布到全站小说库需要「创建小说 (novels.create)」权限，请先前往权限申请页申请' });
  }
  const proj = queryOne(req.db, 'SELECT * FROM ai_novel_projects WHERE id = ? AND user_id = ?', [parseInt(req.body.project_id, 10), user.id]);
  if (!proj) return res.status(404).json({ error: '小说工坊项目不存在' });
  try {
    const result = workshopService.publishProjectToNovels(req.db, user, proj, req.body.target_novel_id);
    res.json({ success: true, data: result, message: `已发布 ${result.publishedCount} 个章节至小说库` });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || '发布失败' });
  }
});

// 16 位提取码快照迁移包（aichat.use 可创建/预览/合并；离线文件下载受 aichat.export 保护）
router.post('/ai-chat/api/transfer/create', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const result = transferPackService.createTransferPack(req.db, req.session.user, req.body || {});
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message || '生成快照失败' });
  }
});

router.get('/ai-chat/api/transfer/preview', isAuthenticated, hasFrontendPermission('aichat.use'), aiChatOpLimiter, (req, res) => {
  const row = transferPackService.findPackByCode(req.db, req.query.code);
  if (!row) return res.status(404).json({ error: '提取码无效或已过期' });
  let manifest = {};
  try { manifest = JSON.parse(row.manifest_json || '{}'); } catch (e) { manifest = {}; }
  res.json({
    success: true,
    data: {
      pack_code: row.pack_code,
      title: row.title,
      byte_size: row.byte_size,
      expires_at: row.expires_at,
      manifest
    }
  });
});

router.post('/ai-chat/api/transfer/import', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    let packObj = req.body.pack_data;
    if (!packObj && req.body.code) {
      const row = transferPackService.findPackByCode(req.db, req.body.code);
      if (!row) return res.status(404).json({ error: '提取码无效或已过期' });
      packObj = transferPackService.readPackPayload(row);
      req.db.run('UPDATE ai_transfer_packs SET download_count = download_count + 1 WHERE id = ?', [row.id]);
    }
    const stats = transferPackService.importTransferPack(req.db, req.session.user, packObj, { conflictMode: req.body.conflict_mode });
    res.json({
      success: true,
      data: stats,
      message: `合并完成：导入角色卡 ${stats.rolesImported} 张（跳过同指纹 ${stats.rolesSkipped} 张）、会话 ${stats.convsImported} 个（跳过 ${stats.convsSkipped} 个）`
    });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message || '快照恢复失败' });
  }
});

router.get('/ai-chat/api/transfer/download', isAuthenticated, hasFrontendPermission('aichat.use'), aiChatOpLimiter, (req, res) => {
  if (!canExportRoleCards(req, res)) {
    return res.status(403).json({ error: '下载离线快照文件需要「AI 聊天导出 (aichat.export)」权限，您可使用站内 16 位提取码跨端恢复' });
  }
  const row = transferPackService.findPackByCode(req.db, req.query.code);
  if (!row) return res.status(404).json({ error: '提取码无效或已过期' });
  if (!transferPackService.isPathInsideDir(row.file_path, transferPackService.getPacksDir())) {
    return res.status(400).json({ error: '快照文件路径无效' });
  }
  res.download(row.file_path, `this-web-rp-pack-${row.pack_code}.rppack.json`);
});

module.exports = router;
