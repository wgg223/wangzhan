/**
 * 安全可控 DevOps 部署与运维服务
 * 能力：
 *   - 异步 spawn git clone/fetch/checkout + 白名单构建预设（零 execSync 阻塞、零任意命令注入）
 *   - SSE 实时部署日志广播 + 敏感环境变量自动脱敏
 *   - 分支/Tag/Commit 历史查询与一键回滚
 *   - AES-256-GCM 加密环境变量（dev / staging / prod 分组）
 *   - GitHub Webhook HMAC-SHA256 + timingSafeEqual 验签
 *   - 系统模块关联数据表 JSON 快照备份与安全还原
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { queryAll, queryOne, saveDatabase } = require('../../core/db/database');
const { encrypt, decryptStrict } = require('../../core/infra/crypto-secure');
const appRoot = require('../../core/infra/app-root');
const runtimeService = require('./runtime.service');
const { buildSafeChildEnv, resolveSpawnSpec } = require('./managed-runtime.core');

const SNAPSHOT_DIR = path.join(appRoot.projectRoot, 'data', 'project-snapshots');

const BUILD_PRESETS = {
  none: { label: '仅同步代码（不执行构建）', steps: [] },
  'npm-ci': { label: '安装生产依赖 (npm ci --omit=dev)', steps: [['npm', ['ci', '--omit=dev']]] },
  'npm-build': { label: '安装并构建 (npm ci && npm run build)', steps: [['npm', ['ci']], ['npm', ['run', 'build']]] },
  'npm-test': { label: '安装并测试 (npm ci && npm test)', steps: [['npm', ['ci']], ['npm', ['test']]] }
};

const deploySubscribers = new Map(); // deployId -> Set<res>

function isValidGithubUrl(url) {
  return /^https:\/\/github\.com\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+(?:\.git)?\/?$/.test(String(url || '').trim());
}

function isValidGitRef(ref) {
  return /^[a-zA-Z0-9._/-]{1,120}$/.test(String(ref || '').trim()) && !String(ref).includes('..');
}

function scrubSecrets(text, secretValues = []) {
  let out = String(text || '');
  for (const val of secretValues) {
    if (val && val.length >= 4) out = out.split(val).join('***');
  }
  return out;
}

function emitDeployLog(deployId, line, secretValues = []) {
  const safe = scrubSecrets(line, secretValues);
  const subs = deploySubscribers.get(Number(deployId));
  if (subs) {
    for (const res of subs) {
      if (!res.writableEnded) {
        try { res.write(`event: log\ndata: ${JSON.stringify({ line: safe })}\n\n`); } catch (e) { /* ignore */ }
      }
    }
  }
  return safe;
}

function emitDeployDone(deployId, status, commitSha) {
  const subs = deploySubscribers.get(Number(deployId));
  if (!subs) return;
  for (const res of subs) {
    if (!res.writableEnded) {
      try {
        res.write(`event: done\ndata: ${JSON.stringify({ status, commitSha })}\n\n`);
        res.end();
      } catch (e) { /* ignore */ }
    }
  }
  deploySubscribers.delete(Number(deployId));
}

function subscribeDeployLogs(db, projectId, deployId, res) {
  if (res === undefined) {
    // 兼容旧 3 参数签名（仅内部调用）
    res = deployId;
    deployId = projectId;
    projectId = null;
  }
  const id = Number(deployId);
  const pid = projectId !== null && projectId !== undefined ? Number(projectId) : null;
  const row = pid !== null
    ? queryOne(db, 'SELECT * FROM pm_deployments WHERE id = ? AND project_id = ?', [id, pid])
    : queryOne(db, 'SELECT * FROM pm_deployments WHERE id = ?', [id]);
  if (!row) {
    return res.status(404).json({ success: false, error: '部署记录不存在' });
  }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  if (row.log_text) {
    for (const line of String(row.log_text).split('\n').slice(-120)) {
      if (line) try { res.write(`event: log\ndata: ${JSON.stringify({ line })}\n\n`); } catch (e) { break; }
    }
  }
  if (row.status === 'success' || row.status === 'failed') {
    try { res.write(`event: done\ndata: ${JSON.stringify({ status: row.status, commitSha: row.commit_sha || '' })}\n\n`); res.end(); } catch (e) { /* ignore */ }
    return;
  }
  if (!deploySubscribers.has(id)) deploySubscribers.set(id, new Set());
  deploySubscribers.get(id).add(res);
  res.on('close', () => {
    const s = deploySubscribers.get(id);
    if (s) s.delete(res);
  });
}

function runCommandAsync(bin, args, cwd, env, onLine, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const { cmd, args: resolvedArgs } = resolveSpawnSpec(bin, args);
    const child = spawn(cmd, resolvedArgs, { cwd, env, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let combined = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) { /* ignore */ }
      reject(new Error(`命令超时 (${timeoutMs}ms): ${bin} ${args.join(' ')}`));
    }, timeoutMs);

    const handleChunk = chunk => {
      const text = chunk.toString('utf8');
      combined += text;
      for (const line of text.split(/\r?\n/)) {
        if (line.trim() && onLine) onLine(line);
      }
    };
    child.stdout.on('data', handleChunk);
    child.stderr.on('data', handleChunk);
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('exit', code => {
      clearTimeout(timer);
      if (code === 0) resolve(combined.trim());
      else reject(new Error(`命令退出码 ${code}: ${combined.slice(-500)}`));
    });
  });
}

// ============ 加密环境变量 ============
function listEnvVars(db, projectId, scope = null) {
  const rows = scope
    ? queryAll(db, 'SELECT id, project_id, env_key, scope, updated_by, updated_at FROM pm_env_vars WHERE project_id = ? AND scope = ? ORDER BY env_key ASC', [projectId, scope])
    : queryAll(db, 'SELECT id, project_id, env_key, scope, updated_by, updated_at FROM pm_env_vars WHERE project_id = ? ORDER BY scope ASC, env_key ASC', [projectId]);
  return rows.map(r => ({ ...r, value_masked: '••••••••' }));
}

function setEnvVar(db, projectId, envKey, envValue, scope = 'prod', userId = null) {
  const key = String(envKey || '').trim().toUpperCase();
  if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(key)) {
    throw Object.assign(new Error('环境变量名仅允许大写字母/数字/下划线，且不能以数字开头'), { status: 400 });
  }
  const safeScope = ['dev', 'staging', 'prod'].includes(scope) ? scope : 'prod';
  const enc = encrypt(String(envValue ?? ''));
  db.run(
    `INSERT INTO pm_env_vars (project_id, env_key, env_value_enc, scope, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(project_id, env_key, scope) DO UPDATE SET env_value_enc = excluded.env_value_enc, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`,
    [projectId, key, enc, safeScope, userId]
  );
  saveDatabase();
  return { env_key: key, scope: safeScope, value_masked: '••••••••' };
}

function deleteEnvVar(db, projectId, envId) {
  db.run('DELETE FROM pm_env_vars WHERE id = ? AND project_id = ?', [envId, projectId]);
  saveDatabase();
}

function getDecryptedEnvMap(db, projectId, scope = 'prod') {
  const rows = queryAll(db, 'SELECT env_key, env_value_enc FROM pm_env_vars WHERE project_id = ? AND scope = ?', [projectId, scope]);
  const map = {};
  for (const r of rows) {
    try {
      const dec = decryptStrict(r.env_value_enc);
      if (dec !== null && dec !== undefined) map[r.env_key] = String(dec);
    } catch (e) { /* skip corrupted */ }
  }
  return map;
}

// ============ Webhook HMAC-SHA256 验签 ============
function verifyGithubWebhookSignature(secret, rawBody, signatureHeader) {
  if (!secret || !rawBody || !signatureHeader) return false;
  const sig = String(signatureHeader).trim();
  if (!sig.startsWith('sha256=')) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  try {
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch (e) {
    return false;
  }
}

// ============ 异步部署与 Commit 回滚 ============
async function executeDeployment(db, deployId, project, opts = {}) {
  const projectDir = runtimeService.getProjectDir(project.project_key);
  const deployBase = runtimeService.DEPLOY_BASE_DIR;
  const presetKey = BUILD_PRESETS[opts.buildPreset] ? opts.buildPreset : 'none';
  const preset = BUILD_PRESETS[presetKey];
  const ref = opts.targetRef || project.default_branch || 'main';
  const rtCfg = runtimeService.getOrCreateRuntimeConfig(db, project.id);
  const envMap = getDecryptedEnvMap(db, project.id, rtCfg.env_scope || 'prod');
  const secretValues = Object.values(envMap).filter(Boolean);

  const logs = [];
  const log = line => {
    const clean = emitDeployLog(deployId, line, secretValues);
    logs.push(clean);
  };

  let commitSha = '';
  let commitMsg = '';
  try {
    db.run("UPDATE pm_deployments SET status = 'running' WHERE id = ?", [deployId]);
    saveDatabase();
    fs.mkdirSync(deployBase, { recursive: true });

    const childEnv = buildSafeChildEnv(envMap);
    if (opts.rollbackSha) {
      log(`准备回滚至 Commit: ${opts.rollbackSha}`);
      await runCommandAsync('git', ['fetch', '--all', '--tags'], projectDir, childEnv, log, 90000);
      await runCommandAsync('git', ['checkout', opts.rollbackSha], projectDir, childEnv, log, 30000);
    } else if (!fs.existsSync(projectDir)) {
      log(`首次克隆仓库: ${project.github_url} (分支: ${ref})`);
      await runCommandAsync('git', ['clone', '--branch', ref, '--depth', '50', project.github_url, projectDir], deployBase, childEnv, log, 120000);
    } else {
      log(`拉取最新代码: ${ref}`);
      await runCommandAsync('git', ['fetch', 'origin'], projectDir, childEnv, log, 90000);
      await runCommandAsync('git', ['checkout', ref], projectDir, childEnv, log, 30000);
      await runCommandAsync('git', ['reset', '--hard', `origin/${ref}`], projectDir, childEnv, log, 30000);
    }

    commitSha = (await runCommandAsync('git', ['rev-parse', '--short', 'HEAD'], projectDir, childEnv, null, 10000)).trim();
    commitMsg = (await runCommandAsync('git', ['log', '-1', '--pretty=%s'], projectDir, childEnv, null, 10000)).trim().slice(0, 200);
    log(`当前版本: ${commitSha} ${commitMsg}`);

    for (const [bin, args] of preset.steps) {
      log(`执行构建步骤: ${bin} ${args.join(' ')}`);
      await runCommandAsync(bin, args, projectDir, childEnv, log, 180000);
    }

    if (opts.autoStart !== false && Boolean(rtCfg.auto_start)) {
      log('部署完成，正在启动/重启托管运行时...');
      const rtRes = await runtimeService.startProjectApp(db, project, envMap);
      log(rtRes.ok ? `✅ 运行时已就绪 (${rtRes.runtimeType}) → ${rtRes.previewUrl}` : `⚠ 运行时未能自动启动: ${rtRes.error}`);
    }

    db.run(
      "UPDATE pm_deployments SET status = 'success', commit_sha = ?, commit_message = ?, log_text = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ?",
      [commitSha, commitMsg, logs.join('\n').slice(-20000), deployId]
    );
    saveDatabase();
    emitDeployDone(deployId, 'success', commitSha);
  } catch (err) {
    log(`❌ 部署失败: ${err.message}`);
    db.run(
      "UPDATE pm_deployments SET status = 'failed', commit_sha = ?, commit_message = ?, log_text = ?, finished_at = CURRENT_TIMESTAMP WHERE id = ?",
      [commitSha, commitMsg, logs.join('\n').slice(-20000), deployId]
    );
    saveDatabase();
    emitDeployDone(deployId, 'failed', commitSha);
  }
}

function startDeployment(db, project, user, opts = {}) {
  if (!isValidGithubUrl(project.github_url)) {
    throw Object.assign(new Error('项目尚未配置有效的 GitHub HTTPS 仓库 URL'), { status: 400 });
  }
  const presetKey = opts.buildPreset && BUILD_PRESETS[opts.buildPreset] ? opts.buildPreset : (project.build_preset || 'none');
  const targetRef = opts.rollbackSha || opts.targetRef || project.default_branch || 'main';
  if (opts.rollbackSha) {
    if (!/^[0-9a-f]{7,40}$/i.test(opts.rollbackSha)) {
      throw Object.assign(new Error('无效的 Commit SHA'), { status: 400 });
    }
  } else if (!isValidGitRef(targetRef)) {
    throw Object.assign(new Error('无效的 Git 分支或标签名'), { status: 400 });
  }

  const res = db.run(
    `INSERT INTO pm_deployments (project_id, target_ref, build_preset, trigger_source, status, triggered_by)
     VALUES (?, ?, ?, ?, 'pending', ?)`,
    [project.id, targetRef, presetKey, opts.triggerSource || 'manual', user ? user.id : null]
  );
  const deployId = Number(res.lastInsertRowid);
  saveDatabase();

  setImmediate(() => {
    executeDeployment(db, deployId, project, {
      targetRef,
      rollbackSha: opts.rollbackSha || '',
      buildPreset: presetKey,
      autoStart: opts.autoStart !== false
    }).catch(() => {});
  });
  return { deployId, status: 'pending', targetRef, buildPreset: presetKey };
}

async function listRepoCommits(projectKey) {
  const dir = runtimeService.getProjectDir(projectKey);
  if (!fs.existsSync(dir)) return [];
  try {
    const out = await runCommandAsync('git', ['log', '-n', '20', '--pretty=%h%x1f%s%x1f%an%x1f%ci'], dir, buildSafeChildEnv(), null, 10000);
    return out.split(/\r?\n/).filter(Boolean).map(line => {
      const [sha, message, author, date] = line.split('\x1f');
      return { sha, message, author, date };
    });
  } catch (e) {
    return [];
  }
}

// ============ 系统模块数据快照备份与还原 ============
function getExistingTableSet(db) {
  const rows = queryAll(db, "SELECT name FROM sqlite_master WHERE type='table'");
  return new Set(rows.map(r => r.name));
}

function createModuleSnapshot(db, systemProjectId, tables, label, user) {
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  const existingTables = getExistingTableSet(db);
  const data = {};
  const rowCounts = {};
  for (const t of tables) {
    if (!/^[a-z][a-z0-9_]*$/.test(t) || !existingTables.has(t)) continue;
    const rows = queryAll(db, `SELECT * FROM "${t}"`);
    data[t] = rows;
    rowCounts[t] = rows.length;
  }
  const safeId = String(systemProjectId).replace(/[^a-zA-Z0-9_-]/g, '');
  const filename = `${safeId}-${Date.now()}.json`;
  const absPath = path.join(SNAPSHOT_DIR, filename);
  const json = JSON.stringify({ systemProjectId: safeId, createdAt: new Date().toISOString(), tables: data });
  fs.writeFileSync(absPath, json, 'utf8');
  const sizeBytes = Buffer.byteLength(json, 'utf8');

  const res = db.run(
    'INSERT INTO pm_module_snapshots (system_project_id, label, snapshot_path, row_counts_json, size_bytes, created_by) VALUES (?, ?, ?, ?, ?, ?)',
    [safeId, String(label || `${safeId} 手动快照`).slice(0, 120), filename, JSON.stringify(rowCounts), sizeBytes, user ? user.id : null]
  );
  saveDatabase();
  return queryOne(db, 'SELECT * FROM pm_module_snapshots WHERE id = ?', [res.lastInsertRowid]);
}

function restoreModuleSnapshot(db, snapshotId) {
  const snap = queryOne(db, 'SELECT * FROM pm_module_snapshots WHERE id = ?', [snapshotId]);
  if (!snap) throw Object.assign(new Error('快照不存在'), { status: 404 });
  const absPath = path.resolve(SNAPSHOT_DIR, path.basename(snap.snapshot_path));
  if (!absPath.startsWith(path.resolve(SNAPSHOT_DIR) + path.sep) || !fs.existsSync(absPath)) {
    throw Object.assign(new Error('快照文件丢失'), { status: 404 });
  }
  const payload = JSON.parse(fs.readFileSync(absPath, 'utf8'));
  const existingTables = getExistingTableSet(db);
  const restored = {};

  db.run('BEGIN TRANSACTION');
  try {
    for (const [table, rows] of Object.entries(payload.tables || {})) {
      if (!/^[a-z][a-z0-9_]*$/.test(table) || !existingTables.has(table) || !Array.isArray(rows)) continue;
      db.run(`DELETE FROM "${table}"`);
      for (const row of rows) {
        const cols = Object.keys(row).filter(c => /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(c));
        if (!cols.length) continue;
        db.run(
          `INSERT OR REPLACE INTO "${table}" (${cols.map(c => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
          cols.map(c => row[c])
        );
      }
      restored[table] = rows.length;
    }
    db.run('COMMIT');
    saveDatabase();
    return { ok: true, restored };
  } catch (err) {
    try { db.run('ROLLBACK'); } catch (e) { /* ignore */ }
    throw err;
  }
}

module.exports = {
  BUILD_PRESETS,
  SNAPSHOT_DIR,
  isValidGithubUrl,
  isValidGitRef,
  listEnvVars,
  setEnvVar,
  deleteEnvVar,
  getDecryptedEnvMap,
  verifyGithubWebhookSignature,
  startDeployment,
  subscribeDeployLogs,
  listRepoCommits,
  createModuleSnapshot,
  restoreModuleSnapshot
};
