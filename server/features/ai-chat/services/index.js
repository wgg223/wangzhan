/**
 * AI 聊天服务门面：sendMessage 总编排 + 会话/消息/分支操作
 * 流式：provider 逐段回调 onDelta，流结束后一次性落库（sql.js 同步写盘，流中不写库）
 */
const fs = require('fs');
const path = require('path');
const appRoot = require('../../../core/infra/app-root');
const { queryOne, queryAll, saveDatabase } = require('../../../core/db/database');
const { getSettings } = require('../../../core/utils/settings');
const { resolveModel, resolveSlotModel, resolveUtilityModel, resolveUserOrGlobalEmbeddings, callChatCompletion, callEmbeddings } = require('./provider');
const { checkQuota, acquireQuotaSlot, consumeQuota } = require('./quota');
const { buildContextDetailed, getGroupMembers, stripThinkBlocks, getTokenModeConfig } = require('./context');
const { expandMacros } = require('./macros');
const { getConvAdvancedConfig } = require('./advanced-config');
const { MAX_TOOL_ROUNDS, getActiveToolSchemas, executeToolCall } = require('./tools');
const { extractUiStateBlocks, resolveActiveTemplatesForConv, mergeAndSaveConvUiState, saveMessageUiSnapshot, logUiTemplateEvent, getPendingUiCorrectionPrompt, copyUiStatesToBranch, deleteBranchUiStates } = require('./ui-templates');
const { syncBranchDwLore, copyDwLoreToBranch, deleteBranchDwLore } = require('./dw-lore');
const { parseIllustAnchors } = require('./auto-illust');
const {
  resolvePersona,
  getConvRpConfig,
  saveConvRpConfig,
  getDefaultWorldBookTimingMap,
  saveWorldBookTiming,
  pickNaturalGroupSpeakers
} = require('./rp');
const { summarizeRound, embedRound, getRounds, markReplyStart, markReplyEnd, copyMemoriesToBranch } = require('./memory');
const { copyVarsToBranch } = require('./variables');
const { getConvSamplerExt } = require('./st-preset');
const { estimateTokens, normalizeError } = require('./utils');
const characterCards = require('./characters');

// ============ 会话 ============

function createConversation(db, user, data = {}) {
  // 新会话默认知识库开关：跟随全局 RAG 设置（存于 settings 表，经 getSettings 读取）
  const ragEnabled = String(getSettings(db).ai_rag_enabled || '0') === '1' ? 1 : 0;
  const isGroup = data.is_group ? 1 : 0;
  const members = isGroup ? validateGroupMembers(db, user, data.group_members) : [];
  if (isGroup && members.length < 2) {
    throw Object.assign(new Error('群聊至少需要 2 个角色'), { status: 400 });
  }
  const groupMode = ['round', 'manual', 'natural'].indexOf(data.group_mode) !== -1 ? data.group_mode : 'round';
  db.run(`INSERT INTO ai_conversations (user_id, title, model, system_prompt, role_id, rag_enabled, is_group, group_members, group_mode)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  [user.id, String(data.title || (isGroup ? '新群聊' : '新对话')).trim().slice(0, 100),
    String(data.model || '').slice(0, 100),
    String(data.system_prompt || '').slice(0, 4000),
    !isGroup && data.role_id ? parseInt(data.role_id, 10) : null,
    ragEnabled, isGroup, JSON.stringify(members),
    groupMode]);
  const conv = queryOne(db, 'SELECT * FROM ai_conversations WHERE id = last_insert_rowid()');

  if (data.persona_id) {
    saveConvRpConfig(db, conv.id, { persona_id: parseInt(data.persona_id, 10) || null });
  }

  // 默认世界书：新会话自动复制启用中的全局默认条目（副本，会话内可自由编辑；含时序伴随配置）
  const defaultTimingMap = getDefaultWorldBookTimingMap(db);
  const defaultEntries = queryAll(db, `SELECT id, key, content, position, sort_order, enabled, constant,
      secondary_keys, selective, probability, depth FROM ai_default_world_book WHERE enabled = 1 ORDER BY sort_order ASC, id ASC`);
  defaultEntries.forEach(e => {
    db.run(`INSERT INTO ai_world_book (conversation_id, key, content, position, sort_order, enabled, constant,
        secondary_keys, selective, probability, depth) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [conv.id, e.key, e.content, e.position, e.sort_order, e.enabled, e.constant,
      e.secondary_keys || '', e.selective || 0, e.probability == null ? 100 : e.probability, e.depth == null ? 4 : e.depth]);
    const timing = defaultTimingMap.get(e.id);
    if (timing && (timing.sticky || timing.cooldown || timing.delay || timing.exclude_recursion)) {
      const createdEntry = queryOne(db, 'SELECT id FROM ai_world_book WHERE id = last_insert_rowid()');
      if (createdEntry) saveWorldBookTiming(db, createdEntry.id, timing);
    }
  });

  // 角色开场白：自动执行全局宏替换（{{char}} / {{user}} / {{persona}} / {{date}} 等）
  if (conv.role_id) {
    const role = queryOne(db, 'SELECT name, greeting, alternate_greetings FROM ai_roles WHERE id = ?', [conv.role_id]);
    const rawGreeting = role ? characterCards.pickGreeting(role, data.greeting_index) : '';
    if (rawGreeting) {
      const persona = resolvePersona(db, user.id, conv.id);
      const greeting = expandMacros(rawGreeting, { char: role.name || '', user: persona.name, persona: persona.description });
      db.run(`INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, model, status)
        VALUES (?, 0, 'assistant', ?, ?, '', 'done')`,
      [conv.id, greeting, estimateTokens(greeting)]);
      db.run('UPDATE ai_conversations SET message_count = message_count + 1 WHERE id = ?', [conv.id]);
    }
  }
  return queryOne(db, 'SELECT * FROM ai_conversations WHERE id = ?', [conv.id]);
}

function getOwnConversation(db, user, convId) {
  const conv = queryOne(db, 'SELECT * FROM ai_conversations WHERE id = ?', [convId]);
  if (!conv || conv.user_id !== user.id) return null;
  return conv;
}

const SAFE_ATTACH_FILE_RE = /^[a-f0-9-]+\.(png|jpg|jpeg|webp|gif)$/i;
const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
};

function getAttachmentDir(userId) {
  return path.join(appRoot.dataDir, 'ai-chat-attachments', String(parseInt(userId, 10) || 0));
}

function flattenMessagesText(messages) {
  return (messages || []).map(m => {
    if (Array.isArray(m.content)) {
      return m.content.filter(p => p && p.type === 'text').map(p => p.text || '').join('\n');
    }
    return String(m.content || '');
  }).join('\n');
}

function pinConversation(db, conv, pinned) {
  const status = pinned ? 'pinned' : 'active';
  db.run('UPDATE ai_conversations SET status = ? WHERE id = ?', [status, conv.id]);
  saveDatabase();
  return status;
}

function pinMessage(db, conv, msg, pinned) {
  const val = pinned ? 1 : 0;
  db.run('UPDATE ai_messages SET is_pinned = ? WHERE id = ? AND conversation_id = ?', [val, msg.id, conv.id]);
  saveDatabase();
  return val;
}

function fallbackTitleFromText(text) {
  const cleaned = String(text || '').replace(/[\r\n]+/g, ' ').replace(/[`#*_>"'“”‘’]/g, '').trim();
  return cleaned ? cleaned.slice(0, 18) : '新对话';
}

async function autoGenerateTitle(db, user, conv, force = false) {
  const currentTitle = String(conv.title || '').trim();
  if (!force && currentTitle && currentTitle !== '新对话' && currentTitle !== '新群聊') {
    return { title: currentTitle, updated: false };
  }
  const branchId = conv.current_branch_id || 0;
  const firstUser = queryOne(db, "SELECT content FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND role = 'user' ORDER BY id ASC LIMIT 1", [conv.id, branchId]);
  if (!firstUser || !firstUser.content) {
    return { title: currentTitle || '新对话', updated: false };
  }
  const firstAsst = queryOne(db, "SELECT content FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND role = 'assistant' AND status = 'done' ORDER BY id ASC LIMIT 1", [conv.id, branchId]);
  let title = fallbackTitleFromText(firstUser.content);
  try {
    const modelInfo = resolveUtilityModel(db, user.id, conv.model);
    const snippet = '用户：' + String(firstUser.content).slice(0, 260) +
      (firstAsst && firstAsst.content ? '\n助手：' + stripThinkBlocks(firstAsst.content).slice(0, 220) : '');
    const res = await callChatCompletion(modelInfo, [
      { role: 'system', content: '你是一个标题概括助手。请根据对话内容生成一个简短的中文标题（6到14个字），不要加引号、书名号、句号或任何多余解释，只输出标题本身。' },
      { role: 'user', content: snippet }
    ], {
      stream: false,
      timeout: 15000,
      genParams: { temperature: 0.3, max_tokens: 40 }
    });
    const candidate = String(res && res.content || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/^["'“”‘’《》【】\[\]\s]+|["'“”‘’《》【】\[\]。！？,.!\s]+$/g, '')
      .trim()
      .slice(0, 28);
    if (candidate && candidate.length >= 2) {
      title = candidate;
    }
  } catch (e) {
    // 静默回退首句截断标题，不影响对话体验
  }
  renameConversation(db, conv, title);
  return { title, updated: true };
}

function renameConversation(db, conv, title) {
  db.run('UPDATE ai_conversations SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [String(title || '').trim().slice(0, 100), conv.id]);
  saveDatabase();
}

// 群聊成员校验：仅官方或本人角色，去重，上限 16 个
function validateGroupMembers(db, user, ids) {
  const out = [];
  (Array.isArray(ids) ? ids : []).forEach(v => {
    const id = parseInt(v, 10);
    if (!id || out.indexOf(id) !== -1 || out.length >= 16) return;
    const role = queryOne(db, 'SELECT id FROM ai_roles WHERE id = ? AND (is_official = 1 OR user_id = ?)', [id, user.id]);
    if (role) out.push(id);
  });
  return out;
}

function updateGroup(db, user, conv, data = {}) {
  if (!conv.is_group) throw Object.assign(new Error('该会话不是群聊'), { status: 400 });
  const members = validateGroupMembers(db, user, data.members);
  if (members.length < 2) throw Object.assign(new Error('群聊至少需要 2 个角色'), { status: 400 });
  const mode = ['round', 'manual', 'natural'].indexOf(data.mode) !== -1 ? data.mode : 'round';
  const title = data.title ? String(data.title).trim().slice(0, 100) : conv.title;
  db.run('UPDATE ai_conversations SET group_members = ?, group_mode = ?, title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [JSON.stringify(members), mode, title, conv.id]);
  saveDatabase();
  return queryOne(db, 'SELECT * FROM ai_conversations WHERE id = ?', [conv.id]);
}

function deleteConversation(db, conv) {
  db.run('DELETE FROM ai_conversations WHERE id = ?', [conv.id]); // 级联删除消息/世界书/记忆/分支
  saveDatabase();
}

// ============ 消息 ============

function getOwnMessage(db, user, msgId) {
  const msg = queryOne(db, 'SELECT * FROM ai_messages WHERE id = ?', [msgId]);
  if (!msg) return null;
  const conv = getOwnConversation(db, user, msg.conversation_id);
  if (!conv) return null;
  return { msg, conv };
}

function deleteMessage(db, conv, msg, mode = 'rewind') {
  if (mode === 'single') {
    db.run('DELETE FROM ai_message_flags WHERE message_id = ?', [msg.id]);
    db.run('DELETE FROM ai_messages WHERE id = ? AND conversation_id = ?', [msg.id, conv.id]);
    db.run('UPDATE ai_conversations SET message_count = MAX(0, message_count - 1), updated_at = CURRENT_TIMESTAMP WHERE id = ?', [conv.id]);
    saveDatabase();
    return;
  }
  const branchId = msg.branch_id || 0;
  // 回溯：删除该消息及之后同分支消息
  db.run('DELETE FROM ai_message_flags WHERE message_id IN (SELECT id FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND id >= ?)', [conv.id, branchId, msg.id]);
  db.run('DELETE FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND id >= ?', [conv.id, branchId, msg.id]);
  // 删除以该消息为父的分支（父消息已删）
  db.run('DELETE FROM ai_branches WHERE conversation_id = ? AND parent_message_id >= ?', [conv.id, msg.id]);
  if (conv.current_branch_id && branchId === (conv.current_branch_id || 0)) {
    db.run('UPDATE ai_conversations SET current_branch_id = 0 WHERE id = ?', [conv.id]);
  }
  saveDatabase();
}

function editMessage(db, conv, msg, content) {
  const clean = String(content || '').slice(0, 200000);
  const tokens = estimateTokens(clean);
  db.run('UPDATE ai_messages SET content = ?, tokens = ? WHERE id = ?', [clean, tokens, msg.id]);
  db.run('UPDATE ai_conversations SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [conv.id]);
  saveDatabase();
  return { content: clean, tokens };
}

// ============ 分支 ============

function forkConversation(db, conv, msg) {
  const branchId = (conv.current_branch_id || 0);
  // 复制父消息之后的所有消息到新分支
  db.run('INSERT INTO ai_branches (conversation_id, name, parent_message_id) VALUES (?, ?, ?)',
    [conv.id, '新分支', msg.id]);
  const branch = queryOne(db, 'SELECT * FROM ai_branches WHERE id = last_insert_rowid()');
  db.run(`INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, model, status, error, created_at)
    SELECT conversation_id, ?, role, content, tokens, model, status, error, created_at
    FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND id > ?`,
  [branch.id, conv.id, branchId, msg.id]);
  db.run('UPDATE ai_conversations SET current_branch_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [branch.id, conv.id]);
  try { copyMemoriesToBranch(db, conv.id, branchId, branch.id, msg.id); } catch (e) { /* 忽略记忆拷贝异常 */ }
  try { copyVarsToBranch(db, conv.id, branchId, branch.id); } catch (e) { /* 忽略变量拷贝异常 */ }
  try { copyUiStatesToBranch(db, conv.id, branchId, branch.id, msg.id); } catch (e) { /* 忽略 UI 状态拷贝异常 */ }
  try { copyDwLoreToBranch(db, conv.id, branchId, branch.id); } catch (e) { /* 忽略动态世界书拷贝异常 */ }
  saveDatabase();
  return branch;
}

function switchBranch(db, conv, branchId) {
  const target = branchId === 0 ? 0 : queryOne(db, 'SELECT id FROM ai_branches WHERE id = ? AND conversation_id = ?', [branchId, conv.id]);
  if (branchId !== 0 && !target) return false;
  db.run('UPDATE ai_conversations SET current_branch_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [branchId, conv.id]);
  saveDatabase();
  return true;
}

function deleteBranch(db, conv, branchId) {
  if (branchId === 0) return false;
  const branch = queryOne(db, 'SELECT id FROM ai_branches WHERE id = ? AND conversation_id = ?', [branchId, conv.id]);
  if (!branch) return false;
  db.run('DELETE FROM ai_messages WHERE conversation_id = ? AND branch_id = ?', [conv.id, branchId]);
  db.run('DELETE FROM ai_branches WHERE id = ?', [branchId]);
  try { deleteBranchUiStates(db, conv.id, branchId); } catch (e) { /* ignore */ }
  try { deleteBranchDwLore(db, conv.id, branchId); } catch (e) { /* ignore */ }
  if ((conv.current_branch_id || 0) === branchId) {
    db.run('UPDATE ai_conversations SET current_branch_id = 0 WHERE id = ?', [conv.id]);
  }
  saveDatabase();
  return true;
}

// ============ 发送 ============

function extractGenParams(conv, db) {
  const gp = {};
  if (conv.gen_temperature != null) gp.temperature = conv.gen_temperature;
  if (conv.gen_top_p != null) gp.top_p = conv.gen_top_p;
  if (conv.gen_top_k != null) gp.top_k = conv.gen_top_k;
  if (conv.gen_frequency_penalty != null) gp.frequency_penalty = conv.gen_frequency_penalty;
  if (conv.gen_presence_penalty != null) gp.presence_penalty = conv.gen_presence_penalty;
  if (conv.gen_max_tokens != null) gp.max_tokens = conv.gen_max_tokens;
  if (db && conv && conv.id) {
    try {
      const ext = getConvSamplerExt(db, conv.id);
      if (ext) {
        if (ext.min_p > 0) gp.min_p = ext.min_p;
        if (ext.top_a > 0) gp.top_a = ext.top_a;
        if (ext.repetition_penalty != null && ext.repetition_penalty !== 1) gp.repetition_penalty = ext.repetition_penalty;
        if (ext.seed != null) gp.seed = ext.seed;
        if (Array.isArray(ext.stop) && ext.stop.length) gp.stop = ext.stop;
      }
    } catch (e) { /* ignore missing companion table */ }
  }
  return Object.keys(gp).length ? gp : undefined;
}

const CONTINUE_INSTRUCTION = '请直接从你上一句的断点处无缝继续输出剩余内容。严禁重复已输出文字、不要致歉或寒暄，保持原有语气、格式和代码块/HTML标签完整性。';

function normalizeFinishReason(reason) {
  const r = String(reason || '').trim().toLowerCase();
  if (r === 'length' || r === 'max_tokens' || r === 'model_length') return 'length';
  return r || 'stop';
}

function isLengthTruncated(reason) {
  return normalizeFinishReason(reason) === 'length';
}

function parseAutoContinueMax(raw) {
  if (raw === 0 || String(raw).trim() === '0') return 0;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n)) return 8;
  return Math.min(Math.max(n, 0), 20);
}

/**
 * 续写接缝去重：剔除 chunk 首部与 existing 尾部（最多 240 字符）的 >=4 字符重叠子串，
 * 兼容模型在续写开头多输出前导换行的情况。
 */
function dedupeContinueOverlap(existing, chunk) {
  const inc = String(chunk == null ? '' : chunk);
  const prev = String(existing == null ? '' : existing);
  if (!prev || !inc) return inc;
  const tail = prev.slice(-240);
  const checkOverlap = (candidate) => {
    const maxLen = Math.min(tail.length, candidate.length);
    for (let len = maxLen; len >= 4; len--) {
      if (tail.endsWith(candidate.slice(0, len))) return len;
    }
    return 0;
  };
  const direct = checkOverlap(inc);
  if (direct >= 4) return inc.slice(direct);
  const trimmedLead = inc.replace(/^[ \t\r\n]+/, '');
  if (trimmedLead && trimmedLead.length !== inc.length) {
    const trimmedHit = checkOverlap(trimmedLead);
    if (trimmedHit >= 4) return trimmedLead.slice(trimmedHit);
  }
  return inc;
}

/**
 * 构造跨模型兼容的续写请求消息：基于原始干净 baseMessages，
 * 移除末尾 assistant prefill（若有），仅追加一对 assistant(已有全文) + user(续写指令)。
 */
function buildContinueMessages(baseMessages, accumulated) {
  const base = Array.isArray(baseMessages) ? baseMessages.slice() : [];
  while (base.length && base[base.length - 1] && base[base.length - 1].role === 'assistant') {
    base.pop();
  }
  base.push({ role: 'assistant', content: String(accumulated || '') });
  base.push({ role: 'user', content: CONTINUE_INSTRUCTION });
  return base;
}

/**
 * 调用模型 + 结果落库 + 配额消耗（sendMessage / regenerateMessage / swipeRegenerate 共用）
 * 主动停止：保留半截内容，status=stopped，不计配额；失败：status=error，只计次数
 * 抗截断：length / max_tokens / model_length 时自动跨模型兼容续写（最多 N 次，默认 8，上限 20）
 */
async function runCompletion(db, user, conv, modelInfo, messages, opts, quotaCheck) {
  const { stream = true, signal, onDelta, onReasoning, onContinue, onToolEvent, tokenMode } = opts;
  const settings = getSettings(db);
  const modeCfg = getTokenModeConfig(tokenMode, settings);
  const advConfig = getConvAdvancedConfig(db, conv.id);
  const toolsAllowedGlobal = String(settings.ai_tools_enabled ?? '1') !== '0';
  const webAllowedGlobal = String(settings.ai_web_search_enabled ?? '1') !== '0';
  const activeTools = (toolsAllowedGlobal && advConfig.tools_mode !== 'off')
    ? getActiveToolSchemas(db, user.id, advConfig.enabled_tools, webAllowedGlobal)
    : [];
  const genParams = Object.assign({}, extractGenParams(conv, db) || {});
  const ctxProfile = opts.contextProfile || null;
  if (ctxProfile && ctxProfile.maxOutputTokens > 0 && genParams.max_tokens == null) {
    genParams.max_tokens = ctxProfile.maxOutputTokens;
  } else if (modeCfg.maxOutputTokens != null) {
    const curMax = genParams.max_tokens != null ? genParams.max_tokens : (modelInfo.max_tokens || 4096);
    genParams.max_tokens = Math.min(curMax, modeCfg.maxOutputTokens);
  }
  if (ctxProfile && ctxProfile.reasoningEffort && !genParams.reasoning_effort) {
    genParams.reasoning_effort = ctxProfile.reasoningEffort;
  }
  const hasGenParams = Object.keys(genParams).length ? genParams : undefined;
  const allowAutoCont = ctxProfile ? ctxProfile.allowAutoContinue !== false : modeCfg.allowAutoContinue;
  const autoContinue = allowAutoCont && String(settings.ai_auto_continue ?? '1') !== '0';
  const maxContinue = parseAutoContinueMax(settings.ai_auto_continue_max);
  let full = '';
  let reasoning = '';
  const usageAcc = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, hasUsage: false };
  let finishReason = 'stop';
  let continuePasses = 0;
  let continueError = '';
  let toolRounds = 0;
  const toolTrace = [];
  const startMs = Date.now();
  let firstTokenMs = null;
  const markFirstToken = () => { if (firstTokenMs === null) firstTokenMs = Date.now(); };
  // 若末尾为 Assistant Prefill，发送给上游后将其无缝拼回最终正文
  const lastInputMsg = messages.length ? messages[messages.length - 1] : null;
  const prefillText = (lastInputMsg && lastInputMsg._isPrefill && typeof lastInputMsg.content === 'string') ? lastInputMsg.content : '';
  const cleanMessages = messages.map(m => (m && m._isPrefill ? { role: m.role, content: m.content } : m));
  try {
    const baseMsgs = cleanMessages.slice();
    for (;;) {
      const isContinuePass = continuePasses > 0;
      const reqMsgs = isContinuePass ? buildContinueMessages(baseMsgs, full) : baseMsgs;
      const useToolsThisTurn = !isContinuePass && activeTools.length > 0 && toolRounds < MAX_TOOL_ROUNDS;
      const toolChoice = (useToolsThisTurn && toolRounds === 0 && advConfig.tools_mode === 'required')
        ? 'required'
        : undefined;

      // 续写轮流式接缝前瞻缓冲（避免重复半句推给前端）
      let seamBuf = '';
      let seamFlushed = !isContinuePass;
      const prevFullForSeam = isContinuePass ? full : '';
      const emitPassDelta = (d) => {
        if (!d) return;
        markFirstToken();
        if (!stream || !onDelta) return;
        if (seamFlushed) {
          onDelta(d);
          return;
        }
        seamBuf += d;
        if (seamBuf.length >= 120) {
          seamFlushed = true;
          const clean = dedupeContinueOverlap(prevFullForSeam, seamBuf);
          seamBuf = '';
          if (clean) onDelta(clean);
        }
      };

      let result;
      try {
        result = await callChatCompletion(modelInfo, reqMsgs, {
          stream,
          signal,
          onDelta: stream ? emitPassDelta : undefined,
          onReasoning: stream && onReasoning ? (delta) => { markFirstToken(); onReasoning(delta); } : undefined,
          genParams: hasGenParams,
          tools: useToolsThisTurn ? activeTools : undefined,
          toolChoice,
          emptyRetryMax: 3,
          replyToolCompat: Boolean(advConfig.reply_tool_compat),
          obfuscateInput: Boolean(advConfig.obfuscate_input)
        });
      } catch (stepErr) {
        if (isContinuePass && full.trim() && !(signal && signal.aborted)) {
          if (!seamFlushed && seamBuf) {
            const clean = dedupeContinueOverlap(prevFullForSeam, seamBuf);
            full += clean;
            if (stream && onDelta && clean) onDelta(clean);
          }
          continueError = normalizeError(stepErr);
          finishReason = 'length';
          break;
        }
        throw stepErr;
      }

      if (result.usage) {
        usageAcc.hasUsage = true;
        usageAcc.prompt_tokens += Number(result.usage.prompt_tokens) || 0;
        usageAcc.completion_tokens += Number(result.usage.completion_tokens) || 0;
        usageAcc.total_tokens += Number(result.usage.total_tokens) || ((Number(result.usage.prompt_tokens) || 0) + (Number(result.usage.completion_tokens) || 0));
        usageAcc.cached_tokens += Number(result.usage.cached_tokens) || 0;
        usageAcc.reasoning_tokens += Number(result.usage.reasoning_tokens) || 0;
      }
      if (result.reasoning) reasoning += result.reasoning;

      // 过滤掉 submit_reply 抗截断工具，仅执行主动工具调用
      const realCalls = Array.isArray(result.toolCalls)
        ? result.toolCalls.filter(tc => tc && tc.function && tc.function.name && tc.function.name !== 'submit_reply')
        : [];
      if (realCalls.length > 0 && toolRounds < MAX_TOOL_ROUNDS && !(signal && signal.aborted)) {
        toolRounds++;
        const assistantToolMsg = {
          role: 'assistant',
          content: result.content || null,
          tool_calls: realCalls
        };
        if (result.reasoning) assistantToolMsg.reasoning_content = result.reasoning;
        if (result.reasoning_details) assistantToolMsg.reasoning_details = result.reasoning_details;
        if (result.extra_content) assistantToolMsg.extra_content = result.extra_content;
        baseMsgs.push(assistantToolMsg);
        for (const tc of realCalls) {
          const tcStart = Date.now();
          if (onToolEvent) onToolEvent({ phase: 'call', name: tc.function.name, arguments: tc.function.arguments || '{}' });
          const toolOut = await executeToolCall(db, user.id, conv, tc);
          const tcMs = Math.max(0, Date.now() - tcStart);
          const outStr = JSON.stringify(toolOut);
          toolTrace.push({
            name: tc.function.name,
            arguments: String(tc.function.arguments || '{}').slice(0, 1000),
            result: toolOut,
            duration_ms: tcMs,
            status: (toolOut && toolOut.error) ? 'error' : 'ok'
          });
          if (onToolEvent) onToolEvent({ phase: 'result', name: tc.function.name, result: toolOut, duration_ms: tcMs });
          baseMsgs.push({
            role: 'tool',
            tool_call_id: tc.id || ('call_' + toolRounds),
            content: outStr.slice(0, 8000)
          });
        }
        continue;
      }

      const rawPiece = String(result.content || '');
      if (isContinuePass) {
        const cleanPiece = dedupeContinueOverlap(prevFullForSeam, rawPiece);
        if (!seamFlushed && seamBuf) {
          const cleanTail = dedupeContinueOverlap(prevFullForSeam, seamBuf);
          seamBuf = '';
          seamFlushed = true;
          if (stream && onDelta && cleanTail) onDelta(cleanTail);
        }
        if (!cleanPiece.trim()) {
          finishReason = normalizeFinishReason(result.finishReason);
          break;
        }
        full += cleanPiece;
      } else {
        full += rawPiece;
      }

      finishReason = normalizeFinishReason(result.finishReason);
      // 抗截断自动续写：基于干净 baseMsgs 构造 assistant(full)+user(续写指令)，兼容所有模型
      if (autoContinue && isLengthTruncated(finishReason) && continuePasses < maxContinue &&
          !(signal && signal.aborted) && full) {
        continuePasses++;
        if (onContinue) onContinue({ pass: continuePasses, max: maxContinue });
        continue;
      }
      break;
    }
    if (!full) throw new Error('模型未返回内容，请重试');
    if (prefillText && !full.startsWith(prefillText)) {
      full = prefillText + full;
    }
  } catch (err) {
    // 主动停止：保留半截内容，status=stopped，不计配额
    if (signal && signal.aborted) {
      const endMs = Date.now();
      const durationMs = Math.max(1, endMs - startMs);
      const ttftMs = firstTokenMs ? Math.max(1, firstTokenMs - startMs) : durationMs;
      const inputTokens = usageAcc.hasUsage ? usageAcc.prompt_tokens : estimateTokens(flattenMessagesText(messages));
      const outputTokens = usageAcc.hasUsage ? usageAcc.completion_tokens : (estimateTokens(full) + estimateTokens(reasoning));
      const cachedTokens = usageAcc.cached_tokens || 0;
      const reasoningTokens = usageAcc.reasoning_tokens || 0;
      const tps = outputTokens > 0 ? +(outputTokens / (durationMs / 1000)).toFixed(1) : 0;
      const genInfo = buildGenInfo(modelInfo, hasGenParams, finishReason, continuePasses, {
        duration_ms: durationMs, ttft_ms: ttftMs, tps, cached_tokens: cachedTokens, reasoning_tokens: reasoningTokens, token_mode: modeCfg.mode,
        continue_error: continueError || undefined
      });
      const msgId = saveAssistantMessage(db, conv, full, modelInfo, 'stopped', '', opts.speakerRoleId, inputTokens, outputTokens,
        { reasoning, countDelta: opts.countDelta, genInfo });
      return {
        messageId: msgId, content: full, tokens: inputTokens + outputTokens,
        inputTokens, outputTokens, cachedTokens, reasoningTokens, aborted: true, reasoning, genInfo,
        model: modelInfo.model_key, quota: quotaCheck.quota
      };
    }
    const reason = normalizeError(err);
    const msgId = saveAssistantMessage(db, conv, '', modelInfo, 'error', reason, opts.speakerRoleId, 0, 0, { countDelta: opts.countDelta });
    consumeQuota(db, user, { tokens: 0, count: true, ownApi: modelInfo.is_own }); // 失败计次数
    throw Object.assign(new Error(reason), { status: 502, messageId: msgId });
  }

  // 提取并持久化动态 UI 状态卡变量更新 + 楼层快照 + 失败日志（兼容 <ui_state> 与 <ui_template_updates>）
  let uiStates = null;
  let uiUpdatePayload = null;
  const activeUiTemplates = advConfig.ui_template_enabled
    ? resolveActiveTemplatesForConv(db, conv, user.id, advConfig.ui_template_ids)
    : [];
  const shouldExtractUi = advConfig.ui_template_enabled && (advConfig.ui_analysis_mode || 'main') === 'main';
  if (shouldExtractUi) {
    const extractedUi = extractUiStateBlocks(full, activeUiTemplates);
    full = extractedUi.cleanText;
    if (extractedUi.updates.length) {
      uiStates = mergeAndSaveConvUiState(db, conv.id, conv.current_branch_id || 0, extractedUi.updates);
      uiUpdatePayload = extractedUi.updates;
    }
    if (Array.isArray(extractedUi.errors) && extractedUi.errors.length) {
      extractedUi.errors.forEach(er => {
        try { logUiTemplateEvent(db, conv.id, null, er.template_key, 'main', 'error', '', er.reason); } catch (e) { /* ignore */ }
      });
    }
  } else if (advConfig.ui_template_enabled && advConfig.ui_analysis_mode === 'sidecar') {
    // 独立副模型模式下仍剥离正文误输出的状态标签
    const stripped = extractUiStateBlocks(full, activeUiTemplates);
    full = stripped.cleanText;
  }
  const illustAnchors = advConfig.auto_illust_enabled ? parseIllustAnchors(full, advConfig.auto_illust_count) : [];

  // 优先使用 API 累加的真实 token 数，否则估算（含 reasoning 输出）
  const endMs = Date.now();
  const durationMs = Math.max(1, endMs - startMs);
  const ttftMs = firstTokenMs ? Math.max(1, firstTokenMs - startMs) : durationMs;
  const inputTokens = usageAcc.hasUsage ? usageAcc.prompt_tokens : estimateTokens(flattenMessagesText(messages));
  const outputTokens = usageAcc.hasUsage ? usageAcc.completion_tokens : (estimateTokens(full) + estimateTokens(reasoning));
  const cachedTokens = usageAcc.cached_tokens || 0;
  const reasoningTokens = usageAcc.reasoning_tokens || 0;
  const totalTokens = inputTokens + outputTokens;
  const tps = outputTokens > 0 ? +(outputTokens / (durationMs / 1000)).toFixed(1) : 0;
  const genInfo = buildGenInfo(modelInfo, hasGenParams, finishReason, continuePasses, {
    duration_ms: durationMs, ttft_ms: ttftMs, tps, cached_tokens: cachedTokens, reasoning_tokens: reasoningTokens,
    token_mode: modeCfg.mode, tool_trace: toolTrace.length ? toolTrace : undefined,
    continue_error: continueError || undefined
  });

  const msgId = opts.skipSave
    ? (opts.existingMessageId || 0)
    : saveAssistantMessage(db, conv, full, modelInfo, 'done', '', opts.speakerRoleId, inputTokens, outputTokens,
      { reasoning, countDelta: opts.countDelta, genInfo, alternateOf: opts.alternateOf, isActive: opts.isActive });
  if (!opts.skipSave && uiUpdatePayload && uiUpdatePayload.length) {
    try {
      uiUpdatePayload.forEach(up => {
        const snapVars = (uiStates && uiStates[up.template_key]) || up.vars;
        saveMessageUiSnapshot(db, msgId, conv.id, conv.current_branch_id || 0, up.template_key, snapVars);
        logUiTemplateEvent(db, conv.id, msgId, up.template_key, 'main', 'ok', Object.keys(up.vars || {}).join(', '), '');
      });
    } catch (e) { /* ignore */ }
  }
  // 同步当前分支 <dw_lore> 动态世界书（权威后端落库）
  let dwLoreSnapshot = null;
  try {
    const branchMsgs = queryAll(db,
      'SELECT id, role, content FROM ai_messages WHERE conversation_id = ? AND branch_id = ? ORDER BY id ASC',
      [conv.id, conv.current_branch_id || 0]
    );
    dwLoreSnapshot = syncBranchDwLore(db, conv.id, conv.current_branch_id || 0, branchMsgs);
  } catch (e) { /* ignore */ }

  // 记录请求级 Token 与世界书占比审计日志（Phase 4 伴随表，容错不阻塞主流程）
  try {
    db.run(`INSERT INTO ai_usage_logs (user_id, conversation_id, model, prompt_tokens, completion_tokens, cached_tokens, world_book_tokens, latency_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [user.id, conv.id, modelInfo ? modelInfo.model_key : '', inputTokens, outputTokens, cachedTokens, opts.worldBookTokens || 0, durationMs]);
    saveDatabase();
  } catch (e) { /* 旧测试库无该表时静默跳过 */ }
  consumeQuota(db, user, { tokens: totalTokens, cachedTokens, count: true, ownApi: modelInfo.is_own });
  if (quotaCheck && typeof quotaCheck.release === 'function') quotaCheck.release();
  return {
    messageId: msgId, content: full, tokens: totalTokens,
    inputTokens, outputTokens, cachedTokens, reasoningTokens, aborted: false, reasoning, finishReason, continuePasses, continueError, genInfo,
    uiStates, illustAnchors, toolTrace, dwLoreSnapshot,
    uiNeedsSidecar: Boolean(advConfig.ui_template_enabled && advConfig.ui_analysis_mode === 'sidecar' && !opts.skipSave && msgId),
    model: modelInfo.model_key, quota: checkQuota(db, user).quota
  };
}

// 生成参数快照（SillyTavern swipe_info 语义）：记录本条回复的模型/参数/截断续写次数/耗时速率
function buildGenInfo(modelInfo, genParams, finishReason, continuePasses, telemetry) {
  return Object.assign({
    model: modelInfo ? modelInfo.model_key : '',
    finish_reason: finishReason || 'stop',
    continued: continuePasses || 0,
    ts: Date.now()
  }, genParams || {}, telemetry || {});
}

/**
 * 对用户消息计算嵌入（向量记忆/RAG 检索用；配置缺失或不需要时 queryEmbedding 为 null）
 */
async function embedUserMessage(db, conv, settings, content) {
  const embCfg = resolveUserOrGlobalEmbeddings(db, conv.user_id);
  if (!embCfg) return { embCfg: null, queryEmbedding: null };
  const needEmbed = String(settings.ai_rag_enabled || '0') === '1' ||
    (conv.memory_enabled !== 0 && (conv.memory_mode === 'vector' || conv.memory_mode === 'both'));
  if (!needEmbed) return { embCfg, queryEmbedding: null };
  const embs = await callEmbeddings(embCfg, [content]);
  return { embCfg, queryEmbedding: (embs && embs[0]) || null };
}

/**
 * 发送消息（流式/非流式）
 * @returns {Promise<{messageId, content, tokens, aborted, quota}>}
 * 成功/错误均计配额（错误只计次数）；主动停止不计
 */
async function sendMessage(db, user, conv, userContent, opts = {}) {
  markReplyStart(conv.id);
  try {
    return await sendMessageInner(db, user, conv, userContent, opts);
  } finally {
    markReplyEnd(conv.id);
  }
}

async function sendMessageInner(db, user, conv, userContent, opts = {}) {
  const settings = getSettings(db);
  if (String(settings.ai_enabled ?? '1') === '0') {
    throw Object.assign(new Error('AI 聊天功能暂未开放'), { status: 403 });
  }

  const modelInfo = resolveSlotModel(db, user.id, 'chat', conv.model);
  const quotaSlot = acquireQuotaSlot(db, user, { ownApi: modelInfo.is_own });
  if (!quotaSlot.ok) {
    throw Object.assign(new Error(quotaSlot.reason), { status: 429 });
  }

  let releasedForGroup = false;
  try {
    const rawAttachments = Array.isArray(opts.attachments) ? opts.attachments : [];
    const savedAttachmentsMeta = [];
    const imageDataUris = [];
    const textFiles = [];
    let textTotal = 0;
    const attachDir = path.resolve(getAttachmentDir(user.id));

    for (const att of rawAttachments) {
      if (!att || typeof att !== 'object') continue;
      if (att.type === 'image') {
        if (imageDataUris.length >= 4) continue;
        const fname = String(att.filename || '').trim();
        if (!SAFE_ATTACH_FILE_RE.test(fname)) continue;
        const fullPath = path.resolve(attachDir, fname);
        if (!fullPath.startsWith(attachDir + path.sep) || !fs.existsSync(fullPath)) continue;
        const ext = path.extname(fname).toLowerCase();
        const mime = MIME_BY_EXT[ext] || 'image/png';
        const buf = fs.readFileSync(fullPath);
        if (buf.length > 5 * 1024 * 1024) continue;
        imageDataUris.push({ dataUri: `data:${mime};base64,${buf.toString('base64')}`, name: String(att.name || fname).slice(0, 120) });
        savedAttachmentsMeta.push({
          type: 'image',
          filename: fname,
          name: String(att.name || fname).slice(0, 120),
          url: '/ai-chat/api/attachments/' + fname,
          mime,
          size: buf.length
        });
      } else if (att.type === 'file') {
        if (textFiles.length >= 3) continue;
        const text = String(att.text || '').slice(0, 60000);
        if (!text || textTotal + text.length > 120000) continue;
        textTotal += text.length;
        const safeName = String(att.name || 'attachment.txt').slice(0, 120);
        textFiles.push({ name: safeName, content: text });
        savedAttachmentsMeta.push({
          type: 'file',
          name: safeName,
          size: parseInt(att.size, 10) || Buffer.byteLength(text, 'utf8'),
          preview: text.slice(0, 240)
        });
      }
    }

    const cardInteraction = String(opts.cardInteraction || '').trim().slice(0, 4000);
    const rawContent = String(userContent || '').trim();
    const content = rawContent || (savedAttachmentsMeta.length ? '[附件消息]' : (cardInteraction ? '' : ''));
    if (!content && !cardInteraction) throw Object.assign(new Error('消息内容不能为空'), { status: 400 });
    if (content.length > 8000) throw Object.assign(new Error('消息过长（最多 8000 字）'), { status: 400 });

    let quotedMessage = null;
    const quotedId = parseInt(opts.quotedMessageId, 10) || null;
    if (quotedId) {
      const q = queryOne(db, 'SELECT id, role, content FROM ai_messages WHERE id = ? AND conversation_id = ?', [quotedId, conv.id]);
      if (q) quotedMessage = q;
    }

    const branchId = conv.current_branch_id || 0;
    const insertedUserMessages = [];
    let lastUserMsg = null;

    // 卡片交互挂起命令：单独落库为可折叠气泡（复用 gen_info.card_interaction，零表结构变更）
    if (cardInteraction) {
      const cardGenInfo = JSON.stringify({ card_interaction: true });
      db.run(`INSERT INTO ai_messages (conversation_id, branch_id, role, content, status, gen_info) VALUES (?, ?, 'user', ?, 'done', ?)`,
        [conv.id, branchId, cardInteraction, cardGenInfo]);
      lastUserMsg = queryOne(db, 'SELECT * FROM ai_messages WHERE id = last_insert_rowid()');
      insertedUserMessages.push({ id: lastUserMsg.id, role: 'user', content: cardInteraction, gen_info: cardGenInfo });
    }

    if (content) {
      const userGenInfoStr = savedAttachmentsMeta.length ? JSON.stringify({ attachments: savedAttachmentsMeta }) : '';
      // 用户消息落库（复用 quoted_message_id 与 gen_info，零表结构变更）
      db.run(`INSERT INTO ai_messages (conversation_id, branch_id, role, content, status, quoted_message_id, gen_info) VALUES (?, ?, 'user', ?, 'done', ?, ?)`,
        [conv.id, branchId, content, quotedMessage ? quotedMessage.id : null, userGenInfoStr]);
      lastUserMsg = queryOne(db, 'SELECT * FROM ai_messages WHERE id = last_insert_rowid()');
      insertedUserMessages.push({ id: lastUserMsg.id, role: 'user', content, gen_info: userGenInfoStr });
    }

    const userMsg = lastUserMsg;
    const contextUserText = content || cardInteraction;

    // 向量记忆 / RAG 用：对用户消息做嵌入（配置缺失自动跳过）
    const { embCfg, queryEmbedding } = await embedUserMessage(db, conv, settings, contextUserText);

    // 群聊：round=成员按序各回一条；manual=仅落用户消息，由用户点角色触发回复
    if (conv.is_group) {
      quotaSlot.release();
      releasedForGroup = true;
      if (conv.group_mode === 'manual' && !opts.speakerRoleId) {
        db.run('UPDATE ai_conversations SET message_count = message_count + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          [insertedUserMessages.length, conv.id]);
        saveDatabase();
        return { noReply: true, aborted: false, userMessages: insertedUserMessages };
      }
      const grpRes = await sendGroupRound(db, user, conv, contextUserText, opts, {
        excludeMsgId: userMsg.id, embCfg, queryEmbedding, tokenMode: opts.tokenMode
      });
      return Object.assign({}, grpRes, { userMessages: insertedUserMessages });
    }

    const detailed = buildContextDetailed(db, conv, contextUserText, {
      excludeMsgId: userMsg.id,
      modelInfo,
      embCfg,
      queryEmbedding,
      quotedMessage,
      imageDataUris,
      textFiles,
      tokenMode: opts.tokenMode,
      recordTriggers: true,
      uiCorrectionPrompt: getPendingUiCorrectionPrompt(db, conv.id)
    });

    const result = await runCompletion(db, user, conv, modelInfo, detailed.messages,
      Object.assign({}, opts, { contextProfile: detailed.contextProfile, worldBookTokens: detailed.worldBookTokens }), quotaSlot);
    quotaSlot.release();

    // 异步记忆后处理（不阻塞响应）：优先使用轻量辅助模型生成逐轮总结 +（增强模式）逐轮向量
    const memoryEnabled = conv.memory_enabled !== 0 && String(settings.ai_memory_enabled ?? '1') !== '0';
    if (!result.aborted && memoryEnabled) {
      const utilModel = resolveSlotModel(db, user.id, 'summary', conv.model);
      const roleRow = conv.role_id ? queryOne(db, 'SELECT name FROM ai_roles WHERE id = ?', [conv.role_id]) : null;
      const persona = resolvePersona(db, user.id, conv.id);
      Promise.resolve()
        .then(async () => {
          const rounds = getRounds(db, conv.id, conv.current_branch_id || 0);
          const last = rounds[rounds.length - 1];
          if (!last) return;
          const summary = await summarizeRound(db, conv, utilModel, last, {
            charName: roleRow ? roleRow.name : '',
            userName: persona ? persona.name : user.username
          });
          if ((conv.memory_mode === 'vector' || conv.memory_mode === 'both') && embCfg && summary) {
            await embedRound(db, conv, embCfg, last, summary);
          }
        })
        .catch(err => console.error('[ai-chat] 逐轮记忆失败:', err.message));
    }

    return Object.assign({}, result, { userMessages: insertedUserMessages });
  } finally {
    if (!releasedForGroup) quotaSlot.release();
  }
}

/**
 * 群聊一轮：按成员顺序（或指定说话人）逐个生成回复，SSE 通过 onSpeaker/onResult 上报
 */
async function sendGroupRound(db, user, conv, userMsg, opts, ctxOpts) {
  const members = getGroupMembers(db, conv);
  if (!members.length) throw Object.assign(new Error('群聊没有可用成员，请先添加角色'), { status: 400 });
  const rpConfig = getConvRpConfig(db, conv.id);
  const mutedSet = new Set(rpConfig.group_muted || []);
  let speakers;
  if (opts.speakerRoleId) {
    speakers = members.filter(m => m.id === opts.speakerRoleId);
  } else if (conv.group_mode === 'natural') {
    const lastAi = queryOne(db, "SELECT speaker_role_id FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1",
      [conv.id, conv.current_branch_id || 0]);
    speakers = pickNaturalGroupSpeakers(members, rpConfig.group_muted, userMsg, lastAi && lastAi.speaker_role_id);
  } else {
    speakers = members.filter(m => !mutedSet.has(m.id));
  }
  if (!speakers.length) throw Object.assign(new Error('所有群成员已被静音，请先取消静音或手动点名'), { status: 400 });
  const modelInfo = resolveSlotModel(db, user.id, 'chat', conv.model);
  let last = null;
  // 首位说话人与 sendMessageInner 已落库的用户消息合计 +2，其后每位说话人只新增一条 AI 消息 +1
  let firstSpeaker = true;
  for (const sp of speakers) {
    if (opts.signal && opts.signal.aborted) break;
    const quotaSlot = acquireQuotaSlot(db, user, { ownApi: modelInfo.is_own });
    if (!quotaSlot.ok) {
      if (!last) throw Object.assign(new Error(quotaSlot.reason), { status: 429 });
      break;
    }
    try {
      if (opts.onSpeaker) opts.onSpeaker({ role_id: sp.id, name: sp.name, avatar: sp.avatar || '' });
      const detailed = buildContextDetailed(db, conv, userMsg, Object.assign({}, ctxOpts, { modelInfo, speakerRoleId: sp.id, recordTriggers: firstSpeaker }));
      last = await runCompletion(db, user, conv, modelInfo, detailed.messages,
        Object.assign({}, opts, { speakerRoleId: sp.id, countDelta: firstSpeaker ? 2 : 1, contextProfile: detailed.contextProfile, worldBookTokens: detailed.worldBookTokens }), quotaSlot);
    } finally {
      quotaSlot.release();
    }
    firstSpeaker = false;
    if (opts.onResult) opts.onResult(last, sp);
    if (last.aborted) break;
  }
  if (!last) throw Object.assign(new Error('没有生成任何回复'), { status: 502 });
  return last;
}

/**
 * 群聊手动顶帖：不新增用户消息，指定角色对当前上下文回复一条
 */
async function groupReply(db, user, conv, roleId, opts = {}) {
  markReplyStart(conv.id);
  try {
    return await groupReplyInner(db, user, conv, roleId, opts);
  } finally {
    markReplyEnd(conv.id);
  }
}

async function groupReplyInner(db, user, conv, roleId, opts = {}) {
  const settings = getSettings(db);
  if (String(settings.ai_enabled ?? '1') === '0') {
    throw Object.assign(new Error('AI 聊天功能暂未开放'), { status: 403 });
  }
  if (!conv.is_group) throw Object.assign(new Error('该会话不是群聊'), { status: 400 });
  const members = getGroupMembers(db, conv);
  const sp = members.find(m => m.id === parseInt(roleId, 10));
  if (!sp) throw Object.assign(new Error('指定的角色不在群成员中'), { status: 400 });
  const modelInfo = resolveSlotModel(db, user.id, 'chat', conv.model);
  const quotaSlot = acquireQuotaSlot(db, user, { ownApi: modelInfo.is_own });
  if (!quotaSlot.ok) throw Object.assign(new Error(quotaSlot.reason), { status: 429 });
  try {
    const lastUser = queryOne(db, "SELECT content FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND role = 'user' ORDER BY id DESC LIMIT 1",
      [conv.id, conv.current_branch_id || 0]);
    const detailed = buildContextDetailed(db, conv, lastUser ? lastUser.content : '', { modelInfo, speakerRoleId: sp.id, noUserMsg: true, tokenMode: opts.tokenMode });
    if (opts.onSpeaker) opts.onSpeaker({ role_id: sp.id, name: sp.name, avatar: sp.avatar || '' });
    // 手动顶帖不新增用户消息，仅落一条 AI 回复 → +1
    const result = await runCompletion(db, user, conv, modelInfo, detailed.messages,
      Object.assign({}, opts, { speakerRoleId: sp.id, countDelta: 1, contextProfile: detailed.contextProfile, worldBookTokens: detailed.worldBookTokens }), quotaSlot);
    return { result, speaker: sp };
  } finally {
    quotaSlot.release();
  }
}

function saveAssistantMessage(db, conv, content, modelInfo, status, error, speakerRoleId, inputTokens, outputTokens, extra) {
  const ex = extra || {};
  const totalTokens = (inputTokens || 0) + (outputTokens || 0) || estimateTokens(content);
  const genInfoStr = ex.genInfo ? JSON.stringify(ex.genInfo) : '';
  const reasoningStr = String(ex.reasoning || '').slice(0, 100000);
  const hasAlt = ex.alternateOf != null;
  if (hasAlt) {
    db.run(`INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, input_tokens, output_tokens, model, status, error, speaker_role_id, alternate_of, is_active, reasoning, gen_info)
      VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [conv.id, conv.current_branch_id || 0, content, totalTokens, inputTokens || 0, outputTokens || 0,
      modelInfo ? modelInfo.model_key : '', status, error, speakerRoleId || null, ex.alternateOf, ex.isActive ? 1 : 0, reasoningStr, genInfoStr]);
  } else {
    db.run(`INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, input_tokens, output_tokens, model, status, error, speaker_role_id, reasoning, gen_info)
      VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [conv.id, conv.current_branch_id || 0, content, totalTokens, inputTokens || 0, outputTokens || 0,
      modelInfo ? modelInfo.model_key : '', status, error, speakerRoleId || null, reasoningStr, genInfoStr]);
  }
  const msg = queryOne(db, 'SELECT * FROM ai_messages WHERE id = last_insert_rowid()');
  // 按本次请求实际插入条数计数：默认 +2（用户+AI 各一条，兼容单聊发送路径）；
  // 重生成/群聊顶帖/群聊非首位说话人/滑动重生成等不新增用户消息的路径由调用方传 countDelta
  const countDelta = typeof ex.countDelta === 'number' ? ex.countDelta : 2;
  db.run('UPDATE ai_conversations SET message_count = message_count + ?, token_count = COALESCE(token_count, 0) + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [countDelta, totalTokens, conv.id]);
  saveDatabase();
  return msg.id;
}

/**
 * 手动续写最后一条 AI 消息（复用统一多轮自动续写 + 接缝去重 + 异常保留，不强插 \n）
 */
async function continueMessage(db, user, conv, opts = {}) {
  markReplyStart(conv.id);
  try {
    return await continueMessageInner(db, user, conv, opts);
  } finally {
    markReplyEnd(conv.id);
  }
}

async function continueMessageInner(db, user, conv, opts = {}) {
  const settings = getSettings(db);
  if (String(settings.ai_enabled ?? '1') === '0') {
    throw Object.assign(new Error('AI 聊天功能暂未开放'), { status: 403 });
  }
  const branchId = conv.current_branch_id || 0;
  const lastMsg = queryOne(db, `SELECT * FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND role = 'assistant' AND is_active = 1 ORDER BY id DESC LIMIT 1`,
    [conv.id, branchId]);
  if (!lastMsg) throw Object.assign(new Error('没有可继续的 AI 消息'), { status: 400 });

  const modelInfo = resolveSlotModel(db, user.id, 'chat', conv.model);
  const quotaSlot = acquireQuotaSlot(db, user, { ownApi: modelInfo.is_own });
  if (!quotaSlot.ok) throw Object.assign(new Error(quotaSlot.reason), { status: 429 });

  const { stream = true, signal, onDelta, onReasoning, onContinue, tokenMode } = opts;
  const prevContent = String(lastMsg.content || '');
  let appended = '';
  let appendedReasoning = '';
  const usageAcc = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, hasUsage: false };
  let finishReason = 'stop';
  let continuePasses = 0;
  let continueError = '';

  try {
    const detailed = buildContextDetailed(db, conv, '', {
      noUserMsg: true,
      noPrefill: true,
      modelInfo,
      tokenMode
    });
    const baseMsgs = detailed.messages.map(m => (m && m._isPrefill ? { role: m.role, content: m.content } : m));
    const genParams = Object.assign({}, extractGenParams(conv, db) || {});
    if (detailed.contextProfile && detailed.contextProfile.maxOutputTokens > 0 && genParams.max_tokens == null) {
      genParams.max_tokens = detailed.contextProfile.maxOutputTokens;
    }
    if (detailed.contextProfile && detailed.contextProfile.reasoningEffort && !genParams.reasoning_effort) {
      genParams.reasoning_effort = detailed.contextProfile.reasoningEffort;
    }
    const hasGenParams = Object.keys(genParams).length ? genParams : undefined;
    const autoContinue = String(settings.ai_auto_continue ?? '1') !== '0';
    const maxContinue = parseAutoContinueMax(settings.ai_auto_continue_max);

    for (;;) {
      const accumulated = prevContent + appended;
      const reqMsgs = buildContinueMessages(baseMsgs, accumulated);
      let seamBuf = '';
      let seamFlushed = false;
      const emitPassDelta = (d) => {
        if (!d || !stream || !onDelta) return;
        if (seamFlushed) {
          onDelta(d);
          return;
        }
        seamBuf += d;
        if (seamBuf.length >= 120) {
          seamFlushed = true;
          const clean = dedupeContinueOverlap(accumulated, seamBuf);
          seamBuf = '';
          if (clean) onDelta(clean);
        }
      };

      let result;
      try {
        result = await callChatCompletion(modelInfo, reqMsgs, {
          stream,
          signal,
          onDelta: stream ? emitPassDelta : undefined,
          onReasoning: stream && onReasoning ? onReasoning : undefined,
          genParams: hasGenParams,
          emptyRetryMax: 3
        });
      } catch (stepErr) {
        if (continuePasses > 0 && appended.trim() && !(signal && signal.aborted)) {
          if (!seamFlushed && seamBuf) {
            const clean = dedupeContinueOverlap(accumulated, seamBuf);
            appended += clean;
            if (stream && onDelta && clean) onDelta(clean);
          }
          continueError = normalizeError(stepErr);
          finishReason = 'length';
          break;
        }
        throw stepErr;
      }

      if (result.usage) {
        usageAcc.hasUsage = true;
        usageAcc.prompt_tokens += Number(result.usage.prompt_tokens) || 0;
        usageAcc.completion_tokens += Number(result.usage.completion_tokens) || 0;
        usageAcc.total_tokens += Number(result.usage.total_tokens) || ((Number(result.usage.prompt_tokens) || 0) + (Number(result.usage.completion_tokens) || 0));
        usageAcc.cached_tokens += Number(result.usage.cached_tokens) || 0;
        usageAcc.reasoning_tokens += Number(result.usage.reasoning_tokens) || 0;
      }
      if (result.reasoning) appendedReasoning += result.reasoning;

      const cleanPiece = dedupeContinueOverlap(accumulated, result.content || '');
      if (!seamFlushed && seamBuf) {
        const cleanTail = dedupeContinueOverlap(accumulated, seamBuf);
        seamBuf = '';
        seamFlushed = true;
        if (stream && onDelta && cleanTail) onDelta(cleanTail);
      }
      if (!cleanPiece.trim()) {
        finishReason = normalizeFinishReason(result.finishReason);
        break;
      }
      appended += cleanPiece;
      finishReason = normalizeFinishReason(result.finishReason);

      if (autoContinue && isLengthTruncated(finishReason) && continuePasses < maxContinue && !(signal && signal.aborted)) {
        continuePasses++;
        if (onContinue) onContinue({ pass: continuePasses, max: maxContinue });
        continue;
      }
      break;
    }

    const combined = prevContent + appended;
    const deltaInput = usageAcc.hasUsage ? usageAcc.prompt_tokens : estimateTokens(flattenMessagesText(baseMsgs));
    const deltaOutput = usageAcc.hasUsage ? usageAcc.completion_tokens : (estimateTokens(appended) + estimateTokens(appendedReasoning));
    const deltaCached = usageAcc.cached_tokens || 0;
    const deltaTotal = deltaInput + deltaOutput;

    const totalInput = (Number(lastMsg.input_tokens) || 0) + deltaInput;
    const totalOutput = (Number(lastMsg.output_tokens) || 0) + deltaOutput;
    const totalTokens = (Number(lastMsg.tokens) || 0) + deltaTotal;
    const combinedReasoning = (String(lastMsg.reasoning || '') + appendedReasoning).slice(0, 100000);
    let prevInfo = {};
    try { prevInfo = lastMsg.gen_info ? JSON.parse(lastMsg.gen_info) : {}; } catch (e) { prevInfo = {}; }
    const totalCached = (Number(prevInfo.cached_tokens) || 0) + deltaCached;
    const prevCont = typeof prevInfo.continued === 'number' ? prevInfo.continued : (prevInfo.continued ? 1 : 0);
    const genInfoObj = Object.assign({}, prevInfo, hasGenParams || {}, {
      model: modelInfo.model_key,
      finish_reason: finishReason,
      ts: Date.now(),
      continued: prevCont + 1 + continuePasses,
      cached_tokens: totalCached,
      token_mode: (detailed.contextProfile && detailed.contextProfile.presetKey) || 'auto'
    });
    if (continueError) genInfoObj.continue_error = continueError;
    else delete genInfoObj.continue_error;

    db.run('UPDATE ai_messages SET content = ?, status = ?, tokens = ?, input_tokens = ?, output_tokens = ?, reasoning = ?, gen_info = ? WHERE id = ?',
      [combined, 'done', totalTokens, totalInput, totalOutput, combinedReasoning, JSON.stringify(genInfoObj), lastMsg.id]);
    db.run('UPDATE ai_conversations SET token_count = COALESCE(token_count, 0) + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [deltaTotal, conv.id]);
    saveDatabase();
    consumeQuota(db, user, { tokens: deltaTotal, cachedTokens: deltaCached, count: true, ownApi: modelInfo.is_own });
    return {
      messageId: lastMsg.id,
      content: combined,
      tokens: totalTokens,
      inputTokens: totalInput,
      outputTokens: totalOutput,
      cachedTokens: totalCached,
      reasoningTokens: usageAcc.reasoning_tokens || 0,
      reasoning: combinedReasoning,
      finishReason,
      continuePasses,
      continueError,
      genInfo: genInfoObj,
      aborted: false,
      model: modelInfo.model_key,
      quota: checkQuota(db, user).quota
    };
  } catch (err) {
    if (signal && signal.aborted) {
      if (appended) {
        const combined = prevContent + appended;
        db.run('UPDATE ai_messages SET content = ?, tokens = ?, status = ? WHERE id = ?',
          [combined, estimateTokens(combined), 'stopped', lastMsg.id]);
        saveDatabase();
        return {
          messageId: lastMsg.id,
          content: combined,
          tokens: estimateTokens(combined),
          inputTokens: Number(lastMsg.input_tokens) || 0,
          outputTokens: (Number(lastMsg.output_tokens) || 0) + estimateTokens(appended),
          cachedTokens: 0,
          reasoningTokens: 0,
          reasoning: String(lastMsg.reasoning || '') + appendedReasoning,
          aborted: true,
          model: modelInfo.model_key,
          quota: checkQuota(db, user).quota
        };
      }
      return {
        messageId: lastMsg.id,
        content: prevContent,
        tokens: Number(lastMsg.tokens) || estimateTokens(prevContent),
        inputTokens: Number(lastMsg.input_tokens) || 0,
        outputTokens: Number(lastMsg.output_tokens) || 0,
        cachedTokens: 0,
        reasoningTokens: 0,
        reasoning: String(lastMsg.reasoning || ''),
        aborted: true,
        model: modelInfo.model_key,
        quota: checkQuota(db, user).quota
      };
    }
    throw Object.assign(new Error(normalizeError(err)), { status: err.status || 502 });
  } finally {
    quotaSlot.release();
  }
}

/**
 * 滑动备选回复生成（复用 runCompletion 多轮自动续写与接缝去重，落库为 alternate_of=rootId, is_active=0）
 */
async function swipeRegenerateMessage(db, user, conv, targetMsgId, opts = {}) {
  markReplyStart(conv.id);
  try {
    return await swipeRegenerateMessageInner(db, user, conv, targetMsgId, opts);
  } finally {
    markReplyEnd(conv.id);
  }
}

async function swipeRegenerateMessageInner(db, user, conv, targetMsgId, opts = {}) {
  const settings = getSettings(db);
  if (String(settings.ai_enabled ?? '1') === '0') {
    throw Object.assign(new Error('AI 聊天功能暂未开放'), { status: 403 });
  }
  const target = queryOne(db, 'SELECT * FROM ai_messages WHERE id = ? AND conversation_id = ?', [targetMsgId, conv.id]);
  if (!target || target.role !== 'assistant') {
    throw Object.assign(new Error('消息不存在'), { status: 404 });
  }
  const branchId = target.branch_id || 0;
  const prevUser = queryOne(db, `SELECT * FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND id < ? AND role = 'user' ORDER BY id DESC LIMIT 1`,
    [conv.id, branchId, target.id]);
  if (!prevUser) throw Object.assign(new Error('找不到对应的用户消息'), { status: 400 });

  const modelInfo = resolveSlotModel(db, user.id, 'chat', conv.model);
  const quotaSlot = acquireQuotaSlot(db, user, { ownApi: modelInfo.is_own });
  if (!quotaSlot.ok) throw Object.assign(new Error(quotaSlot.reason), { status: 429 });

  try {
    const { embCfg, queryEmbedding } = await embedUserMessage(db, conv, settings, prevUser.content);
    const detailed = buildContextDetailed(db, conv, prevUser.content, {
      excludeMsgId: prevUser.id,
      modelInfo,
      embCfg,
      queryEmbedding,
      speakerRoleId: target.speaker_role_id || undefined,
      tokenMode: opts.tokenMode
    });
    const rootId = target.alternate_of || target.id;
    const result = await runCompletion(db, user, conv, modelInfo, detailed.messages, Object.assign({}, opts, {
      speakerRoleId: target.speaker_role_id || undefined,
      countDelta: 0,
      alternateOf: rootId,
      isActive: 0,
      contextProfile: detailed.contextProfile,
      worldBookTokens: detailed.worldBookTokens
    }), quotaSlot);
    return Object.assign({}, result, { alternate_of: rootId });
  } finally {
    quotaSlot.release();
  }
}

/**
 * 重新生成：以目标 assistant 消息的前一条用户消息为输入，追加一条新回复
 */
async function regenerateMessage(db, user, conv, targetMsgId, opts = {}) {
  markReplyStart(conv.id);
  try {
    return await regenerateMessageInner(db, user, conv, targetMsgId, opts);
  } finally {
    markReplyEnd(conv.id);
  }
}

async function regenerateMessageInner(db, user, conv, targetMsgId, opts = {}) {
  const settings = getSettings(db);
  if (String(settings.ai_enabled ?? '1') === '0') {
    throw Object.assign(new Error('AI 聊天功能暂未开放'), { status: 403 });
  }
  const modelInfo = resolveSlotModel(db, user.id, 'chat', conv.model);
  const quotaSlot = acquireQuotaSlot(db, user, { ownApi: modelInfo.is_own });
  if (!quotaSlot.ok) throw Object.assign(new Error(quotaSlot.reason), { status: 429 });

  try {
    const target = queryOne(db, 'SELECT * FROM ai_messages WHERE id = ? AND conversation_id = ?', [targetMsgId, conv.id]);
    if (!target || target.role !== 'assistant') {
      throw Object.assign(new Error('消息不存在或无法重新生成'), { status: 404 });
    }
    const branchId = target.branch_id || 0;
    const prevUser = queryOne(db, `SELECT * FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND id < ? AND role = 'user' ORDER BY id DESC LIMIT 1`,
      [conv.id, branchId, target.id]);
    if (!prevUser) throw Object.assign(new Error('找不到对应的用户消息'), { status: 400 });

    // 与 sendMessage 一致：重新生成同样做向量记忆/RAG 检索；群聊保留原说话人
    const { embCfg, queryEmbedding } = await embedUserMessage(db, conv, settings, prevUser.content);
    const detailed = buildContextDetailed(db, conv, prevUser.content, {
      excludeMsgId: prevUser.id,
      modelInfo,
      embCfg,
      queryEmbedding,
      speakerRoleId: target.speaker_role_id || undefined,
      tokenMode: opts.tokenMode
    });

    // 重生成不新增用户消息，仅追加一条 AI 回复 → +1
    return await runCompletion(db, user, conv, modelInfo, detailed.messages,
      Object.assign({}, opts, { speakerRoleId: target.speaker_role_id || undefined, countDelta: 1, contextProfile: detailed.contextProfile, worldBookTokens: detailed.worldBookTokens }), quotaSlot);
  } finally {
    quotaSlot.release();
  }
}

/**
 * 预测用户接下来最可能发送的 N 条消息（RP-Hub / SillyTavern「建议回复」式）
 * 轻量上下文：仅取当前分支最近若干条历史 + 角色简介，低 max_tokens、非流式，
 * 要求模型严格输出 JSON 字符串数组；不落库、不触发记忆，仅按实际用量计配额。
 * @returns {Promise<{suggestions: string[]}>}
 */
async function predictReplies(db, user, conv, opts = {}) {
  const settings = getSettings(db);
  if (String(settings.ai_enabled ?? '1') === '0') {
    throw Object.assign(new Error('AI 聊天功能暂未开放'), { status: 403 });
  }
  if (String(settings.ai_predict_enabled ?? '1') === '0') {
    throw Object.assign(new Error('预测功能已被管理员关闭'), { status: 403 });
  }
  const modelInfo = resolveUtilityModel(db, user.id, conv.model);
  const quotaCheck = checkQuota(db, user, { ownApi: modelInfo.is_own });
  if (!quotaCheck.ok) throw Object.assign(new Error(quotaCheck.reason), { status: 429 });

  const count = Math.min(Math.max(parseInt(settings.ai_predict_count, 10) || 3, 1), 5);
  const branchId = conv.current_branch_id || 0;
  const history = queryAll(db, `SELECT role, content, speaker_role_id FROM ai_messages
    WHERE conversation_id = ? AND branch_id = ? AND status = 'done' ORDER BY id DESC LIMIT 6`,
  [conv.id, branchId]).reverse();
  if (!history.length) return { suggestions: [] };

  // 角色简介（群聊取会话标题即可，单聊附带角色名/性格，帮助预测贴合语境）
  let roleBrief = '';
  const speakerNames = {};
  if (!conv.is_group && conv.role_id) {
    const role = queryOne(db, 'SELECT name, personality, scenario FROM ai_roles WHERE id = ?', [conv.role_id]);
    if (role) {
      roleBrief = '正在对话的角色：' + (role.name || '') +
        (role.personality ? '。性格：' + String(role.personality).slice(0, 140) : '') +
        (role.scenario ? '。场景：' + String(role.scenario).slice(0, 140) : '');
    }
  } else if (conv.is_group) {
    // 群聊：一次性解析说话人角色名，用于对话记录标注
    queryAll(db, 'SELECT id, name FROM ai_roles').forEach(r => { speakerNames[r.id] = r.name; });
  }

  const transcript = history.map(m => {
    const who = m.role === 'user' ? '用户' : (speakerNames[m.speaker_role_id] || 'AI');
    const clean = m.role === 'user' ? String(m.content || '') : stripThinkBlocks(m.content);
    return who + '：' + clean.slice(0, 240);
  }).join('\n');

  // 本轮重点：明确最近一条 AI 回复与用户上一句，避免建议脱离当前楼层
  const lastAi = history.filter(m => m.role !== 'user').pop();
  const lastUser = history.filter(m => m.role === 'user').pop();
  const focusLines = [];
  if (lastUser) focusLines.push('用户上一句：' + String(lastUser.content || '').slice(0, 200));
  if (lastAi) focusLines.push('AI 最新回复：' + stripThinkBlocks(lastAi.content).slice(0, 320));

  const askCount = Math.min(count + 2, 6); // 多要两条候选，过滤掉与用户已说过的话重复后仍有足够可用条目
  const sys = '你是 RP 对话预测助手。站在【用户】的立场，预测用户看到 AI 最新回复后接下来最可能发送的消息。' +
    '要求：' +
    '1) 紧扣【本轮重点】与最近一两轮的具体内容（回应对方刚说的话、追问细节、推进剧情），不要写放之四海皆准的套话；' +
    '2) 严禁复用、改写或概括用户已经说过的话；' +
    '3) 每条口语化、第一人称，不超过 30 字，可用括号写简短动作，但不要旁白解说；' +
    '4) ' + askCount + ' 条之间意图要不同（如追问信息、情绪或立场表达、主动推进剧情、轻微岔开话题），不要近义改写；' +
    '5) 符合当前角色性格与该角色所在场景，不要 OOC。' +
    '只输出一个 JSON 字符串数组，形如 ["...","..."]，不要任何解释或多余文字。';
  const messages = [
    { role: 'system', content: sys + (roleBrief ? '\n' + roleBrief : '') },
    { role: 'user', content: '以下是当前对话记录（越靠后越新）：\n' + transcript +
      (focusLines.length ? '\n\n【本轮重点】\n' + focusLines.join('\n') : '') +
      '\n\n请预测用户看到 AI 最新回复后，接下来最可能发送的 ' + askCount + ' 条消息（JSON 数组）：' }
  ];

  let full = '';
  let usage = null;
  try {
    const result = await callChatCompletion(modelInfo, messages, {
      stream: false,
      signal: opts.signal,
      timeout: 30000,
      genParams: { temperature: 0.7, max_tokens: 200 }
    });
    full = result.content || '';
    usage = result.usage || null;
  } catch (err) {
    if (opts.signal && opts.signal.aborted) return { suggestions: [] };
    throw Object.assign(new Error(normalizeError(err)), { status: 502 });
  }

  const suggestions = parseSuggestions(full, count, {
    // 最近用户已发过的内容：形态不同的近义改写也一起挡掉
    blocklist: history.filter(m => m.role === 'user').slice(-6).map(m => String(m.content || ''))
  });
  const inputTokens = usage ? usage.prompt_tokens : estimateTokens(messages.map(m => m.content).join('\n'));
  const outputTokens = usage ? usage.completion_tokens : estimateTokens(full);
  const cachedTokens = usage ? (usage.cached_tokens || 0) : 0;
  consumeQuota(db, user, { tokens: inputTokens + outputTokens, cachedTokens, count: false, ownApi: modelInfo.is_own });
  return { suggestions };
}

// 从模型输出中稳健提取字符串数组（容忍 ```json 包裹、前后缀噪声、逐行输出等）
function parseSuggestions(text, count, opts = {}) {
  const block = (opts.blocklist || []).map(x => String(x || '')).filter(Boolean);
  const raw = String(text || '').trim();
  if (!raw) return [];
  let arr = null;
  const m = raw.match(/\[[\s\S]*\]/);
  if (m) { try { arr = JSON.parse(m[0]); } catch (e) { arr = null; } }
  if (!Array.isArray(arr)) {
    // JSON 被截断时的兜底：只捞成对的引号片段，绝不把半截 JSON 当成一条建议
    const quoted = [];
    const re = /["“]([^"“”]{1,80})["”]/g;
    let hit = null;
    while ((hit = re.exec(raw)) !== null) quoted.push(hit[1]);
    if (quoted.length) {
      arr = quoted;
    } else {
      arr = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '')
        .split('\n').map(s => s.trim())
        .filter(Boolean)
        .map(s => s.replace(/^[\d\-.、)）*\s]+/, '').replace(/^["'\u201c\u201d]+|["'\u201c\u201d]+$/g, ''))
        .filter(s => s && !/^[\[\]{}]+$/.test(s));
    }
  }
  const seen = {};
  return arr
    .map(s => String(typeof s === 'string' ? s : (s && s.content) || '').trim().slice(0, 60))
    .filter(s => {
      if (!s || seen[s.toLowerCase()]) return false;
      if (block.length && block.some(b => isSimilarText(s, b))) return false; // 与用户刚说过的话雷同
      seen[s.toLowerCase()] = 1;
      return true;
    })
    .slice(0, count);
}

// 归一化：去掉空白、标点、引号、装饰符号，只留实义字符
function normReplyText(s) {
  return String(s || '').toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。！？、；："'“”‘’（）()\[\]{}<>《》~～·…—\-—_*^`|\\/]/g, '');
}

// 两条建议是否与用户已发内容重复：完全相同 / 互相包含 / 字符或二元组重合度过高
// 覆盖「换个语序讲同一句」的改写，但不误伤只是用词有交集的正常回复
function isSimilarText(a, b) {
  const x = normReplyText(a), y = normReplyText(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const shortLen = Math.min(x.length, y.length);
  const longLen = Math.max(x.length, y.length);
  if (shortLen >= 4 && (x.includes(y) || y.includes(x))) return true;
  if (shortLen < 4) return false;
  if (shortLen / longLen < 0.55) return false; // 长度差太多，多半不是同一句改写

  const setX = new Set(Array.from(x));
  const setY = new Set(Array.from(y));
  const small = setX.size <= setY.size ? setX : setY;
  const big = setX.size <= setY.size ? setY : setX;
  let common = 0;
  small.forEach(ch => { if (big.has(ch)) common++; });
  if (common / small.size >= 0.8) return true; // 字符重合度：容忍语序调整

  if (shortLen < 5) return false;
  const grams = (str) => {
    const set = new Set();
    for (let i = 0; i < str.length - 1; i++) set.add(str.slice(i, i + 2));
    return set;
  };
  const A = grams(x), B = grams(y);
  let hit = 0;
  A.forEach(g => { if (B.has(g)) hit++; });
  return hit / A.size >= 0.7;
}

// 判断某会话（或默认）解析出的模型是否为用户自填模型（走自己的 API，不受站内配额限制）
function isOwnModel(db, userId, convModel) {
  const m = resolveModel(db, userId, convModel);
  return !!(m && m.is_own);
}

module.exports = {
  createConversation, getOwnConversation, renameConversation, deleteConversation,
  pinConversation, pinMessage, autoGenerateTitle, getAttachmentDir,
  updateGroup, getOwnMessage, deleteMessage, editMessage,
  forkConversation, switchBranch, deleteBranch,
  sendMessage, regenerateMessage, continueMessage, swipeRegenerateMessage, groupReply,
  extractGenParams, predictReplies, isOwnModel,
  normalizeFinishReason, isLengthTruncated, dedupeContinueOverlap, buildContinueMessages,
  parseAutoContinueMax
};
