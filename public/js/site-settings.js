/* =====================================================================
 * 全站外观自定义引擎 & 多语言设置（window.SiteTheme / window.SiteSettings）
 * - 双层架构：管理员全站默认层（settings） + 用户个人层（云端 user_theme_prefs / 游客 localStorage）
 * - 零闪烁首屏应用已由 views/partials/theme-head.ejs 完成；本脚本提供实时更新、抽屉 UI、
 *   云端防抖同步（PUT /api/theme-prefs + CSRF-Token）、跨标签页联动与 JSON 导入导出。
 * ===================================================================== */
(function() {
  'use strict';

  var THEME_KEY = 'site_theme';
  var CUSTOM_KEY = 'site_theme_custom';
  var PRESETS_KEY = 'site_theme_presets';
  var LANG_KEY = 'site_lang';
  var FONT_KEY = 'site_font';

  var ACCENT_PALETTE = [
    { hex: '#2563eb', name: '科技蓝' },
    { hex: '#4f46e5', name: '线性紫' },
    { hex: '#059669', name: '翡翠绿' },
    { hex: '#18181b', name: '石墨黑' },
    { hex: '#d97706', name: '暖琥珀' },
    { hex: '#e11d48', name: '珊瑚红' },
    { hex: '#0891b2', name: '青瓷青' },
    { hex: '#ec4899', name: '樱花粉' }
  ];

  var STYLE_PRESETS = [
    { key: 'enterprise', name: '大厂极简', desc: 'Vercel / Linear 风格', swatches: ['#0f172a', '#2563eb', '#f8fafc'] },
    { key: 'editorial', name: '杂志人文', desc: '暖纸质感 · 舒适阅读', swatches: ['#292524', '#4f46e5', '#faf9f6'] },
    { key: 'glass', name: '现代毛玻璃', desc: '通透磨砂 · 层次微光', swatches: ['#0f172a', '#0891b2', '#e0f2fe'] },
    { key: 'anime', name: '樱花经典', desc: '原版粉紫柔光星光', swatches: ['#43303e', '#ec4899', '#fdf2f8'] }
  ];

  var GRADIENTS = [
    { key: 'slate', label: '冷灰' },
    { key: 'ocean', label: '海雾' },
    { key: 'aurora', label: '极光' },
    { key: 'sunset', label: '暮霞' },
    { key: 'midnight', label: '深空' }
  ];

  var FONT_MAP = {
    zysdmycy: "'子燕是动漫二次元', 'PingFang SC', 'Microsoft YaHei', sans-serif",
    bcmhtt: "'宝灿谋会停手写体2.0', 'PingFang SC', 'Microsoft YaHei', sans-serif",
    pingfang: "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif",
    yahei: "'Microsoft YaHei', 'PingFang SC', 'Segoe UI', sans-serif",
    songti: "'SimSun', 'Songti SC', 'Noto Serif CJK SC', serif",
    heiti: "'SimHei', 'Heiti SC', 'Noto Sans CJK SC', sans-serif",
    kaiti: "'KaiTi', 'STKaiti', 'Kaiti SC', serif",
    fangsong: "'FangSong', 'STFangsong', serif",
    yuanti: "'DengXian', 'Yuanti SC', 'PingFang SC', sans-serif",
    lishu: "'LiSu', 'STLiti', 'KaiTi', serif",
    serif: "'Georgia', 'Times New Roman', 'Songti SC', serif",
    mono: "'SFMono-Regular', 'Consolas', 'Menlo', monospace"
  };

  // ============ 多语言字典 ============
  var I18N = {
    'nav.home': { zh: '首页', en: 'Home' },
    'nav.articles': { zh: '文章', en: 'Articles' },
    'nav.community': { zh: '社区', en: 'Community' },
    'nav.novels': { zh: '小说', en: 'Novels' },
    'nav.images': { zh: '图片', en: 'Images' },
    'nav.aiTools': { zh: 'AI 工具', en: 'AI Tools' },
    'nav.aiPrompts': { zh: 'AI 提示词', en: 'AI Prompts' },
    'nav.aiImage': { zh: 'AI 生图', en: 'AI Images' },
    'nav.aiChat': { zh: 'AI 聊天', en: 'AI Chat' },
    'nav.characters': { zh: '角色卡广场', en: 'Character Plaza' },
    'nav.spreadsheet': { zh: '在线文档', en: 'Docs' },
    'nav.search': { zh: '搜索', en: 'Search' },
    'menu.myProfile': { zh: ' 我的主页', en: ' My Profile' },
    'menu.account': { zh: ' 账号管理', en: ' Account' },
    'menu.myShares': { zh: ' 我的分享', en: ' My Shares' },
    'menu.chat': { zh: ' 私信', en: ' Messages' },
    'menu.permission': { zh: ' 权限申请', en: ' Permissions' },
    'menu.admin': { zh: ' 后台管理', en: ' Admin' },
    'menu.changePassword': { zh: ' 修改密码', en: ' Change Password' },
    'menu.logout': { zh: ' 退出登录', en: ' Logout' },
    'menu.login': { zh: '登录', en: 'Log in' },
    'menu.register': { zh: '注册', en: 'Sign up' },
    'menu.notifications': { zh: '通知', en: 'Notifications' },
    'menu.markAllRead': { zh: '全部已读', en: 'Mark all read' },
    'menu.noNotifications': { zh: '暂无通知', en: 'No notifications' },
    'menu.dm': { zh: '私信', en: 'Messages' },
    'menu.messages': { zh: '站内信', en: 'Messages' },
    'popup.messageTitle': { zh: '站内信', en: 'Message' },
    'popup.viewAllMessages': { zh: '查看所有站内信', en: 'View all messages' },
    'popup.welcome': { zh: '欢迎访问', en: 'Welcome' },
    'popup.gotIt': { zh: '我知道了', en: 'Got it' },
    'popup.privacyTitle': { zh: '用户协议与隐私政策', en: 'Terms & Privacy Policy' },
    'popup.privacyTerms': { zh: '用户协议', en: 'Terms of Service' },
    'popup.privacyPolicy': { zh: '隐私政策', en: 'Privacy Policy' },
    'popup.disagree': { zh: '不同意', en: 'Disagree' },
    'popup.agree': { zh: '同意并继续', en: 'Agree & Continue' },
    'chat.send': { zh: '发送', en: 'Send' },
    'chat.placeholder': { zh: '输入消息...', en: 'Type a message...' },
    'chat.noMessages': { zh: '暂无消息', en: 'No messages' },
    'settings.title': { zh: '外观与设置', en: 'Appearance & Settings' },
    'settings.themeMode': { zh: '主题模式', en: 'Theme' },
    'settings.themeSystem': { zh: '跟随系统', en: 'System' },
    'settings.themeLight': { zh: '浅色', en: 'Light' },
    'settings.themeDark': { zh: '深色', en: 'Dark' },
    'settings.language': { zh: '语言 / Language', en: 'Language' },
    'settings.zh': { zh: '简体中文', en: '简体中文' },
    'settings.en': { zh: 'English', en: 'English' },
    'auth.loginTitle': { zh: '登录', en: 'Log in' },
    'auth.registerTitle': { zh: '注册', en: 'Sign up' },
    'auth.choiceTitle': { zh: '选择登录方式', en: 'Choose sign-in method' },
    'auth.loginSubtitle': { zh: '欢迎回来，登录您的账号', en: 'Welcome back, sign in to continue' },
    'auth.registerSubtitle': { zh: '创建一个新账号', en: 'Create a new account' },
    'auth.choiceSubtitle': { zh: '第三方账号尚未绑定本站账号', en: 'This third-party account is not linked to any local account' },
    'auth.username': { zh: '用户名', en: 'Username' },
    'auth.password': { zh: '密码', en: 'Password' },
    'auth.email': { zh: '邮箱', en: 'Email' },
    'auth.nickname': { zh: '昵称', en: 'Nickname' },
    'auth.usernamePlaceholder': { zh: '请输入用户名', en: 'Enter username' },
    'auth.passwordPlaceholder': { zh: '请输入密码', en: 'Enter password' },
    'auth.nicknamePlaceholder': { zh: '请输入昵称', en: 'Enter nickname' },
    'auth.captcha': { zh: '验证码', en: 'Captcha' },
    'auth.captchaPlaceholder': { zh: '请输入验证码', en: 'Enter captcha code' },
    'auth.showPassword': { zh: '显示密码', en: 'Show password' },
    'auth.loginBtn': { zh: '登录', en: 'Log in' },
    'auth.registerBtn': { zh: '注册', en: 'Sign up' },
    'auth.forgotPassword': { zh: '忘记密码？', en: 'Forgot password?' },
    'auth.agreeTerms': { zh: '我已阅读并同意《用户协议》', en: 'I have read and agree to the Terms' },
    'auth.agreePrivacy': { zh: '我已阅读并同意《隐私政策》', en: 'I have read and agree to the Privacy Policy' },
    'auth.noAccount': { zh: '还没有账号？', en: "Don't have an account?" },
    'auth.hasAccount': { zh: '已有账号？', en: 'Already have an account?' },
    'auth.backToLogin': { zh: '返回登录', en: 'Back to login' },
    'auth.backToHome': { zh: '返回首页', en: 'Back to home' },
    'auth.directLogin': { zh: '直接登录（自动创建账号）', en: 'Log in directly (auto-create)' },
    'auth.registerNew': { zh: '注册新账号（填写注册信息）', en: 'Register new account' },
    'auth.registerNow': { zh: '立即注册', en: 'Sign up now' },
    'auth.loginNow': { zh: '立即登录', en: 'Log in now' },
    'auth.backToImageShare': { zh: '返回图片分享', en: 'Back to image share' },
    'auth.confirmPassword': { zh: '确认密码', en: 'Confirm password' },
    'auth.confirmPasswordPlaceholder': { zh: '请再次输入密码', en: 'Re-enter password' },
    'auth.usernameRule': { zh: '3-20个字符', en: '3-20 characters' },
    'auth.nicknameOptional': { zh: '选填', en: 'Optional' },
    'auth.emailPlaceholder': { zh: '请输入邮箱地址（格式如：username@domain.com）', en: 'Enter email address' },
    'auth.verifyAndRegister': { zh: '验证并注册', en: 'Verify & sign up' },
    'auth.backStep': { zh: '返回上一步', en: 'Back' },
    'auth.remember': { zh: '记住登录（30 天内免登录）', en: 'Remember me (30 days)' }
  };

  // ============ 工具函数 ============
  function getStorage(key, fallback) {
    try {
      var v = localStorage.getItem(key);
      return (v === null || v === undefined || v === '') ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  function setStorage(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (e) {
      /* ignore */
    }
  }

  function removeStorage(key) {
    try {
      localStorage.removeItem(key);
    } catch (e) {
      /* ignore */
    }
  }

  function getJsonStorage(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function getCsrfToken() {
    var meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? meta.getAttribute('content') : '';
  }

  function getBoot() {
    return window.__THEME_BOOTSTRAP__ || {};
  }

  function getSiteDefaults() {
    var boot = getBoot();
    var s = boot.site || {};
    return {
      preset: s.preset || 'enterprise',
      defaultMode: s.defaultMode || 'system',
      accent: s.accent || '#2563eb',
      radius: s.radius || 'default',
      density: s.density || 'comfortable',
      font: s.font || 'default',
      fontScale: String(s.fontScale || '100'),
      contentWidth: String(s.contentWidth || '1200'),
      navStyle: s.navStyle || 'glass',
      bgType: s.bgType || 'solid',
      bgValue: s.bgValue || '',
      bgOpacity: s.bgOpacity !== undefined ? Number(s.bgOpacity) : 18,
      bgBlur: s.bgBlur !== undefined ? Number(s.bgBlur) : 0,
      motion: s.motion || 'full',
      adminSidebar: s.adminSidebar || 'auto',
      allowUserCustomize: s.allowUserCustomize !== false,
      allowUserCustomCss: s.allowUserCustomCss !== false
    };
  }

  function isLoggedIn() {
    return Boolean(getBoot().loggedIn);
  }

  function getUserPatch() {
    var boot = getBoot();
    var site = getSiteDefaults();
    if (!site.allowUserCustomize) return {};
    if (isLoggedIn() && boot.user && boot.user.theme && typeof boot.user.theme === 'object') {
      return Object.assign({}, boot.user.theme);
    }
    return getJsonStorage(CUSTOM_KEY, {});
  }

  function getEffectiveConfig() {
    var site = getSiteDefaults();
    var patch = getUserPatch();
    var legacyMode = getStorage(THEME_KEY, getStorage('theme', ''));
    var mode = patch.mode || (!isLoggedIn() && (legacyMode === 'light' || legacyMode === 'dark' || legacyMode === 'system') ? legacyMode : '') || site.defaultMode || 'system';
    var preset = patch.preset || site.preset || 'enterprise';
    return {
      mode: mode,
      preset: preset,
      accent: patch.accent || site.accent || (preset === 'anime' ? '#ec4899' : '#2563eb'),
      radius: patch.radius || site.radius || 'default',
      density: patch.density || site.density || 'comfortable',
      font: patch.font || site.font || 'default',
      fontScale: String(patch.fontScale || site.fontScale || '100'),
      contentWidth: String(patch.contentWidth || site.contentWidth || '1200'),
      navStyle: patch.navStyle || site.navStyle || 'glass',
      bgType: patch.bgType || site.bgType || 'solid',
      bgValue: patch.bgValue !== undefined ? patch.bgValue : (site.bgValue || ''),
      bgOpacity: patch.bgOpacity !== undefined ? Number(patch.bgOpacity) : Number(site.bgOpacity || 18),
      bgBlur: patch.bgBlur !== undefined ? Number(patch.bgBlur) : Number(site.bgBlur || 0),
      motion: patch.motion || site.motion || 'full',
      adminSidebar: patch.adminSidebar || site.adminSidebar || 'auto'
    };
  }

  function systemPrefersDark() {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  // ============ 主色 HEX 派生工具 ============
  function hexToRgb(h) {
    var m = /^#([0-9a-f]{6})$/i.exec(String(h || '').trim());
    if (!m) return null;
    var n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function mix(rgb, target, w) {
    return [
      Math.round(rgb[0] * (1 - w) + target[0] * w),
      Math.round(rgb[1] * (1 - w) + target[1] * w),
      Math.round(rgb[2] * (1 - w) + target[2] * w)
    ];
  }

  function toHex(rgb) {
    return '#' + rgb.map(function(c) {
      return ('0' + Math.max(0, Math.min(255, c)).toString(16)).slice(-2);
    }).join('');
  }

  var PRIMARY_VARS = [
    '--primary', '--primary-dark', '--primary-light', '--primary-rgb',
    '--primary-bg', '--primary-border', '--primary-shadow', '--primary-focus',
    '--primary-glow', '--focus-ring', '--sidebar-active-bg', '--sidebar-active-text'
  ];

  function applyPrimaryVars(root, accentHex, dark, preset) {
    var cleanHex = (accentHex && /^#[0-9a-f]{6}$/i.test(accentHex)) ? accentHex.toLowerCase() : '#2563eb';
    if (cleanHex === '#2563eb' && preset === 'enterprise') {
      PRIMARY_VARS.forEach(function(v) { root.style.removeProperty(v); });
      return cleanHex;
    }
    var rgb = hexToRgb(cleanHex);
    if (!rgb) return cleanHex;
    var pDark = toHex(mix(rgb, [0, 0, 0], dark ? 0.12 : 0.16));
    var pLight = toHex(mix(rgb, [255, 255, 255], dark ? 0.34 : 0.28));
    var pMain = dark ? toHex(mix(rgb, [255, 255, 255], 0.16)) : cleanHex;
    var mainRgb = hexToRgb(pMain) || rgb;
    var rgbStr = mainRgb.join(', ');
    root.style.setProperty('--primary', pMain);
    root.style.setProperty('--primary-dark', pDark);
    root.style.setProperty('--primary-light', pLight);
    root.style.setProperty('--primary-rgb', rgbStr);
    root.style.setProperty('--primary-bg', dark ? 'rgba(' + rgbStr + ', 0.15)' : toHex(mix(rgb, [255, 255, 255], 0.92)));
    root.style.setProperty('--primary-border', 'rgba(' + rgbStr + ', 0.26)');
    root.style.setProperty('--primary-shadow', 'rgba(' + rgbStr + ', 0.25)');
    root.style.setProperty('--primary-focus', 'rgba(' + rgbStr + ', 0.16)');
    root.style.setProperty('--primary-glow', 'rgba(' + rgbStr + ', 0.34)');
    root.style.setProperty('--focus-ring', 'rgba(' + rgbStr + ', 0.45)');
    root.style.setProperty('--sidebar-active-bg', 'rgba(' + rgbStr + ', ' + (dark ? '0.16' : '0.10') + ')');
    root.style.setProperty('--sidebar-active-text', dark ? pLight : pMain);
    return cleanHex;
  }

  function applyConfigToDom(cfg) {
    var root = document.documentElement;
    var dark = cfg.mode === 'dark' || (cfg.mode === 'system' && systemPrefersDark());
    if (dark) {
      root.setAttribute('data-theme', 'dark');
    } else {
      root.removeAttribute('data-theme');
    }
    root.setAttribute('data-style-preset', cfg.preset);
    root.setAttribute('data-radius', cfg.radius);
    root.setAttribute('data-density', cfg.density);
    root.setAttribute('data-content-width', cfg.contentWidth);
    root.setAttribute('data-nav-style', cfg.navStyle);
    root.setAttribute('data-motion', cfg.motion);
    root.setAttribute('data-admin-sidebar', cfg.adminSidebar);
    root.setAttribute('data-bg-type', cfg.bgType);
    if (cfg.bgType === 'gradient' && cfg.bgValue) {
      root.setAttribute('data-bg-gradient', cfg.bgValue);
    } else {
      root.removeAttribute('data-bg-gradient');
    }

    var effectiveHex = applyPrimaryVars(root, cfg.accent, dark, cfg.preset);

    var scaleNum = Number(cfg.fontScale);
    if (scaleNum && scaleNum !== 100) {
      root.style.setProperty('--font-scale', (scaleNum / 100).toFixed(2));
      root.style.fontSize = scaleNum + '%';
    } else {
      root.style.removeProperty('--font-scale');
      root.style.removeProperty('font-size');
    }

    if (cfg.font && cfg.font !== 'default' && FONT_MAP[cfg.font]) {
      root.style.setProperty('--font-sans', FONT_MAP[cfg.font]);
    } else {
      root.style.removeProperty('--font-sans');
    }

    if (cfg.bgType === 'image' && cfg.bgValue && !/['"()\\<>]/.test(cfg.bgValue)) {
      root.style.setProperty('--site-bg-image', 'url("' + cfg.bgValue + '")');
    } else if (cfg.bgType !== 'image') {
      root.style.removeProperty('--site-bg-image');
    }
    var opacity = isFinite(cfg.bgOpacity) ? Math.min(85, Math.max(0, cfg.bgOpacity)) : 18;
    var blur = isFinite(cfg.bgBlur) ? Math.min(24, Math.max(0, cfg.bgBlur)) : 0;
    root.style.setProperty('--site-bg-opacity', (opacity / 100).toFixed(2));
    root.style.setProperty('--site-bg-blur', blur + 'px');

    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0b0f19' : effectiveHex);

    // 同步旧面板 / 顶栏明暗按钮状态
    var options = document.querySelectorAll('[data-theme-option]');
    for (var i = 0; i < options.length; i++) {
      options[i].classList.toggle('active', options[i].getAttribute('data-theme-option') === cfg.mode);
    }
    var quickToggle = document.getElementById('adminQuickThemeBtn');
    if (quickToggle) {
      var sunSvg = '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>';
      var moonSvg = '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';
      quickToggle.innerHTML = dark ? sunSvg : moonSvg;
      quickToggle.title = dark ? '切换为浅色模式' : '切换为深色模式';
    }
    var fontSels = document.querySelectorAll('.site-font-select');
    for (var j = 0; j < fontSels.length; j++) {
      fontSels[j].value = cfg.font || 'default';
    }
    document.dispatchEvent(new CustomEvent('site-theme-change', { detail: { config: cfg, dark: dark } }));
  }

  // ============ 持久化与云端防抖同步 ============
  var syncTimer = null;

  function setDrawerStatus(text, cls) {
    var el = document.getElementById('siteThemeStatus');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'theme-drawer-status' + (cls ? ' ' + cls : '');
  }

  function sendCloudPrefs(payload, onDone) {
    if (!isLoggedIn()) {
      setDrawerStatus('已保存到当前浏览器（登录后可云端同步）', '');
      if (onDone) onDone(true);
      return;
    }
    setDrawerStatus('正在同步云端…', '');
    var headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    var csrf = getCsrfToken();
    if (csrf) {
      headers['X-CSRF-Token'] = csrf;
      headers['CSRF-Token'] = csrf;
    }
    fetch('/api/theme-prefs', {
      method: 'PUT',
      headers: headers,
      body: JSON.stringify(payload)
    })
      .then(function(r) { return r.json().catch(function() { return {}; }); })
      .then(function(data) {
        if (data && data.success) {
          var boot = getBoot();
          boot.user = data.user || boot.user;
          setDrawerStatus(' 已同步到云端', 'is-synced');
          if (onDone) onDone(true, data.user);
        } else {
          setDrawerStatus((data && data.error) ? data.error : '云端同步失败', 'is-error');
          if (onDone) onDone(false);
        }
      })
      .catch(function() {
        setDrawerStatus('网络异常，已暂存本地', 'is-error');
        if (onDone) onDone(false);
      });
  }

  function savePatch(patchObj, immediateCloud) {
    var site = getSiteDefaults();
    if (!site.allowUserCustomize) return;
    var current = getUserPatch();
    var merged = Object.assign({}, current, patchObj);
    setStorage(CUSTOM_KEY, JSON.stringify(merged));
    if (patchObj.mode) setStorage(THEME_KEY, patchObj.mode);
    if (patchObj.font) setStorage(FONT_KEY, patchObj.font);

    var boot = getBoot();
    if (isLoggedIn()) {
      boot.user = boot.user || { theme: {}, presets: [], adminNav: {} };
      boot.user.theme = merged;
    }

    applyConfigToDom(getEffectiveConfig());
    syncDrawerControls();

    if (syncTimer) clearTimeout(syncTimer);
    if (immediateCloud) {
      sendCloudPrefs({ theme: merged, replaceTheme: true });
    } else if (isLoggedIn()) {
      syncTimer = setTimeout(function() {
        sendCloudPrefs({ theme: merged, replaceTheme: true });
      }, 550);
    } else {
      setDrawerStatus('已保存到当前浏览器', '');
    }
  }

  function resetTheme() {
    removeStorage(CUSTOM_KEY);
    removeStorage(THEME_KEY);
    removeStorage('theme');
    removeStorage(FONT_KEY);
    var boot = getBoot();
    if (boot.user) boot.user.theme = {};
    var userStyle = document.getElementById('user-custom-css');
    if (userStyle) userStyle.textContent = '';

    applyConfigToDom(getEffectiveConfig());
    syncDrawerControls();

    if (isLoggedIn()) {
      var headers = { Accept: 'application/json' };
      var csrf = getCsrfToken();
      if (csrf) {
        headers['X-CSRF-Token'] = csrf;
        headers['CSRF-Token'] = csrf;
      }
      fetch('/api/theme-prefs', { method: 'DELETE', headers: headers })
        .then(function(r) { return r.json().catch(function() { return {}; }); })
        .then(function(data) {
          if (data && data.success) {
            boot.user = data.user || boot.user;
            setDrawerStatus(' 已恢复站点默认', 'is-synced');
          }
        })
        .catch(function() { setDrawerStatus('已重置本地', ''); });
    } else {
      setDrawerStatus(' 已恢复站点默认', 'is-synced');
    }
  }

  function getTheme() {
    return getEffectiveConfig().mode;
  }

  function applySiteTheme(theme) {
    if (!theme) {
      applyConfigToDom(getEffectiveConfig());
      return;
    }
    if (theme === 'light' || theme === 'dark' || theme === 'system') {
      var site = getSiteDefaults();
      if (site.allowUserCustomize) {
        savePatch({ mode: theme }, false);
      } else {
        setStorage(THEME_KEY, theme);
        var cfg = getEffectiveConfig();
        cfg.mode = theme;
        applyConfigToDom(cfg);
      }
    }
  }

  // ============ 语言 ============
  function getLang() {
    var l = getStorage(LANG_KEY, 'zh');
    return (l === 'en') ? 'en' : 'zh';
  }

  function translate(key) {
    var lang = getLang();
    var entry = I18N[key];
    if (!entry) return null;
    return entry[lang] !== undefined ? entry[lang] : entry.zh;
  }

  function applySiteLang(lang) {
    var l = lang || getLang();
    setStorage(LANG_KEY, l);
    document.documentElement.setAttribute('lang', l === 'en' ? 'en' : 'zh-CN');
    var nodes = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].children.length > 0) continue;
      var text = translate(nodes[i].getAttribute('data-i18n'));
      if (text !== null) nodes[i].textContent = text;
    }
    var phs = document.querySelectorAll('[data-i18n-placeholder]');
    for (var j = 0; j < phs.length; j++) {
      var ph = translate(phs[j].getAttribute('data-i18n-placeholder'));
      if (ph !== null) phs[j].setAttribute('placeholder', ph);
    }
    var titles = document.querySelectorAll('[data-i18n-title]');
    for (var k = 0; k < titles.length; k++) {
      var t = translate(titles[k].getAttribute('data-i18n-title'));
      if (t !== null) titles[k].setAttribute('title', t);
    }
    var opts = document.querySelectorAll('[data-lang-option]');
    for (var m = 0; m < opts.length; m++) {
      opts[m].classList.toggle('active', opts[m].getAttribute('data-lang-option') === l);
      opts[m].classList.toggle('is-active', opts[m].getAttribute('data-lang-option') === l);
    }
  }

  // ============ 方案槽位 ============
  function getPresets() {
    var boot = getBoot();
    if (isLoggedIn() && boot.user && Array.isArray(boot.user.presets)) {
      return boot.user.presets.slice();
    }
    var local = getJsonStorage(PRESETS_KEY, []);
    return Array.isArray(local) ? local : [];
  }

  function savePresetsList(list) {
    setStorage(PRESETS_KEY, JSON.stringify(list));
    var boot = getBoot();
    if (isLoggedIn()) {
      boot.user = boot.user || { theme: {}, presets: [], adminNav: {} };
      boot.user.presets = list;
      sendCloudPrefs({ presets: list });
    }
    renderPresetsList();
  }

  // ============ 抽屉 UI 构建 ============
  var drawerBuilt = false;

  function buildSegmented(attr, items) {
    return '<div class="td-segmented">' + items.map(function(it) {
      return '<button type="button" class="td-seg-btn" ' + attr + '="' + it.value + '">' + it.label + '</button>';
    }).join('') + '</div>';
  }

  function ensureDrawer() {
    if (drawerBuilt) return;
    drawerBuilt = true;
    var site = getSiteDefaults();
    var isAdminPage = window.location.pathname.indexOf('/admin') === 0;
    var canCustom = site.allowUserCustomize;
    var canUserCss = isLoggedIn() && canCustom && site.allowUserCustomCss;

    var backdrop = document.createElement('div');
    backdrop.id = 'siteThemeBackdrop';
    backdrop.className = 'theme-drawer-backdrop';

    var drawer = document.createElement('aside');
    drawer.id = 'siteThemeDrawer';
    drawer.className = 'theme-drawer';
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-label', '外观与自定义设置');

    var html = [];
    html.push('<div class="theme-drawer-header">');
    html.push('  <div class="theme-drawer-title-wrap">');
    html.push(' <div class="theme-drawer-title">外观与设置</div>');
    html.push('    <div class="theme-drawer-status" id="siteThemeStatus">' + (isLoggedIn() ? '已连接云端同步' : '本地保存（登录可同步）') + '</div>');
    html.push('  </div>');
    html.push('  <button type="button" class="theme-drawer-close" id="siteThemeClose" aria-label="关闭">×</button>');
    html.push('</div>');

    html.push('<div class="theme-drawer-body">');

    if (!canCustom) {
      html.push('<div class="theme-drawer-notice">管理员已锁定全站外观风格，当前仅保留语言切换。</div>');
    } else {
      // 1. 明暗模式
      html.push('<div class="td-section">');
      html.push('  <div class="td-label">明暗模式</div>');
      html.push('  ' + buildSegmented('data-td-mode', [
        { value: 'system', label: '跟随系统' },
        { value: 'light', label: '浅色' },
        { value: 'dark', label: '深色' }
      ]));
      html.push('</div>');

      // 2. 视觉风格预设
      html.push('<div class="td-section">');
      html.push('  <div class="td-label">视觉风格</div>');
      html.push('  <div class="td-preset-grid">');
      STYLE_PRESETS.forEach(function(p) {
        html.push('    <button type="button" class="td-preset-card" data-td-preset="' + p.key + '">');
        html.push('      <span class="td-preset-swatch">' + p.swatches.map(function(c) { return '<i style="background:' + c + '"></i>'; }).join('') + '</span>');
        html.push('      <span class="td-preset-name">' + p.name + '</span>');
        html.push('      <span class="td-preset-desc">' + p.desc + '</span>');
        html.push('    </button>');
      });
      html.push('  </div>');
      html.push('</div>');

      // 3. 主题强调色
      html.push('<div class="td-section">');
      html.push('  <div class="td-label-row"><span class="td-label">主题强调色</span><span class="td-value-hint" id="tdAccentHex">#2563eb</span></div>');
      html.push('  <div class="td-color-row">');
      ACCENT_PALETTE.forEach(function(c) {
        html.push('    <button type="button" class="td-color-dot" data-td-accent="' + c.hex + '" title="' + c.name + '" style="--dot-color:' + c.hex + '" aria-label="' + c.name + '"></button>');
      });
      html.push('    <label class="td-color-picker-wrap" title="自定义 HEX 色值">');
      html.push('      <input type="color" id="tdAccentPicker" value="#2563eb">');
      html.push('      <span>自定义</span>');
      html.push('    </label>');
      html.push('  </div>');
      html.push('</div>');

      html.push('<div class="td-divider"></div>');

      // 4. 圆角 / 密度 / 页宽 / 导航 / 动效
      html.push('<div class="td-section">');
      html.push('  <div class="td-label">圆角风格</div>');
      html.push('  ' + buildSegmented('data-td-radius', [
        { value: 'sharp', label: '锐利' },
        { value: 'default', label: '标准' },
        { value: 'rounded', label: '圆润' }
      ]));
      html.push('</div>');

      html.push('<div class="td-section">');
      html.push('  <div class="td-label">界面密度</div>');
      html.push('  ' + buildSegmented('data-td-density', [
        { value: 'compact', label: '紧凑' },
        { value: 'comfortable', label: '舒适' },
        { value: 'spacious', label: '宽松' }
      ]));
      html.push('</div>');

      html.push('<div class="td-section">');
      html.push('  <div class="td-label">页面宽度</div>');
      html.push('  ' + buildSegmented('data-td-width', [
        { value: '1200', label: '标准' },
        { value: '1400', label: '宽屏' },
        { value: 'full', label: '全宽' }
      ]));
      html.push('</div>');

      html.push('<div class="td-section">');
      html.push('  <div class="td-label">导航栏风格</div>');
      html.push('  ' + buildSegmented('data-td-nav', [
        { value: 'glass', label: '玻璃悬浮' },
        { value: 'minimal', label: '极简顶栏' },
        { value: 'compact', label: '紧凑单行' }
      ]));
      html.push('</div>');

      html.push('<div class="td-section">');
      html.push('  <div class="td-label">动效强度</div>');
      html.push('  ' + buildSegmented('data-td-motion', [
        { value: 'full', label: '完整丝滑' },
        { value: 'reduced', label: '减弱动效' },
        { value: 'none', label: '极速关闭' }
      ]));
      html.push('</div>');

      if (isAdminPage) {
        html.push('<div class="td-section">');
        html.push('  <div class="td-label">后台侧边栏风格</div>');
        html.push('  ' + buildSegmented('data-td-sidebar', [
          { value: 'auto', label: '跟随模式' },
          { value: 'light', label: '浅色极简' },
          { value: 'dark', label: '深空炭黑' }
        ]));
        html.push('</div>');
      }

      html.push('<div class="td-divider"></div>');

      // 5. 字体与字号
      html.push('<div class="td-section">');
      html.push('  <div class="td-label">界面字体</div>');
      html.push('  <select class="td-select site-font-select" id="tdFontSelect" aria-label="切换字体"></select>');
      html.push('</div>');

      html.push('<div class="td-section">');
      html.push('  <div class="td-label-row"><span class="td-label">字号缩放</span><span class="td-value-hint" id="tdFontScaleHint">100%</span></div>');
      html.push('  ' + buildSegmented('data-td-scale', [
        { value: '90', label: '90%' },
        { value: '100', label: '100%' },
        { value: '108', label: '108%' },
        { value: '115', label: '115%' }
      ]));
      html.push('</div>');

      html.push('<div class="td-divider"></div>');

      // 6. 背景定制
      html.push('<div class="td-section">');
      html.push('  <div class="td-label">页面背景</div>');
      html.push('  ' + buildSegmented('data-td-bgtype', [
        { value: 'solid', label: '纯净底色' },
        { value: 'gradient', label: '柔和渐变' },
        { value: 'image', label: '自定义图片' }
      ]));
      html.push('  <div id="tdBgGradWrap" class="td-grad-grid td-hidden">');
      GRADIENTS.forEach(function(g) {
        html.push('    <button type="button" class="td-grad-btn td-grad-' + g.key + '" data-td-grad="' + g.key + '" title="' + g.label + '"></button>');
      });
      html.push('  </div>');
      html.push('  <div id="tdBgImageWrap" class="td-hidden">');
      html.push('    <div class="td-row-inline">');
      html.push('      <input type="text" class="td-input" id="tdBgImageUrl" placeholder="输入图片 URL 或 /uploads/...">');
      html.push('      <button type="button" class="td-btn" id="tdBgApplyBtn">应用</button>');
      html.push('    </div>');
      html.push('  </div>');
      html.push('  <div id="tdBgSliderWrap" class="td-hidden" style="display:flex;flex-direction:column;gap:6px;margin-top:4px;">');
      html.push('    <div class="td-label-row"><span class="td-label" style="font-weight:500;">背景透明度</span><span class="td-value-hint" id="tdBgOpacityHint">18%</span></div>');
      html.push('    <input type="range" class="td-range" id="tdBgOpacity" min="0" max="85" step="1" value="18">');
      html.push('    <div class="td-label-row"><span class="td-label" style="font-weight:500;">毛玻璃模糊</span><span class="td-value-hint" id="tdBgBlurHint">0px</span></div>');
      html.push('    <input type="range" class="td-range" id="tdBgBlur" min="0" max="24" step="1" value="0">');
      html.push('  </div>');
      html.push('</div>');

      html.push('<div class="td-divider"></div>');

      // 7. 方案管理
      html.push('<div class="td-section">');
      html.push('  <div class="td-label">我的主题方案</div>');
      html.push('  <div class="td-row-inline">');
      html.push('    <input type="text" class="td-input" id="tdPresetName" placeholder="方案名称（如：办公深色）" maxlength="32">');
      html.push('    <button type="button" class="td-btn td-btn-primary" id="tdSavePresetBtn">保存</button>');
      html.push('  </div>');
      html.push('  <div class="td-slot-list" id="tdPresetList"></div>');
      html.push('  <div class="td-btn-row">');
      html.push('    <button type="button" class="td-btn" id="tdExportBtn">导出 JSON</button>');
      html.push('    <button type="button" class="td-btn" id="tdImportBtn">导入 JSON</button>');
      html.push('    <input type="file" id="tdImportFile" accept="application/json,.json" hidden>');
      html.push('  </div>');
      html.push('</div>');

      // 8. 个人自定义 CSS
      if (canUserCss) {
        html.push('<details class="td-css-details" id="tdCssDetails">');
        html.push('  <summary>个人自定义 CSS（仅对自己生效）</summary>');
        html.push('  <textarea class="td-textarea" id="tdCustomCssInput" placeholder="/* 示例 */\n.article-card { border-width: 1px; }"></textarea>');
        html.push('  <div class="td-btn-row" style="margin-top:8px;justify-content:space-between;align-items:center;">');
        html.push('    <span class="td-value-hint">服务端自动安全过滤</span>');
        html.push('    <div class="td-btn-row">');
        html.push('      <button type="button" class="td-btn" id="tdClearCssBtn">清空</button>');
        html.push('      <button type="button" class="td-btn td-btn-primary" id="tdApplyCssBtn">应用并同步</button>');
        html.push('    </div>');
        html.push('  </div>');
        html.push('</details>');
      }
    }

    html.push('<div class="td-divider"></div>');

    // 语言切换
    html.push('<div class="td-section">');
    html.push('  <div class="td-label" data-i18n="settings.language">语言 / Language</div>');
    html.push('  <div class="td-segmented">');
    html.push('    <button type="button" class="td-seg-btn" data-lang-option="zh">简体中文</button>');
    html.push('    <button type="button" class="td-seg-btn" data-lang-option="en">English</button>');
    html.push('  </div>');
    html.push('</div>');

    html.push('</div>');

    html.push('<div class="td-drawer-footer">');
    if (canCustom) {
      html.push('  <button type="button" class="td-btn td-btn-danger" id="tdResetBtn">恢复站点默认</button>');
    } else {
      html.push('  <span></span>');
    }
    html.push('  <button type="button" class="td-btn" id="tdDoneBtn">完成</button>');
    html.push('</div>');

    drawer.innerHTML = html.join('\n');
    document.body.appendChild(backdrop);
    document.body.appendChild(drawer);

    // 填充字体下拉（复用 font-switcher.js 列表，如尚未加载则提供 fallback）
    var fontSelect = document.getElementById('tdFontSelect');
    if (fontSelect) {
      if (window.SITE_FONTS_LIST && Array.isArray(window.SITE_FONTS_LIST)) {
        populateFontSelect(fontSelect, window.SITE_FONTS_LIST);
      } else {
        populateFontSelect(fontSelect, [
          { key: 'default', label: '系统默认' },
          { key: 'pingfang', label: '苹方（现代无衬线）' },
          { key: 'yahei', label: '微软雅黑' },
          { key: 'heiti', label: '黑体' },
          { key: 'songti', label: '宋体（衬线）' },
          { key: 'kaiti', label: '楷体' },
          { key: 'yuanti', label: '圆体 / 等线' },
          { key: 'serif', label: 'Georgia 衬线' },
          { key: 'mono', label: '等宽代码字体' },
          { key: 'zysdmycy', label: '子燕是动漫二次元' },
          { key: 'bcmhtt', label: '宝灿谋会停手写体2.0' }
        ]);
      }
      // 如果 font-switcher.js 已运行，触发其同步
      var cfg = getEffectiveConfig();
      fontSelect.value = cfg.font || 'default';
    }

    // 回填用户自定义 CSS
    var cssInput = document.getElementById('tdCustomCssInput');
    var cssEl = document.getElementById('user-custom-css');
    if (cssInput && cssEl) cssInput.value = cssEl.textContent || '';

    bindDrawerEvents(drawer, backdrop);
    renderPresetsList();
    syncDrawerControls();
    applySiteLang(getLang());
  }

  function populateFontSelect(sel, list) {
    sel.innerHTML = '';
    list.forEach(function(item) {
      var opt = document.createElement('option');
      opt.value = item.key;
      opt.textContent = item.label;
      sel.appendChild(opt);
    });
  }

  function renderPresetsList() {
    var listEl = document.getElementById('tdPresetList');
    if (!listEl) return;
    var presets = getPresets();
    if (!presets.length) {
      listEl.innerHTML = '<div style="font-size:11px;color:var(--text-muted);padding:4px 0;">暂无保存方案，可把当前配置存为快捷槽位。</div>';
      return;
    }
    listEl.innerHTML = '';
    presets.forEach(function(item, idx) {
      var row = document.createElement('div');
      row.className = 'td-slot-item';
      var nameWrap = document.createElement('span');
      nameWrap.className = 'td-slot-name';
      var dot = document.createElement('i');
      dot.className = 'td-slot-dot';
      dot.style.background = (item.config && item.config.accent) ? item.config.accent : '#2563eb';
      var txt = document.createElement('span');
      txt.textContent = item.name;
      nameWrap.appendChild(dot);
      nameWrap.appendChild(txt);

      var actions = document.createElement('span');
      actions.className = 'td-slot-actions';
      var applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'td-btn';
      applyBtn.textContent = '应用';
      applyBtn.addEventListener('click', function() {
        var next = Object.assign({}, item.config || {});
        setStorage(CUSTOM_KEY, JSON.stringify(next));
        var boot = getBoot();
        if (boot.user) boot.user.theme = next;
        applyConfigToDom(getEffectiveConfig());
        syncDrawerControls();
        if (isLoggedIn()) sendCloudPrefs({ theme: next, replaceTheme: true });
      });
      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'td-btn td-btn-danger';
      delBtn.textContent = '删';
      delBtn.addEventListener('click', function() {
        var nextList = getPresets();
        nextList.splice(idx, 1);
        savePresetsList(nextList);
      });
      actions.appendChild(applyBtn);
      actions.appendChild(delBtn);

      row.appendChild(nameWrap);
      row.appendChild(actions);
      listEl.appendChild(row);
    });
  }

  function syncDrawerControls() {
    var drawer = document.getElementById('siteThemeDrawer');
    if (!drawer) return;
    var cfg = getEffectiveConfig();

    var mark = function(selector, attr, val) {
      var els = drawer.querySelectorAll(selector);
      for (var i = 0; i < els.length; i++) {
        els[i].classList.toggle('is-active', els[i].getAttribute(attr) === String(val));
      }
    };

    mark('[data-td-mode]', 'data-td-mode', cfg.mode);
    mark('[data-td-preset]', 'data-td-preset', cfg.preset);
    mark('[data-td-radius]', 'data-td-radius', cfg.radius);
    mark('[data-td-density]', 'data-td-density', cfg.density);
    mark('[data-td-width]', 'data-td-width', cfg.contentWidth);
    mark('[data-td-nav]', 'data-td-nav', cfg.navStyle);
    mark('[data-td-motion]', 'data-td-motion', cfg.motion);
    mark('[data-td-sidebar]', 'data-td-sidebar', cfg.adminSidebar);
    mark('[data-td-scale]', 'data-td-scale', cfg.fontScale);
    mark('[data-td-bgtype]', 'data-td-bgtype', cfg.bgType);
    mark('[data-td-accent]', 'data-td-accent', (cfg.accent || '').toLowerCase());
    mark('[data-td-grad]', 'data-td-grad', cfg.bgValue || 'slate');

    var picker = document.getElementById('tdAccentPicker');
    if (picker && /^#[0-9a-f]{6}$/i.test(cfg.accent)) picker.value = cfg.accent;
    var hexHint = document.getElementById('tdAccentHex');
    if (hexHint) hexHint.textContent = (cfg.accent || '#2563eb').toLowerCase();

    var scaleHint = document.getElementById('tdFontScaleHint');
    if (scaleHint) scaleHint.textContent = cfg.fontScale + '%';

    var fontSel = document.getElementById('tdFontSelect');
    if (fontSel) fontSel.value = cfg.font || 'default';

    var gradWrap = document.getElementById('tdBgGradWrap');
    var imgWrap = document.getElementById('tdBgImageWrap');
    var sliderWrap = document.getElementById('tdBgSliderWrap');
    if (gradWrap) gradWrap.classList.toggle('td-hidden', cfg.bgType !== 'gradient');
    if (imgWrap) imgWrap.classList.toggle('td-hidden', cfg.bgType !== 'image');
    if (sliderWrap) sliderWrap.classList.toggle('td-hidden', cfg.bgType === 'solid');

    var imgUrl = document.getElementById('tdBgImageUrl');
    if (imgUrl && cfg.bgType === 'image' && document.activeElement !== imgUrl) {
      imgUrl.value = cfg.bgValue || '';
    }
    var op = document.getElementById('tdBgOpacity');
    var opHint = document.getElementById('tdBgOpacityHint');
    if (op) op.value = String(cfg.bgOpacity);
    if (opHint) opHint.textContent = cfg.bgOpacity + '%';
    var bl = document.getElementById('tdBgBlur');
    var blHint = document.getElementById('tdBgBlurHint');
    if (bl) bl.value = String(cfg.bgBlur);
    if (blHint) blHint.textContent = cfg.bgBlur + 'px';
  }

  function openDrawer() {
    ensureDrawer();
    syncDrawerControls();
    var drawer = document.getElementById('siteThemeDrawer');
    var backdrop = document.getElementById('siteThemeBackdrop');
    if (drawer) drawer.classList.add('is-open');
    if (backdrop) backdrop.classList.add('is-open');
  }

  function closeDrawer() {
    var drawer = document.getElementById('siteThemeDrawer');
    var backdrop = document.getElementById('siteThemeBackdrop');
    if (drawer) drawer.classList.remove('is-open');
    if (backdrop) backdrop.classList.remove('is-open');
  }

  function bindDrawerEvents(drawer, backdrop) {
    backdrop.addEventListener('click', closeDrawer);
    var closeBtn = document.getElementById('siteThemeClose');
    var doneBtn = document.getElementById('tdDoneBtn');
    if (closeBtn) closeBtn.addEventListener('click', closeDrawer);
    if (doneBtn) doneBtn.addEventListener('click', closeDrawer);

    drawer.addEventListener('click', function(e) {
      var target = e.target;
      if (!target || !target.closest) return;

      var langBtn = target.closest('[data-lang-option]');
      if (langBtn) { applySiteLang(langBtn.getAttribute('data-lang-option')); return; }

      var modeBtn = target.closest('[data-td-mode]');
      if (modeBtn) { savePatch({ mode: modeBtn.getAttribute('data-td-mode') }); return; }

      var presetBtn = target.closest('[data-td-preset]');
      if (presetBtn) {
        var nextPreset = presetBtn.getAttribute('data-td-preset');
        var patch = { preset: nextPreset };
        if (nextPreset === 'anime') patch.accent = '#ec4899';
        else if (nextPreset === 'enterprise') patch.accent = '#2563eb';
        else if (nextPreset === 'editorial') patch.accent = '#4f46e5';
        else if (nextPreset === 'glass') patch.accent = '#0891b2';
        savePatch(patch);
        return;
      }

      var accentBtn = target.closest('[data-td-accent]');
      if (accentBtn) { savePatch({ accent: accentBtn.getAttribute('data-td-accent') }); return; }

      var radiusBtn = target.closest('[data-td-radius]');
      if (radiusBtn) { savePatch({ radius: radiusBtn.getAttribute('data-td-radius') }); return; }

      var densityBtn = target.closest('[data-td-density]');
      if (densityBtn) { savePatch({ density: densityBtn.getAttribute('data-td-density') }); return; }

      var widthBtn = target.closest('[data-td-width]');
      if (widthBtn) { savePatch({ contentWidth: widthBtn.getAttribute('data-td-width') }); return; }

      var navBtn = target.closest('[data-td-nav]');
      if (navBtn) { savePatch({ navStyle: navBtn.getAttribute('data-td-nav') }); return; }

      var motionBtn = target.closest('[data-td-motion]');
      if (motionBtn) { savePatch({ motion: motionBtn.getAttribute('data-td-motion') }); return; }

      var sidebarBtn = target.closest('[data-td-sidebar]');
      if (sidebarBtn) { savePatch({ adminSidebar: sidebarBtn.getAttribute('data-td-sidebar') }); return; }

      var scaleBtn = target.closest('[data-td-scale]');
      if (scaleBtn) { savePatch({ fontScale: scaleBtn.getAttribute('data-td-scale') }); return; }

      var bgTypeBtn = target.closest('[data-td-bgtype]');
      if (bgTypeBtn) {
        var nextType = bgTypeBtn.getAttribute('data-td-bgtype');
        savePatch({ bgType: nextType, bgValue: nextType === 'gradient' ? 'slate' : (nextType === 'image' ? (document.getElementById('tdBgImageUrl') ? document.getElementById('tdBgImageUrl').value.trim() : '') : '') });
        return;
      }

      var gradBtn = target.closest('[data-td-grad]');
      if (gradBtn) { savePatch({ bgType: 'gradient', bgValue: gradBtn.getAttribute('data-td-grad') }); return; }
    });

    var picker = document.getElementById('tdAccentPicker');
    if (picker) {
      picker.addEventListener('input', function() { savePatch({ accent: picker.value }); });
    }

    var fontSel = document.getElementById('tdFontSelect');
    if (fontSel) {
      fontSel.addEventListener('change', function() {
        savePatch({ font: fontSel.value });
        if (typeof window.setSiteFont === 'function') window.setSiteFont(fontSel.value);
      });
    }

    var bgApply = document.getElementById('tdBgApplyBtn');
    if (bgApply) {
      bgApply.addEventListener('click', function() {
        var val = (document.getElementById('tdBgImageUrl').value || '').trim();
        savePatch({ bgType: 'image', bgValue: val });
      });
    }

    var opInput = document.getElementById('tdBgOpacity');
    if (opInput) {
      opInput.addEventListener('input', function() { savePatch({ bgOpacity: parseInt(opInput.value, 10) }); });
    }
    var blInput = document.getElementById('tdBgBlur');
    if (blInput) {
      blInput.addEventListener('input', function() { savePatch({ bgBlur: parseInt(blInput.value, 10) }); });
    }

    var savePresetBtn = document.getElementById('tdSavePresetBtn');
    if (savePresetBtn) {
      savePresetBtn.addEventListener('click', function() {
        var nameInput = document.getElementById('tdPresetName');
        var name = (nameInput.value || '').trim();
        if (!name) {
          nameInput.focus();
          return;
        }
        var list = getPresets();
        list.unshift({
          id: 'p_' + Date.now(),
          name: name.slice(0, 32),
          config: getUserPatch(),
          updatedAt: new Date().toISOString()
        });
        if (list.length > 8) list = list.slice(0, 8);
        nameInput.value = '';
        savePresetsList(list);
      });
    }

    var exportBtn = document.getElementById('tdExportBtn');
    if (exportBtn) {
      exportBtn.addEventListener('click', function() {
        var data = {
          version: 1,
          theme: getEffectiveConfig(),
          exportedAt: new Date().toISOString()
        };
        var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = 'this-web-theme.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      });
    }

    var importBtn = document.getElementById('tdImportBtn');
    var importFile = document.getElementById('tdImportFile');
    if (importBtn && importFile) {
      importBtn.addEventListener('click', function() { importFile.click(); });
      importFile.addEventListener('change', function() {
        var file = importFile.files && importFile.files[0];
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function() {
          try {
            var parsed = JSON.parse(String(reader.result || '{}'));
            var cfg = parsed.theme || parsed;
            if (cfg && typeof cfg === 'object') {
              savePatch(cfg, true);
            }
          } catch (err) {
            setDrawerStatus('JSON 解析失败', 'is-error');
          }
          importFile.value = '';
        };
        reader.readAsText(file);
      });
    }

    var applyCssBtn = document.getElementById('tdApplyCssBtn');
    var clearCssBtn = document.getElementById('tdClearCssBtn');
    var cssInput = document.getElementById('tdCustomCssInput');
    if (applyCssBtn && cssInput) {
      applyCssBtn.addEventListener('click', function() {
        var css = cssInput.value || '';
        var styleEl = document.getElementById('user-custom-css');
        if (styleEl) styleEl.textContent = css;
        sendCloudPrefs({ customCss: css }, function(ok, user) {
          if (ok && user && styleEl) {
            styleEl.textContent = user.customCss || '';
            cssInput.value = user.customCss || '';
          }
        });
      });
    }
    if (clearCssBtn && cssInput) {
      clearCssBtn.addEventListener('click', function() {
        cssInput.value = '';
        var styleEl = document.getElementById('user-custom-css');
        if (styleEl) styleEl.textContent = '';
        sendCloudPrefs({ customCss: '' });
      });
    }

    var resetBtn = document.getElementById('tdResetBtn');
    if (resetBtn) resetBtn.addEventListener('click', resetTheme);
  }

  // ============ 触发器绑定 ============
  function initSettingsTriggers() {
    document.addEventListener('click', function(e) {
      var btn = e.target && e.target.closest ? e.target.closest('[data-settings-btn]') : null;
      if (btn) {
        e.preventDefault();
        e.stopPropagation();
        var legacyPanel = document.getElementById('settingsPanel');
        if (legacyPanel) legacyPanel.setAttribute('hidden', '');
        openDrawer();
      }
    });
    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape') closeDrawer();
    });
  }

  // 跨标签页实时同步
  window.addEventListener('storage', function(e) {
    if (e.key === CUSTOM_KEY || e.key === THEME_KEY || e.key === FONT_KEY) {
      applyConfigToDom(getEffectiveConfig());
      syncDrawerControls();
    } else if (e.key === LANG_KEY) {
      applySiteLang(getLang());
    }
  });

  // 跟随系统明暗变化
  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onSchemeChange = function() {
      if (getEffectiveConfig().mode === 'system') {
        applyConfigToDom(getEffectiveConfig());
      }
    };
    if (mq.addEventListener) mq.addEventListener('change', onSchemeChange);
    else if (mq.addListener) mq.addListener(onSchemeChange);
  }

  // 初始同步一次（零闪烁脚本已处理首屏，此处确保组件状态对齐）
  applyConfigToDom(getEffectiveConfig());

  function onReady() {
    applySiteLang(getLang());
    initSettingsTriggers();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onReady);
  } else {
    onReady();
  }

  // 暴露公共 API
  window.SiteTheme = {
    getConfig: getEffectiveConfig,
    getSiteDefaults: getSiteDefaults,
    savePatch: savePatch,
    reset: resetTheme,
    openDrawer: openDrawer,
    closeDrawer: closeDrawer,
    palette: ACCENT_PALETTE,
    presets: STYLE_PRESETS,
    toggleMode: function() {
      var dark = document.documentElement.getAttribute('data-theme') === 'dark';
      applySiteTheme(dark ? 'light' : 'dark');
    }
  };
  window.SiteSettings = {
    getTheme: getTheme,
    applyTheme: applySiteTheme,
    getLang: getLang,
    applyLang: applySiteLang,
    t: translate
  };
  window.applySiteTheme = applySiteTheme;
  window.applySiteLang = applySiteLang;
  window.getSiteLang = getLang;
  window.siteI18n = translate;
})();
