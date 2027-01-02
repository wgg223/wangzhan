/**
 * AI 聊天子路由：聊天内联生图、预设、提示词模板与正则脚本
 */
const express = require('express');
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');
const { isAuthenticated, hasFrontendPermission } = require('../../../core/security/auth');
const { logActivity } = require('../../../core/infra/activity');
const aiChatService = require('../services');
const rpService = require('../services/rp');
const { aiChatOpLimiter, csrfCheck } = require('./shared');
const router = express.Router();

// ============ 聊天生图设置与 /ai-image 共享服务商/Key ============

router.get('/ai-chat/api/image/config', isAuthenticated, hasFrontendPermission('aichat.use'), hasFrontendPermission('imagegen.use'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const { getUserProviderKeys, getDefaultImageProviderKey, isKeylessProvider } = require('../../ai-image/services');
  const { SIZE_PRESETS } = require('../../ai-image/services/sizes');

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
  const { saveUserProviderKey, getUserProviderKeys } = require('../../ai-image/services');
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
  const { deleteUserProviderKey, getUserProviderKeys } = require('../../ai-image/services');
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
  } = require('../../ai-image/services');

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
    const { callChatCompletion, resolveModel } = require('../services/provider');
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
  const { getImageTask } = require('../../ai-image/services');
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
  const { cancelImageTask } = require('../../ai-image/services');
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
  const { getImageTask } = require('../../ai-image/services');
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
  const stPresetSvc = require('../services/st-preset');
  const rows = queryAll(db, 'SELECT * FROM ai_presets WHERE user_id = ? OR is_global = 1 ORDER BY is_global DESC, is_default DESC, id ASC', [req.session.user.id]);
  rows.forEach(r => { r.sampler_ext = stPresetSvc.getPresetSamplerExt(db, r.id); });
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
    clamp(b.presence_penalty, -2, 2, 0), Math.min(Math.max(parseInt(b.max_tokens, 10) || 4096, 256), 131072),
    b.is_default ? 1 : 0];
  let savedId = id;
  if (id) {
    const existing = queryOne(db, 'SELECT id FROM ai_presets WHERE id = ? AND user_id = ?', [id, req.session.user.id]);
    if (!existing) return res.status(404).json({ error: '预设不存在' });
    db.run('UPDATE ai_presets SET name=?, temperature=?, top_p=?, top_k=?, frequency_penalty=?, presence_penalty=?, max_tokens=?, is_default=? WHERE id=?', [...vals, id]);
    if (b.is_default) db.run('UPDATE ai_presets SET is_default = 0 WHERE user_id = ? AND id != ?', [req.session.user.id, id]);
  } else {
    db.run('INSERT INTO ai_presets (user_id, name, temperature, top_p, top_k, frequency_penalty, presence_penalty, max_tokens, is_default) VALUES (?,?,?,?,?,?,?,?,?)',
      [req.session.user.id, ...vals]);
    const ins = queryOne(db, 'SELECT id FROM ai_presets WHERE id = last_insert_rowid()');
    savedId = ins ? ins.id : 0;
    if (b.is_default && savedId) db.run('UPDATE ai_presets SET is_default = 0 WHERE user_id = ? AND id != ?', [req.session.user.id, savedId]);
  }
  if (savedId && (b.min_p !== undefined || b.top_a !== undefined || b.repetition_penalty !== undefined || b.seed !== undefined || b.stop !== undefined)) {
    const stPresetSvc = require('../services/st-preset');
    stPresetSvc.savePresetSamplerExt(db, savedId, b);
  }
  saveDatabase();
  res.json({ success: true, data: { id: savedId } });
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
  const { compile } = require('../services/regex');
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
  const { applyOne, compile } = require('../services/regex');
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

module.exports = router;
