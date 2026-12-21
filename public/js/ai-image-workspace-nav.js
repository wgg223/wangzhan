/**
 * AI 生图双工作区首次引导弹窗 & 顶栏偏好同步脚本
 * 挂载在 /ai-image（standard）和 /ai-canvas（canvas）两个页面。
 * - 读取页面 JSON（#ai-image-data / #ai-canvas-data）里的 uiPrefs
 * - 同步 localStorage['ai_image_ui_prefs_v1']
 * - 若未完成首次引导（!onboarded），自动弹出双卡片选择弹窗
 * - 点击顶栏 #aiwsPrefsBtn（⚙ 默认入口）随时可重新打开修改
 * - 保存时调用 POST /ai-image/api/ui-prefs；切换页面固定携带 ?stay=1 防循环
 */
(function () {
  'use strict';

  var LS_KEY = 'ai_image_ui_prefs_v1';

  function getCsrf() {
    var meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? (meta.getAttribute('content') || '') : '';
  }

  function detectCurrentPage() {
    return location.pathname.indexOf('/ai-canvas') === 0 ? 'canvas' : 'standard';
  }

  function readServerPrefs() {
    var el = document.getElementById('ai-image-data') || document.getElementById('ai-canvas-data');
    if (!el) return null;
    try {
      var parsed = JSON.parse(el.textContent || '{}');
      return parsed && parsed.uiPrefs ? parsed.uiPrefs : null;
    } catch (e) {
      return null;
    }
  }

  function writeLocalPrefs(prefs) {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(prefs));
    } catch (e) {
      // 忽略隐私模式配额错误
    }
  }

  function toast(msg, type) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg, type || 'info');
      return;
    }
    var el = document.createElement('div');
    el.textContent = msg;
    el.style.cssText = 'position:fixed;left:50%;bottom:30px;transform:translateX(-50%);z-index:9999;'
      + 'background:rgba(15,23,42,.92);color:#fff;padding:9px 16px;border-radius:9px;font-size:13px;';
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 2500);
  }

  function savePrefs(patch) {
    var headers = { 'Content-Type': 'application/json' };
    var token = getCsrf();
    if (token) headers['X-CSRF-Token'] = token;
    return fetch('/ai-image/api/ui-prefs', {
      method: 'POST',
      credentials: 'same-origin',
      headers: headers,
      body: JSON.stringify(patch)
    }).then(function (resp) {
      return resp.json().catch(function () { return {}; }).then(function (json) {
        if (!resp.ok || !json.success) {
          throw new Error(json.error || '保存偏好失败');
        }
        return json.data;
      });
    });
  }

  function createChooserModal(currentPage, prefs, onSaved) {
    var existing = document.getElementById('aiwsChooserModal');
    if (existing) existing.remove();

    var selected = (prefs && prefs.default_workspace) || currentPage;
    var autoRedirect = prefs && prefs.auto_redirect !== undefined ? Boolean(prefs.auto_redirect) : true;
    var isFirstTime = !(prefs && prefs.onboarded);

    var mask = document.createElement('div');
    mask.className = 'aiws-chooser-mask';
    mask.id = 'aiwsChooserModal';
    mask.innerHTML =
      '<div class="aiws-chooser-dialog" role="dialog" aria-modal="true" aria-labelledby="aiwsChooserTitle">' +
        '<div class="aiws-chooser-head">' +
          '<div>' +
            '<h2 class="aiws-chooser-title" id="aiwsChooserTitle">' +
              (isFirstTime ? '👋 选择你的 AI 生图默认工作区' : '⚙ 默认工作区入口设置') +
            '</h2>' +
            '<p class="aiws-chooser-sub">我们提供「标准工作台」与「创作画布」两个独立页面，随时可在顶栏无循环切换或修改默认入口。</p>' +
          '</div>' +
          '<button type="button" class="aiws-chooser-close" id="aiwsChooserClose" aria-label="关闭">✕</button>' +
        '</div>' +
        '<div class="aiws-chooser-cards">' +
          '<button type="button" class="aiws-mode-card" data-ws="standard">' +
            '<span class="aiws-mode-check">✓</span>' +
            '<div class="aiws-mode-preview aiws-mode-preview--std">' +
              '<div class="aiws-mock-sidebar"></div>' +
              '<div class="aiws-mock-grid"><span></span><span></span><span></span><span></span></div>' +
            '</div>' +
            '<div class="aiws-mode-card-title">' +
              '<span>🎨 标准生图工作台</span>' +
              '<span class="aiws-mode-badge">高效出图</span>' +
            '</div>' +
            '<div class="aiws-mode-desc">经典左控右显布局，适合快速文生图、图生图、多任务队列出图与视觉画廊管理。</div>' +
            '<div class="aiws-mode-tags"><span>可视化比例</span><span>并发队列</span><span>画廊收藏</span><span>做同款</span></div>' +
          '</button>' +
          '<button type="button" class="aiws-mode-card" data-ws="canvas">' +
            '<span class="aiws-mode-check">✓</span>' +
            '<div class="aiws-mode-preview aiws-mode-preview--canvas">' +
              '<span class="aiws-mock-node n1"></span>' +
              '<span class="aiws-mock-line l1"></span>' +
              '<span class="aiws-mock-node n2"></span>' +
              '<span class="aiws-mock-line l2"></span>' +
              '<span class="aiws-mock-node n3"></span>' +
            '</div>' +
            '<div class="aiws-mode-card-title">' +
              '<span>🧩 AI 创作画布</span>' +
              '<span class="aiws-mode-badge">深度编排</span>' +
            '</div>' +
            '<div class="aiws-mode-desc">无限节点画布，支持多参考图串联（最多 4 张）、自定义宽高、版本管理与团队协作。</div>' +
            '<div class="aiws-mode-tags"><span>节点编排</span><span>4 参考图</span><span>多人协作</span><span>自由缩放</span></div>' +
          '</button>' +
        '</div>' +
        '<div class="aiws-chooser-foot">' +
          '<label class="aiws-chooser-remember">' +
            '<input type="checkbox" id="aiwsRememberCheck"' + (autoRedirect ? ' checked' : '') + '>' +
            '<span>记住我的选择，下次访问「AI 生图」自动直达默认页</span>' +
          '</label>' +
          '<div class="aiws-chooser-actions">' +
            '<button type="button" class="aiws-prefs-btn" id="aiwsLaterBtn">' + (isFirstTime ? '先逛当前页' : '取消') + '</button>' +
            '<button type="button" class="aiws-btn-confirm" id="aiwsConfirmBtn">保存并进入</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    document.body.appendChild(mask);

    function syncSelected() {
      mask.querySelectorAll('.aiws-mode-card').forEach(function (card) {
        card.classList.toggle('is-selected', card.getAttribute('data-ws') === selected);
      });
    }
    syncSelected();

    mask.querySelectorAll('.aiws-mode-card').forEach(function (card) {
      card.addEventListener('click', function () {
        selected = card.getAttribute('data-ws') || 'standard';
        syncSelected();
      });
    });

    function close() { mask.remove(); }
    document.getElementById('aiwsChooserClose').addEventListener('click', close);
    document.getElementById('aiwsLaterBtn').addEventListener('click', function () {
      if (isFirstTime) {
        savePrefs({ default_workspace: currentPage, auto_redirect: false, onboarded: true })
          .then(function (data) { writeLocalPrefs(data); if (onSaved) onSaved(data); })
          .catch(function () {});
      }
      close();
    });
    mask.addEventListener('click', function (e) {
      if (e.target === mask) close();
    });

    document.getElementById('aiwsConfirmBtn').addEventListener('click', function () {
      var btn = document.getElementById('aiwsConfirmBtn');
      var remember = Boolean(document.getElementById('aiwsRememberCheck').checked);
      btn.disabled = true;
      btn.textContent = '保存中…';
      savePrefs({ default_workspace: selected, auto_redirect: remember, onboarded: true })
        .then(function (data) {
          writeLocalPrefs(data);
          if (onSaved) onSaved(data);
          close();
          toast('默认入口已设为「' + (selected === 'canvas' ? 'AI 创作画布' : '标准生图工作台') + '」', 'success');
          if (selected !== currentPage) {
            location.href = selected === 'canvas' ? '/ai-canvas?stay=1' : '/ai-image?stay=1';
          }
        })
        .catch(function (err) {
          btn.disabled = false;
          btn.textContent = '保存并进入';
          toast(err.message || '保存失败，请重试', 'error');
        });
    });
  }

  function init() {
    var currentPage = detectCurrentPage();
    var prefs = readServerPrefs() || {
      default_workspace: currentPage,
      auto_redirect: true,
      onboarded: true,
      gallery_view: 'grid'
    };
    writeLocalPrefs(prefs);

    window.aiImageUiPrefs = prefs;
    window.aiImageSaveUiPrefs = function (patch) {
      return savePrefs(patch).then(function (next) {
        prefs = next;
        window.aiImageUiPrefs = next;
        writeLocalPrefs(next);
        return next;
      });
    };
    window.aiImageOpenWorkspaceChooser = function () {
      createChooserModal(currentPage, prefs, function (next) {
        prefs = next;
        window.aiImageUiPrefs = next;
      });
    };

    var prefsBtn = document.getElementById('aiwsPrefsBtn');
    if (prefsBtn) {
      prefsBtn.addEventListener('click', function () {
        window.aiImageOpenWorkspaceChooser();
      });
    }

    var params = new URLSearchParams(location.search);
    if (!prefs.onboarded || params.get('choose') === '1') {
      createChooserModal(currentPage, prefs, function (next) {
        prefs = next;
        window.aiImageUiPrefs = next;
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
