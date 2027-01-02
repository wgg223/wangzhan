/**
 * AI 聊天自由布局引擎（window.AiChatLayout）
 * 能力：
 *  - 全局统一控件透明度（globalOpacity，所有 9 个工作区控件共享单一玻璃表面，亦支持单控件微调与一键统一）
 *  - 5 大核心工作区（侧边栏 / 顶栏 / 消息区 / 输入栏 / 右侧面板）与浮动控件（HUD / 群聊栏 / 内搜索 / TTS 播放条）
 *    自由拖动、8 方向缩放、隐藏、置顶、自动防遮挡避让与一键自动整理
 *  - 浮动层严格限制在 z-index 30..69，正常模式下点击即置前，绝不遮挡弹出菜单（85）、全局弹窗与灯箱（1300）
 *  - 停靠态消息区自动让出顶部/底部浮动控件安全间距（--ac-dock-safe-top / --ac-dock-safe-bottom）
 *  - 顶栏隐藏时自动弹出应急恢复胶囊，右侧面板浮动时自动取消 collapsed
 *  - 响应式 4 套内置预设（根据视口动态计算，保证 0 重叠）+ 自定义命名方案 + 导入/导出 JSON
 *  - localStorage 即时镜像（零闪烁）+ 云端 /ai-chat/api/layout-prefs 防抖持久化；移动端（<=768px）自动回退响应式
 */
(function () {
  'use strict';

  var LS_KEY = 'ac_layout_prefs_v1';
  var SNAP_GRID = 12;
  var SNAP_THRESHOLD = 8;
  var MOBILE_BP = 768;
  var DEFAULT_GLOBAL_OPACITY = 88;
  var MIN_OPACITY = 40;
  var MAX_OPACITY = 100;
  var Z_BASE = 30;
  var Z_MAX = 69;
  var COLLISION_GAP = 12;

  var WIDGETS = [
    { id: 'sidebar', selector: '#acSidebar', label: '左侧会话栏', canFloat: true, minW: 220, minH: 240 },
    { id: 'topbar', selector: '.ac-topbar', label: '顶部导航栏', canFloat: true, minW: 420, minH: 48 },
    { id: 'messages', selector: '.ac-messages-wrap', label: '主对话消息区', canFloat: true, minW: 320, minH: 220 },
    { id: 'composer', selector: '.ac-composer-wrap', label: '底部输入栏', canFloat: true, minW: 340, minH: 156 },
    { id: 'panel', selector: '#acPanel', label: '右侧高级面板', canFloat: true, minW: 260, minH: 240 },
    { id: 'statusHud', selector: '#acStatusHud', label: '剧情状态栏 HUD', canFloat: true, minW: 220, minH: 44 },
    { id: 'groupBar', selector: '#acGroupBar', label: '群聊成员栏', canFloat: true, minW: 220, minH: 44 },
    { id: 'inChatSearch', selector: '#acInChatSearch', label: '会话内搜索条', canFloat: true, minW: 260, minH: 42 },
    { id: 'ttsPlayer', selector: '#acTtsPlayerBar', label: 'TTS 播放条', canFloat: true, minW: 240, minH: 40 }
  ];

  var SUB_CONTROLS = [
    { id: 'acModelBtn', group: 'topbar', label: '模型切换胶囊' },
    { id: 'acRoleBtn', group: 'topbar', label: '角色选择胶囊' },
    { id: 'acPersonaBtn', group: 'topbar', label: '我的人设胶囊' },
    { id: 'acConvTokens', group: 'topbar', label: 'Token 状态胶囊' },
    { id: 'acPlazaBtn', group: 'topbar', label: '角色卡广场' },
    { id: 'acInChatSearchBtn', group: 'topbar', label: '会话内搜索' },
    { id: 'acPinnedBtn', group: 'topbar', label: '收藏消息' },
    { id: 'acShareBtn', group: 'topbar', label: '分享对话' },
    { id: 'acThemeBtn', group: 'topbar', label: '深色/浅色切换' },
    { id: 'acFullscreenBtn', group: 'topbar', label: '全屏模式' },
    { id: 'acPanelToggle', group: 'topbar', label: '高级设置面板' },
    { id: 'acAttachBtn', group: 'composer', label: '附件上传' },
    { id: 'acPredictBtn', group: 'composer', label: '智能预测' },
    { id: 'acImageGenBtn', group: 'composer', label: '生成场景图' },
    { id: 'acImageGenCfgBtn', group: 'composer', label: '生图 API 设置' },
    { id: 'acQuickContextBtn', group: 'composer', label: '上下文预览按钮' },
    { id: 'acQuickBranchBtn', group: 'composer', label: '分支路线图按钮' },
    { id: 'acPickPrompt', group: 'composer', label: '提示词库' },
    { id: 'acVoiceBtn', group: 'composer', label: '语音输入' },
    { id: 'acMoreToolsBtn', group: 'composer', label: '更多工具菜单' },
    { id: 'acQuickRepliesBar', group: 'composer', label: '快捷回复栏' },
    { id: 'acTokenModeBtn', group: 'composer', label: 'Token 省流模式' }
  ];

  var PRESET_LABELS = {
    default: '默认大厂',
    vn: '视觉小说 RP',
    focus: '极简专注',
    floating: '自由浮动工作台'
  };

  function clampAlpha(v, fallback) {
    var n = parseInt(v, 10);
    if (isNaN(n)) return fallback;
    return Math.min(Math.max(n, MIN_OPACITY), MAX_OPACITY);
  }

  function clampRect(x, y, w, h, meta, vwOpt, vhOpt) {
    var vw = vwOpt || (typeof window !== 'undefined' ? window.innerWidth : 1440);
    var vh = vhOpt || (typeof window !== 'undefined' ? window.innerHeight : 900);
    var pad = 8;
    var maxW = Math.max(200, vw - pad * 2);
    var maxH = Math.max(80, vh - pad * 2);
    var cw = Math.min(Math.max(w, (meta && meta.minW) || 120), maxW);
    var ch = Math.min(Math.max(h, (meta && meta.minH) || 40), maxH);
    var cx = Math.min(Math.max(x, pad), Math.max(pad, vw - cw - pad));
    var cy = Math.min(Math.max(y, pad), Math.max(pad, vh - ch - pad));
    return { x: Math.round(cx), y: Math.round(cy), w: Math.round(cw), h: Math.round(ch) };
  }

  /**
   * 响应式预设生成器：依据视口尺寸动态布局，保证所有浮动控件 0 重叠且不超界
   */
  function buildPresetLayout(key, vwOpt, vhOpt) {
    var vw = Math.max(800, vwOpt || (typeof window !== 'undefined' ? window.innerWidth : 1440));
    var vh = Math.max(540, vhOpt || (typeof window !== 'undefined' ? window.innerHeight : 900));
    var gap = COLLISION_GAP;
    var pad = 16;

    if (key === 'vn') {
      var sideW = Math.min(232, Math.round(vw * 0.18));
      var rightW = Math.min(290, Math.round(vw * 0.22));
      var innerW = Math.max(420, vw - sideW - rightW - pad * 2);
      var hudH = 56;
      var compH = Math.min(196, Math.max(172, Math.round(vh * 0.21)));
      var compW = Math.min(840, Math.max(460, innerW));
      var compX = Math.round(sideW + (vw - sideW - rightW - compW) / 2);
      var compY = vh - compH - pad;
      var hudW = Math.min(540, compW);
      var hudX = Math.round(sideW + (vw - sideW - rightW - hudW) / 2);
      var hudY = 64;
      return {
        snap: true,
        antiOverlap: true,
        globalOpacity: 88,
        sidebarWidth: sideW,
        panelWidth: rightW,
        subHidden: ['acPlazaBtn', 'acFullscreenBtn'],
        topbarOrder: [],
        composerOrder: [],
        widgets: {
          statusHud: { mode: 'float', x: hudX, y: hudY, w: hudW, h: hudH, z: Z_BASE + 2 },
          composer: { mode: 'float', x: compX, y: compY, w: compW, h: compH, z: Z_BASE + 1 }
        }
      };
    }

    if (key === 'focus') {
      return {
        snap: true,
        antiOverlap: true,
        globalOpacity: 92,
        sidebarWidth: 0,
        panelWidth: 0,
        subHidden: ['acPlazaBtn', 'acPinnedBtn', 'acShareBtn', 'acPredictBtn'],
        topbarOrder: [],
        composerOrder: [],
        widgets: {
          sidebar: { hidden: true },
          panel: { hidden: true }
        }
      };
    }

    if (key === 'floating') {
      var topY = 62;
      var availH = vh - topY - pad;
      var fSideW = Math.min(252, Math.max(220, Math.round(vw * 0.18)));
      var fPanelW = Math.min(280, Math.max(260, Math.round(vw * 0.20)));
      var centerW = Math.max(360, vw - pad * 2 - fSideW - fPanelW - gap * 2);
      var fCompH = Math.min(192, Math.max(168, Math.round(availH * 0.24)));
      var fMsgH = Math.max(220, availH - fCompH - gap);
      var cx = pad + fSideW + gap;
      var px = cx + centerW + gap;
      return {
        snap: true,
        antiOverlap: true,
        globalOpacity: 92,
        sidebarWidth: 0,
        panelWidth: 0,
        subHidden: [],
        topbarOrder: [],
        composerOrder: [],
        widgets: {
          sidebar: { mode: 'float', x: pad, y: topY, w: fSideW, h: availH, z: Z_BASE },
          messages: { mode: 'float', x: cx, y: topY, w: centerW, h: fMsgH, z: Z_BASE + 1 },
          composer: { mode: 'float', x: cx, y: topY + fMsgH + gap, w: centerW, h: fCompH, z: Z_BASE + 2 },
          panel: { mode: 'float', x: px, y: topY, w: fPanelW, h: availH, z: Z_BASE + 3 }
        }
      };
    }

    return {
      snap: true,
      antiOverlap: true,
      globalOpacity: DEFAULT_GLOBAL_OPACITY,
      sidebarWidth: 0,
      panelWidth: 0,
      subHidden: [],
      topbarOrder: [],
      composerOrder: [],
      widgets: {}
    };
  }

  function rectsOverlap(a, b, gap) {
    var g = gap || 0;
    return !(
      a.x + a.w + g <= b.x ||
      b.x + b.w + g <= a.x ||
      a.y + a.h + g <= b.y ||
      b.y + b.h + g <= a.y
    );
  }

  function countOverlaps(rect, others, gap) {
    var count = 0;
    for (var i = 0; i < others.length; i++) {
      if (rectsOverlap(rect, others[i], gap)) count++;
    }
    return count;
  }

  /**
   * 碰撞避让纯函数：若 rect 与任意 others 重叠，尝试推至左/右/上/下最近空位并约束在视口内
   */
  function resolveRectOverlap(rect, others, vwOpt, vhOpt, gapOpt) {
    var vw = vwOpt || (typeof window !== 'undefined' ? window.innerWidth : 1440);
    var vh = vhOpt || (typeof window !== 'undefined' ? window.innerHeight : 900);
    var gap = gapOpt != null ? gapOpt : COLLISION_GAP;
    var pad = 8;
    var cur = { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h) };
    if (!others || !others.length || countOverlaps(cur, others, gap) === 0) return cur;

    function clampPos(x, y) {
      return {
        x: Math.round(Math.min(Math.max(x, pad), Math.max(pad, vw - cur.w - pad))),
        y: Math.round(Math.min(Math.max(y, pad), Math.max(pad, vh - cur.h - pad))),
        w: cur.w,
        h: cur.h
      };
    }

    for (var pass = 0; pass < 4; pass++) {
      var hits = [];
      for (var i = 0; i < others.length; i++) {
        if (rectsOverlap(cur, others[i], gap)) hits.push(others[i]);
      }
      if (!hits.length) break;

      var cands = [];
      for (var hIdx = 0; hIdx < hits.length; hIdx++) {
        var o = hits[hIdx];
        cands.push(clampPos(o.x - cur.w - gap, cur.y));
        cands.push(clampPos(o.x + o.w + gap, cur.y));
        cands.push(clampPos(cur.x, o.y - cur.h - gap));
        cands.push(clampPos(cur.x, o.y + o.h + gap));
      }

      var best = null;
      var bestScore = Infinity;
      for (var cIdx = 0; cIdx < cands.length; cIdx++) {
        var cand = cands[cIdx];
        var ov = countOverlaps(cand, others, gap);
        var dist = Math.hypot(cand.x - rect.x, cand.y - rect.y);
        var score = ov * 100000 + dist;
        if (score < bestScore) {
          bestScore = score;
          best = cand;
        }
      }

      if (!best) break;
      cur = best;
      if (countOverlaps(cur, others, gap) === 0) break;
    }

    return cur;
  }

  var state = {
    snap: true,
    antiOverlap: true,
    globalOpacity: DEFAULT_GLOBAL_OPACITY,
    sidebarWidth: 0,
    panelWidth: 0,
    widgets: {},
    subHidden: [],
    topbarOrder: [],
    composerOrder: [],
    customSlots: {}
  };

  var editing = false;
  var selectedWidgetId = '';
  var saveTimer = null;
  var hooks = null;
  var studioBar = null;
  var drawerEl = null;
  var recoveryBtn = null;
  var guideV = null;
  var guideH = null;
  var coordPill = null;

  function isMobile() { return window.innerWidth <= MOBILE_BP; }

  function toast(msg, type) {
    if (typeof window.showToast === 'function') window.showToast(msg, type);
  }

  function clone(obj) {
    try { return JSON.parse(JSON.stringify(obj || {})); } catch (e) { return {}; }
  }

  function normalizeState(raw) {
    var src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    var widgets = {};
    if (src.widgets && typeof src.widgets === 'object' && !Array.isArray(src.widgets)) {
      Object.keys(src.widgets).forEach(function (id) {
        var item = src.widgets[id];
        if (!item || typeof item !== 'object') return;
        var out = {};
        if (item.mode === 'float') out.mode = 'float';
        if (item.hidden) out.hidden = true;
        if (item.x != null && isFinite(Number(item.x))) out.x = Math.round(Number(item.x));
        if (item.y != null && isFinite(Number(item.y))) out.y = Math.round(Number(item.y));
        if (item.w != null && isFinite(Number(item.w))) out.w = Math.round(Number(item.w));
        if (item.h != null && isFinite(Number(item.h))) out.h = Math.round(Number(item.h));
        if (item.z != null && isFinite(Number(item.z))) {
          out.z = Math.min(Math.max(Math.round(Number(item.z)), Z_BASE), Z_MAX);
        }
        if (item.opacity != null && isFinite(Number(item.opacity))) {
          out.opacity = clampAlpha(item.opacity, DEFAULT_GLOBAL_OPACITY);
        }
        widgets[id] = out;
      });
    }
    return {
      snap: src.snap !== false,
      antiOverlap: src.antiOverlap !== false,
      globalOpacity: clampAlpha(src.globalOpacity, DEFAULT_GLOBAL_OPACITY),
      sidebarWidth: src.sidebarWidth ? Math.min(Math.max(parseInt(src.sidebarWidth, 10) || 0, 180), 520) : 0,
      panelWidth: src.panelWidth ? Math.min(Math.max(parseInt(src.panelWidth, 10) || 0, 220), 560) : 0,
      widgets: widgets,
      subHidden: Array.isArray(src.subHidden) ? src.subHidden.filter(function (x) { return typeof x === 'string'; }) : [],
      topbarOrder: Array.isArray(src.topbarOrder) ? src.topbarOrder.filter(function (x) { return typeof x === 'string'; }) : [],
      composerOrder: Array.isArray(src.composerOrder) ? src.composerOrder.filter(function (x) { return typeof x === 'string'; }) : [],
      customSlots: (src.customSlots && typeof src.customSlots === 'object') ? clone(src.customSlots) : {}
    };
  }

  function readLocal() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (e) { return null; }
  }

  function writeLocal() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }

  function persist(immediate) {
    writeLocal();
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    var send = function () {
      var csrf = hooks && hooks.getCsrfToken ? hooks.getCsrfToken() : '';
      fetch('/ai-chat/api/layout-prefs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf || '',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: JSON.stringify({ layout: state })
      }).catch(function () { /* localStorage already mirrored */ });
    };
    if (immediate) send();
    else saveTimer = setTimeout(send, 500);
  }

  function getWidgetMeta(id) {
    return WIDGETS.filter(function (w) { return w.id === id; })[0] || null;
  }

  function getWidgetEl(id) {
    var m = getWidgetMeta(id);
    return m ? document.querySelector(m.selector) : null;
  }

  // 归一化所有浮动控件 z-index 到 [30..69]，保证永不遮挡菜单与弹窗
  function normalizeZOrder(frontId) {
    var entries = [];
    WIDGETS.forEach(function (meta) {
      var cfg = state.widgets[meta.id];
      if (!cfg || cfg.mode !== 'float') return;
      entries.push({ id: meta.id, z: cfg.z != null ? cfg.z : Z_BASE });
    });
    entries.sort(function (a, b) {
      if (a.id === frontId) return 1;
      if (b.id === frontId) return -1;
      return a.z - b.z;
    });
    entries.forEach(function (item, idx) {
      var newZ = Math.min(Z_MAX, Z_BASE + idx);
      state.widgets[item.id].z = newZ;
      var el = getWidgetEl(item.id);
      if (el && el.classList.contains('ac-layout-floating')) {
        el.style.zIndex = String(newZ);
      }
    });
  }

  function getFloatingRectsExcept(excludeId) {
    var out = [];
    WIDGETS.forEach(function (meta) {
      if (meta.id === excludeId) return;
      var cfg = state.widgets[meta.id];
      if (!cfg || cfg.mode !== 'float' || cfg.hidden) return;
      var el = document.querySelector(meta.selector);
      if (!el || el.hidden) return;
      var c = clampRect(
        cfg.x != null ? cfg.x : 40,
        cfg.y != null ? cfg.y : 64,
        cfg.w != null ? cfg.w : meta.minW,
        cfg.h != null ? cfg.h : meta.minH,
        meta
      );
      out.push(c);
    });
    return out;
  }

  function resolveCollisions(activeId, dragOrigin) {
    if (!state.antiOverlap || isMobile()) return;
    var cfg = state.widgets[activeId];
    var meta = getWidgetMeta(activeId);
    if (!cfg || cfg.mode !== 'float' || !meta) return;
    var cur = clampRect(cfg.x, cfg.y, cfg.w, cfg.h, meta);
    var others = getFloatingRectsExcept(activeId);
    var next = resolveRectOverlap(cur, others, window.innerWidth, window.innerHeight, COLLISION_GAP);
    if (dragOrigin && Math.hypot(cur.x - dragOrigin.x, cur.y - dragOrigin.y) > 12 &&
        Math.hypot(next.x - dragOrigin.x, next.y - dragOrigin.y) <= 10) {
      cfg.x = cur.x;
      cfg.y = cur.y;
      cfg.w = cur.w;
      cfg.h = cur.h;
      normalizeZOrder(activeId);
      return;
    }
    cfg.x = next.x;
    cfg.y = next.y;
    cfg.w = next.w;
    cfg.h = next.h;
  }

  function hideGuides() {
    if (guideV) guideV.hidden = true;
    if (guideH) guideH.hidden = true;
    if (coordPill) coordPill.hidden = true;
  }

  function showCoord(text, x, y) {
    if (!coordPill) return;
    coordPill.textContent = text;
    coordPill.style.left = Math.min(window.innerWidth - 150, Math.max(8, x + 12)) + 'px';
    coordPill.style.top = Math.min(window.innerHeight - 36, Math.max(8, y + 12)) + 'px';
    coordPill.hidden = false;
  }

  function computeSmartSnap(activeId, x, y, w, h) {
    var nx = x;
    var ny = y;
    var vLine = null;
    var hLine = null;
    if (!state.snap) {
      if (guideV) guideV.hidden = true;
      if (guideH) guideH.hidden = true;
      return { x: nx, y: ny };
    }
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var targetsX = [0, vw / 2, vw];
    var targetsY = [0, vh / 2, vh];
    WIDGETS.forEach(function (wm) {
      if (wm.id === activeId) return;
      var el = document.querySelector(wm.selector);
      if (!el || el.hidden || el.offsetParent === null) return;
      var r = el.getBoundingClientRect();
      targetsX.push(r.left, r.left + r.width / 2, r.right);
      targetsY.push(r.top, r.top + r.height / 2, r.bottom);
    });

    var bestDx = SNAP_THRESHOLD + 1;
    [x, x + w / 2, x + w].forEach(function (edge, idx) {
      targetsX.forEach(function (tx) {
        var d = Math.abs(edge - tx);
        if (d < bestDx) {
          bestDx = d;
          nx = idx === 0 ? tx : (idx === 1 ? tx - w / 2 : tx - w);
          vLine = tx;
        }
      });
    });

    var bestDy = SNAP_THRESHOLD + 1;
    [y, y + h / 2, y + h].forEach(function (edge, idx) {
      targetsY.forEach(function (ty) {
        var d = Math.abs(edge - ty);
        if (d < bestDy) {
          bestDy = d;
          ny = idx === 0 ? ty : (idx === 1 ? ty - h / 2 : ty - h);
          hLine = ty;
        }
      });
    });

    if (vLine === null) nx = Math.round(nx / SNAP_GRID) * SNAP_GRID;
    if (hLine === null) ny = Math.round(ny / SNAP_GRID) * SNAP_GRID;

    if (guideV) {
      if (vLine !== null) { guideV.style.left = Math.round(vLine) + 'px'; guideV.hidden = false; }
      else guideV.hidden = true;
    }
    if (guideH) {
      if (hLine !== null) { guideH.style.top = Math.round(hLine) + 'px'; guideH.hidden = false; }
      else guideH.hidden = true;
    }
    return { x: nx, y: ny };
  }

  function ensureRecoveryBtn() {
    if (recoveryBtn) return;
    recoveryBtn = document.createElement('button');
    recoveryBtn.type = 'button';
    recoveryBtn.id = 'acLayoutRecoveryBtn';
    recoveryBtn.className = 'ac-layout-recovery-btn';
    recoveryBtn.textContent = '↺ 恢复顶栏 / 布局';
    recoveryBtn.title = '顶栏已隐藏，点击恢复顶栏并打开布局编辑';
    recoveryBtn.hidden = true;
    recoveryBtn.addEventListener('click', function () {
      if (state.widgets.topbar) delete state.widgets.topbar.hidden;
      applyLayout();
      persist(false);
      toggleEditMode(true);
    });
    document.body.appendChild(recoveryBtn);
  }

  function applySubControls() {
    SUB_CONTROLS.forEach(function (sc) {
      var el = document.getElementById(sc.id);
      if (!el) return;
      el.classList.toggle('ac-sub-hidden', state.subHidden.indexOf(sc.id) !== -1);
    });
    var applyOrder = function (ids, container) {
      if (!container || !ids.length) return;
      ids.forEach(function (id, idx) {
        var el = document.getElementById(id);
        if (el && el.parentElement === container) el.style.order = String(idx - 100);
      });
    };
    applyOrder(state.topbarOrder, document.querySelector('.ac-toolbar'));
    applyOrder(state.composerOrder, document.querySelector('.ac-input-tools-left'));
  }

  function applyWidgetAlpha(el, cfg, mobile) {
    el.style.opacity = '';
    if (mobile) {
      el.style.removeProperty('--ac-widget-alpha');
      el.classList.remove('ac-widget-translucent');
      return;
    }
    var alpha = (cfg && cfg.opacity != null) ? clampAlpha(cfg.opacity, state.globalOpacity) : state.globalOpacity;
    el.style.setProperty('--ac-widget-alpha', alpha + '%');
    el.classList.toggle('ac-widget-translucent', alpha < 100);
  }

  function applyDockSafeClearance(mobile) {
    var msgWrap = document.querySelector('.ac-messages-wrap');
    if (!msgWrap) return;
    if (mobile || (state.widgets.messages && state.widgets.messages.mode === 'float')) {
      msgWrap.style.removeProperty('--ac-dock-safe-top');
      msgWrap.style.removeProperty('--ac-dock-safe-bottom');
      return;
    }
    var vh = window.innerHeight;
    var safeTop = 0;
    var safeBottom = 0;

    ['topbar', 'statusHud', 'groupBar', 'inChatSearch'].forEach(function (id) {
      var cfg = state.widgets[id];
      if (!cfg || cfg.mode !== 'float' || cfg.hidden) return;
      var el = getWidgetEl(id);
      if (!el || el.hidden) return;
      var bottom = (cfg.y || 0) + (cfg.h || 48);
      if ((cfg.y || 0) < 160 && bottom > safeTop) safeTop = Math.min(200, bottom + 8);
    });

    ['composer', 'ttsPlayer'].forEach(function (id) {
      var cfg = state.widgets[id];
      if (!cfg || cfg.mode !== 'float' || cfg.hidden) return;
      var el = getWidgetEl(id);
      if (!el || el.hidden) return;
      var rect = el.getBoundingClientRect();
      var topEdge = rect.height > 0
        ? Math.min(rect.top, cfg.y != null ? cfg.y : rect.top)
        : (cfg.y != null ? cfg.y : vh);
      if (topEdge > vh * 0.45) {
        var needed = Math.min(360, Math.round(vh - topEdge + 18));
        if (needed > safeBottom) safeBottom = needed;
      }
    });

    if (safeTop > 0) msgWrap.style.setProperty('--ac-dock-safe-top', Math.round(safeTop) + 'px');
    else msgWrap.style.removeProperty('--ac-dock-safe-top');

    if (safeBottom > 0) msgWrap.style.setProperty('--ac-dock-safe-bottom', Math.round(safeBottom) + 'px');
    else msgWrap.style.removeProperty('--ac-dock-safe-bottom');
  }

  function applyLayout() {
    var mobile = isMobile();
    var sidebarEl = document.getElementById('acSidebar');
    var panelEl = document.getElementById('acPanel');

    // 全局统一透明度写入 :root
    document.documentElement.style.setProperty('--ac-global-widget-alpha', state.globalOpacity + '%');

    WIDGETS.forEach(function (meta) {
      var el = document.querySelector(meta.selector);
      if (!el) return;
      var cfg = state.widgets[meta.id] || {};
      el.dataset.acWidgetId = meta.id;

      // 显隐
      el.classList.toggle('ac-layout-hidden', Boolean(cfg.hidden) && !editing);
      el.classList.toggle('ac-layout-hidden-preview', Boolean(cfg.hidden) && editing);

      // 统一透明度（绝不设置 el.style.opacity，避免淡化头像/图片/文字）
      applyWidgetAlpha(el, cfg, mobile);

      if (mobile || cfg.mode !== 'float') {
        el.classList.remove('ac-layout-floating');
        el.style.left = '';
        el.style.top = '';
        el.style.width = '';
        el.style.height = '';
        el.style.zIndex = '';
      } else {
        // 右侧面板浮动时仅在用户未主动收起时自动展开，避免 resize 时幽灵弹回
        if (meta.id === 'panel' && !cfg.hidden) {
          var userClosed = el.dataset.acUserCollapsed === '1';
          if (editing || !userClosed) {
            el.classList.remove('collapsed');
            el.hidden = false;
          } else {
            el.hidden = true;
          }
        }
        var r = clampRect(
          cfg.x != null ? Number(cfg.x) : 40,
          cfg.y != null ? Number(cfg.y) : 64,
          cfg.w != null ? Number(cfg.w) : Math.max(meta.minW, 320),
          cfg.h != null ? Number(cfg.h) : Math.max(meta.minH, 240),
          meta
        );
        cfg.x = r.x;
        cfg.y = r.y;
        cfg.w = r.w;
        cfg.h = r.h;
        el.classList.add('ac-layout-floating');
        el.style.left = r.x + 'px';
        el.style.top = r.y + 'px';
        el.style.width = r.w + 'px';
        el.style.height = r.h + 'px';
        var zVal = cfg.z != null ? Math.min(Math.max(cfg.z, Z_BASE), Z_MAX) : Z_BASE;
        el.style.zIndex = String(zVal);
      }
      el.classList.toggle('ac-layout-selected', editing && selectedWidgetId === meta.id);
    });

    normalizeZOrder();
    applyDockSafeClearance(mobile);

    // 停靠态侧栏宽度（收起时清空行内宽度，防止拖拽宽度覆盖 collapsed；总宽不挤占主区至少 380px）
    var maxDockTotal = Math.max(440, window.innerWidth - 380);
    var sideFloat = Boolean(state.widgets.sidebar && state.widgets.sidebar.mode === 'float');
    var panelFloat = Boolean(state.widgets.panel && state.widgets.panel.mode === 'float');
    var sideCollapsed = !sidebarEl || sidebarEl.classList.contains('collapsed') || Boolean(state.widgets.sidebar && state.widgets.sidebar.hidden);
    var panCollapsed = !panelEl || panelEl.classList.contains('collapsed') || Boolean(state.widgets.panel && state.widgets.panel.hidden);
    var effSideW = (!mobile && !sideFloat && !sideCollapsed && state.sidebarWidth) ? state.sidebarWidth : 0;
    var effPanelW = (!mobile && !panelFloat && !panCollapsed && state.panelWidth) ? state.panelWidth : 0;
    if (effSideW && effPanelW && effSideW + effPanelW > maxDockTotal) {
      var ratio = maxDockTotal / (effSideW + effPanelW);
      effSideW = Math.max(200, Math.floor(effSideW * ratio));
      effPanelW = Math.max(240, Math.floor(maxDockTotal - effSideW));
    } else if (effSideW) {
      effSideW = Math.min(effSideW, Math.max(200, maxDockTotal - (panCollapsed || panelFloat ? 0 : 322)));
    } else if (effPanelW) {
      effPanelW = Math.min(effPanelW, Math.max(240, maxDockTotal - (sideCollapsed || sideFloat ? 0 : 268)));
    }
    if (!mobile && sidebarEl && !sideFloat) {
      sidebarEl.style.width = (!sideCollapsed && effSideW) ? effSideW + 'px' : '';
      sidebarEl.style.flexBasis = (!sideCollapsed && effSideW) ? effSideW + 'px' : '';
    }
    if (!mobile && panelEl && !panelFloat) {
      panelEl.hidden = false;
      panelEl.style.width = (!panCollapsed && effPanelW) ? effPanelW + 'px' : '';
      panelEl.style.flexBasis = (!panCollapsed && effPanelW) ? effPanelW + 'px' : '';
    }

    // 顶栏被隐藏时的应急恢复按钮
    ensureRecoveryBtn();
    if (recoveryBtn) {
      recoveryBtn.hidden = !(Boolean(state.widgets.topbar && state.widgets.topbar.hidden) && !editing && !mobile);
    }

    applySubControls();
    syncSelectedControls();
    syncStudioToolbarState();
  }

  function ensureFloatFromCurrent(id) {
    var meta = getWidgetMeta(id);
    var el = getWidgetEl(id);
    if (!meta || !el) return null;
    var cfg = state.widgets[id] || (state.widgets[id] = {});
    if (cfg.mode !== 'float') {
      if (id === 'panel') el.classList.remove('collapsed');
      var rect = el.getBoundingClientRect();
      var clamped = clampRect(rect.left, rect.top, Math.max(meta.minW, rect.width || 300), Math.max(meta.minH, rect.height || 120), meta);
      cfg.mode = 'float';
      cfg.x = clamped.x;
      cfg.y = clamped.y;
      cfg.w = clamped.w;
      cfg.h = clamped.h;
      cfg.z = Z_MAX;
    }
    return cfg;
  }

  function autoArrange() {
    if (isMobile()) return;
    var floatingIds = WIDGETS.filter(function (meta) {
      var cfg = state.widgets[meta.id];
      return cfg && cfg.mode === 'float' && !cfg.hidden;
    }).map(function (m) { return m.id; });

    if (!floatingIds.length) {
      toast('当前没有浮动控件需要整理', 'info');
      return;
    }

    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var pad = 16;
    var gap = COLLISION_GAP;
    var curTop = pad;

    // 1. 顶栏
    if (floatingIds.indexOf('topbar') !== -1) {
      var tb = state.widgets.topbar;
      tb.x = pad;
      tb.y = curTop;
      tb.w = Math.max(420, vw - pad * 2);
      tb.h = Math.max(52, tb.h || 52);
      curTop += tb.h + gap;
    } else if (!state.widgets.topbar || !state.widgets.topbar.hidden) {
      curTop = 62;
    }

    var curBottom = vh - pad;
    var mainLeft = pad;
    var mainRight = vw - pad;

    // 2. 左右侧栏
    if (floatingIds.indexOf('sidebar') !== -1) {
      var sb = state.widgets.sidebar;
      sb.w = Math.min(Math.max(sb.w || 248, 220), Math.round(vw * 0.22));
      sb.x = mainLeft;
      sb.y = curTop;
      sb.h = Math.max(240, curBottom - curTop);
      mainLeft += sb.w + gap;
    }
    if (floatingIds.indexOf('panel') !== -1) {
      var pn = state.widgets.panel;
      pn.w = Math.min(Math.max(pn.w || 280, 260), Math.round(vw * 0.24));
      pn.x = mainRight - pn.w;
      pn.y = curTop;
      pn.h = Math.max(240, curBottom - curTop);
      mainRight -= pn.w + gap;
    }

    var centerW = Math.max(320, mainRight - mainLeft);

    // 3. 顶部辅助条
    ['inChatSearch', 'groupBar', 'statusHud'].forEach(function (id) {
      if (floatingIds.indexOf(id) === -1) return;
      var c = state.widgets[id];
      var m = getWidgetMeta(id);
      c.x = mainLeft;
      c.y = curTop;
      c.w = centerW;
      c.h = Math.max(m.minH, Math.min(c.h || m.minH, 72));
      curTop += c.h + gap;
    });

    // 4. 底部输入栏与 TTS 条
    if (floatingIds.indexOf('ttsPlayer') !== -1) {
      var tts = state.widgets.ttsPlayer;
      tts.h = Math.max(40, Math.min(tts.h || 42, 56));
      tts.x = mainLeft;
      tts.w = centerW;
      tts.y = curBottom - tts.h;
      curBottom -= tts.h + gap;
    }
    if (floatingIds.indexOf('composer') !== -1) {
      var comp = state.widgets.composer;
      comp.h = Math.max(168, Math.min(comp.h || 180, Math.round((curBottom - curTop) * 0.34)));
      comp.x = mainLeft;
      comp.w = centerW;
      comp.y = curBottom - comp.h;
      curBottom -= comp.h + gap;
    }

    // 5. 消息区填满中心剩余空间
    if (floatingIds.indexOf('messages') !== -1) {
      var msg = state.widgets.messages;
      msg.x = mainLeft;
      msg.y = curTop;
      msg.w = centerW;
      msg.h = Math.max(220, curBottom - curTop);
    }

    applyLayout();
    persist(true);
    toast('已自动整理所有浮动控件（零重叠）', 'success');
  }

  function startWidgetDrag(id, e) {
    if (!editing || isMobile() || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    selectedWidgetId = id;
    var cfg = ensureFloatFromCurrent(id);
    if (!cfg) return;
    normalizeZOrder(id);
    applyLayout();

    var startX = e.clientX;
    var startY = e.clientY;
    var origX = cfg.x;
    var origY = cfg.y;
    var meta = getWidgetMeta(id);

    function onMove(ev) {
      var snapped = computeSmartSnap(id, origX + (ev.clientX - startX), origY + (ev.clientY - startY), cfg.w, cfg.h);
      var clamped = clampRect(snapped.x, snapped.y, cfg.w, cfg.h, meta);
      cfg.x = clamped.x;
      cfg.y = clamped.y;
      var el = getWidgetEl(id);
      if (el) {
        el.style.left = cfg.x + 'px';
        el.style.top = cfg.y + 'px';
      }
      showCoord(cfg.w + '×' + cfg.h + ' (' + cfg.x + ', ' + cfg.y + ')', ev.clientX, ev.clientY);
    }

    function onUp() {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      hideGuides();
      resolveCollisions(id, { x: origX, y: origY });
      applyLayout();
      syncSelectedControls();
      persist(false);
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  function startWidgetResize(id, dir, e) {
    if (!editing || isMobile() || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    selectedWidgetId = id;
    var cfg = ensureFloatFromCurrent(id);
    if (!cfg) return;
    normalizeZOrder(id);
    applyLayout();

    var startX = e.clientX;
    var startY = e.clientY;
    var orig = { x: cfg.x, y: cfg.y, w: cfg.w, h: cfg.h };
    var meta = getWidgetMeta(id);

    function onMove(ev) {
      var dx = ev.clientX - startX;
      var dy = ev.clientY - startY;
      var x = orig.x;
      var y = orig.y;
      var w = orig.w;
      var h = orig.h;
      if (dir.indexOf('e') !== -1) w = orig.w + dx;
      if (dir.indexOf('s') !== -1) h = orig.h + dy;
      if (dir.indexOf('w') !== -1) { w = orig.w - dx; x = orig.x + dx; }
      if (dir.indexOf('n') !== -1) { h = orig.h - dy; y = orig.y + dy; }
      if (state.snap) {
        w = Math.round(w / SNAP_GRID) * SNAP_GRID;
        h = Math.round(h / SNAP_GRID) * SNAP_GRID;
      }
      var c = clampRect(x, y, w, h, meta);
      cfg.x = c.x; cfg.y = c.y; cfg.w = c.w; cfg.h = c.h;
      var el = getWidgetEl(id);
      if (el) {
        el.style.left = cfg.x + 'px';
        el.style.top = cfg.y + 'px';
        el.style.width = cfg.w + 'px';
        el.style.height = cfg.h + 'px';
      }
      showCoord(cfg.w + '×' + cfg.h + ' (' + cfg.x + ', ' + cfg.y + ')', ev.clientX, ev.clientY);
    }

    function onUp() {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      hideGuides();
      resolveCollisions(id);
      applyLayout();
      syncSelectedControls();
      persist(false);
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  function decorateWidgets() {
    var dirs = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
    WIDGETS.forEach(function (meta) {
      var el = document.querySelector(meta.selector);
      if (!el || el.dataset.acLayoutDecorated === '1') return;
      el.dataset.acLayoutDecorated = '1';

      var handle = document.createElement('div');
      handle.className = 'ac-layout-handle';
      handle.addEventListener('mousedown', function (e) {
        if (e.target.closest('button')) return;
        startWidgetDrag(meta.id, e);
      });

      var title = document.createElement('span');
      title.className = 'ac-layout-handle-title';
      title.textContent = '⋮⋮ ' + meta.label;
      handle.appendChild(title);

      var modeBtn = document.createElement('button');
      modeBtn.type = 'button';
      modeBtn.className = 'ac-lh-btn';
      modeBtn.title = '切换 浮动 / 停靠';
      modeBtn.textContent = '⇄';
      modeBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var cfg = state.widgets[meta.id] || (state.widgets[meta.id] = {});
        if (cfg.mode === 'float') {
          delete cfg.mode;
        } else {
          ensureFloatFromCurrent(meta.id);
          resolveCollisions(meta.id);
        }
        selectedWidgetId = meta.id;
        applyLayout();
        persist(false);
      });
      handle.appendChild(modeBtn);

      var hideBtn = document.createElement('button');
      hideBtn.type = 'button';
      hideBtn.className = 'ac-lh-btn';
      hideBtn.title = '显示 / 隐藏此控件';
      hideBtn.setAttribute('aria-label', '显示或隐藏此控件');
      hideBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
      hideBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var cfg = state.widgets[meta.id] || (state.widgets[meta.id] = {});
        cfg.hidden = !cfg.hidden;
        applyLayout();
        persist(false);
      });
      handle.appendChild(hideBtn);

      var rstBtn = document.createElement('button');
      rstBtn.type = 'button';
      rstBtn.className = 'ac-lh-btn';
      rstBtn.title = '重置此控件';
      rstBtn.textContent = '↺';
      rstBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        delete state.widgets[meta.id];
        applyLayout();
        persist(false);
      });
      handle.appendChild(rstBtn);

      el.appendChild(handle);

      dirs.forEach(function (d) {
        var rh = document.createElement('div');
        rh.className = 'ac-resize-h ac-rh-' + d;
        rh.addEventListener('mousedown', function (e) { startWidgetResize(meta.id, d, e); });
        el.appendChild(rh);
      });
    });
  }

  // 常驻停靠态侧栏边缘调宽分割线
  function installDockedSplitters() {
    var sidebar = document.getElementById('acSidebar');
    if (sidebar && !sidebar.querySelector('.ac-dock-splitter.is-right')) {
      var spL = document.createElement('div');
      spL.className = 'ac-dock-splitter is-right';
      spL.title = '拖拽调整侧边栏宽度';
      spL.addEventListener('mousedown', function (e) {
        if (isMobile() || (state.widgets.sidebar && state.widgets.sidebar.mode === 'float')) return;
        e.preventDefault();
        var startX = e.clientX;
        var origW = sidebar.getBoundingClientRect().width;
        function onMove(ev) {
          var panEl = document.getElementById('acPanel');
          var otherW = (panEl && !panEl.classList.contains('collapsed') && (!state.widgets.panel || state.widgets.panel.mode !== 'float'))
            ? panEl.getBoundingClientRect().width
            : 0;
          var maxW = Math.min(520, Math.max(200, Math.max(440, window.innerWidth - 380) - otherW));
          var nw = Math.min(Math.max(Math.round(origW + (ev.clientX - startX)), 200), maxW);
          state.sidebarWidth = nw;
          sidebar.style.width = nw + 'px';
          sidebar.style.flexBasis = nw + 'px';
        }
        function onUp() {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          persist(false);
        }
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });
      sidebar.appendChild(spL);
    }

    var panel = document.getElementById('acPanel');
    if (panel && !panel.querySelector('.ac-dock-splitter.is-left')) {
      var spR = document.createElement('div');
      spR.className = 'ac-dock-splitter is-left';
      spR.title = '拖拽调整右侧面板宽度';
      spR.addEventListener('mousedown', function (e) {
        if (isMobile() || panel.classList.contains('collapsed') || (state.widgets.panel && state.widgets.panel.mode === 'float')) return;
        e.preventDefault();
        var startX = e.clientX;
        var origW = panel.getBoundingClientRect().width;
        function onMove(ev) {
          var sideEl = document.getElementById('acSidebar');
          var otherW = (sideEl && !sideEl.classList.contains('collapsed') && (!state.widgets.sidebar || state.widgets.sidebar.mode !== 'float'))
            ? sideEl.getBoundingClientRect().width
            : 0;
          var maxW = Math.min(560, Math.max(240, Math.max(440, window.innerWidth - 380) - otherW));
          var nw = Math.min(Math.max(Math.round(origW - (ev.clientX - startX)), 240), maxW);
          state.panelWidth = nw;
          panel.style.width = nw + 'px';
          panel.style.flexBasis = nw + 'px';
        }
        function onUp() {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          persist(false);
        }
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });
      panel.appendChild(spR);
    }
  }

  // 所有模态弹窗支持标题栏拖动与右下角缩放
  function enableDraggableModals() {
    document.querySelectorAll('.ac-modal').forEach(function (modal) {
      if (modal.dataset.acDragBound === '1') return;
      modal.dataset.acDragBound = '1';
      var head = modal.querySelector('.ac-modal-head');
      if (head) {
        head.style.cursor = 'move';
        head.title = '拖拽移动弹窗，双击复位居中';
        head.addEventListener('dblclick', function (e) {
          if (e.target.closest('button, input, select, a')) return;
          modal.style.position = '';
          modal.style.margin = '';
          modal.style.left = '';
          modal.style.top = '';
          modal.style.width = '';
          modal.style.height = '';
          modal.style.maxWidth = '';
        });
        head.addEventListener('mousedown', function (e) {
          if (isMobile() || e.button !== 0 || e.target.closest('button, input, select, a')) return;
          e.preventDefault();
          var r = modal.getBoundingClientRect();
          modal.style.position = 'fixed';
          modal.style.margin = '0';
          modal.style.left = r.left + 'px';
          modal.style.top = r.top + 'px';
          modal.style.width = r.width + 'px';
          var sx = e.clientX;
          var sy = e.clientY;
          var ox = r.left;
          var oy = r.top;
          function onMove(ev) {
            modal.style.left = Math.min(Math.max(0, ox + (ev.clientX - sx)), window.innerWidth - 100) + 'px';
            modal.style.top = Math.min(Math.max(0, oy + (ev.clientY - sy)), window.innerHeight - 48) + 'px';
          }
          function onUp() {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
          }
          document.addEventListener('mousemove', onMove);
          document.addEventListener('mouseup', onUp);
        });
      }
      var resizer = document.createElement('div');
      resizer.className = 'ac-modal-resizer';
      resizer.title = '拖拽调整弹窗大小';
      resizer.addEventListener('mousedown', function (e) {
        if (isMobile() || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        var r = modal.getBoundingClientRect();
        var sx = e.clientX;
        var sy = e.clientY;
        function onMove(ev) {
          modal.style.maxWidth = 'none';
          modal.style.width = Math.min(window.innerWidth - 24, Math.max(320, r.width + (ev.clientX - sx))) + 'px';
          modal.style.height = Math.min(window.innerHeight - 24, Math.max(200, r.height + (ev.clientY - sy))) + 'px';
        }
        function onUp() {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
        }
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });
      modal.appendChild(resizer);
    });
  }

  // 编辑模式内支持子控件拖拽排序
  function bindSubControlReorder() {
    var groups = [
      { key: 'topbarOrder', selector: '.ac-toolbar' },
      { key: 'composerOrder', selector: '.ac-input-tools-left' }
    ];
    groups.forEach(function (g) {
      var container = document.querySelector(g.selector);
      if (!container || container.dataset.acReorderBound === '1') return;
      container.dataset.acReorderBound = '1';
      var dragId = '';
      container.querySelectorAll('button, .ac-tool, .ac-comp-btn').forEach(function (btn) {
        if (!btn.id) return;
        btn.setAttribute('draggable', 'true');
        btn.addEventListener('dragstart', function (e) {
          if (!editing) { e.preventDefault(); return; }
          dragId = btn.id;
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        });
        btn.addEventListener('dragover', function (e) {
          if (!editing || !dragId || dragId === btn.id) return;
          e.preventDefault();
        });
        btn.addEventListener('drop', function (e) {
          if (!editing || !dragId || dragId === btn.id) return;
          e.preventDefault();
          var items = Array.prototype.slice.call(container.children).filter(function (c) { return Boolean(c.id); }).map(function (c) { return c.id; });
          var from = items.indexOf(dragId);
          var to = items.indexOf(btn.id);
          if (from !== -1 && to !== -1) {
            items.splice(from, 1);
            items.splice(to, 0, dragId);
            state[g.key] = items;
            applySubControls();
            persist(false);
          }
          dragId = '';
        });
      });
    });
  }

  function setGlobalOpacity(val, syncAll) {
    state.globalOpacity = clampAlpha(val, DEFAULT_GLOBAL_OPACITY);
    if (syncAll) {
      Object.keys(state.widgets).forEach(function (id) {
        if (state.widgets[id]) delete state.widgets[id].opacity;
      });
    }
    applyLayout();
    persist(false);
    window.dispatchEvent(new CustomEvent('ac-layout-opacity-change', { detail: { globalOpacity: state.globalOpacity } }));
  }

  function syncSelectedControls() {
    var op = document.getElementById('acLsOpacity');
    var opVal = document.getElementById('acLsOpacityVal');
    var selLabel = document.getElementById('acLsSelectedName');
    if (!op || !selLabel) return;
    if (!selectedWidgetId) {
      selLabel.textContent = '未选中';
      op.disabled = true;
      op.value = String(state.globalOpacity);
      if (opVal) opVal.textContent = state.globalOpacity + '%';
      return;
    }
    var meta = getWidgetMeta(selectedWidgetId);
    var cfg = state.widgets[selectedWidgetId] || {};
    selLabel.textContent = (meta ? meta.label : selectedWidgetId) + (cfg.opacity != null ? ' (单独)' : ' (跟随全局)');
    op.disabled = false;
    var val = cfg.opacity != null ? cfg.opacity : state.globalOpacity;
    op.value = String(val);
    if (opVal) opVal.textContent = val + '%';
  }

  function syncStudioToolbarState() {
    var gOp = document.getElementById('acLsGlobalOpacity');
    var gVal = document.getElementById('acLsGlobalOpacityVal');
    if (gOp && document.activeElement !== gOp) gOp.value = String(state.globalOpacity);
    if (gVal) gVal.textContent = state.globalOpacity + '%';
    var aoBtn = document.getElementById('acLsAntiOverlapBtn');
    if (aoBtn) aoBtn.classList.toggle('ac-btn-primary', state.antiOverlap);
  }

  function renderDrawer() {
    if (!drawerEl) return;
    drawerEl.textContent = '';

    var wSec = document.createElement('div');
    wSec.className = 'ac-ld-section';
    var wTitle = document.createElement('h4');
    wTitle.textContent = '工作区控件显隐与模式';
    wSec.appendChild(wTitle);
    WIDGETS.forEach(function (meta) {
      var cfg = state.widgets[meta.id] || {};
      var row = document.createElement('label');
      row.className = 'ac-ld-row';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !cfg.hidden;
      cb.addEventListener('change', function () {
        var c = state.widgets[meta.id] || (state.widgets[meta.id] = {});
        c.hidden = !cb.checked;
        applyLayout();
        persist(false);
      });
      var sp = document.createElement('span');
      sp.textContent = meta.label;
      var tag = document.createElement('button');
      tag.type = 'button';
      tag.className = 'ac-btn ac-btn-xs';
      tag.textContent = cfg.mode === 'float' ? '停靠' : '浮动';
      tag.addEventListener('click', function (e) {
        e.preventDefault();
        var c = state.widgets[meta.id] || (state.widgets[meta.id] = {});
        if (c.mode === 'float') {
          delete c.mode;
        } else {
          ensureFloatFromCurrent(meta.id);
          resolveCollisions(meta.id);
        }
        applyLayout();
        renderDrawer();
        persist(false);
      });
      row.appendChild(cb);
      row.appendChild(sp);
      row.appendChild(tag);
      wSec.appendChild(row);
    });
    drawerEl.appendChild(wSec);

    var sSec = document.createElement('div');
    sSec.className = 'ac-ld-section';
    var sTitle = document.createElement('h4');
    sTitle.textContent = '顶栏 / 输入栏子控件显隐（编辑态可拖排顺序）';
    sSec.appendChild(sTitle);
    SUB_CONTROLS.forEach(function (sc) {
      var row = document.createElement('label');
      row.className = 'ac-ld-row';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = state.subHidden.indexOf(sc.id) === -1;
      cb.addEventListener('change', function () {
        var idx = state.subHidden.indexOf(sc.id);
        if (cb.checked && idx !== -1) state.subHidden.splice(idx, 1);
        else if (!cb.checked && idx === -1) state.subHidden.push(sc.id);
        applySubControls();
        persist(false);
      });
      var sp = document.createElement('span');
      sp.textContent = sc.label;
      row.appendChild(cb);
      row.appendChild(sp);
      sSec.appendChild(row);
    });
    drawerEl.appendChild(sSec);

    // 自定义方案列表
    var slotKeys = Object.keys(state.customSlots || {});
    var slotSec = document.createElement('div');
    slotSec.className = 'ac-ld-section';
    var slotTitle = document.createElement('h4');
    slotTitle.textContent = '自定义命名方案';
    slotSec.appendChild(slotTitle);
    if (!slotKeys.length) {
      var empty = document.createElement('div');
      empty.className = 'ac-modal-hint';
      empty.textContent = '暂无已存方案，可点顶栏「存方案」保存当前布局。';
      slotSec.appendChild(empty);
    } else {
      slotKeys.forEach(function (name) {
        var row = document.createElement('div');
        row.className = 'ac-ld-row';
        var nm = document.createElement('span');
        nm.textContent = name;
        var loadB = document.createElement('button');
        loadB.type = 'button';
        loadB.className = 'ac-btn ac-btn-xs ac-btn-primary';
        loadB.textContent = '应用';
        loadB.addEventListener('click', function () {
          var s = state.customSlots[name];
          if (!s) return;
          var keepSlots = state.customSlots;
          state = normalizeState(s);
          state.customSlots = keepSlots;
          applyLayout();
          persist(true);
          toast('已应用布局方案「' + name + '」', 'success');
        });
        var delB = document.createElement('button');
        delB.type = 'button';
        delB.className = 'ac-btn ac-btn-xs ac-btn-danger';
        delB.textContent = '删';
        delB.addEventListener('click', function () {
          delete state.customSlots[name];
          renderDrawer();
          persist(true);
        });
        row.appendChild(nm);
        row.appendChild(loadB);
        row.appendChild(delB);
        slotSec.appendChild(row);
      });
    }
    drawerEl.appendChild(slotSec);
  }

  function buildStudioUI() {
    if (studioBar) return;

    guideV = document.createElement('div');
    guideV.className = 'ac-layout-guide-v';
    guideV.hidden = true;
    document.body.appendChild(guideV);

    guideH = document.createElement('div');
    guideH.className = 'ac-layout-guide-h';
    guideH.hidden = true;
    document.body.appendChild(guideH);

    coordPill = document.createElement('div');
    coordPill.className = 'ac-layout-coord';
    coordPill.hidden = true;
    document.body.appendChild(coordPill);

    studioBar = document.createElement('div');
    studioBar.id = 'acLayoutStudioBar';
    studioBar.className = 'ac-layout-studio-bar';
    studioBar.hidden = true;

    var title = document.createElement('strong');
    title.textContent = '布局编辑';
    studioBar.appendChild(title);

    var presetSel = document.createElement('select');
    presetSel.className = 'ac-ls-select';
    var defOpt = document.createElement('option');
    defOpt.value = '';
    defOpt.textContent = '套用预设…';
    presetSel.appendChild(defOpt);
    Object.keys(PRESET_LABELS).forEach(function (k) {
      var o = document.createElement('option');
      o.value = k;
      o.textContent = PRESET_LABELS[k];
      presetSel.appendChild(o);
    });
    presetSel.addEventListener('change', function () {
      var key = presetSel.value;
      if (!key || !PRESET_LABELS[key]) return;
      var keepSlots = state.customSlots;
      state = normalizeState(buildPresetLayout(key, window.innerWidth, window.innerHeight));
      state.customSlots = keepSlots;
      selectedWidgetId = '';
      applyLayout();
      renderDrawer();
      persist(true);
      toast('已切换预设：' + PRESET_LABELS[key], 'success');
      presetSel.value = '';
    });
    studioBar.appendChild(presetSel);

    var snapBtn = document.createElement('button');
    snapBtn.type = 'button';
    snapBtn.className = 'ac-btn ac-btn-xs' + (state.snap ? ' ac-btn-primary' : '');
    snapBtn.textContent = '磁吸';
    snapBtn.addEventListener('click', function () {
      state.snap = !state.snap;
      snapBtn.classList.toggle('ac-btn-primary', state.snap);
      persist(false);
    });
    studioBar.appendChild(snapBtn);

    var aoBtn = document.createElement('button');
    aoBtn.type = 'button';
    aoBtn.id = 'acLsAntiOverlapBtn';
    aoBtn.className = 'ac-btn ac-btn-xs' + (state.antiOverlap ? ' ac-btn-primary' : '');
    aoBtn.textContent = '防遮挡';
    aoBtn.title = '拖动或缩放结束时自动避开其他浮动控件';
    aoBtn.addEventListener('click', function () {
      state.antiOverlap = !state.antiOverlap;
      aoBtn.classList.toggle('ac-btn-primary', state.antiOverlap);
      persist(false);
    });
    studioBar.appendChild(aoBtn);

    var arrangeBtn = document.createElement('button');
    arrangeBtn.type = 'button';
    arrangeBtn.id = 'acLsAutoArrangeBtn';
    arrangeBtn.className = 'ac-btn ac-btn-xs';
    arrangeBtn.textContent = '自动整理';
    arrangeBtn.title = '一键消除浮动控件重叠并适配当前窗口';
    arrangeBtn.addEventListener('click', autoArrange);
    studioBar.appendChild(arrangeBtn);

    var drawerBtn = document.createElement('button');
    drawerBtn.type = 'button';
    drawerBtn.className = 'ac-btn ac-btn-xs';
    drawerBtn.textContent = '控件/方案';
    drawerBtn.addEventListener('click', function () {
      if (!drawerEl) return;
      renderDrawer();
      drawerEl.hidden = !drawerEl.hidden;
    });
    studioBar.appendChild(drawerBtn);

    // 全局统一透明度
    var gLabel = document.createElement('span');
    gLabel.className = 'ac-ls-sel';
    gLabel.textContent = '全局透明度';
    studioBar.appendChild(gLabel);

    var gOpSlider = document.createElement('input');
    gOpSlider.type = 'range';
    gOpSlider.id = 'acLsGlobalOpacity';
    gOpSlider.min = String(MIN_OPACITY);
    gOpSlider.max = String(MAX_OPACITY);
    gOpSlider.value = String(state.globalOpacity);
    gOpSlider.title = '统一调节所有控件底色不透明度';
    gOpSlider.className = 'ac-ls-opacity';
    gOpSlider.addEventListener('input', function () {
      var val = clampAlpha(gOpSlider.value, DEFAULT_GLOBAL_OPACITY);
      state.globalOpacity = val;
      document.documentElement.style.setProperty('--ac-global-widget-alpha', val + '%');
      WIDGETS.forEach(function (m) {
        var el = document.querySelector(m.selector);
        if (el) applyWidgetAlpha(el, state.widgets[m.id] || {}, isMobile());
      });
      var gv = document.getElementById('acLsGlobalOpacityVal');
      if (gv) gv.textContent = val + '%';
    });
    gOpSlider.addEventListener('change', function () {
      setGlobalOpacity(gOpSlider.value, false);
    });
    studioBar.appendChild(gOpSlider);

    var gOpVal = document.createElement('span');
    gOpVal.id = 'acLsGlobalOpacityVal';
    gOpVal.className = 'ac-ls-sel';
    gOpVal.textContent = state.globalOpacity + '%';
    studioBar.appendChild(gOpVal);

    var syncOpBtn = document.createElement('button');
    syncOpBtn.type = 'button';
    syncOpBtn.id = 'acLsSyncOpacityBtn';
    syncOpBtn.className = 'ac-btn ac-btn-xs';
    syncOpBtn.textContent = '统一全部';
    syncOpBtn.title = '清除单控件覆盖，让全部 9 个控件统一使用全局透明度';
    syncOpBtn.addEventListener('click', function () {
      setGlobalOpacity(state.globalOpacity, true);
      toast('已将全部控件统一为 ' + state.globalOpacity + '% 透明度', 'success');
    });
    studioBar.appendChild(syncOpBtn);

    // 选中单控件微调
    var selLabel = document.createElement('span');
    selLabel.id = 'acLsSelectedName';
    selLabel.className = 'ac-ls-sel';
    selLabel.textContent = '未选中';
    studioBar.appendChild(selLabel);

    var opSlider = document.createElement('input');
    opSlider.type = 'range';
    opSlider.id = 'acLsOpacity';
    opSlider.min = String(MIN_OPACITY);
    opSlider.max = String(MAX_OPACITY);
    opSlider.value = String(state.globalOpacity);
    opSlider.disabled = true;
    opSlider.title = '选中控件单控透明度微调';
    opSlider.className = 'ac-ls-opacity';
    opSlider.addEventListener('input', function () {
      if (!selectedWidgetId) return;
      var c = state.widgets[selectedWidgetId] || (state.widgets[selectedWidgetId] = {});
      c.opacity = clampAlpha(opSlider.value, state.globalOpacity);
      var el = getWidgetEl(selectedWidgetId);
      if (el) applyWidgetAlpha(el, c, isMobile());
      var ov = document.getElementById('acLsOpacityVal');
      if (ov) ov.textContent = c.opacity + '%';
    });
    opSlider.addEventListener('change', function () {
      syncSelectedControls();
      persist(false);
    });
    studioBar.appendChild(opSlider);

    var opVal = document.createElement('span');
    opVal.id = 'acLsOpacityVal';
    opVal.className = 'ac-ls-sel';
    opVal.textContent = state.globalOpacity + '%';
    studioBar.appendChild(opVal);

    var saveSlotBtn = document.createElement('button');
    saveSlotBtn.type = 'button';
    saveSlotBtn.className = 'ac-btn ac-btn-xs';
    saveSlotBtn.textContent = '存方案';
    saveSlotBtn.addEventListener('click', function () {
      var name = window.prompt('输入布局方案名称：', '');
      if (!name || !name.trim()) return;
      var snap = clone(state);
      delete snap.customSlots;
      state.customSlots[name.trim().slice(0, 32)] = snap;
      renderDrawer();
      persist(true);
      toast('已保存方案「' + name.trim() + '」', 'success');
    });
    studioBar.appendChild(saveSlotBtn);

    var expBtn = document.createElement('button');
    expBtn.type = 'button';
    expBtn.className = 'ac-btn ac-btn-xs';
    expBtn.textContent = '导出';
    expBtn.addEventListener('click', function () {
      var blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'ai-chat-layout.json';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    });
    studioBar.appendChild(expBtn);

    var impInput = document.createElement('input');
    impInput.type = 'file';
    impInput.accept = '.json';
    impInput.hidden = true;
    impInput.addEventListener('change', function () {
      var f = impInput.files && impInput.files[0];
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function (ev) {
        try {
          state = normalizeState(JSON.parse(String(ev.target.result || '{}')));
          applyLayout();
          renderDrawer();
          persist(true);
          toast('已导入布局配置', 'success');
        } catch (err) {
          toast('布局 JSON 格式错误', 'error');
        }
      };
      reader.readAsText(f);
      impInput.value = '';
    });
    var impBtn = document.createElement('button');
    impBtn.type = 'button';
    impBtn.className = 'ac-btn ac-btn-xs';
    impBtn.textContent = '导入';
    impBtn.addEventListener('click', function () { impInput.click(); });
    studioBar.appendChild(impBtn);
    studioBar.appendChild(impInput);

    var resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'ac-btn ac-btn-xs ac-btn-danger';
    resetBtn.textContent = '重置全部';
    resetBtn.addEventListener('click', function () {
      if (!window.confirm('恢复默认布局？（自定义命名方案会保留）')) return;
      var keepSlots = state.customSlots;
      state = normalizeState({ customSlots: keepSlots });
      selectedWidgetId = '';
      applyLayout();
      renderDrawer();
      persist(true);
      toast('已恢复默认布局', 'success');
    });
    studioBar.appendChild(resetBtn);

    var doneBtn = document.createElement('button');
    doneBtn.type = 'button';
    doneBtn.className = 'ac-btn ac-btn-xs ac-btn-primary';
    doneBtn.textContent = '完成并保存';
    doneBtn.addEventListener('click', function () { toggleEditMode(false); });
    studioBar.appendChild(doneBtn);

    document.body.appendChild(studioBar);

    drawerEl = document.createElement('div');
    drawerEl.id = 'acLayoutWidgetsDrawer';
    drawerEl.className = 'ac-layout-drawer';
    drawerEl.hidden = true;
    document.body.appendChild(drawerEl);
  }

  function toggleEditMode(forceState) {
    if (isMobile()) {
      toast('移动端屏幕较窄，请使用桌面端自定义自由布局', 'info');
      return;
    }
    editing = forceState !== undefined ? Boolean(forceState) : !editing;
    buildStudioUI();
    decorateWidgets();
    bindSubControlReorder();
    document.body.classList.toggle('ac-layout-editing', editing);
    if (studioBar) studioBar.hidden = !editing;
    if (!editing && drawerEl) drawerEl.hidden = true;
    if (!editing) {
      hideGuides();
      selectedWidgetId = '';
      persist(true);
      toast('布局已保存', 'success');
    }
    applyLayout();
    window.dispatchEvent(new CustomEvent('ac-layout-editing-change', { detail: { editing: editing } }));
  }

  function init(config) {
    hooks = config || {};
    var serverLayout = hooks.getInitialLayout ? hooks.getInitialLayout() : null;
    var localLayout = readLocal();
    if (serverLayout && Object.keys(serverLayout).length) {
      state = normalizeState(serverLayout);
      writeLocal();
    } else if (localLayout) {
      state = normalizeState(localLayout);
    }
    decorateWidgets();
    installDockedSplitters();
    enableDraggableModals();
    applyLayout();

    var editBtn = document.getElementById('acLayoutEditBtn');
    if (editBtn && editBtn.dataset.acBound !== '1') {
      editBtn.dataset.acBound = '1';
      editBtn.addEventListener('click', function () { toggleEditMode(); });
    }

    if (!window._acLayoutKeysBound) {
      window._acLayoutKeysBound = true;
      // 正常模式下点击浮动控件自动置前（仍在 30..69 安全层内）
      document.addEventListener('pointerdown', function (e) {
        if (isMobile()) return;
        var el = e.target && e.target.closest ? e.target.closest('[data-ac-widget-id].ac-layout-floating') : null;
        if (!el) return;
        var id = el.dataset.acWidgetId;
        if (!id || !state.widgets[id]) return;
        if (editing) {
          selectedWidgetId = id;
          syncSelectedControls();
          WIDGETS.forEach(function (m) {
            var we = document.querySelector(m.selector);
            if (we) we.classList.toggle('ac-layout-selected', m.id === id);
          });
        }
        normalizeZOrder(id);
      }, true);

      document.addEventListener('keydown', function (e) {
        if (e.altKey && (e.key === 'l' || e.key === 'L')) {
          e.preventDefault();
          toggleEditMode();
        } else if (e.key === 'Escape' && editing) {
          toggleEditMode(false);
        }
      });
      window.addEventListener('resize', function () { applyLayout(); });
    }

    if (typeof window.ResizeObserver === 'function') {
      var composerEl = document.querySelector('.ac-composer-wrap');
      if (composerEl && composerEl.dataset.acRoBound !== '1') {
        composerEl.dataset.acRoBound = '1';
        var ro = new window.ResizeObserver(function () {
          if (composerEl.classList.contains('ac-layout-floating')) {
            applyDockSafeClearance(isMobile());
          }
        });
        ro.observe(composerEl);
      }
    }
  }

  window.AiChatLayout = {
    init: init,
    toggleEditMode: toggleEditMode,
    isEditing: function () { return editing; },
    applyLayout: applyLayout,
    getState: function () { return clone(state); },
    getGlobalOpacity: function () { return state.globalOpacity; },
    setGlobalOpacity: setGlobalOpacity,
    autoArrange: autoArrange,
    resolveCollisions: resolveCollisions,
    _test: {
      normalizeState: normalizeState,
      buildPresetLayout: buildPresetLayout,
      resolveRectOverlap: resolveRectOverlap,
      clampRect: clampRect,
      rectsOverlap: rectsOverlap
    }
  };
})();
