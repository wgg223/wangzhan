/**
 * 外观与主题工坊路由（后台，需 settings.manage 权限）
 *   GET  /admin/settings/appearance —— 左右分栏实时预览工作台（全站默认样式 + Logo/背景 + 访客开关 + 自定义 CSS）
 *   POST /admin/settings/appearance —— 校验并保存 site_theme_config / site_custom_css / logo / background_image
 */

const express = require('express');
const router = express.Router();
const { getSettings, upsertSettings } = require('../../../core/utils/settings');
const { safeLogActivity } = require('../../../core/utils/error-handler');
const {
  ACCENT_PALETTE,
  MAX_SITE_CSS_LEN,
  normalizeSiteTheme,
  sanitizeCustomCss,
  getSiteThemeData
} = require('../../../core/utils/site-theme');

router.get('/', (req, res) => {
  const settings = getSettings(req.db);
  const { siteTheme, siteCustomCss } = getSiteThemeData(settings);

  res.render('admin/settings-appearance', {
    settings,
    siteTheme,
    siteCustomCss,
    accentPalette: ACCENT_PALETTE,
    maxCssLen: MAX_SITE_CSS_LEN,
    success: req.query.success === '1',
    user: req.session.user,
    userPermissions: res.locals.userPermissions || []
  });
});

router.post('/', (req, res) => {
  const db = req.db;
  const body = req.body || {};

  const asBool = (val) => (val === '1' || val === 'true' || val === 'on' || val === true);

  const normalized = normalizeSiteTheme({
    preset: body.preset,
    defaultMode: body.defaultMode,
    accent: body.accent,
    radius: body.radius,
    density: body.density,
    font: body.font,
    fontScale: body.fontScale,
    contentWidth: body.contentWidth,
    navStyle: body.navStyle,
    bgType: body.bgType,
    bgValue: body.bgValue,
    bgOpacity: body.bgOpacity,
    bgBlur: body.bgBlur,
    motion: body.motion,
    adminSidebar: body.adminSidebar,
    allowUserCustomize: asBool(body.allowUserCustomize),
    allowUserCustomCss: asBool(body.allowUserCustomCss)
  });

  const cleanCss = sanitizeCustomCss(body.site_custom_css || '', MAX_SITE_CSS_LEN);

  const patch = {
    site_theme_config: JSON.stringify(normalized),
    site_custom_css: cleanCss
  };
  if (body.logo !== undefined) patch.logo = String(body.logo || '').trim();
  if (body.background_image !== undefined) patch.background_image = String(body.background_image || '').trim();

  upsertSettings(db, patch);

  safeLogActivity(db, {
    user_id: req.session.user.id,
    username: req.session.user.username,
    action: 'update_settings',
    target_type: 'settings',
    target_title: '外观与主题',
    detail: `用户 ${req.session.user.username} 更新了全站默认主题（${normalized.preset} / ${normalized.accent}）与自定义 CSS`,
    ip: req.ip
  });

  if (req.headers['x-requested-with'] === 'XMLHttpRequest' || String(req.headers.accept || '').includes('application/json')) {
    return res.json({
      success: true,
      message: '全站外观设置已保存并立即生效',
      siteTheme: normalized,
      siteCustomCss: cleanCss
    });
  }
  return res.redirect('/admin/settings/appearance?success=1');
});

module.exports = router;
