/**
 * 16 位提取码快照迁移包服务（Transfer Snapshot Pack）
 * 安全与业务规则：
 *   - 强制排除广场导入卡（source_type === 'hub'）与被管理员屏蔽卡（ai_role_blocks）
 *   - 不包含 API 密钥、用户密码或平台配额
 *   - 按 SHA-256 计算每张卡与每个会话的内容指纹，恢复时自动去重跳过完全相同内容
 *   - 站内 16 位提取码（15 天有效、单包 <= 50MB）对 aichat.use 开放；离线包下载受 aichat.export 保护
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const appRoot = require('../../../core/infra/app-root');
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');
const { getSettings } = require('../../../core/utils/settings');
const characterCards = require('./characters');

const MAX_PACK_BYTES = 1024 * 1024 * 1024; // 1GB（支持分片上传与断点续传）
const MAX_CHUNK_BYTES = 5 * 1024 * 1024;   // 单片 ≤ 5MB
const MAX_SYNC_PARSE_BYTES = 64 * 1024 * 1024; // 同步内存 JSON.parse 安全上限
const MAX_ACTIVE_CHUNKS_PER_USER = 3;
const DEFAULT_EXPIRE_DAYS = 15;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function isPathInsideDir(targetPath, baseDir) {
  if (!targetPath || !baseDir) return false;
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) return false;
  try {
    if (fs.existsSync(resolvedTarget) && fs.existsSync(resolvedBase)) {
      return fs.realpathSync(resolvedTarget).startsWith(fs.realpathSync(resolvedBase) + path.sep);
    }
  } catch (e) {
    return false;
  }
  return true;
}

function getPacksDir() {
  const dir = path.join(appRoot.dataDir, 'ai-transfer-packs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function ensureTransferTable(db) {
  if (!db) return;
  db.run(`CREATE TABLE IF NOT EXISTS ai_transfer_packs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pack_code TEXT UNIQUE NOT NULL,
    creator_user_id INTEGER NOT NULL,
    title TEXT DEFAULT '',
    manifest_json TEXT DEFAULT '{}',
    file_path TEXT NOT NULL,
    byte_size INTEGER DEFAULT 0,
    content_sha256 TEXT DEFAULT '',
    download_count INTEGER DEFAULT 0,
    expires_at DATETIME NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (creator_user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
}

function sha256Of(obj) {
  return crypto.createHash('sha256').update(typeof obj === 'string' ? obj : JSON.stringify(obj)).digest('hex');
}

function generatePackCode() {
  const chars = [];
  for (let i = 0; i < 16; i++) {
    chars.push(CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)]);
  }
  return `${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}-${chars.slice(12, 16).join('')}`;
}

function computeExpiresUtc(days) {
  const d = Math.min(Math.max(parseInt(days, 10) || DEFAULT_EXPIRE_DAYS, 1), 60);
  const t = new Date(Date.now() + d * 86400 * 1000);
  const p = v => String(v).padStart(2, '0');
  return `${t.getUTCFullYear()}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())}`;
}

function buildSnapshotPayload(db, user, opts = {}) {
  const roleIdFilter = Array.isArray(opts.roleIds) ? new Set(opts.roleIds.map(n => parseInt(n, 10)).filter(Boolean)) : null;
  const convIdFilter = Array.isArray(opts.convIds) ? new Set(opts.convIds.map(n => parseInt(n, 10)).filter(Boolean)) : null;

  // 仅允许打包本人拥有的非 hub 且未被屏蔽的角色卡
  const myRoles = queryAll(db,
    `SELECT * FROM ai_roles r WHERE r.user_id = ? AND (r.source_type IS NULL OR r.source_type != 'hub')
     AND NOT EXISTS (SELECT 1 FROM ai_role_blocks b WHERE b.role_id = r.id)
     ORDER BY r.id ASC`,
    [user.id]
  ).filter(r => !roleIdFilter || roleIdFilter.has(r.id));

  const roles = myRoles.map(r => {
    const card = characterCards.roleToCard(r);
    const data = card.data || {};
    const hash = sha256Of({ name: data.name, description: data.description, personality: data.personality, scenario: data.scenario, system_prompt: data.system_prompt, first_mes: data.first_mes, character_book: data.character_book });
    return { source_id: r.id, sha256: hash, card };
  });

  // 打包会话（自动跳过绑定了 hub 角色卡的会话，防角色设定经会话间接外溢）
  const myConvs = queryAll(db, 'SELECT * FROM ai_conversations WHERE user_id = ? ORDER BY id ASC', [user.id])
    .filter(c => !convIdFilter || convIdFilter.has(c.id));

  const conversations = [];
  for (const c of myConvs) {
    if (c.role_id) {
      const boundRole = queryOne(db, 'SELECT source_type, user_id FROM ai_roles WHERE id = ?', [c.role_id]);
      if (boundRole && boundRole.source_type === 'hub') continue;
    }
    const msgs = queryAll(db, 'SELECT role, content, branch_id, status, reasoning, is_active, created_at FROM ai_messages WHERE conversation_id = ? ORDER BY id ASC', [c.id]);
    const worldBook = queryAll(db, 'SELECT key, content, enabled, position, sort_order, constant, secondary_keys, selective, probability, depth FROM ai_world_book WHERE conversation_id = ? ORDER BY sort_order ASC, id ASC', [c.id]);
    const branches = queryAll(db, 'SELECT id, name, parent_message_id, created_at FROM ai_branches WHERE conversation_id = ? ORDER BY id ASC', [c.id]);
    const convPayload = {
      title: c.title,
      system_prompt: c.system_prompt || '',
      role_name: c.role_id ? ((queryOne(db, 'SELECT name FROM ai_roles WHERE id = ?', [c.role_id]) || {}).name || '') : '',
      author_note: c.author_note || '',
      author_note_depth: c.author_note_depth || 4,
      worldBook,
      branches,
      messages: msgs
    };
    convPayload.sha256 = sha256Of({ title: convPayload.title, messages: msgs.map(m => [m.role, m.content]) });
    conversations.push(convPayload);
  }

  const personas = opts.includePersonas !== false
    ? queryAll(db, 'SELECT name, avatar, description, is_default FROM ai_user_personas WHERE user_id = ?', [user.id])
    : [];

  return {
    format: 'this-web-rp-pack-v1',
    created_at: new Date().toISOString(),
    roles,
    conversations,
    personas
  };
}

function createTransferPack(db, user, opts = {}) {
  ensureTransferTable(db);
  const settings = getSettings(db);
  if (String(settings.ai_transfer_enabled ?? '1') === '0') {
    throw Object.assign(new Error('管理员已关闭快照迁移包功能'), { status: 403 });
  }
  const payload = buildSnapshotPayload(db, user, opts);
  if (!payload.roles.length && !payload.conversations.length && !payload.personas.length) {
    throw Object.assign(new Error('没有可打包的自建角色卡或会话（广场导入卡已自动过滤）'), { status: 400 });
  }
  const jsonStr = JSON.stringify(payload);
  const byteSize = Buffer.byteLength(jsonStr, 'utf8');
  if (byteSize > MAX_PACK_BYTES) {
    throw Object.assign(new Error('快照包超出 1GB 上限，请减少勾选的会话数量'), { status: 400 });
  }

  const packCode = generatePackCode();
  const fileName = `pack-${user.id}-${Date.now()}-${packCode.replace(/-/g, '')}.rppack.json`;
  const absPath = path.join(getPacksDir(), fileName);
  fs.writeFileSync(absPath, jsonStr, 'utf8');

  const manifest = {
    rolesCount: payload.roles.length,
    conversationsCount: payload.conversations.length,
    personasCount: payload.personas.length,
    roleNames: payload.roles.map(r => r.card && r.card.data && r.card.data.name).filter(Boolean).slice(0, 20)
  };
  const contentSha = sha256Of(jsonStr);
  const expiresAt = computeExpiresUtc(settings.ai_transfer_expire_days || DEFAULT_EXPIRE_DAYS);
  const title = String(opts.title || `迁移快照 (${manifest.rolesCount}卡/${manifest.conversationsCount}会话)`).slice(0, 80);

  db.run(`INSERT INTO ai_transfer_packs (pack_code, creator_user_id, title, manifest_json, file_path, byte_size, content_sha256, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  [packCode, user.id, title, JSON.stringify(manifest), absPath, byteSize, contentSha, expiresAt]);
  saveDatabase();

  return {
    pack_code: packCode,
    title,
    manifest,
    byte_size: byteSize,
    expires_at: expiresAt
  };
}

function findPackByCode(db, rawCode) {
  ensureTransferTable(db);
  const clean = String(rawCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length !== 16) return null;
  const formatted = `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}`;
  const row = queryOne(db, "SELECT * FROM ai_transfer_packs WHERE pack_code = ? AND expires_at > datetime('now')", [formatted]);
  if (!row || !isPathInsideDir(row.file_path, getPacksDir()) || !fs.existsSync(row.file_path)) return null;
  return row;
}

function readPackPayload(row) {
  if (!row || !isPathInsideDir(row.file_path, getPacksDir())) {
    throw Object.assign(new Error('快照文件路径无效'), { status: 400 });
  }
  const stat = fs.statSync(row.file_path);
  if (stat.size > MAX_SYNC_PARSE_BYTES) {
    throw Object.assign(new Error('快照体积过大，暂不支持一次性内存解析（请控制在 64MB 内或拆分导入）'), { status: 413 });
  }
  const txt = fs.readFileSync(row.file_path, 'utf8');
  return JSON.parse(txt);
}

function importTransferPack(db, user, packObj, opts = {}) {
  if (!packObj || packObj.format !== 'this-web-rp-pack-v1') {
    throw Object.assign(new Error('无效的迁移快照包格式'), { status: 400 });
  }
  const conflictMode = ['skip', 'overwrite', 'copy'].includes(opts.conflictMode) ? opts.conflictMode : 'skip';

  // 构建本机已有角色卡 SHA-256 与名称索引
  const existingRoles = queryAll(db, 'SELECT * FROM ai_roles WHERE user_id = ?', [user.id]);
  const roleHashMap = new Map();
  const roleNameMap = new Map();
  existingRoles.forEach(r => {
    const card = characterCards.roleToCard(r);
    const d = card.data || {};
    const h = sha256Of({ name: d.name, description: d.description, personality: d.personality, scenario: d.scenario, system_prompt: d.system_prompt, first_mes: d.first_mes, character_book: d.character_book });
    roleHashMap.set(h, r);
    roleNameMap.set(String(r.name || '').toLowerCase(), r);
  });

  const stats = { rolesImported: 0, rolesSkipped: 0, rolesUpdated: 0, convsImported: 0, convsSkipped: 0, personasImported: 0 };
  const importedRoleIdByName = new Map();

  for (const item of (Array.isArray(packObj.roles) ? packObj.roles : [])) {
    if (!item || !item.card) continue;
    const norm = characterCards.normalizeCard(item.card);
    if (!norm || !norm.name) continue;
    const h = item.sha256 || sha256Of({ name: norm.name, description: norm.description, personality: norm.personality, scenario: norm.scenario, system_prompt: norm.system_prompt, first_mes: norm.greeting, character_book: norm.world_book });
    if (roleHashMap.has(h)) {
      const hit = roleHashMap.get(h);
      importedRoleIdByName.set(norm.name.toLowerCase(), hit.id);
      stats.rolesSkipped++;
      continue;
    }
    const sameName = roleNameMap.get(norm.name.toLowerCase());
    if (sameName && conflictMode === 'overwrite' && sameName.source_type !== 'hub') {
      db.run(`UPDATE ai_roles SET description = ?, personality = ?, scenario = ?, system_prompt = ?, greeting = ?,
        alternate_greetings = ?, examples = ?, world_book = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [norm.description, norm.personality, norm.scenario, norm.system_prompt, norm.greeting,
        JSON.stringify(norm.alternate_greetings || []), norm.examples, JSON.stringify(norm.world_book || {}), sameName.id]);
      importedRoleIdByName.set(norm.name.toLowerCase(), sameName.id);
      stats.rolesUpdated++;
      continue;
    }
    const finalName = sameName ? (norm.name + ' (导入)').slice(0, 50) : norm.name;
    db.run(`INSERT INTO ai_roles (name, description, personality, scenario, system_prompt, greeting, alternate_greetings,
      examples, creator, tags, world_book, source_type, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'external', ?)`,
    [finalName, norm.description, norm.personality, norm.scenario, norm.system_prompt, norm.greeting,
      JSON.stringify(norm.alternate_greetings || []), norm.examples, norm.creator || '',
      JSON.stringify(norm.tags || []), JSON.stringify(norm.world_book || {}), user.id]);
    const inserted = queryOne(db, 'SELECT id FROM ai_roles WHERE id = last_insert_rowid()');
    importedRoleIdByName.set(norm.name.toLowerCase(), inserted.id);
    stats.rolesImported++;
  }

  // 会话按 title + messages 指纹去重
  const existingConvs = queryAll(db, 'SELECT id, title FROM ai_conversations WHERE user_id = ?', [user.id]);
  const existingConvHashes = new Set();
  existingConvs.forEach(c => {
    const ms = queryAll(db, 'SELECT role, content FROM ai_messages WHERE conversation_id = ? ORDER BY id ASC', [c.id]);
    existingConvHashes.add(sha256Of({ title: c.title, messages: ms.map(m => [m.role, m.content]) }));
  });

  for (const c of (Array.isArray(packObj.conversations) ? packObj.conversations : [])) {
    const msgs = Array.isArray(c.messages) ? c.messages : [];
    const h = c.sha256 || sha256Of({ title: c.title, messages: msgs.map(m => [m.role, m.content]) });
    if (existingConvHashes.has(h)) {
      stats.convsSkipped++;
      continue;
    }
    const boundRoleId = c.role_name ? (importedRoleIdByName.get(String(c.role_name).toLowerCase()) || null) : null;
    db.run(`INSERT INTO ai_conversations (user_id, title, system_prompt, role_id, author_note, author_note_depth, message_count)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [user.id, String(c.title || '导入会话').slice(0, 100), String(c.system_prompt || ''), boundRoleId,
      String(c.author_note || ''), parseInt(c.author_note_depth, 10) || 4, msgs.length]);
    const newConv = queryOne(db, 'SELECT id FROM ai_conversations WHERE id = last_insert_rowid()');
    for (const w of (Array.isArray(c.worldBook) ? c.worldBook : [])) {
      db.run(`INSERT INTO ai_world_book (conversation_id, key, content, enabled, position, sort_order, constant, secondary_keys, selective, probability, depth)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [newConv.id, String(w.key || ''), String(w.content || ''), w.enabled ? 1 : 0, String(w.position || 'before_char'),
        w.sort_order || 0, w.constant ? 1 : 0, String(w.secondary_keys || ''), w.selective ? 1 : 0,
        w.probability == null ? 100 : w.probability, w.depth == null ? 4 : w.depth]);
    }
    const branchIdMap = new Map();
    for (const b of (Array.isArray(c.branches) ? c.branches : [])) {
      db.run(
        'INSERT INTO ai_branches (conversation_id, name, parent_branch_id, fork_message_id) VALUES (?, ?, ?, ?)',
        [newConv.id, String(b.name || '分支').slice(0, 60), 0, 0]
      );
      const nb = queryOne(db, 'SELECT id FROM ai_branches WHERE id = last_insert_rowid()');
      if (nb && b.id) branchIdMap.set(b.id, nb.id);
    }
    for (const m of msgs) {
      const mappedBranchId = m.branch_id ? (branchIdMap.get(m.branch_id) || 0) : 0;
      db.run(`INSERT INTO ai_messages (conversation_id, branch_id, role, content, status, reasoning, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [newConv.id, mappedBranchId, String(m.role || 'user'), String(m.content || ''), m.status || 'done', m.reasoning || '', m.is_active === 0 ? 0 : 1]);
    }
    stats.convsImported++;
  }

  for (const p of (Array.isArray(packObj.personas) ? packObj.personas : [])) {
    const pName = String(p.name || '').trim().slice(0, 60);
    if (!pName) continue;
    const exist = queryOne(db, 'SELECT id FROM ai_user_personas WHERE user_id = ? AND name = ?', [user.id, pName]);
    if (!exist) {
      db.run('INSERT INTO ai_user_personas (user_id, name, avatar, description, is_default) VALUES (?, ?, ?, ?, 0)',
        [user.id, pName, String(p.avatar || ''), String(p.description || '')]);
      stats.personasImported++;
    }
  }

  saveDatabase();
  return stats;
}

function cleanupExpiredTransferPacks(db) {
  if (!db) return 0;
  let cleaned = 0;
  const packsDir = getPacksDir();
  const chunksRoot = path.join(packsDir, 'chunks');
  try {
    ensureTransferTable(db);
    const expired = queryAll(db, "SELECT id, file_path FROM ai_transfer_packs WHERE expires_at <= datetime('now')");
    if (expired && expired.length) {
      expired.forEach(row => {
        try {
          if (isPathInsideDir(row.file_path, packsDir) && fs.existsSync(row.file_path)) {
            fs.unlinkSync(row.file_path);
          }
        } catch (e) { /* ignore */ }
        db.run('DELETE FROM ai_transfer_packs WHERE id = ?', [row.id]);
      });
      cleaned += expired.length;
    }
  } catch (e) { /* ignore */ }
  try {
    ensureChunkTable(db);
    const expiredChunks = queryAll(db, "SELECT upload_id, temp_dir FROM ai_transfer_chunks WHERE expires_at <= datetime('now')");
    if (expiredChunks && expiredChunks.length) {
      expiredChunks.forEach(row => {
        try {
          if (isPathInsideDir(row.temp_dir, chunksRoot) && fs.existsSync(row.temp_dir)) {
            fs.rmSync(row.temp_dir, { recursive: true, force: true });
          }
        } catch (e) { /* ignore */ }
        db.run('DELETE FROM ai_transfer_chunks WHERE upload_id = ?', [row.upload_id]);
      });
      cleaned += expiredChunks.length;
    }
  } catch (e) { /* ignore */ }
  if (cleaned > 0) {
    try { saveDatabase(); } catch (e) { /* ignore */ }
  }
  return cleaned;
}

function ensureChunkTable(db) {
  if (!db) return;
  db.run(`CREATE TABLE IF NOT EXISTS ai_transfer_chunks (
    upload_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    filename TEXT DEFAULT '',
    total_chunks INTEGER DEFAULT 0,
    received_json TEXT DEFAULT '[]',
    total_bytes INTEGER DEFAULT 0,
    temp_dir TEXT DEFAULT '',
    expires_at DATETIME NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
}

function initChunkUpload(db, userId, { filename = 'pack.json', totalChunks = 1, totalBytes = 0 } = {}) {
  ensureChunkTable(db);
  const chunksRoot = path.join(getPacksDir(), 'chunks');
  // 先清理当前用户的过期分片会话，再校验并发配额
  const stale = queryAll(db, "SELECT upload_id, temp_dir FROM ai_transfer_chunks WHERE user_id = ? AND expires_at <= datetime('now')", [userId]);
  stale.forEach(row => {
    try {
      if (isPathInsideDir(row.temp_dir, chunksRoot) && fs.existsSync(row.temp_dir)) {
        fs.rmSync(row.temp_dir, { recursive: true, force: true });
      }
    } catch (e) { /* ignore */ }
    db.run('DELETE FROM ai_transfer_chunks WHERE upload_id = ?', [row.upload_id]);
  });
  const activeRow = queryOne(db, "SELECT COUNT(*) AS cnt FROM ai_transfer_chunks WHERE user_id = ? AND expires_at > datetime('now')", [userId]);
  if (activeRow && Number(activeRow.cnt) >= MAX_ACTIVE_CHUNKS_PER_USER) {
    throw Object.assign(new Error(`同时进行的分片上传会话已达上限（最多 ${MAX_ACTIVE_CHUNKS_PER_USER} 个）`), { status: 429 });
  }
  const chunks = Math.max(1, Math.min(parseInt(totalChunks, 10) || 1, 250));
  const bytes = Math.max(0, parseInt(totalBytes, 10) || 0);
  if (bytes > MAX_PACK_BYTES) throw Object.assign(new Error('迁移包超过 1GB 上限'), { status: 413 });
  const uploadId = crypto.randomBytes(12).toString('hex');
  const tempDir = path.join(chunksRoot, uploadId);
  fs.mkdirSync(tempDir, { recursive: true });
  const expires = computeExpiresUtc(1);
  db.run(`INSERT INTO ai_transfer_chunks (upload_id, user_id, filename, total_chunks, received_json, total_bytes, temp_dir, expires_at)
    VALUES (?, ?, ?, ?, '[]', ?, ?, ?)`,
  [uploadId, userId, String(filename || 'pack.json').slice(0, 120), chunks, bytes, tempDir, expires]);
  saveDatabase();
  return { upload_id: uploadId, total_chunks: chunks, max_chunk_bytes: MAX_CHUNK_BYTES, expires_at: expires };
}

function writeChunkPart(db, userId, uploadId, index, buf) {
  ensureChunkTable(db);
  const row = queryOne(db, 'SELECT * FROM ai_transfer_chunks WHERE upload_id = ? AND user_id = ?', [String(uploadId || ''), userId]);
  if (!row) throw Object.assign(new Error('分片上传会话不存在'), { status: 404 });
  const idx = parseInt(index, 10);
  if (!Number.isInteger(idx) || idx < 0 || idx >= row.total_chunks) {
    throw Object.assign(new Error('分片索引越界'), { status: 400 });
  }
  if (!buf || !buf.length || buf.length > MAX_CHUNK_BYTES) {
    throw Object.assign(new Error('单片大小无效（需 ≤ 5MB）'), { status: 400 });
  }
  const partPath = path.join(row.temp_dir, `part-${idx}.bin`);
  fs.writeFileSync(partPath, buf);
  let received = [];
  try { received = JSON.parse(row.received_json || '[]'); } catch (e) { received = []; }
  if (!received.includes(idx)) received.push(idx);
  received.sort((a, b) => a - b);
  db.run('UPDATE ai_transfer_chunks SET received_json = ? WHERE upload_id = ?', [JSON.stringify(received), row.upload_id]);
  saveDatabase();
  return { upload_id: row.upload_id, received_count: received.length, total_chunks: row.total_chunks };
}

function completeChunkUpload(db, userId, uploadId, expectedSha256) {
  ensureChunkTable(db);
  const row = queryOne(db, 'SELECT * FROM ai_transfer_chunks WHERE upload_id = ? AND user_id = ?', [String(uploadId || ''), userId]);
  if (!row) throw Object.assign(new Error('分片上传会话不存在'), { status: 404 });
  let received = [];
  try { received = JSON.parse(row.received_json || '[]'); } catch (e) { received = []; }
  if (received.length !== row.total_chunks) {
    throw Object.assign(new Error(`分片不完整（已收到 ${received.length}/${row.total_chunks}）`), { status: 400 });
  }
  const mergedPath = path.join(getPacksDir(), `merged-${row.upload_id}.json`);
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(mergedPath, 'w');
  let totalSize = 0;
  try {
    for (let i = 0; i < row.total_chunks; i++) {
      const partPath = path.join(row.temp_dir, `part-${i}.bin`);
      const data = fs.readFileSync(partPath);
      totalSize += data.length;
      if (totalSize > MAX_PACK_BYTES) throw Object.assign(new Error('合并后超过 1GB 上限'), { status: 413 });
      hash.update(data);
      fs.writeSync(fd, data);
    }
  } catch (err) {
    try { fs.closeSync(fd); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(mergedPath); } catch (e) { /* ignore */ }
    throw err;
  }
  fs.closeSync(fd);
  const actualSha = hash.digest('hex');
  if (expectedSha256 && actualSha.toLowerCase() !== String(expectedSha256).toLowerCase()) {
    try { fs.unlinkSync(mergedPath); } catch (e) { /* ignore */ }
    throw Object.assign(new Error('SHA-256 校验失败，文件可能已损坏'), { status: 400 });
  }
  try { fs.rmSync(row.temp_dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  db.run('DELETE FROM ai_transfer_chunks WHERE upload_id = ?', [row.upload_id]);
  saveDatabase();
  return { merged_path: mergedPath, byte_size: totalSize, sha256: actualSha };
}

module.exports = {
  MAX_PACK_BYTES,
  MAX_CHUNK_BYTES,
  MAX_SYNC_PARSE_BYTES,
  getPacksDir,
  isPathInsideDir,
  createTransferPack,
  findPackByCode,
  readPackPayload,
  importTransferPack,
  cleanupExpiredTransferPacks,
  initChunkUpload,
  writeChunkPart,
  completeChunkUpload,
  sha256Of
};
