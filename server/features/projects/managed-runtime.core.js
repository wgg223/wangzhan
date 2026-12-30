/**
 * 托管运行时共享核心（被 runtime.service.js 与 sys-runtime.service.js 共同复用）
 * 职责：
 *   - 环境变量严格白名单（绝不泄露宿主 SESSION_SECRET / DATA_ENCRYPTION_KEY 等密钥）
 *   - 共享端口池（4100-4999），防止 PM 项目与系统模块并发启动抢占同一端口
 *   - 受控启动命令校验（禁止危险 flag / npx 任意包执行 / Shell 元字符）
 *   - 静态目录真实路径校验（path.relative + fs.realpathSync 防目录前缀绕过与符号链接逃逸）
 *   - 安全反向代理（剥离 Cookie/Authorization/CSRF 头，添加 nosniff 与 sandbox CSP）
 *   - 安全 HTML 错误页输出（统一 esc() 转义）
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');
const appRoot = require('../../core/infra/app-root');
const { esc } = require('../../core/utils/common');

const DEPLOY_BASE_DIR = path.join(appRoot.projectRoot, 'deploy', 'projects');
const PORT_MIN = 4100;
const PORT_MAX = 4999;

const FORBIDDEN_CMD_RE = /[;&|`$<>\r\n]/;

const SAFE_HOST_ENV_KEYS = [
  'PATH', 'Path', 'PATHEXT',
  'SystemRoot', 'SYSTEMROOT',
  'COMSPEC', 'ComSpec',
  'HOME', 'USERPROFILE',
  'TMP', 'TEMP',
  'LANG', 'LC_ALL',
  'NODE_ENV', 'APPDATA', 'LOCALAPPDATA'
];

const RESERVED_ENV_KEYS = new Set([
  'PATH', 'PATHEXT',
  'NODE_OPTIONS', 'NODE_PATH', 'NODE_EXTRA_CA_CERTS',
  'NODE_REDIRECT_WARNINGS', 'NODE_DEBUG',
  'UV_THREADPOOL_SIZE', 'ELECTRON_RUN_AS_NODE',
  'SYSTEMROOT', 'COMSPEC', 'SHELL',
  'HOME', 'USERPROFILE', 'TMP', 'TEMP',
  'APPDATA', 'LOCALAPPDATA',
  'IFS', 'ENV', 'BASH_ENV', 'PROMPT_COMMAND'
]);

const RESERVED_ENV_PREFIXES = [
  'LD_', 'DYLD_', 'GIT_', 'NPM_CONFIG_', 'YARN_', 'PNPM_'
];

function isReservedEnvKey(key) {
  const norm = String(key || '').trim().toUpperCase();
  if (!norm) return true;
  if (RESERVED_ENV_KEYS.has(norm)) return true;
  return RESERVED_ENV_PREFIXES.some(prefix => norm.startsWith(prefix));
}

const SENSITIVE_PROXY_HEADERS = [
  'cookie',
  'authorization',
  'proxy-authorization',
  'x-csrf-token',
  'csrf-token',
  'x-xsrf-token'
];

const ALLOWED_NODE_DANGEROUS_FLAGS = new Set([
  '-e', '--eval', '-p', '--print', '-r', '--require',
  '--import', '--loader', '--experimental-loader', '-c', '--check'
]);

const ALLOWED_NPX_BINS = new Set([
  'serve', 'http-server', 'vite', 'next', 'nuxt', 'astro'
]);

const SANDBOX_CSP = 'sandbox allow-scripts allow-forms allow-popups allow-downloads';

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

// 全局共享已预占端口集合（跨 runtime.service 与 sys-runtime.service）
const sharedUsedPorts = new Set();

function buildSafeChildEnv(envMap = {}, extra = {}) {
  const safeEnv = {};
  for (const key of SAFE_HOST_ENV_KEYS) {
    if (process.env[key] !== undefined) {
      safeEnv[key] = process.env[key];
    }
  }
  if (envMap && typeof envMap === 'object') {
    for (const [k, v] of Object.entries(envMap)) {
      if (v !== undefined && v !== null && !isReservedEnvKey(k)) {
        safeEnv[k] = String(v);
      }
    }
  }
  if (extra && typeof extra === 'object') {
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== null) {
        safeEnv[k] = String(v);
      }
    }
  }
  return safeEnv;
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

function validateControlledCommand(cmd) {
  const raw = String(cmd || '').trim();
  if (!raw || raw.length > 200) return { ok: false, error: '启动命令不能为空且不超过 200 字符' };
  if (FORBIDDEN_CMD_RE.test(raw)) return { ok: false, error: '启动命令包含禁止的 Shell 元字符（;&|`$<>）' };
  if (raw.includes('..')) return { ok: false, error: '启动命令禁止包含路径穿越符（..）' };

  const parts = raw.split(/\s+/).filter(Boolean);
  const bin = parts[0];
  const args = parts.slice(1);

  if (bin === 'node') {
    if (!args.length) return { ok: false, error: 'node 命令必须指定入口脚本文件' };
    for (const arg of args) {
      const flag = arg.split('=')[0];
      if (ALLOWED_NODE_DANGEROUS_FLAGS.has(flag)) {
        return { ok: false, error: `受控启动命令禁止使用参数 ${flag}` };
      }
    }
    const entryArg = args.find(a => !a.startsWith('-'));
    if (!entryArg) return { ok: false, error: 'node 命令必须指定相对入口脚本路径' };
    if (path.isAbsolute(entryArg)) return { ok: false, error: 'node 入口脚本必须使用相对路径' };
    return { ok: true, bin, args, raw };
  }

  if (bin === 'npm') {
    if (args.length === 1 && args[0] === 'start') {
      return { ok: true, bin, args, raw };
    }
    if (args.length === 2 && args[0] === 'run' && /^[a-zA-Z0-9:_-]{1,64}$/.test(args[1])) {
      return { ok: true, bin, args, raw };
    }
    return { ok: false, error: 'npm 仅允许执行 start 或 run <脚本名>' };
  }

  if (bin === 'npx') {
    const pkg = args[0] || '';
    if (!ALLOWED_NPX_BINS.has(pkg)) {
      return { ok: false, error: `npx 仅允许白名单 Web 服务工具（${Array.from(ALLOWED_NPX_BINS).join(', ')}）` };
    }
    return { ok: true, bin, args, raw };
  }

  return { ok: false, error: '受控启动命令仅允许 node / npm / npx 开头' };
}

function isPortFree(port) {
  return new Promise(resolve => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

function releaseSharedPort(port) {
  const p = Number(port);
  if (p > 0) sharedUsedPorts.delete(p);
}

async function allocateSharedPort(preferredPort = 0) {
  const pref = Number(preferredPort) || 0;
  if (pref >= PORT_MIN && pref <= PORT_MAX && !sharedUsedPorts.has(pref)) {
    // eslint-disable-next-line no-await-in-loop
    if (await isPortFree(pref)) {
      sharedUsedPorts.add(pref);
      return pref;
    }
  }
  for (let p = PORT_MIN; p <= PORT_MAX; p++) {
    if (sharedUsedPorts.has(p)) continue;
    // eslint-disable-next-line no-await-in-loop
    if (await isPortFree(p)) {
      sharedUsedPorts.add(p);
      return p;
    }
  }
  throw new Error('托管端口池（4100-4999）已满');
}

function isPathInside(rootDir, targetPath) {
  const rel = path.relative(rootDir, targetPath);
  if (!rel) return true;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return true;
}

function resolveSafeStaticFile(projectDir, staticRel = '.', subPath = '') {
  if (!projectDir || !fs.existsSync(projectDir)) {
    return { ok: false, status: 404, error: '项目目录不存在' };
  }
  let projectRoot;
  try {
    projectRoot = fs.realpathSync(path.resolve(projectDir));
  } catch (e) {
    return { ok: false, status: 404, error: '项目目录不可访问' };
  }

  const baseDirCandidate = path.resolve(projectRoot, String(staticRel || '.'));
  if (!isPathInside(projectRoot, baseDirCandidate)) {
    return { ok: false, status: 403, error: 'Forbidden' };
  }
  if (!fs.existsSync(baseDirCandidate)) {
    return { ok: false, status: 404, error: '静态目录不存在' };
  }
  let baseDir;
  try {
    baseDir = fs.realpathSync(baseDirCandidate);
  } catch (e) {
    return { ok: false, status: 404, error: '静态目录不可访问' };
  }
  if (!isPathInside(projectRoot, baseDir)) {
    return { ok: false, status: 403, error: 'Forbidden' };
  }

  const cleanRel = String(subPath || '').replace(/^\/+/, '') || 'index.html';
  const targetCandidate = path.resolve(baseDir, cleanRel);
  if (!isPathInside(baseDir, targetCandidate)) {
    return { ok: false, status: 403, error: 'Forbidden' };
  }

  let fileToServe = targetCandidate;
  let stat = null;
  try {
    if (fs.existsSync(fileToServe)) stat = fs.statSync(fileToServe);
  } catch (e) {
    stat = null;
  }
  if (!stat || stat.isDirectory()) {
    fileToServe = path.join(baseDir, 'index.html');
  }
  if (!fs.existsSync(fileToServe)) {
    return { ok: false, status: 404, error: '托管站点尚未找到 index.html' };
  }

  let realTarget;
  try {
    realTarget = fs.realpathSync(fileToServe);
  } catch (e) {
    return { ok: false, status: 404, error: '文件不可访问' };
  }
  if (!isPathInside(baseDir, realTarget)) {
    return { ok: false, status: 403, error: 'Forbidden' };
  }

  return { ok: true, status: 200, filePath: realTarget };
}

function sendSafeHtmlError(res, status, heading, body) {
  return res.status(status)
    .type('text/html; charset=utf-8')
    .send(`<h2>${esc(heading)}</h2><p>${esc(body)}</p>`);
}

function applyPreviewSecurityHeaders(res, ext) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!process.env.PREVIEW_ORIGIN && (ext === '.html' || ext === '.htm' || ext === '.svg' || !ext)) {
    res.setHeader('Content-Security-Policy', SANDBOX_CSP);
  }
}

function serveManagedStaticFile(res, projectDir, staticRel, subPath, notFoundHeading, notFoundBody) {
  const resolved = resolveSafeStaticFile(projectDir, staticRel, subPath);
  if (!resolved.ok) {
    if (resolved.status === 403) return res.status(403).send('Forbidden');
    return sendSafeHtmlError(res, resolved.status, notFoundHeading || '资源未找到', notFoundBody || resolved.error);
  }
  const ext = path.extname(resolved.filePath).toLowerCase();
  res.setHeader('Content-Type', MIME_MAP[ext] || 'application/octet-stream');
  applyPreviewSecurityHeaders(res, ext);
  return fs.createReadStream(resolved.filePath).pipe(res);
}

function proxyToManagedPort(req, res, port, prefix, subPath) {
  const query = req.url && req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  const cleanHeaders = { ...(req.headers || {}) };
  for (const h of SENSITIVE_PROXY_HEADERS) {
    delete cleanHeaders[h];
  }
  cleanHeaders.host = `127.0.0.1:${port}`;
  cleanHeaders['x-forwarded-prefix'] = prefix;

  const proxyReq = http.request({
    hostname: '127.0.0.1',
    port,
    path: '/' + String(subPath || '').replace(/^\/+/, '') + query,
    method: req.method,
    headers: cleanHeaders,
    timeout: 15000
  }, proxyRes => {
    const respHeaders = { ...(proxyRes.headers || {}) };
    if (!process.env.PREVIEW_ORIGIN) {
      delete respHeaders['set-cookie'];
      respHeaders['content-security-policy'] = SANDBOX_CSP;
    }
    respHeaders['x-content-type-options'] = 'nosniff';
    res.writeHead(proxyRes.statusCode || 502, respHeaders);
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

const MAX_CONCURRENT_RUNTIMES = Math.max(1, Math.min(20, parseInt(process.env.PROJECT_RUNTIME_MAX_PROCS, 10) || 5));

function parsePositiveIntEnv(key) {
  const raw = String(process.env[key] || '').trim();
  if (!/^\d+$/.test(raw)) return null;
  const val = parseInt(raw, 10);
  return val > 0 ? val : null;
}

function isRunningInContainer() {
  if (process.platform === 'win32') return false;
  try {
    if (fs.existsSync('/.dockerenv') || fs.existsSync('/run/.containerenv')) return true;
    if (fs.existsSync('/proc/1/cgroup')) {
      const cgroup = fs.readFileSync('/proc/1/cgroup', 'utf8');
      if (/docker|kubepods|containerd|lxc|podman/i.test(cgroup)) return true;
    }
  } catch (e) { /* ignore */ }
  return false;
}

function getValidatedRuntimeUid() {
  if (process.platform === 'win32') return null;
  const uid = parsePositiveIntEnv('PROJECT_RUNTIME_UID');
  if (uid === null || uid <= 0) return null;
  if (typeof process.getuid === 'function' && uid === process.getuid()) return null;
  return uid;
}

/**
 * 是否已显式配置并可验证操作系统级隔离（容器环境特征或非自身低权限 UID）
 */
function isOsIsolationConfigured() {
  if (process.platform !== 'win32' && getValidatedRuntimeUid() !== null) return true;
  if (process.env.PROJECT_RUNTIME_ISOLATED === '1' && isRunningInContainer()) return true;
  return false;
}

/**
 * 托管代码执行门控：未配置 OS 级隔离时默认仅允许超级管理员触发构建/部署/启动，
 * 防止普通项目成员借共享宿主机进程权限读取主站配置或数据库。
 */
function canExecuteProjectCode(user) {
  if (user && user.role === 'super_admin') return true;
  if (isOsIsolationConfigured()) return true;
  if (process.env.ALLOW_UNTRUSTED_PROJECT_RUNTIME === '1') return true;
  return false;
}

/**
 * 构造带受控内存上限（强制覆写 NODE_OPTIONS）与可选非自身低权限 UID/GID 的 spawn 参数
 */
function buildIsolatedSpawnOptions(projectDir, childEnv = {}) {
  const memMb = Math.max(64, Math.min(1024, parseInt(process.env.PROJECT_RUNTIME_MAX_MEMORY_MB, 10) || 256));
  const env = Object.assign({}, childEnv);
  env.NODE_OPTIONS = `--max-old-space-size=${memMb}`;
  const opts = {
    cwd: projectDir,
    env,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe']
  };
  if (process.platform !== 'win32') {
    const uid = getValidatedRuntimeUid();
    const gid = parsePositiveIntEnv('PROJECT_RUNTIME_GID');
    if (uid !== null) opts.uid = uid;
    if (gid !== null) opts.gid = gid;
  }
  return opts;
}

/**
 * 统一隔离命令执行器（供 Git 拉取、npm 构建与系统模块部署共同复用）
 */
function runIsolatedCommandAsync(bin, args, cwd, env, onLine, timeoutMs = 120000, opts = {}) {
  const maxOutputBytes = Math.max(16 * 1024, Number(opts.maxOutputBytes) || 1024 * 1024);
  return new Promise((resolve, reject) => {
    const spec = resolveSpawnSpec(bin, args);
    const spawnOpts = buildIsolatedSpawnOptions(cwd, env);
    const child = spawn(spec.cmd, spec.args, spawnOpts);
    let combined = '';
    let truncated = false;
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) { /* ignore */ }
      reject(new Error(`命令超时 (${timeoutMs}ms): ${bin} ${args.join(' ')}`));
    }, timeoutMs);

    const handleChunk = chunk => {
      const text = chunk.toString('utf8');
      if (combined.length < maxOutputBytes) {
        const remain = maxOutputBytes - combined.length;
        if (text.length <= remain) {
          combined += text;
        } else {
          combined += text.slice(0, remain);
          truncated = true;
        }
      }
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
      const output = truncated ? (combined + '\n...[输出已截断]') : combined.trim();
      if (code === 0) resolve(output);
      else reject(new Error(`命令退出码 ${code}: ${output.slice(-500)}`));
    });
  });
}

module.exports = {
  DEPLOY_BASE_DIR,
  PORT_MIN,
  PORT_MAX,
  MAX_CONCURRENT_RUNTIMES,
  FORBIDDEN_CMD_RE,
  MIME_MAP,
  SANDBOX_CSP,
  isReservedEnvKey,
  isRunningInContainer,
  getValidatedRuntimeUid,
  buildSafeChildEnv,
  buildIsolatedSpawnOptions,
  runIsolatedCommandAsync,
  isOsIsolationConfigured,
  canExecuteProjectCode,
  resolveSpawnSpec,
  validateControlledCommand,
  isPortFree,
  allocateSharedPort,
  releaseSharedPort,
  isPathInside,
  resolveSafeStaticFile,
  sendSafeHtmlError,
  serveManagedStaticFile,
  proxyToManagedPort
};
