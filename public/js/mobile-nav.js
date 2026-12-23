/**
 * 全站移动端交互增强（抽屉导航 + 表格自动标注 data-label + visualViewport 软键盘适配）
 */
(function (global) {
  'use strict';

  // 1. visualViewport 动态高度变量（防止手机软键盘弹出时遮挡底部输入栏）
  function syncViewportHeight() {
    var root = document.documentElement;
    if (!root) return;
    var h = (global.visualViewport && global.visualViewport.height) || global.innerHeight;
    if (h > 0) root.style.setProperty('--app-vvh', Math.round(h) + 'px');
  }

  if (global.visualViewport) {
    global.visualViewport.addEventListener('resize', syncViewportHeight);
    global.visualViewport.addEventListener('scroll', syncViewportHeight);
  }
  global.addEventListener('resize', syncViewportHeight);
  syncViewportHeight();

  // 2. 前台汉堡抽屉 + 遮罩联动
  function initFrontendDrawer() {
    var btn = document.getElementById('mobileMenuBtn');
    var nav = document.getElementById('navMain');
    var backdrop = document.getElementById('mobileDrawerBackdrop');
    if (!btn || !nav) return;

    var header = nav.closest('header');

    function setOpen(open) {
      nav.classList.toggle('mobile-open', open);
      if (header) header.classList.toggle('has-mobile-drawer', open);
      if (backdrop) backdrop.classList.toggle('is-open', open);
      btn.textContent = open ? '✕' : '☰';
      document.body.style.overflow = open ? 'hidden' : '';
    }

    if (btn.dataset.mobileBound !== '1') {
      btn.dataset.mobileBound = '1';
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        setOpen(!nav.classList.contains('mobile-open'));
      });
    }
    if (backdrop && backdrop.dataset.mobileBound !== '1') {
      backdrop.dataset.mobileBound = '1';
      backdrop.addEventListener('click', function () { setOpen(false); });
    }
    nav.querySelectorAll('a').forEach(function (a) {
      a.addEventListener('click', function () { setOpen(false); });
    });
  }

  // 3. 表格自动填充 data-label（供 mobile-polish.css 全量后台表格卡片化展示）
  function hydrateTable(table) {
    if (!table || table.classList.contains('no-mobile-card')) return;
    if (!table.classList.contains('mobile-card-table')) {
      table.classList.add('mobile-card-table');
    }
    var headers = [];
    table.querySelectorAll('thead th').forEach(function (th) {
      headers.push(String(th.textContent || '').replace(/\s+/g, ' ').trim());
    });
    table.querySelectorAll('tbody tr').forEach(function (tr) {
      var tds = tr.querySelectorAll('td');
      tds.forEach(function (td, idx) {
        var colspan = parseInt(td.getAttribute('colspan') || '1', 10);
        if (colspan > 1) {
          td.classList.add('mobile-card-empty');
          td.removeAttribute('data-label');
          return;
        }
        td.classList.remove('mobile-card-empty');
        var label = headers[idx] || '';
        if (!td.getAttribute('data-label')) {
          if (label) {
            td.setAttribute('data-label', label);
          } else if (td.querySelector('button, .btn')) {
            td.setAttribute('data-label', '操作');
          }
        }
        if (td.classList.contains('actions') || td.querySelectorAll('button, a.btn').length > 1) {
          td.classList.add('mobile-card-actions');
        }
      });
    });
  }

  function hydrateMobileTableLabels() {
    var selectors = [
      '#myApprovalsTable',
      '#pendingAppsTable',
      '#adminUsersPermTable',
      '.history-table',
      '.admin-table.mobile-card-table',
      '.admin-main table:not(.no-mobile-card)',
      '.admin-content-wrap table:not(.no-mobile-card)'
    ];
    var seen = new Set();
    document.querySelectorAll(selectors.join(',')).forEach(function (table) {
      if (seen.has(table)) return;
      seen.add(table);
      hydrateTable(table);
    });
  }

  var observerTimer = null;
  function observeAdminTables() {
    if (typeof MutationObserver === 'undefined') return;
    var root = document.querySelector('.admin-main') || document.querySelector('.admin-content-wrap');
    if (!root || root.dataset.mobileTableObserved === '1') return;
    root.dataset.mobileTableObserved = '1';
    var observer = new MutationObserver(function (mutations) {
      var hasTableChange = mutations.some(function (m) {
        return m.addedNodes && m.addedNodes.length > 0;
      });
      if (!hasTableChange) return;
      clearTimeout(observerTimer);
      observerTimer = setTimeout(hydrateMobileTableLabels, 60);
    });
    observer.observe(root, { childList: true, subtree: true });
  }

  function init() {
    initFrontendDrawer();
    hydrateMobileTableLabels();
    observeAdminTables();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  global.MobileNav = { hydrateMobileTableLabels: hydrateMobileTableLabels, syncViewportHeight: syncViewportHeight };
})(typeof window !== 'undefined' ? window : globalThis);
