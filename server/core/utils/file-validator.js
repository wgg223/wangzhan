/**
 * 文件类型魔数（Magic Bytes）校验工具
 * 作用：防止"伪装成图片的可执行文件/网页木马"上传。
 *       不信任浏览器上报的 Content-Type，改为读取文件头部字节
 *       与真实图片格式的魔数签名比对，类型不符直接拒绝。
 * 注意：AVIF/HEIC/SVG 等格式头不固定或为文本格式，无法可靠校验，
 *       这里选择"接受但不校验"（配合扩展名/其他策略兜底）。
 */

/**
 * 各图片 MIME 类型对应的文件头魔数签名（十六进制字节序列）
 * - JPEG：FF D8 FF（SOI 标记）
 * - PNG ：89 50 4E 47（\x89PNG）
 * - GIF ：47 49 46 38（GIF8）
 * - WebP：RIFF 开头（52 49 46 46）
 * - BMP ：BM（42 4D）
 * - TIFF：II*\0（小端）或 MM\0*（大端），两种都要匹配
 */
const MAGIC_BYTES = {
  'image/jpeg': [[0xFF, 0xD8, 0xFF]],
  'image/jpg': [[0xFF, 0xD8, 0xFF]],
  'image/png': [[0x89, 0x50, 0x4E, 0x47]],
  'image/gif': [[0x47, 0x49, 0x46, 0x38]],
  'image/webp': [[0x52, 0x49, 0x46, 0x46]], // RIFF header
  'image/bmp': [[0x42, 0x4D]], // BM header
  'image/avif': [[0x00, 0x00, 0x00]], // ftyp box (varies) —— 占位，未启用严格校验
  'image/heic': [[0x00, 0x00, 0x00]], // ftyp box (varies) —— 占位，未启用严格校验
  'image/tiff': [[0x49, 0x49, 0x2A, 0x00], [0x4D, 0x4D, 0x00, 0x2A]], // II or MM
  'application/pdf': [[0x25, 0x50, 0x44, 0x46]], // %PDF
  'audio/mpeg': [[0x49, 0x44, 0x33], [0xFF, 0xFB], [0xFF, 0xF3], [0xFF, 0xF2]], // ID3 or MP3 frame sync
  'audio/wav': [[0x52, 0x49, 0x46, 0x46]], // RIFF
  'audio/x-wav': [[0x52, 0x49, 0x46, 0x46]], // RIFF
  'audio/ogg': [[0x4F, 0x67, 0x67, 0x53]], // OggS
  'audio/flac': [[0x66, 0x4C, 0x61, 0x43]], // fLaC
  'audio/aac': [[0xFF, 0xF1], [0xFF, 0xF9]], // ADTS AAC
};

// 接受但跳过魔数校验的格式（仅限容器头不固定的位图格式；SVG 含脚本风险，禁止跳过校验）
const ACCEPTED_UNVALIDATED = ['image/avif', 'image/heic', 'image/heif', 'image/x-ms-bmp'];

// MP4/M4A 等 ISO BMFF 容器：字节 4..7 为 'ftyp'
const FTYP_MIMES = new Set(['audio/mp4', 'audio/x-m4a', 'audio/m4a']);

/**
 * 校验缓冲区内容是否与声明的 MIME 类型相符
 * @param {Buffer} buffer - 文件内容缓冲区（至少前几个字节）
 * @param {string} mimeType - 声明的 MIME 类型
 * @returns {boolean} true=通过校验（或属于免校验格式），false=类型不符
 * 逻辑：
 *   1. 免校验格式直接放行；
 *   2. 未知格式返回 false（拒绝）；
 *   3. 缓冲区不足 4 字节视为可疑，拒绝；
 *   4. 遍历该类型所有可能签名，任一匹配即通过。
 */
function validateMagicBytes(buffer, mimeType) {
  const mime = String(mimeType || '').toLowerCase();
  // 如果格式不在可校验列表（属于免校验格式），跳过校验
  if (ACCEPTED_UNVALIDATED.includes(mime)) return true;

  if (!buffer || buffer.length < 2) return false;

  if (FTYP_MIMES.has(mime)) {
    return buffer.length >= 8 &&
      buffer[4] === 0x66 && buffer[5] === 0x74 && buffer[6] === 0x79 && buffer[7] === 0x70;
  }

  // RIFF 容器需同时校验 8..11 字节子格式标识，防止 WAV/AVI 伪装 WebP（反之亦然）
  if (mime === 'image/webp') {
    return buffer.length >= 12 &&
      buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
      buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50;
  }
  if (mime === 'audio/wav' || mime === 'audio/x-wav') {
    return buffer.length >= 12 &&
      buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
      buffer[8] === 0x57 && buffer[9] === 0x41 && buffer[10] === 0x56 && buffer[11] === 0x45;
  }

  const signatures = MAGIC_BYTES[mime];
  if (!signatures) return false;        // 未知 MIME，直接拒绝

  // 逐个签名比对：完全匹配任一签名即认为文件类型正确
  for (const sig of signatures) {
    if (buffer.length < sig.length) continue;
    let match = true;
    for (let i = 0; i < sig.length; i++) {
      if (buffer[i] !== sig[i]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

const fs = require('fs');

/**
 * 读取磁盘文件头部魔数并校验（用于 multer diskStorage 落盘后的文件）
 * @param {string} filePath - 文件绝对路径
 * @param {string} mimeType - 声明的 MIME 类型
 * @returns {boolean}
 */
function validateMagicBytesFile(filePath, mimeType) {
  let fd = null;
  try {
    const buf = Buffer.allocUnsafe(16);
    fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buf, 0, 16, 0);
    return validateMagicBytes(buf.subarray(0, bytesRead), mimeType);
  } catch (e) {
    return false;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (e) { /* ignore */ }
    }
  }
}

// 导出校验函数与魔数表（魔数表供调试/扩展使用）
module.exports = { validateMagicBytes, validateMagicBytesFile, MAGIC_BYTES };
