const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');

test('managed-runtime.core: env whitelist, command hardening, safe static realpath, and proxy header stripping', async () => {
  const core = require('../server/features/projects/managed-runtime.core');

  // Env whitelist must NOT leak host secrets
  process.env.SESSION_SECRET = 'super-host-session-secret';
  process.env.DATA_ENCRYPTION_KEY = 'super-host-enc-key';
  const childEnv = core.buildSafeChildEnv({ APP_FOO: 'bar' }, { PORT: '4101' });
  assert.equal(childEnv.SESSION_SECRET, undefined);
  assert.equal(childEnv.DATA_ENCRYPTION_KEY, undefined);
  assert.equal(childEnv.APP_FOO, 'bar');
  assert.equal(childEnv.PORT, '4101');

  // Controlled command validation
  assert.equal(core.validateControlledCommand('node server.js').ok, true);
  assert.equal(core.validateControlledCommand('npm start').ok, true);
  assert.equal(core.validateControlledCommand('npm run build').ok, true);
  assert.equal(core.validateControlledCommand('npx serve dist -l 4100').ok, true);
  assert.equal(core.validateControlledCommand('node -e "process.exit(0)"').ok, false);
  assert.equal(core.validateControlledCommand('node --require evil.js app.js').ok, false);
  assert.equal(core.validateControlledCommand('npm exec evil-pkg').ok, false);
  assert.equal(core.validateControlledCommand('npx evil-random-pkg').ok, false);
  assert.equal(core.validateControlledCommand('node ../outside.js').ok, false);

  // Static realpath traversal defense (blocks sibling prefix & outside file)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-core-'));
  try {
    const projA = path.join(tmp, 'proj');
    const projB = path.join(tmp, 'proj2');
    fs.mkdirSync(projA, { recursive: true });
    fs.mkdirSync(projB, { recursive: true });
    fs.writeFileSync(path.join(projA, 'index.html'), '<h1>ok</h1>');
    fs.writeFileSync(path.join(projB, 'secret.txt'), 'nope');

    const okRes = core.resolveSafeStaticFile(projA, '.', 'index.html');
    assert.equal(okRes.ok, true);

    const siblingRes = core.resolveSafeStaticFile(projA, '../proj2', 'secret.txt');
    assert.equal(siblingRes.ok, false);
    assert.equal(siblingRes.status, 403);

    const dotdotRes = core.resolveSafeStaticFile(projA, '.', '../proj2/secret.txt');
    assert.equal(dotdotRes.ok, false);
    assert.equal(dotdotRes.status, 403);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // Proxy strips Cookie / Authorization / CSRF headers and sets sandbox CSP
  let capturedHeaders = null;
  const upstream = http.createServer((req, res) => {
    capturedHeaders = req.headers;
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Set-Cookie', 'evil=1');
    res.end('<p>upstream</p>');
  });
  await new Promise(resolve => { upstream.listen(0, '127.0.0.1', resolve); });
  const upPort = upstream.address().port;

  const proxyApp = express();
  proxyApp.all('/preview/*', (req, res) => {
    core.proxyToManagedPort(req, res, upPort, '/preview', req.params[0]);
  });
  const proxySrv = http.createServer(proxyApp);
  await new Promise(resolve => { proxySrv.listen(0, '127.0.0.1', resolve); });
  const pxPort = proxySrv.address().port;

  try {
    const resp = await new Promise((resolve, reject) => {
      const r = http.request({
        hostname: '127.0.0.1',
        port: pxPort,
        path: '/preview/hello',
        headers: {
          Cookie: 'connect.sid=admin-cookie',
          Authorization: 'Bearer secret-token',
          'X-CSRF-Token': 'csrf-123'
        }
      }, res => {
        let body = '';
        res.on('data', c => { body += c; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      });
      r.on('error', reject);
      r.end();
    });
    assert.equal(resp.status, 200);
    assert.equal(capturedHeaders.cookie, undefined);
    assert.equal(capturedHeaders.authorization, undefined);
    assert.equal(capturedHeaders['x-csrf-token'], undefined);
    assert.match(String(resp.headers['content-security-policy'] || ''), /sandbox/i);
    assert.equal(resp.headers['set-cookie'], undefined);
    assert.equal(resp.headers['x-content-type-options'], 'nosniff');
  } finally {
    await new Promise(resolve => { proxySrv.close(resolve); });
    await new Promise(resolve => { upstream.close(resolve); });
  }
});

test('database.validatePragmaSettings rejects SQL injection payloads and accepts valid enums', () => {
  const { validatePragmaSettings } = require('../server/core/db/database');
  assert.deepEqual(
    validatePragmaSettings({ journal_mode: 'wal', synchronous: 'normal', cache_size: '-4000' }),
    { journal_mode: 'WAL', synchronous: 'NORMAL', cache_size: -4000 }
  );
  assert.equal(validatePragmaSettings({ cache_size: '999999' }).cache_size, 65536);
  assert.throws(() => validatePragmaSettings({ journal_mode: 'WAL; DROP TABLE users;--' }));
  assert.throws(() => validatePragmaSettings({ synchronous: 'FULL; SELECT 1' }));
  assert.throws(() => validatePragmaSettings({ cache_size: '-2000; DROP TABLE users' }));
});

test('auth.verifySessionUser invalidates disabled/token_version-bumped users and syncs role changes', () => {
  const { verifySessionUser, invalidateUserSessionCache, hasPermKey } = require('../server/core/security/auth');
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT, status TEXT, token_version INTEGER DEFAULT 0);`);
  db.prepare('INSERT INTO users (id, role, status, token_version) VALUES (1, ?, ?, ?)').run('admin', 'active', 2);
  db.prepare('INSERT INTO users (id, role, status, token_version) VALUES (2, ?, ?, ?)').run('user', 'disabled', 1);

  try {
    invalidateUserSessionCache();

    // Token version mismatch → destroyed
    let destroyed = false;
    const req1 = {
      db,
      session: {
        user: { id: 1, role: 'super_admin', token_version: 1 },
        destroy(cb) { destroyed = true; cb(); }
      }
    };
    const res1 = { locals: {} };
    verifySessionUser(req1, res1, () => {});
    assert.equal(destroyed, true);
    assert.equal(req1.session.user, null);

    // Role change syncs live
    invalidateUserSessionCache(1);
    const req2 = { db, session: { user: { id: 1, role: 'super_admin', token_version: 2 } } };
    verifySessionUser(req2, { locals: {} }, () => {});
    assert.equal(req2.session.user.role, 'admin');

    // Disabled user → destroyed
    destroyed = false;
    const req3 = {
      db,
      session: {
        user: { id: 2, role: 'user', token_version: 1 },
        destroy(cb) { destroyed = true; cb(); }
      }
    };
    verifySessionUser(req3, { locals: {} }, () => {});
    assert.equal(destroyed, true);

    // hasPermKey .all boundary fix
    assert.equal(hasPermKey(['articles.all'], 'articles.edit.own'), true);
    assert.equal(hasPermKey(['articles.all'], 'articles_extra.view'), false);
  } finally {
    db.close();
  }
});

test('regex.isSafeRegexPattern blocks ReDoS nested quantifiers and decryptStrict returns null on failure', () => {
  const { isSafeRegexPattern, compile } = require('../server/features/ai-chat/services/regex');
  const { encrypt, decryptStrict } = require('../server/core/infra/crypto-secure');

  assert.equal(isSafeRegexPattern('hello\\s+world'), true);
  assert.equal(isSafeRegexPattern('(a+)+$'), false);
  assert.equal(isSafeRegexPattern('((ab)+)*'), false);
  assert.equal(isSafeRegexPattern('(a|aa)+'), false);
  assert.equal(compile({ find_regex: '(a+)+$', flags: 'g' }), null);

  const enc = encrypt('top-secret-value');
  assert.equal(decryptStrict(enc), 'top-secret-value');
  assert.equal(decryptStrict('ENC:bad:bad:bad'), null);
  assert.equal(decryptStrict('ENC:' + '00'.repeat(16) + ':' + '00'.repeat(16) + ':deadbeef'), null);
});

test('provider.validateProviderEndpoint blocks private/loopback IPs unless allowPrivate is enabled', async () => {
  const { validateProviderEndpoint } = require('../server/features/ai-chat/services/provider');
  const prev = process.env.ALLOW_PRIVATE_AI_ENDPOINTS;
  delete process.env.ALLOW_PRIVATE_AI_ENDPOINTS;
  try {
    await assert.rejects(() => validateProviderEndpoint('http://127.0.0.1:11434/v1'));
    await assert.rejects(() => validateProviderEndpoint('http://localhost:3000/api'));
    await assert.rejects(() => validateProviderEndpoint('http://10.0.0.5:8080/v1'));
    await assert.rejects(() => validateProviderEndpoint('http://169.254.169.254/latest/meta-data/'));
    // allowPrivate explicitly permits local Ollama while still blocking metadata
    const okUrl = await validateProviderEndpoint('http://127.0.0.1:11434/v1', { allowPrivate: true });
    assert.equal(okUrl.hostname, '127.0.0.1');
    await assert.rejects(() => validateProviderEndpoint('http://169.254.169.254/latest/meta-data/', { allowPrivate: true }));
  } finally {
    if (prev !== undefined) process.env.ALLOW_PRIVATE_AI_ENDPOINTS = prev;
  }
});

test('default-avatar.png is valid non-empty PNG, app-shell sets media-src & Permissions-Policy, and dead files removed', () => {
  const avatarPath = path.join(ROOT, 'public', 'assets', 'images', 'default-avatar.png');
  const buf = fs.readFileSync(avatarPath);
  assert.ok(buf.length > 500, 'default-avatar.png must be non-empty');
  assert.equal(buf.slice(0, 8).toString('hex'), '89504e470d0a1a0a');

  const { createSecurityHeadersMiddleware } = require('../server/core/http/app-shell');
  const headers = {};
  const mw = createSecurityHeadersMiddleware({});
  mw(
    { secure: true, protocol: 'https' },
    { setHeader(k, v) { headers[k.toLowerCase()] = v; } },
    () => {}
  );
  assert.match(headers['content-security-policy'], /media-src 'self' data: blob: https:/);
  assert.match(headers['permissions-policy'], /camera=\(\)/);

  // Dead files removed
  [
    'server/utils/sanitize-avatar.js',
    'views/frontend/spreadsheets.ejs',
    'public/js/spreadsheets.js',
    'views/auth/login.ejs',
    'views/image-share/login.ejs',
    'views/image-share/register.ejs',
    'views/image-share/admin/index.ejs'
  ].forEach(rel => {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `Expected dead file removed: ${rel}`);
  });
});

test('static security regression checks: ai-assistant uses api_endpoint+global scope, users disable selects id, backup maps uploads to public/uploads, deployLogs scoped to project_id, upload-protect fail-closed', () => {
  const aiAssist = fs.readFileSync(path.join(ROOT, 'server/features/projects/ai-assistant.service.js'), 'utf8');
  assert.ok(aiAssist.includes('row.api_endpoint'), 'ai-assistant must use api_endpoint');
  assert.ok(aiAssist.includes('user_id IS NULL'), 'ai-assistant must restrict site models to global rows');

  const usersRoute = fs.readFileSync(path.join(ROOT, 'server/features/admin/routes/users.js'), 'utf8');
  assert.ok(usersRoute.includes('SELECT id, username, role, deactivated_at FROM users WHERE id = ?'));

  const backupRoute = fs.readFileSync(path.join(ROOT, 'server/features/admin/routes/backup.js'), 'utf8');
  assert.ok(backupRoute.includes("path.join(projectRoot, 'public', 'uploads')"));
  assert.ok(backupRoute.includes('await initDatabase({ skipSeed: true })'));

  const devopsSvc = fs.readFileSync(path.join(ROOT, 'server/features/projects/devops.service.js'), 'utf8');
  assert.ok(devopsSvc.includes('WHERE id = ? AND project_id = ?'));
  assert.ok(devopsSvc.includes('buildSafeChildEnv(envMap)'));

  const uploadProtect = fs.readFileSync(path.join(ROOT, 'server/core/security/upload-protect.js'), 'utf8');
  assert.ok(uploadProtect.includes("const NOVELS_PREFIX = '/uploads/novels/';"));
  assert.ok(uploadProtect.includes('if (!db) return res.status(503).end();'));

  const apiMessages = fs.readFileSync(path.join(ROOT, 'server/peripheral/api-v1/messages.js'), 'utf8');
  assert.ok(apiMessages.includes("allowFrom === 'following'"));
  assert.ok(apiMessages.includes("allowFrom === 'mutual'"));

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.engines.node, '>=22.0.0');
  assert.equal(pkg.dependencies.jsonwebtoken, undefined);
  assert.equal(pkg.dependencies['reveal.js'], undefined);
  assert.equal(pkg.allowScripts, undefined);
});

test('round-2 audit fixes: safe axios opts, callEmbeddings SSRF block, magic-byte middleware, encrypted TOTP, chunk cleanup', async () => {
  const { getSafeAxiosOptions } = require('../server/core/utils/safe-fetch');
  const safeOpts = getSafeAxiosOptions({ allowPrivate: false });
  assert.equal(safeOpts.maxRedirects, 0);
  assert.ok(safeOpts.httpAgent);
  assert.ok(safeOpts.httpsAgent);
  const privOpts = getSafeAxiosOptions({ allowPrivate: true });
  assert.equal(privOpts.maxRedirects, 0);
  assert.equal(privOpts.httpAgent, undefined);

  // callEmbeddings blocks loopback/private URLs when ALLOW_PRIVATE_AI_ENDPOINTS is unset
  const { callEmbeddings } = require('../server/features/ai-chat/services/provider');
  const prevPriv = process.env.ALLOW_PRIVATE_AI_ENDPOINTS;
  delete process.env.ALLOW_PRIVATE_AI_ENDPOINTS;
  try {
    const embRes = await callEmbeddings({ api_endpoint: 'http://127.0.0.1:11434/v1', model_key: 'm', api_key: '' }, ['hi']);
    assert.equal(embRes, null);
  } finally {
    if (prevPriv !== undefined) process.env.ALLOW_PRIVATE_AI_ENDPOINTS = prevPriv;
  }

  // file-validator PDF & audio headers + verifyUploadedMagicBytes middleware
  const { validateMagicBytes } = require('../server/core/utils/file-validator');
  assert.equal(validateMagicBytes(Buffer.from('%PDF-1.7 test'), 'application/pdf'), true);
  assert.equal(validateMagicBytes(Buffer.from('<html>evil</html>'), 'application/pdf'), false);
  assert.equal(validateMagicBytes(Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00]), 'audio/mpeg'), true);
  assert.equal(validateMagicBytes(Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]), 'audio/wav'), true);
  assert.equal(validateMagicBytes(Buffer.from('OggS\x00\x02'), 'audio/ogg'), true);
  assert.equal(validateMagicBytes(Buffer.from('fLaC\x00\x00'), 'audio/flac'), true);
  assert.equal(validateMagicBytes(Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]), 'audio/mp4'), true);

  const { verifyUploadedMagicBytes } = require('../server/features/admin/routes/upload');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'magic-mw-'));
  try {
    const validPng = path.join(tmpDir, 'ok.png');
    fs.writeFileSync(validPng, Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));
    let passed = false;
    verifyUploadedMagicBytes(['png'])(
      { file: { path: validPng, originalname: 'ok.png', mimetype: 'image/png' } },
      { status() { return this; }, json() { return this; } },
      () => { passed = true; }
    );
    assert.equal(passed, true);

    const fakePng = path.join(tmpDir, 'fake.png');
    fs.writeFileSync(fakePng, Buffer.from('<script>alert(1)</script>'));
    let statusCode = 200;
    passed = false;
    verifyUploadedMagicBytes(['png'])(
      { file: { path: fakePng, originalname: 'fake.png', mimetype: 'image/png' } },
      { status(code) { statusCode = code; return this; }, json() { return this; } },
      () => { passed = true; }
    );
    assert.equal(passed, false);
    assert.equal(statusCode, 400);
    assert.equal(fs.existsSync(fakePng), false, 'fake file must be deleted');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // two-factor-auth supports both plaintext and encrypt()-wrapped secrets
  const { generateSecret, verifyTOTP } = require('../server/features/auth/two-factor-auth.service');
  const { encrypt } = require('../server/core/infra/crypto-secure');
  const nodeCrypto = require('node:crypto');
  const testTotp = (b32) => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const clean = b32.replace(/=/g, '').toUpperCase();
    let bits = 0, value = 0;
    const bytes = [];
    for (let i = 0; i < clean.length; i++) {
      const idx = alphabet.indexOf(clean[i]);
      if (idx === -1) continue;
      value = (value << 5) | idx;
      bits += 5;
      if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
    }
    let counter = Math.floor(Date.now() / 1000 / 30);
    const cBuf = Buffer.alloc(8);
    for (let i = 7; i >= 0; i--) { cBuf[i] = counter & 0xff; counter >>>= 8; }
    const hash = nodeCrypto.createHmac('sha1', Buffer.from(bytes)).update(cBuf).digest();
    const offset = hash[hash.length - 1] & 0xf;
    const bin = ((hash[offset] & 0x7f) << 24) | ((hash[offset + 1] & 0xff) << 16) |
      ((hash[offset + 2] & 0xff) << 8) | (hash[offset + 3] & 0xff);
    return String(bin % 1000000).padStart(6, '0');
  };
  const secret1 = generateSecret();
  const otp1 = testTotp(secret1);
  assert.equal(verifyTOTP(otp1, encrypt(secret1)), true);
  assert.equal(verifyTOTP(otp1, encrypt(secret1)), false, 'replay must be rejected');

  const secret2 = generateSecret();
  const otp2 = testTotp(secret2);
  assert.equal(verifyTOTP(otp2, secret2), true);

  // transfer-pack cleanupExpiredTransferPacks deletes expired chunk rows and temp dirs
  const transferPack = require('../server/features/ai-chat/services/transfer-pack');
  const { createTables } = require('../server/core/db/db-schema');
  const { setUseNativeSql, clearStmtCache } = require('../server/core/db/db-helpers');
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
  try {
    createTables(wrapper);
    wrapper.run("INSERT INTO users (id, username, email, password, role) VALUES (1, 'u1', 'u1@e.com', 'h', 'user')");
    const init = transferPack.initChunkUpload(wrapper, 1, { filename: 'exp.json', totalChunks: 1, totalBytes: 10 });
    const row = wrapper.get('SELECT temp_dir FROM ai_transfer_chunks WHERE upload_id = ?', [init.upload_id]);
    assert.ok(row && fs.existsSync(row.temp_dir));
    wrapper.run("UPDATE ai_transfer_chunks SET expires_at = datetime('now', '-2 hours') WHERE upload_id = ?", [init.upload_id]);
    const cleaned = transferPack.cleanupExpiredTransferPacks(wrapper);
    assert.ok(cleaned >= 1);
    assert.equal(fs.existsSync(row.temp_dir), false);
    assert.equal(wrapper.get('SELECT upload_id FROM ai_transfer_chunks WHERE upload_id = ?', [init.upload_id]), undefined);
  } finally {
    raw.close();
  }
});

test('phase-3 audit fixes: upload-protect caches URL lookups without cover LIKE scan, remaining upload routes enforce magic bytes', () => {
  const apiImagesSrc = fs.readFileSync(path.join(ROOT, 'server/peripheral/api-v1/images.js'), 'utf8');
  assert.ok(apiImagesSrc.includes('validateMagicBytesFile(f.path, f.mimetype)'));
  assert.ok(apiImagesSrc.includes('cleanupUploadedFiles(req.files)'));

  const novelsSrc = fs.readFileSync(path.join(ROOT, 'server/features/admin/routes/novels.js'), 'utf8');
  assert.ok(novelsSrc.includes("verifyUploadedMagicBytes(['jpeg', 'png', 'gif', 'webp'])"));

  const dbPath = require.resolve('../server/core/db/database');
  const protectPath = require.resolve('../server/core/security/upload-protect');
  const authPath = require.resolve('../server/core/security/auth');
  const dbMod = require(dbPath);
  const authMod = require(authPath);
  const origGetDb = dbMod.getDb;
  const origQueryOne = dbMod.queryOne;
  const origResolve = authMod.resolveUserPermKeys;
  const queries = [];
  const raw = new Database(':memory:');
  raw.exec(`
    CREATE TABLE images (id INTEGER PRIMARY KEY, url TEXT);
    CREATE TABLE novels (id INTEGER PRIMARY KEY, cover_image TEXT, status TEXT, uploaded_by INTEGER);
    CREATE TABLE settings (setting_key TEXT, setting_value TEXT);
    CREATE TABLE users (id INTEGER PRIMARY KEY, avatar TEXT);
    CREATE TABLE articles (id INTEGER PRIMARY KEY, cover_image TEXT, content TEXT, status TEXT, author_id INTEGER);
    CREATE TABLE article_attachments (article_id INTEGER, file_path TEXT);
    INSERT INTO articles (id, cover_image, content, status, author_id) VALUES (1, '/uploads/images/cov.png', '<p>hi</p>', 'published', 99);
  `);
  try {
    dbMod.getDb = () => raw;
    dbMod.queryOne = (db, sql, params = []) => {
      queries.push(sql);
      const stmt = db.prepare(sql);
      return params.length ? stmt.get(...params) : stmt.get();
    };
    authMod.resolveUserPermKeys = () => ['articles.access'];
    delete require.cache[protectPath];
    const freshProtect = require(protectPath);
    freshProtect.clearUploadDecisionCache();

    let nextCalls = 0;
    const makeRes = () => ({ status() { return this; }, end() {} });
    // User 1 hits cover_image: should query exact cover_image = ?, NOT content LIKE ?
    freshProtect.protectUploads({ path: '/uploads/images/cov.png', session: { user: { id: 1, role: 'user' } } }, makeRes(), () => { nextCalls++; });
    assert.equal(nextCalls, 1);
    assert.ok(queries.some(q => q.includes('WHERE cover_image = ?')));
    assert.ok(!queries.some(q => q.includes('LIKE ?')), 'cover_image hit must not run LIKE scan');

    // User 2 hits same URL: urlMetaCache must serve article lookup without re-querying articles table
    const countAfterU1 = queries.filter(q => q.includes('FROM articles')).length;
    freshProtect.protectUploads({ path: '/uploads/images/cov.png', session: { user: { id: 2, role: 'user' } } }, makeRes(), () => { nextCalls++; });
    assert.equal(nextCalls, 2);
    assert.equal(queries.filter(q => q.includes('FROM articles')).length, countAfterU1);

    // clearUploadDecisionCache invalidates urlMetaCache so next lookup queries articles again
    freshProtect.clearUploadDecisionCache();
    freshProtect.protectUploads({ path: '/uploads/images/cov.png', session: { user: { id: 3, role: 'user' } } }, makeRes(), () => { nextCalls++; });
    assert.equal(nextCalls, 3);
    assert.equal(queries.filter(q => q.includes('FROM articles')).length, countAfterU1 + 1);
  } finally {
    dbMod.getDb = origGetDb;
    dbMod.queryOne = origQueryOne;
    authMod.resolveUserPermKeys = origResolve;
    delete require.cache[protectPath];
    raw.close();
  }
});

test('round-4 audit fixes: zip-safe guards, persistent TOTP replay protection, upload-protect indexes, downloadImage SSRF guard', async () => {
  const AdmZip = require('adm-zip');
  const { assertSafeZipArchive, assertSafeZipBuffer } = require('../server/core/utils/zip-safe');

  // Valid small zip passes
  const goodZip = new AdmZip();
  goodZip.addFile('doc/hello.txt', Buffer.from('hello world'));
  const goodInfo = assertSafeZipBuffer(goodZip.toBuffer());
  assert.equal(goodInfo.entryCount, 1);

  // Zip-Slip rejected (mutate entryName after addFile because adm-zip sanitizes on insert)
  const slipZip = { getEntries: () => [{ entryName: '../evil.txt', header: { size: 3, compressedSize: 3 } }] };
  assert.throws(() => assertSafeZipArchive(slipZip), /非法路径/);
  assert.throws(() => assertSafeZipArchive({ getEntries: () => [{ entryName: '/etc/passwd', header: { size: 1, compressedSize: 1 } }] }), /非法路径/);

  // Oversized total uncompressed size rejected
  const bigZip = new AdmZip();
  bigZip.addFile('a.bin', Buffer.alloc(1024 * 1024, 0));
  assert.throws(() => assertSafeZipBuffer(bigZip.toBuffer(), { maxTotalBytes: 100 * 1024 }), /超出安全上限/);

  // High compression ratio bomb rejected (entry > 10MB)
  const bombZip = new AdmZip();
  bombZip.addFile('bomb.txt', Buffer.alloc(11 * 1024 * 1024, 0x41));
  assert.throws(() => assertSafeZipBuffer(bombZip.toBuffer(), { maxEntryBytes: 20 * 1024 * 1024, maxTotalBytes: 20 * 1024 * 1024, maxRatio: 50 }), /解压炸弹|压缩比/);

  // Persistent 2FA replay protection survives memory cache clear
  const { generateSecret, verifyTOTP, _clearMemoryUsedSteps } = require('../server/features/auth/two-factor-auth.service');
  const nodeCrypto = require('node:crypto');
  const computeTotp = (b32) => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const clean = b32.replace(/=/g, '').toUpperCase();
    let bits = 0, value = 0;
    const bytes = [];
    for (let i = 0; i < clean.length; i++) {
      const idx = alphabet.indexOf(clean[i]);
      if (idx === -1) continue;
      value = (value << 5) | idx;
      bits += 5;
      if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
    }
    let counter = Math.floor(Date.now() / 1000 / 30);
    const cBuf = Buffer.alloc(8);
    for (let i = 7; i >= 0; i--) { cBuf[i] = counter & 0xff; counter >>>= 8; }
    const hash = nodeCrypto.createHmac('sha1', Buffer.from(bytes)).update(cBuf).digest();
    const offset = hash[hash.length - 1] & 0xf;
    const bin = ((hash[offset] & 0x7f) << 24) | ((hash[offset + 1] & 0xff) << 16) |
      ((hash[offset + 2] & 0xff) << 8) | (hash[offset + 3] & 0xff);
    return String(bin % 1000000).padStart(6, '0');
  };
  const { setUseNativeSql, clearStmtCache } = require('../server/core/db/db-helpers');
  setUseNativeSql(true);
  clearStmtCache();
  const mem = new Database(':memory:');
  const wrapDb = {
    run(sql, params = []) {
      const stmt = mem.prepare(sql);
      return Array.isArray(params) && params.length ? stmt.run(...params) : stmt.run();
    },
    get(sql, params = []) {
      const stmt = mem.prepare(sql);
      return Array.isArray(params) && params.length ? stmt.get(...params) : stmt.get();
    },
    all(sql, params = []) {
      const stmt = mem.prepare(sql);
      return Array.isArray(params) && params.length ? stmt.all(...params) : stmt.all();
    },
    prepare: (sql) => mem.prepare(sql),
    exec: (sql) => mem.exec(sql)
  };
  try {
    const s = generateSecret();
    const otp = computeTotp(s);
    assert.equal(verifyTOTP(otp, s, 1, wrapDb), true);
    // Simulate process restart by wiping in-memory Map
    _clearMemoryUsedSteps();
    assert.equal(verifyTOTP(otp, s, 1, wrapDb), false, 'SQLite persistence must block replay after restart');
  } finally {
    mem.close();
  }

  // db-indexes creates the 4 upload-protect indexes
  const { createTables } = require('../server/core/db/db-schema');
  const { createIndexes } = require('../server/core/db/db-indexes');
  const idxDb = new Database(':memory:');
  const idxWrap = {
    run(sql, params = []) {
      const stmt = idxDb.prepare(sql);
      return Array.isArray(params) && params.length ? stmt.run(...params) : stmt.run();
    },
    prepare: (sql) => idxDb.prepare(sql),
    exec: (sql) => idxDb.exec(sql)
  };
  try {
    createTables(idxWrap);
    createIndexes(idxWrap);
    const names = idxDb.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(r => r.name);
    for (const expected of ['idx_articles_cover', 'idx_article_attachments_path', 'idx_users_avatar', 'idx_novel_chapters_path']) {
      assert.ok(names.includes(expected), `Missing index: ${expected}`);
    }
  } finally {
    idxDb.close();
  }

  // ai-image/services/utils.downloadImage now delegates safely and blocks loopback
  const { downloadImage } = require('../server/features/ai-image/services/utils');
  await assert.rejects(() => downloadImage('http://127.0.0.1:8080/secret.png'));
});

test('round-5 audit fixes: all 20 AI image providers use safeAxios and settings routes are modularized without filepath leak', async () => {
  const { safeAxios, localSafeAxios } = require('../server/features/ai-image/services/utils');
  assert.equal(typeof safeAxios.get, 'function');
  assert.equal(typeof safeAxios.isCancel, 'function');
  assert.equal(typeof localSafeAxios.post, 'function');

  const prev = process.env.ALLOW_PRIVATE_AI_ENDPOINTS;
  delete process.env.ALLOW_PRIVATE_AI_ENDPOINTS;
  try {
    await assert.rejects(() => safeAxios.get('http://127.0.0.1:1/test', { timeout: 2000 }));
  } finally {
    if (prev !== undefined) process.env.ALLOW_PRIVATE_AI_ENDPOINTS = prev;
  }

  const provDir = path.join(ROOT, 'server/features/ai-image/services/providers');
  const provFiles = fs.readdirSync(provDir).filter(f => f.endsWith('.js'));
  assert.equal(provFiles.length, 20);
  for (const f of provFiles) {
    const src = fs.readFileSync(path.join(provDir, f), 'utf8');
    assert.ok(!/require\(['"]axios['"]\)/.test(src), `Provider ${f} must not import raw axios`);
  }

  const backupRouter = require('../server/features/admin/routes/settings-backup');
  const oauthRouter = require('../server/features/admin/routes/settings-oauth');
  assert.equal(typeof backupRouter, 'function');
  assert.equal(typeof oauthRouter, 'function');
  const backupSrc = fs.readFileSync(path.join(ROOT, 'server/features/admin/routes/settings-backup.js'), 'utf8');
  assert.ok(!/filepath:\s*filepath/.test(backupSrc), 'settings-backup must not expose absolute filepath');
});

test('route modularization: split image-share, spreadsheet, and ai-chat routers all load cleanly and stay compact', () => {
  const modules = [
    'server/features/image-share/image-share.routes.js',
    'server/features/image-share/routes/user.routes.js',
    'server/features/image-share/routes/api.routes.js',
    'server/features/office/spreadsheet.routes.js',
    'server/features/office/routes/io.routes.js',
    'server/features/office/routes/collab.routes.js',
    'server/features/office/routes/admin-ai.routes.js',
    'server/features/ai-chat/ai-chat.routes.js',
    'server/features/ai-chat/routes/media-prefs.routes.js',
    'server/features/ai-chat/routes/worldbook-memory.routes.js',
    'server/features/ai-chat/routes/roles-models.routes.js',
    'server/features/ai-chat/routes/image-presets.routes.js',
    'server/features/ai-chat/routes/workshop-transfer.routes.js',
    'server/features/ai-chat/routes/scale-extensions.routes.js'
  ];
  for (const rel of modules) {
    const r = require(path.join(ROOT, rel));
    assert.equal(typeof r, 'function', `${rel} must export an Express router`);
  }
  const lineCount = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8').split(/\r?\n/).length;
  assert.ok(lineCount('server/features/image-share/image-share.routes.js') < 400);
  assert.ok(lineCount('server/features/office/spreadsheet.routes.js') < 400);
  assert.ok(lineCount('server/features/ai-chat/ai-chat.routes.js') < 1800);
});

test('round-6 external-review fixes: runtime exec gate, no global SSRF bypass, WebP/WAV RIFF check, fail-closed session store, atomic 2FA, tighter body limits & CSP', async () => {
  // P0: managed-runtime code execution gate & memory limit
  const rtCore = require('../server/features/projects/managed-runtime.core');
  const prevIso = process.env.PROJECT_RUNTIME_ISOLATED;
  const prevUid = process.env.PROJECT_RUNTIME_UID;
  const prevAllowUntrusted = process.env.ALLOW_UNTRUSTED_PROJECT_RUNTIME;
  delete process.env.PROJECT_RUNTIME_ISOLATED;
  delete process.env.PROJECT_RUNTIME_UID;
  delete process.env.ALLOW_UNTRUSTED_PROJECT_RUNTIME;
  try {
    assert.equal(rtCore.canExecuteProjectCode({ role: 'user' }), false);
    assert.equal(rtCore.canExecuteProjectCode({ role: 'admin' }), false);
    assert.equal(rtCore.canExecuteProjectCode({ role: 'super_admin' }), true);
    const spOpts = rtCore.buildIsolatedSpawnOptions('/tmp/p', { FOO: '1' });
    assert.equal(spOpts.shell, false);
    assert.match(spOpts.env.NODE_OPTIONS, /--max-old-space-size=\d+/);
  } finally {
    if (prevIso !== undefined) process.env.PROJECT_RUNTIME_ISOLATED = prevIso;
    if (prevUid !== undefined) process.env.PROJECT_RUNTIME_UID = prevUid;
    if (prevAllowUntrusted !== undefined) process.env.ALLOW_UNTRUSTED_PROJECT_RUNTIME = prevAllowUntrusted;
  }

  // P1: cloud safeAxios MUST ignore ALLOW_PRIVATE_AI_ENDPOINTS=1; localSafeAxios enforces host allowlist
  const { safeAxios, assertAllowedLocalAiUrl } = require('../server/features/ai-image/services/utils');
  const prevPriv = process.env.ALLOW_PRIVATE_AI_ENDPOINTS;
  process.env.ALLOW_PRIVATE_AI_ENDPOINTS = '1';
  try {
    await assert.rejects(() => safeAxios.get('http://127.0.0.1:1/test', { timeout: 2000 }));
  } finally {
    if (prevPriv !== undefined) process.env.ALLOW_PRIVATE_AI_ENDPOINTS = prevPriv;
    else delete process.env.ALLOW_PRIVATE_AI_ENDPOINTS;
  }
  assert.ok(assertAllowedLocalAiUrl('http://127.0.0.1:8188/prompt'));
  assert.throws(() => assertAllowedLocalAiUrl('http://169.254.169.254/latest/meta-data/'));
  assert.throws(() => assertAllowedLocalAiUrl('http://10.0.0.5:8188/prompt'));

  // P1: novel upload limits tightened
  const uploadMod = require('../server/features/admin/routes/upload');
  assert.ok(uploadMod.MAX_NOVEL_BATCH_FILES <= 50);
  assert.ok(uploadMod.MAX_NOVEL_BATCH_TOTAL_BYTES <= 50 * 1024 * 1024);

  // P1: fail-closed production session store
  const appShell = require('../server/core/http/app-shell');
  assert.throws(() => appShell.createSharedSessionStore({
    isProduction: true,
    isNativeSqlFn: () => false,
    label: '[test]'
  }));
  assert.throws(() => appShell.createSharedSessionStore({
    isProduction: true,
    isNativeSqlFn: () => true,
    StoreClass: function Broken() { throw new Error('boom'); },
    label: '[test]'
  }));
  assert.equal(appShell.createSharedSessionStore({
    isProduction: false,
    isNativeSqlFn: () => true,
    StoreClass: function Broken() { throw new Error('boom'); },
    label: '[test]'
  }), undefined);

  // P2: tighter body limits & Stage-1 CSP tightening
  assert.equal(appShell.DEFAULT_LARGE_BODY_PATHS.includes('/api/v1'), false);
  assert.equal(appShell.DEFAULT_LARGE_BODY_PATHS.includes('/api/v1/articles'), true);
  const cspMw = appShell.createSecurityHeadersMiddleware({});
  const getCsp = (reqPath) => {
    const h = {};
    cspMw({ secure: true, protocol: 'https', path: reqPath }, { setHeader(k, v) { h[k.toLowerCase()] = v; } }, () => {});
    return h['content-security-policy'];
  };
  const normalCsp = getCsp('/articles');
  assert.doesNotMatch(normalCsp, /script-src[^;]*'unsafe-eval'/);
  assert.doesNotMatch(normalCsp, /script-src[^;]*data:/);
  assert.doesNotMatch(normalCsp, /worker-src[^;]*data:/);
  assert.match(getCsp('/office/1'), /script-src[^;]*'unsafe-eval'/);
  assert.doesNotMatch(getCsp('/share/abc'), /script-src[^;]*'unsafe-eval'/);
  assert.doesNotMatch(getCsp('/share/abc/embed'), /script-src[^;]*'unsafe-eval'/);
  assert.doesNotMatch(getCsp('/share/pm_demo'), /script-src[^;]*'unsafe-eval'/);

  // P2: complete WebP/WAV RIFF subtype check
  const { validateMagicBytes } = require('../server/core/utils/file-validator');
  const wavBuf = Buffer.from('RIFF\x00\x00\x00\x00WAVEfmt ');
  const webpBuf = Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ');
  assert.equal(validateMagicBytes(wavBuf, 'image/webp'), false);
  assert.equal(validateMagicBytes(webpBuf, 'image/webp'), true);
  assert.equal(validateMagicBytes(webpBuf, 'audio/wav'), false);
  assert.equal(validateMagicBytes(wavBuf, 'audio/wav'), true);

  // P2: atomic fail-closed 2FA replay protection
  const { generateSecret, verifyTOTP, _clearMemoryUsedSteps } = require('../server/features/auth/two-factor-auth.service');
  const nodeCrypto = require('node:crypto');
  const makeOtp = (b32) => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const clean = b32.replace(/=/g, '').toUpperCase();
    let bits = 0, value = 0;
    const bytes = [];
    for (let i = 0; i < clean.length; i++) {
      const idx = alphabet.indexOf(clean[i]);
      if (idx === -1) continue;
      value = (value << 5) | idx;
      bits += 5;
      if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
    }
    let counter = Math.floor(Date.now() / 1000 / 30);
    const cBuf = Buffer.alloc(8);
    for (let i = 7; i >= 0; i--) { cBuf[i] = counter & 0xff; counter >>>= 8; }
    const hash = nodeCrypto.createHmac('sha1', Buffer.from(bytes)).update(cBuf).digest();
    const offset = hash[hash.length - 1] & 0xf;
    const bin = ((hash[offset] & 0x7f) << 24) | ((hash[offset + 1] & 0xff) << 16) |
      ((hash[offset + 2] & 0xff) << 8) | (hash[offset + 3] & 0xff);
    return String(bin % 1000000).padStart(6, '0');
  };
  const sFail = generateSecret();
  const brokenDb = { run() { throw new Error('disk full'); }, get() { return null; } };
  assert.equal(verifyTOTP(makeOtp(sFail), sFail, 1, brokenDb), false, 'must fail closed when replay DB fails');
  _clearMemoryUsedSteps();
});

test('round-7 external-review fixes: unified build isolation, reserved env blocking, streaming batch upload limit, /share CSP, secure scaffolder', async () => {
  const http = require('node:http');
  const os = require('node:os');
  const express = require('express');
  const multer = require('multer');
  const rtCore = require('../server/features/projects/managed-runtime.core');
  const devops = require('../server/features/projects/devops.service');

  // P0/P1: reserved env keys rejected in both setEnvVar() and buildSafeChildEnv()
  for (const k of ['PATH', 'NODE_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'GIT_SSH_COMMAND', 'NPM_CONFIG_SCRIPT_SHELL']) {
    assert.equal(rtCore.isReservedEnvKey(k), true, `${k} must be reserved`);
  }
  assert.equal(rtCore.isReservedEnvKey('MY_APP_TOKEN'), false);

  const mergedEnv = rtCore.buildSafeChildEnv({
    PATH: '/evil/bin',
    NODE_OPTIONS: '--require=/tmp/evil.js',
    LD_PRELOAD: '/tmp/evil.so',
    GIT_SSH_COMMAND: 'id',
    MY_APP_TOKEN: 'ok-123'
  });
  assert.equal(mergedEnv.MY_APP_TOKEN, 'ok-123');
  assert.notEqual(mergedEnv.PATH, '/evil/bin');
  assert.equal(mergedEnv.NODE_OPTIONS, undefined);
  assert.equal(mergedEnv.LD_PRELOAD, undefined);
  assert.equal(mergedEnv.GIT_SSH_COMMAND, undefined);

  const spOpts = rtCore.buildIsolatedSpawnOptions(os.tmpdir(), { NODE_OPTIONS: '--require=/evil.js', FOO: '1' });
  assert.doesNotMatch(spOpts.env.NODE_OPTIONS, /--require/);
  assert.match(spOpts.env.NODE_OPTIONS, /^--max-old-space-size=\d+$/);

  const mockDb = { run() { throw new Error('should not write reserved env'); } };
  assert.throws(() => devops.setEnvVar(mockDb, 1, 'NODE_OPTIONS', '--require=x'), (err) => err && err.status === 400);
  assert.throws(() => devops.setEnvVar(mockDb, 1, 'PATH', '/evil'), (err) => err && err.status === 400);
  assert.throws(() => devops.setEnvVar(mockDb, 1, 'GIT_SSH_COMMAND', 'evil'), (err) => err && err.status === 400);

  // P0: devops & sys-runtime build commands both delegate to unified runIsolatedCommandAsync (no naked spawn)
  const devopsSrc = fs.readFileSync(path.join(ROOT, 'server/features/projects/devops.service.js'), 'utf8');
  const sysRtSrc = fs.readFileSync(path.join(ROOT, 'server/features/projects/sys-runtime.service.js'), 'utf8');
  assert.match(devopsSrc, /runIsolatedCommandAsync\s*\(/);
  assert.doesNotMatch(devopsSrc, /\bspawn\s*\(/);
  assert.match(sysRtSrc, /runIsolatedCommandAsync\s*\(/);
  for (const m of sysRtSrc.matchAll(/\bspawn\s*\(([^;]+)\);/g)) {
    assert.match(m[1], /buildIsolatedSpawnOptions\s*\(/, 'every spawn in sys-runtime must use buildIsolatedSpawnOptions');
  }

  // Verify runIsolatedCommandAsync executes with forced NODE_OPTIONS
  const out = await devops.runCommandAsync('node', ['-e', 'console.log(process.env.NODE_OPTIONS)'], os.tmpdir(), rtCore.buildSafeChildEnv({ NODE_OPTIONS: '--require=/nope' }), null, 10000);
  assert.match(out, /^--max-old-space-size=\d+$/);

  // P0: isOsIsolationConfigured rejects self UID on POSIX and unverified container flag
  const prevIso = process.env.PROJECT_RUNTIME_ISOLATED;
  const prevUid = process.env.PROJECT_RUNTIME_UID;
  try {
    delete process.env.PROJECT_RUNTIME_UID;
    process.env.PROJECT_RUNTIME_ISOLATED = '1';
    if (!rtCore.isRunningInContainer()) {
      assert.equal(rtCore.isOsIsolationConfigured(), false, 'PROJECT_RUNTIME_ISOLATED=1 alone without container must not claim isolation');
    }
    if (process.platform !== 'win32' && typeof process.getuid === 'function') {
      process.env.PROJECT_RUNTIME_ISOLATED = '0';
      process.env.PROJECT_RUNTIME_UID = String(process.getuid());
      assert.equal(rtCore.getValidatedRuntimeUid(), null, 'same UID as host process must be rejected');
      assert.equal(rtCore.isOsIsolationConfigured(), false);
    }
  } finally {
    if (prevIso !== undefined) process.env.PROJECT_RUNTIME_ISOLATED = prevIso;
    else delete process.env.PROJECT_RUNTIME_ISOLATED;
    if (prevUid !== undefined) process.env.PROJECT_RUNTIME_UID = prevUid;
    else delete process.env.PROJECT_RUNTIME_UID;
  }

  // P1: streaming bounded storage aborts oversized batch mid-stream and leaves 0 residual files
  const { createBoundedDiskStorage } = require('../server/features/admin/routes/upload');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wangzhan-bounded-'));
  const boundedUpload = multer({
    storage: createBoundedDiskStorage({
      destination: (_req, _file, cb) => cb(null, tmpDir),
      filename: (_req, file, cb) => cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}-${file.originalname}`),
      maxTotalBytes: 120 * 1024
    }),
    limits: { fileSize: 100 * 1024, files: 10 }
  });
  const app = express();
  app.post('/upload', (req, res) => {
    boundedUpload.array('chapter_files', 10)(req, res, (err) => {
      if (err) {
        return res.status(err.status || 400).json({ code: err.code || '', error: err.message });
      }
      return res.json({ count: (req.files || []).length });
    });
  });
  const server = http.createServer(app);
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  try {
    const port = server.address().port;
    const form = new FormData();
    const chunk60k = Buffer.alloc(60 * 1024, 0x61);
    form.append('chapter_files', new Blob([chunk60k], { type: 'text/plain' }), 'c1.txt');
    form.append('chapter_files', new Blob([chunk60k], { type: 'text/plain' }), 'c2.txt');
    form.append('chapter_files', new Blob([chunk60k], { type: 'text/plain' }), 'c3.txt');
    const resp = await fetch(`http://127.0.0.1:${port}/upload`, { method: 'POST', body: form });
    assert.equal(resp.status, 413);
    const body = await resp.json();
    assert.equal(body.code, 'LIMIT_BATCH_TOTAL_SIZE');
    const remaining = fs.readdirSync(tmpDir);
    assert.deepEqual(remaining, [], 'aborted batch must leave 0 files on disk');
  } finally {
    await new Promise(resolve => { server.close(resolve); });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // P2: scaffolder defaults to authenticated + permission + CSRF protected routes
  const scaffolderSrc = fs.readFileSync(path.join(ROOT, 'scripts/new-feature.js'), 'utf8');
  assert.match(scaffolderSrc, /isAuthenticated/);
  assert.match(scaffolderSrc, /hasFrontendPermission/);
  assert.match(scaffolderSrc, /doubleSubmitCookie/);
});
