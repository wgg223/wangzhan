/**
 * AI 图片生成路由模块
 * 覆盖：
 *   - AI 生图页面渲染；
 *   - 用户自填服务商 Key 管理（保存/删除/自动验证）；
 *   - 提示词优化；
 *   - 图片生成（异步任务 + 轮询 + 取消）；
 *   - 生成历史查询；
 *   - 生成结果分享到图片分享模块。
 * 从 frontend.js 拆分而出，保持原有代码风格与注释规范。
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const router = express.Router();
const { queryAll, queryOne, saveDatabase } = require('../../core/db/database');
const { isAuthenticated, hasFrontendPermission, isAdminRole, hasPermKey } = require('../../core/security/auth');
const { doubleSubmitCookie } = require('../../core/security/security');
const { logActivity } = require('../../core/infra/activity');
const { getSettings, getImageConfigs } = require('../../core/utils/settings');
const { createRateLimiter } = require('../../core/security/rate-limiter');
const { countDailyUsage, checkImageTaskQuota, getUserProviderKeys, getProviderConfig, saveUserProviderKey, deleteUserProviderKey, verifyProviderKey, syncProviderModels, startImageTask, getImageTask, cancelImageTask, getDefaultImageProviderKey, isKeylessProvider, fetchProviderBalance } = require('./services');
const { saveReferenceImage, normalizeError, MAX_IMAGE_SIZE } = require('./services/utils');
const { SIZE_GROUPS, SIZE_PRESETS, RATIOS, QUALITY_TIERS, ratioQualityMatrix } = require('./services/sizes');
const { getUserImageUiPrefs, saveUserImageUiPrefs, resolveWorkspaceRedirect, resolveSafeLocalUploadPath } = require('./services/ui-prefs');
const { enhancePrompt } = require('./prompt-enhance.service');
const { validateMagicBytes } = require('../../core/utils/file-validator');
const { cachedQuery } = require('../../core/utils/common');

const PUBLIC_ROOT = path.join(__dirname, '../../..', 'public');

// ============ AI 图片生成 ============

// 参考图上传（内存存储，最高 100MB，仅图片格式；落盘前再做魔数校验）
const refUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_SIZE },
  fileFilter: (req, file, cb) => {
    if (['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      return cb(null, true);
    }
    cb(new Error('参考图仅支持 JPG/PNG/WebP 格式'));
  }
});

// 生成接口限流：每用户 1 分钟 6 次
const aiImageLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 6,
  keyGenerator: (req) => `aiimg:${req.session.user.id}`,
  message: '生成过于频繁，请稍后再试'
});

// AI 生图页面
router.get('/ai-image', isAuthenticated, hasFrontendPermission('imagegen.use'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const uiPrefs = getUserImageUiPrefs(db, user.id);
  const redirectTarget = resolveWorkspaceRedirect(uiPrefs, 'standard', req.query);
  if (redirectTarget) return res.redirect(302, redirectTarget);

  const settings = getSettings(db);

  const userKeys = getUserProviderKeys(db, user.id);
  const userKeySet = new Set(userKeys);

  // 可生成服务商：站长已启用 或 用户已自填 Key；全部服务商供「添加 Key」弹窗使用
  const allProviderRows = queryAll(db, `SELECT provider_key, name, enabled, default_model, models, api_key_url, supports_negative, supports_n, supports_img2img
    FROM ai_image_providers ORDER BY sort_order ASC, id ASC`);
  const providers = allProviderRows.filter(p => p.enabled || userKeySet.has(p.provider_key));
  const defaultProvider = getDefaultImageProviderKey(db);
  if (defaultProvider) {
    providers.sort((a, b) => Number(b.provider_key === defaultProvider) - Number(a.provider_key === defaultProvider));
  }
  providers.forEach(p => {
    try { p.models = JSON.parse(p.models || '[]'); } catch (e) { p.models = []; }
    p.requires_key = !isKeylessProvider(p.provider_key);
  });
  const allProviders = allProviderRows.map(p => ({
    provider_key: p.provider_key, name: p.name, api_key_url: p.api_key_url || '',
    requires_key: !isKeylessProvider(p.provider_key)
  }));

  const dailyLimit = parseInt(settings.ai_image_daily_limit, 10) || 20;
  const used = countDailyUsage(db, user.id);
  const unlimited = isAdminRole(user);
  const userPerms = res.locals.userPermissions || [];
  // 功能入口按细粒度权限判断（super_admin 全权直通；其余走有效权限键，已过滤过期），
  // 不再以 role === 'admin' 直接放行；匹配规则复用 hasPermKey（精确/通配/manage 全权/.all）
  const canPickPrompt = user.role === 'super_admin' || hasPermKey(userPerms, 'prompts.view');
  const canShare = user.role === 'super_admin' || hasPermKey(userPerms, 'image-share.access');
  const canShareLink = user.role === 'super_admin' || hasPermKey(userPerms, 'image-share.share');

  // 提示词库数据（picker 用；复用 ai_prompts_ 前缀缓存，后台改动自动失效）
  let prompts = [];
  if (canPickPrompt) {
    prompts = cachedQuery('ai_prompts_prompts', db,
      'SELECT id, category_id, title, excerpt FROM prompts WHERE is_active = 1 ORDER BY sort_order ASC, id ASC');
  }

  res.render('frontend/ai-image', {
    user,
    settings,
    providers,
    allProviders,
    dailyLimit,
    used,
    unlimited,
    canPickPrompt,
    canShare,
    canShareLink,
    userKeys,
    prompts,
    sizeGroups: SIZE_GROUPS,
    sizePresets: SIZE_PRESETS,
    ratios: RATIOS,
    qualities: QUALITY_TIERS,
    sizeMatrix: ratioQualityMatrix(),
    uiPrefs
  });
});

// 工作区偏好（默认入口 / 自动跳转 / 首次引导 / 画廊视图）
router.get('/ai-image/api/ui-prefs', isAuthenticated, hasFrontendPermission('imagegen.use'), (req, res) => {
  const uiPrefs = getUserImageUiPrefs(req.db, req.session.user.id);
  res.json({ success: true, data: uiPrefs });
});

router.post('/ai-image/api/ui-prefs', isAuthenticated, hasFrontendPermission('imagegen.use'), doubleSubmitCookie, (req, res) => {
  const body = req.body || {};
  const patch = {};
  if (body.default_workspace !== undefined) patch.default_workspace = String(body.default_workspace).trim();
  if (body.auto_redirect !== undefined) patch.auto_redirect = Boolean(body.auto_redirect);
  if (body.onboarded !== undefined) patch.onboarded = Boolean(body.onboarded);
  if (body.gallery_view !== undefined) patch.gallery_view = String(body.gallery_view).trim();
  const updated = saveUserImageUiPrefs(req.db, req.session.user.id, patch);
  res.json({ success: true, data: updated });
});

// 保存用户自填的服务商 Key（加密存储；用户 Key 优先于后台全局 Key）
router.post('/ai-image/api/keys/save', isAuthenticated, hasFrontendPermission('imagegen.use'), doubleSubmitCookie,
  createRateLimiter({ windowMs: 60 * 1000, max: 20, keyGenerator: r => `aiimgkey:${r.session.user.id}`, message: '操作过于频繁，请稍后再试' }),
  (req, res) => {
    const db = req.db;
    const userId = req.session.user.id;
    const providerKey = (req.body.provider_key || '').trim();
    const apiKey = typeof req.body.api_key === 'string' ? req.body.api_key.trim() : '';

    if (!providerKey) return res.status(400).json({ error: '服务商不能为空' });
    const provider = queryOne(db, 'SELECT provider_key FROM ai_image_providers WHERE provider_key = ?', [providerKey]);
    if (!provider) return res.status(404).json({ error: '服务商不存在' });
    if (isKeylessProvider(providerKey)) return res.status(400).json({ error: '该服务商无需 API Key' });
    if (!apiKey) return res.status(400).json({ error: 'API Key 不能为空' });
    if (apiKey.length > 300) return res.status(400).json({ error: 'API Key 长度超出限制' });
    if (apiKey.indexOf('ENC:') === 0) return res.status(400).json({ error: 'API Key 格式不正确' });

    saveUserProviderKey(db, userId, providerKey, apiKey);
    logActivity(db, {
      user_id: userId,
      username: req.session.user.username,
      action: 'update',
      target_type: 'ai_image_user_key',
      target_title: providerKey,
      detail: `用户保存了自己的 AI 生图服务商 Key：${providerKey}`,
      ip: req.ip
    });

    // 自动验证 Key 有效性并尝试获取模型（异步；整体 25s 兜底，避免服务商网络慢导致请求挂起）
    // 余额与验证并行查询：余额是附加信息，查不到只影响提示，不影响保存结果。
    const balancePromise = fetchProviderBalance(db, providerKey, userId, 6000)
      .catch(() => ({ ok: false, error: '余额查询失败' }));
    let verifyTimer = null;
    const verifyPromise = verifyProviderKey(db, providerKey, apiKey);
    const verifyTimeout = new Promise(resolve => {
      verifyTimer = setTimeout(() => resolve({ ok: true, verified: false, error: '验证超时（服务商响应慢），Key 已保存' }), 25000);
    });
    Promise.race([verifyPromise, verifyTimeout]).then(async verifyResult => {
      if (verifyTimer) clearTimeout(verifyTimer);
      let syncedModels = [];
      let syncedDefaultModel = '';
      if (verifyResult.verified && verifyResult.models && verifyResult.models.length) {
        // 以当前 Key 实际可获取的模型同步；MomoAPI 不混入公开价格目录中的失效模型。
        const row = queryOne(db, 'SELECT models, default_model FROM ai_image_providers WHERE provider_key = ?', [providerKey]);
        if (row) {
          let current = [];
          try { current = JSON.parse(row.models || '[]'); } catch (e) { current = []; }
          const synced = syncProviderModels(providerKey, current, verifyResult.models, row.default_model || '');
          syncedModels = synced.models;
          syncedDefaultModel = synced.defaultModel;
          const modelsChanged = JSON.stringify(current) !== JSON.stringify(syncedModels);
          const defaultChanged = (row.default_model || '') !== syncedDefaultModel;
          if (modelsChanged || defaultChanged) {
            db.run('UPDATE ai_image_providers SET models = ?, default_model = ? WHERE provider_key = ?',
              [JSON.stringify(syncedModels), syncedDefaultModel, providerKey]);
            saveDatabase();
          }
        }
      }
      // 余额是附加信息：查不到不影响 Key 保存，仅在页面上显示为“暂无余额信息”。
      let balance = null;
      let balanceError = '';
      const balanceResult = await balancePromise;
      if (balanceResult.ok) balance = balanceResult.balance;
      else balanceError = balanceResult.error || '';
      if (!res.headersSent) {
        if (verifyResult.verified) {
          res.json({
            success: true,
            message: 'API Key 已保存并验证通过',
            verified: true,
            models: syncedModels,
            default_model: syncedDefaultModel,
            verifyError: '',
            balance,
            balanceError
          });
        } else {
          res.json({
            success: true,
            message: 'API Key 已保存',
            verified: false,
            models: [],
            verifyError: verifyResult.error || '该平台暂不支持自动验证',
            balance,
            balanceError
          });
        }
      }
    }).catch(() => {
      if (!res.headersSent) {
        res.json({ success: true, message: 'API Key 已保存', verified: false, models: [], verifyError: '验证失败' });
      }
    });
  });

// 删除用户自填的服务商 Key
router.post('/ai-image/api/keys/delete', isAuthenticated, hasFrontendPermission('imagegen.use'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const providerKey = (req.body.provider_key || '').trim();
  if (!providerKey) return res.status(400).json({ error: '服务商不能为空' });
  deleteUserProviderKey(db, userId, providerKey);
  logActivity(db, {
    user_id: userId,
    username: req.session.user.username,
    action: 'delete',
    target_type: 'ai_image_user_key',
    target_title: providerKey,
    detail: `用户删除了自己的 AI 生图服务商 Key：${providerKey}`,
    ip: req.ip
  });
  res.json({ success: true, message: 'API Key 已清除' });
});

// 提示词优化（免费 Pollinations 接口或后台配置的自建 LLM）
router.post('/ai-image/api/enhance-prompt', isAuthenticated, hasFrontendPermission('imagegen.use'), doubleSubmitCookie,
  createRateLimiter({ windowMs: 60 * 1000, max: 10, keyGenerator: r => `aiimg-enh:${r.session.user.id}`, message: '操作过于频繁，请稍后再试' }),
  async (req, res) => {
    const db = req.db;
    const prompt = (req.body.prompt || '').trim();
    if (!prompt) return res.status(400).json({ error: '请输入要优化的内容' });
    if (prompt.length > 500) return res.status(400).json({ error: '描述不能超过 500 字' });

    try {
      const { enhanced, source } = await enhancePrompt(db, prompt);
      res.json({ success: true, enhanced, source });
    } catch (err) {
      res.status(502).json({ error: normalizeError(err) });
    }
  });

// 生成图片（异步任务：立即返回 taskId，前端轮询状态，支持取消）
router.post('/ai-image/api/generate', isAuthenticated, hasFrontendPermission('imagegen.use'), doubleSubmitCookie, aiImageLimiter, (req, res) => {
  refUpload.single('reference_image')(req, res, async (uploadErr) => {
    if (uploadErr) {
      const msg = uploadErr.code === 'LIMIT_FILE_SIZE'
        ? `参考图不能超过 ${MAX_IMAGE_SIZE / 1024 / 1024}MB`
        : (uploadErr.message || '参考图上传失败');
      return res.status(400).json({ error: msg });
    }
    const db = req.db;
    const user = req.session.user;

    const prompt = (req.body.prompt || '').trim();
    const negativePrompt = (req.body.negative_prompt || '').trim();
    const size = (req.body.size || '1024x1024').trim();
    const providerKey = (req.body.provider || '').trim();
    const model = typeof req.body.model === 'string' ? req.body.model.trim().slice(0, 300) : '';
    const mode = (req.body.mode || 't2i').trim();
    const rawN = parseInt(req.body.n, 10) || 1;
    const rawSeed = req.body.seed === '' || req.body.seed === undefined ? 0 : parseInt(req.body.seed, 10);
    const style = (req.body.style || '').trim();

    if (!prompt) return res.status(400).json({ error: '提示词不能为空' });
    if (prompt.length > 1000) return res.status(400).json({ error: '提示词不能超过 1000 字' });
    if (negativePrompt.length > 500) return res.status(400).json({ error: '负向提示词不能超过 500 字' });
    if (!/^\d{1,4}[x*]\d{1,4}$/.test(size)) return res.status(400).json({ error: '图片尺寸格式不正确' });
    if (mode !== 't2i' && mode !== 'i2i') return res.status(400).json({ error: '生成模式不正确' });
    if (Number.isNaN(rawSeed) || rawSeed < 0 || rawSeed > 4294967295) {
      return res.status(400).json({ error: '种子数超出范围（0-4294967295）' });
    }

    // 服务商可用性：已启用 或 用户已自填 Key（用户用自己的 Key 不受启用开关限制）
    const provider = queryOne(db, 'SELECT * FROM ai_image_providers WHERE provider_key = ?', [providerKey]);
    if (!provider) return res.status(400).json({ error: '所选服务商不存在' });
    const userKeyList = getUserProviderKeys(db, user.id);
    if (!provider.enabled && userKeyList.indexOf(providerKey) === -1) {
      return res.status(400).json({ error: '所选服务商未启用，请选择其他服务商' });
    }
    const providerConfig = getProviderConfig(db, providerKey, user.id);
    if (!isKeylessProvider(providerKey) && (!providerConfig || !providerConfig.api_key)) {
      return res.status(400).json({
        error: `所选服务商「${provider.name || providerKey}」未配置 API Key：请填写「我的 API Key」，或由管理员配置全局 Key`
      });
    }
    const n = provider.supports_n ? Math.min(Math.max(rawN, 1), 4) : 1;

    // 图生图模式校验：服务商需支持且必须上传参考图或指定站内已有图片 URL
    const referenceUrlRaw = typeof req.body.reference_url === 'string' ? req.body.reference_url.trim() : '';
    let resolvedLocalRef = null;
    if (mode === 'i2i') {
      if (!provider.supports_img2img) {
        return res.status(400).json({ error: '所选服务商不支持图生图，请切换服务商或回到文生图模式' });
      }
      if (!req.file && !referenceUrlRaw) {
        return res.status(400).json({ error: '图生图模式请先上传参考图' });
      }
      if (!req.file && referenceUrlRaw) {
        resolvedLocalRef = resolveSafeLocalUploadPath(PUBLIC_ROOT, referenceUrlRaw);
        if (!resolvedLocalRef.ok) {
          return res.status(400).json({ error: resolvedLocalRef.error || '参考图路径无效' });
        }
      }
    }

    // 每日限额（管理员不限；成功+失败均计次）。这里做提前提示，startImageTask 还会原子复查并预留额度。
    const quota = checkImageTaskQuota(db, {
      userId: user.id,
      n,
      referenceImagePath: mode === 'i2i'
    });
    if (!quota.ok) {
      return res.status(429).json({ error: `今日生成次数已达上限（${quota.limit} 次），明天再来吧` });
    }

    // 参考图（图生图）
    let referenceImagePath = null;
    let referenceImageWebPath = '';
    if (req.file) {
      if (!validateMagicBytes(req.file.buffer, req.file.mimetype)) {
        return res.status(400).json({ error: '参考图文件校验失败，请更换图片' });
      }
      referenceImageWebPath = saveReferenceImage(req.file.buffer);
      referenceImagePath = path.join(PUBLIC_ROOT, referenceImageWebPath);
    } else if (resolvedLocalRef && resolvedLocalRef.ok) {
      // 校验站内图魔数，并将副本写入参考图目录或直接读取有效绝对路径
      try {
        const buf = fs.readFileSync(resolvedLocalRef.absPath);
        if (!buf.length || buf.length > MAX_IMAGE_SIZE) {
          return res.status(400).json({ error: '参考图大小超出限制' });
        }
        referenceImageWebPath = resolvedLocalRef.relUrl;
        referenceImagePath = resolvedLocalRef.absPath;
      } catch (e) {
        return res.status(400).json({ error: '读取参考图失败，请重新上传' });
      }
    }

    try {
      // 后台异步执行，立即返回任务 ID；结果通过 /ai-image/api/status 轮询获取
      const taskId = startImageTask(db, {
        userId: user.id,
        providerKey,
        model,
        prompt,
        negativePrompt,
        size,
        n,
        seed: rawSeed || 0,
        style,
        referenceImagePath,
        referenceImageWebPath
      });
      return res.json({ success: true, taskId });
    } catch (err) {
      if (req.file && referenceImagePath) {
        try { if (fs.existsSync(referenceImagePath)) fs.unlinkSync(referenceImagePath); } catch (e) { /* ignore */ }
      }
      const status = err && err.status === 429 ? 429 : 500;
      return res.status(status).json({ error: '生成服务异常：' + (err.message || '未知错误') });
    }
  });
});

// 生成任务状态（轮询）
router.get('/ai-image/api/status', isAuthenticated, hasFrontendPermission('imagegen.use'), (req, res) => {
  const task = getImageTask(String(req.query.task || ''));
  if (!task || task.userId !== req.session.user.id) {
    return res.status(404).json({ success: false, error: '任务不存在或已过期' });
  }
  res.json({
    success: true,
    data: {
      status: task.status,
      message: task.message || '',
      elapsedMs: Date.now() - task.createdAt,
      result: task.result || null
    }
  });
});

// 取消生成任务（尽力调用服务商取消接口，避免远程资源浪费）
router.post('/ai-image/api/cancel', isAuthenticated, hasFrontendPermission('imagegen.use'), doubleSubmitCookie, (req, res) => {
  const r = cancelImageTask(String((req.body && req.body.task) || ''), req.session.user.id);
  if (!r.ok) return res.status(400).json({ success: false, error: r.error });
  res.json({ success: true, message: r.message });
});

// 生成历史（分页 + 搜索 / 状态 / 服务商 / 收藏筛选）
router.get('/ai-image/api/history', isAuthenticated, hasFrontendPermission('imagegen.use'), (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const rawSize = parseInt(req.query.limit || req.query.pageSize, 10) || 12;
  const pageSize = Math.min(Math.max(rawSize, 1), 48);
  const offset = (page - 1) * pageSize;

  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
  const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const provider = typeof req.query.provider === 'string' ? req.query.provider.trim().slice(0, 80) : '';
  const favoriteOnly = String(req.query.favorite || '') === '1';

  const where = ['r.user_id = ?'];
  const params = [userId];
  if (q) {
    where.push('(r.prompt LIKE ? OR r.model LIKE ?)');
    params.push(`%${q}%`, `%${q}%`);
  }
  if (status && ['success', 'failed', 'cancelled'].includes(status)) {
    where.push('r.status = ?');
    params.push(status);
  }
  if (provider) {
    where.push('r.provider = ?');
    params.push(provider);
  }
  if (favoriteOnly) {
    where.push('COALESCE(f.favorite, 0) = 1');
  }
  const whereSql = where.join(' AND ');
  const joinSql = 'LEFT JOIN ai_image_record_flags f ON f.record_id = r.id AND f.user_id = r.user_id';

  const totalRows = queryAll(db,
    `SELECT COUNT(*) AS cnt FROM ai_image_records r ${joinSql} WHERE ${whereSql}`,
    params);
  const total = (totalRows && totalRows[0] && totalRows[0].cnt) || 0;
  const rows = queryAll(db,
    `SELECT r.id, r.prompt, r.provider, r.model, r.size, r.seed, r.style, r.reference_image,
            r.status, r.image_path, r.error, r.shared, r.created_at,
            COALESCE(f.favorite, 0) AS favorite
     FROM ai_image_records r ${joinSql}
     WHERE ${whereSql}
     ORDER BY r.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]);
  const records = rows.map(r => ({
    ...r,
    favorite: Boolean(r.favorite)
  }));
  res.json({ success: true, data: { records, total, page, pageSize } });
});

// 单条生成记录详情（供创作画布 ?import=<id> 载入）
router.get('/ai-image/api/records/:id', isAuthenticated, hasFrontendPermission('imagegen.use'), (req, res) => {
  const db = req.db;
  const user = req.session.user;
  const id = parseInt(req.params.id, 10);
  if (!id || id < 1) return res.status(400).json({ success: false, error: '记录 ID 不合法' });

  const row = queryOne(db,
    `SELECT r.id, r.user_id, r.prompt, r.provider, r.model, r.size, r.seed, r.style,
            r.reference_image, r.status, r.image_path, r.error, r.shared, r.created_at,
            COALESCE(f.favorite, 0) AS favorite
     FROM ai_image_records r
     LEFT JOIN ai_image_record_flags f ON f.record_id = r.id AND f.user_id = ?
     WHERE r.id = ?`,
    [user.id, id]);
  if (!row) return res.status(404).json({ success: false, error: '记录不存在' });
  if (row.user_id !== user.id && !isAdminRole(user)) {
    return res.status(403).json({ success: false, error: '无权访问该生成记录' });
  }
  res.json({
    success: true,
    data: {
      id: row.id,
      prompt: row.prompt,
      provider: row.provider,
      model: row.model,
      size: row.size,
      seed: row.seed,
      style: row.style,
      reference_image: row.reference_image,
      status: row.status,
      image_path: row.image_path,
      error: row.error,
      shared: row.shared,
      created_at: row.created_at,
      favorite: Boolean(row.favorite)
    }
  });
});

// 收藏 / 取消收藏历史记录
router.post('/ai-image/api/history/favorite', isAuthenticated, hasFrontendPermission('imagegen.use'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const id = parseInt(req.body && req.body.id, 10);
  const favorite = Boolean(req.body && req.body.favorite);
  if (!id || id < 1) return res.status(400).json({ success: false, error: '记录 ID 不合法' });

  const record = queryOne(db, 'SELECT id FROM ai_image_records WHERE id = ? AND user_id = ?', [id, userId]);
  if (!record) return res.status(404).json({ success: false, error: '记录不存在' });

  db.run(
    `INSERT INTO ai_image_record_flags (user_id, record_id, favorite, updated_at)
     VALUES (?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id, record_id) DO UPDATE SET
       favorite = excluded.favorite,
       updated_at = CURRENT_TIMESTAMP`,
    [userId, id, favorite ? 1 : 0]
  );
  saveDatabase();
  res.json({ success: true, data: { id, favorite } });
});

// 删除单条 / 批量删除历史记录（上限 50 条，仅限本人）
router.post('/ai-image/api/history/delete', isAuthenticated, hasFrontendPermission('imagegen.use'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const rawIds = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
  const ids = Array.from(new Set(rawIds.map(v => parseInt(v, 10)).filter(n => n > 0))).slice(0, 50);
  if (!ids.length) return res.status(400).json({ success: false, error: '请先选择要删除的记录' });

  const placeholders = ids.map(() => '?').join(',');
  const owned = queryAll(db,
    `SELECT id FROM ai_image_records WHERE user_id = ? AND id IN (${placeholders})`,
    [userId, ...ids]);
  const ownedIds = owned.map(r => r.id);
  if (!ownedIds.length) return res.status(404).json({ success: false, error: '未找到可删除的记录' });

  const ownedPh = ownedIds.map(() => '?').join(',');
  db.run(`DELETE FROM ai_image_record_flags WHERE user_id = ? AND record_id IN (${ownedPh})`, [userId, ...ownedIds]);
  db.run(`DELETE FROM ai_image_records WHERE user_id = ? AND id IN (${ownedPh})`, [userId, ...ownedIds]);
  saveDatabase();
  res.json({ success: true, deleted: ownedIds.length, ids: ownedIds });
});

// 生图配方模板 CRUD（每用户上限 30 条）
const MAX_USER_PRESETS = 30;

router.get('/ai-image/api/presets', isAuthenticated, hasFrontendPermission('imagegen.use'), (req, res) => {
  const rows = queryAll(req.db,
    `SELECT id, name, prompt, negative_prompt, provider, model, size, style, created_at, updated_at
     FROM ai_user_image_presets WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?`,
    [req.session.user.id, MAX_USER_PRESETS]);
  res.json({ success: true, data: rows });
});

router.post('/ai-image/api/presets', isAuthenticated, hasFrontendPermission('imagegen.use'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const body = req.body || {};
  const id = parseInt(body.id, 10) || 0;
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 40) : '';
  if (!name) return res.status(400).json({ success: false, error: '模板名称不能为空（1-40 字）' });

  const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 1000) : '';
  const negativePrompt = typeof body.negative_prompt === 'string' ? body.negative_prompt.trim().slice(0, 500) : '';
  const provider = typeof body.provider === 'string' ? body.provider.trim().slice(0, 80) : '';
  const model = typeof body.model === 'string' ? body.model.trim().slice(0, 200) : '';
  const size = typeof body.size === 'string' ? body.size.trim().slice(0, 20) : '';
  const style = typeof body.style === 'string' ? body.style.trim().slice(0, 40) : '';

  if (id > 0) {
    const existing = queryOne(db, 'SELECT id FROM ai_user_image_presets WHERE id = ? AND user_id = ?', [id, userId]);
    if (!existing) return res.status(404).json({ success: false, error: '模板不存在' });
    db.run(
      `UPDATE ai_user_image_presets
       SET name = ?, prompt = ?, negative_prompt = ?, provider = ?, model = ?, size = ?, style = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND user_id = ?`,
      [name, prompt, negativePrompt, provider, model, size, style, id, userId]
    );
    saveDatabase();
    const updated = queryOne(db, 'SELECT id, name, prompt, negative_prompt, provider, model, size, style, created_at, updated_at FROM ai_user_image_presets WHERE id = ?', [id]);
    return res.json({ success: true, data: updated });
  }

  const cntRow = queryOne(db, 'SELECT COUNT(*) AS cnt FROM ai_user_image_presets WHERE user_id = ?', [userId]);
  if (cntRow && cntRow.cnt >= MAX_USER_PRESETS) {
    return res.status(400).json({ success: false, error: `最多保存 ${MAX_USER_PRESETS} 个配方模板，请先删除旧模板` });
  }
  db.run(
    `INSERT INTO ai_user_image_presets (user_id, name, prompt, negative_prompt, provider, model, size, style)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [userId, name, prompt, negativePrompt, provider, model, size, style]
  );
  saveDatabase();
  const created = queryOne(db,
    'SELECT id, name, prompt, negative_prompt, provider, model, size, style, created_at, updated_at FROM ai_user_image_presets WHERE user_id = ? ORDER BY id DESC LIMIT 1',
    [userId]);
  res.json({ success: true, data: created });
});

router.post('/ai-image/api/presets/delete', isAuthenticated, hasFrontendPermission('imagegen.use'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const id = parseInt(req.body && req.body.id, 10);
  if (!id || id < 1) return res.status(400).json({ success: false, error: '模板 ID 不合法' });

  const existing = queryOne(db, 'SELECT id FROM ai_user_image_presets WHERE id = ? AND user_id = ?', [id, userId]);
  if (!existing) return res.status(404).json({ success: false, error: '模板不存在' });
  db.run('DELETE FROM ai_user_image_presets WHERE id = ? AND user_id = ?', [id, userId]);
  saveDatabase();
  res.json({ success: true, deleted: id });
});

// 跨模块联动：一键设为 AI 聊天背景（写入既有 ai_user_visual_prefs 表）
router.post('/ai-image/api/set-chat-bg', isAuthenticated, hasFrontendPermission('imagegen.use'), doubleSubmitCookie, (req, res) => {
  const db = req.db;
  const userId = req.session.user.id;
  const imageUrl = typeof (req.body && req.body.image_url) === 'string' ? req.body.image_url.trim() : '';
  const safe = resolveSafeLocalUploadPath(PUBLIC_ROOT, imageUrl);
  if (!safe.ok) return res.status(400).json({ success: false, error: safe.error || '图片路径不合法' });

  db.run(
    `INSERT INTO ai_user_visual_prefs (user_id, bg_mode, bg_url, updated_at)
     VALUES (?, 'custom', ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id) DO UPDATE SET
       bg_mode = 'custom',
       bg_url = excluded.bg_url,
       updated_at = CURRENT_TIMESTAMP`,
    [userId, safe.relUrl]
  );
  saveDatabase();
  res.json({ success: true, bg_mode: 'custom', bg_url: safe.relUrl, message: '已设为 AI 聊天背景' });
});

// 分享到图片分享模块（复用 images 表与审核流程）
router.post('/ai-image/api/share', isAuthenticated, hasFrontendPermission('imagegen.use'),
  hasFrontendPermission('image-share.access'), doubleSubmitCookie, (req, res) => {
    const db = req.db;
    const user = req.session.user;
    const recordId = parseInt(req.body.record_id, 10);
    if (!recordId) return res.status(400).json({ error: '参数错误' });

    const record = queryOne(db, 'SELECT * FROM ai_image_records WHERE id = ? AND user_id = ?', [recordId, user.id]);
    if (!record) return res.status(404).json({ error: '生成记录不存在' });
    if (record.status !== 'success' || !record.image_path) return res.status(400).json({ error: '该记录没有可分享的图片' });
    if (record.shared) return res.status(400).json({ error: '该图片已分享过' });

    // 目标分类：第一个启用的分类，无则自动创建"AI生图"分类
    let cate = queryOne(db, 'SELECT id FROM image_categories WHERE status = 1 ORDER BY sort ASC, id ASC LIMIT 1');
    if (!cate) {
      db.run("INSERT INTO image_categories (name, sort, status) VALUES ('AI生图', 0, 1)");
      cate = queryOne(db, 'SELECT id FROM image_categories WHERE status = 1 ORDER BY sort ASC, id ASC LIMIT 1');
    }
    if (!cate) return res.status(500).json({ error: '图片分享分类初始化失败' });

    const config = getImageConfigs(db);
    let status = config.review_enabled === '1' ? 0 : 1;
    if (status === 0) {
      const userInfo = queryOne(db, 'SELECT image_no_review FROM users WHERE id = ?', [user.id]);
      if (userInfo && userInfo.image_no_review === 1) status = 1;
    }

    const title = record.prompt.slice(0, 50) || 'AI生图';
    db.run('INSERT INTO images (title, description, url, cate_id, user_id, status) VALUES (?, ?, ?, ?, ?, ?)',
      [title, record.prompt.slice(0, 500), record.image_path, cate.id, user.id, status]);
    db.run('UPDATE ai_image_records SET shared = 1 WHERE id = ?', [recordId]);
    saveDatabase();

    logActivity(db, {
      user_id: user.id,
      username: user.username,
      action: 'create',
      target_type: 'image',
      target_title: title,
      detail: `将 AI 生成图片（记录 #${recordId}）分享到图片分享`,
      ip: req.ip
    });

    res.json({ success: true, message: status === 1 ? '已分享到图片分享' : '已提交分享，等待管理员审核' });
  });

module.exports = router;
