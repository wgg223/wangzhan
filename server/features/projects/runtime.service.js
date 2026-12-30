/**
 * 托管运行引擎：支持从 GitHub 拉取部署后的项目直接启动运行、端口自动分配（4100-4999）、
 * 静态站点零端口直出、Node.js 自动识别启动、超管受控启动命令、双通道反向代理预览、
 * SSE 实时运行日志流与优雅停机清理。
 * 底层安全隔离（环境变量白名单、共享端口池、realpath 静态校验、安全反代）统一复用 managed-runtime.core.js。
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { queryOne, saveDatabase } = require('../../core/db/database');
const {
  DEPLOY_BASE_DIR,
  PORT_MIN,
  PORT_MAX,
  MAX_CONCURRENT_RUNTIMES,
  buildSafeChildEnv,
  buildIsolatedSpawnOptions,
  resolveSpawnSpec,
  validateControlledCommand,
  allocateSharedPort,
  releaseSharedPort,
  isPathInside,
  resolveSafeStaticFile,
  serveManagedStaticFile,
  sendSafeHtmlError,
  proxyToManagedPort
} = require('./managed-runtime.core');

const MAX_LOG_LINES = 200;

const runningProcs = new Map(); // projectId -> { child, port, startedAt, logs: [], subscribers: Set }

function getProjectDir(projectKeyOrId) {
  const safe = String(projectKeyOrId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safe) return '';
  return path.join(DEPLOY_BASE_DIR, safe);
}

function getOrCreateRuntimeConfig(db, projectId) {
  let cfg = queryOne(db, 'SELECT * FROM pm_runtime_configs WHERE project_id = ?', [projectId]);
  if (!cfg) {
    db.run(
      'INSERT OR IGNORE INTO pm_runtime_configs (project_id, runtime_type, auto_start, preview_public, env_scope, status) VALUES (?, ?, 1, 0, ?, ?)',
      [projectId, 'auto', 'prod', 'stopped']
    );
    saveDatabase();
    cfg = queryOne(db, 'SELECT * FROM pm_runtime_configs WHERE project_id = ?', [projectId]);
  }
  return cfg;
}

function detectProjectRuntime(projectDir) {
  if (!projectDir || !fs.existsSync(projectDir)) {
    return { type: 'unknown', reason: '项目代码尚未拉取部署' };
  }
  const pkgPath = path.join(projectDir, 'package.json');
  let pkg = null;
  if (fs.existsSync(pkgPath)) {
    try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')); } catch (e) { pkg = null; }
  }
  // Prefer Node server if start script or common entry exists
  if (pkg && pkg.scripts && typeof pkg.scripts.start === 'string' && pkg.scripts.start.trim()) {
    return { type: 'node', command: pkg.scripts.start.trim(), entry: 'npm start' };
  }
  for (const candidate of ['server.js', 'app.js', 'index.js', 'src/server.js', 'src/index.js']) {
    if (fs.existsSync(path.join(projectDir, candidate))) {
      // If root index.html exists and no server.js/app.js, prefer static unless JS entry actually listens
      if (candidate === 'index.js' && fs.existsSync(path.join(projectDir, 'index.html'))) continue;
      return { type: 'node', entry: candidate, command: `node ${candidate}` };
    }
  }
  for (const dir of ['dist', 'build', 'out', 'public', '.']) {
    const abs = path.resolve(projectDir, dir);
    if (fs.existsSync(path.join(abs, 'index.html'))) {
      return { type: 'static', staticDir: dir };
    }
  }
  return { type: 'unknown', reason: '未识别到 Node 入口或静态 index.html' };
}

function redactSecrets(line, secretValues) {
  let out = String(line || '');
  for (const val of secretValues) {
    if (val && val.length >= 4) out = out.split(val).join('***');
  }
  return out;
}

function pushRuntimeLog(projectId, text, secretValues = []) {
  const entry = runningProcs.get(Number(projectId));
  if (!entry) return;
  const line = `[${new Date().toISOString().slice(11, 19)}] ${redactSecrets(text, secretValues)}`;
  entry.logs.push(line);
  if (entry.logs.length > MAX_LOG_LINES) entry.logs.shift();
  for (const res of entry.subscribers) {
    if (!res.writableEnded) {
      try { res.write(`event: log\ndata: ${JSON.stringify({ line })}\n\n`); } catch (e) { /* ignore */ }
    }
  }
}

function subscribeRuntimeLogs(projectId, res) {
  const pid = Number(projectId);
  if (!runningProcs.has(pid)) {
    runningProcs.set(pid, { child: null, port: 0, startedAt: null, logs: [], subscribers: new Set() });
  }
  const entry = runningProcs.get(pid);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  for (const line of entry.logs.slice(-60)) {
    try { res.write(`event: log\ndata: ${JSON.stringify({ line })}\n\n`); } catch (e) { break; }
  }
  entry.subscribers.add(res);
  res.on('close', () => {
    entry.subscribers.delete(res);
  });
}

async function stopProjectApp(db, projectId) {
  const pidKey = Number(projectId);
  const entry = runningProcs.get(pidKey);
  if (entry && entry.child && !entry.child.killed) {
    try {
      entry.child.kill('SIGTERM');
      await new Promise(resolve => {
        const t = setTimeout(() => {
          try { if (entry.child && !entry.child.killed) entry.child.kill('SIGKILL'); } catch (e) { /* ignore */ }
          resolve();
        }, 2500);
        entry.child.once('exit', () => { clearTimeout(t); resolve(); });
      });
    } catch (e) { /* ignore */ }
  }
  if (entry) {
    if (entry.port) releaseSharedPort(entry.port);
    entry.child = null;
    entry.port = 0;
    pushRuntimeLog(pidKey, '进程已停止');
  }
  if (db) {
    db.run("UPDATE pm_runtime_configs SET status = 'stopped', pid = 0, updated_at = CURRENT_TIMESTAMP WHERE project_id = ?", [pidKey]);
    saveDatabase();
  }
  return { ok: true, status: 'stopped' };
}

async function startProjectApp(db, project, envMap = {}) {
  const projectId = Number(project.id);
  const cfg = getOrCreateRuntimeConfig(db, projectId);
  const projectDir = getProjectDir(project.project_key);
  const detected = detectProjectRuntime(projectDir);

  await stopProjectApp(db, projectId);

  let activeCount = 0;
  for (const [pid, info] of runningProcs.entries()) {
    if (pid !== projectId && info && info.child && !info.child.killed && info.child.exitCode === null) {
      activeCount++;
    }
  }
  if (activeCount >= MAX_CONCURRENT_RUNTIMES) {
    throw Object.assign(new Error(`运行中的托管项目数量已达上限（最多 ${MAX_CONCURRENT_RUNTIMES} 个）`), { status: 429 });
  }

  const effectiveType = cfg.runtime_type === 'auto' ? detected.type : cfg.runtime_type;
  if (effectiveType === 'static') {
    const staticRel = cfg.static_dir || detected.staticDir || '.';
    const rootResolved = path.resolve(projectDir);
    const staticAbs = path.resolve(rootResolved, staticRel);
    if (!isPathInside(rootResolved, staticAbs)) {
      throw new Error('静态目录越界');
    }
    db.run(
      "UPDATE pm_runtime_configs SET static_dir = ?, status = 'running', pid = 0, last_started_at = CURRENT_TIMESTAMP, last_error = '', updated_at = CURRENT_TIMESTAMP WHERE project_id = ?",
      [staticRel, projectId]
    );
    saveDatabase();
    return { ok: true, status: 'running', runtimeType: 'static', staticDir: staticRel, previewUrl: `/projects/app/${project.project_key}/` };
  }

  let spec;
  if (effectiveType === 'custom' && cfg.start_command) {
    const check = validateControlledCommand(cfg.start_command);
    if (!check.ok) throw Object.assign(new Error(check.error), { status: 400 });
    spec = resolveSpawnSpec(check.bin, check.args);
  } else if (effectiveType === 'node') {
    if (detected.entry === 'npm start') {
      spec = resolveSpawnSpec('npm', ['start']);
    } else if (detected.entry) {
      spec = resolveSpawnSpec('node', [detected.entry]);
    } else {
      throw new Error('未找到 Node.js 启动入口文件');
    }
  } else {
    const reason = detected.reason || '无法自动识别项目运行时，请在设置中指定静态目录或受控启动命令';
    db.run("UPDATE pm_runtime_configs SET status = 'error', last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE project_id = ?", [reason, projectId]);
    saveDatabase();
    return { ok: false, status: 'error', error: reason };
  }

  const port = await allocateSharedPort(Number(cfg.port) || 0);
  const secretValues = Object.values(envMap).filter(Boolean);
  const childEnv = buildSafeChildEnv(envMap, { PORT: String(port), HOST: '127.0.0.1' });
  const child = spawn(spec.cmd, spec.args, buildIsolatedSpawnOptions(projectDir, childEnv));

  const prevSubs = runningProcs.has(projectId) ? runningProcs.get(projectId).subscribers : new Set();
  runningProcs.set(projectId, { child, port, startedAt: Date.now(), logs: [], subscribers: prevSubs });
  pushRuntimeLog(projectId, `正在启动项目 (${effectiveType})，监听端口 ${port}...`);

  child.stdout.on('data', chunk => pushRuntimeLog(projectId, chunk.toString('utf8').trim(), secretValues));
  child.stderr.on('data', chunk => pushRuntimeLog(projectId, chunk.toString('utf8').trim(), secretValues));
  child.on('exit', code => {
    pushRuntimeLog(projectId, `进程退出，退出码：${code}`);
    const cur = runningProcs.get(projectId);
    if (cur && cur.child === child) {
      releaseSharedPort(cur.port);
      cur.child = null;
      cur.port = 0;
    }
    try {
      db.run("UPDATE pm_runtime_configs SET status = 'stopped', pid = 0, updated_at = CURRENT_TIMESTAMP WHERE project_id = ?", [projectId]);
      saveDatabase();
    } catch (e) { /* DB may already be closed */ }
  });
  child.on('error', err => {
    pushRuntimeLog(projectId, `启动异常：${err.message}`);
    releaseSharedPort(port);
    try {
      db.run("UPDATE pm_runtime_configs SET status = 'error', last_error = ?, pid = 0, updated_at = CURRENT_TIMESTAMP WHERE project_id = ?", [err.message, projectId]);
      saveDatabase();
    } catch (e) { /* ignore */ }
  });

  db.run(
    "UPDATE pm_runtime_configs SET port = ?, status = 'running', pid = ?, last_started_at = CURRENT_TIMESTAMP, last_error = '', updated_at = CURRENT_TIMESTAMP WHERE project_id = ?",
    [port, child.pid || 0, projectId]
  );
  saveDatabase();

  return { ok: true, status: 'running', runtimeType: effectiveType, port, pid: child.pid || 0, previewUrl: `/projects/app/${project.project_key}/` };
}

function getRuntimeStatus(db, project) {
  const cfg = getOrCreateRuntimeConfig(db, project.id);
  const projectDir = getProjectDir(project.project_key);
  const detected = detectProjectRuntime(projectDir);
  const proc = runningProcs.get(Number(project.id));
  const isProcAlive = Boolean(proc && proc.child && !proc.child.killed && proc.child.exitCode === null);
  const effectiveStatus = (cfg.runtime_type === 'static' || detected.type === 'static')
    ? cfg.status
    : (isProcAlive ? 'running' : 'stopped');

  return {
    project_id: project.id,
    project_key: project.project_key,
    runtime_type: cfg.runtime_type,
    detected,
    start_command: cfg.start_command || '',
    static_dir: cfg.static_dir || '',
    port: cfg.port || 0,
    auto_start: Boolean(cfg.auto_start),
    preview_public: Boolean(cfg.preview_public),
    env_scope: cfg.env_scope || 'prod',
    status: effectiveStatus,
    pid: isProcAlive ? proc.child.pid : 0,
    last_started_at: cfg.last_started_at,
    last_error: cfg.last_error || '',
    preview_url: `/projects/app/${project.project_key}/`,
    logs: proc ? proc.logs.slice(-50) : []
  };
}

function handleAppPreviewRequest(req, res, project, cfg) {
  const projectDir = getProjectDir(project.project_key);
  const detected = detectProjectRuntime(projectDir);
  const subPath = String(req.params[0] || '').replace(/^\/+/, '');
  const effectiveType = cfg.runtime_type === 'auto' ? detected.type : cfg.runtime_type;

  if (effectiveType === 'static') {
    return serveManagedStaticFile(
      res,
      projectDir,
      cfg.static_dir || detected.staticDir || '.',
      subPath,
      '托管站点尚未找到 index.html',
      '请确认项目静态资源已构建或拉取完成。'
    );
  }

  const port = Number(cfg.port || 0);
  if (!port || cfg.status !== 'running') {
    return sendSafeHtmlError(
      res,
      503,
      `项目「${project.name}」当前未运行`,
      '请前往项目工作台 DevOps 面板启动服务。'
    );
  }

  return proxyToManagedPort(req, res, port, `/projects/app/${project.project_key}`, subPath);
}

async function stopAllRuntimes() {
  const keys = Array.from(runningProcs.keys());
  for (const id of keys) {
    // eslint-disable-next-line no-await-in-loop
    await stopProjectApp(null, id);
  }
}

module.exports = {
  DEPLOY_BASE_DIR,
  PORT_MIN,
  PORT_MAX,
  getProjectDir,
  getOrCreateRuntimeConfig,
  detectProjectRuntime,
  validateControlledCommand,
  allocatePort: allocateSharedPort,
  buildSafeChildEnv,
  resolveSafeStaticFile,
  startProjectApp,
  stopProjectApp,
  getRuntimeStatus,
  subscribeRuntimeLogs,
  handleAppPreviewRequest,
  stopAllRuntimes
};
