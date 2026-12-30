/**
 * 系统在线更新路由（后台，仅超管；挂载于 /admin/system-update）
 * 能力：
 *   GET  /admin/system-update            —— 更新页面
 *   POST /admin/system-update/check      —— 检查 GitHub Release（10s 超时；支持修订号版本比较与 60s 缓存）
 *   POST /admin/system-update/download   —— 启动后台更新任务（服务端自行决定目标版本；支持 force 覆盖同版本，禁止降级）
 *   GET  /admin/system-update/progress   —— 查询任务进度（内存态，单实例）
 *   GET  /admin/system-update/backups    —— 列出本地自动备份快照（版本/大小/原因/时间）
 *   POST /admin/system-update/rollback   —— 从指定备份快照一键回滚并自动重启
 *   GET  /admin/system-update/history    —— 查询最近更新/回滚/重启操作记录
 *   POST /admin/system-update/restart    —— 重启服务器（PM2 多级回退 → 直接拉起新进程）
 *   GET  /admin/system-update/status     —— 服务器与更新运行状态
 * 安全与健壮性：
 *   - 下载地址域名白名单（仅 HTTPS + GitHub 官方源，重定向白名单允许 GitHub Releases CDN）；
 *   - zip-slip 双重防护（adm-zip 条目名校验 + 系统 unzip 回退后的全量扫描）；
 *   - 更新包完整性校验（package.json 版本号与 Release 一致、server/ 存在）；
 *   - 复制前即标记 projectModified，部分失败必触发自动回滚；检测 server/server 等嵌套目录异常；
 *   - 跳过 node_modules / .git / data / uploads / logs / backups / tests / .env* 等运行态目录与敏感文件；
 *   - 降级禁止；npm install 仅在依赖变化时执行。
 */
const express = require('express');
const router = express.Router();
const { logActivity } = require('../../../core/infra/activity');
const { queryAll, saveDatabase } = require('../../../core/db/database');
const fs = require('fs');
const path = require('path');
const { exec, execFile, spawn } = require('child_process');
const https = require('https');
const AdmZip = require('adm-zip');
const { removeDir, copyDirCrossPlatform, getDirSizeAsync } = require('../../../core/utils/fs-helpers');
const { formatBytes } = require('../../../core/utils/format');
const { assertSafeZipArchive } = require('../../../core/utils/zip-safe');

const isWindows = process.platform === 'win32';

// GitHub repo config（固定地址，不可修改）
const GITHUB_OWNER = 'wgg223';
const GITHUB_REPO = 'wangzhan';

// 允许的下载地址主机（GitHub 官方域名）
const ALLOWED_DOWNLOAD_HOSTS = ['api.github.com', 'codeload.github.com', 'github.com'];
// 允许的重定向 CDN 主机（GitHub Release 附件与 zipball 重定向落点）
const ALLOWED_REDIRECT_CDN_HOSTS = ['objects.githubusercontent.com', 'release-assets.githubusercontent.com'];

// 更新后保留的自动备份数量
const BACKUP_KEEP_COUNT = 3;

// 备份范围（含 lockfile 与 scripts）
const BACKUP_ITEMS = ['package.json', 'package-lock.json', 'ecosystem.config.js', 'server', 'public', 'views', 'scripts'];

// 覆盖更新时严格跳过的目录与敏感文件
const SKIP_UPDATE_ITEMS = new Set([
  'node_modules',
  '.git',
  '.github',
  'temp_update',
  'data',
  'uploads',
  'logs',
  'backups',
  'tests',
  '.env',
  '.env.ai',
  '.env.local'
]);

// Release API 内存缓存（60s，避免频繁触发 GitHub 未认证限流）
const RELEASE_CACHE_TTL_MS = 60 * 1000;
let releaseCache = { fetchedAt: 0, releases: null };

// ============ 更新任务状态（进程内存，单实例） ============
let updateTask = null; // { status, stage, version, progress, message, error, backupPath, startedAt }

const RUNNING_STATUSES = ['fetching', 'downloading', 'extracting', 'backing_up', 'installing', 'rolling_back'];

function isTaskRunning() {
  return Boolean(updateTask) && RUNNING_STATUSES.includes(updateTask.status);
}

function setTask(patch) {
  if (updateTask) Object.assign(updateTask, patch);
}

function failTask(message) {
  if (!updateTask) return;
  updateTask.status = 'error';
  updateTask.stage = 'error';
  updateTask.message = message;
  updateTask.error = message;
  // 1分钟后自动清除，允许重新发起更新
  setTimeout(() => { if (updateTask && updateTask.status === 'error') updateTask = null; }, 60000);
}

function completeTask(message) {
  if (!updateTask) return;
  updateTask.status = 'done';
  updateTask.stage = 'restarting';
  updateTask.progress = 100;
  updateTask.message = message;
  updateTask.error = null;
  setTimeout(() => { if (updateTask && updateTask.status === 'done') updateTask = null; }, 60000);
}

// ============ 版本号解析与比较（支持 -N 修订后缀） ============
function normalizeVersion(v) {
  return String(v == null ? '' : v).trim().replace(/^[vV]/, '');
}

function isValidVersion(v) {
  return /^\d+(\.\d+)*(-\d+)?$/.test(normalizeVersion(v));
}

function parseVersion(v) {
  const clean = normalizeVersion(v);
  const [core, revStr] = clean.split('-');
  const nums = (core || '').split('.').map(n => parseInt(n, 10) || 0);
  const rev = revStr !== undefined ? (parseInt(revStr, 10) || 0) : 0;
  return { nums, rev };
}

// 版本号比较：返回 1(a>b)、0(a=b)、-1(a<b)
// 例如：2026.12.20 < 2026.12.20-1 < 2026.12.20-2 < 2026.12.21
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i++) {
    const na = pa.nums[i] || 0;
    const nb = pb.nums[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  if (pa.rev > pb.rev) return 1;
  if (pa.rev < pb.rev) return -1;
  return 0;
}

function readCurrentVersion(projectRoot) {
  try {
    const pkgPath = path.join(projectRoot, 'package.json');
    if (fs.existsSync(pkgPath)) {
      return normalizeVersion(JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || '0.0.0');
    }
  } catch (e) { /* ignore */ }
  return '0.0.0';
}

// ============ 下载地址校验与下载源选择 ============
// 校验下载地址：仅允许 HTTPS + GitHub 官方域名；isRedirect=true 时额外允许 GitHub Release CDN
function isValidDownloadUrl(url, isRedirect = false) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  const p = parsed.pathname;
  const isRepoHost = ALLOWED_DOWNLOAD_HOSTS.includes(host);
  const isRepoPath = p.includes(`/${GITHUB_OWNER}/${GITHUB_REPO}/`) || p.includes(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/`);
  if (isRepoHost && isRepoPath) return true;
  if (isRedirect && ALLOWED_REDIRECT_CDN_HOSTS.includes(host)) return true;
  return false;
}

// 选择下载源：优先使用 Release 附件中的 wangzhan-v*.zip（带 Content-Length），回退到 zipball_url
function pickDownloadSources(release) {
  const sources = [];
  if (release && Array.isArray(release.assets)) {
    const zipAsset = release.assets.find(a =>
      a &&
      typeof a.name === 'string' &&
      /^wangzhan-v?[\d.-]+\.zip$/i.test(a.name) &&
      typeof a.browser_download_url === 'string' &&
      isValidDownloadUrl(a.browser_download_url, false)
    );
    if (zipAsset) {
      sources.push({ url: zipAsset.browser_download_url, label: zipAsset.name, size: Number(zipAsset.size) || 0 });
    }
  }
  if (release && typeof release.zipball_url === 'string' && isValidDownloadUrl(release.zipball_url, false)) {
    sources.push({ url: release.zipball_url, label: 'GitHub zipball', size: 0 });
  }
  return sources;
}

// 从 GitHub API 获取 Release 列表（过滤 draft/prerelease，支持 GITHUB_TOKEN 与 60s 缓存）
async function fetchReleases(opts = {}) {
  const forceRefresh = Boolean(opts.forceRefresh);
  if (!forceRefresh && releaseCache.releases && (Date.now() - releaseCache.fetchedAt) < RELEASE_CACHE_TTL_MS) {
    return releaseCache.releases;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);
  try {
    const releasesUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=10`;
    const headers = {
      'Accept': 'application/vnd.github.v3+json',
      'User-Agent': 'Website-Update-Checker'
    };
    const token = process.env.GITHUB_TOKEN ? String(process.env.GITHUB_TOKEN).trim() : '';
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    const res = await fetch(releasesUrl, {
      headers,
      signal: controller.signal
    });
    if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
      const resetSec = parseInt(res.headers.get('x-ratelimit-reset') || '0', 10);
      const resetHint = resetSec > 0 ? `，预计 ${new Date(resetSec * 1000).toLocaleTimeString()} 恢复` : '';
      throw new Error(`GitHub API 请求频率超限${resetHint}（可在环境变量中配置 GITHUB_TOKEN 提升配额）`);
    }
    if (!res.ok) throw new Error('GitHub API 返回状态码 ' + res.status);
    const releases = await res.json();
    if (!Array.isArray(releases)) {
      throw new Error('GitHub API 返回格式异常');
    }
    const sorted = releases
      .filter(r => r && !r.draft && !r.prerelease)
      .map(r => ({ release: r, version: normalizeVersion(r.tag_name) }))
      .filter(x => isValidVersion(x.version))
      .sort((a, b) => compareVersions(b.version, a.version));
    releaseCache = { fetchedAt: Date.now(), releases: sorted };
    return sorted;
  } finally {
    clearTimeout(timeoutId);
  }
}

function unzipCrossPlatform(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    if (isWindows) {
      execFile('powershell', ['-NoProfile', '-Command', 'Expand-Archive', '-Path', zipPath, '-DestinationPath', destDir, '-Force'], (error) => {
        if (error) reject(new Error('PowerShell解压失败: ' + error.message));
        else resolve();
      });
    } else {
      execFile('unzip', ['-o', zipPath, '-d', destDir], (error) => {
        if (error) reject(new Error('unzip解压失败: ' + error.message));
        else resolve();
      });
    }
  });
}

/**
 * 扫描解压目录，检测 zip-slip 路径穿越（用于系统 unzip 回退分支的事后校验）。
 * 递归遍历所有文件/目录，若相对路径包含 .. 或解析后超出 rootDir，则记录为违规。
 * @returns {string[]} 违规路径列表（空数组表示安全）
 */
function scanForZipSlip(rootDir) {
  const violations = [];
  const rootResolved = path.resolve(rootDir);
  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) { return; }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(rootResolved, fullPath);
      if (relPath.includes('..') || path.isAbsolute(relPath)) {
        violations.push(relPath);
        continue;
      }
      const resolved = path.resolve(rootResolved, relPath);
      if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
        violations.push(relPath);
        continue;
      }
      if (entry.isDirectory()) {
        walk(fullPath);
      }
    }
  }
  walk(rootDir);
  return violations;
}

// 下载文件并上报进度（0-55 区间映射下载阶段；支持未知 Content-Length 的对数进度与速度显示）
function downloadWithProgress(url, zipPath, expectedSizeHint = 0) {
  const MAX_REDIRECTS = 5;
  const INACTIVITY_TIMEOUT_MS = 60000;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const finishOk = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    const downloadFile = (u, redirectsLeft, isRedirect) => {
      if (!isValidDownloadUrl(u, isRedirect)) {
        finishErr(new Error('下载地址非法（非 GitHub 官方源）'));
        return;
      }
      const headers = {
        'User-Agent': 'Website-Updater',
        'Accept': 'application/zip, application/octet-stream, */*'
      };
      const token = process.env.GITHUB_TOKEN ? String(process.env.GITHUB_TOKEN).trim() : '';
      if (token && !isRedirect) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const request = https.get(u, { headers }, (response) => {
        const REDIRECT_CODES = [301, 302, 303, 307, 308];
        if (REDIRECT_CODES.includes(response.statusCode)) {
          response.resume();
          const redirectUrl = response.headers.location;
          if (!redirectUrl) {
            finishErr(new Error('重定向地址缺失'));
            return;
          }
          if (redirectsLeft <= 0) {
            finishErr(new Error('重定向次数过多'));
            return;
          }
          let nextUrl;
          try {
            nextUrl = new URL(redirectUrl, u).toString();
          } catch (e) {
            finishErr(new Error('重定向地址格式无效'));
            return;
          }
          downloadFile(nextUrl, redirectsLeft - 1, true);
          return;
        }

        if (response.statusCode !== 200) {
          response.resume();
          finishErr(new Error(`下载失败，状态码: ${response.statusCode}`));
          return;
        }

        const headerLength = parseInt(response.headers['content-length'] || '0', 10);
        const contentLength = headerLength > 0 ? headerLength : (expectedSizeHint > 0 ? expectedSizeHint : 0);
        let downloadedBytes = 0;
        const startTime = Date.now();
        let lastUiUpdate = 0;

        const file = fs.createWriteStream(zipPath);

        const cleanupFile = () => {
          try { fs.unlinkSync(zipPath); } catch (e) { /* ignore */ }
        };

        response.on('data', (chunk) => {
          downloadedBytes += chunk.length;
          const now = Date.now();
          if (now - lastUiUpdate < 180) return;
          lastUiUpdate = now;
          const elapsedSec = Math.max(0.2, (now - startTime) / 1000);
          const speed = formatBytes(Math.round(downloadedBytes / elapsedSec)) + '/s';
          if (contentLength > 0) {
            const pct = Math.max(2, Math.min(54, Math.round((downloadedBytes / contentLength) * 54)));
            setTask({
              progress: pct,
              message: `正在下载更新包 ${formatBytes(downloadedBytes)} / ${formatBytes(contentLength)}（${speed}）`
            });
          } else {
            // 未知大小时使用平滑对数曲线（2%–50%），避免卡在 1%
            const mb = downloadedBytes / (1024 * 1024);
            const pct = Math.max(2, Math.min(50, Math.round(2 + 48 * (1 - Math.exp(-mb / 8)))));
            setTask({
              progress: pct,
              message: `正在下载更新包：已下载 ${formatBytes(downloadedBytes)}（${speed}）`
            });
          }
        });

        response.on('error', (err) => {
          file.destroy();
          cleanupFile();
          finishErr(new Error('下载流中断: ' + err.message));
        });

        response.pipe(file);

        file.on('finish', () => {
          file.close(() => {
            if (headerLength > 0 && downloadedBytes !== headerLength) {
              cleanupFile();
              finishErr(new Error(`下载不完整: 期望=${headerLength}B, 实际=${downloadedBytes}B`));
              return;
            }
            if (downloadedBytes === 0) {
              cleanupFile();
              finishErr(new Error('下载失败: 文件大小为0'));
              return;
            }
            setTask({ progress: 55, message: `下载完成（${formatBytes(downloadedBytes)}），准备解压` });
            finishOk();
          });
        });

        file.on('error', (err) => {
          cleanupFile();
          finishErr(err);
        });
      });

      request.on('error', (err) => {
        finishErr(err);
      });

      request.setTimeout(INACTIVITY_TIMEOUT_MS, () => {
        request.destroy();
        finishErr(new Error('下载超时（60秒无响应）'));
      });
    };

    downloadFile(url, MAX_REDIRECTS, false);
  });
}

// 判断依赖是否变化（package.json 对比），决定是否需要 npm install
function needsNpmInstall(oldPkgPath, projectRoot) {
  if (!fs.existsSync(path.join(projectRoot, 'node_modules'))) return true;
  try {
    const oldPkg = JSON.parse(fs.readFileSync(oldPkgPath, 'utf8'));
    const newPkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
    return JSON.stringify(oldPkg.dependencies || {}) !== JSON.stringify(newPkg.dependencies || {});
  } catch (e) {
    return true;
  }
}

// 备份指定目录快照并写入 backup-meta.json
async function createBackupSnapshot(projectRoot, meta) {
  const backupName = 'backup_' + Date.now();
  const backupDir = path.join(projectRoot, backupName);
  fs.mkdirSync(backupDir, { recursive: true });
  setTask({ backupPath: backupName });

  for (const item of BACKUP_ITEMS) {
    const sourcePath = path.join(projectRoot, item);
    const destPath = path.join(backupDir, item);
    if (!fs.existsSync(sourcePath)) continue;
    try {
      const stat = fs.statSync(sourcePath);
      if (stat.isDirectory()) {
        await copyDirCrossPlatform(sourcePath, destPath);
      } else {
        const destDir = path.dirname(destPath);
        if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
        fs.copyFileSync(sourcePath, destPath);
      }
      console.log(`[system-update] 备份 ${item} 成功`);
    } catch (err) {
      console.warn(`[system-update] 备份 ${item} 失败:`, err.message);
    }
  }

  try {
    const metaPayload = {
      version: meta.version || readCurrentVersion(projectRoot),
      targetVersion: meta.targetVersion || '',
      reason: meta.reason || 'update',
      createdAt: new Date().toISOString()
    };
    fs.writeFileSync(path.join(backupDir, 'backup-meta.json'), JSON.stringify(metaPayload, null, 2), 'utf8');
  } catch (e) {
    console.warn('[system-update] 写入 backup-meta.json 失败:', e.message);
  }

  return backupDir;
}

// 列出本地自动备份快照（按创建时间倒序）
async function listBackups(projectRoot) {
  let entries;
  try {
    entries = fs.readdirSync(projectRoot).filter(f => /^backup_\d+$/.test(f));
  } catch (e) {
    return [];
  }

  const results = [];
  for (const name of entries) {
    const dir = path.join(projectRoot, name);
    let stat;
    try {
      stat = fs.statSync(dir);
      if (!stat.isDirectory()) continue;
    } catch (e) {
      continue;
    }
    let version = '未知';
    let targetVersion = '';
    let reason = 'update';
    let createdAt = new Date(stat.mtimeMs).toISOString();

    const metaPath = path.join(dir, 'backup-meta.json');
    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (meta.version) version = normalizeVersion(meta.version);
        if (meta.targetVersion) targetVersion = normalizeVersion(meta.targetVersion);
        if (meta.reason) reason = String(meta.reason);
        if (meta.createdAt) createdAt = meta.createdAt;
      } catch (e) { /* ignore */ }
    } else {
      const pkgPath = path.join(dir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
          if (pkg.version) version = normalizeVersion(pkg.version);
        } catch (e) { /* ignore */ }
      }
    }

    const sizeBytes = await getDirSizeAsync(dir);
    results.push({
      name,
      version,
      targetVersion,
      reason,
      createdAt,
      mtimeMs: stat.mtimeMs,
      sizeBytes,
      sizeLabel: formatBytes(sizeBytes)
    });
  }

  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.map(({ mtimeMs: _unused, ...rest }) => rest);
}

// 清理多余的自动备份，只保留最近 N 份
function pruneOldBackups(projectRoot, keep) {
  try {
    const dirs = fs.readdirSync(projectRoot)
      .filter(f => /^backup_\d+$/.test(f))
      .map(f => {
        const p = path.join(projectRoot, f);
        let mtime = 0;
        try { mtime = fs.statSync(p).mtimeMs; } catch (e) { /* ignore */ }
        return { name: f, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);

    for (const d of dirs.slice(keep)) {
      console.log('[system-update] 清理旧备份:', d.name);
      removeDir(path.join(projectRoot, d.name));
    }
  } catch (e) {
    console.warn('[system-update] 清理旧备份失败:', e.message);
  }
}

// 从备份恢复项目文件（回滚）
async function rollbackFromBackup(projectRoot, backupDir) {
  for (const item of BACKUP_ITEMS) {
    const srcPath = path.join(backupDir, item);
    const destPath = path.join(projectRoot, item);
    if (!fs.existsSync(srcPath)) continue;
    try {
      const stat = fs.statSync(srcPath);
      if (stat.isDirectory()) {
        await copyDirCrossPlatform(srcPath, destPath);
      } else {
        const destDir = path.dirname(destPath);
        if (!fs.existsSync(destDir)) {
          fs.mkdirSync(destDir, { recursive: true });
        }
        fs.copyFileSync(srcPath, destPath);
      }
      console.log(`[system-update] 回滚 ${item} 成功`);
    } catch (err) {
      console.warn(`[system-update] 回滚 ${item} 失败:`, err.message);
    }
  }
}

function runNpmInstall(projectRoot) {
  return new Promise((resolve, reject) => {
    exec('npm install --production --ignore-scripts', { cwd: projectRoot, timeout: 180000 }, (error) => {
      if (error) {
        console.error('[system-update] npm install 失败:', error.message);
        reject(new Error('npm install 失败: ' + error.message));
      } else {
        console.log('[system-update] npm install 完成');
        resolve();
      }
    });
  });
}

// 识别当前进程托管方式：pm2 / systemd / standalone
function detectProcessManager(env = process.env) {
  const e = env || {};
  if (e.PM2_HOME || (e.pm_id !== undefined && String(e.pm_id).trim() !== '')) {
    return 'pm2';
  }
  if (e.INVOCATION_ID && String(e.INVOCATION_ID).trim() !== '') {
    return 'systemd';
  }
  return 'standalone';
}

// 生成独立的延迟引导重启脚本：等待旧 PID 完全退出并多留 300ms 释放端口后再拉起新进程，彻底消除 EADDRINUSE
function buildStandaloneRespawnScript(parentPid, execPath, args, cwd) {
  const pid = Number(parentPid) || 0;
  const payload = JSON.stringify({
    parentPid: pid,
    execPath: String(execPath || ''),
    args: Array.isArray(args) ? args.map(String) : [],
    cwd: String(cwd || '')
  });
  return [
    `const { spawn } = require('child_process');`,
    `const cfg = ${payload};`,
    `const deadline = Date.now() + 8000;`,
    `function alive(p) { if (!p) return false; try { process.kill(p, 0); return true; } catch (e) { return e && e.code === 'EPERM'; } }`,
    `function launch() {`,
    `  const child = spawn(cfg.execPath, cfg.args, { cwd: cfg.cwd, detached: true, stdio: 'ignore', windowsHide: true, env: process.env });`,
    `  child.unref();`,
    `  process.exit(0);`,
    `}`,
    `function wait() {`,
    `  if (!alive(cfg.parentPid) || Date.now() >= deadline) { setTimeout(launch, 300); return; }`,
    `  setTimeout(wait, 120);`,
    `}`,
    `wait();`
  ].join('\n');
}

// 构建 PM2 双进程重启计划：主站重启前先尝试重启伴随 AI 微服务 this-web-ai
function buildPm2RestartPlan(env = process.env, platform = process.platform) {
  const pm2Bin = platform === 'win32' ? 'pm2.cmd' : 'pm2';
  const pmId = env && env.pm_id !== undefined && String(env.pm_id).trim() !== ''
    ? String(env.pm_id).trim()
    : '';
  const target = /^\d+$/.test(pmId) ? pmId : 'all';
  const selfName = String((env && env.name) || '').trim();
  const companionCmd = (target !== 'all' && selfName !== 'this-web-ai')
    ? `${pm2Bin} restart this-web-ai`
    : '';
  const selfCmd = `${pm2Bin} restart ${target}`;
  return { companionCmd, selfCmd, target };
}

// 重启服务器：
// - PM2 托管：主站先尝试重启伴随微服务 this-web-ai，再精准重启当前 pm_id（带 cwd）；5s 兜底主动退出由 PM2 autorestart 拉起
// - systemd 托管：落盘后直接退出，交由 systemd Restart=always 拉起
// - 裸 Node 进程：启动 detached 引导子进程等待旧 PID 退出释放端口后再拉起新进程，消除 EADDRINUSE 竞态
function doRestart(projectRoot, delayMs = 3000) {
  setTimeout(() => {
    console.log('[system-update] 更新完成，正在重启服务器...');
    try {
      if (typeof saveDatabase === 'function') saveDatabase();
    } catch (e) {
      console.warn('[system-update] 重启前保存数据库失败:', e.message);
    }

    const resolveStartArgs = () => {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
        const startScript = String((pkg.scripts && pkg.scripts.start) || '').trim();
        if (startScript) {
          const parts = startScript.split(/\s+/).filter(Boolean);
          if (parts[0] === 'node' || parts[0] === 'node.exe') return parts.slice(1);
        }
      } catch (e) { /* ignore */ }
      return process.argv.slice(1);
    };

    const manager = detectProcessManager(process.env);

    if (manager === 'pm2') {
      const plan = buildPm2RestartPlan(process.env, process.platform);
      const runSelf = () => {
        console.log(`[system-update] 检测到 PM2 托管，执行: ${plan.selfCmd} (cwd=${projectRoot})`);
        try {
          exec(plan.selfCmd, { cwd: projectRoot, timeout: 10000 }, (error, stdout, stderr) => {
            if (error) {
              console.warn(`[system-update] ${plan.selfCmd} 失败:`, error.message, (stderr || '').trim());
              process.exit(0);
            } else {
              console.log('[system-update] PM2 主进程重启命令已触发');
            }
          });
        } catch (e) {
          console.warn('[system-update] 调用 PM2 命令异常:', e.message);
        }
      };
      if (plan.companionCmd) {
        console.log(`[system-update] 先重启伴随 AI 微服务: ${plan.companionCmd}`);
        try {
          exec(plan.companionCmd, { cwd: projectRoot, timeout: 8000 }, (err, stdout, stderr) => {
            if (err) {
              console.warn(`[system-update] ${plan.companionCmd} 跳过或失败（单进程部署可忽略）:`, err.message, (stderr || '').trim());
            } else {
              console.log('[system-update] this-web-ai 重启命令已触发');
            }
            runSelf();
          });
        } catch (e) {
          console.warn('[system-update] 调用伴随微服务重启异常:', e.message);
          runSelf();
        }
      } else {
        runSelf();
      }
      // 双保险：若 5 秒后进程仍存活（确保 companionCmd 先执行完成），主动退出交由 PM2 autorestart 拉起
      const exitFallback = setTimeout(() => {
        console.log('[system-update] 5 秒兜底退出，交由 PM2 自动拉起');
        process.exit(0);
      }, 5000);
      if (exitFallback.unref) exitFallback.unref();
      return;
    }

    if (manager === 'systemd') {
      console.log('[system-update] 检测到 systemd 托管，退出以触发自动重启');
      process.exit(0);
      return;
    }

    const args = resolveStartArgs();
    if (!args.length) {
      console.error('[system-update] 无法解析启动参数，已跳过自动重启，请手动重启服务');
      failTask('无法解析启动参数，请手动重启服务');
      return;
    }
    console.log('[system-update] 裸进程模式，通过延迟引导子进程安全重启:', process.execPath, args.join(' '));
    const script = buildStandaloneRespawnScript(process.pid, process.execPath, args, projectRoot);
    let helper;
    try {
      helper = spawn(process.execPath, ['-e', script], {
        cwd: projectRoot,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: process.env
      });
    } catch (e) {
      console.error('[system-update] 启动重启引导进程失败:', e.message);
      failTask('自动重启失败: ' + e.message);
      return;
    }
    let exiting = false;
    const exitTimer = setTimeout(() => { exiting = true; process.exit(0); }, 150);
    helper.on('error', (err) => {
      if (!exiting) clearTimeout(exitTimer);
      console.error('[system-update] 重启引导进程异常:', err.message);
    });
    helper.unref();
  }, delayMs);
}

// ============ 后台更新任务 ============
async function runUpdateTask(projectRoot, db, actor, options = {}) {
  const force = Boolean(options.force);
  let tempDir = path.join(projectRoot, 'temp_update');
  let backupDir = null;
  let projectModified = false;

  try {
    // 1. 获取最新 Release（服务端决定目标版本，不信任客户端）
    setTask({ status: 'fetching', stage: 'fetching', progress: 0, message: '正在获取最新版本信息...' });
    const releases = await fetchReleases({ forceRefresh: true });
    const latest = releases[0];
    if (!latest || !latest.release) {
      throw new Error('无法获取 GitHub Release 信息，请检查网络连接或稍后重试');
    }

    const version = latest.version;
    setTask({ version });
    const sources = pickDownloadSources(latest.release);
    if (!sources.length) {
      throw new Error('获取的下载地址无效');
    }

    // 2. 禁止降级；非强制模式下同版本提示无需重复安装
    const currentVersion = readCurrentVersion(projectRoot);
    const cmp = compareVersions(version, currentVersion);
    if (cmp < 0) {
      throw new Error(`不允许降级：目标版本 v${version} 低于当前版本 v${currentVersion}`);
    }
    if (cmp === 0 && !force) {
      throw new Error(`当前已是最新版本 v${currentVersion}，如需覆盖安装请使用「重新安装当前最新版」`);
    }

    // 3. 下载更新包（优先 Release 附件 zip，失败时自动回退 zipball）
    setTask({ status: 'downloading', stage: 'downloading', progress: 1, message: '开始下载更新包...' });
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }
    const zipPath = path.join(tempDir, 'update.zip');
    let downloaded = false;
    let lastDownloadErr = null;
    for (const src of sources) {
      try {
        setTask({ progress: 1, message: `正在从 ${src.label} 下载更新包...` });
        await downloadWithProgress(src.url, zipPath, src.size);
        downloaded = true;
        break;
      } catch (dlErr) {
        lastDownloadErr = dlErr;
        console.warn(`[system-update] 从 ${src.label} 下载失败:`, dlErr.message);
        try { if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath); } catch (e) { /* ignore */ }
      }
    }
    if (!downloaded) {
      throw lastDownloadErr || new Error('更新包下载失败');
    }

    // 4. 解压
    setTask({ status: 'extracting', stage: 'extracting', progress: 55, message: '正在校验并解压更新包...' });
    const zipFileSize = fs.statSync(zipPath).size;
    if (zipFileSize < 100) {
      throw new Error('下载的文件过小(' + zipFileSize + ' bytes)，可能不是有效的更新包');
    }

    let zipRejected = false;
    try {
      const zip = new AdmZip(zipPath);
      let entryCount = 0;
      try {
        const checked = assertSafeZipArchive(zip, {
          maxEntries: 15000,
          maxEntryBytes: 100 * 1024 * 1024,
          maxTotalBytes: 600 * 1024 * 1024
        });
        entryCount = checked.entryCount;
      } catch (checkErr) {
        zipRejected = true;
        throw checkErr;
      }
      zip.extractAllTo(tempDir, true);
      console.log('[system-update] adm-zip解压完成，共', entryCount, '个条目');
    } catch (zipError) {
      if (zipRejected) throw zipError;
      console.error('[system-update] adm-zip解压失败:', zipError.message);
      try {
        await unzipCrossPlatform(zipPath, tempDir);
        console.log('[system-update] 系统unzip解压完成');
        const slipFiles = scanForZipSlip(tempDir);
        if (slipFiles.length > 0) {
          await removeDir(tempDir);
          throw new Error('更新包包含非法路径(zip-slip): ' + slipFiles.slice(0, 3).join(', '));
        }
      } catch (unzipError) {
        throw new Error('所有解压方法都失败: ' + zipError.message);
      }
    }

    const extractedFiles = fs.readdirSync(tempDir).filter(f => f !== 'update.zip');
    if (extractedFiles.length === 0) {
      throw new Error('解压后目录为空，更新包可能已损坏');
    }

    const extractedDir = extractedFiles.find(f => {
      const fullPath = path.join(tempDir, f);
      return fs.statSync(fullPath).isDirectory();
    });
    const sourceDir = extractedDir ? path.join(tempDir, extractedDir) : tempDir;

    // 4.1 更新包完整性校验：验证关键文件存在且版本号匹配
    const pkgJsonPath = path.join(sourceDir, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) {
      throw new Error('更新包缺少 package.json，可能已损坏或被篡改');
    }
    try {
      const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
      const pkgVer = normalizeVersion(pkgJson.version);
      if (!isValidVersion(pkgVer)) {
        throw new Error('更新包 package.json 版本号无效: ' + (pkgJson.version || 'undefined'));
      }
      if (pkgVer !== version) {
        throw new Error(`更新包版本不匹配：期望 v${version}，实际 v${pkgVer}`);
      }
    } catch (parseErr) {
      throw new Error('更新包 package.json 解析失败: ' + parseErr.message);
    }
    if (!fs.existsSync(path.join(sourceDir, 'server'))) {
      throw new Error('更新包缺少 server/ 目录，可能已损坏或被篡改');
    }

    // 5. 备份当前项目
    setTask({ status: 'backing_up', stage: 'backing_up', progress: 70, message: '正在备份当前项目...' });
    backupDir = await createBackupSnapshot(projectRoot, {
      version: currentVersion,
      targetVersion: version,
      reason: force ? 'force_update' : 'update'
    });

    // 6. 复制更新文件到项目目录
    setTask({ status: 'installing', stage: 'installing', progress: 78, message: '正在安装更新文件...' });

    for (const d of ['server', 'views', 'public']) {
      const nested = path.join(projectRoot, d, d);
      if (fs.existsSync(nested)) {
        console.warn(`[system-update] 更新前清理历史嵌套目录: ${nested}`);
        await removeDir(nested);
      }
    }

    // 关键修复：在开始覆盖写入之前标记 projectModified，确保任意部分复制失败都会触发自动回滚
    projectModified = true;

    const updateItems = fs.readdirSync(sourceDir);
    for (const item of updateItems) {
      if (SKIP_UPDATE_ITEMS.has(item) || /^backup_\d+$/.test(item)) {
        continue;
      }
      const sourcePath = path.join(sourceDir, item);
      const destPath = path.join(projectRoot, item);

      try {
        const stat = fs.statSync(sourcePath);
        if (stat.isDirectory()) {
          const ok = await copyDirCrossPlatform(sourcePath, destPath);
          if (!ok) throw new Error('复制目录失败');
        } else {
          const destDir = path.dirname(destPath);
          if (!fs.existsSync(destDir)) {
            fs.mkdirSync(destDir, { recursive: true });
          }
          fs.copyFileSync(sourcePath, destPath);
        }
        console.log(`[system-update] 复制 ${item} 成功`);
      } catch (err) {
        console.error(`[system-update] 复制 ${item} 失败:`, err.message);
        throw new Error(`更新文件复制失败（${item}）: ${err.message}`);
      }
    }

    // 6.1 校验复制结果：检测嵌套目录异常
    for (const d of ['server', 'views', 'public']) {
      if (fs.existsSync(path.join(projectRoot, d, d))) {
        throw new Error(`更新文件复制异常：检测到 ${d}/${d} 嵌套目录，已触发回滚`);
      }
    }

    // 7. 安装依赖（依赖未变化时跳过，加速更新）
    if (needsNpmInstall(path.join(backupDir, 'package.json'), projectRoot)) {
      setTask({ progress: 85, message: '正在安装依赖 (npm install)...' });
      console.log('[system-update] 开始执行 npm install...');
      await runNpmInstall(projectRoot);
    } else {
      console.log('[system-update] 依赖未变化，跳过 npm install');
      setTask({ progress: 95, message: '依赖未变化，跳过 npm install' });
    }

    // 8. 清理临时目录
    await removeDir(tempDir);
    tempDir = null;

    // 9. 清理旧备份，只保留最近 N 份
    pruneOldBackups(projectRoot, BACKUP_KEEP_COUNT);

    // 10. 记录更新完成
    try {
      logActivity(db, {
        user_id: actor.user_id,
        username: actor.username,
        action: 'complete_update',
        target_type: 'system',
        target_title: '系统更新',
        detail: `${actor.username} 完成系统更新：v${currentVersion} → v${version}（备份: ${path.basename(backupDir)}）`,
        ip: actor.ip
      });
    } catch (logErr) {
      console.error('[system-update] logActivity 错误:', logErr.message);
    }

    console.log('[system-update] 更新完成，备份目录:', backupDir);
    completeTask(`更新安装成功！已更新到 v${version}，服务器将在 3 秒后自动重启`);
    doRestart(projectRoot, 3000);
  } catch (err) {
    console.error('[system-update] 更新失败:', err);

    if (projectModified && backupDir && fs.existsSync(backupDir)) {
      try {
        setTask({ status: 'rolling_back', stage: 'backing_up', message: '安装失败，正在从备份回滚...' });
        await rollbackFromBackup(projectRoot, backupDir);
      } catch (rollbackErr) {
        console.error('[system-update] 回滚失败:', rollbackErr.message);
      }
    }

    if (tempDir && fs.existsSync(tempDir)) {
      await removeDir(tempDir);
    }

    failTask('更新失败: ' + err.message);
  }
}

// ============ 后台回滚任务 ============
async function runRollbackTask(projectRoot, db, actor, backupName) {
  const targetDir = path.join(projectRoot, backupName);
  try {
    setTask({ status: 'backing_up', stage: 'backing_up', progress: 20, message: '回滚前正在创建当前版本安全快照...' });
    const currentVersion = readCurrentVersion(projectRoot);
    let targetVersion = '未知';
    try {
      const metaPath = path.join(targetDir, 'backup-meta.json');
      if (fs.existsSync(metaPath)) {
        targetVersion = normalizeVersion(JSON.parse(fs.readFileSync(metaPath, 'utf8')).version || '未知');
      } else if (fs.existsSync(path.join(targetDir, 'package.json'))) {
        targetVersion = normalizeVersion(JSON.parse(fs.readFileSync(path.join(targetDir, 'package.json'), 'utf8')).version || '未知');
      }
    } catch (e) { /* ignore */ }
    setTask({ version: targetVersion });

    const safetyBackupDir = await createBackupSnapshot(projectRoot, {
      version: currentVersion,
      targetVersion,
      reason: 'pre_rollback'
    });

    setTask({ status: 'rolling_back', stage: 'installing', progress: 55, message: `正在从 ${backupName} 恢复文件...` });
    await rollbackFromBackup(projectRoot, targetDir);

    if (needsNpmInstall(path.join(safetyBackupDir, 'package.json'), projectRoot)) {
      setTask({ progress: 82, message: '检测到依赖变化，正在执行 npm install...' });
      await runNpmInstall(projectRoot);
    } else {
      setTask({ progress: 92, message: '依赖未变化，跳过 npm install' });
    }

    pruneOldBackups(projectRoot, BACKUP_KEEP_COUNT);

    try {
      logActivity(db, {
        user_id: actor.user_id,
        username: actor.username,
        action: 'rollback_update',
        target_type: 'system',
        target_title: '系统回滚',
        detail: `${actor.username} 从备份 ${backupName} 回滚：v${currentVersion} → v${targetVersion}（回滚前快照: ${path.basename(safetyBackupDir)}）`,
        ip: actor.ip
      });
    } catch (logErr) {
      console.error('[system-update] logActivity 错误:', logErr.message);
    }

    completeTask(`回滚成功！已恢复到备份 ${backupName}（v${targetVersion}），服务器将在 3 秒后自动重启`);
    doRestart(projectRoot, 3000);
  } catch (err) {
    console.error('[system-update] 回滚失败:', err);
    failTask('回滚失败: ' + err.message);
  }
}

// ============ 路由 ============

// GET - 系统更新页面
router.get('/', (req, res) => {
  res.render('admin/system-update', {
    user: req.session.user,
    userPermissions: res.locals.userPermissions || []
  });
});

// POST - 检查GitHub更新
router.post('/check', async (req, res) => {
  try {
    const projectRoot = require('../../../core/infra/app-root').projectRoot;
    const currentVersion = readCurrentVersion(projectRoot);
    const forceRefresh = Boolean(req.body && req.body.force);

    let releases = [];
    try {
      releases = await fetchReleases({ forceRefresh });
    } catch (e) {
      if (e.name === 'AbortError') {
        return res.status(502).json({ success: false, error: '请求超时，无法连接到 GitHub' });
      }
      throw e;
    }

    const latest = releases[0];
    if (!latest) {
      return res.status(502).json({
        success: false, error: '无法获取 GitHub Release 信息，请检查网络连接或稍后重试'
      });
    }

    const latestVersion = latest.version;
    const hasUpdate = compareVersions(latestVersion, currentVersion) > 0;
    const sources = pickDownloadSources(latest.release);

    const changelog = releases.map(r => ({
      version: r.version,
      name: r.release.name || '',
      body: r.release.body || '',
      publishedAt: r.release.published_at || '',
      isCurrent: compareVersions(r.version, currentVersion) === 0
    }));

    try {
      logActivity(req.db, {
        user_id: req.session.user.id,
        username: req.session.user.username,
        action: 'check_update',
        target_type: 'system',
        target_title: '系统更新',
        detail: `用户 ${req.session.user.username} 检查了系统更新（当前 v${currentVersion}，最新 v${latestVersion}）`,
        ip: req.ip
      });
    } catch (logErr) {
      console.error('[system-update] logActivity 错误:', logErr.message);
    }

    res.json({
      success: true,
      data: {
        hasUpdate,
        currentVersion,
        latestVersion,
        releaseName: latest.release.name || '',
        releaseBody: latest.release.body || '',
        releaseUrl: latest.release.html_url || `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`,
        publishedAt: latest.release.published_at || '',
        downloadUrl: sources[0] ? sources[0].url : '',
        downloadSourceLabel: sources[0] ? sources[0].label : '',
        changelog
      }
    });
  } catch (err) {
    console.error('[Admin] 检查更新失败:', err);
    res.status(500).json({ success: false, error: '检查更新失败: ' + err.message });
  }
});

// POST - 启动更新任务（后台异步执行，服务端自行获取最新版本）
router.post('/download', async (req, res) => {
  try {
    if (isTaskRunning()) {
      return res.status(409).json({ success: false, error: '已有更新或回滚任务正在进行，请稍后再试' });
    }

    const projectRoot = require('../../../core/infra/app-root').projectRoot;
    const currentVersion = readCurrentVersion(projectRoot);
    const force = Boolean(req.body && req.body.force);

    updateTask = {
      status: 'fetching',
      stage: 'fetching',
      version: '',
      progress: 0,
      message: '正在启动更新任务...',
      error: null,
      backupPath: null,
      startedAt: Date.now()
    };

    try {
      logActivity(req.db, {
        user_id: req.session.user.id,
        username: req.session.user.username,
        action: 'start_update',
        target_type: 'system',
        target_title: '系统更新',
        detail: `用户 ${req.session.user.username} ${force ? '强制' : ''}发起系统更新（当前版本 v${currentVersion}）`,
        ip: req.ip
      });
    } catch (logErr) {
      console.error('[system-update] logActivity 错误:', logErr.message);
    }

    res.json({ success: true, message: '更新任务已启动，正在后台下载并安装...' });

    runUpdateTask(projectRoot, req.db, {
      user_id: req.session.user.id,
      username: req.session.user.username,
      ip: req.ip
    }, { force });
  } catch (err) {
    console.error('[Admin] 启动更新失败:', err);
    if (updateTask) {
      updateTask.status = 'error';
      updateTask.stage = 'error';
      updateTask.error = err.message;
    }
    res.status(500).json({ success: false, error: '启动更新失败: ' + err.message });
  }
});

// GET - 列出本地备份快照
router.get('/backups', async (req, res) => {
  try {
    const projectRoot = require('../../../core/infra/app-root').projectRoot;
    const backups = await listBackups(projectRoot);
    res.json({ success: true, data: backups });
  } catch (err) {
    console.error('[Admin] 获取备份列表失败:', err);
    res.status(500).json({ success: false, error: '获取备份列表失败: ' + err.message });
  }
});

// POST - 从指定备份快照回滚
router.post('/rollback', async (req, res) => {
  try {
    if (isTaskRunning()) {
      return res.status(409).json({ success: false, error: '已有更新或回滚任务正在进行，请稍后再试' });
    }
    const backupName = String((req.body && req.body.backupName) || '').trim();
    if (!/^backup_\d+$/.test(backupName)) {
      return res.status(400).json({ success: false, error: '备份名称无效' });
    }

    const projectRoot = require('../../../core/infra/app-root').projectRoot;
    const targetDir = path.join(projectRoot, backupName);
    if (
      !fs.existsSync(targetDir) ||
      !fs.statSync(targetDir).isDirectory() ||
      !fs.existsSync(path.join(targetDir, 'package.json')) ||
      !fs.existsSync(path.join(targetDir, 'server'))
    ) {
      return res.status(404).json({ success: false, error: '指定备份不存在或已损坏' });
    }

    updateTask = {
      status: 'rolling_back',
      stage: 'backing_up',
      version: '',
      progress: 5,
      message: `正在准备回滚到 ${backupName}...`,
      error: null,
      backupPath: backupName,
      startedAt: Date.now()
    };

    res.json({ success: true, message: `已启动回滚任务，正在恢复 ${backupName}...` });

    runRollbackTask(projectRoot, req.db, {
      user_id: req.session.user.id,
      username: req.session.user.username,
      ip: req.ip
    }, backupName);
  } catch (err) {
    console.error('[Admin] 启动回滚失败:', err);
    if (updateTask) {
      updateTask.status = 'error';
      updateTask.stage = 'error';
      updateTask.error = err.message;
    }
    res.status(500).json({ success: false, error: '启动回滚失败: ' + err.message });
  }
});

// GET - 查询最近更新操作记录
router.get('/history', (req, res) => {
  try {
    const db = req.db;
    const rows = queryAll(
      db,
      `SELECT id, username, action, target_title, detail, created_at
       FROM activity_logs
       WHERE action IN ('check_update', 'start_update', 'complete_update', 'rollback_update', 'restart_server')
       ORDER BY id DESC
       LIMIT 15`
    ) || [];
    res.json({ success: true, data: rows });
  } catch (err) {
    console.warn('[system-update] 查询更新历史失败:', err.message);
    res.json({ success: true, data: [] });
  }
});

// GET - 获取更新任务进度
router.get('/progress', (req, res) => {
  if (!updateTask) {
    return res.json({ success: true, data: { status: 'idle' } });
  }
  res.json({
    success: true,
    data: {
      status: updateTask.status,
      stage: updateTask.stage || updateTask.status,
      version: updateTask.version || '',
      progress: updateTask.progress || 0,
      message: updateTask.message || '',
      error: updateTask.error || '',
      backupPath: updateTask.backupPath || '',
      startedAt: updateTask.startedAt
    }
  });
});

// POST - 重启服务器
router.post('/restart', (req, res) => {
  try {
    const projectRoot = require('../../../core/infra/app-root').projectRoot;
    try {
      logActivity(req.db, {
        user_id: req.session.user.id,
        username: req.session.user.username,
        action: 'restart_server',
        target_type: 'system',
        target_title: '系统重启',
        detail: `用户 ${req.session.user.username} 重启了服务器`,
        ip: req.ip
      });
    } catch (logErr) {
      console.error('[system-update] logActivity 错误:', logErr.message);
    }

    res.json({
      success: true,
      message: '服务器将在3秒后重启...'
    });

    doRestart(projectRoot, 3000);
  } catch (err) {
    console.error('[Admin] 重启服务器失败:', err);
    res.status(500).json({ success: false, error: '重启服务器失败: ' + err.message });
  }
});

// GET - 获取更新状态
router.get('/status', (req, res) => {
  const projectRoot = require('../../../core/infra/app-root').projectRoot;
  const currentVersion = readCurrentVersion(projectRoot);
  let backupCount = 0;
  try {
    backupCount = fs.readdirSync(projectRoot).filter(f => /^backup_\d+$/.test(f)).length;
  } catch (e) { /* ignore */ }

  res.json({
    success: true,
    data: {
      currentVersion,
      nodeVersion: process.version,
      platform: process.platform,
      uptime: process.uptime(),
      pm2Managed: detectProcessManager(process.env) === 'pm2',
      taskRunning: isTaskRunning(),
      backupCount,
      memoryRss: formatBytes(process.memoryUsage().rss),
      githubTokenConfigured: Boolean(process.env.GITHUB_TOKEN && String(process.env.GITHUB_TOKEN).trim()),
      serverStartedAt: new Date(Date.now() - Math.floor(process.uptime() * 1000)).toISOString()
    }
  });
});

router._internals = {
  normalizeVersion,
  isValidVersion,
  parseVersion,
  compareVersions,
  isValidDownloadUrl,
  pickDownloadSources,
  listBackups,
  SKIP_UPDATE_ITEMS,
  BACKUP_ITEMS,
  detectProcessManager,
  buildStandaloneRespawnScript,
  buildPm2RestartPlan
};

module.exports = router;
