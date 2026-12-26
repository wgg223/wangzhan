/**
 * 角色卡文件导入共享服务
 *
 * 从 server/routes/admin/ai-chat.js 抽出，供后台批量导入与角色卡广场上传共用：
 *   - PNG 角色卡（SillyTavern 标准）：tEXt chunk 里的 chara 字段（base64 JSON）提取与回写
 *   - 头像落盘（校验 magic，防任意文件写入）与 data URL / 本地路径解析
 *   - 无头像时的占位 PNG（导出 PNG 卡用）
 *   - parseCardFiles()：把一批 .json / .png 文件解析成归一后的角色卡（V1/V2/V3）
 *
 * 安全约定：不 fetch 远程 URL（防 SSRF）；只接受 .json / .png；单文件 ≤10MB。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const multer = require('multer');
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');
const characterCards = require('./characters');
const roleMedia = require('./role-media');

const CARD_ALLOWED_EXTS = ['.json', '.png', '.webp', '.charx', '.byaf'];
const CARD_MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_ARCHIVE_UNZIP_BYTES = 50 * 1024 * 1024;

const ROLE_AVATAR_DIR = path.join(require('../../../core/infra/app-root').projectRoot, 'public', 'uploads', 'avatars');
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// ============ PNG chunk 基础 ============

// CRC32（PNG chunk 校验）
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function decodeCharaPayload(rawVal) {
  const s = String(rawVal || '').trim();
  if (!s) return null;
  if (s.startsWith('{') || s.startsWith('[')) return s;
  try {
    const decoded = Buffer.from(s, 'base64').toString('utf8').trim();
    if (decoded.startsWith('{') || decoded.startsWith('[')) return decoded;
  } catch (e) { /* ignore */ }
  return null;
}

// 从 PNG tEXt / iTXt chunk 提取 chara 或 ccv3 字段（SillyTavern V2/V3 与 RP-Hub 兼容）
function extractPngChara(buf) {
  if (!buf || buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  const chunks = {};
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const start = offset + 8;
    if (start + len > buf.length) break;
    if (type === 'tEXt') {
      const data = buf.subarray(start, start + len);
      const idx = data.indexOf(0);
      if (idx > 0) {
        const key = data.toString('latin1', 0, idx);
        chunks[key] = data.toString('utf8', idx + 1);
      }
    } else if (type === 'iTXt') {
      const data = buf.subarray(start, start + len);
      let cursor = 0;
      while (cursor < data.length && data[cursor] !== 0) cursor++;
      const key = data.toString('latin1', 0, cursor);
      cursor++;
      if (key && cursor + 2 <= data.length) {
        const compressionFlag = data[cursor];
        cursor += 2; // compression flag + method
        while (cursor < data.length && data[cursor] !== 0) cursor++; // language tag
        cursor++;
        while (cursor < data.length && data[cursor] !== 0) cursor++; // translated keyword
        cursor++;
        if (compressionFlag === 0 && cursor < data.length) {
          chunks[key] = data.toString('utf8', cursor);
        }
      }
    }
    offset = start + len + 4;
    if (type === 'IEND') break;
  }
  const preferred = [chunks.chara, chunks.ccv3];
  for (const cand of preferred) {
    const decoded = decodeCharaPayload(cand);
    if (decoded) return decoded;
  }
  for (const val of Object.values(chunks)) {
    const s = String(val || '').trim();
    if (s.length > 50 && (s.startsWith('{') || s.startsWith('ey'))) {
      const decoded = decodeCharaPayload(s);
      if (decoded) return decoded;
    }
  }
  return null;
}

// 重建 PNG：移除旧 chara tEXt，在 IEND 前嵌入新 chara
function rebuildPngWithChara(buf, jsonStr) {
  const payload = Buffer.concat([
    Buffer.from('chara\0', 'latin1'),
    Buffer.from(Buffer.from(jsonStr, 'utf8').toString('base64'), 'latin1')
  ]);
  const chunk = pngChunk('tEXt', payload);
  const parts = [buf.subarray(0, 8)];
  let offset = 8;
  let inserted = false;
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const end = offset + 8 + len + 4;
    if (end > buf.length) break;
    const isChara = type === 'tEXt' && buf.toString('latin1', offset + 8, offset + 8 + Math.min(len, 6)) === 'chara\0';
    if (!isChara) {
      if (type === 'IEND' && !inserted) { parts.push(chunk); inserted = true; }
      parts.push(buf.subarray(offset, end));
    }
    offset = end;
  }
  if (!inserted) parts.push(chunk);
  return Buffer.concat(parts);
}

// 无头像时的占位 PNG（128x128 粉色纯色图）
let placeholderPngCache = null;
function placeholderPng() {
  if (placeholderPngCache) return placeholderPngCache;
  const w = 128, h = 128;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 2;  // color type RGB
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { row[1 + x * 3] = 236; row[2 + x * 3] = 72; row[3 + x * 3] = 153; }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  placeholderPngCache = Buffer.concat([
    PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))
  ]);
  return placeholderPngCache;
}

// ============ 头像 ============

// 头像二进制落盘（校验 magic，防任意文件写入），返回 URL
function saveRoleAvatarBuffer(buf) {
  if (!buf || buf.length < 12 || buf.length > 25 * 1024 * 1024) return '';
  let ext = '';
  if (buf.subarray(0, 8).equals(PNG_SIG)) ext = '.png';
  else if (buf[0] === 0xff && buf[1] === 0xd8) ext = '.jpg';
  else if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') ext = '.webp';
  else return '';
  if (!fs.existsSync(ROLE_AVATAR_DIR)) fs.mkdirSync(ROLE_AVATAR_DIR, { recursive: true });
  const fname = 'role-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex') + ext;
  fs.writeFileSync(path.join(ROLE_AVATAR_DIR, fname), buf);
  return '/uploads/avatars/' + fname;
}

// 导入头像解析：data URL 落盘；本地/远程 URL 直接保留；其余回退 fallback
function resolveImportAvatar(raw, fallback) {
  const v = String(raw || '').trim();
  if (v.indexOf('data:image/') === 0) {
    const m = v.match(/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (m) {
      const url = saveRoleAvatarBuffer(Buffer.from(m[2], 'base64'));
      if (url) return url;
    }
    return fallback || '';
  }
  if (v && v.length <= 2000 && (v.indexOf('/') === 0 || v.indexOf('https://') === 0 || v.indexOf('http://') === 0)) return v;
  return fallback || '';
}

// ============ .charx / .byaf / WebP 角色卡生态格式 ============

function isSafeZipEntry(entryName) {
  const s = String(entryName || '').replace(/\\/g, '/');
  if (!s || s.startsWith('/') || s.includes('..') || /^[a-zA-Z]:/.test(s)) return false;
  return true;
}

/**
 * 解析 .charx（Character Card V3 ZIP 容器，含 Zip Slip 与解压炸弹防护）
 */
function extractCharxCard(buf) {
  const zip = new AdmZip(buf);
  const entries = zip.getEntries();
  let totalSize = 0;
  let cardJson = null;
  const assets = [];
  entries.forEach(ent => {
    if (ent.isDirectory || !isSafeZipEntry(ent.entryName)) return;
    totalSize += (ent.header && ent.header.size) || 0;
    if (totalSize > MAX_ARCHIVE_UNZIP_BYTES) throw new Error('charx 解压总大小超过 50MB 安全限制');
    const name = ent.entryName.replace(/\\/g, '/');
    if (name === 'card.json' || /\/card\.json$/i.test(name)) {
      cardJson = JSON.parse(ent.getData().toString('utf8'));
    } else if (/^assets\/.*\.(png|jpe?g|webp)$/i.test(name)) {
      assets.push({ name, data: ent.getData() });
    }
  });
  if (!cardJson) throw new Error('.charx 中未找到 card.json');
  let avatarUrl = '';
  const expressions = [];
  assets.forEach(a => {
    const savedUrl = saveRoleAvatarBuffer(a.data);
    if (!savedUrl) return;
    if (!avatarUrl && /(?:icon|main|avatar|cover)/i.test(a.name)) avatarUrl = savedUrl;
    if (/emotions|expressions|sprites/i.test(a.name)) {
      const emo = path.basename(a.name, path.extname(a.name)).toLowerCase().replace(/[^a-z0-9_-]/g, '_');
      if (emo) expressions.push({ emotion_key: emo, label: emo, image_url: savedUrl });
    }
  });
  if (!avatarUrl && assets.length) {
    avatarUrl = saveRoleAvatarBuffer(assets[0].data) || '';
  }
  return { card: cardJson, avatarUrl, expressions };
}

/**
 * 打包导出 .charx ZIP Buffer
 */
function buildCharxBuffer(cardObj, avatarBuf, expressions = []) {
  const zip = new AdmZip();
  zip.addFile('card.json', Buffer.from(JSON.stringify(cardObj, null, 2), 'utf8'));
  if (avatarBuf && Buffer.isBuffer(avatarBuf)) {
    zip.addFile('assets/icon/main.png', avatarBuf);
  }
  (expressions || []).forEach(ex => {
    if (ex && ex.buf && ex.emotion_key) {
      zip.addFile(`assets/expressions/${ex.emotion_key}.png`, ex.buf);
    }
  });
  return zip.toBuffer();
}

/**
 * 解析 .byaf（Backyard AI ZIP 格式）
 */
function extractByafCard(buf) {
  const zip = new AdmZip(buf);
  const entries = zip.getEntries();
  let totalSize = 0;
  let charJson = null;
  let scenJson = null;
  let avatarUrl = '';
  entries.forEach(ent => {
    if (ent.isDirectory || !isSafeZipEntry(ent.entryName)) return;
    totalSize += (ent.header && ent.header.size) || 0;
    if (totalSize > MAX_ARCHIVE_UNZIP_BYTES) throw new Error('byaf 解压总大小超过 50MB 安全限制');
    const name = ent.entryName.replace(/\\/g, '/');
    if (/characters\/.*\.json$/i.test(name) && !charJson) {
      charJson = JSON.parse(ent.getData().toString('utf8'));
    } else if (/scenarios\/.*\.json$/i.test(name) && !scenJson) {
      scenJson = JSON.parse(ent.getData().toString('utf8'));
    } else if (!avatarUrl && /\.(png|jpe?g|webp)$/i.test(name)) {
      avatarUrl = saveRoleAvatarBuffer(ent.getData()) || '';
    }
  });
  if (!charJson) throw new Error('.byaf 中未找到角色定义 JSON');
  const data = {
    name: charJson.displayName || charJson.name || 'BYAF Character',
    description: charJson.persona || charJson.description || '',
    scenario: (scenJson && (scenJson.narrative || scenJson.context)) || charJson.scenario || '',
    first_mes: (scenJson && Array.isArray(scenJson.firstMessages) && scenJson.firstMessages[0] && scenJson.firstMessages[0].text) || charJson.greeting || '',
    mes_example: charJson.exampleMessages || ''
  };
  return { card: { spec: 'chara_card_v2', spec_version: '2.0', data }, avatarUrl, expressions: [] };
}

/**
 * 从 WebP RIFF 容器的 EXIF / XMP Chunk 提取 chara / ccv3 JSON
 */
function extractWebpChara(buf) {
  if (!buf || buf.length < 16) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const fourcc = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > buf.length) break;
    if (fourcc === 'EXIF' || fourcc === 'XMP ') {
      const txt = buf.subarray(start, start + size).toString('utf8');
      const m = txt.match(/(?:chara|ccv3)[:=]\s*([A-Za-z0-9+/=]{32,})/);
      if (m) {
        const decoded = decodeCharaPayload(m[1]);
        if (decoded) return decoded;
      }
      const jStart = txt.indexOf('{"spec"');
      if (jStart !== -1) {
        const slice = txt.slice(jStart).replace(/\0+$/, '').trim();
        if (slice.endsWith('}')) return slice;
      }
    }
    offset = start + size + (size % 2);
  }
  return null;
}

// ============ 文件解析 ============

/**
 * 把一批上传文件解析成归一后的角色卡（支持 .json / .png / .charx / .byaf / .webp）
 */
function parseCardFiles(files) {
  const items = [];
  const errors = [];
  (files || []).forEach(file => {
    const fname = file.originalname || 'file';
    const ext = path.extname(fname).toLowerCase();
    let cards = [];
    let fallbackAvatarUrl = '';
    let expressions = [];
    try {
      if (ext === '.png') {
        const json = extractPngChara(file.buffer);
        if (!json) { errors.push(fname + '：PNG 不含 chara 字段，不是角色卡'); return; }
        cards = [JSON.parse(json)];
        fallbackAvatarUrl = saveRoleAvatarBuffer(file.buffer);
      } else if (ext === '.webp') {
        const json = extractWebpChara(file.buffer);
        if (!json) { errors.push(fname + '：WebP 不含 chara/ccv3 元数据'); return; }
        cards = [JSON.parse(json)];
        fallbackAvatarUrl = saveRoleAvatarBuffer(file.buffer);
      } else if (ext === '.charx') {
        const res = extractCharxCard(file.buffer);
        cards = [res.card];
        fallbackAvatarUrl = res.avatarUrl;
        expressions = res.expressions || [];
      } else if (ext === '.byaf') {
        const res = extractByafCard(file.buffer);
        cards = [res.card];
        fallbackAvatarUrl = res.avatarUrl;
      } else if (ext === '.json') {
        const parsed = JSON.parse(file.buffer.toString('utf8'));
        if (Array.isArray(parsed)) cards = parsed;
        else if (parsed && Array.isArray(parsed.roles)) cards = parsed.roles;
        else if (parsed && Array.isArray(parsed.characters)) cards = parsed.characters;
        else cards = [parsed];
      } else {
        errors.push(fname + '：仅支持 .json / .png / .webp / .charx / .byaf 角色卡');
        return;
      }
    } catch (e) {
      errors.push(fname + '：解析失败（' + e.message + '）');
      return;
    }
    cards.forEach(card => {
      const norm = characterCards.normalizeCard(card, fname);
      if (!norm) { errors.push(fname + '：缺少名称或设定/开场白，跳过'); return; }
      norm.avatar = resolveImportAvatar(norm.avatar, fallbackAvatarUrl);
      if (expressions.length) norm.expressions = expressions;
      items.push({ norm, fileName: fname });
    });
  });
  return { items, errors };
}

/**
 * 统一角色卡上传 multer 中间件（支持 .json/.png/.webp/.charx/.byaf，单文件 50MB）
 */
function createCardUploadMiddleware(maxFiles = 50) {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: CARD_MAX_FILE_BYTES, files: maxFiles },
    fileFilter: (req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      if (!CARD_ALLOWED_EXTS.includes(ext)) {
        return cb(new Error('仅支持 .json / .png / .webp / .charx / .byaf 角色卡'));
      }
      cb(null, true);
    }
  });
}

/**
 * 统一角色卡批量入库服务（单一事实源）
 * 完整保留：最多 2000 条世界书、64KB HTML 开场白、15 条备选开场白、
 *           ai_role_media_ext（开局视频/互动开场/卡内正则/UI模板）与 ai_role_expressions（表情差分立绘）
 */
function importCardFilesToDb(db, files, opts = {}) {
  const isOfficial = Boolean(opts.isOfficial);
  const userId = isOfficial ? null : (opts.userId || null);
  const userCardCap = opts.userCardCap != null ? opts.userCardCap : 200;
  const sourceType = opts.sourceType || (isOfficial ? 'official' : 'external');
  const onConflict = opts.onConflict === 'rename' ? 'rename' : 'skip';

  const parsed = parseCardFiles(files);
  const errors = parsed.errors.slice();
  if (!parsed.items.length) {
    return { imported: 0, skipped: 0, errors, created: [], totalBookEntries: 0 };
  }

  const existingNames = new Set(
    queryAll(
      db,
      isOfficial ? 'SELECT name FROM ai_roles WHERE is_official = 1' : 'SELECT name FROM ai_roles WHERE user_id = ?',
      isOfficial ? [] : [userId]
    ).map(r => String(r.name || '').toLowerCase())
  );

  if (!isOfficial && userCardCap > 0) {
    const own = queryOne(db, 'SELECT COUNT(*) AS c FROM ai_roles WHERE user_id = ?', [userId]);
    if ((own ? own.c : 0) + parsed.items.length > userCardCap) {
      const err = new Error(`角色卡数量已达上限（${userCardCap} 张），请先清理后再上传`);
      err.status = 400;
      throw err;
    }
  }

  let imported = 0;
  let skipped = 0;
  let totalBookEntries = 0;
  const created = [];

  parsed.items.forEach(item => {
    const norm = item.norm;
    let finalName = String(norm.name || '').trim();
    const lower = finalName.toLowerCase();
    if (existingNames.has(lower)) {
      if (onConflict === 'rename') {
        let n = 2;
        while (existingNames.has((finalName + ' (' + n + ')').toLowerCase())) n++;
        finalName = (finalName + ' (' + n + ')').slice(0, characterCards.LIMITS.name);
        norm.name = finalName;
      } else {
        skipped++;
        errors.push(item.fileName + '：同名角色卡「' + finalName + '」已存在，跳过');
        return;
      }
    }
    existingNames.add(finalName.toLowerCase());

    const cols = characterCards.cardToColumns(norm);
    const payload = Object.assign({}, cols, {
      is_official: isOfficial ? 1 : 0,
      user_id: userId,
      sort_order: 0,
      source_type: sourceType,
      source_url: '',
      is_shared: 0,
      share_token: ''
    });
    const columns = Object.keys(payload);
    db.run(
      `INSERT INTO ai_roles (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      columns.map(c => payload[c])
    );
    const inserted = queryOne(db, 'SELECT id FROM ai_roles WHERE rowid = last_insert_rowid()');
    const roleId = inserted ? inserted.id : 0;

    // 同步保存媒体扩展（开局视频 / 互动开场 / 卡内正则 / 卡内 UI 模板）
    const mediaPatch = {};
    if (Array.isArray(norm.card_regex_scripts) && norm.card_regex_scripts.length) {
      mediaPatch.card_regex_scripts = norm.card_regex_scripts;
    }
    if (Array.isArray(norm.card_ui_templates) && norm.card_ui_templates.length) {
      mediaPatch.card_ui_templates = norm.card_ui_templates;
    }
    if (norm.opening_config) mediaPatch.opening_config = norm.opening_config;
    if (norm.intro_video) {
      if (norm.intro_video.intro_video_url) mediaPatch.intro_video_url = norm.intro_video.intro_video_url;
      if (norm.intro_video.intro_video_poster) mediaPatch.intro_video_poster = norm.intro_video.intro_video_poster;
      if (norm.intro_video.intro_video_autoplay !== undefined) mediaPatch.intro_video_autoplay = norm.intro_video.intro_video_autoplay;
      if (norm.intro_video.intro_video_skippable !== undefined) mediaPatch.intro_video_skippable = norm.intro_video.intro_video_skippable;
    }
    const hasMediaExt = Object.keys(mediaPatch).length > 0;
    if (roleId && hasMediaExt) {
      try { roleMedia.saveRoleMediaExt(db, roleId, mediaPatch); } catch (e) { /* ignore */ }
    }

    // 同步保存 .charx 表情差分立绘
    let expressionsCount = 0;
    if (roleId && Array.isArray(norm.expressions) && norm.expressions.length) {
      norm.expressions.forEach(expr => {
        if (expr && expr.emotion_key && expr.image_url) {
          try {
            roleMedia.saveRoleExpression(db, roleId, expr);
            expressionsCount++;
          } catch (e) { /* ignore */ }
        }
      });
    }

    const bookEntries = (norm.world_book && Array.isArray(norm.world_book.entries)) ? norm.world_book.entries.length : 0;
    totalBookEntries += bookEntries;
    imported++;
    created.push({
      id: roleId,
      name: finalName,
      fileName: item.fileName,
      bookEntries,
      expressionsCount,
      hasMediaExt
    });
  });

  if (imported > 0) saveDatabase();
  return { imported, skipped, errors, created, totalBookEntries };
}

module.exports = {
  PNG_SIG,
  ROLE_AVATAR_DIR,
  CARD_ALLOWED_EXTS,
  CARD_MAX_FILE_BYTES,
  crc32,
  pngChunk,
  extractPngChara,
  rebuildPngWithChara,
  extractCharxCard,
  buildCharxBuffer,
  extractByafCard,
  extractWebpChara,
  placeholderPng,
  saveRoleAvatarBuffer,
  resolveImportAvatar,
  parseCardFiles,
  createCardUploadMiddleware,
  importCardFilesToDb
};
