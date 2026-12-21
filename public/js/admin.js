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
        quickThemeBtn.textContent = isDark ? '☀️' : '🌙';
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
        a.innerHTML = '<span class="nav-ico">' + meta.icon + '</span><span class="nav-txt">' + escapeHtml(meta.label) + '</span>';
        var unpin = document.createElement('button');
        unpin.type = 'button';
        unpin.className = 'nav-pin-btn is-pinned';
        unpin.textContent = '★';
        unpin.title = '取消收藏';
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
        starBtns[s].textContent = isPin ? '★' : '☆';
        starBtns[s].title = isPin ? '取消收藏' : '置顶到常用收藏';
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
        var icon = a.getAttribute('data-nav-icon') || '•';
        a.title = label;
        if (href && /^\/(admin|permissions)(\/[\w\-/]*)?$/.test(href)) {
          linkMetaMap[href] = { label: label, icon: icon, active: a.classList.contains('active') };
          var li = a.parentElement;
          if (li && !li.querySelector('.nav-pin-btn')) {
            var pin = document.createElement('button');
            pin.type = 'button';
            pin.className = 'nav-pin-btn';
            pin.setAttribute('data-pin-href', href);
            pin.textContent = '☆';
            pin.title = '置顶到常用收藏';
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
        icon: a.getAttribute('data-nav-icon') || '📄',
        title: a.getAttribute('data-nav-label') || a.textContent.trim(),
        group: grpEl ? grpEl.textContent.trim() : '导航',
        href: a.getAttribute('href')
      });
    }
    // 补充系统设置各子 Tab 快捷跳转
    if (document.querySelector('a[href="/admin/settings/basic"]')) {
      var extraSettings = [
        { icon: '⚙️', title: '基础与备案设置', group: '系统设置', href: '/admin/settings/basic' },
        { icon: '🎨', title: '外观与主题工坊', group: '系统设置', href: '/admin/settings/appearance' },
        { icon: '📧', title: '邮件 SMTP 配置', group: '系统设置', href: '/admin/settings/smtp' },
        { icon: '🔗', title: '第三方登录 OAuth', group: '系统设置', href: '/admin/settings/oauth' },
        { icon: '📄', title: '协议与隐私政策', group: '系统设置', href: '/admin/settings/agreement' },
        { icon: '🪟', title: '弹窗通知设置', group: '系统设置', href: '/admin/settings/popup' },
        { icon: '🚀', title: 'CDN 与高级总览', group: '系统设置', href: '/admin/settings' }
      ];
      extraSettings.forEach(function(es) {
        if (!items.some(function(it) { return it.href === es.href; })) items.push(es);
      });
    }
    // 快捷动作
    items.push({
      icon: '🌗',
      title: '切换浅色 / 深色模式',
      group: '快捷操作',
      action: function() { if (window.SiteTheme) window.SiteTheme.toggleMode(); }
    });
    items.push({
      icon: '🎨',
      title: '打开个人外观自定义抽屉',
      group: '快捷操作',
      action: function() { if (window.SiteTheme) window.SiteTheme.openDrawer(); }
    });
    items.push({
      icon: '↗',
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
        li.innerHTML = '<span class="cmd-ico">' + it.icon + '</span>'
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
