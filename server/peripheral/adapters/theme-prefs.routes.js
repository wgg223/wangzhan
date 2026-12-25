/**
 * 用户主题偏好云端同步 API
 *   GET    /api/theme-prefs —— 获取当前站点默认主题 + （若已登录）个人主题偏好、方案槽位、自定义 CSS、后台导航偏好
 *   PUT    /api/theme-prefs —— 保存登录用户个人主题/方案/自定义 CSS/后台导航偏好（遵循后台开关与 CSS 清洗）
 *   DELETE /api/theme-prefs —— 一键重置个人外观为站点默认（保留后台菜单收藏）
 */

const express = require('express');
const router = express.Router();
const { getSettings } = require('../../core/utils/settings');
const { doubleSubmitCookie } = require('../../core/security/security');
const {
  getSiteThemeData,
  getUserThemePrefs,
  saveUserThemePrefs,
  resetUserThemePrefs,
  ACCENT_PALETTE
} = require('../../core/utils/site-theme');

// GET - 读取站点默认主题与当前用户偏好
router.get('/', (req, res) => {
  const settings = getSettings(req.db);
  const { siteTheme } = getSiteThemeData(settings);
  const user = req.session && req.session.user;
  const userPrefs = user ? getUserThemePrefs(req.db, user.id) : null;

  res.json({
    success: true,
    site: siteTheme,
    palette: ACCENT_PALETTE,
    loggedIn: Boolean(user),
    user: userPrefs
  });
});

// PUT - 保存登录用户主题偏好（CSRF 双提交保护）
router.put('/', doubleSubmitCookie, (req, res) => {
  const user = req.session && req.session.user;
  if (!user) {
    return res.status(401).json({ success: false, error: '请先登录后再同步云端主题偏好' });
  }

  const settings = getSettings(req.db);
  const { siteTheme } = getSiteThemeData(settings);
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const payload = {};

  if (body.theme !== undefined) {
    if (!siteTheme.allowUserCustomize) {
      return res.status(403).json({ success: false, error: '管理员已关闭用户自定义外观功能' });
    }
    payload.theme = body.theme;
    if (body.replaceTheme === true) payload.replaceTheme = true;
  }

  if (body.presets !== undefined) {
    if (!siteTheme.allowUserCustomize) {
      return res.status(403).json({ success: false, error: '管理员已关闭用户自定义外观功能' });
    }
    payload.presets = body.presets;
  }

  if (body.customCss !== undefined) {
    if (!siteTheme.allowUserCustomize || !siteTheme.allowUserCustomCss) {
      return res.status(403).json({ success: false, error: '管理员已关闭个人自定义 CSS 功能' });
    }
    payload.customCss = body.customCss;
  }

  if (body.adminNav !== undefined) {
    payload.adminNav = body.adminNav;
  }

  try {
    const saved = saveUserThemePrefs(req.db, user.id, payload);
    return res.json({ success: true, user: saved });
  } catch (err) {
    return res.status(500).json({ success: false, error: '保存主题偏好失败: ' + err.message });
  }
});

// DELETE - 重置用户个人外观为站点默认
router.delete('/', doubleSubmitCookie, (req, res) => {
  const user = req.session && req.session.user;
  if (!user) {
    return res.status(401).json({ success: false, error: '请先登录' });
  }

  try {
    const saved = resetUserThemePrefs(req.db, user.id);
    return res.json({ success: true, user: saved });
  } catch (err) {
    return res.status(500).json({ success: false, error: '重置主题偏好失败: ' + err.message });
  }
});

module.exports = router;
