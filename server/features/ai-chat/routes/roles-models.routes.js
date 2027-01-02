/**
 * AI 聊天子路由：角色卡 CRUD/导入/导出/URL 抓取 与 模型配置/测试
 */
const express = require('express');
const { queryOne, saveDatabase } = require('../../../core/db/database');
const { isAuthenticated, hasFrontendPermission } = require('../../../core/security/auth');
const { logActivity } = require('../../../core/infra/activity');
const characterCards = require('../services/characters');
const { fetchModelList, validateProviderEndpoint } = require('../services/provider');
const roleMedia = require('../services/role-media');
const contextProfileSvc = require('../services/context-profile');
const { aiChatRoleLimiter, aiChatModelLimiter, csrfCheck, canExportRoleCards, visibleRole } = require('./shared');
const router = express.Router();

// 创建/导入用户角色卡（完整兼容 Character Card V2/V3：世界书、备选开场白、tags、创作者信息）
router.post('/ai-chat/api/roles', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatRoleLimiter, (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const norm = characterCards.parseRolePayload(req.body);
  if (!norm) return res.status(400).json({ error: '角色卡缺少名称，或设定/开场白/简介全为空' });
  // 来源标记：表单直填 = self；外部文件 / URL 导入 = external（站内广场导入走 /characters/api/import）
  const sourceType = req.body.source_type === 'external' ? 'external' : 'self';
  // 角色去重：与官方角色或本人已有角色同名（大小写不敏感）时拒绝
  const dup = queryOne(db, 'SELECT id, name FROM ai_roles WHERE LOWER(name) = LOWER(?) AND (is_official = 1 OR user_id = ?)', [norm.name, user.id]);
  if (dup) return res.status(400).json({ error: '同名角色「' + dup.name + '」已存在（官方角色或您的角色），请换一个名称' });

  const cols = characterCards.cardToColumns(norm);
  cols.avatar = characterCards.sanitizeAvatar(req.body.avatar || cols.avatar);
  const sourceUrl = characterCards.txt(req.body.source_url, 500);
  const license = characterCards.txt(req.body.license, 200);
  const columns = characterCards.ROLE_CARD_COLUMNS;
  db.run(`INSERT INTO ai_roles (${columns.join(', ')}, is_official, user_id, sort_order, source_type, source_url, license)
    VALUES (${columns.map(() => '?').join(', ')}, 0, ?, 0, ?, ?, ?)`,
  columns.map(k => cols[k]).concat([user.id, sourceType, sourceUrl, license]));

  const role = queryOne(db, 'SELECT * FROM ai_roles WHERE id = last_insert_rowid()');
  // 同步写入角色媒体扩展（导入的卡内正则 / UI 模板 / 开局视频 / 互动开场配置）
  const mediaPatch = {};
  if (req.body.media_ext && typeof req.body.media_ext === 'object') {
    Object.assign(mediaPatch, req.body.media_ext);
  }
  if (mediaPatch.card_regex_scripts === undefined && Array.isArray(norm.card_regex_scripts) && norm.card_regex_scripts.length) {
    mediaPatch.card_regex_scripts = norm.card_regex_scripts;
  }
  if (mediaPatch.card_ui_templates === undefined && Array.isArray(norm.card_ui_templates) && norm.card_ui_templates.length) {
    mediaPatch.card_ui_templates = norm.card_ui_templates;
  }
  if (mediaPatch.opening_config === undefined && norm.opening_config) {
    mediaPatch.opening_config = norm.opening_config;
  }
  if (norm.intro_video) {
    if (mediaPatch.intro_video_url === undefined) mediaPatch.intro_video_url = norm.intro_video.intro_video_url;
    if (mediaPatch.intro_video_poster === undefined) mediaPatch.intro_video_poster = norm.intro_video.intro_video_poster;
    if (mediaPatch.intro_video_autoplay === undefined) mediaPatch.intro_video_autoplay = norm.intro_video.intro_video_autoplay;
    if (mediaPatch.intro_video_skippable === undefined) mediaPatch.intro_video_skippable = norm.intro_video.intro_video_skippable;
  }
  let mediaExt = null;
  if (role && Object.keys(mediaPatch).length) {
    mediaExt = roleMedia.saveRoleMediaExt(db, role.id, mediaPatch);
  }
  saveDatabase();
  const view = characterCards.chatRoleView(role, { canExport: canExportRoleCards(req, res) });
  view.media_ext = mediaExt || roleMedia.getRoleMediaExt(db, role.id);
  view.has_intro_video = Boolean(view.media_ext.intro_video_url);
  view.has_interactive_opening = Boolean(view.media_ext.opening_config && view.media_ext.opening_config.enabled && (view.media_ext.opening_config.cards || []).length);
  view.card_regex_count = (view.media_ext.card_regex_scripts || []).length;
  view.card_ui_template_count = (view.media_ext.card_ui_templates || []).length;
  res.json({ success: true, data: view });
});

// 统一角色卡文件批量导入（与 /characters、后台共用 card-import.js 单一服务）
// 支持 .json / .png / .webp / .charx / .byaf，完整保留 2000 条世界书、媒体扩展与表情差分
router.post('/ai-chat/api/roles/import', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatRoleLimiter, (req, res) => {
  const { createCardUploadMiddleware, importCardFilesToDb } = require('../services/card-import');
  const upload = createCardUploadMiddleware(20);
  upload.array('files', 20)(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: '请选择角色卡文件（.json / .png / .webp / .charx / .byaf）' });
    try {
      const result = importCardFilesToDb(req.db, files, {
        isOfficial: false,
        userId: req.session.user.id,
        sourceType: 'external',
        userCardCap: 200
      });
      const wbMsg = result.totalBookEntries > 0 ? `（含 ${result.totalBookEntries} 条世界书）` : '';
      res.json({
        success: true,
        message: `已导入 ${result.imported} 张角色卡${wbMsg}${result.skipped ? '，跳过 ' + result.skipped + ' 张' : ''}`,
        data: result
      });
    } catch (impErr) {
      res.status(impErr.status || 400).json({ error: impErr.message || '角色卡导入失败' });
    }
  });
});

// 导出角色卡（chara_card_v2 JSON，含 character_book 与媒体扩展）
// 双重管控：需 aichat.export 高危权限；从广场导入的卡（source_type='hub'）一律拒绝，防内容外溢
router.get('/ai-chat/api/roles/export', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  if (!canExportRoleCards(req, res)) {
    return res.status(403).json({ error: '无导出权限，请先申请「AI聊天导出」权限' });
  }
  const id = parseInt(req.query.id, 10) || 0;
  const row = queryOne(db, 'SELECT * FROM ai_roles WHERE id = ? AND (is_official = 1 OR user_id = ?)', [id, user.id]);
  if (!row) return res.status(404).json({ error: '角色不存在' });
  if (!characterCards.canExportCard(row)) {
    return res.status(403).json({ error: '从角色卡广场导入的卡仅限站内使用，不支持导出' });
  }
  logActivity(db, {
    user_id: user.id, username: user.username, action: 'export', target_type: 'ai_role',
    target_id: row.id, target_title: row.name, detail: '导出角色卡（chara_card_v2）', ip: req.ip
  });
  const mediaExt = roleMedia.getRoleMediaExt(db, row.id);
  const cardObj = characterCards.roleToCard(row, mediaExt);
  if (String(req.query.format || '').toLowerCase() === 'charx') {
    const { buildCharxBuffer } = require('../services/card-import');
    const exprs = roleMedia.listRoleExpressions(db, row.id) || [];
    let avatarBuf = null;
    try {
      if (row.avatar && row.avatar.indexOf('/uploads/') === 0) {
        const fsMod = require('fs');
        const pathMod = require('path');
        const pubDir = pathMod.join(__dirname, '../../../../public');
        const fullP = pathMod.resolve(pubDir, '.' + row.avatar);
        if (fullP.startsWith(pubDir + pathMod.sep) && fsMod.existsSync(fullP)) avatarBuf = fsMod.readFileSync(fullP);
      }
    } catch (e) { avatarBuf = null; }
    const zipBuf = buildCharxBuffer(cardObj, avatarBuf, exprs);
    const charxName = (row.name || 'character').replace(/[\\/:*?"<>|]/g, '_') + '.charx';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', "attachment; filename=\"card.charx\"; filename*=UTF-8''" + encodeURIComponent(charxName));
    return res.send(zipBuf);
  }
  const filename = (row.name || 'character').replace(/[\\/:*?"<>|]/g, '_') + '.json';
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', "attachment; filename=\"card.json\"; filename*=UTF-8''" + encodeURIComponent(filename));
  res.send(JSON.stringify(cardObj, null, 2));
});

// 角色卡详情（本人卡或官方卡；含设定全文、备选开场白、世界书与媒体扩展）
router.get('/ai-chat/api/roles/:id(\\d+)', isAuthenticated, hasFrontendPermission('aichat.use'), (req, res) => {
  const db = req.db;
  const row = visibleRole(db, parseInt(req.params.id, 10), req.session.user.id);
  if (!row) return res.status(404).json({ error: '角色不存在' });
  const view = characterCards.chatRoleView(row, { canExport: canExportRoleCards(req, res) });
  view.media_ext = roleMedia.getRoleMediaExt(db, row.id);
  res.json({ success: true, data: view });
});

// 删除用户自建角色（官方角色不可删；同时清理引用该角色的会话）
router.post('/ai-chat/api/roles/delete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatRoleLimiter, (req, res) => {
  const db = req.db;
  const role = queryOne(db, 'SELECT * FROM ai_roles WHERE id = ?', [parseInt(req.body.id, 10)]);
  if (!role || role.user_id !== req.session.user.id) return res.status(404).json({ error: '角色不存在' });
  db.run('UPDATE ai_conversations SET role_id = NULL WHERE role_id = ? AND user_id = ?', [role.id, req.session.user.id]);
  db.run('DELETE FROM ai_role_blocks WHERE role_id = ?', [role.id]);
  db.run('DELETE FROM ai_roles WHERE id = ?', [role.id]);
  saveDatabase();
  res.json({ success: true });
});

// 从外部 URL 获取角色卡数据（best-effort 抓取 Next.js / 静态 JSON 页面）
router.post('/ai-chat/api/roles/fetch-url', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatRoleLimiter, async (req, res) => {
  const url = String(req.body.url || '').trim();
  if (!url) return res.status(400).json({ error: '请提供角色卡页面 URL' });
  if (!/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'URL 格式不正确' });

  try {
    // 安全抓取：禁内网/元数据地址、限重定向、限响应体积（防 SSRF 与内存耗尽）
    const { safeFetchBuffer } = require('../../../core/utils/safe-fetch');
    const { buffer: buf, contentType: ct } = await safeFetchBuffer(url, { maxBytes: 2 * 1024 * 1024, maxRedirects: 3, timeoutMs: 15000 });

    let body;
    let encoding = 'utf-8';
    const charsetMatch = ct.toLowerCase().match(/charset=([^\s;]+)/);
    if (charsetMatch) {
      const detected = charsetMatch[1].replace(/['"]/g, '').toLowerCase();
      if (detected === 'gbk' || detected === 'gb2312' || detected === 'gb18030') encoding = 'gbk';
      else if (detected === 'latin1' || detected === 'iso-8859-1') encoding = 'latin1';
    }
    if (encoding !== 'utf-8') {
      try {
        const iconv = require('iconv-lite');
        body = iconv.decode(buf, encoding);
      } catch (e) { body = buf.toString('utf-8'); }
    } else {
      const raw = buf.toString('utf-8');
      const metaCharset = raw.match(/<meta[^>]+charset=["']?([^"'\s;>]+)/i);
      if (metaCharset) {
        const mc = metaCharset[1].toLowerCase();
        if (mc === 'gbk' || mc === 'gb2312' || mc === 'gb18030') {
          try { const iconv = require('iconv-lite'); body = iconv.decode(buf, 'gbk'); } catch (e) { body = raw; }
        }
      }
      if (body === undefined) body = raw;
    }

    let charData = null;

    // 1. Next.js __NEXT_DATA__
    const nextDataMatch = body.match(/<script\s+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
    if (nextDataMatch) {
      try {
        const nextData = JSON.parse(nextDataMatch[1]);
        const props = nextData && nextData.props && nextData.props.pageProps;
        if (props) {
          charData = props.character || props.char || props.data || props.characterData || null;
        }
      } catch (e) { /* JSON parse failed */ }
    }

    // 2. Embedded JSON script
    if (!charData) {
      const jsonScriptMatch = body.match(/<script\s+type="application\/json"[^>]*>([\s\S]*?)<\/script>/i);
      if (jsonScriptMatch) {
        try {
          const jsonData = JSON.parse(jsonScriptMatch[1]);
          charData = jsonData.character || jsonData.char || jsonData.data || jsonData;
        } catch (e) { /* ignore */ }
      }
    }

    // 3. Meta tags
    if (!charData) {
      const metaName = body.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i);
      const metaDesc = body.match(/<meta\s+property="og:description"\s+content="([^"]+)"/i);
      if (metaName || metaDesc) {
        charData = { name: metaName ? metaName[1] : '', description: metaDesc ? metaDesc[1] : '' };
      }
    }

    // 4. HTML title / h1
    if (!charData) {
      const titleMatch = body.match(/<title>([^<]+)<\/title>/i);
      const h1Match = body.match(/<h1[^>]*>([^<]+)<\/h1>/i);
      if (titleMatch || h1Match) {
        charData = { name: h1Match ? h1Match[1].trim() : (titleMatch ? titleMatch[1].trim() : ''), description: '' };
      }
    }

    if (!charData || !charData.name) {
      return res.json({
        success: false,
        error: '无法从该页面提取角色数据。建议手动下载 JSON 文件后通过「导入」功能添加。',
        hint: '该网站可能使用客户端渲染，无法直接抓取。'
      });
    }

    const result = {
      name: String(charData.name || '').trim().slice(0, 50),
      description: String(charData.description || charData.summary || '').trim().slice(0, 200),
      system_prompt: String(charData.system_prompt || charData.system || charData.personality || '').trim().slice(0, 4000),
      greeting: String(charData.first_mes || charData.greeting || charData.first_message || '').trim().slice(0, 1000),
      personality: String(charData.personality || '').trim().slice(0, 2000),
      scenario: String(charData.scenario || '').trim().slice(0, 2000),
      examples: String(charData.mes_example || charData.examples || charData.mesExample || '').trim().slice(0, 4000)
    };

    res.json({ success: true, data: result });
  } catch (err) {
    res.json({ success: false, error: '抓取失败：' + (err.message || '网络错误') });
  }
});

// 保存用户自建模型（id 存在则更新，否则新建；仅本人；我的模型优先于站长全局模型）
router.post('/ai-chat/api/models', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatModelLimiter, async (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const id = parseInt(req.body.id, 10) || 0;
  const name = String(req.body.name || '').trim().slice(0, 100);
  const modelKey = String(req.body.model_key || '').trim().slice(0, 100);
  const provider = String(req.body.provider || 'openai').trim().slice(0, 50);
  const apiEndpoint = String(req.body.api_endpoint || '').trim().slice(0, 300);
  const apiKey = String(req.body.api_key || '').trim();
  const maxTokens = Math.min(Math.max(parseInt(req.body.max_tokens, 10) || 4096, 256), 131072);
  const temperature = Math.min(Math.max(parseFloat(req.body.temperature) || 0.7, 0), 2);
  const isDefault = req.body.is_default === true || req.body.is_default === 1 || req.body.is_default === '1' ? 1 : 0;
  if (!name || !modelKey) return res.status(400).json({ error: '名称和模型标识不能为空' });
  if (apiEndpoint) {
    try {
      await validateProviderEndpoint(apiEndpoint);
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message || 'API 端点不合法' });
    }
  }
  if (apiKey.length > 300) return res.status(400).json({ error: 'API Key 超出长度限制' });
  if (apiKey.indexOf('ENC:') === 0) return res.status(400).json({ error: 'API Key 格式不正确' });

  const { encrypt } = require('../../../core/infra/crypto-secure');
  const encKey = apiKey ? encrypt(apiKey) : '';

  let savedModelId = id;
  if (id) {
    const row = queryOne(db, 'SELECT id FROM ai_models WHERE id = ? AND user_id = ?', [id, user.id]);
    if (!row) return res.status(404).json({ error: '模型不存在' });
    db.run('UPDATE ai_models SET name = ?, model_key = ?, provider = ?, api_endpoint = ?, max_tokens = ?, temperature = ?, is_default = ? WHERE id = ?',
      [name, modelKey, provider, apiEndpoint, maxTokens, temperature, isDefault, id]);
    if (encKey) db.run('UPDATE ai_models SET api_key = ? WHERE id = ?', [encKey, id]);
  } else {
    db.run('INSERT INTO ai_models (name, model_key, provider, api_endpoint, api_key, is_enabled, is_default, user_id) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
      [name, modelKey, provider, apiEndpoint, encKey, isDefault, user.id]);
    const ins = queryOne(db, 'SELECT id FROM ai_models WHERE id = last_insert_rowid()');
    savedModelId = ins ? ins.id : 0;
  }
  if (savedModelId && (req.body.context_window !== undefined || req.body.max_output_tokens !== undefined ||
      req.body.supports_reasoning !== undefined || req.body.supports_system_in_chat !== undefined ||
      req.body.default_reasoning_effort !== undefined)) {
    contextProfileSvc.saveModelProfile(db, savedModelId, req.body);
  }
  // 设为默认时，同用户其他模型取消默认
  if (isDefault) {
    db.run('UPDATE ai_models SET is_default = 0 WHERE user_id = ? AND model_key != ?', [user.id, modelKey]);
  }
  saveDatabase();
  res.json({ success: true, data: { id: savedModelId } });
});

// 删除用户自建模型
router.post('/ai-chat/api/models/delete', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatModelLimiter, (req, res) => {
  const db = req.db;
  const row = queryOne(db, 'SELECT id FROM ai_models WHERE id = ? AND user_id = ?', [parseInt(req.body.id, 10), req.session.user.id]);
  if (!row) return res.status(404).json({ error: '模型不存在' });
  db.run('DELETE FROM ai_models WHERE id = ?', [row.id]);
  saveDatabase();
  res.json({ success: true });
});

// 自动获取模型列表（OpenAI 兼容 /models）：按用户填写的端点+Key 实时拉取
router.post('/ai-chat/api/models/fetch', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatModelLimiter, async (req, res) => {
  const db = req.db;
  const user = req.session.user;
  let endpoint = String(req.body.api_endpoint || '').trim().slice(0, 300);
  let apiKey = String(req.body.api_key || '').trim();
  const id = parseInt(req.body.id, 10) || 0;
  // 编辑已有模型时 Key 留空 → 使用已加密存储的 Key
  if (!apiKey && id) {
    const row = queryOne(db, 'SELECT api_endpoint, api_key FROM ai_models WHERE id = ? AND user_id = ?', [id, user.id]);
    if (row) {
      if (!endpoint) endpoint = row.api_endpoint || '';
      const { decrypt } = require('../../../core/infra/crypto-secure');
      apiKey = decrypt(row.api_key || '') || '';
    }
  }
  try {
    const list = await fetchModelList(endpoint, apiKey);
    res.json({ success: true, data: list });
  } catch (err) {
    const { normalizeError } = require('../services/utils');
    res.status(400).json({ error: normalizeError(err) });
  }
});

// 测试用户自建模型连通性（短文本非流式）
router.post('/ai-chat/api/models/test', isAuthenticated, hasFrontendPermission('aichat.use'), csrfCheck, aiChatModelLimiter, async (req, res) => {
  const db = req.db;
  const row = queryOne(db, 'SELECT * FROM ai_models WHERE id = ? AND user_id = ?', [parseInt(req.body.id, 10), req.session.user.id]);
  if (!row) return res.status(404).json({ error: '模型不存在' });
  const { callChatCompletion } = require('../services/provider');
  const { decrypt } = require('../../../core/infra/crypto-secure');
  const started = Date.now();
  try {
    const { content } = await callChatCompletion({
      name: row.name, provider: row.provider, model_key: row.model_key,
      api_endpoint: row.api_endpoint, api_key: decrypt(row.api_key || '') || null,
      max_tokens: Math.min(parseInt(row.max_tokens, 10) || 4096, 256),
      temperature: 0.3
    }, [{ role: 'user', content: '你好，请回复"连接成功"四个字' }], { stream: false, timeout: 30000 });
    res.json({ success: true, data: { reply: String(content || '').slice(0, 200), latencyMs: Date.now() - started } });
  } catch (err) {
    const { normalizeError } = require('../services/utils');
    res.status(400).json({ error: normalizeError(err) });
  }
});


module.exports = router;
