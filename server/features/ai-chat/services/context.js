/**
 * AI 聊天上下文组装管线（按模型/预设动态上下文 + RP-Hub 对标世界书引擎）：
 * system（世界书 system_top → global_note → 角色卡/提示词模板 → 预设积木 → 会话 prompt → 群聊框架 → 记忆 → RAG）
 * → 对话历史（含修复后的 in_chat @Depth 精准注入、user_top 最新用户消息前、assistant_top 最新 AI 消息前）
 * → 全局 token 预算裁剪（按模型硬上限安全封顶）→ prompt 正则 → prefill
 */
const { queryAll, queryOne } = require('../../../core/db/database');
const { getSettings } = require('../../../core/utils/settings');
const { estimateTokens } = require('./utils');
const { boundedSet } = require('../../../core/utils/common');
const { buildMemoryBlock, memorySettings, getRounds, getRoundSummaryMap, recallRounds, buildRecallBlock } = require('./memory');
const { searchRag, buildRagBlock } = require('./rag');
const { getEffectiveRegexScripts, applyPromptRegex } = require('./regex');
const { getConvRpRules, buildRpRulesPrompt } = require('./role-media');
const { expandMacros } = require('./macros');
const { parseWorldBook } = require('./characters');
const { resolveContextProfile } = require('./context-profile');
const { getConvVars, setConvVar } = require('./variables');
const { cosineSimilarity } = require('./utils');
const {
  resolvePersona,
  getConvRpConfig,
  getHiddenMessageSet,
  getWorldBookTimingMap,
  getWorldBookStateMap,
  recordWorldBookTriggers,
  DEFAULT_HUD_INSTRUCTION
} = require('./rp');
const worldBookAuto = require('./world-book');
const { getConvAdvancedConfig } = require('./advanced-config');
const { buildUiTemplateSystemInstruction } = require('./ui-templates');
const { getBranchDwLoreEntries } = require('./dw-lore');
const { buildAutoIllustInstruction } = require('./auto-illust');

const HISTORY_TOKEN_WINDOW = 3000;
const WORLD_SCAN_DEPTH = 6;
const GROUP_CARD_BUDGET = 10500;
const MSG_TOKEN_LIMIT = 500;
const WORLD_BOOK_CONTENT_LIMIT = 2000;
const WORLD_POSITIONS = ['system_top', 'global_note', 'before_char', 'after_char', 'user_top', 'assistant_top', 'in_chat'];
const TOKEN_MODES = ['economy', 'balanced', 'full'];

const ensuredWbTables = new WeakSet();
function ensureWorldBookExtTables(db) {
  if (!db || ensuredWbTables.has(db)) return;
  try {
    db.run(`CREATE TABLE IF NOT EXISTS ai_world_book_ext (
      entry_id INTEGER PRIMARY KEY,
      name TEXT DEFAULT '',
      use_regex INTEGER DEFAULT 0,
      scan_depth INTEGER,
      use_probability INTEGER DEFAULT 1,
      inject_role TEXT DEFAULT '',
      entry_uid TEXT DEFAULT '',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (entry_id) REFERENCES ai_world_book(id) ON DELETE CASCADE
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS ai_conv_wb_overrides (
      conversation_id INTEGER NOT NULL,
      role_id INTEGER NOT NULL,
      entry_uid TEXT NOT NULL,
      enabled INTEGER DEFAULT 1,
      position TEXT DEFAULT '',
      depth INTEGER,
      sort_order INTEGER,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (conversation_id, role_id, entry_uid),
      FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS ai_world_book_rules (
      entry_id INTEGER PRIMARY KEY,
      inclusion_group TEXT DEFAULT '',
      group_weight INTEGER DEFAULT 100,
      group_override INTEGER DEFAULT 0,
      selective_logic INTEGER DEFAULT 0,
      case_sensitive INTEGER DEFAULT 0,
      match_whole_words INTEGER DEFAULT 0,
      prevent_recursion INTEGER DEFAULT 0,
      delay_until_recursion INTEGER DEFAULT 0,
      min_activations INTEGER DEFAULT 0,
      vectorized INTEGER DEFAULT 0,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (entry_id) REFERENCES ai_world_book(id) ON DELETE CASCADE
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS ai_world_book_vectors (
      entry_id INTEGER PRIMARY KEY,
      emb_model TEXT DEFAULT '',
      embedding_json TEXT DEFAULT '[]',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (entry_id) REFERENCES ai_world_book(id) ON DELETE CASCADE
    )`);
  } catch (e) { /* 忽略并发建表 */ }
  ensuredWbTables.add(db);
}

function normalizeTokenMode(mode, fallback = 'balanced') {
  const m = String(mode || '').trim().toLowerCase();
  if (TOKEN_MODES.indexOf(m) !== -1) return m;
  const f = String(fallback || 'balanced').trim().toLowerCase();
  return TOKEN_MODES.indexOf(f) !== -1 ? f : 'balanced';
}

/**
 * 计算指定 Token 省流模式对应的预算策略（保留兼容导出）
 */
function getTokenModeConfig(mode, settings) {
  const s = settings || {};
  const resolved = normalizeTokenMode(mode, s.ai_default_token_mode || 'balanced');
  const baseContextSize = Math.max(2000, parseInt(s.ai_context_size, 10) || 16000);
  const baseHistoryWindow = Math.max(500, parseInt(s.ai_history_window, 10) || HISTORY_TOKEN_WINDOW);
  if (resolved === 'economy') {
    return {
      mode: 'economy',
      contextSize: Math.max(2000, Math.floor(baseContextSize * 0.6)),
      historyWindow: Math.min(baseHistoryWindow, 1500),
      msgTokenLimit: 260,
      worldBudgetMultiplier: 0.5,
      maxOutputTokens: 1024,
      allowAutoContinue: false
    };
  }
  if (resolved === 'full') {
    return {
      mode: 'full',
      contextSize: baseContextSize,
      historyWindow: Math.min(Math.round(baseHistoryWindow * 1.5), baseContextSize),
      msgTokenLimit: 900,
      worldBudgetMultiplier: 1,
      maxOutputTokens: null,
      allowAutoContinue: true
    };
  }
  return {
    mode: 'balanced',
    contextSize: baseContextSize,
    historyWindow: baseHistoryWindow,
    msgTokenLimit: MSG_TOKEN_LIMIT,
    worldBudgetMultiplier: 1,
    maxOutputTokens: null,
    allowAutoContinue: true
  };
}

function stripThinkBlocks(text) {
  const s = String(text == null ? '' : text);
  if (!/<(?:think|thinking|cot)\b/i.test(s)) return s;
  return s
    .replace(/<(think|thinking|cot)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(think|thinking|cot)\b[^>]*>[\s\S]*$/i, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 历史消息进入上下文前的深度噪声清洗（对标 RP-Hub cleanSourceContent）：
 *  1. 剥离 <think> / <thinking> / <cot> 思考块（含未闭合尾块）
 *  2. 剥离旧楼层残余的 [M12] 记忆引用标记（除非显式保留 keepMemoryCitations）
 *  3. 剥离残留的 <ui_template_updates> / <ui_state> / <ui_template_state_context> 隐藏状态块
 */
function cleanHistoryMessageForContext(content, opts = {}) {
  let text = stripThinkBlocks(content);
  if (opts.keepMemoryCitations !== true && /\[M\d{1,6}\]/.test(text)) {
    text = text.replace(/\[M\d{1,6}\]/g, '');
  }
  if (opts.stripUiBlocks !== false && /<ui_(?:template_updates|state|template_state_context)\b/i.test(text)) {
    text = text
      .replace(/<ui_(?:template_updates|state|template_state_context)\b[^>]*>[\s\S]*?(?:<\/ui_(?:template_updates|state|template_state_context)\s*>|$)/gi, '');
  }
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 压缩单条消息：先深度清洗历史噪声；maxTokens === 0 表示不截断
 */
function compressMessage(content, maxTokens = MSG_TOKEN_LIMIT, opts = {}) {
  const text = cleanHistoryMessageForContext(content, opts);
  if (maxTokens === 0) return text;
  const limit = Math.max(80, parseInt(maxTokens, 10) || MSG_TOKEN_LIMIT);
  const tokens = estimateTokens(text);
  if (tokens <= limit) return text;
  const maxChars = Math.floor(limit * 2.5);
  return text.slice(0, maxChars) + '\n\n[... 消息已截断，原文 ' + tokens + ' tokens]';
}

/**
 * 压缩世界书条目：去重 + 按动态上限截断超长内容
 */
function compressWorldBookEntries(entries, contentLimit = WORLD_BOOK_CONTENT_LIMIT) {
  const limit = Math.max(200, parseInt(contentLimit, 10) || WORLD_BOOK_CONTENT_LIMIT);
  const seen = new Set();
  const out = [];
  (entries || []).forEach(raw => {
    if (!raw) return;
    const content = String(raw.content || '').trim();
    if (!content) return;
    const key = (raw.key || '').trim().toLowerCase();
    const dedupKey = raw.entry_uid
      ? (`uid:${raw.entry_uid}`)
      : (key + '|' + content.slice(0, 100));
    const fallbackDedup = key + '|' + content.slice(0, 100);
    if (seen.has(dedupKey) || seen.has(fallbackDedup)) return;
    seen.add(dedupKey);
    seen.add(fallbackDedup);
    const e = Object.assign({}, raw);
    if (content.length > limit) {
      e.content = content.slice(0, limit) + '\n[... 已截断]';
    } else {
      e.content = content;
    }
    out.push(e);
  });
  return out;
}

function getRole(db, roleId) {
  if (!roleId) return null;
  return queryOne(db, 'SELECT * FROM ai_roles WHERE id = ?', [roleId]);
}

function getGroupMembers(db, conv) {
  let ids = [];
  try { ids = JSON.parse(conv.group_members || '[]'); } catch (e) { ids = []; }
  if (!Array.isArray(ids)) return [];
  return ids.map(id => getRole(db, parseInt(id, 10))).filter(Boolean);
}

/**
 * 读取会话自定义世界书（LEFT JOIN 扩展表）
 */
function getWorldBook(db, convId, opts = {}) {
  ensureWorldBookExtTables(db);
  const onlyEnabled = opts.includeDisabled ? '' : 'AND w.enabled = 1';
  const rows = queryAll(db, `
    SELECT w.*,
           e.name AS ext_name,
           e.use_regex AS ext_use_regex,
           e.scan_depth AS ext_scan_depth,
           e.use_probability AS ext_use_probability,
           e.inject_role AS ext_inject_role,
           e.entry_uid AS ext_entry_uid,
           r.inclusion_group AS rule_inclusion_group,
           r.group_weight AS rule_group_weight,
           r.group_override AS rule_group_override,
           r.selective_logic AS rule_selective_logic,
           r.case_sensitive AS rule_case_sensitive,
           r.match_whole_words AS rule_match_whole_words,
           r.prevent_recursion AS rule_prevent_recursion,
           r.delay_until_recursion AS rule_delay_until_recursion,
           r.min_activations AS rule_min_activations,
           r.vectorized AS rule_vectorized
    FROM ai_world_book w
    LEFT JOIN ai_world_book_ext e ON e.entry_id = w.id
    LEFT JOIN ai_world_book_rules r ON r.entry_id = w.id
    WHERE w.conversation_id = ? ${onlyEnabled}
    ORDER BY w.sort_order ASC, w.id ASC
  `, [convId]);
  return rows.map(r => Object.assign({}, r, {
    name: r.ext_name || '',
    use_regex: r.ext_use_regex ? 1 : 0,
    scan_depth: r.ext_scan_depth != null ? r.ext_scan_depth : null,
    use_probability: r.ext_use_probability === 0 ? 0 : 1,
    inject_role: r.ext_inject_role || '',
    entry_uid: r.ext_entry_uid || '',
    inclusion_group: r.rule_inclusion_group || '',
    group_weight: r.rule_group_weight != null ? r.rule_group_weight : 100,
    group_override: r.rule_group_override ? 1 : 0,
    selective_logic: r.rule_selective_logic != null ? r.rule_selective_logic : 0,
    case_sensitive: r.rule_case_sensitive ? 1 : 0,
    match_whole_words: r.rule_match_whole_words ? 1 : 0,
    prevent_recursion: r.rule_prevent_recursion ? 1 : 0,
    delay_until_recursion: r.rule_delay_until_recursion ? 1 : 0,
    min_activations: r.rule_min_activations || 0,
    vectorized: r.rule_vectorized ? 1 : 0,
    source: 'conversation'
  }));
}

function getRoleWbOverrideMap(db, convId, roleId) {
  const map = new Map();
  if (!db || !convId || !roleId) return map;
  ensureWorldBookExtTables(db);
  const rows = queryAll(db, 'SELECT * FROM ai_conv_wb_overrides WHERE conversation_id = ? AND role_id = ?', [convId, roleId]);
  rows.forEach(r => map.set(r.entry_uid, r));
  return map;
}

/**
 * 读取角色卡实时世界书条目（叠加会话级覆盖表）
 */
function getRoleLiveWorldBookEntries(db, conv, role, opts = {}) {
  if (!role || !role.world_book) return [];
  const book = parseWorldBook(role);
  if (!book || !Array.isArray(book.entries) || !book.entries.length) return [];
  const overrideMap = getRoleWbOverrideMap(db, conv ? conv.id : 0, role.id);
  const out = [];
  book.entries.forEach((e, idx) => {
    const uid = e.uid || (`wb_${idx}`);
    const ov = overrideMap.get(uid);
    const enabled = ov && ov.enabled != null ? (ov.enabled ? 1 : 0) : (e.enabled ? 1 : 0);
    if (!opts.includeDisabled && !enabled) return;
    const position = (ov && ov.position && WORLD_POSITIONS.includes(ov.position)) ? ov.position : e.position;
    const depth = (ov && ov.depth != null) ? ov.depth : e.depth;
    const sortOrder = (ov && ov.sort_order != null) ? ov.sort_order : (e.sort_order != null ? e.sort_order : idx);
    out.push({
      id: `role:${role.id}:${uid}`,
      entry_uid: uid,
      role_id: role.id,
      name: e.name || '',
      key: e.key || '',
      secondary_keys: e.secondary_keys || '',
      content: e.content || '',
      constant: e.constant ? 1 : 0,
      selective: e.selective ? 1 : 0,
      position: WORLD_POSITIONS.includes(position) ? position : 'before_char',
      depth: depth != null ? depth : 4,
      probability: e.probability != null ? e.probability : 100,
      use_probability: e.use_probability === 0 ? 0 : 1,
      use_regex: e.use_regex ? 1 : 0,
      scan_depth: e.scan_depth != null ? e.scan_depth : (book.scan_depth > 0 ? book.scan_depth : null),
      inject_role: e.inject_role || '',
      sort_order: sortOrder,
      enabled,
      has_override: Boolean(ov),
      source: 'role'
    });
  });
  return out;
}

/**
 * 三层世界书合并：会话自定义条目（优先） + 角色卡实时条目（自动按 uid/key+content 去重）
 */
function loadMergedWorldBook(db, conv, role, worldContentLimit, opts = {}) {
  const convEntries = getWorldBook(db, conv.id, { includeDisabled: opts.includeDisabled });
  const roleEntries = role ? getRoleLiveWorldBookEntries(db, conv, role, { includeDisabled: opts.includeDisabled }) : [];
  const combined = convEntries.concat(roleEntries);
  const filtered = opts.includeDisabled ? combined : combined.filter(e => e.enabled !== 0);
  return {
    entries: compressWorldBookEntries(filtered, worldContentLimit || WORLD_BOOK_CONTENT_LIMIT),
    convCount: convEntries.length,
    roleCount: roleEntries.length
  };
}

const splitKeys = worldBookAuto.splitKeys;

function worldBookConfig(settings) {
  const s = settings || {};
  const contextSize = Math.max(2000, parseInt(s.ai_context_size, 10) || 16000);
  const worldBudgetPct = Math.max(0, Math.min(100, parseInt(s.ai_world_budget_percent, 10) || 25));
  const autoOn = String(s.ai_world_auto_enhance ?? '1') !== '0';
  return {
    contextSize,
    scanDepth: Math.max(1, parseInt(s.ai_world_scan_depth, 10) || WORLD_SCAN_DEPTH),
    maxDepth: Math.max(0, parseInt(s.ai_world_max_depth, 10) || 0),
    recursion: String(s.ai_world_recursion ?? '1') !== '0',
    recursionSteps: parseInt(s.ai_world_recursion_steps, 10) || 4,
    budgetTokens: Math.floor(contextSize * worldBudgetPct / 100),
    autoEnhance: autoOn,
    autoSecondary: autoOn && String(s.ai_world_auto_secondary ?? '1') !== '0',
    autoConstant: autoOn && String(s.ai_world_auto_constant ?? '1') !== '0'
  };
}

/**
 * 取会话合并世界书（会话自定义 + 角色卡实时）→ 压缩去重 → 智能防误触发自动增强
 */
function prepareWorldBook(db, conv, settings, opts = {}) {
  const cfg = worldBookConfig(settings || getSettings(db));
  if (opts.profile) {
    cfg.contextSize = opts.profile.contextSize;
    cfg.budgetTokens = opts.profile.worldBudgetTokens;
    cfg.scanDepth = opts.profile.worldScanDepth || cfg.scanDepth;
    if (opts.profile.worldMaxDepth > 0) cfg.maxDepth = opts.profile.worldMaxDepth;
  }
  const role = opts.role !== undefined ? opts.role : (conv.role_id ? getRole(db, conv.role_id) : null);
  const contentLimit = (opts.profile && opts.profile.worldContentLimit) || WORLD_BOOK_CONTENT_LIMIT;
  const merged = loadMergedWorldBook(db, conv, role, contentLimit);
  if (!cfg.autoEnhance || (!cfg.autoSecondary && !cfg.autoConstant)) {
    return {
      entries: merged.entries,
      cfg,
      autoConstantCount: 0,
      autoSecondaryCount: 0,
      guardedLargeBook: false,
      convCount: merged.convCount,
      roleCount: merged.roleCount
    };
  }
  const enhanced = worldBookAuto.enhanceEntries(merged.entries, {
    autoSecondary: cfg.autoSecondary,
    autoConstant: cfg.autoConstant
  });
  return {
    entries: enhanced.entries,
    cfg,
    autoConstantCount: enhanced.autoConstantCount,
    autoSecondaryCount: enhanced.autoSecondaryCount,
    guardedLargeBook: Boolean(enhanced.guardedLargeBook),
    convCount: merged.convCount,
    roleCount: merged.roleCount
  };
}

/**
 * 对标 RP-Hub 的两阶段世界书扫描引擎：
 *  - 阶段 A：全量候选匹配（条目级 scan_depth + maxDepth + 缓存 scanTexts + use_regex + use_probability + Sticky/Cooldown/Delay + 递归）
 *  - 阶段 B：优先级预算分配（Sticky/Constant 优先 → 最新命中楼层降序 → sort_order 降序）
 *  - 阶段 C：按 7 位置分组，每组内按 sort_order ASC 排序
 */
function scanWorldBook(entries, userMsg, recentMsgs, cfg = {}) {
  const list = Array.isArray(entries)
    ? entries.filter(e => e && e.enabled !== 0).map((e, idx) => (e.id != null ? e : Object.assign({}, e, { id: e.entry_uid || e.uid || ('wb_idx_' + idx) })))
    : [];
  const defaultScanDepth = Math.max(0, parseInt(cfg.scanDepth, 10) || WORLD_SCAN_DEPTH);
  const maxScanDepth = Math.max(0, parseInt(cfg.maxDepth, 10) || 0);
  const recursion = cfg.recursion !== false;
  const maxSteps = Math.max(1, Math.min(parseInt(cfg.recursionSteps, 10) || 4, 10));
  const budget = Math.max(0, parseInt(cfg.budgetTokens, 10) || 0);
  const wantDetails = cfg.details === true;
  const currentTurn = typeof cfg.currentTurn === 'number' ? cfg.currentTurn : null;
  const timingMap = cfg.timingMap instanceof Map ? cfg.timingMap : null;
  const stateMap = cfg.stateMap instanceof Map ? cfg.stateMap : null;

  // 构建有序扫描消息列表（包含真实楼层号；当前 userMsg 作为最新楼）
  const scanMessages = [];
  (recentMsgs || []).forEach((m, idx) => {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) return;
    scanMessages.push({
      floor: Number.isFinite(m._floor) ? m._floor : (idx + 1),
      text: String(m.content || '')
    });
  });
  const baseFloor = scanMessages.length ? scanMessages[scanMessages.length - 1].floor + 1 : 1;
  if (String(userMsg || '').trim()) {
    scanMessages.push({ floor: baseFloor, text: String(userMsg || '') });
  }

  // 按深度惰性缓存拼接文本与小写文本
  const scanTextCache = new Map();
  let recursiveExtraText = '';
  let recursiveExtraLower = '';
  const getScanBuffer = (depth) => {
    const d = depth <= 0 ? 0 : Math.min(depth, scanMessages.length);
    if (!scanTextCache.has(d)) {
      const slice = d > 0 ? scanMessages.slice(-d) : [];
      const raw = slice.map(x => x.text).join('\n');
      scanTextCache.set(d, { raw, lower: raw.toLowerCase(), msgs: slice });
    }
    const base = scanTextCache.get(d);
    if (!recursiveExtraText) return base;
    return {
      raw: base.raw + '\n' + recursiveExtraText,
      lower: base.lower + '\n' + recursiveExtraLower,
      msgs: base.msgs
    };
  };

  const probRoll = new Map();
  const candidates = new Map(); // entry.id -> { entry, isConstant, isSticky, reason, matchedKeys, matchedFloors, latestFloor, step }
  const info = new Map();
  const newlyMatchedIds = new Set();

  const setInfo = (e, activated, reason, matched, floors, step) => {
    if (!wantDetails) return;
    info.set(e.id, {
      id: e.id,
      entry_uid: e.entry_uid || '',
      name: e.name || e.comment || '',
      key: String(e.key || ''),
      position: WORLD_POSITIONS.indexOf(e.position) !== -1 ? e.position : 'before_char',
      depth: e.depth != null ? e.depth : 4,
      sort_order: e.sort_order || 0,
      source: e.source || 'conversation',
      constant: Boolean(e.constant),
      selective: Boolean(e.selective),
      use_regex: Boolean(e.use_regex),
      scan_depth: e.scan_depth != null ? e.scan_depth : null,
      activated,
      reason,
      matchedKeys: matched || [],
      matchedFloors: floors ? Array.from(floors).sort((a, b) => a - b) : [],
      secondaryKeys: splitKeys(e.secondary_keys),
      auto: e._auto || null,
      step: step == null ? null : step
    });
  };

  const passesProb = (e) => {
    if (e.use_probability === 0 || e.use_probability === false) return true;
    const prob = e.probability == null ? 100 : Math.max(0, Math.min(100, parseInt(e.probability, 10) || 0));
    if (prob >= 100) return true;
    if (!probRoll.has(e.id)) probRoll.set(e.id, prob > 0 && Math.random() * 100 < prob);
    return probRoll.get(e.id);
  };

  const findFloorsForKey = (entry, key, msgs) => {
    const floors = new Set();
    msgs.forEach(msg => {
      if (worldBookAuto.entryKeyMatchesText(entry, key, msg.text, msg.text.toLowerCase())) {
        floors.add(msg.floor);
      }
    });
    return floors;
  };

  const tryMatch = (e, step) => {
    if (candidates.has(e.id)) return null;
    const timing = timingMap ? timingMap.get(e.id) : null;
    const lastTurn = stateMap && stateMap.has(e.id) ? stateMap.get(e.id) : -999;

    if (timing && timing.exclude_recursion && step > 0) return null;
    if (timing && timing.delay > 0 && currentTurn != null && currentTurn < timing.delay) {
      setInfo(e, false, '延迟触发（第 ' + timing.delay + ' 轮后生效）', [], null, step);
      return null;
    }
    const turnsSince = (currentTurn != null && lastTurn >= 0) ? (currentTurn - lastTurn) : -1;
    const isSticky = Boolean(timing && timing.sticky > 0 && turnsSince > 0 && turnsSince <= timing.sticky);
    const isCooldown = Boolean(!isSticky && timing && timing.cooldown > 0 && turnsSince > 0 && turnsSince <= timing.cooldown);
    if (isCooldown) {
      setInfo(e, false, '冷却中（还需 ' + (timing.cooldown - turnsSince + 1) + ' 轮）', [], null, step);
      return null;
    }

    if (isSticky) {
      return { entry: e, isConstant: false, isSticky: true, reason: 'Sticky 持续中', matchedKeys: ['Sticky'], matchedFloors: new Set(), latestFloor: baseFloor, step };
    }
    if (e.constant) {
      return { entry: e, isConstant: true, isSticky: false, reason: '常驻注入', matchedKeys: ['常驻'], matchedFloors: new Set(), latestFloor: Infinity, step };
    }
    // 递归精细控制：delay_until_recursion 仅允许递归步（step > 0）激活
    if (e.delay_until_recursion && step === 0) {
      setInfo(e, false, '仅允许递归触发（首轮跳过）', [], null, step);
      return null;
    }

    const keys = splitKeys(e.key);
    const sec = splitKeys(e.secondary_keys);
    // 向量化条目并列检索（P2-5）
    const vectorMap = cfg.vectorMap instanceof Map ? cfg.vectorMap : null;
    const vecMinScore = Number.isFinite(cfg.vectorMinScore) ? cfg.vectorMinScore : 0.55;
    if (e.vectorized && cfg.queryEmbedding && vectorMap && vectorMap.has(e.id)) {
      const sim = cosineSimilarity(cfg.queryEmbedding, vectorMap.get(e.id));
      if (sim >= vecMinScore) {
        newlyMatchedIds.add(e.id);
        return {
          entry: e, isConstant: false, isSticky: false,
          reason: `向量命中（相似度 ${sim.toFixed(2)}）`,
          matchedKeys: [`vec:${sim.toFixed(2)}`],
          matchedFloors: new Set([baseFloor]),
          latestFloor: baseFloor,
          step
        };
      }
    }

    if (!keys.length) {
      return { entry: e, isConstant: true, isSticky: false, reason: '无触发词（视为常驻）', matchedKeys: ['常驻'], matchedFloors: new Set(), latestFloor: Infinity, step };
    }

    const rawDepth = e.scan_depth != null && e.scan_depth !== '' ? Math.max(0, parseInt(e.scan_depth, 10) || 0) : defaultScanDepth;
    const boostedDepth = cfg._boostDepth ? Math.max(rawDepth, cfg._boostDepth) : rawDepth;
    const effectiveDepth = maxScanDepth > 0 ? Math.min(boostedDepth, maxScanDepth) : boostedDepth;
    if (effectiveDepth === 0 && !recursiveExtraText) {
      setInfo(e, false, '扫描深度为 0', [], null, step);
      return null;
    }

    const buf = getScanBuffer(effectiveDepth);
    const primaryHits = keys.filter(k => worldBookAuto.entryKeyMatchesText(e, k, buf.raw, buf.lower));
    const secondaryHits = sec.filter(k => worldBookAuto.entryKeyMatchesText(e, k, buf.raw, buf.lower));

    let reason = '';
    let matched = [];
    if (e.selective && sec.length) {
      // ST 4 种选择性逻辑：0=AND_ANY, 1=NOT_ALL, 2=NOT_ANY, 3=AND_ALL
      const logic = parseInt(e.selective_logic, 10) || 0;
      if (!primaryHits.length) { setInfo(e, false, '主触发词未命中', [], null, step); return null; }
      if (logic === 0 && !secondaryHits.length) { setInfo(e, false, '二级键未命中（AND ANY）', primaryHits, null, step); return null; }
      if (logic === 3 && secondaryHits.length < sec.length) { setInfo(e, false, '二级键未全部命中（AND ALL）', primaryHits, null, step); return null; }
      if (logic === 2 && secondaryHits.length > 0) { setInfo(e, false, '命中排除二级键（NOT ANY）', secondaryHits, null, step); return null; }
      if (logic === 1 && secondaryHits.length >= sec.length) { setInfo(e, false, '二级键全部命中触发排除（NOT ALL）', secondaryHits, null, step); return null; }
      const logicLabel = ['AND ANY', 'NOT ALL', 'NOT ANY', 'AND ALL'][logic] || 'AND ANY';
      reason = `主键 + 二级键（${logicLabel}）`;
      matched = primaryHits.concat(secondaryHits);
    } else if (e.selective) {
      if (!primaryHits.length) { setInfo(e, false, '主触发词未命中', [], null, step); return null; }
      reason = e.use_regex ? '正则触发词命中' : '主触发词命中';
      matched = primaryHits;
    } else {
      if (!primaryHits.length && !secondaryHits.length) { setInfo(e, false, '触发词未命中', [], null, step); return null; }
      reason = primaryHits.length ? (e.use_regex ? '正则触发词命中' : '主触发词命中') : '二级触发词命中';
      matched = primaryHits.length ? primaryHits : secondaryHits;
    }

    if (!passesProb(e)) {
      const prob = e.probability == null ? 100 : Math.max(0, Math.min(100, parseInt(e.probability, 10) || 0));
      setInfo(e, false, '概率未通过（' + prob + '%）', matched, null, step);
      return null;
    }

    const floors = new Set();
    matched.forEach(k => {
      findFloorsForKey(e, k, buf.msgs).forEach(f => floors.add(f));
    });
    const latestFloor = floors.size ? Math.max(...floors) : (step > 0 ? baseFloor - 0.5 : 0);
    newlyMatchedIds.add(e.id);
    return { entry: e, isConstant: false, isSticky: false, reason, matchedKeys: Array.from(new Set(matched)), matchedFloors: floors, latestFloor, step };
  };

  // 阶段 A：首轮 + 递归全量候选匹配（遵循 prevent_recursion）
  for (let step = 0; step < maxSteps; step++) {
    const roundHits = [];
    list.forEach(e => {
      const hit = tryMatch(e, step);
      if (hit) {
        candidates.set(e.id, hit);
        roundHits.push(hit);
      }
    });
    if (!roundHits.length || !recursion) break;
    const chunk = roundHits
      .filter(h => !h.entry.prevent_recursion)
      .map(h => String(h.entry.content || ''))
      .join('\n');
    if (!chunk) break;
    recursiveExtraText += (recursiveExtraText ? '\n' : '') + chunk;
    recursiveExtraLower = recursiveExtraText.toLowerCase();
  }

  // 最小激活数 min_activations：若任一条目要求且当前候选不足，扩大扫描深度重试一轮
  const maxMinAct = list.reduce((m, e) => Math.max(m, parseInt(e.min_activations, 10) || 0), 0);
  if (maxMinAct > 0 && candidates.size < maxMinAct && !cfg._boostDepth) {
    const boostCap = maxScanDepth > 0 ? maxScanDepth : Math.max(scanMessages.length, defaultScanDepth * 2);
    if (boostCap > defaultScanDepth) {
      cfg._boostDepth = boostCap;
      list.forEach(e => {
        if (!candidates.has(e.id)) {
          const hit = tryMatch(e, 0);
          if (hit) candidates.set(e.id, hit);
        }
      });
      delete cfg._boostDepth;
    }
  }

  // 包含组竞争（Inclusion Group）：同组只保留 1 条胜出（group_override 优先 sort_order，否则按 group_weight 加权）
  const groupBuckets = new Map();
  candidates.forEach(c => {
    const grp = String(c.entry.inclusion_group || '').trim();
    if (!grp) return;
    if (!groupBuckets.has(grp)) groupBuckets.set(grp, []);
    groupBuckets.get(grp).push(c);
  });
  groupBuckets.forEach((members, grpName) => {
    if (members.length <= 1) return;
    const overrides = members.filter(m => m.entry.group_override);
    let winner;
    if (overrides.length) {
      overrides.sort((a, b) => (b.entry.sort_order || 0) - (a.entry.sort_order || 0));
      winner = overrides[0];
    } else if (typeof cfg.groupPicker === 'function') {
      winner = cfg.groupPicker(members, grpName) || members[0];
    } else {
      const totalW = members.reduce((s, m) => s + Math.max(1, parseInt(m.entry.group_weight, 10) || 100), 0);
      let roll = Math.random() * totalW;
      winner = members[members.length - 1];
      for (const m of members) {
        roll -= Math.max(1, parseInt(m.entry.group_weight, 10) || 100);
        if (roll <= 0) { winner = m; break; }
      }
    }
    members.forEach(m => {
      if (m !== winner) {
        candidates.delete(m.entry.id);
        setInfo(m.entry, false, `包含组「${grpName}」竞争落选`, m.matchedKeys, m.matchedFloors, m.step);
      }
    });
  });

  // 阶段 B：优先级预算裁剪（Sticky/Constant 优先 → 最新命中楼层降序 → sort_order 降序）
  const orderedCandidates = Array.from(candidates.values()).sort((a, b) => {
    const pa = (a.isSticky || a.isConstant) ? 1 : 0;
    const pb = (b.isSticky || b.isConstant) ? 1 : 0;
    if (pa !== pb) return pb - pa;
    if (a.latestFloor !== b.latestFloor) return b.latestFloor - a.latestFloor;
    return (b.entry.sort_order || 0) - (a.entry.sort_order || 0);
  });

  const byPosition = {};
  const activatedIds = new Set();
  const triggerMeta = new Map();
  let budgetUsed = 0;

  orderedCandidates.forEach(c => {
    const e = c.entry;
    const tokens = estimateTokens(String(e.content || ''));
    if (budget > 0 && budgetUsed + tokens > budget) {
      setInfo(e, false, 'token 预算不足（已按优先级让位）', c.matchedKeys, c.matchedFloors, c.step);
      return;
    }
    budgetUsed += tokens;
    activatedIds.add(e.id);
    const meta = {
      name: e.name || e.comment || e.key || '未命名条目',
      matchedKeys: c.matchedKeys,
      matchedFloors: Array.from(c.matchedFloors).sort((a, b) => a - b),
      position: WORLD_POSITIONS.indexOf(e.position) !== -1 ? e.position : 'before_char',
      depth: e.depth != null ? e.depth : 4,
      tokens
    };
    triggerMeta.set(e.id, meta);
    if (!byPosition[meta.position]) byPosition[meta.position] = [];
    byPosition[meta.position].push(e);
    setInfo(e, true, c.reason, c.matchedKeys, c.matchedFloors, c.step);
  });

  // 阶段 C：各位置内按 sort_order ASC 稳定输出
  Object.keys(byPosition).forEach(pos => {
    byPosition[pos].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0) || String(a.id).localeCompare(String(b.id)));
  });

  const out = {
    byPosition,
    activatedCount: activatedIds.size,
    budgetUsed,
    triggeredIds: Array.from(newlyMatchedIds).filter(id => activatedIds.has(id) && typeof id === 'number'),
    triggerMeta
  };
  if (wantDetails) {
    out.details = list.map(e => info.get(e.id) || {
      id: e.id, entry_uid: e.entry_uid || '', name: e.name || e.comment || '',
      key: String(e.key || ''), position: e.position, depth: e.depth != null ? e.depth : 4,
      sort_order: e.sort_order || 0, source: e.source || 'conversation',
      constant: Boolean(e.constant), selective: Boolean(e.selective), use_regex: Boolean(e.use_regex),
      scan_depth: e.scan_depth != null ? e.scan_depth : null,
      activated: false, reason: '未参与扫描', matchedKeys: [], matchedFloors: [],
      secondaryKeys: splitKeys(e.secondary_keys), auto: e._auto || null, step: null
    });
  }
  return out;
}

function formatEntryBlock(e, macro) {
  const body = macro ? macro(String(e.content || '')) : String(e.content || '');
  if (!body.trim()) return '';
  const title = String(e.name || e.comment || '').trim();
  return title ? `[${title}]\n${body}` : body;
}

function formatTriggerLabel(meta) {
  if (!meta) return '已触发';
  const keys = Array.isArray(meta.matchedKeys) ? meta.matchedKeys : [];
  if (!keys.length) return '常驻';
  const floors = Array.isArray(meta.matchedFloors) && meta.matchedFloors.length
    ? ' (' + meta.matchedFloors.map(f => 'F' + f).join(', ') + ')'
    : '';
  return keys.join(', ') + floors;
}

/**
 * 兼容旧接口：按位置过滤命中条目
 */
function matchWorldBook(entries, userMsg, recentMsgs, positions) {
  const { byPosition } = scanWorldBook(entries, userMsg, recentMsgs, { recursion: false });
  const out = [];
  (positions || []).forEach(p => { if (byPosition[p]) out.push(...byPosition[p]); });
  return out;
}

function estimateMessageTokens(content) {
  if (Array.isArray(content)) {
    return content.reduce((sum, part) => {
      if (!part) return sum;
      if (part.type === 'text') return sum + estimateTokens(part.text || '');
      if (part.type === 'image_url') return sum + 256;
      return sum;
    }, 0);
  }
  return estimateTokens(content);
}

/**
 * 安全合并相邻同角色（user/assistant）消息：
 *  - 跳过 system 与带有 _preventContextMerge / _isPrefill 标记的消息
 *  - 兼容多模态数组 content（完整保留所有 image_url part）
 *  - 合并保留 _worldInfoEntries、最小有效 _floor 与 _protected 锚点标记
 */
function mergeConsecutiveRoleMessages(messages, opts = {}) {
  const includeSystem = opts.includeSystem !== false;
  const floorMode = opts.floorMode === 'max' ? 'max' : 'min';
  const mergeContent = (a, b) => {
    const aArr = Array.isArray(a);
    const bArr = Array.isArray(b);
    if (!aArr && !bArr) {
      const sa = String(a == null ? '' : a);
      const sb = String(b == null ? '' : b);
      if (!sa) return sb;
      if (!sb) return sa;
      return sa + '\n\n' + sb;
    }
    const partsA = aArr ? a.map(p => (p && typeof p === 'object' ? Object.assign({}, p) : { type: 'text', text: String(p || '') })) : (String(a || '') ? [{ type: 'text', text: String(a) }] : []);
    const partsB = bArr ? b.map(p => (p && typeof p === 'object' ? Object.assign({}, p) : { type: 'text', text: String(p || '') })) : (String(b || '') ? [{ type: 'text', text: String(b) }] : []);
    if (partsA.length && partsB.length && partsA[partsA.length - 1].type === 'text' && partsB[0].type === 'text') {
      const prevText = String(partsA[partsA.length - 1].text || '');
      const nextText = String(partsB[0].text || '');
      partsA[partsA.length - 1].text = prevText && nextText ? (prevText + '\n\n' + nextText) : (prevText || nextText);
      return partsA.concat(partsB.slice(1));
    }
    return partsA.concat(partsB);
  };
  const out = [];
  (Array.isArray(messages) ? messages : []).forEach(raw => {
    if (!raw || typeof raw !== 'object') return;
    if (!includeSystem && raw.role === 'system') return;
    const msg = Object.assign({}, raw);
    if (Array.isArray(raw._worldInfoEntries)) msg._worldInfoEntries = raw._worldInfoEntries.slice();
    const prev = out[out.length - 1];
    const canMerge = prev &&
      prev.role === msg.role &&
      (msg.role === 'user' || msg.role === 'assistant') &&
      prev._preventContextMerge !== true &&
      msg._preventContextMerge !== true &&
      prev._isPrefill !== true &&
      msg._isPrefill !== true;
    if (canMerge) {
      prev.content = mergeContent(prev.content, msg.content);
      if (Number.isFinite(msg._floor)) {
        prev._floor = Number.isFinite(prev._floor)
          ? (floorMode === 'max' ? Math.max(prev._floor, msg._floor) : Math.min(prev._floor, msg._floor))
          : msg._floor;
      }
      if (msg._protected) prev._protected = true;
      if (prev._worldInfoEntries || msg._worldInfoEntries) {
        prev._worldInfoEntries = (prev._worldInfoEntries || []).concat(msg._worldInfoEntries || []);
      }
      return;
    }
    out.push(msg);
  });
  return out;
}

/**
 * 锚点保护的两轮预算裁剪（始终保护下标 0 的 system 消息与最后一条当前消息）：
 *  - 第 1 轮：优先从最早的非保护普通历史楼层（!m._protected）开始裁剪
 *  - 第 2 轮：若极端超限仍超过预算，再从旧到新裁剪除 0 与末尾外的其余消息
 */
function trimMessagesToBudget(messages, budgetTokens) {
  if (!budgetTokens || budgetTokens <= 0) return messages;
  let total = messages.reduce((s, m) => s + estimateMessageTokens(m.content), 0);
  if (total <= budgetTokens) return messages;
  const out = messages.slice();
  let i = 1;
  while (total > budgetTokens && i < out.length - 1) {
    if (out[i] && out[i]._protected) {
      i++;
      continue;
    }
    total -= estimateMessageTokens(out[i].content);
    out.splice(i, 1);
  }
  let j = 1;
  while (total > budgetTokens && j < out.length - 1) {
    total -= estimateMessageTokens(out[j].content);
    out.splice(j, 1);
  }
  return out;
}

function stripInternalMessageFields(messages) {
  return (messages || []).map(m => {
    const clean = Object.assign({}, m);
    delete clean._worldInfoEntries;
    delete clean._floor;
    delete clean._protected;
    delete clean._preventContextMerge;
    delete clean._isMemorySummary;
    return clean;
  });
}

/**
 * 核心上下文组装（返回完整诊断结构：messages 已清洗可直接发上游；viewerMessages 保留元数据供预览）
 */
function buildContextDetailed(db, conv, userMsg, opts = {}) {
  const {
    excludeMsgId, modelInfo, embCfg, queryEmbedding, speakerRoleId,
    noUserMsg, quotedMessage, imageDataUris, textFiles, tokenMode,
    recordTriggers, noPrefill, wantDetails
  } = opts;
  const settings = getSettings(db);
  const profile = resolveContextProfile(db, conv, modelInfo, settings, tokenMode);
  const isGroup = !!conv.is_group;
  const members = isGroup ? getGroupMembers(db, conv) : [];
  const speaker = isGroup ? (members.find(m => m.id === speakerRoleId) || members[0] || null) : null;
  const role = isGroup ? speaker : getRole(db, conv.role_id);

  const persona = resolvePersona(db, conv.user_id, conv.id);
  const rpConfig = getConvRpConfig(db, conv.id);
  const hiddenSet = getHiddenMessageSet(db, conv.id);
  const branchId = conv.current_branch_id || 0;
  const convVars = getConvVars(db, conv.id, branchId);
  const macroCtx = {
    char: role ? role.name : '',
    user: persona.name,
    persona: persona.description,
    vars: convVars,
    onVarMutate: opts.persistVars === false ? null : (k, v) => {
      try { setConvVar(db, conv.id, branchId, k, v); } catch (e) { /* ignore */ }
    }
  };
  const macro = (t) => expandMacros(t, macroCtx);

  // ---- 世界书三层合并 + <dw_lore> 分支动态世界书 + 两阶段优先级扫描 ----
  const prepared = prepareWorldBook(db, conv, settings, { profile, role });
  try {
    const dwEntries = getBranchDwLoreEntries(db, conv.id, branchId);
    if (dwEntries && dwEntries.length) {
      prepared.entries = prepared.entries.concat(dwEntries.map((de, i) => ({
        id: de.id || ('dw_' + i),
        key: de.key || (de.keys || []).join(', '),
        content: de.content || '',
        position: de.position || 'after_char',
        sort_order: 900 + i,
        order: 900 + i,
        enabled: 1,
        constant: de.constant ? 1 : 0,
        depth: 4,
        selective: 0,
        keys_secondary: '',
        comment: de.comment || de.name || '',
        scope: 'character'
      })));
    }
  } catch (e) { /* 伴生表未就绪时忽略 */ }
  const vectorMap = new Map();
  if (queryEmbedding && embCfg) {
    try {
      const vRows = queryAll(db, 'SELECT entry_id, embedding_json FROM ai_world_book_vectors WHERE emb_model = ?', [embCfg.model_key]);
      vRows.forEach(vr => {
        try {
          const emb = JSON.parse(vr.embedding_json || '[]');
          if (Array.isArray(emb) && emb.length) vectorMap.set(vr.entry_id, emb);
        } catch (e) { /* ignore */ }
      });
    } catch (e) { /* ignore */ }
  }
  const rawHistory = queryAll(db, 'SELECT * FROM ai_messages WHERE conversation_id = ? AND branch_id = ? ORDER BY id ASC',
    [conv.id, branchId]);
  const history = rawHistory.filter(m => !hiddenSet.has(m.id));
  const currentTurn = history.filter(m => m.role === 'user' && !(excludeMsgId && m.id === excludeMsgId)).length;

  // 扫描前先深度清洗历史噪声并按同角色合并连续消息，使 scanDepth 精确对应真实对话轮次
  const historyForScan = mergeConsecutiveRoleMessages(
    history
      .filter(m => !(excludeMsgId && m.id === excludeMsgId))
      .map((m, idx) => Object.assign({}, m, {
        content: cleanHistoryMessageForContext(m.content),
        _floor: idx + 1
      })),
    { includeSystem: false, floorMode: 'max' }
  );

  const timingMap = getWorldBookTimingMap(db, conv.id);
  const stateMap = getWorldBookStateMap(db, conv.id);
  const scan = scanWorldBook(prepared.entries, userMsg, historyForScan, {
    scanDepth: prepared.cfg.scanDepth,
    maxDepth: prepared.cfg.maxDepth,
    recursion: prepared.cfg.recursion,
    recursionSteps: prepared.cfg.recursionSteps,
    budgetTokens: profile.worldBudgetTokens,
    currentTurn,
    timingMap,
    stateMap,
    queryEmbedding,
    vectorMap,
    details: Boolean(wantDetails)
  });
  if (recordTriggers && scan.triggeredIds && scan.triggeredIds.length) {
    recordWorldBookTriggers(db, conv.id, scan.triggeredIds, currentTurn);
  }
  const byPos = scan.byPosition;
  const joinEntries = (pos) => (byPos[pos] || []).map(e => formatEntryBlock(e, macro)).filter(Boolean).join('\n\n');

  // ---- 记忆 / RAG ----
  const memoryEnabled = conv.memory_enabled !== 0 && String(settings.ai_memory_enabled ?? '1') !== '0';
  const memoryBlock = memoryEnabled ? (buildMemoryBlock(db, conv, queryEmbedding) || '') : '';
  const ragOn = conv.rag_enabled !== 0 && String(settings.ai_rag_enabled || '0') === '1' && embCfg && queryEmbedding;
  let ragBlock = '';
  if (ragOn) {
    const hits = searchRag(db, queryEmbedding, parseInt(settings.ai_rag_max_results, 10) || 5, parseFloat(settings.ai_rag_min_score) || 0.3);
    ragBlock = buildRagBlock(hits) || '';
  }

  // ---- 预设积木分类 ----
  const blocksByPos = { system_top: [], before_char: [], after_char: [], post_history: [] };
  (profile.presetBlocks || []).forEach(b => {
    if (blocksByPos[b.position]) blocksByPos[b.position].push(b);
  });
  const joinBlocks = (pos) => blocksByPos[pos].map(b => macro(String(b.content || ''))).filter(Boolean).join('\n\n');

  // ---- system 组装 ----
  const systemParts = [];
  const systemWiEntries = [];

  const systemTopBlock = joinEntries('system_top');
  if (systemTopBlock) {
    systemParts.push(systemTopBlock);
    systemWiEntries.push(...(byPos.system_top || []));
  }
  const globalNoteBlock = joinEntries('global_note');
  if (globalNoteBlock) {
    systemParts.push(globalNoteBlock);
    systemWiEntries.push(...(byPos.global_note || []));
  }
  const sysPresetBlock = joinBlocks('system_top');
  if (sysPresetBlock) systemParts.push(sysPresetBlock);

  const authorNote = macro(String(conv.author_note || '').trim());
  const beforeCharBlock = [joinEntries('before_char'), joinBlocks('before_char')].filter(Boolean).join('\n\n');
  const afterCharBlock = [joinEntries('after_char'), joinBlocks('after_char')].filter(Boolean).join('\n\n');
  const worldAllBlock = [beforeCharBlock, afterCharBlock].filter(Boolean).join('\n\n');

  let templateUsed = false;
  let templateRaw = '';
  if (role) {
    if (conv.prompt_template_id) {
      const tpl = queryOne(db, 'SELECT content FROM ai_prompt_templates WHERE id = ?', [conv.prompt_template_id]);
      if (tpl && tpl.content) {
        templateUsed = true;
        templateRaw = tpl.content;
        const rendered = macro(tpl.content
          .replace(/\{\{personality\}\}/gi, role.personality || '')
          .replace(/\{\{description\}\}/gi, role.description || '')
          .replace(/\{\{greeting\}\}/gi, role.greeting || '')
          .replace(/\{\{examples\}\}/gi, role.examples || '')
          .replace(/\{\{scenario\}\}/gi, role.scenario || '')
          .replace(/\{\{wiBefore\}\}/gi, beforeCharBlock)
          .replace(/\{\{wiAfter\}\}/gi, afterCharBlock)
          .replace(/\{\{worldInfo\}\}/gi, worldAllBlock)
          .replace(/\{\{memory\}\}/gi, memoryBlock)
          .replace(/\{\{rag\}\}/gi, ragBlock)
          .replace(/\{\{authorNote\}\}/gi, authorNote));
        systemParts.push(rendered);
      }
    }
    if (!templateUsed) {
      const roleParts = [];
      if (beforeCharBlock) roleParts.push(beforeCharBlock);
      if (role.system_prompt) roleParts.push(macro(role.system_prompt));
      if (role.description) roleParts.push('【角色设定】\n' + macro(role.description));
      if (role.personality) roleParts.push('【角色性格】\n' + macro(role.personality));
      if (role.scenario) roleParts.push('【当前场景】\n' + macro(role.scenario));
      if (role.examples) roleParts.push('【示例对话（仅供模仿风格，不要复述）】\n' + macro(role.examples));
      if (afterCharBlock) roleParts.push(afterCharBlock);
      if (roleParts.length) systemParts.push(roleParts.join('\n\n'));
    }
    systemWiEntries.push(...(byPos.before_char || []), ...(byPos.after_char || []));
  } else if (!templateUsed && worldAllBlock) {
    systemParts.push(worldAllBlock);
    systemWiEntries.push(...(byPos.before_char || []), ...(byPos.after_char || []));
  }
  if (conv.system_prompt) systemParts.push(macro(conv.system_prompt));

  const templateHasPersona = templateUsed && /\{\{persona\}\}/i.test(templateRaw);
  if (persona.description && !templateHasPersona) {
    systemParts.push('【玩家人设（' + persona.name + '）】\n' + macro(persona.description));
  }
  if (rpConfig.hud_enabled) {
    systemParts.push(macro(rpConfig.hud_prompt || DEFAULT_HUD_INSTRUCTION));
  }
  const rpRulesPrompt = buildRpRulesPrompt(getConvRpRules(db, conv.id), persona.name);
  if (rpRulesPrompt) systemParts.push(rpRulesPrompt);

  const advConfig = getConvAdvancedConfig(db, conv.id);
  if (advConfig.ui_template_enabled) {
    const uiInst = buildUiTemplateSystemInstruction(db, conv, conv.user_id, advConfig.ui_template_ids, {
      mode: advConfig.ui_analysis_mode || 'main',
      injectContext: advConfig.ui_inject_context !== 0
    });
    if (uiInst) systemParts.push(uiInst);
  }
  if (advConfig.auto_illust_enabled && opts.canGenerateImage !== false) {
    systemParts.push(buildAutoIllustInstruction(advConfig.auto_illust_count, advConfig.auto_illust_style));
  }
  // Phase 2 hooks: UI 模板一次性纠错提示（若存在最近未消费错误）
  if (opts.uiCorrectionPrompt) {
    systemParts.push(opts.uiCorrectionPrompt);
  }

  if (isGroup && members.length) {
    const groupLines = ['【群聊设定】这是多角色群聊。你现在扮演「' + (role ? role.name : '未知角色') + '」，只以该角色的身份回复，不要替其他角色或用户发言，回复不要带名字前缀。'];
    groupLines.push('群成员：' + members.map(m => m.name).join('、'));
    const others = members.filter(m => !role || m.id !== role.id);
    const perCard = others.length ? Math.min(1500, Math.floor(GROUP_CARD_BUDGET / others.length)) : 1500;
    others.forEach(m => {
      const core = [m.system_prompt, m.personality, m.description].filter(Boolean).join('\n');
      const scen = String(m.scenario || '').trim();
      const scenPart = scen ? '【所在场景】' + scen : '';
      const reserve = scenPart ? Math.min(300, scenPart.length) : 0;
      const coreCut = core.slice(0, Math.max(0, perCard - reserve));
      const card = macro([coreCut, scenPart.slice(0, 300)].filter(Boolean).join('\n'));
      if (card) groupLines.push('成员「' + m.name + '」的设定：\n' + card);
    });
    systemParts.push(groupLines.join('\n'));
  }

  const templateHasMemory = templateUsed && /\{\{memory\}\}/i.test(getTemplateContent(db, conv));
  if (memoryBlock && !templateHasMemory) systemParts.push(memoryBlock);
  const templateHasRag = templateUsed && /\{\{rag\}\}/i.test(getTemplateContent(db, conv));
  if (ragBlock && !templateHasRag) systemParts.push(ragBlock);

  const messages = [{
    role: 'system',
    content: systemParts.filter(Boolean).join('\n\n'),
    _worldInfoEntries: systemWiEntries.length ? systemWiEntries : undefined
  }];

  // ---- 历史对话窗口（按动态 profile.historyWindow & keepRecentFloors 缩放） ----
  const memSettings = memorySettings();
  const memoryOn = conv.memory_enabled !== 0 && memSettings.enabled;
  const summaryMap = memoryOn ? getRoundSummaryMap(db, conv.id, branchId) : {};
  const rawRounds = memoryOn ? getRounds(db, conv.id, branchId) : [];
  const rounds = hiddenSet.size
    ? rawRounds
      .filter(r => !hiddenSet.has(r.userMsgId))
      .map(r => Object.assign({}, r, { assistantMsgs: r.assistantMsgs.filter(a => !hiddenSet.has(a.id)) }))
    : rawRounds;
  const useFloors = memoryOn && rounds.length > 0;
  const historyWindow = profile.historyWindow;
  const keepRecent = profile.keepRecentFloors || memSettings.keepRecent;

  const fullRoundSet = new Set();
  let budget = historyWindow;
  let fullCount = 0;
  for (let i = rounds.length - 1; i >= 0 && fullCount < keepRecent; i--) {
    const r = rounds[i];
    if (excludeMsgId && r.userMsgId === excludeMsgId) continue;
    const floorTokens = estimateTokens(r.userInput) + r.assistantMsgs.reduce((s, a) => s + estimateTokens(stripThinkBlocks(a.content)), 0);
    if (budget - floorTokens < 0 && fullRoundSet.size) break;
    budget -= floorTokens;
    fullRoundSet.add(r.index);
    fullCount++;
  }

  const chatSeq = [];
  if (useFloors) {
    let fNum = 1;
    rounds.forEach(r => {
      if (excludeMsgId && r.userMsgId === excludeMsgId) return;
      chatSeq.push({ role: 'user', content: compressMessage(r.userInput, profile.msgTokenLimit), speaker_role_id: null, _floor: fNum++ });
      if (fullRoundSet.has(r.index)) {
        r.assistantMsgs.forEach(a => {
          if (a.status === 'error' || a.status === 'stopped') return;
          chatSeq.push({ role: 'assistant', content: compressMessage(a.content, profile.msgTokenLimit), speaker_role_id: a.speaker_role_id || null, _floor: fNum++ });
        });
      } else {
        const summary = summaryMap[r.index];
        if (summary) {
          chatSeq.push({ role: 'assistant', content: `[M${r.index}] [历史总结] ${summary}`, speaker_role_id: null, _floor: fNum++ });
        } else {
          r.assistantMsgs.forEach(a => {
            if (a.status === 'error' || a.status === 'stopped') return;
            chatSeq.push({ role: 'assistant', content: compressMessage(a.content, profile.msgTokenLimit), speaker_role_id: a.speaker_role_id || null, _floor: fNum++ });
          });
        }
      }
    });
  } else {
    let fNum = 1;
    history.forEach(m => {
      if (excludeMsgId && m.id === excludeMsgId) return;
      if (m.role !== 'user' && m.role !== 'assistant') return;
      if (m.status === 'error' || m.status === 'stopped') return;
      if (m.is_active === 0) return;
      chatSeq.push({
        role: m.role,
        content: compressMessage(m.content, profile.msgTokenLimit),
        speaker_role_id: m.speaker_role_id || null,
        _floor: fNum++
      });
    });
  }

  // 把群聊非当前说话人转换为带名 user 发言
  const normalizedChat = chatSeq.map((m, idx) => {
    const isOpening = !isGroup && idx === 0 && m.role === 'assistant';
    if (isGroup && m.role === 'assistant' && m.speaker_role_id && role && m.speaker_role_id !== role.id) {
      const sp = members.find(x => x.id === m.speaker_role_id);
      return { role: 'user', content: (sp ? sp.name : '角色') + ': ' + String(m.content || ''), _floor: m._floor };
    }
    const item = { role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || ''), _floor: m._floor };
    if (isOpening) item._protected = true;
    return item;
  });

  // 开场白双保险（借鉴 RP-Hub hasFirstMesInHistory）：历史缺失开场白时在头部补入受保护开场白
  if (!isGroup && role && role.greeting && role.greeting.trim() && normalizedChat.length > 0 && normalizedChat[0].role !== 'assistant') {
    normalizedChat.unshift({
      role: 'assistant',
      content: macro(role.greeting.trim()),
      _floor: 0,
      _protected: true
    });
  }

  // 本轮用户消息先并入 normalizedChat，确保 @Depth 的倒数计数包含当前最新消息！
  let userMsgRef = null;
  if (!noUserMsg) {
    let finalUserMsg = String(userMsg || '');
    if (quotedMessage && quotedMessage.content) {
      const qRole = quotedMessage.role === 'assistant' ? 'AI' : '用户';
      const qText = String(quotedMessage.content).slice(0, 1000);
      finalUserMsg = `[引用${qRole}消息]\n${qText}\n---\n${finalUserMsg}`;
    }
    if (Array.isArray(textFiles) && textFiles.length) {
      const fileBlocks = textFiles.map(f => `[附件文件: ${f.name}]\n\`\`\`\n${String(f.content || '')}\n\`\`\``);
      finalUserMsg += '\n\n' + fileBlocks.join('\n\n');
    }
    const lastFloor = normalizedChat.length ? (normalizedChat[normalizedChat.length - 1]._floor || 0) + 1 : 1;
    if (Array.isArray(imageDataUris) && imageDataUris.length) {
      const parts = [{ type: 'text', text: finalUserMsg }];
      imageDataUris.forEach(img => {
        if (img && img.dataUri) parts.push({ type: 'image_url', image_url: { url: img.dataUri } });
      });
      userMsgRef = { role: 'user', content: parts, _floor: lastFloor };
    } else {
      userMsgRef = { role: 'user', content: finalUserMsg, _floor: lastFloor };
    }
    normalizedChat.push(userMsgRef);
  }

  // ---- 修复版 in_chat / @Depth 深度注入（depth=0 插在末尾，depth=N 插在倒数第 N 条之前，同深度按 sort_order 升序） ----
  const depthItems = [];
  (byPos.in_chat || []).forEach(e => {
    depthItems.push({
      depth: Math.max(0, e.depth != null ? parseInt(e.depth, 10) || 0 : 4),
      sort_order: e.sort_order || 0,
      msg: {
        role: e.inject_role || profile.atDepthRole || 'user',
        content: formatEntryBlock(e, macro),
        _worldInfoEntries: [e],
        _protected: true
      }
    });
  });
  const templateHasNote = templateUsed && /\{\{authorNote\}\}/i.test(getTemplateContent(db, conv));
  if (authorNote && !templateHasNote) {
    depthItems.push({
      depth: Math.max(0, conv.author_note_depth != null ? parseInt(conv.author_note_depth, 10) || 0 : 4),
      sort_order: 99999,
      msg: { role: profile.atDepthRole || 'user', content: "[Author's Note: " + authorNote + ']', _protected: true }
    });
  }
  // 从大深度到小深度分组，同深度内保持 sort_order 升序；使用索引映射一次性插入，绝不发生下标偏移
  const depthBuckets = new Map();
  depthItems.forEach(item => {
    if (!item.msg.content) return;
    if (!depthBuckets.has(item.depth)) depthBuckets.set(item.depth, []);
    depthBuckets.get(item.depth).push(item);
  });
  depthBuckets.forEach(arr => arr.sort((a, b) => a.sort_order - b.sort_order));

  const countDialog = normalizedChat.length;
  // 先插大于历史长度的条目（按深度降序放在最前）
  const overflowDepths = Array.from(depthBuckets.keys()).filter(d => d > countDialog).sort((a, b) => b - a);
  overflowDepths.forEach(d => {
    depthBuckets.get(d).forEach(item => messages.push(item.msg));
  });
  normalizedChat.forEach((m, idx) => {
    const depthBeforeThis = countDialog - idx;
    if (depthBuckets.has(depthBeforeThis)) {
      depthBuckets.get(depthBeforeThis).forEach(item => messages.push(item.msg));
    }
    messages.push(m);
  });
  // depth = 0：严格插在最新一条对话消息之后（修复原先 splice(1,0) 置顶 Bug）
  if (depthBuckets.has(0)) {
    depthBuckets.get(0).forEach(item => messages.push(item.msg));
  }

  // ---- user_top：拼到最新一条 user 消息正文之前 ----
  const userTopEntries = byPos.user_top || [];
  if (userTopEntries.length) {
    const userTopBlock = joinEntries('user_top');
    let lastUser = null;
    for (let i = messages.length - 1; i >= 1; i--) {
      if (messages[i].role === 'user' && !messages[i]._worldInfoEntries) { lastUser = messages[i]; break; }
    }
    if (!lastUser) {
      for (let i = messages.length - 1; i >= 1; i--) {
        if (messages[i].role === 'user') { lastUser = messages[i]; break; }
      }
    }
    if (lastUser) {
      if (Array.isArray(lastUser.content)) {
        const tp = lastUser.content.find(p => p && p.type === 'text');
        if (tp) tp.text = userTopBlock + '\n\n' + (tp.text || '');
        else lastUser.content.unshift({ type: 'text', text: userTopBlock });
      } else {
        lastUser.content = userTopBlock + '\n\n' + String(lastUser.content || '');
      }
      lastUser._worldInfoEntries = (lastUser._worldInfoEntries || []).concat(userTopEntries);
    } else {
      messages.push({ role: 'user', content: userTopBlock, _worldInfoEntries: userTopEntries });
    }
  }

  // ---- assistant_top：拼到最新一条 assistant 消息正文之前 ----
  const assistantTopEntries = byPos.assistant_top || [];
  if (assistantTopEntries.length) {
    const assistantTopBlock = joinEntries('assistant_top');
    let lastAssistant = null;
    for (let i = messages.length - 1; i >= 1; i--) {
      if (messages[i].role === 'assistant') { lastAssistant = messages[i]; break; }
    }
    if (lastAssistant) {
      lastAssistant.content = assistantTopBlock + '\n\n' + String(lastAssistant.content || '');
      lastAssistant._worldInfoEntries = (lastAssistant._worldInfoEntries || []).concat(assistantTopEntries);
    } else {
      messages.splice(1, 0, { role: 'user', content: assistantTopBlock, _worldInfoEntries: assistantTopEntries });
    }
  }

  // ---- post_history 预设积木 ----
  const postHistoryBlock = joinBlocks('post_history');
  if (postHistoryBlock) {
    messages.push({ role: 'user', content: postHistoryBlock, _protected: true });
  }

  // ---- 增强记忆向量召回（附在最新用户消息后，仅本次请求） ----
  if (!noUserMsg) {
    const vecMode = conv.memory_mode === 'vector' || conv.memory_mode === 'both';
    if (memoryOn && vecMode && embCfg && queryEmbedding) {
      const recalled = recallRounds(db, conv.id, queryEmbedding, embCfg.model_key, memSettings.recallMinScore, memSettings.recallMax, branchId);
      const recallBlock = buildRecallBlock(recalled, { citationEnabled: advConfig.memory_citation_enabled !== 0 });
      if (recallBlock) messages.push({ role: 'user', content: recallBlock, _protected: true });
    }
  }

  // ---- 第二阶段连续同角色合并（避免注入后出现连续 user+user / assistant+assistant，保留元数据与锚点） ----
  const mergedMessages = mergeConsecutiveRoleMessages(messages, { includeSystem: true });

  // ---- 全局 token 预算裁剪（遵循模型/预设动态封顶，优先保留受保护锚点） ----
  const trimmed = trimMessagesToBudget(mergedMessages, profile.contextSize);
  // ---- prompt 侧正则后处理 ----
  const withRegex = applyPromptRegex(trimmed, getEffectiveRegexScripts(db, conv.user_id, conv.role_id));
  // 保留 _worldInfoEntries 引用给上下文查看器
  const viewerMessages = withRegex.map((m, idx) => {
    const src = trimmed[idx];
    const wiEntries = (src && Array.isArray(src._worldInfoEntries)) ? src._worldInfoEntries : [];
    const wiTriggers = wiEntries.map(e => {
      const meta = scan.triggerMeta.get(e.id);
      return {
        id: e.id,
        name: e.name || e.comment || e.key || '未命名条目',
        position: e.position,
        depth: e.depth,
        triggers: formatTriggerLabel(meta),
        tokens: meta ? meta.tokens : estimateTokens(String(e.content || ''))
      };
    });
    const worldInfoChars = wiEntries.reduce((s, e) => s + String(e.content || '').length, 0);
    return {
      role: m.role,
      content: m.content,
      floor: src && Number.isFinite(src._floor) ? src._floor : null,
      wiTriggers,
      worldInfoChars
    };
  });

  if (!noPrefill && rpConfig.prefill && rpConfig.prefill.trim()) {
    const pf = { role: 'assistant', content: macro(rpConfig.prefill), _isPrefill: true };
    withRegex.push(pf);
    viewerMessages.push({ role: 'assistant', content: pf.content, floor: null, wiTriggers: [], worldInfoChars: 0 });
  }

  const triggeredWorldInfos = Array.from(scan.triggerMeta.entries()).map(([id, meta]) => ({
    id,
    name: meta.name,
    position: meta.position,
    depth: meta.depth,
    triggers: formatTriggerLabel(meta),
    matchedKeys: meta.matchedKeys,
    matchedFloors: meta.matchedFloors,
    tokens: meta.tokens
  }));

  const cleanMessages = stripInternalMessageFields(withRegex);
  return {
    messages: cleanMessages,
    viewerMessages,
    triggeredWorldInfos,
    contextProfile: profile,
    worldBookTokens: scan.budgetUsed,
    worldBookStats: {
      total: prepared.entries.length,
      convCount: prepared.convCount,
      roleCount: prepared.roleCount,
      activatedCount: scan.activatedCount,
      budgetUsed: scan.budgetUsed,
      budgetTokens: profile.worldBudgetTokens,
      guardedLargeBook: prepared.guardedLargeBook,
      autoConstantCount: prepared.autoConstantCount,
      autoSecondaryCount: prepared.autoSecondaryCount
    },
    scanDetails: scan.details || null
  };
}

/**
 * 兼容旧签名：直接返回干净的 messages 数组
 */
function buildContext(db, conv, userMsg, opts = {}) {
  return buildContextDetailed(db, conv, userMsg, opts).messages;
}

/**
 * 世界书命中诊断（上下文预览用）：走同一套动态上下文 + 实时合并 + 时序状态
 */
function inspectWorldBook(db, conv, userMsg, opts = {}) {
  const settings = getSettings(db);
  const profile = resolveContextProfile(db, conv, opts.modelInfo, settings, opts.tokenMode);
  const role = conv.role_id ? getRole(db, conv.role_id) : null;
  const prepared = prepareWorldBook(db, conv, settings, { profile, role });
  const branchId = conv.current_branch_id || 0;
  const hiddenSet = getHiddenMessageSet(db, conv.id);
  const history = queryAll(db, 'SELECT * FROM ai_messages WHERE conversation_id = ? AND branch_id = ? ORDER BY id ASC',
    [conv.id, branchId]).filter(m => !hiddenSet.has(m.id));
  const currentTurn = history.filter(m => m.role === 'user' && !(opts.excludeMsgId && m.id === opts.excludeMsgId)).length;
  const recentForScan = mergeConsecutiveRoleMessages(
    history
      .filter(m => !(opts.excludeMsgId && m.id === opts.excludeMsgId))
      .map((m, idx) => Object.assign({}, m, {
        content: cleanHistoryMessageForContext(m.content),
        _floor: idx + 1
      })),
    { includeSystem: false, floorMode: 'max' }
  );
  const timingMap = getWorldBookTimingMap(db, conv.id);
  const stateMap = getWorldBookStateMap(db, conv.id);
  const scan = scanWorldBook(prepared.entries, userMsg, recentForScan, {
    scanDepth: prepared.cfg.scanDepth,
    maxDepth: prepared.cfg.maxDepth,
    recursion: prepared.cfg.recursion,
    recursionSteps: prepared.cfg.recursionSteps,
    budgetTokens: profile.worldBudgetTokens,
    currentTurn,
    timingMap,
    stateMap,
    details: true
  });
  const contentById = new Map(prepared.entries.map(e => [e.id, String(e.content || '')]));
  return {
    config: {
      scanDepth: prepared.cfg.scanDepth,
      maxDepth: prepared.cfg.maxDepth,
      recursion: prepared.cfg.recursion,
      recursionSteps: prepared.cfg.recursionSteps,
      budgetTokens: profile.worldBudgetTokens,
      worldContentLimit: profile.worldContentLimit,
      autoEnhance: prepared.cfg.autoEnhance,
      autoSecondary: prepared.cfg.autoSecondary,
      autoConstant: prepared.cfg.autoConstant,
      guardedLargeBook: prepared.guardedLargeBook
    },
    contextProfile: profile,
    total: prepared.entries.length,
    convCount: prepared.convCount,
    roleCount: prepared.roleCount,
    autoConstantCount: prepared.autoConstantCount,
    autoSecondaryCount: prepared.autoSecondaryCount,
    activatedCount: scan.activatedCount,
    budgetUsed: scan.budgetUsed,
    details: scan.details.map(d => {
      const content = contentById.get(d.id) || '';
      return Object.assign({}, d, {
        excerpt: content.slice(0, 80),
        tokens: estimateTokens(content)
      });
    })
  };
}

const templateCache = new Map();
function getTemplateContent(db, conv) {
  if (!conv.prompt_template_id) return '';
  const id = conv.prompt_template_id;
  const hit = templateCache.get(id);
  if (hit && Date.now() - hit.ts < 60000) return hit.content;
  const tpl = queryOne(db, 'SELECT content FROM ai_prompt_templates WHERE id = ?', [id]);
  const content = (tpl && tpl.content) || '';
  const now = Date.now();
  boundedSet(templateCache, id, { content, ts: now }, 200, v => now - v.ts >= 60000);
  return content;
}

module.exports = {
  buildContext, buildContextDetailed, getRole, getGroupMembers, getWorldBook,
  getRoleLiveWorldBookEntries, getRoleWbOverrideMap, loadMergedWorldBook, ensureWorldBookExtTables,
  matchWorldBook, scanWorldBook,
  prepareWorldBook, worldBookConfig, inspectWorldBook,
  trimMessagesToBudget, mergeConsecutiveRoleMessages, cleanHistoryMessageForContext,
  estimateMessageTokens, stripThinkBlocks, stripInternalMessageFields,
  normalizeTokenMode, getTokenModeConfig, TOKEN_MODES,
  WORLD_POSITIONS, HISTORY_TOKEN_WINDOW
};
