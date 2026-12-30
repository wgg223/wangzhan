/**
 * ZIP 归档安全校验工具（防 Zip-Bomb 解压炸弹 / Zip-Slip 路径穿越）
 * 用于 .docx / .pptx / .xlsx 导入与系统更新包解压前预检，
 * 仅检查中央目录元数据（不执行真实解压），零额外内存开销。
 */
const AdmZip = require('adm-zip');

const DEFAULT_MAX_ENTRIES = 2000;
const DEFAULT_MAX_ENTRY_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 250 * 1024 * 1024;
const DEFAULT_MAX_RATIO = 100;
const RATIO_CHECK_MIN_BYTES = 10 * 1024 * 1024;

function isUnsafeEntryName(name) {
  const raw = String(name || '');
  if (!raw || raw.includes('\0')) return true;
  if (/^[a-zA-Z]:/.test(raw)) return true;
  const normalized = raw.replace(/\\/g, '/');
  if (normalized.startsWith('/')) return true;
  const parts = normalized.split('/');
  return parts.some(seg => seg === '..');
}

function assertSafeZipArchive(zip, opts = {}) {
  if (!zip || typeof zip.getEntries !== 'function') {
    throw new Error('无效的压缩包对象');
  }
  const maxEntries = Number(opts.maxEntries) || DEFAULT_MAX_ENTRIES;
  const maxEntryBytes = Number(opts.maxEntryBytes) || DEFAULT_MAX_ENTRY_BYTES;
  const maxTotalBytes = Number(opts.maxTotalBytes) || DEFAULT_MAX_TOTAL_BYTES;
  const maxRatio = Number(opts.maxRatio) || DEFAULT_MAX_RATIO;
  const checkTraversal = opts.checkTraversal !== false;

  const entries = zip.getEntries();
  if (entries.length > maxEntries) {
    throw new Error('压缩包内文件数量超出安全上限');
  }

  let totalBytes = 0;
  for (const entry of entries) {
    if (checkTraversal && isUnsafeEntryName(entry.entryName)) {
      throw new Error(`压缩包包含非法路径条目: ${entry.entryName}`);
    }
    const header = entry.header || {};
    const uncompressed = Number(header.size) || 0;
    const compressed = Number(header.compressedSize) || 0;
    if (uncompressed < 0 || uncompressed > maxEntryBytes) {
      throw new Error('压缩包单个文件解压体积超出安全上限，已拒绝处理');
    }
    totalBytes += uncompressed;
    if (totalBytes > maxTotalBytes) {
      throw new Error('压缩包解压后体积超出安全上限，已拒绝处理');
    }
    if (compressed > 0 && uncompressed > RATIO_CHECK_MIN_BYTES && (uncompressed / compressed) > maxRatio) {
      throw new Error('压缩包压缩比异常（疑似解压炸弹），已拒绝处理');
    }
  }

  return { entryCount: entries.length, totalBytes };
}

function assertSafeZipBuffer(buffer, opts = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('无效的压缩包数据');
  }
  let zip;
  try {
    zip = new AdmZip(buffer);
  } catch (e) {
    throw new Error('压缩包已损坏或格式无效');
  }
  return assertSafeZipArchive(zip, opts);
}

module.exports = { assertSafeZipArchive, assertSafeZipBuffer, isUnsafeEntryName };
