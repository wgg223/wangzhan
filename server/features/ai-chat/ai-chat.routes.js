/**
 * AI 聊天路由模块（从 frontend.js 拆分）
 * 供主站（兼容直连 3000 端口）与 AI 微服务（server/ai-service.js，独立进程/端口/站点）共用。
 * 覆盖：
 *   - AI 聊天页面与首屏数据；
 *   - 会话 / 消息 / 分支 / 世界书 / 记忆 / 正则；
 *   - 角色卡管理（列表、导入、导出、URL 抓取）；
 *   - 模型配置与测试、生成参数 / 预设 / 模板；
 *   - 聊天内联生图（/ai-chat/api/image/*）。
 * 认证与权限中间件仍是主站那套（共享 SQLite 会话 + users 表）。
 */
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const appRoot = require('../../core/infra/app-root');
const router = express.Router();
const { queryAll, queryOne, saveDatabase } = require('../../core/db/database');
const { isAuthenticated, hasFrontendPermission, hasPermKey } = require('../../core/security/auth');
const { logActivity } = require('../../core/infra/activity');
const { getSettings } = require('../../core/utils/settings');
const { parseIntSafe } = require('../../core/http/request-primitives');
const { createRateLimiter } = require('../../core/security/rate-limiter');
const aiChatService = require('./services');
const characterCards = require('./services/characters');
const uiPrefs = require('./services/ui-prefs');
const rpService = require('./services/rp');
const { expandMacros } = require('./services/macros');
const { checkQuota, acquireQuotaSlot } = require('./services/quota');
const { refreshSummary, getMemoryStatus, startBackfill, getBackfillProgress, cancelBackfill, getRoundMemoryDetail } = require('./services/memory');
const {
  resolveModel, resolveSlotModel, fetchModelList, validateProviderEndpoint,
  getUserModelSlots, saveUserModelSlots, normalizeApiBaseUrl, probeModelHealth
} = require('./services/provider');
const advancedConfig = require('./services/advanced-config');
const uiTemplates = require('./services/ui-templates');
const autoIllust = require('./services/auto-illust');
const workshopService = require('./services/workshop');
const transferPackService = require('./services/transfer-pack');
const { cachedQuery } = require('../../core/utils/common');

// ============ AI 聊天模块 ============

// AI 聊天接口限流
const aiChatSendLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 6, keyGenerator: r => `aichat:send:${r.session.user.id}`, message: '发送过于频繁，请稍后再试' });
const aiChatOpLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 30, keyGenerator: r => `aichat:op:${r.session.user.id}`, message: '操作过于频繁，请稍后再试' });
const aiChatRoleLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 30, keyGenerator: r => `aichat:role:${r.session.user.id}`, message: '操作过于频繁，请稍后再试' });
const aiChatModelLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 10, keyGenerator: r => `aichat:model:${r.session.user.id}`, message: '操作过于频繁，请稍后再试' });

// CSRF 校验（本模块约定：POST 头 X-CSRF-Token === session.doubleSubmitToken）
function csrfCheck(req, res, next) {
  const token = req.headers['x-csrf-token'];
  if (!token || token !== req.session.doubleSubmitToken) {
    return res.status(403).json({ error: 'CSRF 校验失败，请刷新页面重试' });
  }
  next();
}

const WORLD_BOOK_POSITIONS = ['system_top', 'before_char', 'after_char', 'user_top', 'assistant_top', 'in_chat'];

// 角色卡导出权限（高危权限 aichat.export，超管直通）；从广场导入的卡另在服务层拒绝导出
function canExportRoleCards(req, res) {
  const user = req.session.user;
  if (!user) return false;
  return user.role === 'super_admin' || hasPermKey(res.locals.userPermissions || [], 'aichat.export');
}

// 角色卡可见性：本人卡或官方卡；被管理员屏蔽（ai_role_blocks）的卡仅上传者本人可见，
// 官方卡没有归属，屏蔽后对所有人隐藏。已建会话不受影响（与「下架不影响已导入副本」一致）。
const ROLE_VISIBLE_WHERE = '(is_official = 1 OR user_id = ?) AND ' +
  '(user_id = ? OR NOT EXISTS (SELECT 1 FROM ai_role_blocks blk WHERE blk.role_id = ai_roles.id))';

function visibleRole(db, id, userId) {
  return queryOne(db, `SELECT * FROM ai_roles WHERE id = ? AND ${ROLE_VISIBLE_WHERE}`, [id, userId, userId]);
}

// 角色卡世界书待注入数据（会话尚未处理过、且所选角色带 lorebook 时返回）
function pendingBookFor(db, conv, userId) {
  if (!conv || !conv.role_id || conv.book_imported) return null;
  const role = queryOne(db, 'SELECT id, name, world_book FROM ai_roles WHERE id = ? AND (is_official = 1 OR user_id = ?)',
    [conv.role_id, userId]);
  return role ? characterCards.pendingBookView(role) : null;
}

// AI 聊天页面（独立页面，不使用主站布局）
router.get('/ai-chat', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  if (!req.session.doubleSubmitToken) {
    req.session.doubleSubmitToken = crypto.randomBytes(32).toString('hex');
  }
  const settings = getSettings(db);
  const user = req.session.user;
  const userPerms = res.locals.userPermissions || [];

  // 提示词库选择（复用 ai_prompts_ 前缀缓存；与 AI 生图一致）
  const canPickPrompt = user.role === 'super_admin' || hasPermKey(userPerms, 'prompts.view');
  let prompts = [];
  if (canPickPrompt) {
    prompts = cachedQuery('ai_prompts_prompts', db,
      'SELECT id, category_id, title, excerpt FROM prompts WHERE is_active = 1 ORDER BY sort_order ASC, id ASC');
  }

  // 分享会话链接（与 AI 生图分享链接同权限）
  const canShareLink = user.role === 'super_admin' || hasPermKey(userPerms, 'image-share.share');

  // 导出为独立高危权限，普通用户默认无导出权限
  const canExport = user.role === 'super_admin' || hasPermKey(userPerms, 'aichat.export');
  const canGenerateImage = user.role === 'super_admin' || hasPermKey(userPerms, 'imagegen.use');

  // 外观偏好：读取落库设置首屏即应用（与 /characters 一致，保证跨设备同步）
  const uiRow = queryOne(db, 'SELECT ai_ui_settings FROM users WHERE id = ?', [user.id]);
  const uiSettings = uiPrefs.sanitize(uiRow && uiRow.ai_ui_settings);

  res.render('frontend/ai-chat', {
    layout: false,
    user,
    settings,
    csrfToken: req.session.doubleSubmitToken,
    canPickPrompt,
    canShareLink,
    canExport,
    canGenerateImage,
    prompts,
    uiSettings
  });
});

// 首屏数据
router.get('/ai-chat/api/bootstrap', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const settings = getSettings(db);
  // 导出角色卡为独立高危权限；导入他人分享的卡永远不可导出（防内容外溢）
  const canExportCards = user.role === 'super_admin' || hasPermKey(res.locals.userPermissions || [], 'aichat.export');
  const canGenerateImage = user.role === 'super_admin' || hasPermKey(res.locals.userPermissions || [], 'imagegen.use');
  const conversations = queryAll(db, `SELECT id, title, model, role_id, system_prompt, status, message_count,
      memory_enabled, memory_mode, rag_enabled, current_branch_id, updated_at,
      gen_temperature, gen_top_p, gen_top_k, gen_frequency_penalty, gen_presence_penalty, gen_max_tokens,
      author_note, author_note_depth, prompt_template_id, is_group, group_members, group_mode, book_imported
    FROM ai_conversations WHERE user_id = ? ORDER BY (status = 'pinned') DESC, updated_at DESC, id DESC`, [user.id]);
  const roleRows = queryAll(db, `SELECT * FROM ai_roles WHERE ${ROLE_VISIBLE_WHERE}
    ORDER BY is_official DESC, sort_order ASC, id ASC`, [user.id, user.id]);
  // 角色卡走 lean 视图：不下发设定/世界书全文（上百张官方卡会撑爆首屏），需要时按 id 拉详情
  const roles = roleRows.map(r => characterCards.chatRoleView(r, { canExport: canExportCards, lean: true }));
  const models = queryAll(db, `SELECT id, name, model_key, provider, api_endpoint, api_key, is_default, max_tokens, temperature
    FROM ai_models WHERE user_id = ? ORDER BY is_default DESC, id ASC`, [user.id]);
  models.forEach(m => { m.has_key = Boolean(m.api_key && m.api_key.indexOf('ENC:') === 0); delete m.api_key; });
  const globalModels = queryAll(db, `SELECT id, name, model_key, provider, is_default
    FROM ai_models WHERE user_id IS NULL AND is_enabled = 1 ORDER BY is_default DESC, sort_order ASC, id ASC`);
  const providers = queryAll(db, `SELECT provider_key, name, api_base, default_model, models, api_key_url
    FROM ai_chat_providers ORDER BY sort_order ASC, id ASC`);
  providers.forEach(p => {
    try { p.models = JSON.parse(p.models || '[]'); } catch (e) { p.models = []; }
    p.requires_key = p.provider_key !== 'pollinations';
  });
  const quota = checkQuota(db, user);
  const presets = queryAll(db, 'SELECT * FROM ai_presets WHERE user_id = ? OR is_global = 1 ORDER BY is_global DESC, is_default DESC, id ASC', [user.id]);
  const promptTemplates = queryAll(db, 'SELECT id, name, content, description, is_global FROM ai_prompt_templates WHERE user_id = ? OR is_global = 1 ORDER BY is_global DESC, sort_order ASC, id ASC', [user.id]);
  const regexScripts = queryAll(db, 'SELECT id, name, find_regex, replace_string, flags, placement, enabled, sort_order, min_depth, max_depth FROM ai_regex_scripts WHERE user_id = ? ORDER BY sort_order ASC, id ASC', [user.id]);
  const helpRow = queryOne(db, 'SELECT ai_chat_help_seen, ai_ui_settings FROM users WHERE id = ?', [user.id]);
  const helpSeen = !!(helpRow && helpRow.ai_chat_help_seen);
  const uiSettings = uiPrefs.sanitize(helpRow && helpRow.ai_ui_settings);
  res.json({
    success: true,
    data: {
      aiEnabled: String(settings.ai_enabled ?? '1') !== '0',
      streamEnabled: String(settings.ai_stream_enabled ?? '1') !== '0',
      reasoningEnabled: String(settings.ai_reasoning_enabled ?? '1') !== '0',
      autoContinue: String(settings.ai_auto_continue ?? '1') !== '0',
      autoContinueMax: parseIntSafe(settings.ai_auto_continue_max, 3, 0, 5),
      predictEnabled: String(settings.ai_predict_enabled ?? '1') !== '0',
      predictCount: parseIntSafe(settings.ai_predict_count, 3, 1, 5),
      contextSize: parseIntSafe(settings.ai_context_size, 16000, 1024, 1000000),
      worldDefaults: {
        recursion: String(settings.ai_world_recursion ?? '1') !== '0',
        recursionSteps: parseIntSafe(settings.ai_world_recursion_steps, 4, 0, 20),
        budgetPercent: parseIntSafe(settings.ai_world_budget_percent, 25, 0, 100),
        scanDepth: parseIntSafe(settings.ai_world_scan_depth, 6, 0, 100)
      },
      defaultModel: settings.ai_default_model || '',
      defaultTokenMode: settings.ai_default_token_mode || 'balanced',
      allowUserModels: String(settings.ai_allow_user_models ?? '1') !== '0',
      memoryDefaults: {
        enabled: String(settings.ai_memory_enabled ?? '1') !== '0',
        mode: settings.ai_memory_mode || 'summary',
        interval: parseInt(settings.ai_memory_interval, 10) || 10
      },
      conversations, roles, models, globalModels, providers, presets, promptTemplates, regexScripts,
      personas: rpService.listPersonas(db, user.id),
      visualPrefs: rpService.getUserVisualPrefs(db, user.id),
      layoutPrefs: rpService.getUserLayoutPrefs(db, user.id),
      ...(() => {
        const fd = rpService.listConvFolders(db, user.id);
        return { folders: fd.folders, folderMap: fd.map };
      })(),
      rpDefaults: {
        format: String(settings.ai_rp_default_format ?? '1') !== '0',
        hud: String(settings.ai_rp_default_hud ?? '1') !== '0',
        vn: String(settings.ai_rp_default_vn ?? '1') !== '0',
        maxPersonas: Math.min(Math.max(parseInt(settings.ai_rp_max_personas, 10) || 20, 1), 50)
      },
      quota: quota.quota, quotaOk: quota.ok, quotaUnlimited: quota.unlimited,
      // 默认模型（会话未显式指定时）是否为用户自填模型——自有 API 不受站内配额限制
      defaultModelIsOwn: aiChatService.isOwnModel(db, user.id, ''),
      helpSeen,
      canExport: canExportCards,
      canGenerateImage,
      canPublishNovels: user.role === 'super_admin' || hasPermKey(res.locals.userPermissions || [], 'novels.create') || hasPermKey(res.locals.userPermissions || [], 'novels.manage'),
      modelSlots: getUserModelSlots(db, user.id),
      uiTemplates: uiTemplates.listUiTemplates(db, user.id),
      illustStyles: autoIllust.ILLUST_STYLES,
      toolsGlobalEnabled: String(settings.ai_tools_enabled ?? '1') !== '0',
      webSearchGlobalEnabled: String(settings.ai_web_search_enabled ?? '1') !== '0',
      transferEnabled: String(settings.ai_transfer_enabled ?? '1') !== '0',
      uiSettings
    }
  });
});

// 标记当前账户已看过 AI 聊天使用指南（首次自动弹窗关闭后调用，幂等）
router.post('/ai-chat/api/help-seen', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  db.run('UPDATE users SET ai_chat_help_seen = 1 WHERE id = ?', [req.session.user.id]);
  saveDatabase();
  res.json({ success: true });
});

// 保存外观偏好（RP-Hub 式 UI 自定义；仅作用于 /ai-chat 与 /characters）
router.post('/ai-chat/api/ui-settings', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const saved = uiPrefs.serialize(req.body && req.body.settings);
  db.run('UPDATE users SET ai_ui_settings = ? WHERE id = ?', [saved, req.session.user.id]);
  saveDatabase();
  res.json({ success: true, data: JSON.parse(saved) });
});

// 重置外观偏好为默认
router.post('/ai-chat/api/ui-settings/reset', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const saved = uiPrefs.serialize({});
  db.run('UPDATE users SET ai_ui_settings = ? WHERE id = ?', [saved, req.session.user.id]);
  saveDatabase();
  res.json({ success: true, data: JSON.parse(saved) });
});

// 新建会话
router.post('/ai-chat/api/conversations', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const conv = aiChatService.createConversation(req.db, req.session.user, req.body);
    res.json({ success: true, data: conv, pending_book: pendingBookFor(req.db, conv, req.session.user.id) });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// 群聊成员/模式管理
router.post('/ai-chat/api/conversations/group', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.body.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  try {
    const updated = aiChatService.updateGroup(req.db, req.session.user, conv, {
      members: req.body.members, mode: req.body.mode, title: req.body.title
    });
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// 重命名会话
router.post('/ai-chat/api/conversations/rename', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.body.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  aiChatService.renameConversation(req.db, conv, req.body.title);
  res.json({ success: true });
});

// 置顶 / 取消置顶会话（复用 status = 'pinned' / 'active'）
router.post('/ai-chat/api/conversations/pin', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.body.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const pinned = req.body.pinned === true || req.body.pinned === 1 || req.body.pinned === '1';
  const status = aiChatService.pinConversation(req.db, conv, pinned);
  res.json({ success: true, data: { id: conv.id, status } });
});

// 首轮对话智能自动命名（不计站内配额，失败静默降级首句截断）
router.post('/ai-chat/api/conversations/auto-title', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, async (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.body.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  try {
    const out = await aiChatService.autoGenerateTitle(req.db, req.session.user, conv, Boolean(req.body.force));
    res.json({ success: true, data: { id: conv.id, title: out.title, updated: out.updated } });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || '自动命名失败' });
  }
});

// 多模态图片附件上传（私有目录 + 魔数校验 + ≤5MB）
const ATTACH_MAX_BYTES = 5 * 1024 * 1024;
const ATTACH_ALLOWED_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);
const ATTACH_SAFE_RE = /^[a-f0-9-]+\.(png|jpg|jpeg|webp|gif)$/i;

function verifyImageMagic(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ext: 'png', mime: 'image/png' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return { ext: 'gif', mime: 'image/gif' };
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  return null;
}

router.post('/ai-chat/api/attachments', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, async (req, res) => {
  const rawDataUrl = String((req.body && req.body.dataUrl) || '').trim();
  const match = rawDataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return res.status(400).json({ error: '仅支持 PNG / JPG / WebP / GIF 图片附件' });
  let buf;
  try {
    buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  } catch (e) {
    return res.status(400).json({ error: '图片数据格式无效' });
  }
  if (!buf.length || buf.length > ATTACH_MAX_BYTES) {
    return res.status(400).json({ error: '单张图片大小须在 5MB 以内' });
  }
  const detected = verifyImageMagic(buf);
  if (!detected || !ATTACH_ALLOWED_EXT.has(detected.ext)) {
    return res.status(400).json({ error: '图片内容校验失败（非有效图片文件）' });
  }
  const dir = path.resolve(aiChatService.getAttachmentDir(req.session.user.id));
  await fs.promises.mkdir(dir, { recursive: true });
  const filename = `${crypto.randomUUID()}.${detected.ext}`;
  const fullPath = path.resolve(dir, filename);
  if (!fullPath.startsWith(dir + path.sep)) {
    return res.status(400).json({ error: '非法文件名' });
  }
  await fs.promises.writeFile(fullPath, buf);
  const safeName = String((req.body && req.body.name) || filename).replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
  res.json({
    success: true,
    data: {
      filename,
      name: safeName,
      mime: detected.mime,
      size: buf.length,
      url: '/ai-chat/api/attachments/' + filename
    }
  });
});

// 多模态图片附件私有鉴权读取（仅本人可访问）
router.get('/ai-chat/api/attachments/:filename', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const filename = String(req.params.filename || '').trim();
  if (!ATTACH_SAFE_RE.test(filename)) return res.status(404).end();
  const dir = path.resolve(aiChatService.getAttachmentDir(req.session.user.id));
  const fullPath = path.resolve(dir, filename);
  if (!fullPath.startsWith(dir + path.sep) || !fs.existsSync(fullPath)) {
    return res.status(404).end();
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(fullPath);
});

// 切换会话角色（空会话切换角色时自动注入该角色的开场白）
router.post('/ai-chat/api/conversations/role', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const roleId = parseInt(req.body.role_id, 10) || null;
  let greeting = '';
  let roleRow = null;
  if (roleId) {
    roleRow = queryOne(db, `SELECT id, greeting, alternate_greetings, world_book FROM ai_roles WHERE id = ? AND ${ROLE_VISIBLE_WHERE}`, [roleId, req.session.user.id, req.session.user.id]);
    if (!roleRow) return res.status(404).json({ error: '角色不存在' });
    // 支持备选开场白：greeting_index 0=first_mes，1..n=alternate_greetings[n-1]
    greeting = characterCards.pickGreeting(roleRow, req.body.greeting_index);
  }
  const msgCount = queryOne(db, 'SELECT COUNT(*) AS c FROM ai_messages WHERE conversation_id = ?', [conv.id]);
  const isEmptyConv = !msgCount || msgCount.c === 0;
  db.run('UPDATE ai_conversations SET role_id = ? WHERE id = ?', [roleId, conv.id]);
  // 空会话切换角色 → 重置世界书注入标记，让新角色的 lorebook 可以再次弹窗勾选；
  // 已有消息的会话不打扰（可在世界书面板手动「从角色卡导入」）
  if (roleId && isEmptyConv) {
    db.run('UPDATE ai_conversations SET book_imported = 0 WHERE id = ?', [conv.id]);
  }
  // 会话尚无任何消息且角色带开场白 → 注入开场白作为第一条 AI 消息
  if (greeting && isEmptyConv) {
    const { estimateTokens } = require('./services/utils');
    db.run(`INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, model, status)
      VALUES (?, 0, 'assistant', ?, ?, '', 'done')`,
    [conv.id, greeting, estimateTokens(greeting)]);
    db.run('UPDATE ai_conversations SET message_count = message_count + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [conv.id]);
  }
  saveDatabase();
  const updated = queryOne(db, 'SELECT * FROM ai_conversations WHERE id = ?', [conv.id]);
  res.json({ success: true, data: updated, pending_book: pendingBookFor(db, updated, req.session.user.id) });
});

// 应用角色卡世界书到当前会话（弹窗勾选后提交；skip=true 表示本次不导入，同样标记已处理避免重复弹窗）
// 条目内容一律由服务端从角色卡读取，前端只提交选中的 index，避免借该接口写入任意内容
router.post('/ai-chat/api/conversations/book-apply', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  if (!conv.role_id) return res.status(400).json({ error: '当前会话未选择角色' });
  const role = queryOne(db, 'SELECT id, name, world_book FROM ai_roles WHERE id = ? AND (is_official = 1 OR user_id = ?)',
    [conv.role_id, req.session.user.id]);
  if (!role) return res.status(404).json({ error: '角色不存在' });

  const entries = characterCards.bookEntriesForInjection(role);
  if (!entries.length) {
    db.run('UPDATE ai_conversations SET book_imported = 1 WHERE id = ?', [conv.id]);
    saveDatabase();
    return res.json({ success: true, data: { imported: 0, skipped: 0, total: 0 } });
  }
  if (req.body.skip === true || req.body.skip === 'true' || req.body.skip === 1) {
    db.run('UPDATE ai_conversations SET book_imported = 1 WHERE id = ?', [conv.id]);
    saveDatabase();
    return res.json({ success: true, data: { imported: 0, skipped: entries.length, total: entries.length, declined: true } });
  }

  const selected = Array.isArray(req.body.selected)
    ? req.body.selected.map(i => parseInt(i, 10)).filter(i => !Number.isNaN(i) && i >= 0 && i < entries.length)
    : null;
  const chosen = selected ? selected.map(i => entries[i]) : entries;
  const existing = new Set(queryAll(db, 'SELECT key FROM ai_world_book WHERE conversation_id = ?', [conv.id])
    .map(r => String(r.key || '').trim().toLowerCase()));
  let imported = 0;
  let dupSkipped = 0;
  chosen.forEach(e => {
    const k = String(e.key || '').trim().toLowerCase();
    if (k && existing.has(k)) { dupSkipped++; return; }
    db.run(`INSERT INTO ai_world_book (conversation_id, key, content, position, sort_order, enabled, constant,
        secondary_keys, selective, probability, depth) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [conv.id, e.key, e.content, e.position, e.sort_order, e.enabled, e.constant,
      e.secondary_keys, e.selective, e.probability, e.depth]);
    if (k) existing.add(k);
    imported++;
  });
  db.run('UPDATE ai_conversations SET book_imported = 1 WHERE id = ?', [conv.id]);
  saveDatabase();
  res.json({ success: true, data: { imported, skipped: dupSkipped, total: entries.length, book_name: role.name } });
});

// 切换会话模型
router.post('/ai-chat/api/conversations/model', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const model = String(req.body.model || '').trim().slice(0, 100);
  if (model) {
    const settings = getSettings(db);
    const allowUserModels = String(settings.ai_allow_user_models ?? '1') !== '0';
    const scope = allowUserModels ? '(user_id = ? OR user_id IS NULL)' : 'user_id IS NULL';
    const exists = queryOne(db, `SELECT id FROM ai_models WHERE is_enabled = 1 AND model_key = ? AND ${scope}`,
      allowUserModels ? [model, req.session.user.id] : [model]);
    if (!exists) return res.status(400).json({ error: '模型不存在或未启用' });
  }
  db.run('UPDATE ai_conversations SET model = ? WHERE id = ?', [model, conv.id]);
  saveDatabase();
  res.json({ success: true });
});

// 删除会话
router.post('/ai-chat/api/conversations/delete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.body.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  aiChatService.deleteConversation(req.db, conv);
  res.json({ success: true });
});

// 导入聊天记录（JSON）
router.post('/ai-chat/api/conversations/import', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const data = req.body;
  if (!data || !data.chat_export || !Array.isArray(data.messages)) {
    return res.status(400).json({ error: '无效的聊天记录格式' });
  }
  const title = String(data.title || '导入的对话').trim().slice(0, 100);
  const { estimateTokens } = require('./services/utils');

  // 如果导出包含角色信息，尝试查找或忽略
  let roleId = null;
  if (data.character && data.character.name) {
    const role = queryOne(db, 'SELECT id FROM ai_roles WHERE LOWER(name) = LOWER(?) AND (is_official = 1 OR user_id = ?)',
      [data.character.name, user.id]);
    if (role) roleId = role.id;
  }

  const conv = aiChatService.createConversation(db, user, { title: title, role_id: roleId });

  // 批量插入消息
  const stmt = db.prepare('INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, model, status) VALUES (?, 0, ?, ?, ?, ?, ?)');
  let msgCount = 0;
  try {
    data.messages.forEach(function (m) {
      var role = String(m.role || 'user').trim();
      if (role !== 'user' && role !== 'assistant' && role !== 'system') role = 'user';
      var content = String(m.content || '').trim();
      if (!content) return;
      content = content.slice(0, 32000);
      var model = String(m.model || '').slice(0, 100);
      stmt.run([conv.id, role, content, estimateTokens(content), model, 'done']);
      msgCount++;
    });
  } finally {
    if (typeof stmt.free === 'function') stmt.free();
    else if (typeof stmt.finalize === 'function') stmt.finalize();
  }

  if (msgCount > 0) {
    db.run('UPDATE ai_conversations SET message_count = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [msgCount, conv.id]);
  }
  saveDatabase();

  const full = queryOne(db, 'SELECT * FROM ai_conversations WHERE id = ?', [conv.id]);
  res.json({ success: true, data: full });
});

// 会话消息列表（当前分支 + 分页可选 + 候选数/隐藏态/RP配置 + 世界书时序 + 摘要记忆）
router.get('/ai-chat/api/conversations/:id/messages', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const conv = aiChatService.getOwnConversation(db, user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const branchId = conv.current_branch_id || 0;
  const totalRow = queryOne(db, 'SELECT COUNT(*) AS c FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND (is_active = 1 OR is_active IS NULL)', [conv.id, branchId]);
  const totalMessages = (totalRow && Number(totalRow.c)) || 0;
  const limitParam = parseInt(req.query.limit, 10) || 0;
  const beforeId = parseInt(req.query.before_id, 10) || 0;

  let messages;
  let hasMore = false;
  const cols = 'id, branch_id, role, content, tokens, input_tokens, output_tokens, model, status, error, is_pinned, quoted_message_id, created_at, alternate_of, is_active, speaker_role_id, is_image, image_url, reasoning, gen_info';
  if (limitParam > 0) {
    const safeLimit = Math.min(Math.max(limitParam, 1), 200);
    if (beforeId > 0) {
      const desc = queryAll(db, `SELECT ${cols} FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND (is_active = 1 OR is_active IS NULL) AND id < ? ORDER BY id DESC LIMIT ?`, [conv.id, branchId, beforeId, safeLimit + 1]);
      hasMore = desc.length > safeLimit;
      messages = desc.slice(0, safeLimit).reverse();
    } else {
      const desc = queryAll(db, `SELECT ${cols} FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND (is_active = 1 OR is_active IS NULL) ORDER BY id DESC LIMIT ?`, [conv.id, branchId, safeLimit + 1]);
      hasMore = desc.length > safeLimit;
      messages = desc.slice(0, safeLimit).reverse();
    }
  } else {
    messages = queryAll(db, `SELECT ${cols} FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND (is_active = 1 OR is_active IS NULL) ORDER BY id ASC`, [conv.id, branchId]);
  }

  // 合并对 AI 隐藏标记与 Swipe 候选计数（单次 SQL 批查，无 N+1）
  const hiddenSet = rpService.getHiddenMessageSet(db, conv.id);
  const altGroups = new Map();
  queryAll(db, 'SELECT id, COALESCE(alternate_of, id) AS root_id FROM ai_messages WHERE conversation_id = ? AND branch_id = ? ORDER BY id ASC', [conv.id, branchId])
    .forEach(r => {
      if (!altGroups.has(r.root_id)) altGroups.set(r.root_id, []);
      altGroups.get(r.root_id).push(r.id);
    });
  messages.forEach(m => {
    m.hidden_from_ai = hiddenSet.has(m.id) ? 1 : 0;
    const rootId = m.alternate_of || m.id;
    const grp = altGroups.get(rootId) || [m.id];
    m.alt_count = grp.length;
    m.alt_index = Math.max(0, grp.indexOf(m.id));
  });

  // 角色开场白数量（供首条开场白原生左右滑动）
  let greetingCount = 0;
  if (!conv.is_group && conv.role_id) {
    const roleRow = queryOne(db, 'SELECT greeting, alternate_greetings FROM ai_roles WHERE id = ?', [conv.role_id]);
    if (roleRow) {
      const alts = characterCards.strArray(roleRow.alternate_greetings, 2000, 10);
      greetingCount = (roleRow.greeting ? 1 : 0) + alts.length;
    }
  }

  const branches = queryAll(db, 'SELECT id, name, parent_message_id, created_at FROM ai_branches WHERE conversation_id = ? ORDER BY id ASC', [conv.id]);
  const rawWb = queryAll(db, 'SELECT id, key, content, position, enabled, constant, sort_order, secondary_keys, selective, probability, depth FROM ai_world_book WHERE conversation_id = ? ORDER BY sort_order ASC, id ASC', [conv.id]);
  const timingMap = rpService.getWorldBookTimingMap(db, conv.id);
  const worldBook = rawWb.map(e => Object.assign({}, e, timingMap.get(e.id) || { sticky: 0, cooldown: 0, delay: 0, exclude_recursion: 0 }));
  const summaries = queryAll(db, "SELECT id, content, created_at FROM ai_memories WHERE conversation_id = ? AND type = 'summary' ORDER BY id ASC", [conv.id]);
  const rpConfig = rpService.getConvRpConfig(db, conv.id);
  const advConfig = advancedConfig.getConvAdvancedConfig(db, conv.id);
  const uiStates = uiTemplates.getConvUiStates(db, conv.id, branchId);
  const illustMap = autoIllust.getMessageIllustMap(db, messages.map(m => m.id));
  messages.forEach(m => {
    const ill = illustMap.get(m.id);
    if (ill && ill.length) m.illustrations = ill;
  });
  res.json({ success: true, data: { conversation: conv, messages, branches, worldBook, summaries, rpConfig, advConfig, uiStates, greetingCount, hasMore, totalMessages } });
});

// 流式响应公共封装（SSE + 心跳 + 客户端断开中止）
function streamCompletionResponse(req, res, runFn) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const abortController = new AbortController();
  const heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) { /* ignore */ } }, 15000);
  if (heartbeat.unref) heartbeat.unref();
  res.on('close', () => {
    clearInterval(heartbeat);
    abortController.abort();
  });

  const sendEvent = (event, data) => {
    try { res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'); } catch (e) { /* ignore */ }
  };

  Promise.resolve().then(() => runFn(abortController.signal, sendEvent))
    .catch(err => {
      sendEvent('error', { message: err.message || '生成失败', messageId: err.messageId });
      sendEvent('done', { error: true });
    })
    .finally(() => {
      clearInterval(heartbeat);
      try { res.end(); } catch (e) { /* ignore */ }
    });
}

// 发送消息（SSE 流式）
router.post('/ai-chat/api/send', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatSendLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const convId = parseInt(req.body.conversation_id, 10);
  if (!convId) return res.status(400).json({ error: '参数错误' });
  const conv = aiChatService.getOwnConversation(db, user, convId);
  if (!conv) return res.status(404).json({ error: '会话不存在' });

  const streamEnabled = String(getSettings(db).ai_stream_enabled ?? '1') !== '0';
  const reasoningOn = String(getSettings(db).ai_reasoning_enabled ?? '1') !== '0';
  const isGroup = !!conv.is_group;
  streamCompletionResponse(req, res, async (signal, sendEvent) => {
    const result = await aiChatService.sendMessage(db, user, conv, String(req.body.content || ''), {
      stream: streamEnabled,
      signal,
      speakerRoleId: parseInt(req.body.speaker_role_id, 10) || undefined,
      quotedMessageId: parseInt(req.body.quoted_message_id, 10) || null,
      attachments: Array.isArray(req.body.attachments) ? req.body.attachments : [],
      tokenMode: req.body.token_mode,
      onDelta: streamEnabled ? delta => sendEvent('delta', { delta }) : undefined,
      onReasoning: streamEnabled && reasoningOn ? delta => sendEvent('reasoning', { delta }) : undefined,
      onContinue: streamEnabled ? info => sendEvent('continue', info) : undefined,
      onToolEvent: evt => sendEvent('tool', evt),
      onSpeaker: isGroup ? sp => sendEvent('speaker', sp) : undefined,
      onResult: isGroup ? (r, sp) => sendEvent('message', {
        id: r.messageId, content: r.content, tokens: r.tokens, inputTokens: r.inputTokens, outputTokens: r.outputTokens,
        cachedTokens: r.cachedTokens || 0, reasoningTokens: r.reasoningTokens || 0,
        model: r.model, quota: r.quota, reasoning: r.reasoning, gen_info: r.genInfo,
        uiStates: r.uiStates || null, illustAnchors: r.illustAnchors || [], toolTrace: r.toolTrace || [],
        speaker_role_id: sp.id, speaker_name: sp.name
      }) : undefined
    });
    if (result.noReply) {
      sendEvent('done', { noReply: true });
      return;
    }
    if (!isGroup) {
      sendEvent('message', {
        id: result.messageId, content: result.content, tokens: result.tokens,
        inputTokens: result.inputTokens, outputTokens: result.outputTokens,
        cachedTokens: result.cachedTokens || 0, reasoningTokens: result.reasoningTokens || 0,
        model: result.model, quota: result.quota, reasoning: result.reasoning, gen_info: result.genInfo,
        uiStates: result.uiStates || null, illustAnchors: result.illustAnchors || [], toolTrace: result.toolTrace || []
      });
    }
    sendEvent('done', { aborted: !!result.aborted });
  });
});

// 群聊手动顶帖：指定成员对当前上下文回复（SSE 流式）
router.post('/ai-chat/api/group/reply', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatSendLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const conv = aiChatService.getOwnConversation(db, user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const streamEnabled = String(getSettings(db).ai_stream_enabled ?? '1') !== '0';
  const reasoningOn = String(getSettings(db).ai_reasoning_enabled ?? '1') !== '0';
  streamCompletionResponse(req, res, async (signal, sendEvent) => {
    const { result, speaker } = await aiChatService.groupReply(db, user, conv, req.body.role_id, {
      stream: streamEnabled,
      signal,
      tokenMode: req.body.token_mode,
      onDelta: streamEnabled ? delta => sendEvent('delta', { delta }) : undefined,
      onReasoning: streamEnabled && reasoningOn ? delta => sendEvent('reasoning', { delta }) : undefined,
      onContinue: streamEnabled ? info => sendEvent('continue', info) : undefined,
      onSpeaker: sp => sendEvent('speaker', sp)
    });
    sendEvent('message', {
      id: result.messageId, content: result.content, tokens: result.tokens, inputTokens: result.inputTokens, outputTokens: result.outputTokens,
      cachedTokens: result.cachedTokens || 0, reasoningTokens: result.reasoningTokens || 0,
      model: result.model, quota: result.quota, gen_info: result.genInfo,
      speaker_role_id: speaker.id, speaker_name: speaker.name
    });
    sendEvent('done', { aborted: !!result.aborted });
  });
});

// 重新生成（SSE 流式）
router.post('/ai-chat/api/messages/regenerate', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatSendLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const targetId = parseInt(req.body.message_id, 10);
  const convId = parseInt(req.body.conversation_id, 10);
  if (!targetId || !convId) return res.status(400).json({ error: '参数错误' });
  const conv = aiChatService.getOwnConversation(db, user, convId);
  if (!conv) return res.status(404).json({ error: '会话不存在' });

  const streamEnabled = String(getSettings(db).ai_stream_enabled ?? '1') !== '0';
  const reasoningOn = String(getSettings(db).ai_reasoning_enabled ?? '1') !== '0';
  streamCompletionResponse(req, res, async (signal, sendEvent) => {
    const result = await aiChatService.regenerateMessage(db, user, conv, targetId, {
      stream: streamEnabled,
      signal,
      tokenMode: req.body.token_mode,
      onDelta: streamEnabled ? delta => sendEvent('delta', { delta }) : undefined,
      onReasoning: streamEnabled && reasoningOn ? delta => sendEvent('reasoning', { delta }) : undefined,
      onContinue: streamEnabled ? info => sendEvent('continue', info) : undefined
    });
    sendEvent('message', {
      id: result.messageId, content: result.content, tokens: result.tokens, inputTokens: result.inputTokens, outputTokens: result.outputTokens,
      cachedTokens: result.cachedTokens || 0, reasoningTokens: result.reasoningTokens || 0,
      model: result.model, quota: result.quota, gen_info: result.genInfo
    });
    sendEvent('done', { aborted: !!result.aborted });
  });
});

// 预测用户接下来可能发送的消息（建议回复，非流式）
router.post('/ai-chat/api/predict', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, async (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  try {
    const result = await aiChatService.predictReplies(req.db, req.session.user, conv, {});
    res.json({ success: true, suggestions: result.suggestions || [] });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || '预测失败' });
  }
});

// 收藏 / 取消收藏消息（复用 ai_messages.is_pinned）
router.post('/ai-chat/api/messages/pin', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const { msg, conv } = aiChatService.getOwnMessage(req.db, req.session.user, parseInt(req.body.message_id || req.body.id, 10)) || {};
  if (!msg) return res.status(404).json({ error: '消息不存在' });
  const pinned = req.body.pinned === true || req.body.pinned === 1 || req.body.pinned === '1';
  const val = aiChatService.pinMessage(req.db, conv, msg, pinned);
  res.json({ success: true, data: { id: msg.id, is_pinned: val } });
});

// 编辑消息（同时支持 user 与 assistant 消息，重算 tokens 纠正 OOC）
router.post('/ai-chat/api/messages/edit', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const { msg, conv } = aiChatService.getOwnMessage(req.db, req.session.user, parseInt(req.body.message_id, 10)) || {};
  if (!msg) return res.status(404).json({ error: '消息不存在' });
  const updated = aiChatService.editMessage(req.db, conv, msg, req.body.content);
  res.json({ success: true, data: { id: msg.id, content: updated.content, tokens: updated.tokens } });
});

// 切换消息「对 AI 隐藏」标记（OOC 备注不进入 prompt）
router.post('/ai-chat/api/messages/hide', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const { msg } = aiChatService.getOwnMessage(req.db, req.session.user, parseInt(req.body.message_id || req.body.id, 10)) || {};
  if (!msg) return res.status(404).json({ error: '消息不存在' });
  const hidden = req.body.hidden === true || req.body.hidden === 1 || req.body.hidden === '1';
  const val = rpService.setMessageHidden(req.db, msg.id, hidden);
  res.json({ success: true, data: { id: msg.id, hidden_from_ai: val } });
});

// 删除消息：支持 mode = 'single'（仅删此条）或 'rewind'（回溯至此及之后同分支消息）
router.post('/ai-chat/api/messages/delete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const { msg, conv } = aiChatService.getOwnMessage(req.db, req.session.user, parseInt(req.body.message_id, 10)) || {};
  if (!msg) return res.status(404).json({ error: '消息不存在' });
  const mode = req.body.mode === 'single' ? 'single' : 'rewind';
  aiChatService.deleteMessage(req.db, conv, msg, mode);
  res.json({ success: true, data: { mode } });
});

// 首条开场白左右滑动（展开宏并原地更新开场白内容）
router.post('/ai-chat/api/messages/greeting-swipe', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const conv = aiChatService.getOwnConversation(db, user, parseInt(req.body.conversation_id, 10));
  if (!conv || !conv.role_id) return res.status(404).json({ error: '会话或角色不存在' });
  const msg = queryOne(db, 'SELECT * FROM ai_messages WHERE id = ? AND conversation_id = ?', [parseInt(req.body.message_id, 10), conv.id]);
  if (!msg || msg.role !== 'assistant') return res.status(404).json({ error: '开场白消息不存在' });
  const role = queryOne(db, 'SELECT name, greeting, alternate_greetings FROM ai_roles WHERE id = ?', [conv.role_id]);
  if (!role) return res.status(404).json({ error: '角色不存在' });
  const list = [];
  if (role.greeting) list.push(role.greeting);
  characterCards.strArray(role.alternate_greetings, 2000, 10).forEach(g => { if (g) list.push(g); });
  if (!list.length) return res.status(400).json({ error: '该角色暂无开场白' });
  const idx = ((parseInt(req.body.index, 10) || 0) % list.length + list.length) % list.length;
  const persona = rpService.resolvePersona(db, user.id, conv.id);
  const content = expandMacros(list[idx], { char: role.name || '', user: persona.name, persona: persona.description });
  const updated = aiChatService.editMessage(db, conv, msg, content);
  res.json({ success: true, data: { id: msg.id, content: updated.content, tokens: updated.tokens, index: idx, total: list.length } });
});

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
  limits: { fileSize: 4 * 1024 * 1024 }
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
      return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? '图片大小不能超过 4MB' : ('上传失败: ' + err.message) });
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

// 导出会话为 Markdown 剧本 / 纯文本 / JSON
router.get('/ai-chat/api/conversations/:id/export', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const conv = aiChatService.getOwnConversation(db, user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const branchId = conv.current_branch_id || 0;
  const msgs = queryAll(db, 'SELECT id, role, content, model, speaker_role_id, reasoning, created_at FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND (is_active = 1 OR is_active IS NULL) ORDER BY id ASC', [conv.id, branchId]);
  const roleMap = {};
  queryAll(db, 'SELECT id, name FROM ai_roles').forEach(r => { roleMap[r.id] = r.name; });
  const persona = rpService.resolvePersona(db, user.id, conv.id);
  const convRoleName = conv.role_id ? (roleMap[conv.role_id] || 'AI') : 'AI';
  const format = String(req.query.format || 'md').toLowerCase();
  const safeName = String(conv.title || 'chat').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 60) || 'chat';

  if (format === 'json') {
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(safeName)}.json"`);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.send(JSON.stringify({ chat_export: true, title: conv.title, branch_id: branchId, messages: msgs }, null, 2));
  }
  if (format === 'txt') {
    const lines = [`=== ${conv.title || '对话记录'} ===`, ''];
    msgs.forEach(m => {
      const who = m.role === 'user' ? persona.name : (roleMap[m.speaker_role_id] || convRoleName);
      lines.push(`[${who}]`, String(m.content || '').replace(/<status>[\s\S]*?<\/status>/gi, '').trim(), '');
    });
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(safeName)}.txt"`);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.send(lines.join('\n'));
  }
  const mdLines = [`# ${conv.title || '对话剧本'}`, '', `> 主角人设：${persona.name} ｜ 角色：${convRoleName}`, ''];
  msgs.forEach(m => {
    const who = m.role === 'user' ? persona.name : (roleMap[m.speaker_role_id] || convRoleName);
    const body = String(m.content || '').replace(/<status>[\s\S]*?<\/status>/gi, '').trim();
    mdLines.push(`### ${who}`, '', body, '');
  });
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(safeName)}.md"`);
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  return res.send(mdLines.join('\n'));
});

// 分叉（在此消息之后创建新分支）
router.post('/ai-chat/api/messages/fork', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const { msg, conv } = aiChatService.getOwnMessage(req.db, req.session.user, parseInt(req.body.message_id, 10)) || {};
  if (!msg) return res.status(404).json({ error: '消息不存在' });
  const branch = aiChatService.forkConversation(req.db, conv, msg);
  res.json({ success: true, data: branch });
});

// 切换分支
router.post('/ai-chat/api/branches/switch', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  if (!aiChatService.switchBranch(req.db, conv, parseInt(req.body.branch_id, 10) || 0)) {
    return res.status(404).json({ error: '分支不存在' });
  }
  res.json({ success: true });
});

// 删除分支
router.post('/ai-chat/api/branches/delete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  if (!aiChatService.deleteBranch(req.db, conv, parseInt(req.body.branch_id, 10) || 0)) {
    return res.status(404).json({ error: '分支不存在' });
  }
  res.json({ success: true });
});

// 世界书列表（附自动识别诊断：哪些条目会被自动常驻 / 自动补了哪些二级触发词）
router.get('/ai-chat/api/world-book', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.query.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const list = queryAll(db, 'SELECT id, key, content, position, enabled, constant, sort_order, secondary_keys, selective, probability, depth FROM ai_world_book WHERE conversation_id = ? ORDER BY sort_order ASC, id ASC', [conv.id]);
  const { worldBookConfig } = require('./services/context');
  const worldBookAuto = require('./services/world-book');
  const cfg = worldBookConfig(getSettings(db));
  const enhanced = worldBookAuto.enhanceEntries(list, { autoSecondary: cfg.autoSecondary, autoConstant: cfg.autoConstant });
  const timingMap = rpService.getWorldBookTimingMap(db, conv.id);
  const data = list.map((row, i) => {
    const auto = enhanced.entries[i]._auto || { keys: [], constant: false, reason: '' };
    const timing = timingMap.get(row.id) || { sticky: 0, cooldown: 0, delay: 0, exclude_recursion: 0 };
    return Object.assign({}, row, timing, {
      auto_constant: auto.constant,
      auto_reason: auto.reason,
      auto_secondary_keys: auto.keys
    });
  });
  res.json({
    success: true,
    data,
    auto: {
      enabled: cfg.autoEnhance,
      secondary: cfg.autoSecondary,
      constant: cfg.autoConstant,
      autoConstantCount: enhanced.autoConstantCount,
      autoSecondaryCount: enhanced.autoSecondaryCount
    }
  });
});

// 世界书保存（新建/更新）
router.post('/ai-chat/api/world-book', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });

  const id = parseInt(req.body.id, 10) || 0;
  const key = String(req.body.key || '').trim().slice(0, 100);
  const content = String(req.body.content || '').trim().slice(0, 20000);
  const position = WORLD_BOOK_POSITIONS.indexOf(req.body.position) !== -1 ? req.body.position : 'before_char';
  const sortOrder = parseInt(req.body.sort_order, 10) || 0;
  const enabled = req.body.enabled === false || req.body.enabled === 0 ? 0 : 1;
  const constant = req.body.constant === true || req.body.constant === 1 || req.body.constant === '1' ? 1 : 0;
  const secondaryKeys = String(req.body.secondary_keys || '').trim().slice(0, 300);
  const selective = req.body.selective === true || req.body.selective === 1 || req.body.selective === '1' ? 1 : 0;
  const probability = parseIntSafe(req.body.probability, 100, 0, 100);
  const depth = parseIntSafe(req.body.depth, 4, 0, 200);
  if (!content) return res.status(400).json({ error: '内容不能为空' });

  let targetEntryId = id;
  if (id) {
    const row = queryOne(db, 'SELECT id FROM ai_world_book WHERE id = ? AND conversation_id = ?', [id, conv.id]);
    if (!row) return res.status(404).json({ error: '条目不存在' });
    db.run(`UPDATE ai_world_book SET key = ?, content = ?, position = ?, sort_order = ?, enabled = ?, constant = ?,
      secondary_keys = ?, selective = ?, probability = ?, depth = ? WHERE id = ?`,
    [key, content, position, sortOrder, enabled, constant, secondaryKeys, selective, probability, depth, id]);
  } else {
    db.run(`INSERT INTO ai_world_book (conversation_id, key, content, position, sort_order, enabled, constant,
        secondary_keys, selective, probability, depth) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [conv.id, key, content, position, sortOrder, enabled, constant, secondaryKeys, selective, probability, depth]);
    const inserted = queryOne(db, 'SELECT id FROM ai_world_book WHERE id = last_insert_rowid()');
    targetEntryId = inserted ? inserted.id : 0;
  }
  if (targetEntryId) {
    rpService.saveWorldBookTiming(db, targetEntryId, {
      sticky: req.body.sticky,
      cooldown: req.body.cooldown,
      delay: req.body.delay,
      exclude_recursion: req.body.exclude_recursion
    });
  }
  saveDatabase();
  res.json({ success: true });
});

// 世界书删除
router.post('/ai-chat/api/world-book/delete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const row = queryOne(db, 'SELECT id FROM ai_world_book WHERE id = ? AND conversation_id = ?', [parseInt(req.body.id, 10), conv.id]);
  if (!row) return res.status(404).json({ error: '条目不存在' });
  db.run('DELETE FROM ai_world_book WHERE id = ?', [row.id]);
  saveDatabase();
  res.json({ success: true });
});

// 从默认世界书模板导入：把当前启用的默认条目复制进本会话（已存在的 key 跳过）
router.post('/ai-chat/api/world-book/import-defaults', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const defaultTimingMap = rpService.getDefaultWorldBookTimingMap(db);
  const defaults = queryAll(db, `SELECT id, key, content, position, sort_order, enabled, constant,
      secondary_keys, selective, probability, depth FROM ai_default_world_book WHERE enabled = 1 ORDER BY sort_order ASC, id ASC`);
  const existing = new Set(queryAll(db, 'SELECT key FROM ai_world_book WHERE conversation_id = ?', [conv.id]).map(r => String(r.key).trim().toLowerCase()));
  let imported = 0;
  defaults.forEach(e => {
    const k = String(e.key || '').trim();
    if (existing.has(k.toLowerCase())) return;
    db.run(`INSERT INTO ai_world_book (conversation_id, key, content, position, sort_order, enabled, constant,
        secondary_keys, selective, probability, depth) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [conv.id, k, e.content, e.position, e.sort_order, e.enabled, e.constant,
      e.secondary_keys || '', e.selective || 0, e.probability == null ? 100 : e.probability, e.depth == null ? 4 : e.depth]);
    const timing = defaultTimingMap.get(e.id);
    if (timing && (timing.sticky || timing.cooldown || timing.delay || timing.exclude_recursion)) {
      const createdEntry = queryOne(db, 'SELECT id FROM ai_world_book WHERE id = last_insert_rowid()');
      if (createdEntry) rpService.saveWorldBookTiming(db, createdEntry.id, timing);
    }
    imported++;
  });
  saveDatabase();
  res.json({ success: true, data: { imported, total: defaults.length } });
});

// 世界书文件导入（SillyTavern lorebook / 自有格式 / Markdown 解析后的条目批量写入）
router.post('/ai-chat/api/world-book/import', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const entries = Array.isArray(req.body.entries) ? req.body.entries.slice(0, 500) : [];
  if (!entries.length) return res.status(400).json({ error: '没有可导入的条目' });
  const existing = new Set(queryAll(db, 'SELECT key FROM ai_world_book WHERE conversation_id = ?', [conv.id]).map(r => String(r.key).trim().toLowerCase()));
  let imported = 0;
  let skipped = 0;
  entries.forEach((e, i) => {
    if (!e || typeof e !== 'object') { skipped++; return; }
    const key = String(e.key || '').trim().slice(0, 100);
    const content = String(e.content || '').trim().slice(0, 20000);
    if (!content || (key && existing.has(key.toLowerCase()))) { skipped++; return; }
    const position = WORLD_BOOK_POSITIONS.indexOf(e.position) !== -1 ? e.position : 'before_char';
    const enabled = e.enabled === 0 || e.enabled === false ? 0 : 1;
    const constant = e.constant === 1 || e.constant === true || e.constant === '1' ? 1 : 0;
    const sortOrder = parseInt(e.sort_order, 10) || i;
    const secondaryKeys = String(e.secondary_keys || '').trim().slice(0, 300);
    const selective = e.selective === 1 || e.selective === true || e.selective === '1' ? 1 : 0;
    const probability = parseIntSafe(e.probability, 100, 0, 100);
    const depth = parseIntSafe(e.depth, 4, 0, 200);
    db.run(`INSERT INTO ai_world_book (conversation_id, key, content, position, sort_order, enabled, constant,
        secondary_keys, selective, probability, depth) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [conv.id, key, content, position, sortOrder, enabled, constant, secondaryKeys, selective, probability, depth]);
    if (key) existing.add(key.toLowerCase());
    imported++;
  });
  saveDatabase();
  res.json({ success: true, data: { imported, skipped } });
});

// 会话级知识库（RAG）开关
router.post('/ai-chat/api/conversations/rag', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const ragEnabled = req.body.rag_enabled === true || req.body.rag_enabled === 1 || req.body.rag_enabled === '1' ? 1 : 0;
  db.run('UPDATE ai_conversations SET rag_enabled = ? WHERE id = ?', [ragEnabled, conv.id]);
  saveDatabase();
  res.json({ success: true });
});

// 记忆设置
router.post('/ai-chat/api/memory/settings', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const enabled = req.body.memory_enabled === true || req.body.memory_enabled === 1 ? 1 : 0;
  const mode = ['summary', 'vector', 'both', 'off'].indexOf(req.body.memory_mode) !== -1 ? req.body.memory_mode : 'summary';
  db.run('UPDATE ai_conversations SET memory_enabled = ?, memory_mode = ? WHERE id = ?', [enabled, mode, conv.id]);
  saveDatabase();
  res.json({ success: true });
});

// 手动刷新记忆（强制摘要最近消息）
router.post('/ai-chat/api/memory/refresh', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, async (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  try {
    const summary = await refreshSummary(db, conv, resolveModel(db, req.session.user.id), 20);
    res.json({ success: true, data: { summary } });
  } catch (err) {
    res.status(500).json({ error: err.message || '摘要生成失败' });
  }
});

// 记忆状态（逐轮总结/向量/分组统计，供补录弹窗）
router.get('/ai-chat/api/memory/status', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.query.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  res.json({ success: true, data: getMemoryStatus(db, conv) });
});

// 启动记忆补录（后台异步：逐轮总结/向量坐标/二次压缩）
router.post('/ai-chat/api/memory/backfill', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const conv = aiChatService.getOwnConversation(db, user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  let phases = Array.isArray(req.body.phases) ? req.body.phases : ['summaries', 'vectors', 'groups'];
  phases = phases.filter(p => ['summaries', 'vectors', 'groups'].indexOf(p) !== -1);
  if (!phases.length) phases = ['summaries', 'vectors', 'groups'];
  const modelInfo = resolveModel(db, user.id, conv.model);
  if (!modelInfo) return res.status(500).json({ error: '未配置可用模型' });
  const r = startBackfill(db, conv, modelInfo, phases);
  if (!r.ok) return res.status(400).json({ error: r.error });
  res.json({ success: true });
});

// 补录进度
router.get('/ai-chat/api/memory/backfill/progress', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const convId = parseInt(req.query.conversation_id, 10);
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, convId);
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const job = getBackfillProgress(conv.id);
  res.json({ success: true, data: job || { running: false, finished: false } });
});

// 取消补录
router.post('/ai-chat/api/memory/backfill/cancel', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const r = cancelBackfill(conv.id);
  if (!r.ok) return res.status(400).json({ error: r.error });
  res.json({ success: true });
});

// 创建/导入用户角色卡（完整兼容 Character Card V2/V3：世界书、备选开场白、tags、创作者信息）
router.post('/ai-chat/api/roles', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatRoleLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const norm = characterCards.parseRolePayload(req.body);
  if (!norm) return res.status(400).json({ error: '角色卡缺少名称，或设定/开场白/简介全为空' });
  // 来源标记：表单直填 = self；外部文件 / URL 导入 = external（站内广场导入走 /characters/api/import）
  const sourceType = req.body.source_type === 'external' ? 'external' : 'self';
  // 角色去重：与官方角色或本人已有角色同名（大小写不敏感）时拒绝
  const dup = queryOne(db, 'SELECT id, name FROM ai_roles WHERE LOWER(name) = LOWER(?) AND (is_official = 1 OR user_id = ?)', [norm.name, user.id]);
  if (dup) return res.status(400).json({ error: '同名角色「' + dup.name + '」已存在（官方角色或您的角色），请换一个名称' });

  const cols = characterCards.cardToColumns(norm);
  cols.avatar = characterCards.sanitizeAvatar(req.body.avatar || cols.avatar);
  const sourceUrl = characterCards.txt(req.body.source_url, 500);
  const license = characterCards.txt(req.body.license, 200);
  const columns = characterCards.ROLE_CARD_COLUMNS;
  db.run(`INSERT INTO ai_roles (${columns.join(', ')}, is_official, user_id, sort_order, source_type, source_url, license)
    VALUES (${columns.map(() => '?').join(', ')}, 0, ?, 0, ?, ?, ?)`,
  columns.map(k => cols[k]).concat([user.id, sourceType, sourceUrl, license]));

  const role = queryOne(db, 'SELECT * FROM ai_roles WHERE id = last_insert_rowid()');
  saveDatabase();
  res.json({ success: true, data: characterCards.chatRoleView(role, { canExport: canExportRoleCards(req, res) }) });
});

// 导出角色卡（chara_card_v2 JSON，含 character_book）
// 双重管控：需 aichat.export 高危权限；从广场导入的卡（source_type='hub'）一律拒绝，防内容外溢
router.get('/ai-chat/api/roles/export', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  if (!canExportRoleCards(req, res)) {
    return res.status(403).json({ error: '无导出权限，请先申请「AI聊天导出」权限' });
  }
  const id = parseInt(req.query.id, 10) || 0;
  const row = queryOne(db, 'SELECT * FROM ai_roles WHERE id = ? AND (is_official = 1 OR user_id = ?)', [id, user.id]);
  if (!row) return res.status(404).json({ error: '角色不存在' });
  if (!characterCards.canExportCard(row)) {
    return res.status(403).json({ error: '从角色卡广场导入的卡仅限站内使用，不支持导出' });
  }
  logActivity(db, {
    user_id: user.id, username: user.username, action: 'export', target_type: 'ai_role',
    target_id: row.id, target_title: row.name, detail: '导出角色卡（chara_card_v2）', ip: req.ip
  });
  const filename = (row.name || 'character').replace(/[\\/:*?"<>|]/g, '_') + '.json';
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', "attachment; filename=\"card.json\"; filename*=UTF-8''" + encodeURIComponent(filename));
  res.send(JSON.stringify(characterCards.roleToCard(row), null, 2));
});

// 角色卡详情（本人卡或官方卡；含设定全文、备选开场白与世界书）
router.get('/ai-chat/api/roles/:id(\\d+)', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const row = visibleRole(db, parseInt(req.params.id, 10), req.session.user.id);
  if (!row) return res.status(404).json({ error: '角色不存在' });
  res.json({ success: true, data: characterCards.chatRoleView(row, { canExport: canExportRoleCards(req, res) }) });
});

// 删除用户自建角色（官方角色不可删；同时清理引用该角色的会话）
router.post('/ai-chat/api/roles/delete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatRoleLimiter, (req, res) => {
  const db = req.db;
  const role = queryOne(db, 'SELECT * FROM ai_roles WHERE id = ?', [parseInt(req.body.id, 10)]);
  if (!role || role.user_id !== req.session.user.id) return res.status(404).json({ error: '角色不存在' });
  db.run('UPDATE ai_conversations SET role_id = NULL WHERE role_id = ? AND user_id = ?', [role.id, req.session.user.id]);
  db.run('DELETE FROM ai_role_blocks WHERE role_id = ?', [role.id]);
  db.run('DELETE FROM ai_roles WHERE id = ?', [role.id]);
  saveDatabase();
  res.json({ success: true });
});

// 从外部 URL 获取角色卡数据（best-effort 抓取 Next.js / 静态 JSON 页面）
router.post('/ai-chat/api/roles/fetch-url', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatRoleLimiter, async (req, res) => {
  const url = String(req.body.url || '').trim();
  if (!url) return res.status(400).json({ error: '请提供角色卡页面 URL' });
  if (!/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'URL 格式不正确' });

  try {
    // 安全抓取：禁内网/元数据地址、限重定向、限响应体积（防 SSRF 与内存耗尽）
    const { safeFetchBuffer } = require('../../core/utils/safe-fetch');
    const { buffer: buf, contentType: ct } = await safeFetchBuffer(url, { maxBytes: 2 * 1024 * 1024, maxRedirects: 3, timeoutMs: 15000 });

    let body;
    let encoding = 'utf-8';
    const charsetMatch = ct.toLowerCase().match(/charset=([^\s;]+)/);
    if (charsetMatch) {
      const detected = charsetMatch[1].replace(/['"]/g, '').toLowerCase();
      if (detected === 'gbk' || detected === 'gb2312' || detected === 'gb18030') encoding = 'gbk';
      else if (detected === 'latin1' || detected === 'iso-8859-1') encoding = 'latin1';
    }
    if (encoding !== 'utf-8') {
      try {
        const iconv = require('iconv-lite');
        body = iconv.decode(buf, encoding);
      } catch (e) { body = buf.toString('utf-8'); }
    } else {
      const raw = buf.toString('utf-8');
      const metaCharset = raw.match(/<meta[^>]+charset=["']?([^"'\s;>]+)/i);
      if (metaCharset) {
        const mc = metaCharset[1].toLowerCase();
        if (mc === 'gbk' || mc === 'gb2312' || mc === 'gb18030') {
          try { const iconv = require('iconv-lite'); body = iconv.decode(buf, 'gbk'); } catch (e) { body = raw; }
        }
      }
      if (body === undefined) body = raw;
    }

    let charData = null;

    // 1. Next.js __NEXT_DATA__
    const nextDataMatch = body.match(/<script\s+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
    if (nextDataMatch) {
      try {
        const nextData = JSON.parse(nextDataMatch[1]);
        const props = nextData && nextData.props && nextData.props.pageProps;
        if (props) {
          charData = props.character || props.char || props.data || props.characterData || null;
        }
      } catch (e) { /* JSON parse failed */ }
    }

    // 2. Embedded JSON script
    if (!charData) {
      const jsonScriptMatch = body.match(/<script\s+type="application\/json"[^>]*>([\s\S]*?)<\/script>/i);
      if (jsonScriptMatch) {
        try {
          const jsonData = JSON.parse(jsonScriptMatch[1]);
          charData = jsonData.character || jsonData.char || jsonData.data || jsonData;
        } catch (e) { /* ignore */ }
      }
    }

    // 3. Meta tags
    if (!charData) {
      const metaName = body.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i);
      const metaDesc = body.match(/<meta\s+property="og:description"\s+content="([^"]+)"/i);
      if (metaName || metaDesc) {
        charData = { name: metaName ? metaName[1] : '', description: metaDesc ? metaDesc[1] : '' };
      }
    }

    // 4. HTML title / h1
    if (!charData) {
      const titleMatch = body.match(/<title>([^<]+)<\/title>/i);
      const h1Match = body.match(/<h1[^>]*>([^<]+)<\/h1>/i);
      if (titleMatch || h1Match) {
        charData = { name: h1Match ? h1Match[1].trim() : (titleMatch ? titleMatch[1].trim() : ''), description: '' };
      }
    }

    if (!charData || !charData.name) {
      return res.json({
        success: false,
        error: '无法从该页面提取角色数据。建议手动下载 JSON 文件后通过「导入」功能添加。',
        hint: '该网站可能使用客户端渲染，无法直接抓取。'
      });
    }

    const result = {
      name: String(charData.name || '').trim().slice(0, 50),
      description: String(charData.description || charData.summary || '').trim().slice(0, 200),
      system_prompt: String(charData.system_prompt || charData.system || charData.personality || '').trim().slice(0, 4000),
      greeting: String(charData.first_mes || charData.greeting || charData.first_message || '').trim().slice(0, 1000),
      personality: String(charData.personality || '').trim().slice(0, 2000),
      scenario: String(charData.scenario || '').trim().slice(0, 2000),
      examples: String(charData.mes_example || charData.examples || charData.mesExample || '').trim().slice(0, 4000)
    };

    res.json({ success: true, data: result });
  } catch (err) {
    res.json({ success: false, error: '抓取失败：' + (err.message || '网络错误') });
  }
});

// 保存用户自建模型（id 存在则更新，否则新建；仅本人；我的模型优先于站长全局模型）
router.post('/ai-chat/api/models', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatModelLimiter, async (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const id = parseInt(req.body.id, 10) || 0;
  const name = String(req.body.name || '').trim().slice(0, 100);
  const modelKey = String(req.body.model_key || '').trim().slice(0, 100);
  const provider = String(req.body.provider || 'openai').trim().slice(0, 50);
  const apiEndpoint = String(req.body.api_endpoint || '').trim().slice(0, 300);
  const apiKey = String(req.body.api_key || '').trim();
  const maxTokens = Math.min(Math.max(parseInt(req.body.max_tokens, 10) || 4096, 256), 32768);
  const temperature = Math.min(Math.max(parseFloat(req.body.temperature) || 0.7, 0), 2);
  const isDefault = req.body.is_default === true || req.body.is_default === 1 || req.body.is_default === '1' ? 1 : 0;
  if (!name || !modelKey) return res.status(400).json({ error: '名称和模型标识不能为空' });
  if (apiEndpoint) {
    try {
      await validateProviderEndpoint(apiEndpoint);
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message || 'API 端点不合法' });
    }
  }
  if (apiKey.length > 300) return res.status(400).json({ error: 'API Key 超出长度限制' });
  if (apiKey.indexOf('ENC:') === 0) return res.status(400).json({ error: 'API Key 格式不正确' });

  const { encrypt } = require('../../core/infra/crypto-secure');
  const encKey = apiKey ? encrypt(apiKey) : '';

  if (id) {
    const row = queryOne(db, 'SELECT id FROM ai_models WHERE id = ? AND user_id = ?', [id, user.id]);
    if (!row) return res.status(404).json({ error: '模型不存在' });
    db.run('UPDATE ai_models SET name = ?, model_key = ?, provider = ?, api_endpoint = ?, max_tokens = ?, temperature = ?, is_default = ? WHERE id = ?',
      [name, modelKey, provider, apiEndpoint, maxTokens, temperature, isDefault, id]);
    if (encKey) db.run('UPDATE ai_models SET api_key = ? WHERE id = ?', [encKey, id]);
  } else {
    db.run('INSERT INTO ai_models (name, model_key, provider, api_endpoint, api_key, is_enabled, is_default, user_id) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
      [name, modelKey, provider, apiEndpoint, encKey, isDefault, user.id]);
  }
  // 设为默认时，同用户其他模型取消默认
  if (isDefault) {
    db.run('UPDATE ai_models SET is_default = 0 WHERE user_id = ? AND model_key != ?', [user.id, modelKey]);
  }
  saveDatabase();
  res.json({ success: true });
});

// 删除用户自建模型
router.post('/ai-chat/api/models/delete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatModelLimiter, (req, res) => {
  const db = req.db;
  const row = queryOne(db, 'SELECT id FROM ai_models WHERE id = ? AND user_id = ?', [parseInt(req.body.id, 10), req.session.user.id]);
  if (!row) return res.status(404).json({ error: '模型不存在' });
  db.run('DELETE FROM ai_models WHERE id = ?', [row.id]);
  saveDatabase();
  res.json({ success: true });
});

// 自动获取模型列表（OpenAI 兼容 /models）：按用户填写的端点+Key 实时拉取
router.post('/ai-chat/api/models/fetch', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatModelLimiter, async (req, res) => {
  const db = req.db;
  const user = req.session.user;
  let endpoint = String(req.body.api_endpoint || '').trim().slice(0, 300);
  let apiKey = String(req.body.api_key || '').trim();
  const id = parseInt(req.body.id, 10) || 0;
  // 编辑已有模型时 Key 留空 → 使用已加密存储的 Key
  if (!apiKey && id) {
    const row = queryOne(db, 'SELECT api_endpoint, api_key FROM ai_models WHERE id = ? AND user_id = ?', [id, user.id]);
    if (row) {
      if (!endpoint) endpoint = row.api_endpoint || '';
      const { decrypt } = require('../../core/infra/crypto-secure');
      apiKey = decrypt(row.api_key || '') || '';
    }
  }
  try {
    const list = await fetchModelList(endpoint, apiKey);
    res.json({ success: true, data: list });
  } catch (err) {
    const { normalizeError } = require('./services/utils');
    res.status(400).json({ error: normalizeError(err) });
  }
});

// 测试用户自建模型连通性（短文本非流式）
router.post('/ai-chat/api/models/test', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatModelLimiter, async (req, res) => {
  const db = req.db;
  const row = queryOne(db, 'SELECT * FROM ai_models WHERE id = ? AND user_id = ?', [parseInt(req.body.id, 10), req.session.user.id]);
  if (!row) return res.status(404).json({ error: '模型不存在' });
  const { callChatCompletion } = require('./services/provider');
  const { decrypt } = require('../../core/infra/crypto-secure');
  const started = Date.now();
  try {
    const { content } = await callChatCompletion({
      name: row.name, provider: row.provider, model_key: row.model_key,
      api_endpoint: row.api_endpoint, api_key: decrypt(row.api_key || '') || null,
      max_tokens: Math.min(parseInt(row.max_tokens, 10) || 4096, 256),
      temperature: 0.3
    }, [{ role: 'user', content: '你好，请回复"连接成功"四个字' }], { stream: false, timeout: 30000 });
    res.json({ success: true, data: { reply: String(content || '').slice(0, 200), latencyMs: Date.now() - started } });
  } catch (err) {
    const { normalizeError } = require('./services/utils');
    res.status(400).json({ error: normalizeError(err) });
  }
});

// ============ 生成参数 / 预设 / 模板 / 继续 / 模仿 / 滑动 ============

// 保存会话生成参数
router.post('/ai-chat/api/conversations/gen-settings', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const b = req.body;
  const clamp = (v, min, max) => v == null || v === '' ? null : Math.min(Math.max(parseFloat(v), min), max);
  db.run(`UPDATE ai_conversations SET gen_temperature = ?, gen_top_p = ?, gen_top_k = ?,
    gen_frequency_penalty = ?, gen_presence_penalty = ?, gen_max_tokens = ?,
    author_note = ?, author_note_depth = ?, prompt_template_id = ? WHERE id = ?`,
    [clamp(b.temperature, 0, 2), clamp(b.top_p, 0, 1),
      b.top_k != null && b.top_k !== '' ? Math.max(parseInt(b.top_k, 10) || 0, 0) : null,
      clamp(b.frequency_penalty, -2, 2), clamp(b.presence_penalty, -2, 2),
      b.max_tokens != null && b.max_tokens !== '' ? Math.min(Math.max(parseInt(b.max_tokens, 10) || 4096, 256), 32768) : null,
      String(b.author_note || '').slice(0, 2000),
      parseIntSafe(b.author_note_depth, 4, 0, 200),
      b.prompt_template_id ? parseInt(b.prompt_template_id, 10) : null,
      conv.id]);
  saveDatabase();
  res.json({ success: true });
});

// 压缩对话历史（将旧消息摘要化以节省 token）
router.post('/ai-chat/api/conversations/compress', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, async (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });

  const keepRecent = Math.min(Math.max(parseInt(req.body.keep_recent, 10) || 10, 4), 50);
  const branchId = conv.current_branch_id || 0;
  const messages = queryAll(db, 'SELECT * FROM ai_messages WHERE conversation_id = ? AND branch_id = ? ORDER BY created_at ASC, id ASC', [conv.id, branchId]);

  if (messages.length <= keepRecent) {
    return res.json({ success: true, compressed: 0, message: '消息数量不足，无需压缩' });
  }

  const toCompress = messages.slice(0, messages.length - keepRecent);
  const toKeep = messages.slice(messages.length - keepRecent);

  // 生成摘要
  let summary = '';
  try {
    const { callChatCompletion, resolveModel } = require('./services/provider');
    const modelInfo = resolveModel(db, req.session.user.id, conv.model);
    if (!modelInfo) throw new Error('未配置可用模型');

    // 控制送入模型的上下文规模：单条截断 + 总量预算，优先保留较近的旧消息，避免超出模型上下文导致上游 400/500
    const PER_MSG_LIMIT = 600;    // 单条最多字符
    const TOTAL_LIMIT = 12000;    // 参与压缩的消息总字符预算
    const lines = [];
    let totalChars = 0;
    // 从最近的旧消息往前取，直到超出预算
    for (let i = toCompress.length - 1; i >= 0; i--) {
      const m = toCompress[i];
      let text = String(m.content || '');
      if (text.length > PER_MSG_LIMIT) text = text.slice(0, PER_MSG_LIMIT) + '…';
      const line = `${m.role}: ${text}`;
      if (totalChars + line.length > TOTAL_LIMIT && lines.length > 0) break;
      lines.unshift(line);
      totalChars += line.length;
    }
    const historyText = lines.join('\n');

    const compressPrompt = `请将以下对话历史压缩为一段简洁的摘要（保留关键信息、角色设定、重要事件），以便后续对话参考。直接输出摘要正文，不要添加任何前缀或解释：

${historyText}

摘要：`;

    const result = await callChatCompletion(modelInfo, [
      { role: 'user', content: compressPrompt }
    ], { stream: false, timeout: 60000, genParams: { temperature: 0.3, max_tokens: 1000 } });

    summary = String(result.content || '').trim();
    // 记录压缩调用的 token 消耗（用于统计，不写入消息表）
    if (result.usage) {
      console.log('[ai-chat] 压缩调用 token:', result.usage.prompt_tokens, '+', result.usage.completion_tokens, '=', result.usage.total_tokens);
    }
  } catch (err) {
    console.error('[ai-chat] 压缩失败:', err && err.message);
    return res.status(500).json({ error: '压缩失败：' + ((err && err.message) || '模型调用错误') });
  }

  if (!summary) {
    return res.status(500).json({ error: '压缩失败：未生成摘要' });
  }

  // 删除旧消息，插入摘要消息（放入 try，避免 DB 异常变成未捕获的 async 错误）
  const oldIds = toCompress.map(m => m.id);
  try {
    db.run(`DELETE FROM ai_messages WHERE id IN (${oldIds.map(() => '?').join(',')})`, oldIds);

    const { estimateTokens } = require('./services/utils');
    const summaryContent = `[对话历史摘要]\n${summary}`;
    db.run(`INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, status) VALUES (?, ?, ?, ?, ?, ?)`,
      [conv.id, branchId, 'system', summaryContent, estimateTokens(summaryContent), 'done']);

    saveDatabase();
  } catch (err) {
    console.error('[ai-chat] 压缩写入失败:', err && err.message);
    return res.status(500).json({ error: '压缩写入失败：' + ((err && err.message) || '数据库错误') });
  }

  res.json({
    success: true,
    compressed: oldIds.length,
    kept: toKeep.length,
    summary: summary.slice(0, 200) + (summary.length > 200 ? '...' : '')
  });
});

// ============ 聊天生图设置与 /ai-image 共享服务商/Key ============

router.get('/ai-chat/api/image/config', isAuthenticated, hasFrontendPermission('aichat.use'), hasFrontendPermission('imagegen.use'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const { getUserProviderKeys, getDefaultImageProviderKey, isKeylessProvider } = require('../ai-image/services');
  const { SIZE_PRESETS } = require('../ai-image/services/sizes');

  const userKeys = getUserProviderKeys(db, user.id);
  const userKeySet = new Set(userKeys);
  const defaultProvider = getDefaultImageProviderKey(db) || '';
  const rows = queryAll(
    db,
    `SELECT provider_key, name, enabled, default_model, models, api_key_url, supports_negative
     FROM ai_image_providers ORDER BY sort_order ASC, id ASC`
  ) || [];
  const providers = rows.map(p => {
    let models = [];
    try { models = JSON.parse(p.models || '[]'); } catch (e) { models = []; }
    return {
      provider_key: p.provider_key,
      name: p.name,
      enabled: Boolean(p.enabled),
      default_model: p.default_model || '',
      models: Array.isArray(models) ? models : [],
      api_key_url: p.api_key_url || '',
      requires_key: !isKeylessProvider(p.provider_key),
      supports_negative: Boolean(p.supports_negative),
      has_user_key: userKeySet.has(p.provider_key)
    };
  });
  res.json({
    success: true,
    data: {
      providers,
      userKeys,
      defaultProvider,
      sizePresets: SIZE_PRESETS,
      prefs: rpService.getUserImagePrefs(db, user.id)
    }
  });
});

router.post('/ai-chat/api/image/prefs', isAuthenticated, hasFrontendPermission('aichat.use'), hasFrontendPermission('imagegen.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const saved = rpService.saveUserImagePrefs(req.db, req.session.user.id, req.body || {});
    res.json({ success: true, data: saved });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

router.post('/ai-chat/api/image/keys/save', isAuthenticated, hasFrontendPermission('aichat.use'), hasFrontendPermission('imagegen.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const providerKey = String((req.body && req.body.provider_key) || '').trim();
  const apiKey = typeof (req.body && req.body.api_key) === 'string' ? req.body.api_key.trim() : '';
  if (!providerKey || !apiKey) return res.status(400).json({ error: '服务商和 API Key 不能为空' });
  const provider = queryOne(db, 'SELECT provider_key, name FROM ai_image_providers WHERE provider_key = ?', [providerKey]);
  if (!provider) return res.status(400).json({ error: '所选生图服务商不存在' });
  const { saveUserProviderKey, getUserProviderKeys } = require('../ai-image/services');
  saveUserProviderKey(db, userId, providerKey, apiKey);
  logActivity(db, {
    user_id: userId,
    username: req.session.user.username,
    action: 'update',
    target_type: 'ai_image_user_key',
    target_title: provider.name || providerKey,
    detail: `在 AI 聊天中保存生图 API Key：${provider.name || providerKey}`,
    ip: req.ip
  });
  res.json({ success: true, data: { userKeys: getUserProviderKeys(db, userId) } });
});

router.post('/ai-chat/api/image/keys/delete', isAuthenticated, hasFrontendPermission('aichat.use'), hasFrontendPermission('imagegen.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const providerKey = String((req.body && req.body.provider_key) || '').trim();
  if (!providerKey) return res.status(400).json({ error: '缺少服务商标识' });
  const { deleteUserProviderKey, getUserProviderKeys } = require('../ai-image/services');
  deleteUserProviderKey(db, userId, providerKey);
  logActivity(db, {
    user_id: userId,
    username: req.session.user.username,
    action: 'delete',
    target_type: 'ai_image_user_key',
    target_title: providerKey,
    detail: `在 AI 聊天中删除生图 API Key：${providerKey}`,
    ip: req.ip
  });
  res.json({ success: true, data: { userKeys: getUserProviderKeys(db, userId) } });
});

// 根据对话上下文生成图片（与 /ai-image 完全对齐：共享服务商、用户 Key 与生成偏好）
router.post('/ai-chat/api/image/generate', isAuthenticated, hasFrontendPermission('aichat.use'), hasFrontendPermission('imagegen.use'), csrfCheck, aiChatOpLimiter, async (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const conv = aiChatService.getOwnConversation(db, user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });

  const {
    checkImageTaskQuota,
    startImageTask,
    getDefaultImageProviderKey,
    getUserProviderKeys,
    getProviderConfig,
    isKeylessProvider
  } = require('../ai-image/services');

  // 在调用 LLM 前先解析并校验生图服务商与 Key，避免白白消耗对话 Token
  const imgPrefs = rpService.getUserImagePrefs(db, user.id);
  const providerKey = String(req.body.provider || imgPrefs.provider_key || getDefaultImageProviderKey(db) || '').trim();
  if (!providerKey) {
    return res.status(503).json({ error: '暂无已启用的生图服务商，请点击「生图设置」填写 API Key 或联系管理员配置' });
  }
  const provider = queryOne(db, 'SELECT * FROM ai_image_providers WHERE provider_key = ?', [providerKey]);
  if (!provider) {
    return res.status(400).json({ error: '所选生图服务商不存在，请重新配置' });
  }
  const userKeys = getUserProviderKeys(db, user.id);
  if (!provider.enabled && userKeys.indexOf(providerKey) === -1) {
    return res.status(400).json({ error: '所选生图服务商未启用，请先填写「我的 API Key」或切换其他服务商' });
  }
  const providerConfig = getProviderConfig(db, providerKey, user.id);
  if (!isKeylessProvider(providerKey) && (!providerConfig || !providerConfig.api_key)) {
    return res.status(400).json({
      error: `生图服务商「${provider.name || providerKey}」未配置 API Key：请在「生图设置」填写我的 API Key，或由管理员配置全局 Key`
    });
  }

  const rawModel = req.body.model !== undefined ? req.body.model : (imgPrefs.model || '');
  const model = String(rawModel || '').trim().slice(0, 200);
  const rawSize = String(req.body.size || imgPrefs.size || '1024x1024').trim();
  const size = /^\d{1,4}[x*]\d{1,4}$/.test(rawSize) ? rawSize : '1024x1024';
  const style = String(req.body.style !== undefined ? req.body.style : (imgPrefs.style || '')).trim().slice(0, 80);
  const negativePrompt = String(req.body.negative_prompt !== undefined ? req.body.negative_prompt : (imgPrefs.negative_prompt || '')).trim().slice(0, 500);

  // 在调用 LLM 前检查生图额度；任务启动时还会复查并预留，防止并发穿透。
  const quota = checkImageTaskQuota(db, { userId: user.id, n: 1 });
  if (!quota.ok) {
    return res.status(429).json({ error: `今日生成次数已达上限（${quota.limit} 次），明天再来吧` });
  }

  // 获取最近的消息作为上下文
  const messages = queryAll(db, 'SELECT role, content FROM ai_messages WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 10', [conv.id]);
  messages.reverse();

  if (!messages.length) return res.status(400).json({ error: '对话为空，无法生成图片' });

  // 构建场景描述提示词
  const contextSummary = messages.map(m => `${m.role}: ${m.content.slice(0, 200)}`).join('\n');
  const scenePrompt = `根据以下对话内容，生成一个简洁的英文图片描述（场景、氛围、关键元素），只输出描述本身，不要任何前缀：

${contextSummary}

图片描述：`;

  // 调用 LLM 生成图片提示词
  let imagePrompt = '';
  try {
    const { callChatCompletion, resolveModel } = require('./services/provider');
    const modelInfo = resolveModel(db, user.id, conv.model);
    if (!modelInfo) throw new Error('未配置可用模型');

    const { content } = await callChatCompletion(modelInfo, [
      { role: 'user', content: scenePrompt }
    ], { stream: false, timeout: 30000, max_tokens: 200 });

    imagePrompt = String(content || '').trim();
    if (!imagePrompt) throw new Error('未生成图片描述');
  } catch (err) {
    return res.status(500).json({ error: '生成图片描述失败：' + (err.message || '') });
  }

  // 使用 AI 生图系统生成图片（支持多服务商、用户 Key、异步任务）
  try {
    const taskId = startImageTask(db, {
      userId: user.id,
      providerKey,
      model,
      prompt: imagePrompt,
      negativePrompt,
      size,
      n: 1,
      seed: 0,
      style
    });

    res.json({
      success: true,
      data: {
        taskId,
        prompt: imagePrompt,
        provider: providerKey,
        model,
        size
      }
    });
  } catch (err) {
    const status = err && err.status === 429 ? 429 : 500;
    res.status(status).json({ error: '图片生成任务启动失败：' + (err.message || '') });
  }
});

// 聊天场景生图任务状态：必须同时拥有 AI 聊天与 AI 生图权限
router.get('/ai-chat/api/image/status', isAuthenticated, hasFrontendPermission('aichat.use'), hasFrontendPermission('imagegen.use'), (req, res) => {
  const { getImageTask } = require('../ai-image/services');
  const task = getImageTask(String(req.query.task || ''));
  if (!task || task.userId !== req.session.user.id) {
    return res.status(404).json({ success: false, error: '任务不存在或已过期' });
  }
  res.json({
    success: true,
    data: {
      status: task.status,
      message: task.message || '',
      elapsedMs: Date.now() - task.createdAt,
      result: task.result || null
    }
  });
});

// 取消聊天场景生图任务
router.post('/ai-chat/api/image/cancel', isAuthenticated, hasFrontendPermission('aichat.use'), hasFrontendPermission('imagegen.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const { cancelImageTask } = require('../ai-image/services');
  const result = cancelImageTask(String(req.body.task || ''), req.session.user.id);
  if (!result.ok) return res.status(400).json({ success: false, error: result.error });
  res.json(result);
});

// 保存场景图片为会话消息（前端轮询到生成结果后调用，持久化图片消息）
router.post('/ai-chat/api/image/save', isAuthenticated, hasFrontendPermission('aichat.use'), hasFrontendPermission('imagegen.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const conv = aiChatService.getOwnConversation(db, user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const imageUrl = String(req.body.image_url || '').trim();
  const prompt = String(req.body.prompt || '').trim();
  const taskId = String(req.body.task_id || '').trim();
  if (!imageUrl) return res.status(400).json({ error: '缺少图片地址' });
  const { getImageTask } = require('../ai-image/services');
  const task = getImageTask(taskId);
  const generated = task && task.userId === user.id && task.status === 'success' && task.result &&
    Array.isArray(task.result.images) && task.result.images.some(img => img && (img.url === imageUrl || img.path === imageUrl));
  if (!generated) return res.status(400).json({ error: '图片不属于当前用户的成功生成任务' });
  db.run(`INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, model, status, is_image, image_url)
    VALUES (?, ?, 'assistant', ?, 0, '', 'done', 1, ?)`,
  [conv.id, conv.current_branch_id || 0, prompt || '场景图片', imageUrl]);
  const msg = queryOne(db, 'SELECT * FROM ai_messages WHERE id = last_insert_rowid()');
  db.run('UPDATE ai_conversations SET message_count = message_count + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [conv.id]);
  saveDatabase();
  res.json({ success: true, data: { id: msg.id } });
});

// 预设列表（用户 + 全局）
router.get('/ai-chat/api/presets', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const rows = queryAll(db, 'SELECT * FROM ai_presets WHERE user_id = ? OR is_global = 1 ORDER BY is_global DESC, is_default DESC, id ASC', [req.session.user.id]);
  res.json({ success: true, data: rows });
});

// 保存预设
router.post('/ai-chat/api/presets', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const b = req.body;
  const id = parseInt(b.id, 10) || 0;
  const name = String(b.name || '').trim().slice(0, 100);
  if (!name) return res.status(400).json({ error: '预设名称不能为空' });
  const clamp = (v, min, max, def) => v == null || v === '' ? def : Math.min(Math.max(parseFloat(v), min), max);
  const vals = [name, clamp(b.temperature, 0, 2, 0.7), clamp(b.top_p, 0, 1, 1),
    Math.max(parseInt(b.top_k, 10) || 0, 0), clamp(b.frequency_penalty, -2, 2, 0),
    clamp(b.presence_penalty, -2, 2, 0), Math.min(Math.max(parseInt(b.max_tokens, 10) || 4096, 256), 32768),
    b.is_default ? 1 : 0];
  if (id) {
    const existing = queryOne(db, 'SELECT id FROM ai_presets WHERE id = ? AND user_id = ?', [id, req.session.user.id]);
    if (!existing) return res.status(404).json({ error: '预设不存在' });
    db.run('UPDATE ai_presets SET name=?, temperature=?, top_p=?, top_k=?, frequency_penalty=?, presence_penalty=?, max_tokens=?, is_default=? WHERE id=?', [...vals, id]);
    if (b.is_default) db.run('UPDATE ai_presets SET is_default = 0 WHERE user_id = ? AND id != ?', [req.session.user.id, id]);
  } else {
    db.run('INSERT INTO ai_presets (user_id, name, temperature, top_p, top_k, frequency_penalty, presence_penalty, max_tokens, is_default) VALUES (?,?,?,?,?,?,?,?,?)',
      [req.session.user.id, ...vals]);
    if (b.is_default) db.run('UPDATE ai_presets SET is_default = 0 WHERE user_id = ? AND id != last_insert_rowid()', [req.session.user.id]);
  }
  saveDatabase();
  res.json({ success: true });
});

// 删除预设
router.post('/ai-chat/api/presets/delete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const row = queryOne(db, 'SELECT id FROM ai_presets WHERE id = ? AND user_id = ?', [parseInt(req.body.id, 10), req.session.user.id]);
  if (!row) return res.status(404).json({ error: '预设不存在' });
  db.run('DELETE FROM ai_presets WHERE id = ?', [row.id]);
  saveDatabase();
  res.json({ success: true });
});

// 提示词模板列表（全局 + 用户）
router.get('/ai-chat/api/prompt-templates', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const rows = queryAll(db, 'SELECT * FROM ai_prompt_templates WHERE user_id = ? OR is_global = 1 ORDER BY is_global DESC, sort_order ASC, id ASC', [req.session.user.id]);
  res.json({ success: true, data: rows });
});

// 保存提示词模板（用户自定义）
router.post('/ai-chat/api/prompt-templates', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const b = req.body;
  const id = parseInt(b.id, 10) || 0;
  const name = String(b.name || '').trim().slice(0, 100);
  const content = String(b.content || '').trim().slice(0, 8000);
  if (!name || !content) return res.status(400).json({ error: '名称和内容不能为空' });
  if (id) {
    const existing = queryOne(db, 'SELECT id FROM ai_prompt_templates WHERE id = ? AND user_id = ?', [id, req.session.user.id]);
    if (!existing) return res.status(404).json({ error: '模板不存在' });
    db.run('UPDATE ai_prompt_templates SET name=?, content=?, description=? WHERE id=?',
      [name, content, String(b.description || '').slice(0, 200), id]);
  } else {
    db.run('INSERT INTO ai_prompt_templates (user_id, name, content, description) VALUES (?,?,?,?)',
      [req.session.user.id, name, content, String(b.description || '').slice(0, 200)]);
  }
  saveDatabase();
  res.json({ success: true });
});

// 删除提示词模板
router.post('/ai-chat/api/prompt-templates/delete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const row = queryOne(db, 'SELECT id FROM ai_prompt_templates WHERE id = ? AND user_id = ?', [parseInt(req.body.id, 10), req.session.user.id]);
  if (!row) return res.status(404).json({ error: '模板不存在' });
  db.run('DELETE FROM ai_prompt_templates WHERE id = ?', [row.id]);
  saveDatabase();
  res.json({ success: true });
});

// ============ 正则后处理脚本（SillyTavern Regex 式，用户级） ============
const REGEX_PLACEMENTS = ['prompt', 'display', 'both'];

// 列表
router.get('/ai-chat/api/regex', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const rows = queryAll(db, 'SELECT id, name, find_regex, replace_string, flags, placement, enabled, sort_order, min_depth, max_depth FROM ai_regex_scripts WHERE user_id = ? ORDER BY sort_order ASC, id ASC', [req.session.user.id]);
  res.json({ success: true, data: rows });
});

// 保存（新建/更新）
router.post('/ai-chat/api/regex', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const b = req.body;
  const { compile } = require('./services/regex');
  const id = parseInt(b.id, 10) || 0;
  const name = String(b.name || '').trim().slice(0, 100);
  const findRegex = String(b.find_regex || '').slice(0, 2000);
  const replaceString = String(b.replace_string == null ? '' : b.replace_string).slice(0, 8000);
  const flags = String(b.flags || 'g').slice(0, 10);
  const placement = REGEX_PLACEMENTS.indexOf(b.placement) !== -1 ? b.placement : 'display';
  const enabled = b.enabled === false || b.enabled === 0 ? 0 : 1;
  const sortOrder = parseInt(b.sort_order, 10) || 0;
  const minDepth = b.min_depth === '' || b.min_depth == null ? null : Math.min(Math.max(parseInt(b.min_depth, 10) || 0, 0), 1000);
  const maxDepth = b.max_depth === '' || b.max_depth == null ? null : Math.min(Math.max(parseInt(b.max_depth, 10) || 0, 0), 1000);
  if (!name) return res.status(400).json({ error: '名称不能为空' });
  if (!findRegex) return res.status(400).json({ error: '查找正则不能为空' });
  if (!compile({ find_regex: findRegex, flags })) return res.status(400).json({ error: '正则表达式无效，请检查语法' });

  if (id) {
    const existing = queryOne(db, 'SELECT id FROM ai_regex_scripts WHERE id = ? AND user_id = ?', [id, req.session.user.id]);
    if (!existing) return res.status(404).json({ error: '脚本不存在' });
    db.run(`UPDATE ai_regex_scripts SET name=?, find_regex=?, replace_string=?, flags=?, placement=?, enabled=?, sort_order=?, min_depth=?, max_depth=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`,
      [name, findRegex, replaceString, flags, placement, enabled, sortOrder, minDepth, maxDepth, id]);
  } else {
    db.run(`INSERT INTO ai_regex_scripts (user_id, name, find_regex, replace_string, flags, placement, enabled, sort_order, min_depth, max_depth) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [req.session.user.id, name, findRegex, replaceString, flags, placement, enabled, sortOrder, minDepth, maxDepth]);
  }
  saveDatabase();
  res.json({ success: true });
});

// 删除
router.post('/ai-chat/api/regex/delete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const row = queryOne(db, 'SELECT id FROM ai_regex_scripts WHERE id = ? AND user_id = ?', [parseInt(req.body.id, 10), req.session.user.id]);
  if (!row) return res.status(404).json({ error: '脚本不存在' });
  db.run('DELETE FROM ai_regex_scripts WHERE id = ?', [row.id]);
  saveDatabase();
  res.json({ success: true });
});

// 测试：对样本文本应用单条脚本（无需先保存），返回结果与是否命中
router.post('/ai-chat/api/regex/test', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const b = req.body;
  const { applyOne, compile } = require('./services/regex');
  const script = {
    find_regex: String(b.find_regex || '').slice(0, 2000),
    replace_string: String(b.replace_string == null ? '' : b.replace_string).slice(0, 8000),
    flags: String(b.flags || 'g').slice(0, 10)
  };
  if (!script.find_regex) return res.status(400).json({ error: '查找正则不能为空' });
  if (!compile(script)) return res.status(400).json({ error: '正则表达式无效，请检查语法' });
  const sample = String(b.sample == null ? '' : b.sample).slice(0, 20000);
  const output = applyOne(sample, script);
  res.json({ success: true, data: { output, changed: output !== sample } });
});

// 继续生成（从最后一条 AI 消息续写）
router.post('/ai-chat/api/messages/continue', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatSendLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const conv = aiChatService.getOwnConversation(db, user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const branchId = conv.current_branch_id || 0;
  const lastMsg = queryOne(db, `SELECT * FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND role = 'assistant' AND is_active = 1 ORDER BY id DESC LIMIT 1`, [conv.id, branchId]);
  if (!lastMsg) return res.status(400).json({ error: '没有可继续的 AI 消息' });
  const { resolveModel } = require('./services/provider');
  const { buildContext, estimateMessageTokens, getTokenModeConfig } = require('./services/context');
  const modelInfo = resolveModel(db, user.id, conv.model);
  const quotaSlot = acquireQuotaSlot(db, user, { ownApi: modelInfo.is_own });
  if (!quotaSlot.ok) return res.status(429).json({ error: quotaSlot.reason });
  try {
    const settings = getSettings(db);
    const modeCfg = getTokenModeConfig(req.body.token_mode, settings);
    const messages = buildContext(db, conv, '请继续', { excludeMsgId: null, tokenMode: modeCfg.mode });
    // 将最后一条 AI 消息的内容作为 assistant prefill 提示
    messages.push({ role: 'assistant', content: String(lastMsg.content || '') + '\n' });
    const { streamEnabled } = req.body;
    const useStream = streamEnabled !== false && String(settings.ai_stream_enabled ?? '1') !== '0';
    const reasoningOn = String(settings.ai_reasoning_enabled ?? '1') !== '0';
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    const controller = new AbortController();
    res.on('close', () => {
      controller.abort();
      quotaSlot.release();
    });
    const { callChatCompletion } = require('./services/provider');
    const { estimateTokens, normalizeError } = require('./services/utils');
    const { consumeQuota } = require('./services/quota');
    let full = '';
    const sendEvt = (event, data) => {
      if (res.writableEnded) return;
      try { res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'); } catch (e) { /* ignore closed pipe */ }
    };
    const baseGp = aiChatService.extractGenParams ? Object.assign({}, aiChatService.extractGenParams(conv) || {}) : {};
    if (modeCfg.maxOutputTokens != null) {
      baseGp.max_tokens = Math.min(baseGp.max_tokens != null ? baseGp.max_tokens : (modelInfo.max_tokens || 4096), modeCfg.maxOutputTokens);
    }
    const genParams = Object.keys(baseGp).length ? baseGp : undefined;
    callChatCompletion(modelInfo, messages, {
      stream: useStream, signal: controller.signal,
      onDelta: useStream ? (delta) => { full += delta; sendEvt('delta', { delta }); } : undefined,
      onReasoning: useStream && reasoningOn ? (delta) => { sendEvt('reasoning', { delta }); } : undefined,
      genParams
    }).then(result => {
      full = result.content;
      const usage = result.usage;
      const combined = String(lastMsg.content || '') + '\n' + full;
      const deltaInput = usage ? usage.prompt_tokens : messages.reduce((s, m) => s + estimateMessageTokens(m.content), 0);
      const deltaOutput = usage ? usage.completion_tokens : (estimateTokens(full) + estimateTokens(result.reasoning || ''));
      const deltaCached = usage ? (usage.cached_tokens || 0) : 0;
      const deltaTotal = deltaInput + deltaOutput;
      // 累加到原消息上而非覆盖，避免续写后历史 Token 丢失
      const totalInput = (Number(lastMsg.input_tokens) || 0) + deltaInput;
      const totalOutput = (Number(lastMsg.output_tokens) || 0) + deltaOutput;
      const totalTokens = (Number(lastMsg.tokens) || 0) + deltaTotal;
      const combinedReasoning = String(lastMsg.reasoning || '') + (result.reasoning || '');
      let prevInfo = {};
      try { prevInfo = lastMsg.gen_info ? JSON.parse(lastMsg.gen_info) : {}; } catch (e) { prevInfo = {}; }
      const totalCached = (Number(prevInfo.cached_tokens) || 0) + deltaCached;
      const genInfoObj = Object.assign({}, prevInfo, {
        model: modelInfo.model_key, finish_reason: result.finishReason || 'stop', ts: Date.now(), continued: true,
        cached_tokens: totalCached, token_mode: modeCfg.mode
      }, genParams || {});
      db.run('UPDATE ai_messages SET content = ?, tokens = ?, input_tokens = ?, output_tokens = ?, reasoning = ?, gen_info = ? WHERE id = ?',
        [combined, totalTokens, totalInput, totalOutput, combinedReasoning.slice(0, 20000), JSON.stringify(genInfoObj), lastMsg.id]);
      db.run('UPDATE ai_conversations SET token_count = COALESCE(token_count, 0) + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [deltaTotal, conv.id]);
      saveDatabase();
      consumeQuota(db, user, { tokens: deltaTotal, cachedTokens: deltaCached, count: true, ownApi: modelInfo.is_own });
      quotaSlot.release();
      sendEvt('message', {
        id: lastMsg.id, content: combined, tokens: totalTokens, inputTokens: totalInput, outputTokens: totalOutput,
        cachedTokens: totalCached, gen_info: genInfoObj, model: modelInfo.model_key, quota: checkQuota(db, user).quota
      });
      sendEvt('done', { aborted: false });
      res.end();
    }).catch(err => {
      quotaSlot.release();
      if (controller.signal.aborted) {
        if (full) {
          const combined = String(lastMsg.content || '') + '\n' + full;
          db.run('UPDATE ai_messages SET content = ?, tokens = ?, status = ? WHERE id = ?', [combined, estimateTokens(combined), 'stopped', lastMsg.id]);
          saveDatabase();
        }
        sendEvt('done', { aborted: true });
      } else {
        sendEvt('error', { message: normalizeError(err) });
        sendEvt('done', { aborted: false });
      }
      res.end();
    });
  } catch (syncErr) {
    quotaSlot.release();
    throw syncErr;
  }
});

// 模仿用户（以用户身份生成一条消息）
router.post('/ai-chat/api/messages/impersonate', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatSendLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const conv = aiChatService.getOwnConversation(db, user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const { resolveModel, callChatCompletion } = require('./services/provider');
  const { buildContext, estimateMessageTokens } = require('./services/context');
  const { consumeQuota } = require('./services/quota');
  const { estimateTokens, normalizeError } = require('./services/utils');
  const modelInfo = resolveModel(db, user.id, conv.model);
  const quotaSlot = acquireQuotaSlot(db, user, { ownApi: modelInfo.is_own });
  if (!quotaSlot.ok) return res.status(429).json({ error: quotaSlot.reason });
  try {
    const messages = buildContext(db, conv, '', { tokenMode: req.body.token_mode });
    messages.push({ role: 'system', content: 'Now generate the next user message in this conversation. Write only the user message content, no prefixes or labels. Match the user\'s style and language.' });
    const useStream = String(getSettings(db).ai_stream_enabled ?? '1') !== '0';
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    const controller = new AbortController();
    res.on('close', () => {
      controller.abort();
      quotaSlot.release();
    });
    let full = '';
    const sendEvt = (event, data) => {
      if (res.writableEnded) return;
      try { res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'); } catch (e) { /* ignore closed pipe */ }
    };
    callChatCompletion(modelInfo, messages, {
      stream: useStream, signal: controller.signal,
      onDelta: useStream ? (delta) => { full += delta; sendEvt('delta', { delta }); } : undefined
    }).then(result => {
      full = result.content;
      const usage = result.usage;
      const inputTokens = usage ? usage.prompt_tokens : messages.reduce((s, m) => s + estimateMessageTokens(m.content), 0);
      const outputTokens = usage ? usage.completion_tokens : estimateTokens(full);
      const cachedTokens = usage ? (usage.cached_tokens || 0) : 0;
      const totalTokens = inputTokens + outputTokens;
      db.run(`INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, input_tokens, output_tokens, model, status) VALUES (?, ?, 'user', ?, ?, ?, ?, ?, 'done')`,
        [conv.id, conv.current_branch_id || 0, full, totalTokens, inputTokens, outputTokens, modelInfo.model_key]);
      const msg = queryOne(db, 'SELECT * FROM ai_messages WHERE id = last_insert_rowid()');
      db.run('UPDATE ai_conversations SET message_count = message_count + 1, token_count = COALESCE(token_count, 0) + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [totalTokens, conv.id]);
      saveDatabase();
      consumeQuota(db, user, { tokens: totalTokens, cachedTokens, count: true, ownApi: modelInfo.is_own });
      quotaSlot.release();
      sendEvt('message', {
        id: msg.id, content: full, tokens: totalTokens, inputTokens: inputTokens, outputTokens: outputTokens,
        cachedTokens, model: modelInfo.model_key, role: 'user', quota: checkQuota(db, user).quota
      });
      sendEvt('done', { aborted: false });
      res.end();
    }).catch(err => {
      quotaSlot.release();
      sendEvt('error', { message: normalizeError(err) });
      sendEvt('done', { aborted: false });
      res.end();
    });
  } catch (syncErr) {
    quotaSlot.release();
    throw syncErr;
  }
});

// 获取消息的 alternates（滑动回复）
router.get('/ai-chat/api/messages/:id/alternates', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const msgId = parseInt(req.params.id, 10);
  const msg = queryOne(db, 'SELECT * FROM ai_messages WHERE id = ?', [msgId]);
  if (!msg) return res.status(404).json({ error: '消息不存在' });
  const conv = aiChatService.getOwnConversation(db, req.session.user, msg.conversation_id);
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const rootId = msg.alternate_of || msg.id;
  const alternates = queryAll(db, 'SELECT id, content, tokens, model, status, is_active, created_at, gen_info FROM ai_messages WHERE (id = ? OR alternate_of = ?) AND conversation_id = ? ORDER BY id ASC', [rootId, rootId, conv.id]);
  res.json({ success: true, data: alternates });
});

// 切换活跃 alternate
router.post('/ai-chat/api/messages/swipe', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const targetId = parseInt(req.body.message_id, 10);
  const msg = queryOne(db, 'SELECT * FROM ai_messages WHERE id = ?', [targetId]);
  if (!msg) return res.status(404).json({ error: '消息不存在' });
  const conv = aiChatService.getOwnConversation(db, req.session.user, msg.conversation_id);
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const rootId = msg.alternate_of || msg.id;
  db.run('UPDATE ai_messages SET is_active = 0 WHERE (id = ? OR alternate_of = ?) AND conversation_id = ?', [rootId, rootId, conv.id]);
  db.run('UPDATE ai_messages SET is_active = 1 WHERE id = ?', [targetId]);
  saveDatabase();
  res.json({ success: true });
});

// 重生成作为 alternate（滑动新增）
router.post('/ai-chat/api/messages/swipe-regenerate', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatSendLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const targetId = parseInt(req.body.message_id, 10);
  const target = queryOne(db, 'SELECT * FROM ai_messages WHERE id = ?', [targetId]);
  if (!target || target.role !== 'assistant') return res.status(404).json({ error: '消息不存在' });
  const conv = aiChatService.getOwnConversation(db, user, target.conversation_id);
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const { resolveModel, callChatCompletion } = require('./services/provider');
  const { buildContext, estimateMessageTokens, getTokenModeConfig } = require('./services/context');
  const { consumeQuota } = require('./services/quota');
  const { estimateTokens, normalizeError } = require('./services/utils');
  const branchId = target.branch_id || 0;
  const prevUser = queryOne(db, `SELECT * FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND id < ? AND role = 'user' ORDER BY id DESC LIMIT 1`, [conv.id, branchId, target.id]);
  if (!prevUser) return res.status(400).json({ error: '找不到对应的用户消息' });
  const modelInfo = resolveModel(db, user.id, conv.model);
  const quotaSlot = acquireQuotaSlot(db, user, { ownApi: modelInfo.is_own });
  if (!quotaSlot.ok) return res.status(429).json({ error: quotaSlot.reason });
  try {
    const settings = getSettings(db);
    const modeCfg = getTokenModeConfig(req.body.token_mode, settings);
    const messages = buildContext(db, conv, prevUser.content, { excludeMsgId: prevUser.id, tokenMode: modeCfg.mode });
    const useStream = String(settings.ai_stream_enabled ?? '1') !== '0';
    const reasoningOn = String(settings.ai_reasoning_enabled ?? '1') !== '0';
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    const controller = new AbortController();
    res.on('close', () => {
      controller.abort();
      quotaSlot.release();
    });
    let full = '';
    let reasoning = '';
    const sendEvt = (event, data) => {
      if (res.writableEnded) return;
      try { res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'); } catch (e) { /* ignore closed pipe */ }
    };
    const rootId = target.alternate_of || target.id;
    const baseGp = aiChatService.extractGenParams ? Object.assign({}, aiChatService.extractGenParams(conv) || {}) : {};
    if (modeCfg.maxOutputTokens != null) {
      baseGp.max_tokens = Math.min(baseGp.max_tokens != null ? baseGp.max_tokens : (modelInfo.max_tokens || 4096), modeCfg.maxOutputTokens);
    }
    const genParams = Object.keys(baseGp).length ? baseGp : undefined;
    callChatCompletion(modelInfo, messages, {
      stream: useStream, signal: controller.signal,
      onDelta: useStream ? (delta) => { sendEvt('delta', { delta }); } : undefined,
      onReasoning: useStream && reasoningOn ? (delta) => { sendEvt('reasoning', { delta }); } : undefined,
      genParams
    }).then(result => {
      full = result.content;
      reasoning = result.reasoning || '';
      const usage = result.usage;
      const inputTokens = usage ? usage.prompt_tokens : messages.reduce((s, m) => s + estimateMessageTokens(m.content), 0);
      const outputTokens = usage ? usage.completion_tokens : (estimateTokens(full) + estimateTokens(reasoning));
      const cachedTokens = usage ? (usage.cached_tokens || 0) : 0;
      const totalTokens = inputTokens + outputTokens;
      const genInfoObj = Object.assign({
        model: modelInfo.model_key, finish_reason: result.finishReason || 'stop', ts: Date.now(),
        cached_tokens: cachedTokens, token_mode: modeCfg.mode
      }, genParams || {});
      db.run(`INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, input_tokens, output_tokens, model, status, alternate_of, is_active, reasoning, gen_info) VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?, 'done', ?, 0, ?, ?)`,
        [conv.id, branchId, full, totalTokens, inputTokens, outputTokens, modelInfo.model_key, rootId, reasoning.slice(0, 20000), JSON.stringify(genInfoObj)]);
      const newMsg = queryOne(db, 'SELECT * FROM ai_messages WHERE id = last_insert_rowid()');
      db.run('UPDATE ai_conversations SET token_count = COALESCE(token_count, 0) + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [totalTokens, conv.id]);
      saveDatabase();
      consumeQuota(db, user, { tokens: totalTokens, cachedTokens, count: true, ownApi: modelInfo.is_own });
      quotaSlot.release();
      sendEvt('message', {
        id: newMsg.id, content: full, tokens: totalTokens, inputTokens, outputTokens, cachedTokens,
        gen_info: genInfoObj, model: modelInfo.model_key, alternate_of: rootId, quota: checkQuota(db, user).quota
      });
      sendEvt('done', { aborted: false });
      res.end();
    }).catch(err => {
      quotaSlot.release();
      if (controller.signal.aborted) {
        sendEvt('done', { aborted: true });
      } else {
        sendEvt('error', { message: normalizeError(err) });
        sendEvt('done', { aborted: false });
      }
      res.end();
    });
  } catch (syncErr) {
    quotaSlot.release();
    throw syncErr;
  }
});

// Token 用量与上下文预算明细（供前台 Token 弹窗展示）
router.get('/ai-chat/api/token-stats', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const settings = getSettings(db);
  const { buildContext, estimateMessageTokens, getTokenModeConfig } = require('./services/context');
  const modeCfg = getTokenModeConfig(req.query.mode, settings);
  const quotaRes = checkQuota(db, user);
  const q = quotaRes.quota || {};
  const payload = {
    unlimited: quotaRes.unlimited,
    defaultTokenMode: settings.ai_default_token_mode || 'balanced',
    tokenMode: modeCfg.mode,
    contextSize: parseInt(settings.ai_context_size, 10) || 16000,
    contextBudget: modeCfg.contextSize,
    historyWindow: modeCfg.historyWindow,
    quota: {
      dailyLimit: q.dailyLimit || 0,
      dailyUsed: q.dailyUsed || 0,
      remaining: q.remaining || 0,
      totalLimit: q.totalLimit || 0,
      totalUsed: q.totalUsed || 0,
      dailyTokenLimit: q.dailyTokenLimit || 0,
      dailyTokensUsed: q.dailyTokensUsed || 0,
      remainingTokens: q.remainingTokens,
      totalTokenLimit: q.totalTokenLimit || 0,
      totalTokensUsed: q.totalTokensUsed || 0,
      cachedTokensTotal: q.cachedTokensTotal || 0
    },
    conversation: null
  };

  const convId = parseInt(req.query.conversation_id, 10) || 0;
  if (convId) {
    const conv = aiChatService.getOwnConversation(db, user, convId);
    if (conv) {
      const branchId = conv.current_branch_id || 0;
      const agg = queryOne(
        db,
        `SELECT COALESCE(SUM(input_tokens), 0) AS input_tokens,
                COALESCE(SUM(output_tokens), 0) AS output_tokens,
                COALESCE(SUM(tokens), 0) AS total_tokens,
                COUNT(*) AS message_count
         FROM ai_messages WHERE conversation_id = ? AND branch_id = ?`,
        [conv.id, branchId]
      ) || {};
      const genRows = queryAll(
        db,
        "SELECT gen_info FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND gen_info != ''",
        [conv.id, branchId]
      );
      let cachedTokens = 0;
      genRows.forEach(r => {
        try {
          const gi = JSON.parse(r.gen_info || '{}');
          if (gi && gi.cached_tokens) cachedTokens += Number(gi.cached_tokens) || 0;
        } catch (e) { /* ignore */ }
      });
      const previewMsgs = buildContext(db, conv, '', { tokenMode: modeCfg.mode });
      const estimatedContextTokens = previewMsgs.reduce((s, m) => s + estimateMessageTokens(m.content), 0);
      const usagePercent = modeCfg.contextSize > 0
        ? Math.min(100, Math.round((estimatedContextTokens / modeCfg.contextSize) * 100))
        : 0;
      payload.conversation = {
        id: conv.id,
        inputTokens: Number(agg.input_tokens) || 0,
        outputTokens: Number(agg.output_tokens) || 0,
        totalTokens: Number(agg.total_tokens) || 0,
        cachedTokens,
        messageCount: Number(agg.message_count) || 0,
        estimatedContextTokens,
        contextBudget: modeCfg.contextSize,
        usagePercent
      };
    }
  }
  res.json({ success: true, data: payload });
});

// 上下文预览（调试用：返回当前会话的完整 prompt 组装结果 + 世界书逐条命中诊断）
// 可选 ?msg=… 用指定输入试算触发，?mode=economy|balanced|full 预览不同省流模式
router.get('/ai-chat/api/conversations/:id/context-preview', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const { buildContext, inspectWorldBook, estimateMessageTokens, getTokenModeConfig } = require('./services/context');
  const settings = getSettings(db);
  const modeCfg = getTokenModeConfig(req.query.mode, settings);
  const previewMsg = String(req.query.msg || '').trim().slice(0, 2000) || '（预览）';
  const messages = buildContext(db, conv, previewMsg, { tokenMode: modeCfg.mode });
  const worldBook = inspectWorldBook(db, conv, previewMsg);
  const totalTokens = messages.reduce((sum, m) => sum + estimateMessageTokens(m.content), 0);
  // 启发式来源标注（便于调试各注入块）：不改变 buildContext 产物，仅附加 source 标签
  const labelSource = (m, idx) => {
    const c = Array.isArray(m.content) ? m.content.filter(p => p && p.type === 'text').map(p => p.text).join('\n') : String(m.content || '');
    if (idx === 0 && m.role === 'system') return '系统提示';
    if (c.indexOf("[Author's Note:") !== -1) return '作者备注';
    if (c.indexOf('（场景设定') === 0) return '世界书';
    if (c.indexOf('[历史总结]') === 0) return '记忆总结';
    if (/【角色性格】|【当前场景】|【示例对话/.test(c)) return '角色卡';
    if (c.indexOf('【群聊设定】') !== -1) return '群聊框架';
    if (/【记忆|记忆引用|\[M#/.test(c)) return '记忆';
    if (/知识库|RAG|检索到的/.test(c)) return '知识库';
    if (m.role === 'user') return idx === messages.length - 1 ? '用户消息' : '对话历史';
    if (m.role === 'assistant') return '对话历史';
    return '注入块';
  };
  const annotated = messages.map((m, idx) => ({ role: m.role, content: m.content, source: labelSource(m, idx), tokens: estimateMessageTokens(m.content) }));
  res.json({
    success: true,
    data: { messages: annotated, totalTokens, budgetSize: modeCfg.contextSize, tokenMode: modeCfg.mode, previewMsg, worldBook }
  });
});

// ============ RP-Hub 对标升级扩展接口（四槽位/延迟探测/高级配置/UI状态卡/段间插图/工坊/迁移包） ============

// 四槽位模型与个人密钥配置
router.get('/ai-chat/api/model-slots', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  res.json({ success: true, data: getUserModelSlots(req.db, req.session.user.id) });
});

router.post('/ai-chat/api/model-slots', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const saved = saveUserModelSlots(req.db, req.session.user.id, req.body || {});
    res.json({ success: true, data: saved, message: '模型槽位配置已保存' });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

// 模型连通性与实时延迟探测（兼端点 URL 智能归一化）
router.post('/ai-chat/api/models/probe', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatModelLimiter, async (req, res) => {
  try {
    const modelKey = String(req.body.model_key || '').trim();
    const rawEndpoint = String(req.body.api_endpoint || '').trim();
    const modelInfo = rawEndpoint
      ? { provider: 'openai', model_key: modelKey || 'gpt-4o-mini', api_endpoint: normalizeApiBaseUrl(rawEndpoint), api_key: req.body.api_key || null }
      : resolveSlotModel(req.db, req.session.user.id, 'chat', modelKey);
    const probe = await probeModelHealth(modelInfo);
    res.json({
      success: probe.ok,
      data: Object.assign({}, probe, { normalized_endpoint: normalizeApiBaseUrl(modelInfo.api_endpoint || '') })
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 会话级高级功能配置（段间插图/UI状态卡/主动工具/抗截断/记忆溯源）
router.post('/ai-chat/api/conversations/:id/advanced-config', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const saved = advancedConfig.saveConvAdvancedConfig(req.db, conv.id, req.body || {});
  res.json({ success: true, data: saved });
});

// [M#] 记忆溯源单轮详情
router.get('/ai-chat/api/conversations/:id/memories/round/:round', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const detail = getRoundMemoryDetail(req.db, conv.id, req.params.round);
  if (!detail) return res.status(404).json({ error: '未找到该轮记忆摘要' });
  res.json({ success: true, data: detail });
});

// 动态 UI 状态卡模板 CRUD
router.get('/ai-chat/api/ui-templates', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  res.json({ success: true, data: uiTemplates.listUiTemplates(req.db, req.session.user.id) });
});

router.post('/ai-chat/api/ui-templates', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  try {
    const saved = uiTemplates.saveUserUiTemplate(req.db, req.session.user.id, req.body || {});
    res.json({ success: true, data: saved });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

router.post('/ai-chat/api/ui-templates/delete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const ok = uiTemplates.deleteUserUiTemplate(req.db, req.session.user.id, parseInt(req.body.id, 10));
  if (!ok) return res.status(404).json({ error: '模板不存在或不可删除' });
  res.json({ success: true });
});

// 段间自动插图异步生图（配额不足优雅降级）
router.post('/ai-chat/api/image/illustrate', isAuthenticated, hasFrontendPermission('aichat.use'), hasFrontendPermission('imagegen.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const convId = parseInt(req.body.conversation_id, 10);
  const messageId = parseInt(req.body.message_id, 10);
  const anchorIndex = Math.max(parseInt(req.body.anchor_index, 10) || 0, 0);
  const tags = String(req.body.tags || '').trim().slice(0, 400);
  const styleKey = String(req.body.style_key || 'anime').trim();
  const conv = aiChatService.getOwnConversation(db, user, convId);
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  if (!messageId || !tags) return res.status(400).json({ error: '缺少插图锚点参数' });

  const { startImageTask, getImageQuota, resolveEffectiveProvider } = require('../ai-image/services');
  const prefs = queryOne(db, 'SELECT * FROM ai_user_image_prefs WHERE user_id = ?', [user.id]) || {};
  const providerKey = String(prefs.provider_key || 'pollinations');
  const model = String(prefs.model || 'flux');
  const size = String(prefs.size || '1024x1024');
  const eff = resolveEffectiveProvider(db, user.id, providerKey);
  const quota = getImageQuota(db, user);

  if ((!eff || !eff.hasUserKey) && !quota.unlimited && quota.remaining <= 0) {
    const rec = autoIllust.upsertIllustRecord(db, {
      messageId, conversationId: convId, anchorIndex, promptTags: tags, styleKey,
      status: 'degraded', error: '今日平台生图配额已用尽，可配置自有生图 Key 后重试'
    });
    return res.json({ success: true, quota_degraded: true, data: rec });
  }

  const styleObj = autoIllust.getStyleByKey(styleKey);
  const fullPrompt = styleObj.promptPrefix + tags;
  try {
    const taskId = startImageTask(db, {
      userId: user.id, providerKey, model, prompt: fullPrompt,
      negativePrompt: String(prefs.negative_prompt || ''), size, n: 1, seed: 0, style: styleKey
    });
    const rec = autoIllust.upsertIllustRecord(db, {
      messageId, conversationId: convId, anchorIndex, promptTags: tags, styleKey, taskId, status: 'pending'
    });
    res.json({ success: true, quota_degraded: false, data: Object.assign({}, rec, { taskId }) });
  } catch (err) {
    const rec = autoIllust.upsertIllustRecord(db, {
      messageId, conversationId: convId, anchorIndex, promptTags: tags, styleKey,
      status: 'failed', error: err.message || '生图启动失败'
    });
    res.json({ success: false, error: err.message, data: rec });
  }
});

router.post('/ai-chat/api/image/illustrate/complete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const convId = parseInt(req.body.conversation_id, 10);
  const messageId = parseInt(req.body.message_id, 10);
  const anchorIndex = Math.max(parseInt(req.body.anchor_index, 10) || 0, 0);
  const imageUrl = String(req.body.image_url || '').trim();
  const conv = aiChatService.getOwnConversation(db, user, convId);
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const rec = autoIllust.upsertIllustRecord(db, {
    messageId, conversationId: convId, anchorIndex,
    promptTags: String(req.body.tags || ''), styleKey: String(req.body.style_key || 'anime'),
    taskId: String(req.body.task_id || ''), imageUrl,
    status: imageUrl ? 'done' : 'failed', error: String(req.body.error || '')
  });
  res.json({ success: true, data: rec });
});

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

router.get('/ai-chat/api/transfer/preview', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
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

router.get('/ai-chat/api/transfer/download', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  if (!canExportRoleCards(req, res)) {
    return res.status(403).json({ error: '下载离线快照文件需要「AI 聊天导出 (aichat.export)」权限，您可使用站内 16 位提取码跨端恢复' });
  }
  const row = transferPackService.findPackByCode(req.db, req.query.code);
  if (!row) return res.status(404).json({ error: '提取码无效或已过期' });
  res.download(row.file_path, `this-web-rp-pack-${row.pack_code}.rppack.json`);
});

module.exports = router;
