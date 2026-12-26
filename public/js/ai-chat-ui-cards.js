/**
 * 消息内嵌动态 UI 状态卡渲染器（window.AiChatUiCards）
 *  - 内置 4 套安全 DOM 卡片：rpg_status_bag / bond_schedule / mystery_clues / generic_kv
 *  - 自定义 HTML 模板运行于 sandbox="allow-scripts"（无 allow-same-origin）隔离 iframe，
 *    通过 postMessage({ type: 'ac-card-action', actionText }) 将行动选项安全回填输入框。
 */
(function (global) {
  'use strict';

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
        '<div class="ac-uicard-head"><span>⚔️ 冒险状态与背包</span><span>📍 ' + esc(v.location || '未知') + ' · 💰 ' + esc(v.gold != null ? v.gold : 0) + '</span></div>' +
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
        '<div class="ac-uicard-head"><span>💗 羁绊与日程</span><span>🕒 ' + esc(v.time || '-') + ' · 😊 ' + esc(v.mood || '-') + '</span></div>' +
        '<div class="ac-uicard-bars">' +
        '<div class="ac-uicard-bar"><span>好感度 ' + aff + '/100</span><div class="ac-uicard-track"><i class="is-aff" style="width:' + aff + '%"></i></div></div>' +
        '<div class="ac-uicard-bar"><span>信任度 ' + tru + '/100</span><div class="ac-uicard-track"><i class="is-tru" style="width:' + tru + '%"></i></div></div>' +
        '</div>' +
        (v.outfit ? '<div class="ac-uicard-note">👗 装束：' + esc(v.outfit) + '</div>' : '') +
        (v.thought ? '<div class="ac-uicard-thought">💭 “' + esc(v.thought) + '”</div>' : '') +
        renderActionButtons(v.actions) +
        '</div>';
    }
    if (tplKey === 'mystery_clues') {
      var clues = Array.isArray(v.clues) ? v.clues : [];
      var suspects = Array.isArray(v.suspects) ? v.suspects : [];
      var san = clampPct(v.sanity != null ? v.sanity : 100, 100);
      return '<div class="ac-uicard is-mystery">' +
        '<div class="ac-uicard-head"><span>🔍 调查线索板</span><span>🧠 理智 ' + san + '/100</span></div>' +
        (v.objective ? '<div class="ac-uicard-note"><strong>当前目标：</strong>' + esc(v.objective) + '</div>' : '') +
        (clues.length ? '<div class="ac-uicard-list"><strong>已获线索：</strong>' + clues.slice(0, 10).map(function (c) { return '<span>• ' + esc(c) + '</span>'; }).join('') + '</div>' : '') +
        (suspects.length ? '<div class="ac-uicard-chips">' + suspects.slice(0, 8).map(function (s) { return '<span class="ac-uicard-chip">' + esc(s) + '</span>'; }).join('') + '</div>' : '') +
        renderActionButtons(v.actions) +
        '</div>';
    }
    // generic_kv 或降级兜底
    var fields = (v.fields && typeof v.fields === 'object') ? v.fields : v;
    var entries = Object.keys(fields).filter(function (k) { return k !== 'actions'; }).slice(0, 14);
    return '<div class="ac-uicard is-generic">' +
      '<div class="ac-uicard-head"><span>📊 动态状态面板</span></div>' +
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

  function buildCustomIframeSrcdoc(htmlTpl, vars) {
    var safeVarsJson = JSON.stringify(vars || {}).replace(/</g, '\\u003c');
    var bridge = '<script>window.UI_VARS=' + safeVarsJson + ';' +
      'window.sendAction=function(t){parent.postMessage({type:"ac-card-action",actionText:String(t||"")},"*");};' +
      'window.triggerSlash=function(t){parent.postMessage({type:"ac-card-action",actionText:String(t||"")},"*");};' +
      'window.addEventListener("click",function(e){var el=e.target&&e.target.closest&&e.target.closest("[data-slash]");if(el){e.preventDefault();window.triggerSlash(el.getAttribute("data-slash"));}});' +
      '<\/script>';
    var body = String(htmlTpl || '').replace(/\{\{vars\.([a-zA-Z0-9_]+)\}\}/g, function (_, k) {
      return esc((vars && vars[k] != null) ? vars[k] : '');
    });
    return '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:10px;font-family:system-ui,sans-serif;font-size:13px;color:#1e293b;background:transparent;}</style>' + bridge + '</head><body>' + body + '</body></html>';
  }

  function renderCardsContainer(container, uiStates, templates, onAction) {
    if (!container) return;
    var states = uiStates || {};
    var keys = Object.keys(states);
    if (!keys.length) {
      container.innerHTML = '';
      container.hidden = true;
      return;
    }
    var tplMap = {};
    (templates || []).forEach(function (t) { tplMap[t.template_key] = t; });

    container.hidden = false;
    container.innerHTML = '';
    keys.forEach(function (k) {
      var tpl = tplMap[k];
      var vars = states[k];
      if (tpl && !tpl.is_builtin && tpl.html_template) {
        var iframe = document.createElement('iframe');
        iframe.className = 'ac-uicard-iframe';
        iframe.setAttribute('sandbox', 'allow-scripts'); // 严格隔离：禁止 allow-same-origin
        iframe.srcdoc = buildCustomIframeSrcdoc(tpl.html_template, vars);
        container.appendChild(iframe);
      } else {
        var wrap = document.createElement('div');
        wrap.innerHTML = renderBuiltinCard(k, vars);
        container.appendChild(wrap.firstElementChild);
      }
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
    bindGlobalActionBridge: bindGlobalActionBridge
  };
})(typeof window !== 'undefined' ? window : globalThis);
