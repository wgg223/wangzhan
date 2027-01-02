/**
 * AI 聊天子路由：玩家人设、文件夹搜索、媒体/视频上传、视觉与布局偏好
 */
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const appRoot = require('../../../core/infra/app-root');
const { queryAll, queryOne } = require('../../../core/db/database');
const { isAuthenticated, hasFrontendPermission } = require('../../../core/security/auth');
const { getSettings } = require('../../../core/utils/settings');
const { logActivity } = require('../../../core/utils/common');
const aiChatService = require('../services');
const rpService = require('../services/rp');
const roleMedia = require('../services/role-media');
const storyIo = require('../services/story-io');
const { aiChatOpLimiter, aiChatRoleLimiter, csrfCheck, visibleRole, canExportRoleCards } = require('./shared');
const router = express.Router();

// ============ 玩家人设（User Personas）与会话 RP 扩展配置 ============

router.get('/ai-chat/api/personas', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  res.json({ success: true, data: rpService.listPersonas(req.db, req.session.user.id) });
});

router.post('/ai-chat/api/personas', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const s = getSettings(req.db);
    const maxPersonas = Math.min(Math.max(parseInt(s.ai_rp_max_personas, 10) || 20, 1), 50);
    const saved = rpService.savePersona(req.db, req.session.user.id, req.body || {}, maxPersonas);
    res.json({ success: true, data: saved });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// ============ 会话文件夹（Folders）与跨会话全文搜索 ============

router.get('/ai-chat/api/folders', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const data = rpService.listConvFolders(req.db, req.session.user.id);
  res.json({ success: true, data });
});

router.post('/ai-chat/api/folders', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const saved = rpService.saveConvFolder(req.db, req.session.user.id, req.body || {});
    res.json({ success: true, data: saved });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

router.post('/ai-chat/api/folders/delete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const ok = rpService.deleteConvFolder(req.db, req.session.user.id, req.body && req.body.id);
  if (!ok) return res.status(404).json({ error: '文件夹不存在' });
  res.json({ success: true });
});

router.post('/ai-chat/api/conversations/folder', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const convId = parseInt(req.body.conversation_id || req.body.id, 10);
    const folderId = req.body.folder_id ? parseInt(req.body.folder_id, 10) : null;
    const assigned = rpService.assignConvFolder(req.db, req.session.user.id, convId, folderId);
    res.json({ success: true, data: { conversation_id: convId, folder_id: assigned } });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

router.get('/ai-chat/api/search', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const raw = String(req.query.q || '').trim().slice(0, 80);
  if (!raw) return res.json({ success: true, data: [] });
  const esc = raw.replace(/[\\%_]/g, '\\$&');
  const like = '%' + esc + '%';
  const userId = req.session.user.id;
  const rows = queryAll(
    req.db,
    `SELECT c.id AS conversation_id, c.title AS conv_title, m.id AS message_id, m.role, m.content, m.created_at
     FROM ai_messages m
     JOIN ai_conversations c ON c.id = m.conversation_id
     WHERE c.user_id = ? AND m.is_active = 1 AND (m.content LIKE ? ESCAPE '\\' OR c.title LIKE ? ESCAPE '\\')
     ORDER BY m.id DESC
     LIMIT 30`,
    [userId, like, like]
  ) || [];
  const lower = raw.toLowerCase();
  const data = rows.map(r => {
    const text = String(r.content || '').replace(/\s+/g, ' ');
    const idx = text.toLowerCase().indexOf(lower);
    const start = Math.max(0, idx - 24);
    const snippet = (start > 0 ? '…' : '') + text.slice(start, start + 100) + (start + 100 < text.length ? '…' : '');
    return {
      conversation_id: r.conversation_id,
      conv_title: r.conv_title || '新对话',
      message_id: r.message_id,
      role: r.role,
      snippet,
      created_at: r.created_at
    };
  });
  res.json({ success: true, data });
});

router.post('/ai-chat/api/personas/delete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const ok = rpService.deletePersona(req.db, req.session.user.id, req.body && req.body.id);
  if (!ok) return res.status(404).json({ error: '人设不存在' });
  res.json({ success: true });
});

// ============ 用户对话视觉偏好（自定义头像 / 背景图片）与图片上传 ============

const aiAvatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 }
});

function detectImageExtByMagic(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'jpg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  const gif = buf.subarray(0, 6).toString('ascii');
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'gif';
  return null;
}

router.post('/ai-chat/api/media/upload', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  aiAvatarUpload.single('file')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? '图片大小不能超过 20MB' : ('上传失败: ' + err.message) });
    }
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ error: '请选择要上传的图片' });
    }
    const ext = detectImageExtByMagic(req.file.buffer);
    if (!ext) {
      return res.status(400).json({ error: '仅支持 PNG / JPG / WebP / GIF 图片文件' });
    }
    try {
      const dir = path.join(appRoot.uploadsDir, 'ai-avatars');
      fs.mkdirSync(dir, { recursive: true });
      const filename = `${req.session.user.id}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
      fs.writeFileSync(path.join(dir, filename), req.file.buffer);
      res.json({ success: true, data: { url: '/uploads/ai-avatars/' + filename } });
    } catch (writeErr) {
      res.status(500).json({ error: '保存图片失败: ' + writeErr.message });
    }
  });
});

// 角色开局视频上传（MP4 / WebM，最大 30MB，魔数严格校验）
const aiVideoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 }
});

router.post('/ai-chat/api/media/video-upload', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  aiVideoUpload.single('file')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? '视频大小不能超过 30MB' : ('上传失败: ' + err.message) });
    }
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ error: '请选择要上传的视频文件（MP4 / WebM）' });
    }
    const ext = roleMedia.detectVideoExtByMagic(req.file.buffer);
    if (!ext) {
      return res.status(400).json({ error: '仅支持合法的 MP4 / WebM 视频文件' });
    }
    try {
      const dir = path.join(appRoot.uploadsDir, 'ai-videos');
      fs.mkdirSync(dir, { recursive: true });
      const filename = `${req.session.user.id}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
      fs.writeFileSync(path.join(dir, filename), req.file.buffer);
      res.json({
        success: true,
        data: {
          url: '/uploads/ai-videos/' + filename,
          mime: ext === 'webm' ? 'video/webm' : 'video/mp4',
          size: req.file.buffer.length
        }
      });
    } catch (writeErr) {
      res.status(500).json({ error: '保存视频失败: ' + writeErr.message });
    }
  });
});

// 角色媒体扩展读写（开局视频 / 可视化互动开场网格 / 卡内正则 / 卡内 UI 模板）
router.get('/ai-chat/api/roles/:id(\\d+)/media-ext', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const role = visibleRole(db, parseInt(req.params.id, 10), req.session.user.id);
  if (!role) return res.status(404).json({ error: '角色不存在' });
  res.json({ success: true, data: roleMedia.getRoleMediaExt(db, role.id) });
});

router.post('/ai-chat/api/roles/:id(\\d+)/media-ext', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatRoleLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const role = queryOne(db, 'SELECT * FROM ai_roles WHERE id = ?', [parseInt(req.params.id, 10)]);
  if (!role) return res.status(404).json({ error: '角色不存在' });
  if (role.user_id !== user.id && user.role !== 'super_admin') {
    return res.status(403).json({ error: '无权修改该角色的媒体与开场配置' });
  }
  try {
    const saved = roleMedia.saveRoleMediaExt(db, role.id, req.body || {});
    res.json({ success: true, data: saved });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// 会话级模块化 RP 规则保存
router.post('/ai-chat/api/conversations/:id(\\d+)/rp-rules', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  try {
    const saved = roleMedia.saveConvRpRules(req.db, conv.id, req.body || {});
    res.json({ success: true, data: saved });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

router.post('/ai-chat/api/visual-prefs', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const saved = rpService.saveUserVisualPrefs(req.db, req.session.user.id, req.body || {});
    res.json({ success: true, data: saved });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// ============ 用户自定义页面布局偏好（Layout Studio） ============

router.get('/ai-chat/api/layout-prefs', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  res.json({ success: true, data: rpService.getUserLayoutPrefs(req.db, req.session.user.id) });
});

router.post('/ai-chat/api/layout-prefs', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const layout = (req.body && req.body.layout && typeof req.body.layout === 'object') ? req.body.layout : req.body;
    const saved = rpService.saveUserLayoutPrefs(req.db, req.session.user.id, layout);
    res.json({ success: true, data: saved });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

router.post('/ai-chat/api/conversations/rp-config', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.body.conversation_id || req.body.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const cfg = rpService.saveConvRpConfig(req.db, conv.id, req.body || {});
  res.json({ success: true, data: cfg });
});

// 导出会话为 RP-Hub .jsonl / SillyTavern .jsonl / JSON / Markdown 剧本 / 纯文本
// 安全门控：强制要求 aichat.export 权限（超管直通），仅查询当前用户可见角色，限流 + 审计日志 + RFC 5987 编码
router.get('/ai-chat/api/conversations/:id/export', isAuthenticated, hasFrontendPermission('aichat.use'), aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  if (!canExportRoleCards(req, res)) {
    return res.status(403).json({ error: '无导出权限，请先申请「AI聊天导出 (aichat.export)」权限' });
  }
  const conv = aiChatService.getOwnConversation(db, user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const format = String(req.query.format || 'md').toLowerCase();
  const out = storyIo.exportConversationStory(db, user, conv, format);
  try {
    logActivity(db, {
      user_id: user.id, username: user.username, action: 'export', target_type: 'ai_conversation',
      target_id: conv.id, target_title: conv.title, detail: `导出对话剧情（${format}）`, ip: req.ip
    });
  } catch (e) { /* ignore audit error */ }
  res.setHeader('Content-Disposition', out.disposition);
  res.setHeader('Content-Type', out.contentType);
  return res.send(out.body);
});


module.exports = router;
