/**
 * 按模型 / 预设动态自适应上下文引擎（零 ALTER TABLE）
 *
 * 解析优先级（高 → 低）：
 *  1. 会话级手动覆写（ai_conv_preset_blocks.context_override_json）
 *  2. 提示词模板扩展策略（ai_prompt_template_ext.context_config_json）
 *  3. 内置场景预设（auto / economy / balanced / long_rp / lore_heavy）
 *  4. 模型显式画像（ai_model_profiles）
 *  5. 模型家族自动识别（inferModelContextSpec）
 *  6. 后台全局设置（settings）
 *
 * 安全封顶：无论上层配置多大，最终输入预算 contextSize 永远 <= modelHardLimit - reservedOutput。
 */
const { queryOne, saveDatabase } = require('../../../core/db/database');

const REASONING_EFFORTS = ['', 'low', 'medium', 'high'];
const AT_DEPTH_ROLES = ['auto', 'user', 'system'];
const BLOCK_ROLES = ['system', 'user', 'assistant'];
const BLOCK_POSITIONS = ['system_top', 'before_char', 'after_char', 'post_history'];

const BUILTIN_CONTEXT_PRESETS = Object.freeze({
  auto: {
    key: 'auto',
    name: '自适应模型',
    description: '跟随当前模型有效上下文自动缩放历史窗口、世界书预算与截断阈值。',
    budgetMode: 'auto_model',
    workingCap: 256000,
    ratio: 1.0,
    historyRatio: 0.55,
    worldBudgetPercent: 25,
    worldContentLimit: null,
    worldScanDepth: null,
    msgTokenLimit: -1,
    keepRecentFloors: null,
    maxOutputTokens: null,
    allowAutoContinue: true
  },
  economy: {
    key: 'economy',
    name: '省流快聊',
    description: '大幅压缩历史与世界书预算，限制单条输出与截断，降低 Token 消耗。',
    budgetMode: 'ratio',
    workingCap: 16000,
    ratio: 0.6,
    historyRatio: 0.45,
    worldBudgetPercent: 18,
    worldContentLimit: 2400,
    worldScanDepth: 4,
    msgTokenLimit: 320,
    keepRecentFloors: 8,
    maxOutputTokens: 1024,
    allowAutoContinue: false
  },
  balanced: {
    key: 'balanced',
    name: '均衡角色扮演',
    description: '兼顾设定完整度与成本，默认工作上限 128K，适合日常长线对话。',
    budgetMode: 'auto_model',
    workingCap: 128000,
    ratio: 1.0,
    historyRatio: 0.55,
    worldBudgetPercent: 25,
    worldContentLimit: null,
    worldScanDepth: 6,
    msgTokenLimit: -1,
    keepRecentFloors: null,
    maxOutputTokens: null,
    allowAutoContinue: true
  },
  long_rp: {
    key: 'long_rp',
    name: '超长沉浸长文',
    description: '充分释放大上下文模型能力，默认不截断历史正文，保留更多完整楼层。',
    budgetMode: 'ratio',
    workingCap: 500000,
    ratio: 0.85,
    historyRatio: 0.65,
    worldBudgetPercent: 25,
    worldContentLimit: 16000,
    worldScanDepth: 8,
    msgTokenLimit: 0,
    keepRecentFloors: 24,
    maxOutputTokens: null,
    allowAutoContinue: true
  },
  lore_heavy: {
    key: 'lore_heavy',
    name: '大世界书专精',
    description: '为几百条世界书的大卡留出 45% 设定预算，放宽单条字数上限且大模型不截断。',
    budgetMode: 'auto_model',
    workingCap: 256000,
    ratio: 1.0,
    historyRatio: 0.42,
    worldBudgetPercent: 45,
    worldContentLimit: 12000,
    worldScanDepth: 4,
    msgTokenLimit: -1,
    keepRecentFloors: 14,
    maxOutputTokens: null,
    allowAutoContinue: true
  }
});

const ensuredDbs = new WeakSet();

function ensureContextProfileTables(db) {
  if (!db || ensuredDbs.has(db)) return;
  db.run(`CREATE TABLE IF NOT EXISTS ai_model_profiles (
    model_id INTEGER PRIMARY KEY,
    context_window INTEGER DEFAULT 0,
    max_output_tokens INTEGER DEFAULT 0,
    history_ratio REAL DEFAULT 0,
    world_budget_percent INTEGER DEFAULT 0,
    msg_token_limit INTEGER DEFAULT -1,
    supports_reasoning INTEGER DEFAULT -1,
    default_reasoning_effort TEXT DEFAULT '',
    supports_system_in_chat INTEGER DEFAULT -1,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (model_id) REFERENCES ai_models(id) ON DELETE CASCADE
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS ai_prompt_template_ext (
    template_id INTEGER PRIMARY KEY,
    context_config_json TEXT DEFAULT '{}',
    preset_blocks_json TEXT DEFAULT '[]',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (template_id) REFERENCES ai_prompt_templates(id) ON DELETE CASCADE
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS ai_conv_preset_blocks (
    conversation_id INTEGER PRIMARY KEY,
    preset_key TEXT DEFAULT 'auto',
    context_override_json TEXT DEFAULT '{}',
    blocks_json TEXT DEFAULT '[]',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
  )`);
  ensuredDbs.add(db);
}

function parseJsonSafe(raw, fallback) {
  if (raw && typeof raw === 'object') return raw;
  try {
    const v = JSON.parse(String(raw || ''));
    return v != null ? v : fallback;
  } catch (e) {
    return fallback;
  }
}

function clampInt(v, fallback, min, max) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampFloat(v, fallback, min, max) {
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * 纯函数：按模型名与 provider 自动识别默认上下文规格与能力
 */
function inferModelContextSpec(modelKey, provider, fallbackContextSize = 16000) {
  const mk = String(modelKey || '').toLowerCase();
  const pv = String(provider || '').toLowerCase();
  const fb = Math.max(2000, parseInt(fallbackContextSize, 10) || 16000);

  if (/gemini-(?:3|2\.5|2\.0|1\.5)/i.test(mk) || (pv.includes('gemini') && !/gemini-1\.0/.test(mk))) {
    return {
      family: 'gemini',
      hardLimit: 1000000,
      workingDefault: 256000,
      maxOutput: 65536,
      supportsSystemInChat: false,
      supportsReasoning: /2\.5|3|thinking/i.test(mk)
    };
  }
  if (/claude-(?:4|3\.7|3\.5|sonnet|opus|haiku)/i.test(mk) || pv.includes('anthropic')) {
    const isLongClaude = /3\.7|claude-4|sonnet-4|opus-4|haiku-4|thinking/i.test(mk);
    return {
      family: 'claude',
      hardLimit: 200000,
      workingDefault: 160000,
      maxOutput: isLongClaude ? 64000 : 16384,
      supportsSystemInChat: false,
      supportsReasoning: /3\.7|claude-4|sonnet-4|opus-4|thinking/i.test(mk)
    };
  }
  if (/gpt-4\.1/i.test(mk)) {
    return {
      family: 'gpt-4.1',
      hardLimit: 1000000,
      workingDefault: 256000,
      maxOutput: 32768,
      supportsSystemInChat: true,
      supportsReasoning: false
    };
  }
  if (/gpt-(?:5|4o)|(?:\b|[-_])(o1|o3|o4)(?:\b|[-_])/i.test(mk)) {
    const isLongOpenAi = /gpt-5|(?:\b|[-_])(o1|o3|o4)(?:\b|[-_])/i.test(mk);
    return {
      family: 'openai-modern',
      hardLimit: 128000,
      workingDefault: 96000,
      maxOutput: isLongOpenAi ? 65536 : 16384,
      supportsSystemInChat: true,
      supportsReasoning: isLongOpenAi
    };
  }
  if (/deepseek/i.test(mk) || pv.includes('deepseek')) {
    const is128k = /v3|r1|chat|reasoner|deepseek-r|3\.1|3\.2/i.test(mk);
    return {
      family: 'deepseek',
      hardLimit: is128k ? 128000 : 64000,
      workingDefault: 96000,
      maxOutput: 32768,
      supportsSystemInChat: false,
      supportsReasoning: /r1|reasoner/i.test(mk)
    };
  }
  if (/qwen|qwq|glm-4|glm-z|moonshot|kimi|doubao|yi-/i.test(mk)) {
    return {
      family: 'cn-long',
      hardLimit: 128000,
      workingDefault: 96000,
      maxOutput: 32768,
      supportsSystemInChat: false,
      supportsReasoning: /qwq|qwen3|thinking|glm-z|k1\.5|k2/i.test(mk)
    };
  }
  if (/llama|mistral|gemma|phi|ollama|codellama/i.test(mk) || pv.includes('ollama')) {
    return {
      family: 'local-small',
      hardLimit: 32768,
      workingDefault: 16384,
      maxOutput: 8192,
      supportsSystemInChat: true,
      supportsReasoning: false
    };
  }
  if (/pollinations/i.test(pv) || /openai-fast|openai-large/i.test(mk)) {
    return {
      family: 'pollinations',
      hardLimit: 32000,
      workingDefault: Math.min(fb, 16000),
      maxOutput: 8192,
      supportsSystemInChat: true,
      supportsReasoning: false
    };
  }
  return {
    family: 'default',
    hardLimit: fb,
    workingDefault: fb,
    maxOutput: 8192,
    supportsSystemInChat: true,
    supportsReasoning: false
  };
}

function normalizeContextConfig(raw) {
  const src = parseJsonSafe(raw, {});
  if (!src || typeof src !== 'object' || Array.isArray(src)) return {};
  const out = {};
  if (['auto_model', 'ratio', 'fixed'].includes(src.budget_mode)) out.budget_mode = src.budget_mode;
  if (src.context_window != null && src.context_window !== '') out.context_window = clampInt(src.context_window, 0, 0, 2000000);
  if (src.context_ratio != null && src.context_ratio !== '') out.context_ratio = clampFloat(src.context_ratio, 1, 0.05, 1);
  if (src.max_output_tokens != null && src.max_output_tokens !== '') out.max_output_tokens = clampInt(src.max_output_tokens, 0, 0, 131072);
  if (src.history_budget_percent != null && src.history_budget_percent !== '') out.history_budget_percent = clampInt(src.history_budget_percent, 0, 0, 90);
  if (src.world_budget_percent != null && src.world_budget_percent !== '') out.world_budget_percent = clampInt(src.world_budget_percent, 0, 0, 80);
  if (src.msg_token_limit != null && src.msg_token_limit !== '') out.msg_token_limit = clampInt(src.msg_token_limit, -1, -1, 100000);
  if (src.world_content_limit != null && src.world_content_limit !== '') out.world_content_limit = clampInt(src.world_content_limit, 0, 0, 40000);
  if (src.world_scan_depth != null && src.world_scan_depth !== '') out.world_scan_depth = clampInt(src.world_scan_depth, 0, 0, 50);
  if (src.world_max_depth != null && src.world_max_depth !== '') out.world_max_depth = clampInt(src.world_max_depth, 0, 0, 100);
  if (src.keep_recent_floors != null && src.keep_recent_floors !== '') out.keep_recent_floors = clampInt(src.keep_recent_floors, 0, 0, 100);
  if (src.reasoning_effort !== undefined && REASONING_EFFORTS.includes(String(src.reasoning_effort || ''))) {
    out.reasoning_effort = String(src.reasoning_effort || '');
  }
  if (src.at_depth_role !== undefined && AT_DEPTH_ROLES.includes(String(src.at_depth_role || ''))) {
    out.at_depth_role = String(src.at_depth_role || '');
  }
  return out;
}

function normalizePresetBlocks(raw) {
  const arr = Array.isArray(raw) ? raw : parseJsonSafe(raw, []);
  if (!Array.isArray(arr)) return [];
  const out = [];
  arr.slice(0, 40).forEach((b, i) => {
    if (!b || typeof b !== 'object') return;
    const content = String(b.content || '').replace(/\r\n/g, '\n').trim().slice(0, 8000);
    const name = String(b.name || ('预设块 ' + (i + 1))).trim().slice(0, 60);
    if (!name && !content) return;
    const role = BLOCK_ROLES.includes(b.role) ? b.role : 'system';
    const position = BLOCK_POSITIONS.includes(b.position) ? b.position : 'system_top';
    out.push({
      id: String(b.id || ('blk_' + (i + 1))).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || ('blk_' + (i + 1)),
      name: name || ('预设块 ' + (i + 1)),
      role,
      position,
      enabled: b.enabled === false || b.enabled === 0 ? 0 : 1,
      content
    });
  });
  return out;
}

function getModelProfile(db, modelId) {
  const id = parseInt(modelId, 10) || 0;
  if (!db || !id) return null;
  ensureContextProfileTables(db);
  return queryOne(db, 'SELECT * FROM ai_model_profiles WHERE model_id = ?', [id]) || null;
}

function saveModelProfile(db, modelId, patch = {}) {
  const id = parseInt(modelId, 10) || 0;
  if (!db || !id) throw Object.assign(new Error('无效的模型 ID'), { status: 400 });
  ensureContextProfileTables(db);
  const cur = getModelProfile(db, id) || {};
  const next = {
    context_window: patch.context_window !== undefined ? clampInt(patch.context_window, 0, 0, 2000000) : (cur.context_window || 0),
    max_output_tokens: patch.max_output_tokens !== undefined ? clampInt(patch.max_output_tokens, 0, 0, 131072) : (cur.max_output_tokens || 0),
    history_ratio: patch.history_ratio !== undefined ? clampFloat(patch.history_ratio, 0, 0, 0.9) : (cur.history_ratio || 0),
    world_budget_percent: patch.world_budget_percent !== undefined ? clampInt(patch.world_budget_percent, 0, 0, 80) : (cur.world_budget_percent || 0),
    msg_token_limit: patch.msg_token_limit !== undefined ? clampInt(patch.msg_token_limit, -1, -1, 100000) : (cur.msg_token_limit != null ? cur.msg_token_limit : -1),
    supports_reasoning: patch.supports_reasoning !== undefined ? clampInt(patch.supports_reasoning, -1, -1, 1) : (cur.supports_reasoning != null ? cur.supports_reasoning : -1),
    default_reasoning_effort: patch.default_reasoning_effort !== undefined && REASONING_EFFORTS.includes(String(patch.default_reasoning_effort || ''))
      ? String(patch.default_reasoning_effort || '')
      : (cur.default_reasoning_effort || ''),
    supports_system_in_chat: patch.supports_system_in_chat !== undefined ? clampInt(patch.supports_system_in_chat, -1, -1, 1) : (cur.supports_system_in_chat != null ? cur.supports_system_in_chat : -1)
  };
  const exist = queryOne(db, 'SELECT model_id FROM ai_model_profiles WHERE model_id = ?', [id]);
  if (exist) {
    db.run(`UPDATE ai_model_profiles
      SET context_window = ?, max_output_tokens = ?, history_ratio = ?, world_budget_percent = ?,
          msg_token_limit = ?, supports_reasoning = ?, default_reasoning_effort = ?,
          supports_system_in_chat = ?, updated_at = CURRENT_TIMESTAMP
      WHERE model_id = ?`,
    [next.context_window, next.max_output_tokens, next.history_ratio, next.world_budget_percent,
      next.msg_token_limit, next.supports_reasoning, next.default_reasoning_effort,
      next.supports_system_in_chat, id]);
  } else {
    db.run(`INSERT INTO ai_model_profiles
      (model_id, context_window, max_output_tokens, history_ratio, world_budget_percent,
       msg_token_limit, supports_reasoning, default_reasoning_effort, supports_system_in_chat)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, next.context_window, next.max_output_tokens, next.history_ratio, next.world_budget_percent,
      next.msg_token_limit, next.supports_reasoning, next.default_reasoning_effort,
      next.supports_system_in_chat]);
  }
  saveDatabase();
  return getModelProfile(db, id);
}

function getTemplateContextExt(db, templateId) {
  const id = parseInt(templateId, 10) || 0;
  if (!db || !id) return { template_id: id, context_config: {}, preset_blocks: [] };
  ensureContextProfileTables(db);
  const row = queryOne(db, 'SELECT * FROM ai_prompt_template_ext WHERE template_id = ?', [id]);
  if (!row) return { template_id: id, context_config: {}, preset_blocks: [] };
  return {
    template_id: id,
    context_config: normalizeContextConfig(row.context_config_json),
    preset_blocks: normalizePresetBlocks(row.preset_blocks_json)
  };
}

function saveTemplateContextExt(db, templateId, patch = {}) {
  const id = parseInt(templateId, 10) || 0;
  if (!db || !id) throw Object.assign(new Error('无效的模板 ID'), { status: 400 });
  ensureContextProfileTables(db);
  const cur = getTemplateContextExt(db, id);
  const nextCfg = patch.context_config !== undefined ? normalizeContextConfig(patch.context_config) : cur.context_config;
  const nextBlocks = patch.preset_blocks !== undefined ? normalizePresetBlocks(patch.preset_blocks) : cur.preset_blocks;
  const exist = queryOne(db, 'SELECT template_id FROM ai_prompt_template_ext WHERE template_id = ?', [id]);
  if (exist) {
    db.run(`UPDATE ai_prompt_template_ext
      SET context_config_json = ?, preset_blocks_json = ?, updated_at = CURRENT_TIMESTAMP
      WHERE template_id = ?`,
    [JSON.stringify(nextCfg), JSON.stringify(nextBlocks), id]);
  } else {
    db.run(`INSERT INTO ai_prompt_template_ext (template_id, context_config_json, preset_blocks_json)
      VALUES (?, ?, ?)`,
    [id, JSON.stringify(nextCfg), JSON.stringify(nextBlocks)]);
  }
  saveDatabase();
  return getTemplateContextExt(db, id);
}

function getConvPresetState(db, convId) {
  const id = parseInt(convId, 10) || 0;
  if (!db || !id) return { conversation_id: id, preset_key: 'auto', context_override: {}, blocks: [] };
  ensureContextProfileTables(db);
  const row = queryOne(db, 'SELECT * FROM ai_conv_preset_blocks WHERE conversation_id = ?', [id]);
  if (!row) return { conversation_id: id, preset_key: 'auto', context_override: {}, blocks: [] };
  const validKey = row.preset_key && (BUILTIN_CONTEXT_PRESETS[row.preset_key] || row.preset_key === 'custom')
    ? row.preset_key
    : 'auto';
  return {
    conversation_id: id,
    preset_key: validKey,
    context_override: normalizeContextConfig(row.context_override_json),
    blocks: normalizePresetBlocks(row.blocks_json)
  };
}

function saveConvPresetState(db, convId, patch = {}) {
  const id = parseInt(convId, 10) || 0;
  if (!db || !id) throw Object.assign(new Error('无效的会话 ID'), { status: 400 });
  ensureContextProfileTables(db);
  const cur = getConvPresetState(db, id);
  let nextKey = cur.preset_key;
  if (patch.preset_key !== undefined) {
    const k = String(patch.preset_key || 'auto');
    nextKey = (BUILTIN_CONTEXT_PRESETS[k] || k === 'custom') ? k : 'auto';
  }
  const nextOverride = patch.context_override !== undefined ? normalizeContextConfig(patch.context_override) : cur.context_override;
  const nextBlocks = patch.blocks !== undefined ? normalizePresetBlocks(patch.blocks) : cur.blocks;
  const exist = queryOne(db, 'SELECT conversation_id FROM ai_conv_preset_blocks WHERE conversation_id = ?', [id]);
  if (exist) {
    db.run(`UPDATE ai_conv_preset_blocks
      SET preset_key = ?, context_override_json = ?, blocks_json = ?, updated_at = CURRENT_TIMESTAMP
      WHERE conversation_id = ?`,
    [nextKey, JSON.stringify(nextOverride), JSON.stringify(nextBlocks), id]);
  } else {
    db.run(`INSERT INTO ai_conv_preset_blocks (conversation_id, preset_key, context_override_json, blocks_json)
      VALUES (?, ?, ?, ?)`,
    [id, nextKey, JSON.stringify(nextOverride), JSON.stringify(nextBlocks)]);
  }
  saveDatabase();
  return getConvPresetState(db, id);
}

/**
 * 解析当前请求/会话最终生效的上下文预算与能力配置
 */
/**
 * 判断模型是否原生支持多模态图片输入（Vision）
 */
function inferSupportsVision(modelKey, provider) {
  const mk = String(modelKey || '').toLowerCase();
  const pv = String(provider || '').toLowerCase();
  if (/gemini-(?:3|2\.5|2\.0|1\.5)/i.test(mk) || pv.includes('gemini')) return true;
  if (/claude-(?:4|3\.7|3\.5|3-)/i.test(mk) || pv.includes('anthropic')) return true;
  if (/gpt-(?:5|4o|4\.1|4-turbo|4-vision)|\bo[134]\b/i.test(mk) && !/o1-mini/i.test(mk)) return true;
  if (/vl|4v|vision|omni|llava|minicpm-v|pixtral|gemma3/i.test(mk)) return true;
  return false;
}

function resolveContextProfile(db, conv, modelInfo, settings, tokenMode) {
  const s = settings || {};
  const globalCtx = Math.max(2000, parseInt(s.ai_context_size, 10) || 16000);
  const globalWorldPct = clampInt(s.ai_world_budget_percent, 25, 0, 80);
  const globalScanDepth = clampInt(s.ai_world_scan_depth, 6, 1, 50);
  const globalKeepRecent = clampInt(s.ai_memory_keep_recent, 10, 1, 100);

  const mInfo = modelInfo || {};
  const inferred = inferModelContextSpec(mInfo.model_key || (conv && conv.model) || '', mInfo.provider || '', globalCtx);
  const modelProfile = (db && mInfo.id) ? getModelProfile(db, mInfo.id) : null;
  const tplExt = (db && conv && conv.prompt_template_id) ? getTemplateContextExt(db, conv.prompt_template_id) : { context_config: {}, preset_blocks: [] };
  const convState = (db && conv && conv.id) ? getConvPresetState(db, conv.id) : { preset_key: 'auto', context_override: {}, blocks: [] };

  const sourceChain = ['global'];

  // 1) 模型级硬上限与工作默认窗口（历史默认 4096 不覆盖现代大模型的推断长输出上限）
  let modelHardLimit = inferred.hardLimit;
  let workingDefault = inferred.workingDefault;
  const rawModelMax = parseInt(mInfo.max_tokens, 10) || 0;
  let maxOutputTokens = (rawModelMax > 0 && rawModelMax !== 4096)
    ? rawModelMax
    : Math.max(rawModelMax, inferred.maxOutput);
  let supportsReasoning = inferred.supportsReasoning;
  let supportsSystemInChat = inferred.supportsSystemInChat;
  let reasoningEffort = '';
  let historyRatio = 0.55;
  let worldBudgetPercent = globalWorldPct;
  let msgTokenLimit = -1;
  let worldContentLimit = 0;
  let worldScanDepth = globalScanDepth;
  let worldMaxDepth = 0;
  let keepRecentFloors = 0;
  let allowAutoContinue = true;
  let atDepthRolePref = 'auto';

  sourceChain.push(`model:${inferred.family}`);

  if (modelProfile) {
    if (modelProfile.context_window > 0) {
      modelHardLimit = modelProfile.context_window;
      workingDefault = modelProfile.context_window;
      sourceChain.push('model_profile');
    }
    if (modelProfile.max_output_tokens > 0) maxOutputTokens = modelProfile.max_output_tokens;
    if (modelProfile.history_ratio > 0) historyRatio = modelProfile.history_ratio;
    if (modelProfile.world_budget_percent > 0) worldBudgetPercent = modelProfile.world_budget_percent;
    if (modelProfile.msg_token_limit >= 0) msgTokenLimit = modelProfile.msg_token_limit;
    if (modelProfile.supports_reasoning === 0 || modelProfile.supports_reasoning === 1) {
      supportsReasoning = modelProfile.supports_reasoning === 1;
    }
    if (modelProfile.default_reasoning_effort) reasoningEffort = modelProfile.default_reasoning_effort;
    if (modelProfile.supports_system_in_chat === 0 || modelProfile.supports_system_in_chat === 1) {
      supportsSystemInChat = modelProfile.supports_system_in_chat === 1;
    }
  }

  // 2) 内置场景预设（兼顾旧 tokenMode 参数）
  let presetKey = convState.preset_key || 'auto';
  if (tokenMode && BUILTIN_CONTEXT_PRESETS[tokenMode]) {
    presetKey = tokenMode;
  } else if (tokenMode === 'full' && presetKey === 'auto') {
    presetKey = 'long_rp';
  }
  const preset = BUILTIN_CONTEXT_PRESETS[presetKey] || BUILTIN_CONTEXT_PRESETS.auto;
  sourceChain.push(`preset:${preset.key}`);

  let desiredContextSize = workingDefault;
  if (preset.budgetMode === 'ratio') {
    const ratioBase = preset.key === 'economy' ? workingDefault : modelHardLimit;
    desiredContextSize = Math.floor(ratioBase * preset.ratio);
    if (preset.workingCap > 0) desiredContextSize = Math.min(desiredContextSize, preset.workingCap);
  } else {
    desiredContextSize = preset.workingCap > 0 ? Math.min(workingDefault, preset.workingCap) : workingDefault;
  }
  if (!modelProfile || !modelProfile.history_ratio) historyRatio = preset.historyRatio;
  if (!modelProfile || !modelProfile.world_budget_percent) worldBudgetPercent = preset.worldBudgetPercent;
  if (preset.worldContentLimit != null) worldContentLimit = preset.worldContentLimit;
  if (preset.worldScanDepth != null) worldScanDepth = preset.worldScanDepth;
  if (preset.msgTokenLimit >= 0 && (!modelProfile || modelProfile.msg_token_limit < 0)) msgTokenLimit = preset.msgTokenLimit;
  if (preset.keepRecentFloors != null) keepRecentFloors = preset.keepRecentFloors;
  if (preset.maxOutputTokens != null) maxOutputTokens = Math.min(maxOutputTokens, preset.maxOutputTokens);
  allowAutoContinue = preset.allowAutoContinue !== false;

  // 应用模板预设策略与会话级覆写（同构函数）
  const applyCfg = (cfg, label) => {
    if (!cfg || !Object.keys(cfg).length) return;
    sourceChain.push(label);
    if (cfg.budget_mode === 'fixed' && cfg.context_window > 0) {
      desiredContextSize = cfg.context_window;
    } else if (cfg.budget_mode === 'ratio' && cfg.context_ratio > 0) {
      desiredContextSize = Math.floor(modelHardLimit * cfg.context_ratio);
    } else if (cfg.context_window > 0) {
      desiredContextSize = cfg.context_window;
    }
    if (cfg.max_output_tokens > 0) maxOutputTokens = cfg.max_output_tokens;
    if (cfg.history_budget_percent > 0) historyRatio = cfg.history_budget_percent / 100;
    if (cfg.world_budget_percent > 0) worldBudgetPercent = cfg.world_budget_percent;
    if (cfg.msg_token_limit != null && cfg.msg_token_limit >= 0) msgTokenLimit = cfg.msg_token_limit;
    if (cfg.world_content_limit > 0) worldContentLimit = cfg.world_content_limit;
    if (cfg.world_scan_depth > 0) worldScanDepth = cfg.world_scan_depth;
    if (cfg.world_max_depth > 0) worldMaxDepth = cfg.world_max_depth;
    if (cfg.keep_recent_floors > 0) keepRecentFloors = cfg.keep_recent_floors;
    if (cfg.reasoning_effort !== undefined && cfg.reasoning_effort !== '') reasoningEffort = cfg.reasoning_effort;
    if (cfg.at_depth_role) atDepthRolePref = cfg.at_depth_role;
  };

  applyCfg(tplExt.context_config, 'template');
  applyCfg(convState.context_override, 'conversation');

  // 3) 安全防爆封顶：contextSize <= modelHardLimit - reservedOutput
  const reservedOutput = Math.min(Math.max(256, maxOutputTokens), Math.floor(modelHardLimit * 0.25));
  const maxSafeInput = Math.max(2000, modelHardLimit - reservedOutput);
  const contextSize = Math.max(2000, Math.min(desiredContextSize, maxSafeInput));
  const cappedByModel = desiredContextSize > maxSafeInput;

  // 4) 全链路按有效上下文联动缩放
  const historyWindow = Math.max(1200, Math.min(Math.floor(contextSize * historyRatio), contextSize - 600));
  const worldBudgetTokens = Math.max(0, Math.floor(contextSize * worldBudgetPercent / 100));

  // 单条消息截断：大模型默认不截断（0）
  if (msgTokenLimit < 0) {
    if (contextSize >= 64000) msgTokenLimit = 0;
    else if (contextSize >= 32000) msgTokenLimit = 2000;
    else if (contextSize >= 16000) msgTokenLimit = 800;
    else msgTokenLimit = 450;
  }

  // 世界书单条字数上限
  if (worldContentLimit <= 0) {
    if (contextSize >= 64000) worldContentLimit = 16000;
    else if (contextSize >= 32000) worldContentLimit = 8000;
    else worldContentLimit = 3000;
  }

  // 保留完整楼层数
  if (keepRecentFloors <= 0) {
    if (contextSize >= 128000) keepRecentFloors = Math.max(globalKeepRecent, 24);
    else if (contextSize >= 64000) keepRecentFloors = Math.max(globalKeepRecent, 18);
    else if (contextSize >= 32000) keepRecentFloors = Math.max(globalKeepRecent, 14);
    else keepRecentFloors = Math.min(globalKeepRecent, 10);
  }

  const atDepthRole = atDepthRolePref === 'auto'
    ? (supportsSystemInChat ? 'system' : 'user')
    : atDepthRolePref;

  const mergedBlocks = []
    .concat(Array.isArray(tplExt.preset_blocks) ? tplExt.preset_blocks : [])
    .concat(Array.isArray(convState.blocks) ? convState.blocks : [])
    .filter(b => b && b.enabled && String(b.content || '').trim());

  return {
    presetKey: preset.key,
    presetName: preset.name,
    modelFamily: inferred.family,
    modelHardLimit,
    reservedOutput,
    maxSafeInput,
    cappedByModel,
    contextSize,
    historyWindow,
    historyRatio,
    worldBudgetPercent,
    worldBudgetTokens,
    worldContentLimit,
    worldScanDepth,
    worldMaxDepth,
    msgTokenLimit,
    keepRecentFloors,
    maxOutputTokens: Math.min(maxOutputTokens, reservedOutput > 0 ? Math.max(maxOutputTokens, reservedOutput) : maxOutputTokens),
    supportsReasoning,
    supportsVision: inferSupportsVision(mInfo.model_key || (conv && conv.model) || '', mInfo.provider || ''),
    reasoningEffort: supportsReasoning ? reasoningEffort : '',
    supportsSystemInChat,
    atDepthRole,
    allowAutoContinue,
    sourceChain,
    presetBlocks: mergedBlocks
  };
}

function listBuiltinPresets() {
  return Object.values(BUILTIN_CONTEXT_PRESETS).map(p => ({
    key: p.key,
    name: p.name,
    description: p.description,
    budgetMode: p.budgetMode,
    workingCap: p.workingCap,
    worldBudgetPercent: p.worldBudgetPercent,
    historyRatio: p.historyRatio,
    msgTokenLimit: p.msgTokenLimit
  }));
}

module.exports = {
  BUILTIN_CONTEXT_PRESETS,
  REASONING_EFFORTS,
  AT_DEPTH_ROLES,
  ensureContextProfileTables,
  inferModelContextSpec,
  inferSupportsVision,
  normalizeContextConfig,
  normalizePresetBlocks,
  getModelProfile,
  saveModelProfile,
  getTemplateContextExt,
  saveTemplateContextExt,
  getConvPresetState,
  saveConvPresetState,
  resolveContextProfile,
  listBuiltinPresets
};
