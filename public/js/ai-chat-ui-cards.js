/**
 * 消息内嵌动态 UI 状态卡渲染器（window.AiChatUiCards）
 *  - 内置 4 套极简单色 SVG 卡片：rpg_status_bag / bond_schedule / mystery_clues / generic_kv
 *  - 自定义与角色卡内置 HTML 模板（如 genesis_atlas_v1）运行于
 *    sandbox="allow-scripts allow-forms allow-popups allow-modals"（严禁 allow-same-origin）隔离 iframe，
 *    支持 {{中文变量}} / {{key}} / data-list JSON 数组插值、ResizeObserver 高度自适应、
 *    以及 RP-Hub 虚拟宿主桥（postMessage token 校验）。
 */
(function (global) {
  'use strict';

  var ICO = {
    sword: '<svg class="ui-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5"/><line x1="13" y1="19" x2="19" y2="13"/><line x1="16" y1="16" x2="20" y2="20"/><line x1="19" y1="21" x2="21" y2="19"/></svg>',
    pin: '<svg class="ui-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>',
    heart: '<svg class="ui-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
    search: '<svg class="ui-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    grid: '<svg class="ui-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>'
  };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function clampPct(cur, max) {
    var c = Number(cur) || 0;
    var m = Number(max) || 100;
    if (m <= 0) return 0;
    return Math.max(0, Math.min(100, Math.round((c / m) * 100)));
  }

  function renderActionButtons(actions) {
    if (!Array.isArray(actions) || !actions.length) return '';
    return '<div class="ac-uicard-actions">' +
      actions.slice(0, 6).map(function (act) {
        var txt = String(act || '').trim();
        if (!txt) return '';
        return '<button type="button" class="ac-uicard-act-btn" data-ui-action="' + esc(txt) + '">' + esc(txt) + '</button>';
      }).join('') +
      '</div>';
  }

  function renderBuiltinCard(tplKey, vars) {
    var v = vars || {};
    if (tplKey === 'rpg_status_bag') {
      var hpPct = clampPct(v.hp, v.maxHp || 100);
      var mpPct = clampPct(v.mp, v.maxMp || 100);
      var items = Array.isArray(v.items) ? v.items : [];
      return '<div class="ac-uicard is-rpg">' +
        '<div class="ac-uicard-head"><span>' + ICO.sword + ' 冒险状态与背包</span><span>' + ICO.pin + ' ' + esc(v.location || '未知') + ' · 金币 ' + esc(v.gold != null ? v.gold : 0) + '</span></div>' +
        '<div class="ac-uicard-bars">' +
        '<div class="ac-uicard-bar"><span>HP ' + esc(v.hp) + '/' + esc(v.maxHp || 100) + '</span><div class="ac-uicard-track"><i class="is-hp" style="width:' + hpPct + '%"></i></div></div>' +
        '<div class="ac-uicard-bar"><span>MP ' + esc(v.mp) + '/' + esc(v.maxMp || 100) + '</span><div class="ac-uicard-track"><i class="is-mp" style="width:' + mpPct + '%"></i></div></div>' +
        '</div>' +
        (v.status ? '<div class="ac-uicard-note">状态：' + esc(v.status) + '</div>' : '') +
        (items.length ? '<div class="ac-uicard-chips">' + items.slice(0, 12).map(function (it) { return '<span class="ac-uicard-chip">' + esc(it) + '</span>'; }).join('') + '</div>' : '') +
        renderActionButtons(v.actions) +
        '</div>';
    }
    if (tplKey === 'bond_schedule') {
      var aff = clampPct(v.affection, 100);
      var tru = clampPct(v.trust, 100);
      return '<div class="ac-uicard is-bond">' +
        '<div class="ac-uicard-head"><span>' + ICO.heart + ' 羁绊与日程</span><span>' + esc(v.time || '-') + ' · ' + esc(v.mood || '-') + '</span></div>' +
        '<div class="ac-uicard-bars">' +
        '<div class="ac-uicard-bar"><span>好感度 ' + aff + '/100</span><div class="ac-uicard-track"><i class="is-aff" style="width:' + aff + '%"></i></div></div>' +
        '<div class="ac-uicard-bar"><span>信任度 ' + tru + '/100</span><div class="ac-uicard-track"><i class="is-tru" style="width:' + tru + '%"></i></div></div>' +
        '</div>' +
        (v.outfit ? '<div class="ac-uicard-note">装束：' + esc(v.outfit) + '</div>' : '') +
        (v.thought ? '<div class="ac-uicard-thought">“' + esc(v.thought) + '”</div>' : '') +
        renderActionButtons(v.actions) +
        '</div>';
    }
    if (tplKey === 'mystery_clues') {
      var clues = Array.isArray(v.clues) ? v.clues : [];
      var suspects = Array.isArray(v.suspects) ? v.suspects : [];
      var san = clampPct(v.sanity != null ? v.sanity : 100, 100);
      return '<div class="ac-uicard is-mystery">' +
        '<div class="ac-uicard-head"><span>' + ICO.search + ' 调查线索板</span><span>理智 ' + san + '/100</span></div>' +
        (v.objective ? '<div class="ac-uicard-note"><strong>当前目标：</strong>' + esc(v.objective) + '</div>' : '') +
        (clues.length ? '<div class="ac-uicard-list"><strong>已获线索：</strong>' + clues.slice(0, 10).map(function (c) { return '<span>· ' + esc(c) + '</span>'; }).join('') + '</div>' : '') +
        (suspects.length ? '<div class="ac-uicard-chips">' + suspects.slice(0, 8).map(function (s) { return '<span class="ac-uicard-chip">' + esc(s) + '</span>'; }).join('') + '</div>' : '') +
        renderActionButtons(v.actions) +
        '</div>';
    }
    var fields = (v.fields && typeof v.fields === 'object') ? v.fields : v;
    var entries = Object.keys(fields).filter(function (k) { return k !== 'actions'; }).slice(0, 18);
    return '<div class="ac-uicard is-generic">' +
      '<div class="ac-uicard-head"><span>' + ICO.grid + ' 动态状态面板</span></div>' +
      '<div class="ac-uicard-kv">' +
      entries.map(function (k) {
        var val = fields[k];
        var str = (typeof val === 'object' && val !== null) ? JSON.stringify(val) : String(val == null ? '' : val);
        return '<div class="ac-uicard-kv-item"><span class="k">' + esc(k) + '</span><span class="v">' + esc(str) + '</span></div>';
      }).join('') +
      '</div>' +
      renderActionButtons(v.actions) +
      '</div>';
  }

  /**
   * 支持 {{vars.key}}、{{key}} 及 {{中文变量}} 安全插值（数组/对象自动 JSON 序列化供 data-list 使用）
   */
  function interpolateTemplateVars(htmlTpl, vars) {
    var v = (vars && typeof vars === 'object') ? vars : {};
    return String(htmlTpl || '').replace(/\{\{\s*(?:vars\.)?([^{}\s]+)\s*\}\}/g, function (full, key) {
      if (!Object.prototype.hasOwnProperty.call(v, key)) return '';
      var val = v[key];
      if (val == null) return '';
      if (typeof val === 'object') {
        return esc(JSON.stringify(val));
      }
      return esc(String(val));
    });
  }

  function buildCustomIframeSrcdoc(htmlTpl, vars, token, isDark) {
    var interpolated = interpolateTemplateVars(htmlTpl, vars);
    if (global.AiChatHtmlCard && typeof global.AiChatHtmlCard.buildSandboxedSrcdoc === 'function') {
      var safeVarsJson = JSON.stringify(vars || {}).replace(/</g, '\\u003c');
      var varInject = '<script>window.UI_VARS=' + safeVarsJson + ';<\/script>';
      var wrapped = interpolated;
      if (/^\s*(<!doctype|<html)/i.test(wrapped)) {
        wrapped = wrapped.replace(/<head(\s[^>]*)?>/i, function (m) { return m + varInject; });
      } else {
        wrapped = varInject + wrapped;
      }
      return global.AiChatHtmlCard.buildSandboxedSrcdoc(wrapped, token, isDark, { chatIndex: -1 });
    }
    var safeVarsJson2 = JSON.stringify(vars || {}).replace(/</g, '\\u003c');
    var bridge = '<script>window.UI_VARS=' + safeVarsJson2 + ';' +
      'window.sendAction=function(t){parent.postMessage({type:"ac-card-action",actionText:String(t||"")},"*");};' +
      'window.triggerSlash=function(t){parent.postMessage({type:"ac-card-action",actionText:String(t||"")},"*");};' +
      'window.addEventListener("click",function(e){var el=e.target&&e.target.closest&&e.target.closest("[data-slash]");if(el){e.preventDefault();window.triggerSlash(el.getAttribute("data-slash"));}});' +
      '<\/script>';
    return '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:10px;font-family:system-ui,sans-serif;font-size:13px;color:#1e293b;background:transparent;}</style>' + bridge + '</head><body>' + interpolated + '</body></html>';
  }

  function renderCardsContainer(container, uiStates, templates, onAction, opts) {
    if (!container) return;
    var o = opts || {};
    var states = uiStates || {};
    var keys = Object.keys(states);
    if (!keys.length) {
      container.innerHTML = '';
      container.hidden = true;
      return;
    }
    var tplMap = {};
    (templates || []).forEach(function (t) { tplMap[t.template_key] = t; });
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';

    container.hidden = false;
    container.innerHTML = '';
    keys.forEach(function (k) {
      var tpl = tplMap[k];
      var vars = states[k];

      var shell = document.createElement('div');
      shell.className = 'ac-uicard-shell';
      shell.setAttribute('data-template-key', k);

      if (o.showToolbar !== false) {
        var bar = document.createElement('div');
        bar.className = 'ac-uicard-toolbar';
        bar.innerHTML =
          '<span class="ac-uicard-title">' + esc((tpl && tpl.name) || k) + '</span>' +
          '<span class="ac-uicard-tb-btns">' +
          '<button type="button" class="ac-uicard-tb-btn" data-tb="analyze" title="重新分析状态卡">重新分析</button>' +
          '<button type="button" class="ac-uicard-tb-btn" data-tb="edit" title="查看或编辑变量 JSON">变量 JSON</button>' +
          '<button type="button" class="ac-uicard-tb-btn" data-tb="toggle" title="折叠或展开">收起</button>' +
          '</span>';
        shell.appendChild(bar);
      }

      var bodyWrap = document.createElement('div');
      bodyWrap.className = 'ac-uicard-body';
      if (tpl && !tpl.is_builtin && tpl.html_template) {
        var tok = (global.AiChatHtmlCard && global.AiChatHtmlCard.randomToken)
          ? global.AiChatHtmlCard.randomToken()
          : ('ui_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8));
        var iframe = document.createElement('iframe');
        iframe.className = 'ac-uicard-iframe';
        // 安全红线：严禁开启 allow-same-origin
        iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-modals');
        iframe.setAttribute('allow', 'clipboard-read; clipboard-write; autoplay; fullscreen');
        iframe.setAttribute('referrerpolicy', 'no-referrer');
        iframe.style.width = '100%';
        iframe.style.minHeight = '220px';
        iframe.style.border = '0';
        iframe.srcdoc = buildCustomIframeSrcdoc(tpl.html_template, vars, tok, isDark);
        bodyWrap.appendChild(iframe);
        if (global.AiChatHtmlCard && typeof global.AiChatHtmlCard.registerExternalFrame === 'function') {
          global.AiChatHtmlCard.registerExternalFrame(tok, iframe, { templateKey: k, chatIndex: o.chatIndex != null ? o.chatIndex : -1 });
        }
      } else {
        var inner = document.createElement('div');
        inner.innerHTML = renderBuiltinCard(k, vars);
        bodyWrap.appendChild(inner.firstElementChild);
      }
      shell.appendChild(bodyWrap);

      var tBtn = shell.querySelector('[data-tb="toggle"]');
      if (tBtn) {
        tBtn.addEventListener('click', function () {
          bodyWrap.hidden = !bodyWrap.hidden;
          tBtn.textContent = bodyWrap.hidden ? '展开' : '收起';
        });
      }
      var aBtn = shell.querySelector('[data-tb="analyze"]');
      if (aBtn && typeof o.onReanalyze === 'function') {
        aBtn.addEventListener('click', function () { o.onReanalyze(k); });
      }
      var eBtn = shell.querySelector('[data-tb="edit"]');
      if (eBtn && typeof o.onEditJson === 'function') {
        eBtn.addEventListener('click', function () { o.onEditJson(k, vars); });
      }

      container.appendChild(shell);
    });

    container.querySelectorAll('.ac-uicard-act-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.getAttribute('data-ui-action') || '';
        if (act && typeof onAction === 'function') onAction(act);
      });
    });
  }

  var postMsgBound = false;
  function bindGlobalActionBridge(onAction) {
    if (postMsgBound || typeof global.addEventListener !== 'function') return;
    postMsgBound = true;
    global.addEventListener('message', function (ev) {
      if (ev && ev.data && ev.data.type === 'ac-card-action' && ev.data.actionText) {
        if (typeof onAction === 'function') onAction(String(ev.data.actionText));
      }
    });
  }

  global.AiChatUiCards = {
    renderCardsContainer: renderCardsContainer,
    bindGlobalActionBridge: bindGlobalActionBridge,
    interpolateTemplateVars: interpolateTemplateVars,
    buildCustomIframeSrcdoc: buildCustomIframeSrcdoc
  };
})(typeof window !== 'undefined' ? window : globalThis);
