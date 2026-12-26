/**
 * 全量数据管理与查重清理服务（按用户导出 + SHA-256 重复角色卡/孤立资源扫描 + 幂等清理与回滚快照）
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const appRoot = require('../../../core/infra/app-root');
const { queryAll, saveDatabase } = require('../../../core/db/database');
const characterCards = require('./characters');

function sha256(str) {
  return crypto.createHash('sha256').update(String(str || '')).digest('hex');
}

function scanUserData(db, userId) {
  const myRoles = queryAll(db, 'SELECT * FROM ai_roles WHERE user_id = ? ORDER BY id ASC', [userId]);
  const byHash = new Map();
  const duplicateRoles = [];
  myRoles.forEach(r => {
    const h = sha256([r.name, r.description, r.personality, r.system_prompt, r.greeting].join('\u0001'));
    if (byHash.has(h)) {
      duplicateRoles.push({ id: r.id, duplicateOf: byHash.get(h), name: r.name, sha256: h.slice(0, 12) });
    } else {
      byHash.set(h, r.id);
    }
  });

  const convs = queryAll(db, 'SELECT id, title FROM ai_conversations WHERE user_id = ?', [userId]);
  const dupWorldEntries = [];
  convs.forEach(c => {
    const entries = queryAll(db, 'SELECT id, key, content FROM ai_world_book WHERE conversation_id = ? ORDER BY id ASC', [c.id]);
    const seen = new Set();
    entries.forEach(e => {
      const k = `${String(e.key || '').trim().toLowerCase()}|${sha256(String(e.content || '').trim())}`;
      if (seen.has(k)) dupWorldEntries.push({ id: e.id, conversation_id: c.id, key: e.key });
      else seen.add(k);
    });
  });

  return {
    rolesCount: myRoles.length,
    conversationsCount: convs.length,
    duplicateRoles,
    duplicateWorldEntries: dupWorldEntries
  };
}

function cleanupDuplicates(db, userId, opts = {}) {
  const report = scanUserData(db, userId);
  const snapshot = { ts: Date.now(), removedRoles: [], removedWorldEntries: [] };
  if (opts.removeDuplicateRoles && report.duplicateRoles.length) {
    report.duplicateRoles.forEach(dr => {
      snapshot.removedRoles.push(dr.id);
      db.run('DELETE FROM ai_roles WHERE id = ? AND user_id = ?', [dr.id, userId]);
    });
  }
  if (opts.removeDuplicateWorldEntries && report.duplicateWorldEntries.length) {
    report.duplicateWorldEntries.forEach(dw => {
      snapshot.removedWorldEntries.push(dw.id);
      db.run('DELETE FROM ai_world_book WHERE id = ?', [dw.id]);
    });
  }
  // 写入轻量回滚快照元数据
  try {
    const snapDir = path.join(appRoot.dataDir, 'ai-cleanup-snapshots');
    fs.mkdirSync(snapDir, { recursive: true });
    fs.writeFileSync(path.join(snapDir, `user-${userId}-${snapshot.ts}.json`), JSON.stringify(snapshot, null, 2), 'utf8');
  } catch (e) { /* ignore */ }
  saveDatabase();
  return snapshot;
}

function exportAllUserData(db, userId) {
  // 严格排除 hub 广场导入卡，防内容外溢
  const roles = queryAll(db, "SELECT * FROM ai_roles WHERE user_id = ? AND (source_type IS NULL OR source_type != 'hub')", [userId])
    .map(r => characterCards.roleToCard(r));
  const conversations = queryAll(db, 'SELECT * FROM ai_conversations WHERE user_id = ? ORDER BY id ASC', [userId]).map(c => {
    const messages = queryAll(db, 'SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY id ASC', [c.id]);
    const worldBook = queryAll(db, 'SELECT * FROM ai_world_book WHERE conversation_id = ? ORDER BY sort_order ASC, id ASC', [c.id]);
    const memories = queryAll(db, 'SELECT id, type, content, status, round_index, user_input FROM ai_memories WHERE conversation_id = ? ORDER BY id ASC', [c.id]);
    return { conversation: c, messages, worldBook, memories };
  });
  return {
    export_version: 1,
    exported_at: new Date().toISOString(),
    roles,
    conversations
  };
}

module.exports = {
  scanUserData,
  cleanupDuplicates,
  exportAllUserData
};
