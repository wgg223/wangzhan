const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const { createTables } = require('../server/core/db/db-schema');
const { setUseNativeSql, clearStmtCache } = require('../server/core/db/db-helpers');
const dataManager = require('../server/features/ai-chat/services/data-manager');
const transferPack = require('../server/features/ai-chat/services/transfer-pack');
const contextSvc = require('../server/features/ai-chat/services/context');

function createTestDb() {
  setUseNativeSql(true);
  clearStmtCache();
  const raw = new Database(':memory:');
  const wrapper = {
    run(sql, params = []) {
      const stmt = raw.prepare(sql);
      return Array.isArray(params) && params.length ? stmt.run(...params) : stmt.run();
    },
    get(sql, params = []) {
      const stmt = raw.prepare(sql);
      return Array.isArray(params) && params.length ? stmt.get(...params) : stmt.get();
    },
    all(sql, params = []) {
      const stmt = raw.prepare(sql);
      return Array.isArray(params) && params.length ? stmt.all(...params) : stmt.all();
    },
    prepare: (sql) => raw.prepare(sql),
    exec: (sql) => raw.exec(sql)
  };
  createTables(wrapper);
  wrapper.run("INSERT INTO users (id, username, email, password, role) VALUES (1, 'u1', 'u1@e.com', 'h', 'user')");
  return wrapper;
}

test('P2-2: sandbox extension RFC exists and documents zero arbitrary JS', () => {
  const rfcPath = path.join(__dirname, '..', 'docs', 'ai-chat-extension-rfc.md');
  assert.equal(fs.existsSync(rfcPath), true);
  const src = fs.readFileSync(rfcPath, 'utf8');
  assert.match(src, /严禁.*allow-same-origin|allow-same-origin/);
});

test('P2-3: data-manager scans duplicate roles, cleans up safely, and excludes hub cards on export', () => {
  const db = createTestDb();
  db.run("INSERT INTO ai_roles (id, name, description, system_prompt, greeting, user_id, source_type) VALUES (1, 'Dup', 'd', 'p', 'g', 1, 'self')");
  db.run("INSERT INTO ai_roles (id, name, description, system_prompt, greeting, user_id, source_type) VALUES (2, 'Dup', 'd', 'p', 'g', 1, 'self')");
  db.run("INSERT INTO ai_roles (id, name, description, system_prompt, greeting, user_id, source_type) VALUES (3, 'HubCard', 'd', 'p', 'g', 1, 'hub')");

  const scan = dataManager.scanUserData(db, 1);
  assert.equal(scan.duplicateRoles.length, 1);
  const exp = dataManager.exportAllUserData(db, 1);
  assert.equal(exp.roles.some(r => r.data.name === 'HubCard'), false, 'hub card must be excluded');

  const snap = dataManager.cleanupDuplicates(db, 1, { removeDuplicateRoles: true });
  assert.equal(snap.removedRoles.length, 1);
  assert.equal(dataManager.scanUserData(db, 1).duplicateRoles.length, 0);
});

test('P2-4: transfer pack raised to 1GB and chunked upload merges & verifies SHA-256', () => {
  assert.equal(transferPack.MAX_PACK_BYTES, 1024 * 1024 * 1024);
  const db = createTestDb();
  const payload = Buffer.from(JSON.stringify({ ok: true, items: ['a', 'b', 'c'] }));
  const expectedSha = crypto.createHash('sha256').update(payload).digest('hex');
  const part0 = payload.subarray(0, 12);
  const part1 = payload.subarray(12);

  const init = transferPack.initChunkUpload(db, 1, { filename: 'test.json', totalChunks: 2, totalBytes: payload.length });
  transferPack.writeChunkPart(db, 1, init.upload_id, 0, part0);
  transferPack.writeChunkPart(db, 1, init.upload_id, 1, part1);
  const merged = transferPack.completeChunkUpload(db, 1, init.upload_id, expectedSha);
  assert.equal(merged.sha256, expectedSha);
  assert.equal(merged.byte_size, payload.length);
  try { fs.unlinkSync(merged.merged_path); } catch (e) { /* ignore */ }
});

test('P2-5: worldbook vectorized entry triggers alongside keyword matching', () => {
  const entries = [
    { id: 99, name: 'VecLore', key: 'never_matched_kw', content: 'VECTOR_HIT_CONTENT', vectorized: 1, constant: 0, position: 'before_char', enabled: 1 }
  ];
  const vectorMap = new Map([[99, [0.9, 0.1, 0.0]]]);
  const scan = contextSvc.scanWorldBook(entries, 'unrelated sentence', [], {
    queryEmbedding: [0.92, 0.08, 0.0],
    vectorMap,
    vectorMinScore: 0.55,
    details: true
  });
  assert.equal(scan.activatedCount, 1);
  assert.match(scan.details[0].reason, /向量命中/);
});
