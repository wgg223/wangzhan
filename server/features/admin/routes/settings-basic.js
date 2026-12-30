/**
 * 基础设置路由（后台）
 * 能力：
 *   GET  /admin/settings/basic —— 基础设置页（含法规对齐 ICP/公安备案、安全验证与限流策略）
 *   POST /admin/settings/basic —— 保存基础设置，同步双写 icp_beian/icp_number、自动提取公安 14 位编号与跳转链接
 * 安全：upsertSettings 只写白名单键；操作写审计日志；AJAX 与表单双响应支持。
 */

const express = require('express');
const router = express.Router();
const { getSettings, upsertSettings } = require('../../../core/utils/settings');
const { safeLogActivity } = require('../../../core/utils/error-handler');
const { sanitize } = require('../../../core/utils/html-sanitizer');
const {
  PROVINCES,
  DEFAULT_ICP_LINK,
  MPS_QUERY_PREFIX,
  sanitizeHttpUrl,
  extractPoliceCode,
  normalizePoliceBeian,
  resolveBeianInfo
} = require('../../../core/utils/beian');
const { CAPTCHA_TYPES } = require('../../../core/infra/captcha');

// GET - 基础设置页面
router.get('/', (req, res) => {
  const db = req.db;
  const settings = getSettings(db);

  res.render('admin/settings-basic', {
    settings,
    beian: resolveBeianInfo(settings),
    beianProvinces: PROVINCES,
    captchaTypesAll: CAPTCHA_TYPES,
    success: req.query.success === '1',
    user: req.session.user,
    userPermissions: res.locals.userPermissions || []
  });
});

// POST - 保存基础设置
router.post('/', (req, res) => {
  const db = req.db;
  const body = req.body || {};
  const {
    site_name, site_description, site_keywords, site_url,
    logo, site_logo, site_favicon, background_image,
    icp_beian, icp_link, police_beian, police_beian_code, police_beian_link,
    footer_text, footer_html, site_status, close_reason,
    default_user_role, site_language, timezone,
    date_format, posts_per_page, theme,
    rate_limit_mode, rate_limit_pass_minutes
  } = body;

  const icpVal = String(icp_beian !== undefined ? icp_beian : '').trim();
  const icpLinkVal = sanitizeHttpUrl(icp_link, DEFAULT_ICP_LINK);

  const policeVal = normalizePoliceBeian(police_beian !== undefined ? police_beian : '');
  const extractedCode = extractPoliceCode(police_beian_code) || extractPoliceCode(policeVal);
  const policeLinkVal = police_beian_link
    ? sanitizeHttpUrl(police_beian_link, extractedCode ? (MPS_QUERY_PREFIX + extractedCode) : '')
    : (extractedCode ? (MPS_QUERY_PREFIX + extractedCode) : '');

  // 多元化验证码启用类型（支持数组或逗号分隔字符串，空则保留全选）
  let rawCaptchaTypes = [];
  if (Array.isArray(body.captcha_types)) {
    rawCaptchaTypes = body.captcha_types;
  } else if (typeof body.captcha_types === 'string') {
    rawCaptchaTypes = body.captcha_types.split(',');
  }
  const filteredTypes = rawCaptchaTypes
    .map((s) => String(s).trim())
    .filter((t) => CAPTCHA_TYPES.includes(t));
  const captchaTypesVal = (filteredTypes.length > 0 ? filteredTypes : CAPTCHA_TYPES).join(',');

  const parsedMinutes = parseInt(rate_limit_pass_minutes || '5', 10);
  const passMinutesVal = String(
    Number.isFinite(parsedMinutes) ? Math.min(60, Math.max(1, parsedMinutes)) : 5
  );

  // 显式规范复选框布尔值，解决取消勾选时无法保存为 '0' 的问题
  const asBoolFlag = (val) => (val === '1' || val === 'true' || val === true ? '1' : '0');
  const safeDefaultRole = ['user', 'visitor'].includes(default_user_role) ? default_user_role : 'user';

  const basicPatch = {
    site_name,
    site_description,
    site_keywords,
    site_url,
    icp_beian: icpVal,
    icp_number: icpVal,
    icp_link: icpLinkVal,
    police_beian: policeVal,
    police_beian_code: extractedCode,
    police_beian_link: policeLinkVal,
    police_beian_icon: asBoolFlag(body.police_beian_icon),
    footer_text,
    footer_html: sanitize(footer_html),
    site_status,
    close_reason,
    allow_register: asBoolFlag(body.allow_register),
    default_user_role: safeDefaultRole,
    comment_audit: asBoolFlag(body.comment_audit),
    article_audit: asBoolFlag(body.article_audit),
    comment_captcha_enabled: asBoolFlag(body.comment_captcha_enabled),
    rate_limit_mode: rate_limit_mode === 'block' ? 'block' : 'captcha',
    captcha_types: captchaTypesVal,
    rate_limit_pass_minutes: passMinutesVal,
    captcha_behavior_check: asBoolFlag(body.captcha_behavior_check),
    captcha_pow_enabled: asBoolFlag(body.captcha_pow_enabled),
    captcha_honeypot_enabled: asBoolFlag(body.captcha_honeypot_enabled),
    site_language,
    timezone,
    date_format,
    posts_per_page,
    theme
  };
  if (logo !== undefined) basicPatch.logo = logo;
  if (site_logo !== undefined) basicPatch.site_logo = site_logo;
  if (site_favicon !== undefined) basicPatch.site_favicon = site_favicon;
  if (background_image !== undefined) basicPatch.background_image = background_image;

  upsertSettings(db, basicPatch);

  safeLogActivity(db, {
    user_id: req.session.user.id,
    username: req.session.user.username,
    action: 'update_settings',
    target_type: 'settings',
    target_title: '基础设置',
    detail: `用户 ${req.session.user.username} 更新了基础设置、备案信息与安全验证策略`,
    ip: req.ip
  });

  if (req.headers['x-requested-with'] === 'XMLHttpRequest' || String(req.headers.accept || '').includes('application/json')) {
    return res.json({ success: true, message: '基础设置已保存' });
  }
  res.redirect('/admin/settings/basic?success=1');
});

module.exports = router;
