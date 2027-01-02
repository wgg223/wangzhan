/**
 * RP-Hub 全功能对齐子路由（变量分析 / 动态世界书同步 / 单轮记忆维护 / 批量导入导出）
 */
const express = require('express');
const { queryAll, saveDatabase } = require('../../../core/db/database');
const { isAuthenticated, hasFrontendPermission, hasPermKey } = require('../../../core/security/auth');
const aiChatService = require('../services');
const { retryRoundMemory, updateRoundMemory, deleteRoundMemory } = require('../services/memory');
const { resolveSlotModel } = require('../services/provider');
const uiTemplates = require('../services/ui-templates');
const dwLore = require('../services/dw-lore');
const { aiChatOpLimiter, aiChatModelLimiter, csrfCheck, WORLD_BOOK_POSITIONS } = require('./shared');

const router = express.Router();

// 单条消息手动重新分析 UI 状态卡（支持 main 重提取 & sidecar 副模型分析）
router.post('/ai-chat/api/messages/:id/ui-analyze', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatModelLimiter, async (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const own = aiChatService.getOwnMessage(db, user, parseInt(req.params.id, 10));
  if (!own || !own.msg) return res.status(404).json({ error: '消息不存在' });
  try {
    const result = await uiTemplates.analyzeUiTemplatesSidecar(db, user, own.conv, own.msg.id, {
      forceLlm: Boolean(req.body && req.body.force_llm),
      modelKey: req.body && req.body.model_key,
      depth: req.body && req.body.depth
    });
    res.json({ success: result.ok, data: result, error: result.ok ? undefined : result.error });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, error: err.message || '变量分析失败' });
  }
});

// 手动覆写/重置会话分支 UI 状态卡变量 JSON
router.put('/ai-chat/api/conversations/:id/ui-state', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const conv = aiChatService.getOwnConversation(db, user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const tplKey = String((req.body && req.body.template_key) || '').trim().slice(0, 64);
  if (!tplKey) return res.status(400).json({ error: '缺少 template_key' });
  const branchId = conv.current_branch_id || 0;
  let vars = req.body.vars;
  if (req.body.reset) {
    const eff = uiTemplates.listEffectiveUiTemplates(db, user.id, conv.role_id);
    const tpl = eff.find(t => t.template_key === tplKey);
    try { vars = tpl ? JSON.parse(tpl.default_vars_json || '{}') : {}; } catch (e) { vars = {}; }
  }
  const uiStates = uiTemplates.setConvUiState(db, conv.id, branchId, tplKey, vars || {}, {
    mode: req.body.reset ? 'reset' : 'manual',
    summary: req.body.reset ? '恢复默认状态' : '手动编辑变量'
  });
  res.json({ success: true, data: { uiStates } });
});

// 获取会话 UI 快照、当前状态、变更日志与 <dw_lore> 快照
router.get('/ai-chat/api/conversations/:id/ui-snapshots', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const branchId = conv.current_branch_id || 0;
  uiTemplates.ensureUiTemplateExtraTables(db);
  const uiStates = uiTemplates.getConvUiStates(db, conv.id, branchId);
  const snapshots = uiTemplates.getMessageUiSnapshots(db, conv.id, branchId);
  const logs = queryAll(db, 'SELECT * FROM ai_ui_template_logs WHERE conversation_id = ? ORDER BY id DESC LIMIT 40', [conv.id]);
  const branchMsgs = queryAll(db, 'SELECT id, role, content FROM ai_messages WHERE conversation_id = ? AND branch_id = ? ORDER BY id ASC', [conv.id, branchId]);
  const dwLoreSnapshot = dwLore.parseDwLoreBlocks(branchMsgs);
  res.json({ success: true, data: { uiStates, snapshots, logs, dwLoreSnapshot } });
});

// 接收沙盒卡片桥的动态世界书同步请求（严格校验 [创世纪::本局::...] 前缀与数量上限）
router.post('/ai-chat/api/conversations/:id/dw-lore/sync', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.params.id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const branchId = conv.current_branch_id || 0;
  if (Array.isArray(req.body && req.body.entries)) {
    const saved = dwLore.syncClientDwLoreEntries(db, conv.id, branchId, req.body.entries);
    return res.json({ success: true, data: { entries: saved } });
  }
  const branchMsgs = queryAll(db, 'SELECT id, role, content FROM ai_messages WHERE conversation_id = ? AND branch_id = ? ORDER BY id ASC', [conv.id, branchId]);
  const snap = dwLore.syncBranchDwLore(db, conv.id, branchId, branchMsgs);
  res.json({ success: true, data: snap });
});

// 单轮记忆失败重试 / 手动编辑 / 删除
router.post('/ai-chat/api/memory/round/:round/retry', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatModelLimiter, async (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const conv = aiChatService.getOwnConversation(db, user, parseInt(req.body && req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  try {
    const modelInfo = resolveSlotModel(db, user.id, 'summary', conv.model);
    const out = await retryRoundMemory(db, conv, modelInfo, req.params.round);
    res.json({ success: true, data: out });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || '重试失败' });
  }
});

router.put('/ai-chat/api/memory/round/:round', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.body && req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  try {
    const out = updateRoundMemory(req.db, conv, req.params.round, req.body && req.body.content);
    res.json({ success: true, data: out });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

router.delete('/ai-chat/api/memory/round/:round', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const convId = parseInt((req.query && req.query.conversation_id) || (req.body && req.body.conversation_id), 10);
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, convId);
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  try {
    const out = deleteRoundMemory(req.db, conv, req.params.round);
    res.json({ success: true, data: out });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

// 批量导出配置（presets / regex / worldbook / uitemplates）— 严格校验 aichat.export 权限
router.post('/ai-chat/api/batch-export', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const user = req.session.user;
  const canExp = user.role === 'super_admin' || hasPermKey(res.locals.userPermissions || [], 'aichat.export');
  if (!canExp) return res.status(403).json({ error: '无导出权限，需要 aichat.export 权限' });
  const db = req.db;
  const type = String((req.body && req.body.type) || '').trim();
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(v => parseInt(v, 10)).filter(Boolean) : [];
  const idSet = new Set(ids);
  let items = [];
  if (type === 'presets') {
    const rows = queryAll(db, 'SELECT * FROM ai_presets WHERE user_id = ? OR is_global = 1 ORDER BY id ASC', [user.id]);
    items = (idSet.size ? rows.filter(r => idSet.has(r.id)) : rows).map(r => ({
      name: r.name, temperature: r.temperature, top_p: r.top_p, top_k: r.top_k,
      frequency_penalty: r.frequency_penalty, presence_penalty: r.presence_penalty, max_tokens: r.max_tokens
    }));
  } else if (type === 'regex') {
    const rows = queryAll(db, 'SELECT * FROM ai_regex_scripts WHERE user_id = ? ORDER BY sort_order ASC, id ASC', [user.id]);
    items = (idSet.size ? rows.filter(r => idSet.has(r.id)) : rows).map(r => ({
      name: r.name, find_regex: r.find_regex, replace_string: r.replace_string, flags: r.flags,
      placement: r.placement, enabled: r.enabled, sort_order: r.sort_order, min_depth: r.min_depth, max_depth: r.max_depth
    }));
  } else if (type === 'worldbook') {
    const convId = parseInt(req.body && req.body.conversation_id, 10) || 0;
    const conv = convId ? aiChatService.getOwnConversation(db, user, convId) : null;
    if (!conv) return res.status(400).json({ error: '导出世界书需指定会话 ID' });
    const rows = queryAll(db, 'SELECT * FROM ai_world_book WHERE conversation_id = ? ORDER BY sort_order ASC, id ASC', [conv.id]);
    items = (idSet.size ? rows.filter(r => idSet.has(r.id)) : rows).map(r => ({
      key: r.key, content: r.content, position: r.position, sort_order: r.sort_order, enabled: r.enabled, constant: r.constant
    }));
  } else if (type === 'uitemplates') {
    const rows = uiTemplates.listUiTemplates(db, user.id).filter(r => !r.is_builtin);
    items = (idSet.size ? rows.filter(r => idSet.has(r.id)) : rows).map(r => ({
      template_key: r.template_key, name: r.name, description: r.description,
      schema_json: r.schema_json, default_vars_json: r.default_vars_json, html_template: r.html_template
    }));
  } else {
    return res.status(400).json({ error: '不支持的导出类型' });
  }
  const payload = { format: 'wangzhan-ai-pack-v1', type, exported_at: new Date().toISOString(), items };
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="ai-${type}-pack.json"`);
  res.send(JSON.stringify(payload, null, 2));
});

// 批量导入配置（presets / regex / worldbook / uitemplates）
router.post('/ai-chat/api/batch-import', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const type = String((req.body && req.body.type) || '').trim();
  const items = Array.isArray(req.body && req.body.items) ? req.body.items.slice(0, 200) : [];
  if (!items.length) return res.status(400).json({ error: '导入列表为空' });
  let imported = 0;
  if (type === 'presets') {
    items.forEach(it => {
      if (!it || !it.name) return;
      db.run(`INSERT INTO ai_presets (user_id, name, temperature, top_p, top_k, frequency_penalty, presence_penalty, max_tokens, is_global)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      [user.id, String(it.name).slice(0, 80), Number(it.temperature ?? 0.7), Number(it.top_p ?? 1),
        parseInt(it.top_k, 10) || 0, Number(it.frequency_penalty ?? 0), Number(it.presence_penalty ?? 0),
        Math.min(Math.max(parseInt(it.max_tokens, 10) || 4096, 64), 131072)]);
      imported++;
    });
  } else if (type === 'regex') {
    items.forEach((it, idx) => {
      if (!it || !it.find_regex) return;
      db.run(`INSERT INTO ai_regex_scripts (user_id, name, find_regex, replace_string, flags, placement, enabled, sort_order, min_depth, max_depth)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [user.id, String(it.name || '导入正则').slice(0, 80), String(it.find_regex).slice(0, 2000),
        String(it.replace_string || '').slice(0, 8000), String(it.flags || 'g').slice(0, 10),
        ['prompt', 'display', 'both'].includes(it.placement) ? it.placement : 'display',
        it.enabled === 0 ? 0 : 1, parseInt(it.sort_order, 10) || idx,
        it.min_depth != null ? parseInt(it.min_depth, 10) : null, it.max_depth != null ? parseInt(it.max_depth, 10) : null]);
      imported++;
    });
  } else if (type === 'worldbook') {
    const convId = parseInt(req.body && req.body.conversation_id, 10) || 0;
    const conv = convId ? aiChatService.getOwnConversation(db, user, convId) : null;
    if (!conv) return res.status(400).json({ error: '导入世界书需指定会话 ID' });
    items.forEach((it, idx) => {
      if (!it || (!it.key && !it.content)) return;
      db.run(`INSERT INTO ai_world_book (conversation_id, key, content, position, sort_order, enabled, constant)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [conv.id, String(it.key || '').slice(0, 400), String(it.content || '').slice(0, 16000),
        WORLD_BOOK_POSITIONS.includes(it.position) ? it.position : 'after_char',
        parseInt(it.sort_order, 10) || idx, it.enabled === 0 ? 0 : 1, it.constant ? 1 : 0]);
      imported++;
    });
  } else if (type === 'uitemplates') {
    items.forEach(it => {
      if (!it || !it.name) return;
      try {
        uiTemplates.saveUserUiTemplate(db, user.id, {
          template_key: it.template_key, name: it.name, description: it.description,
          schema_json: it.schema_json, default_vars_json: it.default_vars_json, html_template: it.html_template
        });
        imported++;
      } catch (e) { /* skip invalid */ }
    });
  } else {
    return res.status(400).json({ error: '不支持的导入类型' });
  }
  saveDatabase();
  res.json({ success: true, imported });
});

module.exports = router;
