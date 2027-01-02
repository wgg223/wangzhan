/**
 * AI 聊天统一剧情导入导出服务
 * 支持格式：
 *  - RP-Hub 全部分支剧情 `.jsonl`（type: "rp-hub-branch-chat", version: 1）
 *  - RP-Hub 单分支 `.jsonl`
 *  - SillyTavern 标准 `.jsonl` / JSON 数组
 *  - 本站 `.json`（兼容旧版扁平 messages 与新版 v2 多分支 branches）
 *  - Markdown 剧本（md）与纯文本（txt）
 *
 * 安全红线：
 *  - 严格限制分支数、总消息数、单条字符数、总字符数
 *  - 导出时仅查询当前用户可见角色（is_official = 1 OR user_id = ?）
 *  - 导入全程 SQLite 事务包裹，失败自动回滚，杜绝半截脏会话
 *  - 统一使用 RFC 5987 编码 Content-Disposition，防中文文件名乱码与响应头注入
 */
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');
const { estimateTokens } = require('./utils');
const rpService = require('./rp');

const RP_HUB_BRANCH_EXPORT_TYPE = 'rp-hub-branch-chat';
const RP_HUB_BRANCH_EXPORT_VERSION = 1;
const RP_HUB_MAIN_BRANCH_ID = 'main';

const MAX_IMPORT_BRANCHES = 50;
const MAX_IMPORT_MESSAGES = 5000;
const MAX_MSG_CHARS = 200000;
const MAX_TOTAL_CHARS = 20 * 1024 * 1024;
const VALID_EXPORT_FORMATS = ['md', 'txt', 'json', 'jsonl', 'st_jsonl'];

function httpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/**
 * 构造安全且兼容中文的 RFC 5987 Content-Disposition 响应头
 */
function buildContentDisposition(baseName, ext) {
  const safeBase = String(baseName || 'chat')
    .replace(/[\\/:*?"<>|\r\n\0]+/g, '_')
    .trim()
    .slice(0, 60) || 'chat';
  const safeExt = String(ext || 'txt').replace(/[^a-zA-Z0-9._-]+/g, '').replace(/^\.+/, '');
  const fullName = safeExt ? `${safeBase}.${safeExt}` : safeBase;
  const asciiFallback = fullName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || `chat.${safeExt || 'txt'}`;
  const encoded = encodeURIComponent(fullName).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function normalizeRole(raw) {
  const r = String(raw || '').trim().toLowerCase();
  if (r === 'assistant' || r === 'ai' || r === 'bot' || r === 'model') return 'assistant';
  if (r === 'system') return 'system';
  return 'user';
}

function normalizeImportedMessage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  let content = '';
  if (typeof raw.content === 'string') content = raw.content;
  else if (typeof raw.mes === 'string') content = raw.mes;
  else if (Array.isArray(raw.content)) {
    content = raw.content.map(p => (p && p.type === 'text' ? String(p.text || '') : '')).filter(Boolean).join('\n');
  }
  content = String(content || '').trim();
  if (!content) return null;
  if (content.length > MAX_MSG_CHARS) content = content.slice(0, MAX_MSG_CHARS);

  let role = 'user';
  if (raw.role !== undefined && raw.role !== null && raw.role !== '') {
    role = normalizeRole(raw.role);
  } else if (raw.is_user === true) {
    role = 'user';
  } else if (raw.is_system === true) {
    role = 'system';
  } else if (raw.is_user === false) {
    role = 'assistant';
  }

  let reasoning = '';
  if (typeof raw.reasoning === 'string') reasoning = raw.reasoning;
  else if (typeof raw.reasoning_content === 'string') reasoning = raw.reasoning_content;
  else if (raw.extra && typeof raw.extra.reasoning === 'string') reasoning = raw.extra.reasoning;
  reasoning = reasoning.slice(0, 100000);

  const model = String(raw.model || (raw.extra && raw.extra.model) || '').slice(0, 100);
  const createdRaw = raw.created_at || raw.send_date || raw.timestamp || null;
  const created_at = createdRaw ? String(createdRaw).slice(0, 40) : null;

  return { role, content, reasoning, model, created_at };
}

function stripExt(filename) {
  return String(filename || '').replace(/\.(jsonl|json|ndjson)$/i, '').replace(/_全部分支_chat$/i, '').trim();
}

function parseJsonlRecords(rawText) {
  const lines = String(rawText || '').split(/\r?\n/);
  const records = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === 'object') records.push(obj);
    } catch (e) {
      // 跳过无效行，但若首行即坏格式会在后续校验报错
    }
  }
  return records;
}

function enforceImportLimits(branches) {
  if (!Array.isArray(branches) || !branches.length) {
    throw httpError('未找到可导入的有效剧情消息', 400);
  }
  if (branches.length > MAX_IMPORT_BRANCHES) {
    throw httpError(`分支数量超过上限（最多 ${MAX_IMPORT_BRANCHES} 个）`, 400);
  }
  let totalMessages = 0;
  let totalChars = 0;
  for (const b of branches) {
    const msgs = Array.isArray(b.messages) ? b.messages : [];
    totalMessages += msgs.length;
    if (totalMessages > MAX_IMPORT_MESSAGES) {
      throw httpError(`消息总数超过上限（最多 ${MAX_IMPORT_MESSAGES} 条）`, 400);
    }
    for (const m of msgs) {
      totalChars += String(m.content || '').length + String(m.reasoning || '').length;
      if (totalChars > MAX_TOTAL_CHARS) {
        throw httpError('导入剧情总文本体积超过 20MB 安全上限', 400);
      }
    }
  }
  if (totalMessages === 0) {
    throw httpError('文件中没有有效的非空消息', 400);
  }
}

/**
 * 权威解析器：自动识别 RP-Hub 多分支 .jsonl / 单分支 .jsonl / SillyTavern .jsonl / 本站 .json
 */
function parseStoryImport(payload, filenameArg) {
  if (!payload || typeof payload !== 'object') {
    throw httpError('无效的导入请求', 400);
  }
  const filename = String(filenameArg || payload.filename || '').slice(0, 160);
  const defaultTitle = stripExt(filename) || '导入的对话';

  let rawText = typeof payload.raw_text === 'string' ? payload.raw_text : null;
  if (rawText !== null && rawText.length > MAX_TOTAL_CHARS * 2) {
    throw httpError('导入文件文本超过安全上限', 400);
  }

  let jsonObj = null;
  if (rawText !== null) {
    const trimmed = rawText.trim();
    if (!trimmed) throw httpError('导入文件内容为空', 400);
    try {
      jsonObj = JSON.parse(trimmed);
    } catch (e) {
      jsonObj = null;
    }
  } else {
    jsonObj = payload;
  }

  // 1) 本站 JSON（兼容 v1 扁平 messages 与 v2 多分支 branches）
  if (jsonObj && !Array.isArray(jsonObj) && jsonObj.chat_export && (Array.isArray(jsonObj.messages) || Array.isArray(jsonObj.branches))) {
    const title = String(jsonObj.title || defaultTitle).trim().slice(0, 100) || '导入的对话';
    const characterName = String((jsonObj.character && jsonObj.character.name) || jsonObj.characterName || '').trim().slice(0, 100);

    if (Array.isArray(jsonObj.branches) && jsonObj.branches.length > 0) {
      const branches = jsonObj.branches.map((b, idx) => {
        const bId = String(b && b.id ? b.id : (idx === 0 ? RP_HUB_MAIN_BRANCH_ID : `b_${idx}`)).trim().slice(0, 64);
        const bName = String((b && b.name) || (bId === RP_HUB_MAIN_BRANCH_ID ? '主线' : `分支 ${idx}`)).trim().slice(0, 60);
        const bParent = bId === RP_HUB_MAIN_BRANCH_ID ? null : String((b && b.parentId) || RP_HUB_MAIN_BRANCH_ID);
        const msgs = (Array.isArray(b && b.messages) ? b.messages : []).map(normalizeImportedMessage).filter(Boolean);
        return { id: bId, name: bName, parentId: bParent, messages: msgs };
      });
      enforceImportLimits(branches);
      const activeBranchId = branches.some(b => b.id === String(jsonObj.activeBranchId || ''))
        ? String(jsonObj.activeBranchId)
        : branches[0].id;
      return { format: 'json_branches', title, characterName, activeBranchId, branches };
    }

    const msgs = jsonObj.messages.map(normalizeImportedMessage).filter(Boolean);
    const branches = [{ id: RP_HUB_MAIN_BRANCH_ID, name: '主线', parentId: null, messages: msgs }];
    enforceImportLimits(branches);
    return { format: 'json', title, characterName, activeBranchId: RP_HUB_MAIN_BRANCH_ID, branches };
  }

  // 2) JSONL（RP-Hub 全部分支 / RP-Hub 单分支 / SillyTavern 标准 JSONL）或 JSON 对象数组
  const records = Array.isArray(jsonObj)
    ? jsonObj
    : (rawText !== null ? parseJsonlRecords(rawText) : []);
  if (!records.length) {
    throw httpError('无效的聊天记录文件（支持 RP-Hub .jsonl、SillyTavern .jsonl、本站 .json）', 400);
  }

  // 2a) RP-Hub 全部分支剧情 .jsonl（v1）
  const first = records[0];
  if (first && first.type === RP_HUB_BRANCH_EXPORT_TYPE) {
    const version = Number(first.version);
    if (version !== RP_HUB_BRANCH_EXPORT_VERSION) {
      throw httpError(`不支持的 RP-Hub 分支剧情版本：${first.version}`, 400);
    }
    if (!Array.isArray(first.branches) || !first.branches.length) {
      throw httpError('RP-Hub 分支剧情清单缺少 branches 信息', 400);
    }
    if (first.branches.length > MAX_IMPORT_BRANCHES) {
      throw httpError(`分支数量超过上限（最多 ${MAX_IMPORT_BRANCHES} 个）`, 400);
    }
    const msgsByBranch = new Map();
    for (let i = 1; i < records.length; i++) {
      const rec = records[i];
      const bId = String((rec && rec.branchId) || '').trim();
      if (!bId || !Array.isArray(rec.messages)) {
        throw httpError('RP-Hub 分支剧情数据行不完整', 400);
      }
      if (msgsByBranch.has(bId)) {
        throw httpError(`RP-Hub 分支「${bId}」重复`, 400);
      }
      msgsByBranch.set(bId, rec.messages.map(normalizeImportedMessage).filter(Boolean));
    }

    const branches = first.branches.map((meta, idx) => {
      const bId = String((meta && meta.id) || (idx === 0 ? RP_HUB_MAIN_BRANCH_ID : `b_${idx}`)).trim().slice(0, 64);
      if (!msgsByBranch.has(bId)) {
        throw httpError(`缺少分支「${(meta && meta.name) || bId}」的剧情消息`, 400);
      }
      const bName = String((meta && meta.name) || (bId === RP_HUB_MAIN_BRANCH_ID ? '主线' : `分支 ${idx}`)).trim().slice(0, 60);
      const bParent = bId === RP_HUB_MAIN_BRANCH_ID ? null : String((meta && meta.parentId) || RP_HUB_MAIN_BRANCH_ID);
      return {
        id: bId,
        name: bName,
        parentId: bParent,
        messages: msgsByBranch.get(bId)
      };
    });
    enforceImportLimits(branches);
    const activeBranchId = branches.some(b => b.id === String(first.activeBranchId || ''))
      ? String(first.activeBranchId)
      : (branches.some(b => b.id === RP_HUB_MAIN_BRANCH_ID) ? RP_HUB_MAIN_BRANCH_ID : branches[0].id);
    const characterName = String(first.characterName || '').trim().slice(0, 100);
    const title = String(first.title || (characterName ? `${characterName} · 导入剧情` : defaultTitle)).trim().slice(0, 100);
    return { format: 'rp_hub_jsonl', title, characterName, activeBranchId, branches };
  }

  // 2b) SillyTavern .jsonl / RP-Hub 单分支 .jsonl / 对象数组
  let characterName = '';
  let format = 'jsonl';
  const msgs = [];
  records.forEach((obj, idx) => {
    if (!obj || typeof obj !== 'object') return;
    if (idx === 0 && (obj.chat_metadata || (obj.user_name && obj.character_name)) && obj.mes === undefined && obj.content === undefined) {
      characterName = String(obj.character_name || '').trim().slice(0, 100);
      format = 'st_jsonl';
      return;
    }
    if (!characterName && obj.character_name) {
      characterName = String(obj.character_name).trim().slice(0, 100);
    }
    if (obj.is_user !== undefined || obj.mes !== undefined) format = 'st_jsonl';
    const norm = normalizeImportedMessage(obj);
    if (norm) msgs.push(norm);
  });
  const branches = [{ id: RP_HUB_MAIN_BRANCH_ID, name: '主线', parentId: null, messages: msgs }];
  enforceImportLimits(branches);
  return { format, title: defaultTitle || '导入的对话', characterName, activeBranchId: RP_HUB_MAIN_BRANCH_ID, branches };
}

function findLongestCommonPrefix(mainMsgs, branchMsgs) {
  const max = Math.min(mainMsgs.length, branchMsgs.length);
  let i = 0;
  while (i < max) {
    if (mainMsgs[i].role !== branchMsgs[i].role || mainMsgs[i].content !== branchMsgs[i].content) break;
    i++;
  }
  return i;
}

/**
 * 事务化将规范化剧情结构写入 SQLite（主线入 branch_id=0，子分支写入 ai_branches + 增量消息）
 */
function importStoryToDb(db, user, parsed) {
  if (!db || !user || !parsed || !Array.isArray(parsed.branches)) {
    throw httpError('无效的剧情导入数据', 400);
  }
  enforceImportLimits(parsed.branches);

  let roleId = null;
  if (parsed.characterName) {
    const role = queryOne(db, 'SELECT id FROM ai_roles WHERE LOWER(name) = LOWER(?) AND (is_official = 1 OR user_id = ?)',
      [parsed.characterName, user.id]);
    if (role) roleId = role.id;
  }

  const mainIdx = Math.max(0, parsed.branches.findIndex(b => b.id === RP_HUB_MAIN_BRANCH_ID));
  const mainBranch = parsed.branches[mainIdx];
  const subBranches = parsed.branches.filter((_, idx) => idx !== mainIdx);
  const title = String(parsed.title || '导入的对话').trim().slice(0, 100) || '导入的对话';

  let convId = null;
  let totalInserted = 0;
  let branchCount = 1;
  let activeDbBranchId = 0;

  db.run('BEGIN');
  try {
    db.run('INSERT INTO ai_conversations (user_id, role_id, title, current_branch_id) VALUES (?, ?, ?, 0)',
      [user.id, roleId, title]);
    const created = queryOne(db, 'SELECT id FROM ai_conversations WHERE id = last_insert_rowid()');
    convId = created && created.id;
    if (!convId) throw new Error('创建会话失败');

    const insertMsg = (branchId, m) => {
      const createdAt = m.created_at || null;
      if (createdAt) {
        db.run(`INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, model, reasoning, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'done', ?)`,
        [convId, branchId, m.role, m.content, estimateTokens(m.content), m.model || '', m.reasoning || '', createdAt]);
      } else {
        db.run(`INSERT INTO ai_messages (conversation_id, branch_id, role, content, tokens, model, reasoning, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'done')`,
        [convId, branchId, m.role, m.content, estimateTokens(m.content), m.model || '', m.reasoning || '']);
      }
      const row = queryOne(db, 'SELECT id FROM ai_messages WHERE id = last_insert_rowid()');
      totalInserted++;
      return { id: row ? row.id : 0, role: m.role, content: m.content };
    };

    const mainInserted = [];
    for (const m of mainBranch.messages) {
      mainInserted.push(insertMsg(0, m));
    }

    for (const sub of subBranches) {
      const commonLen = findLongestCommonPrefix(mainInserted, sub.messages);
      const parentMsgId = commonLen > 0 ? mainInserted[commonLen - 1].id : 0;
      const tailMsgs = commonLen > 0 ? sub.messages.slice(commonLen) : sub.messages;
      db.run('INSERT INTO ai_branches (conversation_id, name, parent_message_id) VALUES (?, ?, ?)',
        [convId, String(sub.name || '分支').slice(0, 60), parentMsgId]);
      const brRow = queryOne(db, 'SELECT id FROM ai_branches WHERE id = last_insert_rowid()');
      const dbBranchId = brRow ? brRow.id : 0;
      if (!dbBranchId) continue;
      branchCount++;
      for (const m of tailMsgs) {
        insertMsg(dbBranchId, m);
      }
      if (sub.id === parsed.activeBranchId) activeDbBranchId = dbBranchId;
    }

    db.run('UPDATE ai_conversations SET current_branch_id = ?, message_count = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [activeDbBranchId, mainInserted.length, convId]);
    db.run('COMMIT');
  } catch (err) {
    try { db.run('ROLLBACK'); } catch (rbErr) { /* ignore */ }
    throw err;
  }

  saveDatabase();
  const full = queryOne(db, 'SELECT * FROM ai_conversations WHERE id = ?', [convId]);
  return {
    conversation: full,
    format: parsed.format,
    branchCount,
    messageCount: totalInserted
  };
}

function getMsgWordCount(msgs) {
  return (msgs || []).reduce((sum, m) => sum + String((m && m.content) || '').length, 0);
}

function formatMessageForRpHub(m, personaName, roleMap, convRoleName) {
  const out = {
    role: m.role === 'assistant' ? 'assistant' : (m.role === 'system' ? 'system' : 'user'),
    name: m.role === 'user' ? personaName : (roleMap[m.speaker_role_id] || convRoleName),
    content: String(m.content || ''),
    timestamp: m.created_at || null
  };
  if (m.reasoning) out.reasoning = String(m.reasoning);
  if (m.model) out.model = String(m.model);
  return out;
}

/**
 * 完整导出会话（严格限定当前用户可见角色，杜绝跨用户泄露私有角色名）
 * 返回：{ contentType, filename, disposition, body }
 */
function exportConversationStory(db, user, conv, rawFormat) {
  const format = VALID_EXPORT_FORMATS.includes(String(rawFormat || '').toLowerCase())
    ? String(rawFormat).toLowerCase()
    : 'md';

  // 严格按可见范围查询角色，杜绝全表扫出他人私有角色名
  const roleMap = {};
  queryAll(db, 'SELECT id, name FROM ai_roles WHERE is_official = 1 OR user_id = ?', [user.id])
    .forEach(r => { roleMap[r.id] = r.name; });
  const persona = rpService.resolvePersona(db, user.id, conv.id);
  const convRoleName = conv.role_id ? (roleMap[conv.role_id] || 'AI') : 'AI';
  const convRole = conv.role_id
    ? queryOne(db, 'SELECT id, name, description, personality, scenario, greeting, examples, system_prompt, avatar FROM ai_roles WHERE id = ? AND (is_official = 1 OR user_id = ?)', [conv.role_id, user.id])
    : null;

  const activeDbBranchId = conv.current_branch_id || 0;
  const baseName = String(conv.title || convRoleName || 'chat').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 60) || 'chat';
  const msgCols = 'id, branch_id, role, content, model, speaker_role_id, reasoning, created_at';

  const mainRows = queryAll(db,
    `SELECT ${msgCols} FROM ai_messages WHERE conversation_id = ? AND branch_id = 0 AND (is_active = 1 OR is_active IS NULL) ORDER BY id ASC`,
    [conv.id]);
  const branchRows = queryAll(db,
    'SELECT id, name, parent_message_id, created_at FROM ai_branches WHERE conversation_id = ? ORDER BY id ASC',
    [conv.id]);

  // 为每个分支重建完整剧情链（RP-Hub / 本站 v2 JSON 需要每个分支独立完整）
  const fullBranches = [{
    id: RP_HUB_MAIN_BRANCH_ID,
    dbId: 0,
    name: '主线',
    parentId: null,
    createdAt: conv.created_at || null,
    rawMessages: mainRows
  }];
  branchRows.forEach(br => {
    const parentId = Number(br.parent_message_id) || 0;
    const prefix = parentId > 0 ? mainRows.filter(m => m.id <= parentId) : [];
    const tail = queryAll(db,
      `SELECT ${msgCols} FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND (is_active = 1 OR is_active IS NULL) ORDER BY id ASC`,
      [conv.id, br.id]);
    fullBranches.push({
      id: `branch-${br.id}`,
      dbId: br.id,
      name: br.name || `分支 ${br.id}`,
      parentId: RP_HUB_MAIN_BRANCH_ID,
      createdAt: br.created_at || null,
      rawMessages: prefix.concat(tail)
    });
  });

  const activeEntry = fullBranches.find(b => b.dbId === activeDbBranchId) || fullBranches[0];
  const activeMsgs = activeEntry.rawMessages;

  if (format === 'jsonl') {
    const branchChats = fullBranches.map(b => ({
      branchId: b.id,
      messages: b.rawMessages.map(m => formatMessageForRpHub(m, persona.name, roleMap, convRoleName))
    }));
    const branchMeta = fullBranches.map((b, i) => ({
      id: b.id,
      name: b.name,
      parentId: b.parentId,
      createdAt: b.createdAt,
      floorCount: branchChats[i].messages.length,
      messageCount: branchChats[i].messages.length,
      wordCount: getMsgWordCount(branchChats[i].messages)
    }));
    const manifest = {
      type: RP_HUB_BRANCH_EXPORT_TYPE,
      version: RP_HUB_BRANCH_EXPORT_VERSION,
      characterName: convRoleName,
      title: conv.title || '',
      exportedAt: new Date().toISOString(),
      activeBranchId: activeEntry.id,
      branches: branchMeta
    };
    const body = [manifest].concat(branchChats).map(r => JSON.stringify(r)).join('\n');
    return {
      contentType: 'application/x-ndjson; charset=utf-8',
      disposition: buildContentDisposition(`${baseName}_全部分支_chat`, 'jsonl'),
      body
    };
  }

  if (format === 'st_jsonl') {
    const header = {
      user_name: persona.name,
      character_name: convRoleName,
      create_date: conv.created_at || new Date().toISOString(),
      chat_metadata: {
        title: conv.title || '',
        exported_from: 'this-web',
        branch_id: activeEntry.id
      }
    };
    const lines = [JSON.stringify(header)];
    activeMsgs.forEach(m => {
      const who = m.role === 'user' ? persona.name : (roleMap[m.speaker_role_id] || convRoleName);
      const entry = {
        name: who,
        is_user: m.role === 'user',
        is_system: m.role === 'system',
        send_date: m.created_at || '',
        mes: String(m.content || '')
      };
      if (m.reasoning || m.model) {
        entry.extra = {};
        if (m.reasoning) entry.extra.reasoning = String(m.reasoning);
        if (m.model) entry.extra.model = String(m.model);
      }
      lines.push(JSON.stringify(entry));
    });
    return {
      contentType: 'application/x-ndjson; charset=utf-8',
      disposition: buildContentDisposition(`${baseName}_st`, 'jsonl'),
      body: lines.join('\n')
    };
  }

  if (format === 'json') {
    const payload = {
      chat_export: true,
      version: 2,
      export_date: new Date().toISOString(),
      title: conv.title || '',
      branch_id: activeDbBranchId,
      activeBranchId: activeEntry.id,
      character: convRole ? {
        name: convRole.name,
        description: convRole.description || '',
        personality: convRole.personality || '',
        scenario: convRole.scenario || '',
        first_mes: convRole.greeting || '',
        mes_example: convRole.examples || '',
        system_prompt: convRole.system_prompt || '',
        avatar: convRole.avatar || ''
      } : null,
      branches: fullBranches.map(b => ({
        id: b.id,
        name: b.name,
        parentId: b.parentId,
        createdAt: b.createdAt,
        messages: b.rawMessages.map(m => formatMessageForRpHub(m, persona.name, roleMap, convRoleName))
      })),
      messages: activeMsgs.map(m => ({
        id: m.id,
        role: m.role,
        content: m.content,
        model: m.model || null,
        reasoning: m.reasoning || null,
        speaker_role_id: m.speaker_role_id || null,
        created_at: m.created_at || null
      }))
    };
    return {
      contentType: 'application/json; charset=utf-8',
      disposition: buildContentDisposition(baseName, 'json'),
      body: JSON.stringify(payload, null, 2)
    };
  }

  if (format === 'txt') {
    const lines = [`=== ${conv.title || '对话记录'} ===`, ''];
    activeMsgs.forEach(m => {
      const who = m.role === 'user' ? persona.name : (roleMap[m.speaker_role_id] || convRoleName);
      lines.push(`[${who}]`, String(m.content || '').replace(/<status>[\s\S]*?<\/status>/gi, '').trim(), '');
    });
    return {
      contentType: 'text/plain; charset=utf-8',
      disposition: buildContentDisposition(baseName, 'txt'),
      body: lines.join('\n')
    };
  }

  const mdLines = [`# ${conv.title || '对话剧本'}`, '', `> 主角人设：${persona.name} ｜ 角色：${convRoleName}`, ''];
  activeMsgs.forEach(m => {
    const who = m.role === 'user' ? persona.name : (roleMap[m.speaker_role_id] || convRoleName);
    const body = String(m.content || '').replace(/<status>[\s\S]*?<\/status>/gi, '').trim();
    mdLines.push(`### ${who}`, '', body, '');
  });
  return {
    contentType: 'text/markdown; charset=utf-8',
    disposition: buildContentDisposition(baseName, 'md'),
    body: mdLines.join('\n')
  };
}

module.exports = {
  RP_HUB_BRANCH_EXPORT_TYPE,
  RP_HUB_BRANCH_EXPORT_VERSION,
  RP_HUB_MAIN_BRANCH_ID,
  MAX_IMPORT_BRANCHES,
  MAX_IMPORT_MESSAGES,
  MAX_MSG_CHARS,
  MAX_TOTAL_CHARS,
  VALID_EXPORT_FORMATS,
  buildContentDisposition,
  parseStoryImport,
  importStoryToDb,
  exportConversationStory
};
