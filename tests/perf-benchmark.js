/**
 * Phase 1 性能基准测试（真实本地可复现指标对比）
 * 运行：node tests/perf-benchmark.js
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { performance } = require('node:perf_hooks');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wangzhan-bench-'));
const appRootPath = require.resolve('../server/core/infra/app-root');
require.cache[appRootPath] = {
  id: appRootPath,
  filename: appRootPath,
  loaded: true,
  exports: {
    projectRoot: tmpRoot,
    publicDir: path.join(tmpRoot, 'public'),
    uploadsDir: path.join(tmpRoot, 'public', 'uploads'),
    backupDir: path.join(tmpRoot, 'backups'),
    databasePath: path.join(tmpRoot, 'bench.sqlite'),
    dataDir: path.join(tmpRoot, 'data'),
    officeDocsDir: path.join(tmpRoot, 'data', 'office-docs')
  }
};
fs.mkdirSync(path.join(tmpRoot, 'public', 'uploads'), { recursive: true });
fs.mkdirSync(path.join(tmpRoot, 'backups'), { recursive: true });

const { initDatabase, closeDatabase, queryAll, queryOne } = require('../server/core/db/database');
const { getUserPermKeys, invalidateUserPermCache } = require('../server/core/security/auth');

async function main() {
  const db = await initDatabase();
  try {
    db.run("INSERT INTO users (id, uid, username, password, role, status) VALUES (501, 'BU1', 'bench_user', 'h', 'user', 'active')");
    for (let i = 0; i < 25; i++) {
      db.run('INSERT INTO user_permissions (user_id, perm_key) VALUES (501, ?)', [`perm.mod${i}.view`]);
    }

    // 1. RBAC 权限读取：无缓存逐次 SQL vs 有缓存命中
    const ITERS_RBAC = 5000;
    const t0 = performance.now();
    for (let i = 0; i < ITERS_RBAC; i++) {
      invalidateUserPermCache(501);
      getUserPermKeys(db, 501);
    }
    const msUncached = performance.now() - t0;

    invalidateUserPermCache(501);
    getUserPermKeys(db, 501); // warm
    const t1 = performance.now();
    for (let i = 0; i < ITERS_RBAC; i++) {
      getUserPermKeys(db, 501);
    }
    const msCached = performance.now() - t1;

    // 2. N+1 统计查询 vs 单次聚合查询（插入 1000 张测试角色卡）
    for (let i = 0; i < 1000; i++) {
      const src = ['official', 'imported', 'shared', 'user'][i % 4];
      db.run(
        "INSERT INTO ai_roles (name, system_prompt, is_official, is_shared, source_type, world_book, import_count, view_count) VALUES (?, 'prompt', ?, ?, ?, ?, ?, ?)",
        [`role_${i}`, i % 3 === 0 ? 1 : 0, i % 5 === 0 ? 1 : 0, src, i % 2 === 0 ? '{"entries":[]}' : '', i % 7, i % 11]
      );
    }
    const N1_ITERS = 200;
    const types = ['official', 'imported', 'shared', 'user'];
    const tN1 = performance.now();
    for (let k = 0; k < N1_ITERS; k++) {
      queryOne(db, 'SELECT COUNT(*) AS c FROM ai_roles');
      queryOne(db, 'SELECT COUNT(*) AS c FROM ai_roles WHERE is_official = 1');
      queryOne(db, 'SELECT COUNT(*) AS c FROM ai_roles WHERE is_shared = 1');
      for (const t of types) {
        queryOne(db, 'SELECT COUNT(*) AS c FROM ai_roles WHERE source_type = ?', [t]);
      }
      queryOne(db, "SELECT COUNT(*) AS c FROM ai_roles WHERE world_book <> ''");
      queryOne(db, 'SELECT COALESCE(SUM(import_count), 0) AS c FROM ai_roles');
      queryOne(db, 'SELECT COALESCE(SUM(view_count), 0) AS c FROM ai_roles');
    }
    const msN1 = performance.now() - tN1;

    const tAgg = performance.now();
    for (let k = 0; k < N1_ITERS; k++) {
      queryOne(db, `SELECT COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN is_official = 1 THEN 1 ELSE 0 END), 0) AS official,
        COALESCE(SUM(CASE WHEN is_shared = 1 THEN 1 ELSE 0 END), 0) AS shared,
        COALESCE(SUM(CASE WHEN world_book <> '' THEN 1 ELSE 0 END), 0) AS with_book,
        COALESCE(SUM(import_count), 0) AS imports,
        COALESCE(SUM(view_count), 0) AS views FROM ai_roles`);
      queryAll(db, 'SELECT source_type, COUNT(*) AS c FROM ai_roles GROUP BY source_type');
    }
    const msAgg = performance.now() - tAgg;

    // 3. 响应压缩对比（public/js/ai-chat.js）
    const jsPath = path.join(__dirname, '..', 'public', 'js', 'ai-chat.js');
    const jsBuf = fs.readFileSync(jsPath);
    const brBuf = zlib.brotliCompressSync(jsBuf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } });
    const gzBuf = zlib.gzipSync(jsBuf, { level: 6 });

    console.log(JSON.stringify({
      rbac: {
        iterations: ITERS_RBAC,
        uncachedMs: Number(msUncached.toFixed(2)),
        cachedMs: Number(msCached.toFixed(2)),
        speedupX: Number((msUncached / Math.max(msCached, 0.01)).toFixed(1))
      },
      statsAggregation: {
        iterations: N1_ITERS,
        multiScanMs: Number(msN1.toFixed(2)),
        singleAggMs: Number(msAgg.toFixed(2)),
        speedupX: Number((msN1 / Math.max(msAgg, 0.01)).toFixed(2))
      },
      compression: {
        file: 'public/js/ai-chat.js',
        rawKB: Number((jsBuf.length / 1024).toFixed(1)),
        brKB: Number((brBuf.length / 1024).toFixed(1)),
        brSavedPct: Number(((1 - brBuf.length / jsBuf.length) * 100).toFixed(1)),
        gzipKB: Number((gzBuf.length / 1024).toFixed(1)),
        gzipSavedPct: Number(((1 - gzBuf.length / jsBuf.length) * 100).toFixed(1))
      }
    }, null, 2));
  } finally {
    await closeDatabase();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
