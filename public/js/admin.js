// 后台管理公共脚本
// 由 views/admin/layout.ejs 在页面内容（<%- body %>）之后加载。
// 媒体选择器由各编辑器视图（article-editor / page-editor）内联实现，此处不再提供，
// 避免与本文件同名函数相互覆盖。
// 通用工具（escapeHtml / showToast / copyToClipboard / withButtonLoading 等）位于 utils.js，先于本文件加载。

// ============ 管理员重置用户密码 ============
function resetPassword(userId, username, btn) {
  if (!confirm('确定要重置用户 "' + username + '" 的密码吗？\n重置后用户将收到随机密码，下次登录需要修改密码。')) {
    return;
  }

  var request = function() {
    return fetch('/auth/admin-reset-password/' + userId, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    })
      .then(function(response) {
        // 非 JSON 响应（如网关错误页）按空对象处理，统一走失败分支
        return response.json().catch(function() { return {}; });
      })
      .then(function(data) {
        if (data.success) {
          if (data.tempPassword) {
            alert('密码已重置成功！\n\n用户名: ' + data.username + '\n一次性临时密码: ' + data.tempPassword + '\n\n请妥善转告该用户，首次登录时系统会要求修改密码。');
          } else {
            showToast('密码已重置成功！\n\n用户名: ' + data.username + '\n\n请通知该用户使用「找回密码」功能设置新密码。', 'success');
          }
        } else {
          showToast('重置失败: ' + (data.error || '未知错误'), 'error');
        }
      })
      .catch(function(err) {
        showToast('网络错误: ' + err.message, 'error');
      });
  };

  if (btn) {
    withButtonLoading(btn, '重置中...', request);
  } else {
    request();
  }
}

function resetPasswordFromBtn(el) {
  resetPassword(parseInt(el.getAttribute('data-user-id'), 10), el.getAttribute('data-username'), el);
}

// ============ 管理员手动创建账户 ============
function openCreateUserModal() {
  var modal = document.getElementById('create-user-modal');
  if (!modal) return;

  ['new-username', 'new-email', 'new-password'].forEach(function(id) {
    var input = document.getElementById(id);
    if (input) input.value = '';
  });
  var roleSelect = document.getElementById('new-role');
  if (roleSelect) roleSelect.value = 'user';
  hideCreateUserError();

  var submitBtn = document.getElementById('submit-create-user');
  if (submitBtn) {
    submitBtn.disabled = false;
    submitBtn.textContent = '创建账户';
  }
  modal.style.display = 'flex';
}

function closeCreateUserModal() {
  var modal = document.getElementById('create-user-modal');
  if (modal) {
    modal.style.display = 'none';
  }
}

function showCreateUserError(message) {
  var errorDiv = document.getElementById('create-user-error');
  if (errorDiv) {
    errorDiv.textContent = message;
    errorDiv.style.display = 'block';
  }
}

function hideCreateUserError() {
  var errorDiv = document.getElementById('create-user-error');
  if (errorDiv) {
    errorDiv.style.display = 'none';
    errorDiv.textContent = '';
  }
}

function submitCreateUser() {
  var username = document.getElementById('new-username').value.trim();
  var email = document.getElementById('new-email').value.trim();
  var password = document.getElementById('new-password').value;
  var role = document.getElementById('new-role').value;

  // 前端验证
  if (!username) {
    showCreateUserError('请输入用户名');
    document.getElementById('new-username').focus();
    return;
  }
  if (username.length < 3) {
    showCreateUserError('用户名至少3个字符');
    document.getElementById('new-username').focus();
    return;
  }
  if (!password) {
    showCreateUserError('请输入密码');
    document.getElementById('new-password').focus();
    return;
  }
  if (password.length < 6) {
    showCreateUserError('密码至少6位');
    document.getElementById('new-password').focus();
    return;
  }

  hideCreateUserError();

  withButtonLoading(document.getElementById('submit-create-user'), '创建中...', function() {
    return fetch('/admin/users/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username, email: email, password: password, role: role })
    })
      .then(function(response) {
        return response.json().catch(function() { return {}; }).then(function(data) {
          if (!response.ok) {
            throw new Error(data.error || '创建失败 (HTTP ' + response.status + ')');
          }
          return data;
        });
      })
      .then(function(data) {
        if (data.success) {
          showToast('账户创建成功！\n\n用户名: ' + username + '\n角色: ' +
            (role === 'admin' ? '管理员' : role === 'visitor' ? '访客' : '用户'), 'success');
          closeCreateUserModal();
          // 刷新页面显示新用户
          location.reload();
        } else {
          showCreateUserError(data.error || '创建失败');
        }
      })
      .catch(function(err) {
        showCreateUserError(err.message || '网络错误，请重试');
      });
  });
}

// 点击模态框遮罩关闭（全局注册一次，不覆盖 window.onclick，避免与视图脚本冲突）
document.addEventListener('click', function(event) {
  var userModal = document.getElementById('create-user-modal');
  if (userModal && event.target === userModal) {
    closeCreateUserModal();
  }
});

// ============ 后台现代化 Shell：折叠侧边栏 / 收藏夹 / 分组折叠 / 面包屑 / Ctrl+K 命令面板 ============
(function() {
  var COLLAPSE_KEY = 'admin_sidebar_collapsed';
  var GROUPS_KEY = 'admin_nav_collapsed_groups';
  var PINNED_KEY = 'admin_nav_pinned';

  var ADMIN_SVG_PATHS = {
    'dashboard': '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
    'chart': '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
    'list': '<rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
    'server': '<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/>',
    'file': '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
    'edit': '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>',
    'book': '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
    'message': '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    'sparkles': '<path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/>',
    'image': '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
    'bot': '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
    'table': '<path d="M12 3v18"/><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/>',
    'music': '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    'mail': '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
    'gallery': '<path d="M18 22H4a2 2 0 0 1-2-2V6"/><path d="m22 13-1.296-1.296a2.41 2.41 0 0 0-3.408 0L11 18"/><circle cx="12" cy="8" r="2"/><rect width="16" height="16" x="6" y="2" rx="2"/>',
    'link': '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/>',
    'users': '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    'shield': '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    'check': '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    'key': '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
    'settings': '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    'palette': '<circle cx="13.5" cy="6.5" r=".5"/><circle cx="17.5" cy="10.5" r=".5"/><circle cx="8.5" cy="7.5" r=".5"/><circle cx="6.5" cy="12.5" r=".5"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/>',
    'refresh': '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    'database': '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
    'wrench': '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    'box': '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    'alert': '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    'sun': '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
    'moon': '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    'sliders': '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="2" y1="14" x2="6" y2="14"/><line x1="10" y1="8" x2="14" y2="8"/><line x1="18" y1="16" x2="22" y2="16"/>',
    'external': '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
    'bell': '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    'pin': '<line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/>',
    'pin-off': '<line x1="2" y1="2" x2="22" y2="22"/><line x1="12" y1="17" x2="12" y2="22"/><path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17h14v-1.76"/><path d="M15 9.34V6h1a2 2 0 0 0 0-4H7.89"/>',
    'dot': '<circle cx="12" cy="12" r="3"/>'
  };

  function renderSvgIcon(name, cls) {
    var body = ADMIN_SVG_PATHS[name] || ADMIN_SVG_PATHS.dot;
    return '<svg class="' + (cls || 'ui-icon') + '" viewBox="0 0 24 24" aria-hidden="true">' + body + '</svg>';
  }

  function getBootNav() {
    var b = window.__THEME_BOOTSTRAP__ || {};
    return (b.user && b.user.adminNav) ? b.user.adminNav : null;
  }

  function readJsonLocal(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      return parsed !== null && typeof parsed === 'object' ? parsed : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeLocal(key, val) {
    try { localStorage.setItem(key, val); } catch (e) { /* ignore */ }
  }

  function syncNavToCloud(patch) {
    var b = window.__THEME_BOOTSTRAP__ || {};
    if (!b.loggedIn) return;
    b.user = b.user || { theme: {}, presets: [], adminNav: {} };
    b.user.adminNav = Object.assign({}, b.user.adminNav || {}, patch);
    fetch('/api/theme-prefs', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ adminNav: b.user.adminNav })
    }).catch(function() { /* ignore */ });
  }

  function getCollapsedGroups() {
    var nav = getBootNav();
    var local = readJsonLocal(GROUPS_KEY, null);
    if (Array.isArray(local)) return local;
    return (nav && Array.isArray(nav.collapsedGroups)) ? nav.collapsedGroups : [];
  }

  function getPinnedPaths() {
    var nav = getBootNav();
    var local = readJsonLocal(PINNED_KEY, null);
    if (Array.isArray(local)) return local;
    return (nav && Array.isArray(nav.pinned)) ? nav.pinned : [];
  }

  function initAdminShell() {
    var root = document.documentElement;
    var sidebar = document.getElementById('adminSidebar');
    var backdrop = document.getElementById('adminSidebarBackdrop');
    var collapseBtn = document.getElementById('adminSidebarCollapseBtn');
    var mobileBtn = document.getElementById('adminMobileMenuBtn');
    var quickThemeBtn = document.getElementById('adminQuickThemeBtn');

    if (!sidebar) return;

    // 1. 桌面端侧边栏折叠
    if (collapseBtn) {
      collapseBtn.addEventListener('click', function() {
        var next = root.getAttribute('data-admin-collapsed') !== '1';
        if (next) root.setAttribute('data-admin-collapsed', '1');
        else root.removeAttribute('data-admin-collapsed');
        writeLocal(COLLAPSE_KEY, next ? '1' : '0');
        syncNavToCloud({ collapsed: next });
      });
    }

    // 2. 移动端抽屉菜单
    function closeMobileDrawer() {
      sidebar.classList.remove('is-mobile-open');
      if (backdrop) backdrop.classList.remove('is-open');
    }
    if (mobileBtn) {
      mobileBtn.addEventListener('click', function() {
        var open = !sidebar.classList.contains('is-mobile-open');
        sidebar.classList.toggle('is-mobile-open', open);
        if (backdrop) backdrop.classList.toggle('is-open', open);
      });
    }
    if (backdrop) backdrop.addEventListener('click', closeMobileDrawer);

    // 3. 顶栏快速切换浅色/深色
    if (quickThemeBtn) {
      var updateIcon = function() {
        var isDark = root.getAttribute('data-theme') === 'dark';
        quickThemeBtn.innerHTML = renderSvgIcon(isDark ? 'sun' : 'moon', 'ui-icon');
        quickThemeBtn.title = isDark ? '切换为浅色模式' : '切换为深色模式';
      };
      updateIcon();
      quickThemeBtn.addEventListener('click', function() {
        if (window.SiteTheme && typeof window.SiteTheme.toggleMode === 'function') {
          window.SiteTheme.toggleMode();
        } else {
          var isDark = root.getAttribute('data-theme') === 'dark';
          if (isDark) root.removeAttribute('data-theme');
          else root.setAttribute('data-theme', 'dark');
        }
        updateIcon();
      });
      document.addEventListener('site-theme-change', updateIcon);
    }

    // 4. 分组折叠
    var collapsedGroups = getCollapsedGroups();
    var groups = sidebar.querySelectorAll('.nav-group[data-group]');
    for (var i = 0; i < groups.length; i++) {
      (function(grp) {
        var key = grp.getAttribute('data-group');
        var title = grp.querySelector('.nav-group-title');
        if (!title) return;
        if (collapsedGroups.indexOf(key) !== -1) {
          // 当前组包含激活项时强制展开，避免隐藏当前位置
          if (!grp.querySelector('a.active')) grp.classList.add('is-collapsed');
        }
        title.addEventListener('click', function() {
          grp.classList.toggle('is-collapsed');
          var nextList = [];
          var allGrps = sidebar.querySelectorAll('.nav-group[data-group]');
          for (var k = 0; k < allGrps.length; k++) {
            if (allGrps[k].classList.contains('is-collapsed')) {
              nextList.push(allGrps[k].getAttribute('data-group'));
            }
          }
          writeLocal(GROUPS_KEY, JSON.stringify(nextList));
          syncNavToCloud({ collapsedGroups: nextList });
        });
      })(groups[i]);
    }

    // 5. 常用收藏置顶（在每个菜单项右侧注入 ☆/★）
    var allLinks = sidebar.querySelectorAll('.nav-group[data-group] li a');
    var linkMetaMap = {};

    function renderPinned() {
      var pinnedGroup = document.getElementById('adminPinnedGroup');
      var pinnedList = document.getElementById('adminPinnedList');
      if (!pinnedGroup || !pinnedList) return;
      var pinned = getPinnedPaths();
      pinnedList.innerHTML = '';
      var count = 0;
      pinned.forEach(function(href) {
        var meta = linkMetaMap[href];
        if (!meta) return;
        var li = document.createElement('li');
        var a = document.createElement('a');
        a.href = href;
        if (meta.active) a.className = 'active';
        a.title = meta.label;
        a.innerHTML = '<span class="nav-ico">' + renderSvgIcon(meta.icon) + '</span><span class="nav-txt">' + escapeHtml(meta.label) + '</span>';
        var unpin = document.createElement('button');
        unpin.type = 'button';
        unpin.className = 'nav-pin-btn is-pinned';
        unpin.innerHTML = renderSvgIcon('pin-off', 'ui-icon ui-icon--xs');
        unpin.title = '取消收藏';
        unpin.setAttribute('aria-label', '取消收藏');
        unpin.addEventListener('click', function(e) {
          e.preventDefault();
          e.stopPropagation();
          togglePin(href);
        });
        li.appendChild(a);
        li.appendChild(unpin);
        pinnedList.appendChild(li);
        count++;
      });
      pinnedGroup.hidden = count === 0;
      // 同步原菜单星标状态
      var starBtns = sidebar.querySelectorAll('.nav-group[data-group] .nav-pin-btn');
      for (var s = 0; s < starBtns.length; s++) {
        var h = starBtns[s].getAttribute('data-pin-href');
        var isPin = pinned.indexOf(h) !== -1;
        starBtns[s].classList.toggle('is-pinned', isPin);
        starBtns[s].innerHTML = renderSvgIcon(isPin ? 'pin-off' : 'pin', 'ui-icon ui-icon--xs');
        starBtns[s].title = isPin ? '取消收藏' : '置顶到常用收藏';
        starBtns[s].setAttribute('aria-label', isPin ? '取消收藏' : '置顶到常用收藏');
      }
    }

    function togglePin(href) {
      var list = getPinnedPaths().slice();
      var idx = list.indexOf(href);
      if (idx !== -1) list.splice(idx, 1);
      else if (list.length < 12) list.push(href);
      writeLocal(PINNED_KEY, JSON.stringify(list));
      syncNavToCloud({ pinned: list });
      renderPinned();
    }

    for (var j = 0; j < allLinks.length; j++) {
      (function(a) {
        var href = a.getAttribute('href');
        var label = a.getAttribute('data-nav-label') || a.textContent.trim();
        var icon = a.getAttribute('data-nav-icon') || 'dot';
        a.title = label;
        if (href && /^\/(admin|permissions)(\/[\w\-/]*)?$/.test(href)) {
          linkMetaMap[href] = { label: label, icon: icon, active: a.classList.contains('active') };
          var li = a.parentElement;
          if (li && !li.querySelector('.nav-pin-btn')) {
            var pin = document.createElement('button');
            pin.type = 'button';
            pin.className = 'nav-pin-btn';
            pin.setAttribute('data-pin-href', href);
            pin.innerHTML = renderSvgIcon('pin', 'ui-icon ui-icon--xs');
            pin.title = '置顶到常用收藏';
            pin.setAttribute('aria-label', '置顶到常用收藏');
            pin.addEventListener('click', function(e) {
              e.preventDefault();
              e.stopPropagation();
              togglePin(href);
            });
            li.appendChild(pin);
          }
        }
      })(allLinks[j]);
    }
    renderPinned();

    // 6. 自动生成面包屑导航
    var breadcrumb = document.getElementById('adminBreadcrumb');
    if (breadcrumb) {
      var activeLink = sidebar.querySelector('.nav-group[data-group] li a.active');
      var parts = ['<a href="/admin">后台管理</a>'];
      if (activeLink) {
        var parentGrp = activeLink.closest('.nav-group');
        var grpTitleEl = parentGrp ? parentGrp.querySelector('.nav-group-title span') : null;
        var grpLabel = grpTitleEl ? grpTitleEl.textContent.trim() : '';
        var pageLabel = activeLink.getAttribute('data-nav-label') || activeLink.textContent.trim();
        if (grpLabel) {
          parts.push('<span class="bc-sep">/</span><span class="bc-grp">' + escapeHtml(grpLabel) + '</span>');
        }
        parts.push('<span class="bc-sep">/</span><strong class="bc-cur">' + escapeHtml(pageLabel) + '</strong>');
      } else {
        var h1 = document.querySelector('.admin-page .page-header h1, .dashboard h1');
        if (h1 && h1.textContent.trim()) {
          parts.push('<span class="bc-sep">/</span><strong class="bc-cur">' + escapeHtml(h1.textContent.trim()) + '</strong>');
        }
      }
      breadcrumb.innerHTML = parts.join('');
    }

    // 7. Ctrl+K 全局命令跳转面板
    initCommandPalette(allLinks);
  }

  function initCommandPalette(sidebarLinks) {
    var modal = document.getElementById('adminCmdModal');
    var trigger = document.getElementById('adminCmdTrigger');
    var backdrop = document.getElementById('adminCmdBackdrop');
    var input = document.getElementById('adminCmdInput');
    var listEl = document.getElementById('adminCmdList');
    if (!modal || !input || !listEl) return;

    var items = [];
    for (var i = 0; i < sidebarLinks.length; i++) {
      var a = sidebarLinks[i];
      var grp = a.closest('.nav-group');
      var grpEl = grp ? grp.querySelector('.nav-group-title span') : null;
      items.push({
        icon: a.getAttribute('data-nav-icon') || 'dot',
        title: a.getAttribute('data-nav-label') || a.textContent.trim(),
        group: grpEl ? grpEl.textContent.trim() : '导航',
        href: a.getAttribute('href')
      });
    }
    // 补充系统设置各子 Tab 快捷跳转
    if (document.querySelector('a[href="/admin/settings/basic"]')) {
      var extraSettings = [
        { icon: 'settings', title: '基础与备案设置', group: '系统设置', href: '/admin/settings/basic' },
        { icon: 'palette', title: '外观与主题工坊', group: '系统设置', href: '/admin/settings/appearance' },
        { icon: 'mail', title: '邮件 SMTP 配置', group: '系统设置', href: '/admin/settings/smtp' },
        { icon: 'key', title: '第三方登录 OAuth', group: '系统设置', href: '/admin/settings/oauth' },
        { icon: 'file', title: '协议与隐私政策', group: '系统设置', href: '/admin/settings/agreement' },
        { icon: 'bell', title: '弹窗通知设置', group: '系统设置', href: '/admin/settings/popup' },
        { icon: 'server', title: 'CDN 与高级总览', group: '系统设置', href: '/admin/settings' }
      ];
      extraSettings.forEach(function(es) {
        if (!items.some(function(it) { return it.href === es.href; })) items.push(es);
      });
    }
    // 快捷动作
    items.push({
      icon: 'moon',
      title: '切换浅色 / 深色模式',
      group: '快捷操作',
      action: function() { if (window.SiteTheme) window.SiteTheme.toggleMode(); }
    });
    items.push({
      icon: 'sliders',
      title: '打开个人外观自定义抽屉',
      group: '快捷操作',
      action: function() { if (window.SiteTheme) window.SiteTheme.openDrawer(); }
    });
    items.push({
      icon: 'external',
      title: '打开前台网站',
      group: '快捷操作',
      href: '/'
    });

    var filtered = items.slice();
    var activeIdx = 0;

    function render() {
      listEl.innerHTML = '';
      if (!filtered.length) {
        var empty = document.createElement('li');
        empty.className = 'admin-cmd-empty';
        empty.textContent = '未找到匹配的页面或操作';
        listEl.appendChild(empty);
        return;
      }
      filtered.forEach(function(it, idx) {
        var li = document.createElement('li');
        li.className = 'admin-cmd-item' + (idx === activeIdx ? ' is-selected' : '');
        li.innerHTML = '<span class="cmd-ico">' + renderSvgIcon(it.icon) + '</span>'
          + '<span class="cmd-title">' + escapeHtml(it.title) + '</span>'
          + '<span class="cmd-group">' + escapeHtml(it.group) + '</span>';
        li.addEventListener('mouseenter', function() {
          activeIdx = idx;
          updateSelected();
        });
        li.addEventListener('click', function() {
          executeItem(it);
        });
        listEl.appendChild(li);
      });
    }

    function updateSelected() {
      var rows = listEl.querySelectorAll('.admin-cmd-item');
      for (var r = 0; r < rows.length; r++) {
        rows[r].classList.toggle('is-selected', r === activeIdx);
      }
      if (rows[activeIdx] && rows[activeIdx].scrollIntoView) {
        rows[activeIdx].scrollIntoView({ block: 'nearest' });
      }
    }

    function executeItem(it) {
      if (!it) return;
      closeCmd();
      if (typeof it.action === 'function') it.action();
      else if (it.href) window.location.href = it.href;
    }

    function openCmd() {
      modal.hidden = false;
      input.value = '';
      filtered = items.slice();
      activeIdx = 0;
      render();
      setTimeout(function() { input.focus(); }, 10);
    }

    function closeCmd() {
      modal.hidden = true;
    }

    if (trigger) trigger.addEventListener('click', openCmd);
    if (backdrop) backdrop.addEventListener('click', closeCmd);

    input.addEventListener('input', function() {
      var q = input.value.trim().toLowerCase();
      filtered = !q ? items.slice() : items.filter(function(it) {
        return it.title.toLowerCase().indexOf(q) !== -1
          || it.group.toLowerCase().indexOf(q) !== -1
          || (it.href && it.href.toLowerCase().indexOf(q) !== -1);
      });
      activeIdx = 0;
      render();
    });

    input.addEventListener('keydown', function(e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (filtered.length) { activeIdx = (activeIdx + 1) % filtered.length; updateSelected(); }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (filtered.length) { activeIdx = (activeIdx - 1 + filtered.length) % filtered.length; updateSelected(); }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        executeItem(filtered[activeIdx]);
      } else if (e.key === 'Escape') {
        closeCmd();
      }
    });

    document.addEventListener('keydown', function(e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (modal.hidden) openCmd();
        else closeCmd();
      } else if (e.key === 'Escape' && !modal.hidden) {
        closeCmd();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAdminShell);
  } else {
    initAdminShell();
  }
})();
