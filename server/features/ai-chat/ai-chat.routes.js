/**
 * AI 聊天路由模块入口
 * 子路由拆分：
 *   - routes/shared.js            ：共享限流器、CSRF、常量与权限辅助
 *   - routes/media-prefs.routes.js：玩家人设、文件夹搜索、媒体/视频上传、视觉与布局偏好
 *   - routes/worldbook-memory.routes.js：分支、世界书、RAG 与记忆系统
 *   - routes/roles-models.routes.js：角色卡 CRUD/导入/导出/URL 抓取 与 模型配置/测试
 *   - routes/image-presets.routes.js：聊天内联生图、预设、提示词模板与正则脚本
 *   - routes/workshop-transfer.routes.js：AI 角色卡工坊、小说抽取与迁移快照包
 *   - routes/scale-extensions.routes.js：变量、ST 预设、快捷回复、批量编辑、书签、TTS、表情、翻译、图库、数据管理、分片与向量化
 */
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { queryAll, queryOne, saveDatabase } = require('../../core/db/database');
const { isAuthenticated, hasFrontendPermission, hasPermKey } = require('../../core/security/auth');
const { getSettings } = require('../../core/utils/settings');
const { parseIntSafe } = require('../../core/http/request-primitives');
const { cachedQuery, logActivity } = require('../../core/utils/common');
const aiChatService = require('./services');
const storyIo = require('./services/story-io');
const characterCards = require('./services/characters');
const uiPrefs = require('./services/ui-prefs');
const rpService = require('./services/rp');
const { expandMacros } = require('./services/macros');
const { checkQuota, acquireQuotaSlot } = require('./services/quota');
const { getRoundMemoryDetail } = require('./services/memory');
const { resolveSlotModel, getUserModelSlots, saveUserModelSlots, normalizeApiBaseUrl, probeModelHealth } = require('./services/provider');
const advancedConfig = require('./services/advanced-config');
const uiTemplates = require('./services/ui-templates');
const dwLore = require('./services/dw-lore');
const autoIllust = require('./services/auto-illust');
const roleMedia = require('./services/role-media');
const contextProfileSvc = require('./services/context-profile');
const { aiChatSendLimiter, aiChatOpLimiter, aiChatModelLimiter, csrfCheck, WORLD_BOOK_POSITIONS, ROLE_VISIBLE_WHERE, pendingBookFor } = require('./routes/shared');
const mediaPrefsRoutes = require('./routes/media-prefs.routes');
const worldbookMemoryRoutes = require('./routes/worldbook-memory.routes');
const rolesModelsRoutes = require('./routes/roles-models.routes');
const imagePresetsRoutes = require('./routes/image-presets.routes');
const workshopTransferRoutes = require('./routes/workshop-transfer.routes');
const scaleExtensionsRoutes = require('./routes/scale-extensions.routes');
const rpParityRoutes = require('./routes/rp-parity.routes');
const router = express.Router();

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
  roleMedia.seedDemoInteractiveRole(db);
  const conversations = queryAll(db, `SELECT id, title, model, role_id, system_prompt, status, message_count,
      memory_enabled, memory_mode, rag_enabled, current_branch_id, updated_at,
      gen_temperature, gen_top_p, gen_top_k, gen_frequency_penalty, gen_presence_penalty, gen_max_tokens,
      author_note, author_note_depth, prompt_template_id, is_group, group_members, group_mode, book_imported
    FROM ai_conversations WHERE user_id = ? ORDER BY (status = 'pinned') DESC, updated_at DESC, id DESC`, [user.id]);
  const roleRows = queryAll(db, `SELECT * FROM ai_roles WHERE ${ROLE_VISIBLE_WHERE}
    ORDER BY is_official DESC, sort_order ASC, id ASC`, [user.id, user.id]);
  const mediaExtMap = roleMedia.getRoleMediaExtMap(db, roleRows.map(r => r.id));
  // 角色卡走 lean 视图：不下发设定/世界书全文（上百张官方卡会撑爆首屏），需要时按 id 拉详情
  const roles = roleRows.map(r => {
    const view = characterCards.chatRoleView(r, { canExport: canExportCards, lean: true });
    const ext = mediaExtMap.get(r.id);
    view.has_intro_video = Boolean(ext && ext.intro_video_url);
    view.intro_video_url = ext ? (ext.intro_video_url || '') : '';
    view.intro_video_poster = ext ? (ext.intro_video_poster || '') : '';
    view.has_interactive_opening = Boolean(ext && ext.opening_config && ext.opening_config.enabled && ext.opening_config.cards && ext.opening_config.cards.length);
    view.card_regex_count = ext ? (ext.card_regex_scripts || []).length : 0;
    view.card_ui_template_count = ext ? (ext.card_ui_templates || []).length : 0;
    return view;
  });
  const models = queryAll(db, `SELECT id, name, model_key, provider, api_endpoint, api_key, is_default, max_tokens, temperature
    FROM ai_models WHERE user_id = ? ORDER BY is_default DESC, id ASC`, [user.id]);
  models.forEach(m => {
    m.has_key = Boolean(m.api_key && m.api_key.indexOf('ENC:') === 0);
    delete m.api_key;
    m.contextProfile = contextProfileSvc.getModelProfile(db, m.id);
    m.inferredSpec = contextProfileSvc.inferModelContextSpec(m.model_key, m.provider, settings.ai_context_size);
  });
  const globalModels = queryAll(db, `SELECT id, name, model_key, provider, is_default
    FROM ai_models WHERE user_id IS NULL AND is_enabled = 1 ORDER BY is_default DESC, sort_order ASC, id ASC`);
  globalModels.forEach(m => {
    m.contextProfile = contextProfileSvc.getModelProfile(db, m.id);
    m.inferredSpec = contextProfileSvc.inferModelContextSpec(m.model_key, m.provider, settings.ai_context_size);
  });
  const providers = queryAll(db, `SELECT provider_key, name, api_base, default_model, models, api_key_url
    FROM ai_chat_providers ORDER BY sort_order ASC, id ASC`);
  providers.forEach(p => {
    try { p.models = JSON.parse(p.models || '[]'); } catch (e) { p.models = []; }
    p.requires_key = p.provider_key !== 'pollinations';
  });
  const quota = checkQuota(db, user);
  const presets = queryAll(db, 'SELECT * FROM ai_presets WHERE user_id = ? OR is_global = 1 ORDER BY is_global DESC, is_default DESC, id ASC', [user.id]);
  const stPresetSvcBoot = require('./services/st-preset');
  presets.forEach(p => { p.sampler_ext = stPresetSvcBoot.getPresetSamplerExt(db, p.id); });
  const promptTemplates = queryAll(db, 'SELECT id, name, content, description, is_global FROM ai_prompt_templates WHERE user_id = ? OR is_global = 1 ORDER BY is_global DESC, sort_order ASC, id ASC', [user.id]);
  promptTemplates.forEach(t => {
    t.contextExt = contextProfileSvc.getTemplateContextExt(db, t.id);
  });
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
      autoContinueMax: parseIntSafe(settings.ai_auto_continue_max, 8, 0, 20),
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
      contextPresets: contextProfileSvc.listBuiltinPresets(),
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
  db.run('BEGIN');
  try {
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
    db.run('COMMIT');
  } catch (txErr) {
    try { db.run('ROLLBACK'); } catch (rbErr) { /* ignore */ }
    return res.status(500).json({ error: '世界书批量写入失败：' + txErr.message });
  }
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

// 导入聊天剧情（支持 RP-Hub 多分支/单分支 .jsonl、SillyTavern .jsonl、本站 .json v1/v2，带限额与事务）
router.post('/ai-chat/api/conversations/import', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  try {
    const parsed = storyIo.parseStoryImport(req.body, req.body && req.body.filename);
    const result = storyIo.importStoryToDb(db, user, parsed);
    try {
      logActivity(db, {
        user_id: user.id, username: user.username, action: 'import', target_type: 'ai_conversation',
        target_id: result.conversation.id, target_title: result.conversation.title,
        detail: `导入对话剧情（${result.format}，${result.branchCount} 个分支 / ${result.messageCount} 条消息）`,
        ip: req.ip
      });
    } catch (e) { /* ignore audit error */ }
    res.json({
      success: true,
      data: result.conversation,
      meta: {
        format: result.format,
        branchCount: result.branchCount,
        messageCount: result.messageCount
      }
    });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message || '导入聊天记录失败' });
  }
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
  let roleMediaExt = null;
  let roleRegexScripts = [];
  if (!conv.is_group && conv.role_id) {
    const roleRow = queryOne(db, 'SELECT greeting, alternate_greetings FROM ai_roles WHERE id = ?', [conv.role_id]);
    if (roleRow) {
      const alts = characterCards.strArray(roleRow.alternate_greetings, characterCards.LIMITS.alternate, characterCards.LIMITS.alternateMax);
      greetingCount = (roleRow.greeting ? 1 : 0) + alts.length;
    }
    roleMediaExt = roleMedia.getRoleMediaExt(db, conv.role_id);
    roleRegexScripts = (roleMediaExt.card_regex_scripts || []).filter(s => s && s.enabled && (s.placement === 'display' || s.placement === 'both'));
  }

  const rawBranches = queryAll(db, 'SELECT id, name, parent_message_id, created_at FROM ai_branches WHERE conversation_id = ? ORDER BY id ASC', [conv.id]);
  const msgCountRows = queryAll(db, 'SELECT branch_id, COUNT(*) AS cnt, COALESCE(SUM(LENGTH(content)), 0) AS chars FROM ai_messages WHERE conversation_id = ? GROUP BY branch_id', [conv.id]);
  const msgCountMap = new Map(msgCountRows.map(r => [r.branch_id || 0, r.cnt]));
  const msgCharsMap = new Map(msgCountRows.map(r => [r.branch_id || 0, r.chars || 0]));
  const branches = rawBranches.map(b => {
    const parentMsg = b.parent_message_id ? queryOne(db, 'SELECT branch_id, content FROM ai_messages WHERE id = ?', [b.parent_message_id]) : null;
    const parentBranchId = parentMsg ? (parentMsg.branch_id || 0) : 0;
    const forkFloorRow = b.parent_message_id
      ? queryOne(db, 'SELECT COUNT(*) AS c FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND id <= ?', [conv.id, parentBranchId, b.parent_message_id])
      : null;
    return Object.assign({}, b, {
      parent_branch_id: parentBranchId,
      fork_floor: forkFloorRow ? Number(forkFloorRow.c) || 0 : 0,
      fork_preview: parentMsg ? String(parentMsg.content || '').slice(0, 60) : '',
      msg_count: msgCountMap.get(b.id) || 0,
      word_count: msgCharsMap.get(b.id) || 0
    });
  });
  const { getWorldBook, getRoleLiveWorldBookEntries, getRole } = require('./services/context');
  const { resolveModel } = require('./services/provider');
  const worldBook = getWorldBook(db, conv.id, { includeDisabled: true }).map(e =>
    Object.assign({}, e, rpService.getWorldBookTimingMap(db, conv.id).get(e.id) || { sticky: 0, cooldown: 0, delay: 0, exclude_recursion: 0 })
  );
  const roleForWb = (!conv.is_group && conv.role_id) ? getRole(db, conv.role_id) : null;
  const roleWorldBook = roleForWb ? getRoleLiveWorldBookEntries(db, conv, roleForWb, { includeDisabled: true }) : [];
  const modelInfoForCtx = resolveModel(db, user.id, conv.model);
  const contextProfile = contextProfileSvc.resolveContextProfile(db, conv, modelInfoForCtx, getSettings(db));
  const summaries = queryAll(db, "SELECT id, content, created_at FROM ai_memories WHERE conversation_id = ? AND type = 'summary' ORDER BY id ASC", [conv.id]);
  const rpConfig = rpService.getConvRpConfig(db, conv.id);
  const rpRules = roleMedia.getConvRpRules(db, conv.id);
  const advConfig = advancedConfig.getConvAdvancedConfig(db, conv.id);
  const stPresetSvcMsg = require('./services/st-preset');
  conv.sampler_ext = stPresetSvcMsg.getConvSamplerExt(db, conv.id);
  const uiStates = uiTemplates.getConvUiStates(db, conv.id, branchId);
  const effectiveUiTemplates = uiTemplates.listEffectiveUiTemplates(db, user.id, conv.role_id);
  const messageUiSnapshots = uiTemplates.getMessageUiSnapshots(db, conv.id, branchId);
  const allBranchMsgsForLore = queryAll(db, 'SELECT id, role, content FROM ai_messages WHERE conversation_id = ? AND branch_id = ? ORDER BY id ASC', [conv.id, branchId]);
  let dwLoreSnapshot = null;
  try { dwLoreSnapshot = dwLore.parseDwLoreBlocks(allBranchMsgsForLore); } catch (e) { dwLoreSnapshot = null; }
  const illustMap = autoIllust.getMessageIllustMap(db, messages.map(m => m.id));
  messages.forEach(m => {
    const ill = illustMap.get(m.id);
    if (ill && ill.length) m.illustrations = ill;
  });
  const mainBranchMsgCount = msgCountMap.get(0) || 0;
  const mainBranchWordCount = msgCharsMap.get(0) || 0;
  res.json({ success: true, data: { conversation: conv, messages, branches, mainBranchMsgCount, mainBranchWordCount, worldBook, roleWorldBook, contextProfile, summaries, rpConfig, rpRules, advConfig, uiStates, effectiveUiTemplates, messageUiSnapshots, dwLoreSnapshot, roleMediaExt, roleRegexScripts, greetingCount, hasMore, totalMessages } });
});

// 流式响应公共封装（SSE + 心跳 + 客户端断开中止）
function streamCompletionResponse(req, res, runFn) {
  if (typeof req.setTimeout === 'function') req.setTimeout(0);
  if (typeof res.setTimeout === 'function') res.setTimeout(0);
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
      cardInteraction: String(req.body.card_interaction || '').trim(),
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
        dwLoreSnapshot: r.dwLoreSnapshot || null,
        speaker_role_id: sp.id, speaker_name: sp.name
      }) : undefined
    });
    if (result.noReply) {
      sendEvent('done', { noReply: true, userMessages: result.userMessages || [] });
      return;
    }
    if (!isGroup) {
      sendEvent('message', {
        id: result.messageId, content: result.content, tokens: result.tokens,
        inputTokens: result.inputTokens, outputTokens: result.outputTokens,
        cachedTokens: result.cachedTokens || 0, reasoningTokens: result.reasoningTokens || 0,
        model: result.model, quota: result.quota, reasoning: result.reasoning, gen_info: result.genInfo,
        uiStates: result.uiStates || null, illustAnchors: result.illustAnchors || [], toolTrace: result.toolTrace || [],
        dwLoreSnapshot: result.dwLoreSnapshot || null
      });
    }
    if (result.uiNeedsSidecar && result.messageId) {
      sendEvent('ui_state_analyzing', { messageId: result.messageId });
      try {
        const analysis = await uiTemplates.analyzeUiTemplatesSidecar(db, user, conv, result.messageId);
        if (analysis && analysis.ok) {
          sendEvent('ui_state_update', { messageId: result.messageId, uiStates: analysis.uiStates, updates: analysis.updates, mode: analysis.mode });
        } else {
          sendEvent('ui_state_update', { messageId: result.messageId, error: (analysis && analysis.error) || '变量分析未返回更新' });
        }
      } catch (err) {
        sendEvent('ui_state_update', { messageId: result.messageId, error: err.message || '变量分析失败' });
      }
    }
    sendEvent('done', { aborted: !!result.aborted, userMessages: result.userMessages || [], dwLoreSnapshot: result.dwLoreSnapshot || null });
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

// 插入单条消息（供 /sendas 与 /sys 斜杠指令使用）
router.post('/ai-chat/api/messages/insert', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const role = ['user', 'assistant', 'system'].includes(req.body.role) ? req.body.role : 'assistant';
  const content = String(req.body.content || '').trim().slice(0, 10000);
  if (!content) return res.status(400).json({ error: '消息内容不能为空' });
  const branchId = conv.current_branch_id || 0;
  db.run("INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, status, is_active) VALUES (?, ?, ?, ?, 0, 'done', 1)",
    [conv.id, branchId, role, content]);
  const row = queryOne(db, 'SELECT * FROM ai_messages WHERE id = last_insert_rowid()');
  db.run('UPDATE ai_conversations SET message_count = COALESCE(message_count, 0) + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [conv.id]);
  saveDatabase();
  res.json({ success: true, data: row });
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
  characterCards.strArray(role.alternate_greetings, characterCards.LIMITS.alternate, characterCards.LIMITS.alternateMax).forEach(g => { if (g) list.push(g); });
  if (!list.length) return res.status(400).json({ error: '该角色暂无开场白' });
  const idx = ((parseInt(req.body.index, 10) || 0) % list.length + list.length) % list.length;
  const persona = rpService.resolvePersona(db, user.id, conv.id);
  const content = expandMacros(list[idx], { char: role.name || '', user: persona.name, persona: persona.description });
  const updated = aiChatService.editMessage(db, conv, msg, content);
  res.json({ success: true, data: { id: msg.id, content: updated.content, tokens: updated.tokens, index: idx, total: list.length } });
});


// ============ 生成参数 / 预设 / 模板 / 继续 / 模仿 / 滑动 ============

// 保存会话生成参数（兼容 id/conversation_id 以及有无 gen_ 前缀，同时支持扩展采样参数）
router.post('/ai-chat/api/conversations/gen-settings', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const b = req.body || {};
  const convId = parseInt(b.id != null ? b.id : b.conversation_id, 10);
  const conv = aiChatService.getOwnConversation(db, req.session.user, convId);
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const pick = (a, g) => (b[a] !== undefined ? b[a] : b[g]);
  const clamp = (v, min, max) => v == null || v === '' ? null : Math.min(Math.max(parseFloat(v), min), max);
  const topKRaw = pick('top_k', 'gen_top_k');
  const maxTokRaw = pick('max_tokens', 'gen_max_tokens');
  db.run(`UPDATE ai_conversations SET gen_temperature = ?, gen_top_p = ?, gen_top_k = ?,
    gen_frequency_penalty = ?, gen_presence_penalty = ?, gen_max_tokens = ?,
    author_note = ?, author_note_depth = ?, prompt_template_id = ? WHERE id = ?`,
  [clamp(pick('temperature', 'gen_temperature'), 0, 2),
    clamp(pick('top_p', 'gen_top_p'), 0, 1),
    topKRaw != null && topKRaw !== '' ? Math.max(parseInt(topKRaw, 10) || 0, 0) : null,
    clamp(pick('frequency_penalty', 'gen_frequency_penalty'), -2, 2),
    clamp(pick('presence_penalty', 'gen_presence_penalty'), -2, 2),
    maxTokRaw != null && maxTokRaw !== '' && parseInt(maxTokRaw, 10) > 0
      ? Math.min(Math.max(parseInt(maxTokRaw, 10) || 4096, 256), 131072)
      : null,
    String(b.author_note || '').slice(0, 2000),
    parseIntSafe(b.author_note_depth, 4, 0, 200),
    b.prompt_template_id ? parseInt(b.prompt_template_id, 10) : null,
    conv.id]);
  let samplerExt = null;
  const stPresetSvc = require('./services/st-preset');
  const hasExt = ['min_p', 'top_a', 'repetition_penalty', 'seed', 'stop', 'gen_min_p', 'gen_top_a', 'gen_repetition_penalty', 'gen_seed', 'gen_stop']
    .some(k => b[k] !== undefined);
  if (hasExt) {
    samplerExt = stPresetSvc.saveConvSamplerExt(db, conv.id, {
      min_p: pick('min_p', 'gen_min_p'),
      top_a: pick('top_a', 'gen_top_a'),
      repetition_penalty: pick('repetition_penalty', 'gen_repetition_penalty'),
      seed: pick('seed', 'gen_seed'),
      stop: pick('stop', 'gen_stop')
    });
  } else {
    samplerExt = stPresetSvc.getConvSamplerExt(db, conv.id);
  }
  saveDatabase();
  res.json({ success: true, data: { sampler_ext: samplerExt } });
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


// 继续生成（从最后一条 AI 消息无缝续写，复用 SSE 心跳 + 多轮抗截断 + 接缝去重）
router.post('/ai-chat/api/messages/continue', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatSendLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const conv = aiChatService.getOwnConversation(db, user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const settings = getSettings(db);
  const { streamEnabled } = req.body;
  const useStream = streamEnabled !== false && String(settings.ai_stream_enabled ?? '1') !== '0';
  const reasoningOn = String(settings.ai_reasoning_enabled ?? '1') !== '0';
  streamCompletionResponse(req, res, async (signal, sendEvent) => {
    const result = await aiChatService.continueMessage(db, user, conv, {
      stream: useStream,
      signal,
      tokenMode: req.body.token_mode || undefined,
      onDelta: useStream ? delta => sendEvent('delta', { delta }) : undefined,
      onReasoning: useStream && reasoningOn ? delta => sendEvent('reasoning', { delta }) : undefined,
      onContinue: useStream ? info => sendEvent('continue', info) : undefined
    });
    sendEvent('message', {
      id: result.messageId, content: result.content, tokens: result.tokens,
      inputTokens: result.inputTokens, outputTokens: result.outputTokens,
      cachedTokens: result.cachedTokens || 0, reasoningTokens: result.reasoningTokens || 0,
      reasoning: result.reasoning, gen_info: result.genInfo, model: result.model, quota: result.quota
    });
    sendEvent('done', { aborted: !!result.aborted });
  });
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
    if (typeof req.setTimeout === 'function') req.setTimeout(0);
    if (typeof res.setTimeout === 'function') res.setTimeout(0);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    const controller = new AbortController();
    const impHeartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) { /* ignore */ } }, 15000);
    if (impHeartbeat.unref) impHeartbeat.unref();
    res.on('close', () => {
      clearInterval(impHeartbeat);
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
      clearInterval(impHeartbeat);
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
      clearInterval(impHeartbeat);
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
  const settings = getSettings(db);
  const useStream = String(settings.ai_stream_enabled ?? '1') !== '0';
  const reasoningOn = String(settings.ai_reasoning_enabled ?? '1') !== '0';
  streamCompletionResponse(req, res, async (signal, sendEvent) => {
    const result = await aiChatService.swipeRegenerateMessage(db, user, conv, targetId, {
      stream: useStream,
      signal,
      tokenMode: req.body.token_mode || undefined,
      onDelta: useStream ? delta => sendEvent('delta', { delta }) : undefined,
      onReasoning: useStream && reasoningOn ? delta => sendEvent('reasoning', { delta }) : undefined,
      onContinue: useStream ? info => sendEvent('continue', info) : undefined
    });
    sendEvent('message', {
      id: result.messageId, content: result.content, tokens: result.tokens,
      inputTokens: result.inputTokens, outputTokens: result.outputTokens,
      cachedTokens: result.cachedTokens || 0, reasoningTokens: result.reasoningTokens || 0,
      reasoning: result.reasoning, gen_info: result.genInfo, model: result.model,
      alternate_of: result.alternate_of, quota: result.quota
    });
    sendEvent('done', { aborted: !!result.aborted });
  });
});

// Token 用量与上下文预算明细（供前台 Token 弹窗展示）
router.get('/ai-chat/api/token-stats', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const settings = getSettings(db);
  const { buildContextDetailed, estimateMessageTokens, getTokenModeConfig } = require('./services/context');
  const { resolveModel } = require('./services/provider');
  const modeCfg = getTokenModeConfig(req.query.mode, settings);
  const quotaRes = checkQuota(db, user);
  const q = quotaRes.quota || {};
  const convId = parseInt(req.query.conversation_id, 10) || 0;
  const conv = convId ? aiChatService.getOwnConversation(db, user, convId) : null;
  const modelInfo = resolveModel(db, user.id, req.query.model || (conv && conv.model) || '');
  const resolvedProfile = contextProfileSvc.resolveContextProfile(db, conv, modelInfo, settings, req.query.mode || undefined);
  const payload = {
    unlimited: quotaRes.unlimited,
    defaultTokenMode: settings.ai_default_token_mode || 'balanced',
    tokenMode: modeCfg.mode,
    contextSize: resolvedProfile.modelHardLimit,
    contextBudget: resolvedProfile.contextSize,
    historyWindow: resolvedProfile.historyWindow,
    contextProfile: resolvedProfile,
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
    const detailed = buildContextDetailed(db, conv, '', { modelInfo, tokenMode: req.query.mode || undefined });
    const estimatedContextTokens = detailed.messages.reduce((s, m) => s + estimateMessageTokens(m.content), 0);
    const activeBudget = detailed.contextProfile.contextSize || resolvedProfile.contextSize;
    const usagePercent = activeBudget > 0
      ? Math.min(100, Math.round((estimatedContextTokens / activeBudget) * 100))
      : 0;
    payload.conversation = {
      id: conv.id,
      inputTokens: Number(agg.input_tokens) || 0,
      outputTokens: Number(agg.output_tokens) || 0,
      totalTokens: Number(agg.total_tokens) || 0,
      cachedTokens,
      messageCount: Number(agg.message_count) || 0,
      estimatedContextTokens,
      contextBudget: activeBudget,
      worldBookTokens: detailed.worldBookTokens,
      usagePercent
    };
  }
  res.json({ success: true, data: payload });
});

// 上下文预览（调试用：返回当前会话按模型/预设解析的完整配额 + 世界书触发楼层与逐条徽章）
router.get('/ai-chat/api/conversations/:id/context-preview', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const { buildContextDetailed, inspectWorldBook, estimateMessageTokens, getTokenModeConfig } = require('./services/context');
  const { resolveModel } = require('./services/provider');
  const settings = getSettings(db);
  const modeCfg = getTokenModeConfig(req.query.mode, settings);
  const modelInfo = resolveModel(db, req.session.user.id, req.query.model || conv.model);
  const previewMsg = String(req.query.msg || '').trim().slice(0, 2000) || '（预览）';
  const detailed = buildContextDetailed(db, conv, previewMsg, { modelInfo, tokenMode: req.query.mode || undefined });
  const worldBook = inspectWorldBook(db, conv, previewMsg, { modelInfo, tokenMode: req.query.mode || undefined });
  const messages = detailed.viewerMessages || detailed.messages;
  const totalTokens = messages.reduce((sum, m) => sum + estimateMessageTokens(m.content), 0);
  const labelSource = (m, idx) => {
    const c = Array.isArray(m.content) ? m.content.filter(p => p && p.type === 'text').map(p => p.text).join('\n') : String(m.content || '');
    if (idx === 0 && m.role === 'system') return '系统提示';
    if (c.indexOf("[Author's Note:") !== -1) return '作者备注';
    if (m.wiTriggers && m.wiTriggers.length && m.role !== 'system' && idx < messages.length - 1) return '世界书注入';
    if (c.indexOf('[历史总结]') !== -1) return '记忆总结';
    if (/【角色性格】|【当前场景】|【示例对话/.test(c)) return '角色卡';
    if (c.indexOf('【群聊设定】') !== -1) return '群聊框架';
    if (/【记忆|记忆引用|\[M\d+\]/.test(c)) return '记忆';
    if (/知识库|RAG|检索到的/.test(c)) return '知识库';
    if (m.role === 'user') return idx === messages.length - 1 ? '用户消息' : '对话历史';
    if (m.role === 'assistant') return '对话历史';
    return '注入块';
  };
  const annotated = messages.map((m, idx) => ({
    role: m.role,
    content: m.content,
    source: labelSource(m, idx),
    tokens: estimateMessageTokens(m.content),
    floor: m.floor != null ? m.floor : null,
    wiTriggers: m.wiTriggers || [],
    worldInfoChars: m.worldInfoChars || 0
  }));
  res.json({
    success: true,
    data: {
      messages: annotated,
      totalTokens,
      budgetSize: detailed.contextProfile.contextSize,
      tokenMode: modeCfg.mode,
      previewMsg,
      contextProfile: detailed.contextProfile,
      triggeredWorldInfos: detailed.triggeredWorldInfos,
      worldBookStats: detailed.worldBookStats,
      worldBook
    }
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

// 动态 UI 状态卡模板 CRUD（含当前角色卡内置模板合并）
router.get('/ai-chat/api/ui-templates', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const roleId = parseInt(req.query.role_id, 10) || 0;
  res.json({ success: true, data: uiTemplates.listEffectiveUiTemplates(req.db, req.session.user.id, roleId) });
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

// ============ 动态上下文画像（模型 / 模板 / 会话预设积木）与世界书模拟 ============

router.get('/ai-chat/api/models/:id/profile', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const model = queryOne(req.db, 'SELECT id, name, model_key, provider, user_id, max_tokens FROM ai_models WHERE id = ? AND (user_id = ? OR user_id IS NULL)',
    [id, req.session.user.id]);
  if (!model) return res.status(404).json({ error: '模型不存在' });
  const settings = getSettings(req.db);
  res.json({
    success: true,
    data: {
      profile: contextProfileSvc.getModelProfile(req.db, model.id),
      inferred: contextProfileSvc.inferModelContextSpec(model.model_key, model.provider, settings.ai_context_size)
    }
  });
});

router.post('/ai-chat/api/models/:id/profile', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const isAdmin = req.session.user.role === 'super_admin';
  const model = queryOne(req.db, isAdmin
    ? 'SELECT id FROM ai_models WHERE id = ?'
    : 'SELECT id FROM ai_models WHERE id = ? AND user_id = ?',
  isAdmin ? [id] : [id, req.session.user.id]);
  if (!model) return res.status(404).json({ error: '模型不存在或无权修改' });
  const saved = contextProfileSvc.saveModelProfile(req.db, id, req.body || {});
  res.json({ success: true, data: saved, message: '模型上下文画像已保存' });
});

router.get('/ai-chat/api/prompt-templates/:id/ext', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const tpl = queryOne(req.db, 'SELECT id FROM ai_prompt_templates WHERE id = ? AND (user_id = ? OR is_global = 1)',
    [id, req.session.user.id]);
  if (!tpl) return res.status(404).json({ error: '预设模板不存在' });
  res.json({ success: true, data: contextProfileSvc.getTemplateContextExt(req.db, id) });
});

router.post('/ai-chat/api/prompt-templates/:id/ext', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const isAdmin = req.session.user.role === 'super_admin';
  const tpl = queryOne(req.db, isAdmin
    ? 'SELECT id FROM ai_prompt_templates WHERE id = ?'
    : 'SELECT id FROM ai_prompt_templates WHERE id = ? AND user_id = ?',
  isAdmin ? [id] : [id, req.session.user.id]);
  if (!tpl) return res.status(404).json({ error: '预设模板不存在或无权修改' });
  const saved = contextProfileSvc.saveTemplateContextExt(req.db, id, req.body || {});
  res.json({ success: true, data: saved, message: '模板上下文配置已保存' });
});

router.get('/ai-chat/api/conversations/:id/context-profile', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const { resolveModel } = require('./services/provider');
  const settings = getSettings(db);
  const modelInfo = resolveModel(db, req.session.user.id, req.query.model || conv.model);
  const resolved = contextProfileSvc.resolveContextProfile(db, conv, modelInfo, settings, req.query.mode || undefined);
  const state = contextProfileSvc.getConvPresetState(db, conv.id);
  res.json({
    success: true,
    data: {
      state,
      resolved,
      model: { id: modelInfo.id, name: modelInfo.name, model_key: modelInfo.model_key, provider: modelInfo.provider },
      presets: contextProfileSvc.listBuiltinPresets()
    }
  });
});

router.post('/ai-chat/api/conversations/:id/context-profile', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const state = contextProfileSvc.saveConvPresetState(db, conv.id, req.body || {});
  const { resolveModel } = require('./services/provider');
  const modelInfo = resolveModel(db, req.session.user.id, conv.model);
  const resolved = contextProfileSvc.resolveContextProfile(db, conv, modelInfo, getSettings(db));
  res.json({ success: true, data: { state, resolved }, message: '上下文预设已更新' });
});

// Phase 2: 动态 UI 模板日志与楼层快照
router.get('/ai-chat/api/ui-templates/logs', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.query.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const logs = queryAll(db, 'SELECT * FROM ai_ui_template_logs WHERE conversation_id = ? ORDER BY id DESC LIMIT 50', [conv.id]);
  res.json({ success: true, data: logs });
});

router.get('/ai-chat/api/messages/:id/ui-snapshot', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const msg = aiChatService.getOwnMessage(db, req.session.user, parseInt(req.params.id, 10));
  if (!msg) return res.status(404).json({ error: '消息不存在' });
  const snap = queryOne(db, 'SELECT * FROM ai_message_ui_snapshots WHERE message_id = ?', [msg.id]);
  if (!snap) return res.json({ success: true, data: null });
  let vars = {};
  try { vars = JSON.parse(snap.vars_json || '{}'); } catch (e) { vars = {}; }
  res.json({ success: true, data: { message_id: snap.message_id, template_key: snap.template_key, vars, updated_at: snap.updated_at } });
});

// Phase 4: Token 与世界书占比审计面板
router.get('/ai-chat/api/usage/audit', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const days = parseIntSafe(req.query.days, 30, 1, 365);
  const userId = req.session.user.id;
  const summary = queryOne(db, `
    SELECT COUNT(*) AS requests,
           COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
           COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
           COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
           COALESCE(SUM(world_book_tokens), 0) AS world_book_tokens,
           COALESCE(AVG(latency_ms), 0) AS avg_latency_ms
    FROM ai_usage_logs
    WHERE user_id = ? AND created_at >= datetime('now', ?)
  `, [userId, `-${days} days`]) || {};
  const byModel = queryAll(db, `
    SELECT model, COUNT(*) AS requests,
           COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
           COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
           COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
           COALESCE(SUM(world_book_tokens), 0) AS world_book_tokens,
           COALESCE(AVG(latency_ms), 0) AS avg_latency_ms
    FROM ai_usage_logs
    WHERE user_id = ? AND created_at >= datetime('now', ?)
    GROUP BY model ORDER BY (prompt_tokens + completion_tokens) DESC LIMIT 20
  `, [userId, `-${days} days`]);
  const recent = queryAll(db, `
    SELECT id, conversation_id, model, prompt_tokens, completion_tokens, cached_tokens, world_book_tokens, latency_ms, created_at
    FROM ai_usage_logs WHERE user_id = ? ORDER BY id DESC LIMIT 30
  `, [userId]);
  const wbRatio = summary.prompt_tokens > 0 ? +(summary.world_book_tokens / summary.prompt_tokens * 100).toFixed(1) : 0;
  const cacheHitRate = summary.prompt_tokens > 0 ? +(summary.cached_tokens / summary.prompt_tokens * 100).toFixed(1) : 0;
  res.json({ success: true, data: { days, summary: Object.assign({}, summary, { wb_ratio: wbRatio, cache_hit_rate: cacheHitRate }), byModel, recent } });
});

// Phase 4: 角色卡工坊 / 会话世界书触发模拟器
router.post('/ai-chat/api/world-book/simulate', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const { scanWorldBook, getRole, getRoleLiveWorldBookEntries } = require('./services/context');
  const worldBookAuto = require('./services/world-book');
  const { resolveModel } = require('./services/provider');
  const { estimateTokens } = require('./services/utils');
  const testText = String(req.body.text || '').trim().slice(0, 4000);
  const settings = getSettings(db);
  let conv = null;
  if (req.body.conversation_id) {
    conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.conversation_id, 10));
  }
  const modelInfo = resolveModel(db, req.session.user.id, req.body.model || (conv && conv.model) || '');
  const profile = contextProfileSvc.resolveContextProfile(db, conv, modelInfo, settings, req.body.token_mode);

  let entries = [];
  if (Array.isArray(req.body.entries)) {
    entries = req.body.entries.slice(0, 2000).map((e, i) => ({
      id: e.id || (`sim_${i}`),
      entry_uid: e.uid || e.entry_uid || (`sim_${i}`),
      name: String(e.name || e.comment || ''),
      key: String(e.key || ''),
      secondary_keys: String(e.secondary_keys || ''),
      content: String(e.content || ''),
      constant: e.constant ? 1 : 0,
      selective: e.selective ? 1 : 0,
      use_regex: e.use_regex ? 1 : 0,
      scan_depth: (e.scan_depth !== null && e.scan_depth !== undefined && e.scan_depth !== '') ? parseInt(e.scan_depth, 10) : null,
      use_probability: e.use_probability === false || e.use_probability === 0 ? 0 : 1,
      probability: e.probability != null ? parseInt(e.probability, 10) : 100,
      position: WORLD_BOOK_POSITIONS.includes(e.position) ? e.position : 'before_char',
      depth: e.depth != null ? parseInt(e.depth, 10) : 4,
      sort_order: e.sort_order != null ? parseInt(e.sort_order, 10) : i,
      enabled: e.enabled === false || e.enabled === 0 ? 0 : 1
    }));
  } else if (req.body.role_id) {
    const role = getRole(db, parseInt(req.body.role_id, 10));
    if (!role || (!role.is_official && role.user_id !== req.session.user.id)) {
      return res.status(404).json({ error: '角色卡不存在' });
    }
    entries = getRoleLiveWorldBookEntries(db, conv, role);
  }
  const enhanced = worldBookAuto.enhanceEntries(entries, {
    autoSecondary: String(settings.ai_world_auto_secondary ?? '1') !== '0',
    autoConstant: String(settings.ai_world_auto_constant ?? '1') !== '0'
  });
  const scan = scanWorldBook(enhanced.entries, testText, Array.isArray(req.body.history) ? req.body.history : [], {
    scanDepth: profile.worldScanDepth || 6,
    maxDepth: profile.worldMaxDepth || 0,
    budgetTokens: profile.worldBudgetTokens,
    details: true
  });
  const details = (scan.details || []).map(d => {
    const found = enhanced.entries.find(x => x.id === d.id);
    return Object.assign({}, d, { tokens: estimateTokens(found ? found.content : '') });
  });
  res.json({
    success: true,
    data: {
      total: enhanced.entries.length,
      activatedCount: scan.activatedCount,
      budgetUsed: scan.budgetUsed,
      budgetTokens: profile.worldBudgetTokens,
      guardedLargeBook: Boolean(enhanced.guardedLargeBook),
      contextProfile: profile,
      details
    }
  });
});

// Phase 3: 段间自动剧情插图单张重绘/改词重试
router.post('/ai-chat/api/messages/:id/illust-reroll', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const own = aiChatService.getOwnMessage(db, req.session.user, parseInt(req.params.id, 10));
  if (!own || !own.msg) return res.status(404).json({ error: '消息不存在' });
  const anchorIndex = Math.max(0, parseInt(req.body.anchor_index, 10) || 0);
  const promptTags = String(req.body.prompt_tags || '').trim().slice(0, 400);
  const styleKey = String(req.body.style_key || 'anime').trim().slice(0, 40);
  if (!promptTags) return res.status(400).json({ error: '插图描述词不能为空' });
  const rec = autoIllust.upsertIllustRecord(db, {
    messageId: own.msg.id,
    conversationId: own.conv.id,
    anchorIndex,
    promptTags,
    styleKey,
    taskId: '',
    imageUrl: '',
    status: 'pending',
    error: ''
  });
  res.json({ success: true, data: rec, message: '已重置插图任务，前端将重新生成' });
});

router.use(mediaPrefsRoutes);
router.use(worldbookMemoryRoutes);
router.use(rolesModelsRoutes);
router.use(imagePresetsRoutes);
router.use(workshopTransferRoutes);
router.use(scaleExtensionsRoutes);
router.use(rpParityRoutes);

module.exports = router;
