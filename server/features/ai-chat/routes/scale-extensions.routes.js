/**
 * AI 聊天子路由：变量、ST 预设、快捷回复、批量编辑、书签、TTS、表情、翻译、图库、数据管理、分片传输与向量化
 */
const express = require('express');
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');
const { isAuthenticated, hasFrontendPermission } = require('../../../core/security/auth');
const aiChatService = require('../services');
const rpService = require('../services/rp');
const transferPackService = require('../services/transfer-pack');
const roleMedia = require('../services/role-media');
const { aiChatOpLimiter, csrfCheck, canExportRoleCards } = require('./shared');
const router = express.Router();

// ============ P0/P1/P2 三方对标新增接口（变量/ST预设/QuickReplies/批量编辑/书签/TTS/表情/翻译/图库/数据管理/1GB分片/世界书向量） ============

// P0-3: 会话变量 CRUD
router.get('/ai-chat/api/conversations/:id/vars', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const varsSvc = require('../services/variables');
  res.json({ success: true, data: varsSvc.getConvVars(req.db, conv.id, conv.current_branch_id || 0) });
});

router.post('/ai-chat/api/conversations/:id/vars', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const varsSvc = require('../services/variables');
  const key = String(req.body.key || '').trim();
  if (!key) return res.status(400).json({ error: '变量名不能为空' });
  const val = varsSvc.setConvVar(req.db, conv.id, conv.current_branch_id || 0, key, req.body.value);
  res.json({ success: true, data: { key, value: val } });
});

router.delete('/ai-chat/api/conversations/:id/vars/:key', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const varsSvc = require('../services/variables');
  varsSvc.deleteConvVar(req.db, conv.id, conv.current_branch_id || 0, req.params.key);
  res.json({ success: true });
});

// P0-4: ST 预设与逐条预算 PromptManager
router.get('/ai-chat/api/st-presets', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const stPresetSvc = require('../services/st-preset');
  res.json({ success: true, data: stPresetSvc.listStPresets(req.db, req.session.user.id) });
});

router.post('/ai-chat/api/st-presets/import', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const stPresetSvc = require('../services/st-preset');
    const parsed = stPresetSvc.parseSillyTavernPreset(req.body.preset_json || req.body, req.body.name);
    const saved = stPresetSvc.saveStPreset(req.db, req.session.user.id, parsed);
    const budget = stPresetSvc.estimatePromptManagerBudget(saved.prompts, saved.prompt_order, req.body.model_key);
    res.json({ success: true, data: saved, budget });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message || 'ST 预设导入失败' });
  }
});

router.post('/ai-chat/api/st-presets', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const stPresetSvc = require('../services/st-preset');
    const saved = stPresetSvc.saveStPreset(req.db, req.session.user.id, req.body || {});
    res.json({ success: true, data: saved });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

router.delete('/ai-chat/api/st-presets/:id', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const stPresetSvc = require('../services/st-preset');
  stPresetSvc.deleteStPreset(req.db, req.session.user.id, req.params.id);
  res.json({ success: true });
});

// P0-6: Quick Replies 快捷回复组
router.get('/ai-chat/api/quick-replies', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const qrSvc = require('../services/quick-replies');
  res.json({ success: true, data: qrSvc.listQuickReplies(req.db, req.session.user.id, req.query.role_id) });
});

router.post('/ai-chat/api/quick-replies', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const qrSvc = require('../services/quick-replies');
    const saved = qrSvc.saveQuickReplySet(req.db, req.session.user.id, req.body || {});
    res.json({ success: true, data: saved });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

router.post('/ai-chat/api/quick-replies/import', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const qrSvc = require('../services/quick-replies');
    const imported = qrSvc.importStQuickRepliesJson(req.body.qr_json || req.body);
    const saved = qrSvc.saveQuickReplySet(req.db, req.session.user.id, Object.assign({}, imported, {
      scope: req.body.scope,
      role_id: req.body.role_id
    }));
    res.json({ success: true, data: saved });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message || '导入失败' });
  }
});

router.delete('/ai-chat/api/quick-replies/:id', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const qrSvc = require('../services/quick-replies');
  qrSvc.deleteQuickReplySet(req.db, req.session.user.id, req.params.id);
  res.json({ success: true });
});

// P0-7: 消息多选批量操作（hide / unhide / delete / export）
router.post('/ai-chat/api/messages/batch', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const ids = Array.isArray(req.body.message_ids)
    ? Array.from(new Set(req.body.message_ids.map(n => parseInt(n, 10)).filter(n => n > 0))).slice(0, 500)
    : [];
  if (!ids.length) return res.status(400).json({ error: '请选择至少一条消息' });
  const action = String(req.body.action || '').trim();
  const ph = ids.map(() => '?').join(',');
  const ownMsgs = queryAll(db, `SELECT id, role, content, created_at FROM ai_messages WHERE conversation_id = ? AND id IN (${ph}) ORDER BY id ASC`, [conv.id, ...ids]);
  if (!ownMsgs.length) return res.status(404).json({ error: '未找到可操作的消息' });

  if (action === 'export') {
    const md = ownMsgs.map(m => `### ${m.role === 'user' ? '用户' : 'AI'}\n\n${m.content || ''}`).join('\n\n');
    return res.json({ success: true, data: { count: ownMsgs.length, markdown: md } });
  }
  db.run('BEGIN');
  try {
    ownMsgs.forEach(m => {
      if (action === 'hide') rpService.setMessageHidden(db, m.id, true);
      else if (action === 'unhide') rpService.setMessageHidden(db, m.id, false);
      else if (action === 'delete') db.run('DELETE FROM ai_messages WHERE id = ? AND conversation_id = ?', [m.id, conv.id]);
    });
    db.run('COMMIT');
  } catch (e) {
    try { db.run('ROLLBACK'); } catch (rbErr) { /* ignore */ }
    return res.status(500).json({ error: '批量操作失败：' + e.message });
  }
  saveDatabase();
  res.json({ success: true, data: { action, count: ownMsgs.length } });
});

// P0-7: 消息楼层命名书签
router.get('/ai-chat/api/bookmarks', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.query.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const rows = queryAll(req.db, `
    SELECT b.*, m.role, SUBSTR(m.content, 1, 100) AS excerpt
    FROM ai_message_bookmarks b
    LEFT JOIN ai_messages m ON m.id = b.message_id
    WHERE b.conversation_id = ? AND b.branch_id = ?
    ORDER BY b.id DESC
  `, [conv.id, conv.current_branch_id || 0]);
  res.json({ success: true, data: rows });
});

router.post('/ai-chat/api/bookmarks', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const own = aiChatService.getOwnMessage(db, req.session.user, parseInt(req.body.message_id, 10));
  if (!own || !own.msg) return res.status(404).json({ error: '消息不存在' });
  const title = String(req.body.title || '剧情书签').trim().slice(0, 80) || '剧情书签';
  const note = String(req.body.note || '').trim().slice(0, 300);
  db.run('INSERT INTO ai_message_bookmarks (conversation_id, branch_id, message_id, title, note) VALUES (?, ?, ?, ?, ?)',
    [own.conv.id, own.msg.branch_id || 0, own.msg.id, title, note]);
  const row = queryOne(db, 'SELECT * FROM ai_message_bookmarks WHERE id = last_insert_rowid()');
  saveDatabase();
  res.json({ success: true, data: row });
});

router.delete('/ai-chat/api/bookmarks/:id', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const bm = queryOne(db, 'SELECT * FROM ai_message_bookmarks WHERE id = ?', [parseInt(req.params.id, 10) || 0]);
  if (!bm) return res.status(404).json({ error: '书签不存在' });
  const conv = aiChatService.getOwnConversation(db, req.session.user, bm.conversation_id);
  if (!conv) return res.status(403).json({ error: '无权删除' });
  db.run('DELETE FROM ai_message_bookmarks WHERE id = ?', [bm.id]);
  saveDatabase();
  res.json({ success: true });
});

// P1-1: 服务端 TTS 配置与合成
router.get('/ai-chat/api/tts/config', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const ttsSvc = require('../services/tts');
  res.json({ success: true, data: ttsSvc.getUserTtsConfig(req.db, req.session.user.id) });
});

router.post('/ai-chat/api/tts/config', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const ttsSvc = require('../services/tts');
    res.json({ success: true, data: ttsSvc.saveUserTtsConfig(req.db, req.session.user.id, req.body || {}) });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

router.post('/ai-chat/api/tts/synthesize', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, async (req, res) => {
  try {
    const ttsSvc = require('../services/tts');
    const out = await ttsSvc.synthesizeSpeech(req.db, req.session.user.id, req.body.text, {
      roleId: req.body.role_id,
      voice_id: req.body.voice_id,
      speed: req.body.speed,
      lang: req.body.lang
    });
    if (out.fallback) return res.json({ success: true, fallback: 'browser', reason: out.reason });
    res.setHeader('Content-Type', out.mime || 'audio/mpeg');
    res.send(out.buffer);
  } catch (err) {
    res.json({ success: true, fallback: 'browser', reason: err.message || '服务端合成失败，已回退浏览器朗读' });
  }
});

// P1-2: 角色表情差分立绘 CRUD
router.get('/ai-chat/api/roles/:id/expressions', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const roleId = parseInt(req.params.id, 10) || 0;
  res.json({ success: true, data: roleMedia.listRoleExpressions(req.db, roleId) });
});

router.post('/ai-chat/api/roles/:id/expressions', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const roleId = parseInt(req.params.id, 10) || 0;
    const role = queryOne(req.db, 'SELECT id, user_id FROM ai_roles WHERE id = ?', [roleId]);
    if (!role || (role.user_id !== req.session.user.id && req.session.user.role !== 'super_admin')) {
      return res.status(403).json({ error: '无权修改该角色表情差分' });
    }
    const list = roleMedia.saveRoleExpression(req.db, roleId, req.body || {});
    res.json({ success: true, data: list });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

router.delete('/ai-chat/api/roles/:id/expressions/:emotion', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const roleId = parseInt(req.params.id, 10) || 0;
  const role = queryOne(req.db, 'SELECT id, user_id FROM ai_roles WHERE id = ?', [roleId]);
  if (!role || (role.user_id !== req.session.user.id && req.session.user.role !== 'super_admin')) {
    return res.status(403).json({ error: '无权修改' });
  }
  roleMedia.deleteRoleExpression(req.db, roleId, req.params.emotion);
  res.json({ success: true });
});

// P1-3: 翻译管线（不污染原文）
router.post('/ai-chat/api/messages/:id/translate', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, async (req, res) => {
  try {
    const own = aiChatService.getOwnMessage(req.db, req.session.user, parseInt(req.params.id, 10));
    if (!own || !own.msg) return res.status(404).json({ error: '消息不存在' });
    const trSvc = require('../services/translate');
    const data = await trSvc.translateMessage(req.db, req.session.user.id, own.conv, own.msg, req.body.target_lang || 'zh-CN', Boolean(req.body.force));
    res.json({ success: true, data });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || '翻译失败' });
  }
});

router.post('/ai-chat/api/translate-text', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, async (req, res) => {
  try {
    const trSvc = require('../services/translate');
    const data = await trSvc.translateText(req.db, req.session.user.id, req.body.model || '', req.body.text, req.body.target_lang || 'zh-CN');
    res.json({ success: true, data });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || '翻译失败' });
  }
});

// P2-1: 统一资产图库（角色头像 / 表情差分 / 段间插图 / 聊天生图）
router.get('/ai-chat/api/gallery', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const sourceFilter = String(req.query.source || '').trim();
  const items = [];
  if (!sourceFilter || sourceFilter === 'avatar') {
    queryAll(db, "SELECT id, name, avatar FROM ai_roles WHERE (user_id = ? OR is_official = 1) AND avatar != '' ORDER BY id DESC LIMIT 120", [userId])
      .forEach(r => items.push({ source: 'avatar', url: r.avatar, label: r.name, role_id: r.id }));
  }
  if (!sourceFilter || sourceFilter === 'expression') {
    queryAll(db, `SELECT e.id, e.role_id, e.emotion_key, e.label, e.image_url, r.name AS role_name
      FROM ai_role_expressions e JOIN ai_roles r ON r.id = e.role_id
      WHERE r.user_id = ? OR r.is_official = 1 ORDER BY e.id DESC LIMIT 120`, [userId])
      .forEach(e => items.push({ source: 'expression', url: e.image_url, label: `${e.role_name} · ${e.label || e.emotion_key}`, role_id: e.role_id, emotion_key: e.emotion_key }));
  }
  if (!sourceFilter || sourceFilter === 'illust') {
    try {
      queryAll(db, `SELECT i.id, i.conversation_id, i.message_id, i.image_url, i.prompt_tags
        FROM ai_message_illustrations i JOIN ai_conversations c ON c.id = i.conversation_id
        WHERE c.user_id = ? AND i.image_url != '' ORDER BY i.id DESC LIMIT 120`, [userId])
        .forEach(i => items.push({ source: 'illust', url: i.image_url, label: String(i.prompt_tags || '剧情插图').slice(0, 40), conversation_id: i.conversation_id, message_id: i.message_id }));
    } catch (e) { /* table may not exist yet */ }
  }
  if (!sourceFilter || sourceFilter === 'chat_image') {
    queryAll(db, `SELECT m.id, m.conversation_id, m.image_url, m.content
      FROM ai_messages m JOIN ai_conversations c ON c.id = m.conversation_id
      WHERE c.user_id = ? AND m.is_image = 1 AND m.image_url != '' ORDER BY m.id DESC LIMIT 120`, [userId])
      .forEach(m => items.push({ source: 'chat_image', url: m.image_url, label: String(m.content || '生图').slice(0, 40), conversation_id: m.conversation_id, message_id: m.id }));
  }
  res.json({ success: true, data: items });
});

// P2-3: 全量数据管理（扫描重复 / 安全清理 / 全量导出）
router.get('/ai-chat/api/data-manager/scan', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const dm = require('../services/data-manager');
  res.json({ success: true, data: dm.scanUserData(req.db, req.session.user.id) });
});

router.post('/ai-chat/api/data-manager/cleanup', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const dm = require('../services/data-manager');
  const snap = dm.cleanupDuplicates(req.db, req.session.user.id, req.body || {});
  res.json({ success: true, data: snap });
});

router.get('/ai-chat/api/data-manager/export-all', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  if (!canExportRoleCards(req, res)) {
    return res.status(403).json({ error: '全量导出需要 aichat.export 权限' });
  }
  const dm = require('../services/data-manager');
  const payload = dm.exportAllUserData(req.db, req.session.user.id);
  res.setHeader('Content-Disposition', 'attachment; filename="this-web-ai-data-export.json"');
  res.json(payload);
});

// P2-4: 1GB 迁移包分片上传接口
router.post('/ai-chat/api/transfer/chunk/init', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const out = transferPackService.initChunkUpload(req.db, req.session.user.id, req.body || {});
    res.json({ success: true, data: out });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

router.post('/ai-chat/api/transfer/chunk/upload', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const buf = Buffer.from(String(req.body.chunk_base64 || ''), 'base64');
    const out = transferPackService.writeChunkPart(req.db, req.session.user.id, req.body.upload_id, req.body.index, buf);
    res.json({ success: true, data: out });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

router.post('/ai-chat/api/transfer/chunk/complete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const out = transferPackService.completeChunkUpload(req.db, req.session.user.id, req.body.upload_id, req.body.sha256);
    res.json({
      success: true,
      data: {
        upload_id: String(req.body.upload_id || ''),
        byte_size: out.byte_size,
        sha256: out.sha256
      }
    });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

// P2-5: 世界书条目向量化索引
router.post('/ai-chat/api/world-book/vectorize', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, async (req, res) => {
  try {
    const db = req.db;
    const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.conversation_id, 10));
    if (!conv) return res.status(404).json({ error: '会话不存在' });
    const { resolveUserOrGlobalEmbeddings, callEmbeddings } = require('../services/provider');
    const embCfg = resolveUserOrGlobalEmbeddings(db, req.session.user.id);
    if (!embCfg) return res.status(400).json({ error: '请先在「模型槽位」中配置向量模型' });
    const entries = queryAll(db, `
      SELECT w.id, w.content FROM ai_world_book w
      JOIN ai_world_book_rules r ON r.entry_id = w.id
      WHERE w.conversation_id = ? AND r.vectorized = 1 AND w.enabled = 1
    `, [conv.id]);
    if (!entries.length) return res.json({ success: true, data: { indexed: 0 } });
    const embs = await callEmbeddings(embCfg, entries.map(e => String(e.content || '').slice(0, 2000)));
    if (!embs || !embs.length) return res.status(502).json({ error: '向量模型未返回结果' });
    let indexed = 0;
    entries.forEach((e, i) => {
      if (Array.isArray(embs[i]) && embs[i].length) {
        db.run('INSERT OR REPLACE INTO ai_world_book_vectors (entry_id, emb_model, embedding_json, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)',
          [e.id, embCfg.model_key, JSON.stringify(embs[i])]);
        indexed++;
      }
    });
    saveDatabase();
    res.json({ success: true, data: { indexed, emb_model: embCfg.model_key } });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || '向量化失败' });
  }
});


module.exports = router;
