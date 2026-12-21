/**
 * AI 聊天自由布局引擎（window.AiChatLayout）
 * 能力：
 *  - 5 大核心工作区（侧边栏 / 顶栏 / 消息区 / 输入栏 / 右侧面板）与浮动控件（HUD / 群聊栏 / 内搜索 / TTS 播放条）自由拖动、8 方向缩放、隐藏、置顶、透明度调节
 *  - 顶栏与输入栏内部子控件独立显隐与拖拽排序
 *  - 停靠态常驻侧栏边缘拉宽分割线（非编辑态亦可用）
 *  - 编辑模式（Alt+L / 顶栏「布局」按钮）：12px 网格磁吸 + 智能中心/边缘对齐参考线 + 实时坐标尺寸角标
 *  - 4 套内置预设（默认大厂 / 视觉小说 RP / 极简专注 / 自由浮动）+ 自定义命名方案 + 导入/导出 JSON
 *  - 所有模态弹窗支持标题栏拖动与右下角缩放
 *  - localStorage 即时镜像（零闪烁）+ 云端 /ai-chat/api/layout-prefs 防抖持久化；移动端（<=768px）自动回退响应式
 */
(function () {
  'use strict';

  var LS_KEY = 'ac_layout_prefs_v1';
  var SNAP_GRID = 12;
  var SNAP_THRESHOLD = 8;
  var MOBILE_BP = 768;

  var WIDGETS = [
    { id: 'sidebar', selector: '#acSidebar', label: '左侧会话栏', canFloat: true, minW: 180, minH: 200 },
    { id: 'topbar', selector: '.ac-topbar', label: '顶部导航栏', canFloat: true, minW: 320, minH: 44 },
    { id: 'messages', selector: '.ac-messages-wrap', label: '主对话消息区', canFloat: true, minW: 280, minH: 180 },
    { id: 'composer', selector: '.ac-composer-wrap', label: '底部输入栏', canFloat: true, minW: 280, minH: 88 },
    { id: 'panel', selector: '#acPanel', label: '右侧高级面板', canFloat: true, minW: 220, minH: 200 },
    { id: 'statusHud', selector: '#acStatusHud', label: '剧情状态栏 HUD', canFloat: true, minW: 200, minH: 40 },
    { id: 'groupBar', selector: '#acGroupBar', label: '群聊成员栏', canFloat: true, minW: 220, minH: 40 },
    { id: 'inChatSearch', selector: '#acInChatSearch', label: '会话内搜索条', canFloat: true, minW: 240, minH: 38 },
    { id: 'ttsPlayer', selector: '#acTtsPlayerBar', label: 'TTS 播放条', canFloat: true, minW: 220, minH: 36 }
  ];

  var SUB_CONTROLS = [
    { id: 'acModelBtn', group: 'topbar', label: '模型切换胶囊' },
    { id: 'acRoleBtn', group: 'topbar', label: '角色选择胶囊' },
    { id: 'acPersonaBtn', group: 'topbar', label: '我的人设胶囊' },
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
    { id: 'acPickPrompt', group: 'composer', label: '提示词库' },
    { id: 'acVoiceBtn', group: 'composer', label: '语音输入' },
    { id: 'acTokenModeBtn', group: 'composer', label: 'Token 省流模式' }
  ];

  var PRESETS = {
    default: { label: '默认大厂', widgets: {}, subHidden: [], topbarOrder: [], composerOrder: [], sidebarWidth: 0, panelWidth: 0 },
    vn: {
      label: '视觉小说 RP',
      sidebarWidth: 232,
      panelWidth: 300,
      subHidden: ['acPlazaBtn', 'acFullscreenBtn'],
      widgets: {
        composer: { mode: 'float', x: 180, y: 540, w: 860, h: 148, opacity: 88, z: 22 },
        statusHud: { mode: 'float', x: 260, y: 66, w: 520, h: 64, opacity: 86, z: 24 }
      }
    },
    focus: {
      label: '极简专注',
      widgets: {
        sidebar: { hidden: true },
        panel: { hidden: true }
      },
      subHidden: ['acPlazaBtn', 'acPinnedBtn', 'acShareBtn', 'acPredictBtn']
    },
    floating: {
      label: '自由浮动工作台',
      widgets: {
        sidebar: { mode: 'float', x: 18, y: 64, w: 256, h: 580, opacity: 94, z: 18 },
        messages: { mode: 'float', x: 288, y: 64, w: 680, h: 420, opacity: 96, z: 15 },
        composer: { mode: 'float', x: 288, y: 498, w: 680, h: 146, opacity: 96, z: 20 },
        panel: { mode: 'float', x: 982, y: 64, w: 280, h: 580, opacity: 94, z: 18 }
      }
    }
  };

  var state = {
    snap: true,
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
  var zCounter = 30;
  var studioBar = null;
  var drawerEl = null;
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
    return {
      snap: src.snap !== false,
      sidebarWidth: src.sidebarWidth ? Math.min(Math.max(parseInt(src.sidebarWidth, 10) || 0, 180), 520) : 0,
      panelWidth: src.panelWidth ? Math.min(Math.max(parseInt(src.panelWidth, 10) || 0, 220), 560) : 0,
      widgets: (src.widgets && typeof src.widgets === 'object') ? clone(src.widgets) : {},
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

  function clampRect(x, y, w, h, meta) {
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var cw = Math.min(Math.max(w, (meta && meta.minW) || 120), Math.max(180, vw - 16));
    var ch = Math.min(Math.max(h, (meta && meta.minH) || 40), Math.max(80, vh - 16));
    var cx = Math.min(Math.max(x, 0), Math.max(0, vw - Math.min(cw, 80)));
    var cy = Math.min(Math.max(y, 0), Math.max(0, vh - 40));
    return { x: Math.round(cx), y: Math.round(cy), w: Math.round(cw), h: Math.round(ch) };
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

  function applySubControls() {
    SUB_CONTROLS.forEach(function (sc) {
      var el = document.getElementById(sc.id);
      if (!el) return;
      el.classList.toggle('ac-sub-hidden', state.subHidden.indexOf(sc.id) !== -1);
    });
    // 按自定义顺序重排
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

  function applyLayout() {
    var mobile = isMobile();
    var sidebarEl = document.getElementById('acSidebar');
    var panelEl = document.getElementById('acPanel');

    WIDGETS.forEach(function (meta) {
      var el = document.querySelector(meta.selector);
      if (!el) return;
      var cfg = state.widgets[meta.id] || {};
      el.dataset.acWidgetId = meta.id;

      // 显隐
      el.classList.toggle('ac-layout-hidden', Boolean(cfg.hidden) && !editing);
      el.classList.toggle('ac-layout-hidden-preview', Boolean(cfg.hidden) && editing);

      // 清除浮动样式（透明度改走 --ac-widget-alpha，仅调控件底色不淡化内部图片与头像）
      el.style.opacity = '';
      if (mobile || cfg.mode !== 'float') {
        el.classList.remove('ac-layout-floating');
        el.style.left = '';
        el.style.top = '';
        el.style.width = '';
        el.style.height = '';
        el.style.zIndex = '';
        if (cfg.opacity != null && cfg.opacity < 100 && !mobile) {
          var dockedAlpha = Math.min(Math.max(Number(cfg.opacity), 40), 100);
          el.style.setProperty('--ac-widget-alpha', dockedAlpha + '%');
          el.classList.add('ac-widget-translucent');
        } else {
          el.style.removeProperty('--ac-widget-alpha');
          el.classList.remove('ac-widget-translucent');
        }
      } else {
        var r = clampRect(
          cfg.x != null ? Number(cfg.x) : 40,
          cfg.y != null ? Number(cfg.y) : 64,
          cfg.w != null ? Number(cfg.w) : Math.max(meta.minW, 320),
          cfg.h != null ? Number(cfg.h) : Math.max(meta.minH, 240),
          meta
        );
        el.classList.add('ac-layout-floating');
        el.style.left = r.x + 'px';
        el.style.top = r.y + 'px';
        el.style.width = r.w + 'px';
        el.style.height = r.h + 'px';
        el.style.zIndex = String(cfg.z || 20);
        if (cfg.opacity != null && cfg.opacity < 100) {
          var floatAlpha = Math.min(Math.max(Number(cfg.opacity), 40), 100);
          el.style.setProperty('--ac-widget-alpha', floatAlpha + '%');
          el.classList.add('ac-widget-translucent');
        } else {
          el.style.removeProperty('--ac-widget-alpha');
          el.classList.remove('ac-widget-translucent');
        }
      }
      el.classList.toggle('ac-layout-selected', editing && selectedWidgetId === meta.id);
    });

    // 停靠态侧栏宽度
    if (!mobile && sidebarEl && (!state.widgets.sidebar || state.widgets.sidebar.mode !== 'float')) {
      sidebarEl.style.width = state.sidebarWidth ? state.sidebarWidth + 'px' : '';
      sidebarEl.style.flexBasis = state.sidebarWidth ? state.sidebarWidth + 'px' : '';
    }
    if (!mobile && panelEl && !panelEl.classList.contains('collapsed') && (!state.widgets.panel || state.widgets.panel.mode !== 'float')) {
      panelEl.style.width = state.panelWidth ? state.panelWidth + 'px' : '';
      panelEl.style.flexBasis = state.panelWidth ? state.panelWidth + 'px' : '';
    }

    applySubControls();
    syncSelectedControls();
  }

  function ensureFloatFromCurrent(id) {
    var meta = getWidgetMeta(id);
    var el = getWidgetEl(id);
    if (!meta || !el) return null;
    var cfg = state.widgets[id] || (state.widgets[id] = {});
    if (cfg.mode !== 'float') {
      var rect = el.getBoundingClientRect();
      var clamped = clampRect(rect.left, rect.top, Math.max(meta.minW, rect.width || 300), Math.max(meta.minH, rect.height || 120), meta);
      cfg.mode = 'float';
      cfg.x = clamped.x;
      cfg.y = clamped.y;
      cfg.w = clamped.w;
      cfg.h = clamped.h;
      cfg.z = ++zCounter;
      if (cfg.opacity == null) cfg.opacity = 100;
    }
    return cfg;
  }

  function startWidgetDrag(id, e) {
    if (!editing || isMobile() || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    selectedWidgetId = id;
    var cfg = ensureFloatFromCurrent(id);
    if (!cfg) return;
    cfg.z = ++zCounter;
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
      hideBtn.textContent = '👁';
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
          var nw = Math.min(Math.max(Math.round(origW + (ev.clientX - startX)), 180), 520);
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
          var nw = Math.min(Math.max(Math.round(origW - (ev.clientX - startX)), 220), 560);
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

  function syncSelectedControls() {
    var op = document.getElementById('acLsOpacity');
    var opVal = document.getElementById('acLsOpacityVal');
    var selLabel = document.getElementById('acLsSelectedName');
    if (!op || !selLabel) return;
    if (!selectedWidgetId) {
      selLabel.textContent = '未选中';
      op.disabled = true;
      return;
    }
    var meta = getWidgetMeta(selectedWidgetId);
    var cfg = state.widgets[selectedWidgetId] || {};
    selLabel.textContent = meta ? meta.label : selectedWidgetId;
    op.disabled = false;
    var val = cfg.opacity != null ? cfg.opacity : 100;
    op.value = String(val);
    if (opVal) opVal.textContent = val + '%';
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
        if (c.mode === 'float') delete c.mode;
        else ensureFloatFromCurrent(meta.id);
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
    Object.keys(PRESETS).forEach(function (k) {
      var o = document.createElement('option');
      o.value = k;
      o.textContent = PRESETS[k].label;
      presetSel.appendChild(o);
    });
    presetSel.addEventListener('change', function () {
      var p = PRESETS[presetSel.value];
      if (!p) return;
      var keepSlots = state.customSlots;
      state = normalizeState(p);
      state.customSlots = keepSlots;
      applyLayout();
      renderDrawer();
      persist(true);
      toast('已切换预设：' + p.label, 'success');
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

    var selLabel = document.createElement('span');
    selLabel.id = 'acLsSelectedName';
    selLabel.className = 'ac-ls-sel';
    selLabel.textContent = '未选中';
    studioBar.appendChild(selLabel);

    var opSlider = document.createElement('input');
    opSlider.type = 'range';
    opSlider.id = 'acLsOpacity';
    opSlider.min = '40';
    opSlider.max = '100';
    opSlider.value = '100';
    opSlider.disabled = true;
    opSlider.title = '选中控件透明度';
    opSlider.className = 'ac-ls-opacity';
    opSlider.addEventListener('input', function () {
      if (!selectedWidgetId) return;
      var c = state.widgets[selectedWidgetId] || (state.widgets[selectedWidgetId] = {});
      c.opacity = Math.min(Math.max(parseInt(opSlider.value, 10) || 100, 40), 100);
      var el = getWidgetEl(selectedWidgetId);
      if (el) {
        el.style.opacity = '';
        if (c.opacity < 100) {
          el.style.setProperty('--ac-widget-alpha', c.opacity + '%');
          el.classList.add('ac-widget-translucent');
        } else {
          el.style.removeProperty('--ac-widget-alpha');
          el.classList.remove('ac-widget-translucent');
        }
      }
      var ov = document.getElementById('acLsOpacityVal');
      if (ov) ov.textContent = c.opacity + '%';
    });
    opSlider.addEventListener('change', function () { persist(false); });
    studioBar.appendChild(opSlider);

    var opVal = document.createElement('span');
    opVal.id = 'acLsOpacityVal';
    opVal.className = 'ac-ls-sel';
    opVal.textContent = '100%';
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
  }

  window.AiChatLayout = {
    init: init,
    toggleEditMode: toggleEditMode,
    isEditing: function () { return editing; },
    applyLayout: applyLayout,
    getState: function () { return clone(state); }
  };
})();
