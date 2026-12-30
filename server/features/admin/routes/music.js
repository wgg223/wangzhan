/**
 * 音乐播放管理（后台，super_admin）
 *   GET  /admin/music          —— 歌单管理页
 *   POST /admin/music/upload   —— 上传音频（存入 uploads/music）
 *   POST /admin/music/url      —— 添加外链歌曲
 *   POST /admin/music/delete   —— 删除上传/外链歌曲
 */
const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { publicDir } = require('../../../core/infra/app-root');
const { isSuperAdmin } = require('../../../core/security/auth');
const { saveDatabase, queryOne } = require('../../../core/db/database');
const { logActivity } = require('../../../core/infra/activity');
const { audioUpload, verifyUploadedMagicBytes } = require('./upload');
const { decodeUploadName } = require('../../office/office-import');
const { buildPlaylist } = require('../../community/music.routes');

router.get('/music', isSuperAdmin, (req, res) => {
  const tracks = buildPlaylist(req.db);
  res.render('admin/music', {
    title: '音乐播放管理',
    tracks: tracks,
    musicDir: path.join(publicDir, 'music')
  });
});

router.post('/music/upload', isSuperAdmin, audioUpload.single('musicFile'), verifyUploadedMagicBytes(), decodeUploadName, (req, res) => {
  const db = req.db;
  if (!req.file) {
    return res.status(400).json({ error: '请选择音频文件' });
  }
  const title = (req.body.title || '').trim() || path.basename(req.file.originalname, path.extname(req.file.originalname));
  const src = '/uploads/music/' + encodeURIComponent(req.file.filename);
  db.run('INSERT INTO music_tracks (title, src, source_type) VALUES (?, ?, ?)', [title, src, 'upload']);
  saveDatabase();
  logActivity(db, {
    user_id: req.session.user.id,
    username: req.session.user.username,
    action: 'create',
    target_type: 'music',
    target_title: title,
    detail: '上传音乐：' + title,
    ip: req.ip
  });
  res.json({ success: true });
});

router.post('/music/url', isSuperAdmin, (req, res) => {
  const db = req.db;
  const title = (req.body.title || '').trim();
  const url = (req.body.url || '').trim();
  if (!title) return res.status(400).json({ error: '请填写歌曲名称' });
  if (!/^https?:\/\/.+/i.test(url)) return res.status(400).json({ error: '请输入 http(s) 开头的音频直链' });
  db.run('INSERT INTO music_tracks (title, src, source_type) VALUES (?, ?, ?)', [title.slice(0, 100), url, 'url']);
  saveDatabase();
  logActivity(db, {
    user_id: req.session.user.id,
    username: req.session.user.username,
    action: 'create',
    target_type: 'music',
    target_title: title.slice(0, 100),
    detail: '添加外链音乐：' + title,
    ip: req.ip
  });
  res.json({ success: true });
});

router.post('/music/delete', isSuperAdmin, (req, res) => {
  const db = req.db;
  const id = parseInt(req.body.id, 10);
  if (!id) return res.status(400).json({ error: '参数错误' });
  const row = queryOne(db, 'SELECT * FROM music_tracks WHERE id = ?', [id]);
  if (!row) return res.status(404).json({ error: '歌曲不存在' });
  db.run('DELETE FROM music_tracks WHERE id = ?', [id]);
  // 上传的文件顺带删除（限定在 uploads/music 内，防目录穿越）
  if (row.source_type === 'upload') {
    try {
      const musicRoot = path.resolve(publicDir, 'uploads', 'music');
      const rel = decodeURIComponent(String(row.src || '')).replace(/^\/uploads\/music\//, '');
      const file = path.resolve(musicRoot, rel);
      if (file.startsWith(musicRoot + path.sep) && fs.existsSync(file)) {
        fs.unlinkSync(file);
      }
    } catch (e) { /* 文件已丢失不影响删除记录 */ }
  }
  saveDatabase();
  logActivity(db, {
    user_id: req.session.user.id,
    username: req.session.user.username,
    action: 'delete',
    target_type: 'music',
    target_id: id,
    target_title: row.title,
    detail: '删除音乐：' + row.title,
    ip: req.ip
  });
  res.json({ success: true });
});

module.exports = router;
