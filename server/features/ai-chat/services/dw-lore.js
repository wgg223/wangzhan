/**
 * <dw_lore> 动态世界书权威同步引擎（伴生表 ai_dw_lore_entries，零 ALTER TABLE）
 *
 * 净室实现：解析助手消息中的 <dw_lore>{JSON 行}</dw_lore> 指令块，
 * 按 (conversation_id, branch_id) 隔离持久化为 `[创世纪::本局::分类] 名称` 动态世界书条目，
 * 支持新增 / update (追加或 replace) / delete / aliases / ancestor / habitat / status / constant，
 * 并产出生命谱系与每楼层回执快照供沙盒 UI 卡片与原生回执条使用。
 */
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');

const DW_PREFIX = '[创世纪::本局::';
const MAX_CLIENT_ENTRIES = 200;
const MAX_ENTRY_CONTENT = 8000;
const SPECIES_CAT_RE = /^(生命|物种|生物|族群|谱系|种群|生灵|智慧生命)$/;
const VALID_CAT_RE = /^[\u4e00-\u9fa5A-Za-z0-9]{1,10}$/;
const VALID_STATES = ['存续', '绝迹', '失踪', '未明'];

const ensuredDbs = new WeakSet();

function ensureDwLoreTable(db) {
  if (!db || ensuredDbs.has(db)) return;
  db.run(`CREATE TABLE IF NOT EXISTS ai_dw_lore_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL,
    branch_id INTEGER NOT NULL DEFAULT 0,
    entry_key TEXT NOT NULL,
    category TEXT NOT NULL,
    name TEXT NOT NULL,
    comment TEXT NOT NULL,
    keys_json TEXT DEFAULT '[]',
    content TEXT DEFAULT '',
    ancestor TEXT DEFAULT '',
    habitat TEXT DEFAULT '',
    status TEXT DEFAULT '',
    constant INTEGER DEFAULT 0,
    source_msg_id INTEGER,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(conversation_id, branch_id, entry_key),
    FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
  )`);
  ensuredDbs.add(db);
}

function stripThinkForLore(text) {
  return String(text == null ? '' : text)
    .replace(/<(think|thinking|cot|thought)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .trim();
}

function safeParseJsonLine(line) {
  const s = String(line || '').trim();
  if (!s || s[0] !== '{') return null;
  try {
    return JSON.parse(s);
  } catch (e) {
    // 容错：部分模型漏掉字符串字段间的逗号
    try {
      const fixed = s.replace(/("(?:[^"\\]|\\.)*"|\]|true|false|null)\s+(?=")/g, '$1,');
      return JSON.parse(fixed);
    } catch (e2) {
      return null;
    }
  }
}

function toStringArray(v) {
  if (Array.isArray(v)) {
    return Array.from(new Set(v.map(x => String(x || '').trim()).filter(Boolean))).slice(0, 24);
  }
  if (typeof v === 'string' && v.trim()) {
    return Array.from(new Set(v.split(/[,，、;；]/).map(x => x.trim()).filter(Boolean))).slice(0, 24);
  }
  return [];
}

function makeEntryKey(cat, name) {
  return `${String(cat || '').trim()}::${String(name || '').trim()}`;
}

function makeComment(cat, name) {
  return `${DW_PREFIX}${String(cat || '').trim()}] ${String(name || '').trim()}`;
}

function buildEntryContent(rec) {
  const lines = [`[${rec.category}] ${rec.name}`];
  const meta = [];
  if (rec.status) meta.push(`存续：${rec.status}`);
  if (rec.habitat) meta.push(`栖地：${rec.habitat}`);
  if (rec.ancestor) meta.push(`祖先：${rec.ancestor}`);
  if (meta.length) lines.push(meta.join(' · '));
  if (rec.body) lines.push(rec.body);
  return lines.join('\n').slice(0, MAX_ENTRY_CONTENT);
}

/**
 * 解析全分支历史消息中的所有 <dw_lore> 块，返回归一化快照
 */
function parseDwLoreBlocks(messages = []) {
  const list = Array.isArray(messages) ? messages : [];
  const book = new Map(); // entryKey -> record
  const changesByMsgIndex = {};
  const changesByMsgId = {};
  const turnOps = {};
  const badFloors = [];
  let errors = 0;

  list.forEach((msg, idx) => {
    if (!msg || msg.role !== 'assistant') return;
    const raw = stripThinkForLore(msg.content);
    if (!raw || raw.toLowerCase().indexOf('<dw_lore') === -1) return;

    const msgId = msg.id != null ? String(msg.id) : null;
    const ops = [];
    let msgErrors = 0;
    const blocks = raw.match(/<dw_lore\b[^>]*>([\s\S]*?)<\/dw_lore\s*>/gi) || [];
    for (const block of blocks) {
      const inner = block.replace(/^<dw_lore\b[^>]*>/i, '').replace(/<\/dw_lore\s*>$/i, '');
      const lines = inner.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      for (const line of lines) {
        const obj = safeParseJsonLine(line);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
          errors += 1;
          msgErrors += 1;
          continue;
        }
        const opType = String(obj.type || obj.op || obj.action || '').trim();
        const cat = String(obj.cat || obj.category || (opType && !/^(update|delete|remove)$/i.test(opType) ? opType : '') || '').trim();
        const name = String(obj.name || obj.title || obj.key || '').trim().slice(0, 60);
        if (!name) {
          errors += 1;
          msgErrors += 1;
          continue;
        }

        const lowerOp = opType.toLowerCase();
        if (lowerOp === 'delete' || lowerOp === 'remove') {
          let removed = false;
          if (cat && book.has(makeEntryKey(cat, name))) {
            book.delete(makeEntryKey(cat, name));
            removed = true;
          } else {
            for (const [k, rec] of Array.from(book.entries())) {
              if (rec.name === name) { book.delete(k); removed = true; }
            }
          }
          ops.push({ op: 'delete', cat: cat || '记录', name, removed });
          continue;
        }

        if (lowerOp === 'update') {
          let targetKey = cat ? makeEntryKey(cat, name) : null;
          if (!targetKey || !book.has(targetKey)) {
            targetKey = null;
            for (const [k, rec] of book.entries()) {
              if (rec.name === name) { targetKey = k; break; }
            }
          }
          const bodyPatch = String(obj.content || obj.desc || obj.text || '').trim();
          const aliases = toStringArray(obj.aliases || obj.keys);
          const habitat = obj.habitat != null ? String(obj.habitat).trim().slice(0, 120) : null;
          const ancestor = obj.ancestor != null ? String(obj.ancestor).trim().slice(0, 120) : null;
          const statusRaw = obj.status || obj.state;
          const status = statusRaw && VALID_STATES.includes(String(statusRaw).trim()) ? String(statusRaw).trim() : null;
          const mode = String(obj.mode || 'append').toLowerCase();

          if (targetKey && book.has(targetKey)) {
            const cur = book.get(targetKey);
            if (bodyPatch) {
              cur.body = mode === 'replace'
                ? bodyPatch.slice(0, MAX_ENTRY_CONTENT)
                : [cur.body, bodyPatch].filter(Boolean).join('\n').slice(0, MAX_ENTRY_CONTENT);
            }
            if (aliases.length) cur.keys = Array.from(new Set([...cur.keys, ...aliases])).slice(0, 24);
            if (habitat !== null) cur.habitat = habitat;
            if (ancestor !== null) cur.ancestor = ancestor;
            if (status !== null) cur.status = status;
            if (obj.constant !== undefined) cur.constant = obj.constant ? 1 : 0;
            cur.content = buildEntryContent(cur);
            cur.source_msg_id = msg.id || cur.source_msg_id || null;
            ops.push({ op: 'update', cat: cur.category, name: cur.name, mode });
          } else {
            const fallbackCat = VALID_CAT_RE.test(cat) ? cat : '档案';
            const keys = Array.from(new Set([name, ...aliases])).slice(0, 24);
            const rec = {
              entry_key: makeEntryKey(fallbackCat, name),
              category: fallbackCat,
              name,
              comment: makeComment(fallbackCat, name),
              keys,
              body: bodyPatch.slice(0, MAX_ENTRY_CONTENT),
              ancestor: ancestor || '',
              habitat: habitat || '',
              status: status || (SPECIES_CAT_RE.test(fallbackCat) ? '存续' : ''),
              constant: obj.constant ? 1 : 0,
              source_msg_id: msg.id || null
            };
            rec.content = buildEntryContent(rec);
            book.set(rec.entry_key, rec);
            ops.push({ op: 'create', cat: rec.category, name: rec.name });
          }
          continue;
        }

        // 新增记录
        const finalCat = VALID_CAT_RE.test(cat) ? cat : '记录';
        const aliases = toStringArray(obj.aliases || obj.keys);
        const body = String(obj.content || obj.desc || obj.text || '').trim().slice(0, MAX_ENTRY_CONTENT);
        const ancestor = String(obj.ancestor || '').trim().slice(0, 120);
        const habitat = String(obj.habitat || '').trim().slice(0, 120);
        const statusRaw = String(obj.status || obj.state || '').trim();
        const status = VALID_STATES.includes(statusRaw) ? statusRaw : (SPECIES_CAT_RE.test(finalCat) ? '存续' : '');
        const entryKey = makeEntryKey(finalCat, name);
        const rec = {
          entry_key: entryKey,
          category: finalCat,
          name,
          comment: makeComment(finalCat, name),
          keys: Array.from(new Set([name, ...aliases])).slice(0, 24),
          body,
          ancestor,
          habitat,
          status,
          constant: obj.constant ? 1 : 0,
          source_msg_id: msg.id || null
        };
        rec.content = buildEntryContent(rec);
        book.set(entryKey, rec);
        ops.push({ op: 'create', cat: finalCat, name });
      }
    }

    if (msgErrors > 0) badFloors.push(idx + 1);
    if (ops.length) {
      turnOps[idx] = ops;
      const receipt = {
        count: ops.length,
        items: ops.map(o => ({
          op: o.op,
          cat: o.cat,
          name: o.name,
          label: o.op === 'delete' ? `删除 ${o.cat} · ${o.name}` : (o.op === 'update' ? `更新 ${o.cat} · ${o.name}` : `新增 ${o.cat} · ${o.name}`)
        }))
      };
      changesByMsgIndex[idx] = receipt;
      if (msgId) changesByMsgId[msgId] = receipt;
    }
  });

  const entries = Array.from(book.values()).map(rec => ({
    entry_key: rec.entry_key,
    category: rec.category,
    name: rec.name,
    comment: rec.comment,
    keys: rec.keys,
    content: rec.content,
    ancestor: rec.ancestor,
    habitat: rec.habitat,
    status: rec.status,
    constant: rec.constant,
    source_msg_id: rec.source_msg_id,
    scope: 'character',
    enabled: true
  }));

  const species = entries
    .filter(e => SPECIES_CAT_RE.test(e.category))
    .map(e => ({
      name: e.name,
      names: e.keys,
      habitat: e.habitat,
      parents: e.ancestor ? e.ancestor.split(/[,，、;；]/).map(s => s.trim()).filter(Boolean) : [],
      state: e.status || '存续',
      text: e.content.split('\n').slice(1).join('\n')
    }));

  const hasBirthSignal = list.some(m =>
    m && m.role === 'assistant' &&
    /(?:〖成就[｜|]初生|<ui_template_updates\b[^>]*>[\s\S]*?"生命"\s*:\s*"已诞生")/.test(stripThinkForLore(m.content))
  );
  const hasLifeEntry = Object.values(turnOps).some(ops =>
    ops.some(o => SPECIES_CAT_RE.test(o.cat) || o.name === '初生生命' || o.name === '初生细胞')
  );
  const firstPickIdx = list.findIndex(m => m && m.role === 'user' && /选择第一份生命的落点/.test(String(m.content || '')));
  const firstReply = firstPickIdx >= 0 ? list.slice(firstPickIdx + 1).find(m => m && m.role === 'assistant' && m.content) : null;
  const cut = Boolean(firstReply && !species.length && !Object.keys(turnOps).length && !/<\/dw_lore\s*>|<\/ui_template_updates\s*>/i.test(String(firstReply.content || '')));
  const missing = (hasBirthSignal && !hasLifeEntry) || cut;

  return {
    entries,
    species,
    changesByMsgIndex,
    changesByMsgId,
    turnOps,
    errors,
    badFloors,
    missing,
    cut
  };
}

/**
 * 幂等将解析后的 <dw_lore> 条目同步至 ai_dw_lore_entries
 */
function syncBranchDwLore(db, convId, branchId, messages) {
  ensureDwLoreTable(db);
  const bId = branchId || 0;
  const snap = parseDwLoreBlocks(messages);
  db.run('DELETE FROM ai_dw_lore_entries WHERE conversation_id = ? AND branch_id = ?', [convId, bId]);
  for (const e of snap.entries.slice(0, MAX_CLIENT_ENTRIES)) {
    db.run(`INSERT OR REPLACE INTO ai_dw_lore_entries
      (conversation_id, branch_id, entry_key, category, name, comment, keys_json, content, ancestor, habitat, status, constant, source_msg_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
    [convId, bId, e.entry_key, e.category, e.name, e.comment, JSON.stringify(e.keys || []),
      e.content, e.ancestor || '', e.habitat || '', e.status || '', e.constant ? 1 : 0, e.source_msg_id || null]);
  }
  saveDatabase();
  return snap;
}

/**
 * 读取当前分支已落库的 <dw_lore> 动态世界书条目
 */
function getBranchDwLoreEntries(db, convId, branchId = 0) {
  if (!db || !convId) return [];
  ensureDwLoreTable(db);
  const rows = queryAll(db,
    'SELECT * FROM ai_dw_lore_entries WHERE conversation_id = ? AND branch_id = ? ORDER BY id ASC',
    [convId, branchId || 0]
  );
  return rows.map(r => {
    let keys = [];
    try { keys = JSON.parse(r.keys_json || '[]'); } catch (e) { keys = []; }
    return {
      id: 'dw_' + r.id,
      entry_key: r.entry_key,
      category: r.category,
      name: r.name,
      comment: r.comment,
      keys: Array.isArray(keys) ? keys : [],
      key: Array.isArray(keys) ? keys.join(', ') : '',
      content: r.content || '',
      ancestor: r.ancestor || '',
      habitat: r.habitat || '',
      status: r.status || '',
      constant: r.constant ? 1 : 0,
      enabled: 1,
      position: 'after_char',
      scope: 'character',
      source_msg_id: r.source_msg_id || null
    };
  });
}

/**
 * 接收沙盒卡片桥提交的 [创世纪::本局::...] 增量条目并安全校验落库
 */
function syncClientDwLoreEntries(db, convId, branchId, clientEntries = []) {
  ensureDwLoreTable(db);
  const bId = branchId || 0;
  const arr = Array.isArray(clientEntries) ? clientEntries.slice(0, MAX_CLIENT_ENTRIES) : [];
  const valid = [];
  for (const raw of arr) {
    if (!raw || typeof raw !== 'object') continue;
    const comment = String(raw.comment || '').trim();
    if (!comment.startsWith(DW_PREFIX)) continue;
    const m = comment.slice(DW_PREFIX.length).match(/^([^\]]{1,10})\]\s*(.{1,60})$/);
    if (!m) continue;
    const category = m[1].trim();
    const name = m[2].trim();
    const keys = toStringArray(raw.keys || raw.key || [name]);
    const content = String(raw.content || '').slice(0, MAX_ENTRY_CONTENT);
    valid.push({
      entry_key: makeEntryKey(category, name),
      category,
      name,
      comment: makeComment(category, name),
      keys,
      content,
      constant: raw.constant ? 1 : 0
    });
  }
  db.run('DELETE FROM ai_dw_lore_entries WHERE conversation_id = ? AND branch_id = ?', [convId, bId]);
  for (const e of valid) {
    db.run(`INSERT OR REPLACE INTO ai_dw_lore_entries
      (conversation_id, branch_id, entry_key, category, name, comment, keys_json, content, constant, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
    [convId, bId, e.entry_key, e.category, e.name, e.comment, JSON.stringify(e.keys), e.content, e.constant]);
  }
  saveDatabase();
  return getBranchDwLoreEntries(db, convId, bId);
}

function copyDwLoreToBranch(db, convId, fromBranchId, toBranchId) {
  if (!db || !convId) return;
  ensureDwLoreTable(db);
  const src = queryAll(db,
    'SELECT entry_key, category, name, comment, keys_json, content, ancestor, habitat, status, constant, source_msg_id FROM ai_dw_lore_entries WHERE conversation_id = ? AND branch_id = ?',
    [convId, fromBranchId || 0]
  );
  db.run('DELETE FROM ai_dw_lore_entries WHERE conversation_id = ? AND branch_id = ?', [convId, toBranchId]);
  for (const r of src) {
    db.run(`INSERT OR REPLACE INTO ai_dw_lore_entries
      (conversation_id, branch_id, entry_key, category, name, comment, keys_json, content, ancestor, habitat, status, constant, source_msg_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [convId, toBranchId, r.entry_key, r.category, r.name, r.comment, r.keys_json, r.content, r.ancestor, r.habitat, r.status, r.constant, r.source_msg_id]);
  }
}

function deleteBranchDwLore(db, convId, branchId) {
  if (!db || !convId) return;
  ensureDwLoreTable(db);
  db.run('DELETE FROM ai_dw_lore_entries WHERE conversation_id = ? AND branch_id = ?', [convId, branchId || 0]);
}

module.exports = {
  DW_PREFIX,
  ensureDwLoreTable,
  parseDwLoreBlocks,
  syncBranchDwLore,
  getBranchDwLoreEntries,
  syncClientDwLoreEntries,
  copyDwLoreToBranch,
  deleteBranchDwLore
};
