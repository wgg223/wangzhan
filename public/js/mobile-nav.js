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

  // 3. 表格自动填充 data-label（供 mobile-polish.css 卡片化展示）
  function hydrateMobileTableLabels() {
    var selectors = ['#myApprovalsTable', '#pendingAppsTable', '#adminUsersPermTable', '.history-table', '.admin-table.mobile-card-table'];
    document.querySelectorAll(selectors.join(',')).forEach(function (table) {
      var headers = [];
      table.querySelectorAll('thead th').forEach(function (th) {
        headers.push(String(th.textContent || '').trim());
      });
      if (!headers.length) return;
      table.querySelectorAll('tbody tr').forEach(function (tr) {
        var tds = tr.querySelectorAll('td');
        tds.forEach(function (td, idx) {
          if (!td.getAttribute('data-label') && headers[idx]) {
            td.setAttribute('data-label', headers[idx]);
          }
        });
      });
    });
  }

  function init() {
    initFrontendDrawer();
    hydrateMobileTableLabels();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  global.MobileNav = { hydrateMobileTableLabels: hydrateMobileTableLabels, syncViewportHeight: syncViewportHeight };
})(typeof window !== 'undefined' ? window : globalThis);
