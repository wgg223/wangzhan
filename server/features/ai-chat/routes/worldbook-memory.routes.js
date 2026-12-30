/**
 * AI 聊天子路由：分支、世界书、RAG 与记忆系统
 */
const express = require('express');
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');
const { isAuthenticated, hasFrontendPermission } = require('../../../core/security/auth');
const { getSettings } = require('../../../core/utils/settings');
const { parseIntSafe } = require('../../../core/http/request-primitives');
const aiChatService = require('../services');
const rpService = require('../services/rp');
const { refreshSummary, getMemoryStatus, startBackfill, getBackfillProgress, cancelBackfill } = require('../services/memory');
const { resolveModel } = require('../services/provider');
const { aiChatOpLimiter, csrfCheck, WORLD_BOOK_POSITIONS } = require('./shared');
const router = express.Router();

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

// 重命名分支
router.post('/ai-chat/api/branches/rename', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const conv = aiChatService.getOwnConversation(req.db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const branchId = parseInt(req.body.branch_id, 10) || 0;
  const name = String(req.body.name || '').trim().slice(0, 60);
  if (!branchId || !name) return res.status(400).json({ error: '参数错误' });
  const br = queryOne(req.db, 'SELECT id FROM ai_branches WHERE id = ? AND conversation_id = ?', [branchId, conv.id]);
  if (!br) return res.status(404).json({ error: '分支不存在' });
  req.db.run('UPDATE ai_branches SET name = ? WHERE id = ? AND conversation_id = ?', [name, branchId, conv.id]);
  saveDatabase();
  res.json({ success: true, data: { id: branchId, name } });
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

// 世界书列表（合并「会话自定义 + 角色卡实时自动生效」并附扩展元数据与智能增强诊断）
router.get('/ai-chat/api/world-book', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.query.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const { worldBookConfig, getWorldBook, getRoleLiveWorldBookEntries, getRole } = require('../services/context');
  const worldBookAuto = require('../services/world-book');
  const cfg = worldBookConfig(getSettings(db));
  const convList = getWorldBook(db, conv.id, { includeDisabled: true });
  const role = conv.role_id ? getRole(db, conv.role_id) : null;
  const roleEntries = role ? getRoleLiveWorldBookEntries(db, conv, role, { includeDisabled: true }) : [];
  const mergedForAuto = convList.concat(roleEntries);
  const enhanced = worldBookAuto.enhanceEntries(mergedForAuto, { autoSecondary: cfg.autoSecondary, autoConstant: cfg.autoConstant });
  const timingMap = rpService.getWorldBookTimingMap(db, conv.id);
  const data = convList.map((row, i) => {
    const auto = (enhanced.entries[i] && enhanced.entries[i]._auto) || { keys: [], constant: false, reason: '' };
    const timing = timingMap.get(row.id) || { sticky: 0, cooldown: 0, delay: 0, exclude_recursion: 0 };
    return Object.assign({}, row, timing, {
      auto_constant: auto.constant,
      auto_reason: auto.reason,
      auto_secondary_keys: auto.keys
    });
  });
  const roleData = roleEntries.map((row, i) => {
    const auto = (enhanced.entries[convList.length + i] && enhanced.entries[convList.length + i]._auto) || { keys: [], constant: false, reason: '' };
    return Object.assign({}, row, {
      auto_constant: auto.constant,
      auto_reason: auto.reason,
      auto_secondary_keys: auto.keys
    });
  });
  res.json({
    success: true,
    data,
    roleEntries: roleData,
    stats: {
      convCount: data.length,
      roleCount: roleData.length,
      totalCount: data.length + roleData.length,
      roleName: role ? role.name : '',
      roleId: role ? role.id : null,
      guardedLargeBook: Boolean(enhanced.guardedLargeBook)
    },
    auto: {
      enabled: cfg.autoEnhance,
      secondary: cfg.autoSecondary,
      constant: cfg.autoConstant,
      guardedLargeBook: Boolean(enhanced.guardedLargeBook),
      autoConstantCount: enhanced.autoConstantCount,
      autoSecondaryCount: enhanced.autoSecondaryCount
    }
  });
});

// 辅助：写入世界书 ST 高级规则伴随表（P0-2，零 ALTER TABLE）
function upsertWorldBookRules(db, entryId, payload = {}) {
  const { ensureWorldBookExtTables } = require('../services/context');
  ensureWorldBookExtTables(db);
  const grp = String(payload.inclusion_group || payload.group || '').trim().slice(0, 80);
  const gw = parseIntSafe(payload.group_weight, 100, 1, 10000);
  const go = payload.group_override === true || payload.group_override === 1 || payload.group_override === '1' ? 1 : 0;
  const sl = parseIntSafe(payload.selective_logic, 0, 0, 3);
  const cs = payload.case_sensitive === true || payload.case_sensitive === 1 || payload.case_sensitive === '1' ? 1 : 0;
  const ww = payload.match_whole_words === true || payload.match_whole_words === 1 || payload.match_whole_words === '1' ? 1 : 0;
  const pr = payload.prevent_recursion === true || payload.prevent_recursion === 1 || payload.prevent_recursion === '1' ? 1 : 0;
  const dr = payload.delay_until_recursion === true || payload.delay_until_recursion === 1 || payload.delay_until_recursion === '1' ? 1 : 0;
  const ma = parseIntSafe(payload.min_activations, 0, 0, 100);
  const vz = payload.vectorized === true || payload.vectorized === 1 || payload.vectorized === '1' ? 1 : 0;
  db.run(`INSERT OR REPLACE INTO ai_world_book_rules
    (entry_id, inclusion_group, group_weight, group_override, selective_logic, case_sensitive, match_whole_words, prevent_recursion, delay_until_recursion, min_activations, vectorized, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
  [entryId, grp, gw, go, sl, cs, ww, pr, dr, ma, vz]);
}

// 辅助：写入世界书扩展元数据（零 ALTER TABLE 伴随表）
function upsertWorldBookExt(db, entryId, payload = {}) {
  const { ensureWorldBookExtTables } = require('../services/context');
  ensureWorldBookExtTables(db);
  const name = String(payload.name || payload.comment || '').trim().slice(0, 200);
  const useRegex = payload.use_regex === true || payload.use_regex === 1 || payload.use_regex === '1' ? 1 : 0;
  const rawSd = payload.scan_depth;
  const scanDepth = (rawSd !== null && rawSd !== undefined && rawSd !== '') ? parseIntSafe(rawSd, 0, 0, 200) : null;
  const useProb = (payload.use_probability === false || payload.use_probability === 0 || payload.use_probability === '0') ? 0 : 1;
  const rawRole = String(payload.inject_role || '').trim().toLowerCase();
  const injectRole = (rawRole === 'user' || rawRole === 'system') ? rawRole : '';
  const entryUid = String(payload.entry_uid || payload.uid || '').trim().slice(0, 80);
  const exist = queryOne(db, 'SELECT entry_id FROM ai_world_book_ext WHERE entry_id = ?', [entryId]);
  if (exist) {
    db.run(`UPDATE ai_world_book_ext
      SET name = ?, use_regex = ?, scan_depth = ?, use_probability = ?, inject_role = ?, entry_uid = ?, updated_at = CURRENT_TIMESTAMP
      WHERE entry_id = ?`,
    [name, useRegex, scanDepth, useProb, injectRole, entryUid, entryId]);
  } else {
    db.run(`INSERT INTO ai_world_book_ext (entry_id, name, use_regex, scan_depth, use_probability, inject_role, entry_uid)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [entryId, name, useRegex, scanDepth, useProb, injectRole, entryUid]);
  }
}

// 角色卡实时世界书会话级覆盖（免复制 800+ 行入库，支持单条/批量开关）
router.post('/ai-chat/api/world-book/role-override', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });
  const roleId = parseInt(req.body.role_id, 10) || conv.role_id;
  if (!roleId) return res.status(400).json({ error: '当前会话未绑定角色卡' });
  const { ensureWorldBookExtTables } = require('../services/context');
  ensureWorldBookExtTables(db);
  const items = Array.isArray(req.body.items) ? req.body.items : [req.body];
  let updated = 0;
  db.run('BEGIN');
  try {
    items.slice(0, 2000).forEach(it => {
      if (!it || !it.entry_uid) return;
      const uid = String(it.entry_uid).trim().slice(0, 80);
      const enabled = it.enabled === false || it.enabled === 0 || it.enabled === '0' ? 0 : 1;
      const pos = it.position && WORLD_BOOK_POSITIONS.includes(it.position) ? it.position : '';
      const depth = (it.depth !== null && it.depth !== undefined && it.depth !== '') ? parseIntSafe(it.depth, 4, 0, 200) : null;
      const sortOrder = (it.sort_order !== null && it.sort_order !== undefined && it.sort_order !== '') ? parseIntSafe(it.sort_order, 0, 0, 99999) : null;
      const exist = queryOne(db, 'SELECT entry_uid FROM ai_conv_wb_overrides WHERE conversation_id = ? AND role_id = ? AND entry_uid = ?', [conv.id, roleId, uid]);
      if (exist) {
        db.run(`UPDATE ai_conv_wb_overrides SET enabled = ?, position = ?, depth = ?, sort_order = ?, updated_at = CURRENT_TIMESTAMP
          WHERE conversation_id = ? AND role_id = ? AND entry_uid = ?`,
        [enabled, pos, depth, sortOrder, conv.id, roleId, uid]);
      } else {
        db.run(`INSERT INTO ai_conv_wb_overrides (conversation_id, role_id, entry_uid, enabled, position, depth, sort_order)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [conv.id, roleId, uid, enabled, pos, depth, sortOrder]);
      }
      updated++;
    });
    db.run('COMMIT');
  } catch (txErr) {
    try { db.run('ROLLBACK'); } catch (rbErr) { /* ignore */ }
    return res.status(500).json({ error: '更新覆盖状态失败：' + txErr.message });
  }
  saveDatabase();
  res.json({ success: true, data: { updated } });
});

// 世界书保存（新建/更新，同步写入扩展元数据）
router.post('/ai-chat/api/world-book', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatOpLimiter, (req, res) => {
  const db = req.db;
  const conv = aiChatService.getOwnConversation(db, req.session.user, parseInt(req.body.conversation_id, 10));
  if (!conv) return res.status(404).json({ error: '会话不存在' });

  const id = parseInt(req.body.id, 10) || 0;
  const key = String(req.body.key || '').trim().slice(0, 500);
  const content = String(req.body.content || '').trim().slice(0, 20000);
  const position = WORLD_BOOK_POSITIONS.indexOf(req.body.position) !== -1 ? req.body.position : 'before_char';
  const sortOrder = parseInt(req.body.sort_order, 10) || 0;
  const enabled = req.body.enabled === false || req.body.enabled === 0 ? 0 : 1;
  const constant = req.body.constant === true || req.body.constant === 1 || req.body.constant === '1' ? 1 : 0;
  const secondaryKeys = String(req.body.secondary_keys || '').trim().slice(0, 500);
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
    upsertWorldBookExt(db, targetEntryId, req.body);
    upsertWorldBookRules(db, targetEntryId, req.body);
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
  const entries = Array.isArray(req.body.entries) ? req.body.entries.slice(0, 2000) : [];
  if (!entries.length) return res.status(400).json({ error: '没有可导入的条目' });
  const existing = new Set(queryAll(db, 'SELECT key FROM ai_world_book WHERE conversation_id = ?', [conv.id]).map(r => String(r.key).trim().toLowerCase()));
  let imported = 0;
  let skipped = 0;
  db.run('BEGIN');
  try {
    entries.forEach((e, i) => {
      if (!e || typeof e !== 'object') { skipped++; return; }
      const key = String(e.key || '').trim().slice(0, 500);
      const content = String(e.content || '').trim().slice(0, 20000);
      if (!content || (key && existing.has(key.toLowerCase()))) { skipped++; return; }
      const position = WORLD_BOOK_POSITIONS.indexOf(e.position) !== -1 ? e.position : 'before_char';
      const enabled = e.enabled === 0 || e.enabled === false ? 0 : 1;
      const constant = e.constant === 1 || e.constant === true || e.constant === '1' ? 1 : 0;
      const sortOrder = parseInt(e.sort_order, 10) || i;
      const secondaryKeys = String(e.secondary_keys || '').trim().slice(0, 500);
      const selective = e.selective === 1 || e.selective === true || e.selective === '1' ? 1 : 0;
      const probability = parseIntSafe(e.probability, 100, 0, 100);
      const depth = parseIntSafe(e.depth, 4, 0, 200);
      db.run(`INSERT INTO ai_world_book (conversation_id, key, content, position, sort_order, enabled, constant,
          secondary_keys, selective, probability, depth) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [conv.id, key, content, position, sortOrder, enabled, constant, secondaryKeys, selective, probability, depth]);
      const inserted = queryOne(db, 'SELECT id FROM ai_world_book WHERE id = last_insert_rowid()');
      if (inserted && inserted.id) {
        upsertWorldBookExt(db, inserted.id, e);
        upsertWorldBookRules(db, inserted.id, e);
      }
      if (key) existing.add(key.toLowerCase());
      imported++;
    });
    db.run('COMMIT');
  } catch (txErr) {
    try { db.run('ROLLBACK'); } catch (rbErr) { /* ignore */ }
    return res.status(500).json({ error: '世界书批量导入失败：' + txErr.message });
  }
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


module.exports = router;
