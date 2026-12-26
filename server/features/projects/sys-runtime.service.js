/**
 * 系统模块托管运行与异步部署服务
 * 为后台 /admin/projects「系统模块数据与快照」提供：
 *   - 异步 spawn git clone/fetch + 构建预设（none / npm-ci / npm-build）
 *   - 自动识别静态站点（零端口直出）与 Node.js（端口 4100-4999 反向代理）/ 受控命令
 *   - 统一访问入口 /projects/sys/:id/ 及单模块权限门控（public / login / admin）
 *   - 内置模块默认原生入口映射 + 自定义入口覆写 + 首页「网站页面」一键展示
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { queryAll, queryOne, saveDatabase } = require('../../core/db/database');
const { parseBool } = require('../../core/http/request-primitives');
const logger = require('../../core/utils/logger');
const {
  DEPLOY_BASE_DIR,
  detectProjectRuntime,
  validateControlledCommand,
  allocatePort
} = require('./runtime.service');

const MAX_LOG_LINES = 200;
const sysRunningProcs = new Map(); // projectId -> { child, port, startedAt, logs: [] }

const BUILTIN_ENTRY_URLS = {
  blog: '/articles',
  novel: '/novels',
  image: '/image-share',
  'ai-prompts': '/ai-prompts',
  'ai-image': '/ai-image',
  ai_chat: '/ai-chat'
};

const SYS_BUILD_PRESETS = {
  none: { label: '仅同步代码（不执行构建）', steps: [] },
  'npm-ci': { label: '安装生产依赖 (npm ci --omit=dev)', steps: [['npm', ['ci', '--omit=dev']]] },
  'npm-build': { label: '安装并构建 (npm ci && npm run build)', steps: [['npm', ['ci']], ['npm', ['run', 'build']]] }
};

const RUNTIME_TYPES = new Set(['auto', 'static', 'node', 'custom']);
const ACCESS_LEVELS = new Set(['public', 'login', 'admin']);

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

function sanitizeProjectId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
}

function getSysProjectDir(projectId) {
  const safe = sanitizeProjectId(projectId);
  if (!safe) return '';
  return path.join(DEPLOY_BASE_DIR, safe);
}

function isValidGithubUrl(url) {
  return /^https:\/\/github\.com\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+(?:\.git)?\/?$/.test(String(url || '').trim());
}

function validateEntryUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.length > 400 || /[\r\n\t\0\s]/.test(s)) return null;
  if (/^https?:\/\/[a-zA-Z0-9]/i.test(s)) return s;
  if (/^\/(?!\/)/.test(s)) return s;
  return null;
}

function resolveSpawnSpec(bin, args) {
  if (bin === 'node') {
    return { cmd: process.execPath, args };
  }
  if (bin === 'npm') {
    const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (fs.existsSync(npmCli)) return { cmd: process.execPath, args: [npmCli, ...args] };
  }
  return { cmd: bin, args };
}

function runCommandAsync(bin, args, cwd, onLine, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const spec = resolveSpawnSpec(bin, args);
    const child = spawn(spec.cmd, spec.args, { cwd, env: process.env, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let combined = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) { /* ignore */ }
      reject(new Error(`命令超时 (${timeoutMs}ms): ${bin} ${args.join(' ')}`));
    }, timeoutMs);

    const handleChunk = chunk => {
      const text = chunk.toString('utf8');
      combined += text;
      if (onLine) {
        for (const line of text.split(/\r?\n/)) {
          if (line.trim()) onLine(line);
        }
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

function pushSysLog(projectId, text) {
  const key = sanitizeProjectId(projectId);
  if (!key) return;
  if (!sysRunningProcs.has(key)) {
    sysRunningProcs.set(key, { child: null, port: 0, startedAt: null, logs: [] });
  }
  const entry = sysRunningProcs.get(key);
  const line = `[${new Date().toISOString().slice(11, 19)}] ${String(text || '')}`;
  entry.logs.push(line);
  if (entry.logs.length > MAX_LOG_LINES) entry.logs.shift();
}

function getOrCreateSysConfig(db, projectId) {
  const key = sanitizeProjectId(projectId);
  if (!key) return null;
  let cfg = queryOne(db, 'SELECT * FROM pm_sys_project_configs WHERE system_project_id = ?', [key]);
  if (!cfg) {
    db.run(
      `INSERT OR IGNORE INTO pm_sys_project_configs (
        system_project_id, entry_url, runtime_type, build_preset, start_command,
        static_dir, port, auto_start, access_level, show_on_home, status, pid
      ) VALUES (?, '', 'auto', 'none', '', '', 0, 1, 'public', 0, 'stopped', 0)`,
      [key]
    );
    saveDatabase();
    cfg = queryOne(db, 'SELECT * FROM pm_sys_project_configs WHERE system_project_id = ?', [key]);
  }
  return cfg;
}

function saveSysConfig(db, projectId, payload = {}) {
  const key = sanitizeProjectId(projectId);
  if (!key) throw Object.assign(new Error('无效的项目 ID'), { status: 400 });
  const prev = getOrCreateSysConfig(db, key) || {};

  let entryUrl = prev.entry_url || '';
  if (payload.entry_url !== undefined) {
    const validated = validateEntryUrl(payload.entry_url);
    if (validated === null) {
      throw Object.assign(new Error('入口 URL 仅支持 http(s):// 或站内 / 开头路径'), { status: 400 });
    }
    entryUrl = validated;
  }

  const runtimeType = payload.runtime_type !== undefined
    ? (RUNTIME_TYPES.has(payload.runtime_type) ? payload.runtime_type : 'auto')
    : (prev.runtime_type || 'auto');

  const buildPreset = payload.build_preset !== undefined
    ? (SYS_BUILD_PRESETS[payload.build_preset] ? payload.build_preset : 'none')
    : (prev.build_preset || 'none');

  let startCommand = payload.start_command !== undefined ? String(payload.start_command || '').trim().slice(0, 200) : (prev.start_command || '');
  if (runtimeType === 'custom' && startCommand) {
    const check = validateControlledCommand(startCommand);
    if (!check.ok) throw Object.assign(new Error(check.error), { status: 400 });
  }

  let staticDir = payload.static_dir !== undefined ? String(payload.static_dir || '').trim().slice(0, 120) : (prev.static_dir || '');
  if (staticDir.includes('..') || path.isAbsolute(staticDir)) {
    throw Object.assign(new Error('静态目录必须为相对项目根目录的路径，禁止包含 ..'), { status: 400 });
  }

  const accessLevel = payload.access_level !== undefined
    ? (ACCESS_LEVELS.has(payload.access_level) ? payload.access_level : 'public')
    : (prev.access_level || 'public');

  const autoStart = payload.auto_start !== undefined ? (parseBool(payload.auto_start, true) ? 1 : 0) : (prev.auto_start != null ? prev.auto_start : 1);
  const showOnHome = payload.show_on_home !== undefined ? (parseBool(payload.show_on_home, false) ? 1 : 0) : (prev.show_on_home ? 1 : 0);

  db.run(
    `UPDATE pm_sys_project_configs
        SET entry_url = ?, runtime_type = ?, build_preset = ?, start_command = ?,
            static_dir = ?, auto_start = ?, access_level = ?, show_on_home = ?,
            updated_at = CURRENT_TIMESTAMP
      WHERE system_project_id = ?`,
    [entryUrl, runtimeType, buildPreset, startCommand, staticDir, autoStart, accessLevel, showOnHome, key]
  );
  saveDatabase();
  return queryOne(db, 'SELECT * FROM pm_sys_project_configs WHERE system_project_id = ?', [key]);
}

function resolveSysProjectEntryUrl(project, cfg) {
  if (!project) return '';
  if (cfg && cfg.entry_url) return cfg.entry_url;
  const projectDir = getSysProjectDir(project.id);
  const hasDeploy = Boolean(projectDir && fs.existsSync(projectDir));
  if ((project.github_url && String(project.github_url).trim()) || hasDeploy) {
    return `/projects/sys/${sanitizeProjectId(project.id)}/`;
  }
  return BUILTIN_ENTRY_URLS[project.id] || '';
}

async function stopSysProject(db, projectId) {
  const key = sanitizeProjectId(projectId);
  const entry = sysRunningProcs.get(key);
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
    entry.child = null;
    pushSysLog(key, '进程已停止');
  }
  if (db && key) {
    db.run("UPDATE pm_sys_project_configs SET status = 'stopped', pid = 0, updated_at = CURRENT_TIMESTAMP WHERE system_project_id = ?", [key]);
    saveDatabase();
  }
  return { ok: true, status: 'stopped' };
}

async function startSysProject(db, project) {
  const key = sanitizeProjectId(project.id);
  const cfg = getOrCreateSysConfig(db, key);
  const projectDir = getSysProjectDir(key);
  const detected = detectProjectRuntime(projectDir);

  await stopSysProject(db, key);

  const effectiveType = cfg.runtime_type === 'auto' ? detected.type : cfg.runtime_type;
  const entryUrl = resolveSysProjectEntryUrl(project, cfg);

  if (effectiveType === 'static') {
    const staticRel = cfg.static_dir || detected.staticDir || '.';
    const staticAbs = path.resolve(projectDir, staticRel);
    if (!staticAbs.startsWith(path.resolve(projectDir))) {
      throw new Error('静态目录越界');
    }
    db.run(
      "UPDATE pm_sys_project_configs SET static_dir = ?, status = 'running', pid = 0, last_started_at = CURRENT_TIMESTAMP, last_error = '', updated_at = CURRENT_TIMESTAMP WHERE system_project_id = ?",
      [staticRel, key]
    );
    saveDatabase();
    pushSysLog(key, `静态站点已就绪 (${staticRel}) → ${entryUrl}`);
    return { ok: true, status: 'running', runtimeType: 'static', staticDir: staticRel, entryUrl };
  }

  let spec;
  if (effectiveType === 'custom' && cfg.start_command) {
    const check = validateControlledCommand(cfg.start_command);
    if (!check.ok) throw Object.assign(new Error(check.error), { status: 400 });
    spec = resolveSpawnSpec(check.bin, check.args);
  } else if (effectiveType === 'node') {
    if (detected.entry === 'npm start') spec = resolveSpawnSpec('npm', ['start']);
    else if (detected.entry) spec = resolveSpawnSpec('node', [detected.entry]);
    else {
      const reason = '未找到 Node.js 启动入口文件';
      db.run("UPDATE pm_sys_project_configs SET status = 'error', last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE system_project_id = ?", [reason, key]);
      saveDatabase();
      return { ok: false, status: 'error', error: reason };
    }
  } else {
    const reason = detected.reason || '未识别到可运行的静态 index.html 或 Node.js 入口，请在编辑页指定静态目录或启动命令';
    db.run("UPDATE pm_sys_project_configs SET status = 'error', last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE system_project_id = ?", [reason, key]);
    saveDatabase();
    pushSysLog(key, `启动失败: ${reason}`);
    return { ok: false, status: 'error', error: reason };
  }

  const port = await allocatePort(Number(cfg.port) || 0);
  const childEnv = { ...process.env, PORT: String(port), HOST: '127.0.0.1' };
  const child = spawn(spec.cmd, spec.args, { cwd: projectDir, env: childEnv, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });

  const prevLogs = sysRunningProcs.has(key) ? sysRunningProcs.get(key).logs : [];
  sysRunningProcs.set(key, { child, port, startedAt: Date.now(), logs: prevLogs });
  pushSysLog(key, `正在启动项目 (${effectiveType})，监听端口 ${port}...`);

  child.stdout.on('data', chunk => pushSysLog(key, chunk.toString('utf8').trim()));
  child.stderr.on('data', chunk => pushSysLog(key, chunk.toString('utf8').trim()));
  child.on('exit', code => {
    pushSysLog(key, `进程退出，退出码：${code}`);
    const cur = sysRunningProcs.get(key);
    if (cur && cur.child === child) cur.child = null;
    try {
      db.run("UPDATE pm_sys_project_configs SET status = 'stopped', pid = 0, updated_at = CURRENT_TIMESTAMP WHERE system_project_id = ?", [key]);
      saveDatabase();
    } catch (e) { /* DB may already be closed */ }
  });
  child.on('error', err => {
    pushSysLog(key, `启动异常：${err.message}`);
    try {
      db.run("UPDATE pm_sys_project_configs SET status = 'error', last_error = ?, pid = 0, updated_at = CURRENT_TIMESTAMP WHERE system_project_id = ?", [err.message, key]);
      saveDatabase();
    } catch (e) { /* ignore */ }
  });

  db.run(
    "UPDATE pm_sys_project_configs SET port = ?, status = 'running', pid = ?, last_started_at = CURRENT_TIMESTAMP, last_error = '', updated_at = CURRENT_TIMESTAMP WHERE system_project_id = ?",
    [port, child.pid || 0, key]
  );
  saveDatabase();

  return { ok: true, status: 'running', runtimeType: effectiveType, port, pid: child.pid || 0, entryUrl };
}

function getSysRuntimeStatus(db, project) {
  const key = sanitizeProjectId(project.id);
  const cfg = getOrCreateSysConfig(db, key);
  const projectDir = getSysProjectDir(key);
  const deployed = Boolean(projectDir && fs.existsSync(projectDir));
  const detected = detectProjectRuntime(projectDir);
  const proc = sysRunningProcs.get(key);
  const isProcAlive = Boolean(proc && proc.child && !proc.child.killed && proc.child.exitCode === null);
  const effectiveType = cfg.runtime_type === 'auto' ? detected.type : cfg.runtime_type;
  let effectiveStatus = cfg.status || 'stopped';
  if (deployed) {
    if (effectiveType === 'static') {
      effectiveStatus = cfg.status === 'error' ? 'error' : (cfg.status === 'running' ? 'running' : 'stopped');
    } else if (effectiveType === 'node' || effectiveType === 'custom') {
      effectiveStatus = isProcAlive ? 'running' : (cfg.status === 'error' ? 'error' : 'stopped');
    }
  } else {
    effectiveStatus = 'stopped';
  }
  const entryUrl = resolveSysProjectEntryUrl(project, cfg);

  return {
    system_project_id: key,
    deployed,
    detected,
    effective_type: effectiveType,
    entry_url: entryUrl,
    custom_entry_url: cfg.entry_url || '',
    runtime_type: cfg.runtime_type || 'auto',
    build_preset: cfg.build_preset || 'none',
    start_command: cfg.start_command || '',
    static_dir: cfg.static_dir || '',
    port: Number(cfg.port) || 0,
    auto_start: Boolean(cfg.auto_start),
    access_level: cfg.access_level || 'public',
    show_on_home: Boolean(cfg.show_on_home),
    status: effectiveStatus,
    pid: isProcAlive ? proc.child.pid : 0,
    last_started_at: cfg.last_started_at || null,
    last_error: cfg.last_error || '',
    logs: proc ? proc.logs.slice(-80) : []
  };
}

async function deploySystemProject(db, project, opts = {}) {
  const key = sanitizeProjectId(project.id);
  const githubUrl = String(opts.githubUrl || project.github_url || '').trim();
  if (!isValidGithubUrl(githubUrl)) {
    return { success: false, message: '无效的 GitHub 仓库 URL，格式应为: https://github.com/owner/repo' };
  }
  const cfg = getOrCreateSysConfig(db, key);
  const projectDir = getSysProjectDir(key);
  const presetKey = SYS_BUILD_PRESETS[opts.buildPreset || cfg.build_preset] ? (opts.buildPreset || cfg.build_preset) : 'none';
  const preset = SYS_BUILD_PRESETS[presetKey];
  const logs = [];
  const log = line => {
    pushSysLog(key, line);
    logs.push(line);
  };

  try {
    fs.mkdirSync(DEPLOY_BASE_DIR, { recursive: true });
    let isUpdate = false;
    if (fs.existsSync(projectDir)) {
      isUpdate = true;
      log(`拉取最新代码: ${githubUrl}`);
      await runCommandAsync('git', ['fetch', 'origin'], projectDir, log, 90000);
      try {
        await runCommandAsync('git', ['reset', '--hard', 'origin/main'], projectDir, log, 30000);
      } catch (e) {
        await runCommandAsync('git', ['reset', '--hard', 'origin/master'], projectDir, log, 30000);
      }
    } else {
      log(`首次克隆仓库: ${githubUrl}`);
      await runCommandAsync('git', ['clone', '--depth', '50', githubUrl, projectDir], DEPLOY_BASE_DIR, log, 120000);
    }

    for (const [bin, args] of preset.steps) {
      log(`执行构建步骤: ${bin} ${args.join(' ')}`);
      await runCommandAsync(bin, args, projectDir, log, 180000);
    }

    db.run("UPDATE projects SET github_url = ?, deploy_status = 'success' WHERE id = ?", [githubUrl, key]);
    saveDatabase();

    let rtRes = null;
    if (cfg.auto_start !== 0 && opts.autoStart !== false) {
      log('正在自动识别并启动运行时...');
      rtRes = await startSysProject(db, { ...project, github_url: githubUrl });
      if (rtRes.ok) log(`运行时已就绪 (${rtRes.runtimeType}) → ${rtRes.entryUrl}`);
      else log(`自动启动未成功: ${rtRes.error}`);
    }

    const updatedProj = { ...project, github_url: githubUrl, deploy_status: 'success' };
    const status = getSysRuntimeStatus(db, updatedProj);
    const action = isUpdate ? '更新' : '部署';
    logger.info(`[系统模块部署] ${action}成功: ${key} (${githubUrl})`);

    return {
      success: true,
      message: `项目「${project.name}」${action}成功！` + (rtRes && rtRes.ok ? `已自动启动，点击「进入项目」即可访问 ${status.entry_url}` : ''),
      output: logs.join('\n').slice(-2000),
      entryUrl: status.entry_url,
      runtime: status
    };
  } catch (err) {
    try {
      db.run("UPDATE projects SET github_url = ?, deploy_status = 'failed' WHERE id = ?", [githubUrl, key]);
      saveDatabase();
    } catch (e) { /* ignore */ }
    log(`部署失败: ${err.message}`);
    logger.error(`[系统模块部署] 失败: ${key} - ${err.message}`);
    return {
      success: false,
      message: `项目「${project.name}」部署失败: ${String(err.message || err).slice(0, 500)}`,
      output: logs.join('\n').slice(-2000)
    };
  }
}

function handleSysProjectRequest(req, res, project, cfg) {
  const accessLevel = (cfg && cfg.access_level) || 'public';
  const user = req.session && req.session.user;
  if (accessLevel === 'login' && !user) {
    return res.redirect('/auth/frontend/login');
  }
  if (accessLevel === 'admin' && (!user || !['admin', 'super_admin'].includes(user.role))) {
    return res.status(403).type('text/html; charset=utf-8')
      .send(`<h2>无权访问项目「${project.name}」</h2><p>该项目当前设置为仅管理员可访问。</p>`);
  }

  const projectDir = getSysProjectDir(project.id);
  const detected = detectProjectRuntime(projectDir);
  const subPath = String((req.params && req.params[0]) || '').replace(/^\/+/, '');
  const effectiveType = (!cfg || cfg.runtime_type === 'auto') ? detected.type : cfg.runtime_type;

  if (effectiveType === 'static') {
    const baseDir = path.resolve(projectDir, (cfg && cfg.static_dir) || detected.staticDir || '.');
    const rel = subPath || 'index.html';
    const target = path.resolve(baseDir, rel);
    if (!target.startsWith(baseDir + path.sep) && target !== baseDir) {
      return res.status(403).send('Forbidden');
    }
    let fileToServe = target;
    if (!fs.existsSync(fileToServe) || fs.statSync(fileToServe).isDirectory()) {
      fileToServe = path.join(baseDir, 'index.html');
    }
    if (!fs.existsSync(fileToServe)) {
      return res.status(404).type('text/html; charset=utf-8')
        .send(`<h2>项目「${project.name}」尚未找到 index.html</h2><p>请确认仓库已拉取或构建完成。</p>`);
    }
    const ext = path.extname(fileToServe).toLowerCase();
    res.setHeader('Content-Type', MIME_MAP[ext] || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return fs.createReadStream(fileToServe).pipe(res);
  }

  const port = Number((cfg && cfg.port) || 0);
  if (!port || !cfg || cfg.status !== 'running') {
    return res.status(503).type('text/html; charset=utf-8')
      .send(`<h2>项目「${project.name}」当前未运行</h2><p>请前往后台「项目管理 → 系统模块数据与快照」点击启动或重新部署。</p>`);
  }

  const query = req.url && req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  const proxyReq = http.request({
    hostname: '127.0.0.1',
    port,
    path: '/' + subPath + query,
    method: req.method,
    headers: {
      ...req.headers,
      host: `127.0.0.1:${port}`,
      'x-forwarded-prefix': `/projects/sys/${sanitizeProjectId(project.id)}`
    },
    timeout: 15000
  }, proxyRes => {
    res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
    proxyRes.pipe(res);
  });
  proxyReq.on('error', () => {
    if (!res.headersSent) res.status(502).send('托管项目反代连接失败（进程可能已退出或未监听端口）');
  });
  proxyReq.on('timeout', () => {
    proxyReq.destroy();
    if (!res.headersSent) res.status(504).send('托管项目响应超时');
  });
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.body && Object.keys(req.body).length) {
    const payload = JSON.stringify(req.body);
    proxyReq.setHeader('content-length', Buffer.byteLength(payload));
    proxyReq.write(payload);
    proxyReq.end();
  } else {
    req.pipe(proxyReq);
  }
}

function listHomeSystemProjects(db) {
  let rows = [];
  try {
    rows = queryAll(
      db,
      `SELECT p.id, p.name, p.description, p.icon, p.github_url, p.deploy_status,
              c.entry_url, c.runtime_type, c.port, c.status AS runtime_status, c.access_level, c.show_on_home
         FROM projects p
         JOIN pm_sys_project_configs c ON c.system_project_id = p.id
        WHERE p.is_active = 1 AND c.show_on_home = 1
        ORDER BY p.created_at ASC`
    );
  } catch (e) {
    return [];
  }
  return rows.map(r => {
    const demoUrl = resolveSysProjectEntryUrl(r, r);
    return {
      project_id: r.id,
      project_key: r.id,
      name: r.name,
      showcase_title: r.name,
      showcase_summary: r.description || '',
      demo_url: demoUrl,
      icon: r.icon || '📦',
      color: '#2563eb',
      runtime_status: r.runtime_status || 'stopped',
      source: 'system'
    };
  }).filter(item => Boolean(item.demo_url));
}

async function stopAllSysRuntimes() {
  const keys = Array.from(sysRunningProcs.keys());
  for (const id of keys) {
    await stopSysProject(null, id);
  }
}

module.exports = {
  BUILTIN_ENTRY_URLS,
  SYS_BUILD_PRESETS,
  validateEntryUrl,
  getSysProjectDir,
  getOrCreateSysConfig,
  saveSysConfig,
  resolveSysProjectEntryUrl,
  startSysProject,
  stopSysProject,
  getSysRuntimeStatus,
  deploySystemProject,
  handleSysProjectRequest,
  listHomeSystemProjects,
  stopAllSysRuntimes
};
