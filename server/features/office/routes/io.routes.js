/**
 * 在线 Office 子路由：导入导出、只读视图、PDF、页面设置与媒体上传
 */
const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { isAuthenticated, hasFrontendPermission } = require('../../../core/security/auth');
const { saveDatabase } = require('../../../core/db/database');
const { logActivity } = require('../../../core/infra/activity');
const { exportUniverDoc } = require('../spreadsheet-univer-io');
const { exportPresentation } = require('../pptx-export');
const { exportOfficeDocument } = require('../docx-export');
const { renderDocFlow } = require('../doc-html-renderer');
const docPdf = require('../doc-pdf');
const { importOfficeFile, decodeUploadName, SUPPORTED_EXTENSIONS, MAX_IMPORT_BYTES } = require('../office-import');
const docStore = require('../spreadsheet-doc-store');
const { getClientIp } = require('../../../core/utils/client-ip');
const { uploadsDir } = require('../../../core/infra/app-root');
const { validateMagicBytes } = require('../../../core/utils/file-validator');
const { loadDoc, persistDocEntry, writeSnapshot, broadcast } = docStore;
const { canManageSpreadsheet, requireDocPerm } = require('./shared');
const router = express.Router();

// ============ 导入导出 ============

const importUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMPORT_BYTES } });

// 上传 Office 文件创建新文档（按扩展名分派到表格/文档/演示文稿解析器）
router.post('/api/spreadsheet/import', isAuthenticated, hasFrontendPermission('spreadsheet.access'),
  importUpload.single('file'), decodeUploadName, async (req, res) => {
    const db = req.db;
    if (!canManageSpreadsheet(req)) {
      return res.status(403).json({ success: false, error: '您没有创建文档的权限' });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, error: `请上传 ${SUPPORTED_EXTENSIONS.map(e => '.' + e).join(' / ')} 文件` });
    }
    const docName = String(req.body.name || '').trim().slice(0, 100)
    || String(req.file.originalname || '').replace(/\.[^.]+$/, '').slice(0, 100)
    || '导入的文档';
    const description = String(req.body.description || '').trim().slice(0, 500);
    let imported;
    try {
      imported = await importOfficeFile(req.file.buffer, req.file.originalname, docName);
    } catch (e) {
      return res.status(400).json({ success: false, error: e.message || '文件解析失败' });
    }
    let sheetId;
    try {
      sheetId = docStore.insertDoc(db, {
        name: docName, description, createdBy: req.session.user.id,
        docType: imported.docType, doc: imported.doc
      });
    } catch (e) {
      return res.status(500).json({ success: false, error: e.message || '文档保存失败' });
    }
    saveDatabase(db);
    const typeNames = { spreadsheet: '表格', document: '文档', presentation: '演示文稿' };
    logActivity(db, {
      user_id: req.session.user.id, username: req.session.user.username,
      action: 'import', target_type: 'spreadsheet', target_id: sheetId,
      target_title: docName,
      detail: `导入 ${req.file.originalname} → ${typeNames[imported.docType] || '文档'}`,
      ip: getClientIp(req)
    });
    res.json({
      success: true,
      data: { id: sheetId, docType: imported.docType, stats: imported.stats, warnings: imported.warnings }
    });
  });

// 导出下载：按文档类型分派（演示文稿 → pptx/html，表格 → xlsx/csv，文档 → docx/html/md）
router.get('/api/spreadsheet/:id(\\d+)/export', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  // 下载能力：编辑权限或显式 download/copy 授权（permLevel>=2 覆盖 download/copy）
  if (req.docPermLevel < 2) {
    return res.status(403).json({ success: false, error: '您没有导出此文档的权限' });
  }
  const docType = req.spreadsheet.doc_type || 'spreadsheet';
  let out;
  let entry;
  try {
    entry = loadDoc(db, sheetId);
    const wantFormat = String(req.query.format || '').toLowerCase();
    if (docType === 'presentation') {
      out = exportPresentation(entry.doc, { format: wantFormat || 'pptx', name: req.spreadsheet.name });
    } else if (docType === 'document') {
      out = exportOfficeDocument(entry.doc, wantFormat || 'docx');
    } else {
      out = exportUniverDoc(entry.doc, wantFormat === 'csv' ? 'csv' : 'xlsx', { sheetId: req.query.sheetId });
    }
  } catch (e) {
    return res.status(400).json({ success: false, error: e.message || '导出失败' });
  }
  const buffer = Buffer.isBuffer(out.buffer) ? out.buffer : Buffer.from(out.buffer, 'utf-8');
  const safeName = String(req.spreadsheet.name || '文档').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '文档';
  res.setHeader('Content-Type', out.mime);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName + '.' + out.ext)}`);
  res.send(buffer);
});

// 页面布局 / 阅读视图数据：把快照按 block 拆成 HTML 片段，前端实测分页
// 传 doc 时用编辑器当前内容（含未保存改动），不传时用库里已保存的版本
router.post('/api/spreadsheet/:id(\\d+)/page-view', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  if ((req.spreadsheet.doc_type || 'spreadsheet') !== 'document') {
    return res.status(400).json({ success: false, error: '仅文档支持页面视图' });
  }
  const mode = String(req.query.mode || 'layout') === 'reading' ? 'reading' : 'layout';
  let snapshot = req.body && req.body.doc;
  if (!snapshot || !snapshot.body) {
    try {
      snapshot = loadDoc(db, sheetId).doc;
    } catch (e) {
      return res.status(404).json({ success: false, error: e.message || '文档不存在' });
    }
  }
  let out;
  try {
    out = renderDocFlow(snapshot, {
      name: req.spreadsheet.name,
      readingMode: mode === 'reading',
      // toc=0 只渲染文档真实内容：算目录页码时必须用它，否则额外目录会把后文顶到下页
      includeToc: String(req.query.toc || '1') !== '0',
    });
  } catch (e) {
    return res.status(400).json({ success: false, error: e.message || '页面渲染失败' });
  }
  res.json({
    success: true,
    data: { mode, css: out.css, sections: out.sections, toc: out.toc, warnings: out.warnings }
  });
});

// PDF 导出：分页结果与页面视图同源（把同一份 doc-layout.js 内联进打印页，交无头浏览器落盘）
// 服务器没装 Chromium 时不报 500，返回 NO_BROWSER 让前端引导用户走浏览器打印
router.post('/api/spreadsheet/:id(\\d+)/export-pdf', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), async (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  if ((req.spreadsheet.doc_type || 'spreadsheet') !== 'document') {
    return res.status(400).json({ success: false, error: '仅文档支持导出 PDF' });
  }
  if (req.docPermLevel < 2) {
    return res.status(403).json({ success: false, error: '您没有导出此文档的权限' });
  }
  if (!await docPdf.isAvailable()) {
    return res.status(501).json({
      success: false,
      code: 'NO_BROWSER',
      error: '服务器未安装 Chromium，无法生成 PDF。请在「页面视图」里用「打印 / PDF」，在打印对话框选择「另存为 PDF」',
    });
  }
  let snapshot = req.body && req.body.doc;
  if (!snapshot || !snapshot.body) {
    try {
      snapshot = loadDoc(db, sheetId).doc;
    } catch (e) {
      return res.status(404).json({ success: false, error: e.message || '文档不存在' });
    }
  }
  const from = parseInt(req.body && req.body.from, 10);
  const to = parseInt(req.body && req.body.to, 10);
  let flow;
  try {
    flow = renderDocFlow(snapshot, { name: req.spreadsheet.name, includeToc: true });
  } catch (e) {
    return res.status(400).json({ success: false, error: e.message || '页面渲染失败' });
  }
  try {
    const pdf = await docPdf.toPdf(flow, {
      title: req.spreadsheet.name || '文档',
      from: isNaN(from) ? 1 : from,
      to: isNaN(to) ? 0 : to,
      headerFooter: !(req.body && req.body.headerFooter === false),
    });
    const safeName = String(req.spreadsheet.name || '文档').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '文档';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName + '.pdf')}`);
    res.send(pdf);
  } catch (e) {
    const busy = e.code === 'BUSY';
    res.status(busy ? 429 : 500).json({ success: false, code: e.code || 'EXPORT_FAILED', error: e.message || 'PDF 导出失败' });
  }
});

// 页面设置：纸张 / 页边距 / 分栏 / 页眉页脚（写入快照 documentStyle，随导出与页面视图生效）
router.get('/api/spreadsheet/:id(\\d+)/page-setup', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(1), (req, res) => {
  if ((req.spreadsheet.doc_type || 'spreadsheet') !== 'document') {
    return res.status(400).json({ success: false, error: '仅文档支持页面设置' });
  }
  const entry = loadDoc(req.db, req.spreadsheet.id);
  if (!entry || !entry.doc) return res.status(404).json({ success: false, error: '文档不存在' });
  res.json({ success: true, data: { pageSetup: docStore.readPageSetup(entry.doc) } });
});

router.put('/api/spreadsheet/:id(\\d+)/page-setup', isAuthenticated, hasFrontendPermission('spreadsheet.access'), requireDocPerm(3), (req, res) => {
  const db = req.db;
  const sheetId = req.spreadsheet.id;
  if ((req.spreadsheet.doc_type || 'spreadsheet') !== 'document') {
    return res.status(400).json({ success: false, error: '仅文档支持页面设置' });
  }
  if (req.spreadsheet.is_locked === 1) {
    return res.status(403).json({ success: false, error: '文档已锁定，无法修改页面设置' });
  }
  const entry = loadDoc(db, sheetId);
  if (!entry || !entry.doc) return res.status(404).json({ success: false, error: '文档不存在' });

  let setup;
  try {
    setup = docStore.applyPageSetup(entry.doc, req.body || {});
  } catch (e) {
    return res.status(400).json({ success: false, error: e.message || '页面设置无效' });
  }
  entry.version += 1;
  entry.dirty = false;
  persistDocEntry(db, sheetId, entry);
  writeSnapshot(db, sheetId, entry, '修改页面设置', req.session.user.id, req.session.user.username);
  saveDatabase(db);
  broadcast(sheetId, 'docReload', req.session.user.id, req.session.user.username, { version: entry.version });
  res.json({ success: true, data: { version: entry.version, pageSetup: setup } });
});

// ============ 演示文稿媒体（图片）上传 ============

const MEDIA_EXT_BY_MIME = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png',
  'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp'
};
const mediaUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (!MEDIA_EXT_BY_MIME[file.mimetype]) {
      return cb(new Error('只支持 JPG、PNG、GIF、WebP、BMP 图片'));
    }
    cb(null, true);
  }
});

/** 从文件头读取像素尺寸，避免前端再次加载图片计算 */
function imageDimensions(buffer, ext) {
  if (ext === 'png' && buffer.length > 24) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if ((ext === 'jpg' || ext === 'jpeg')) {
    let i = 2;
    while (i < buffer.length - 9 && buffer[i] === 0xFF) {
      const marker = buffer[i + 1];
      if (marker >= 0xC0 && marker <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(marker)) {
        return { height: buffer.readUInt16BE(i + 5), width: buffer.readUInt16BE(i + 7) };
      }
      i += 2 + buffer.readUInt16BE(i + 2);
    }
  }
  if (ext === 'gif' && buffer.length > 10) {
    return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  }
  if (ext === 'webp') {
    const vp8 = buffer.slice(12, 30).toString('latin1');
    if (vp8.includes('VP8X') && buffer.length > 30) {
      return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
    }
  }
  return { width: 0, height: 0 };
}

router.post('/api/spreadsheet/:id(\\d+)/media', isAuthenticated, hasFrontendPermission('spreadsheet.access'),
  requireDocPerm(3), mediaUpload.single('file'), (req, res) => {
    if (!req.file) return res.status(400).json({ success: false, error: '请选择图片文件（≤8MB）' });
    if (!validateMagicBytes(req.file.buffer, req.file.mimetype)) {
      return res.status(400).json({ success: false, error: '图片内容校验失败，请上传真实的图片文件' });
    }
    const ext = MEDIA_EXT_BY_MIME[req.file.mimetype];
    const dir = path.join(uploadsDir, 'office', String(req.spreadsheet.id));
    try {
      // eslint-disable-next-line no-sync -- 目录已按文档隔离，创建一次即可
      fs.mkdirSync(dir, { recursive: true });
    } catch (e) {
      return res.status(500).json({ success: false, error: '无法创建上传目录' });
    }
    // 随机不可猜测文件名 + 由 mimetype 决定的扩展名，杜绝原始文件名带来的路径/扩展名风险
    const filename = `m-${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}.${ext}`;
    try {
      // eslint-disable-next-line no-sync -- 图片已在内存（≤8MB），同步落盘避免半途失败时响应先返回
      fs.writeFileSync(path.join(dir, filename), req.file.buffer);
    } catch (e) {
      return res.status(500).json({ success: false, error: '图片保存失败' });
    }
    const dim = imageDimensions(req.file.buffer, ext);
    res.json({
      success: true,
      data: { url: `/uploads/office/${req.spreadsheet.id}/${filename}`, width: dim.width, height: dim.height, size: req.file.size }
    });
  });


module.exports = router;
