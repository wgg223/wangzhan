/**
 * AI 创作画布主流增强插件（对标 Lovart / Recraft / ComfyUI / Figma AI Canvas）
 * - 主流工作流模板库（5 套一键套用模板）
 * - Ctrl+K / Cmd+K 快速命令与节点定位面板
 * - 框选双图左右滑动对比弹窗（Compare Split）
 * - 一键「✨ 生成 2 个变体」扇形展开连线
 * - 一键「🎨 4 风格对比矩阵」并排横向测评
 */
(function () {
  'use strict';

  var CSS = [
    '.acp-mask{position:fixed;inset:0;z-index:9200;background:rgba(8,11,19,.72);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:20px}',
    '.acp-dialog{width:min(760px,100%);max-height:84vh;background:#141824;color:#f1f5f9;border:1px solid #2c3140;border-radius:16px;box-shadow:0 24px 64px rgba(0,0,0,.55);display:flex;flex-direction:column;overflow:hidden}',
    '.acp-dialog--narrow{width:min(560px,100%)}',
    '.acp-dialog--wide{width:min(920px,100%)}',
    '.acp-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid #262b3a}',
    '.acp-title{font-size:15px;font-weight:700;margin:0}',
    '.acp-close{width:30px;height:30px;border:0;border-radius:8px;background:transparent;color:#94a3b8;font-size:18px;cursor:pointer}',
    '.acp-close:hover{background:#232838;color:#fff}',
    '.acp-body{padding:16px 18px;overflow-y:auto}',
    '.acp-tpl-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}',
    '.acp-tpl-card{display:flex;flex-direction:column;gap:8px;padding:14px;border:1px solid #2c3140;border-radius:12px;background:#191d2b;cursor:pointer;text-align:left;color:inherit;transition:transform .14s,border-color .14s}',
    '.acp-tpl-card:hover{border-color:#7c6ef6;transform:translateY(-2px);background:#1f2436}',
    '.acp-tpl-icon{font-size:22px}',
    '.acp-tpl-name{font-size:14px;font-weight:650}',
    '.acp-tpl-desc{font-size:12px;color:#94a3b8;line-height:1.5}',
    '.acp-tpl-meta{font-size:11px;color:#a5b4fc;margin-top:auto}',
    '.acp-cmd-input{width:100%;padding:13px 16px;border:0;border-bottom:1px solid #262b3a;background:#0f131d;color:#f8fafc;font-size:14px;outline:none;box-sizing:border-box}',
    '.acp-cmd-list{max-height:52vh;overflow-y:auto;padding:8px}',
    '.acp-cmd-section{padding:6px 10px 4px;font-size:11px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:.04em}',
    '.acp-cmd-item{display:flex;align-items:center;gap:10px;width:100%;padding:9px 11px;border:0;border-radius:8px;background:transparent;color:#e2e8f0;font-size:13px;text-align:left;cursor:pointer}',
    '.acp-cmd-item:hover,.acp-cmd-item.is-active{background:#24293b;color:#fff}',
    '.acp-cmd-badge{font-size:10px;padding:2px 6px;border-radius:5px;background:#262b3a;color:#a5b4fc;flex-shrink:0}',
    '.acp-cmd-sub{margin-left:auto;font-size:11px;color:#64748b;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.acp-compare-stage{position:relative;width:100%;height:56vh;min-height:300px;background:#0b0e16;border-radius:12px;overflow:hidden}',
    '.acp-compare-stage img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none;user-select:none}',
    '.acp-compare-left{position:absolute;inset:0;overflow:hidden;clip-path:inset(0 50% 0 0)}',
    '.acp-compare-line{position:absolute;top:0;bottom:0;left:50%;width:2px;background:#fff;box-shadow:0 0 10px rgba(0,0,0,.8);pointer-events:none;z-index:3}',
    '.acp-compare-range{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:ew-resize;margin:0;z-index:4}',
    '.acp-compare-tag{position:absolute;bottom:10px;padding:3px 9px;border-radius:999px;background:rgba(15,23,42,.78);color:#fff;font-size:11px;z-index:3;pointer-events:none}',
    '.acp-compare-tag.l{left:12px}.acp-compare-tag.r{right:12px}',
    '.acp-compare-meta{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px}',
    '.acp-compare-card{padding:10px 12px;border:1px solid #2c3140;border-radius:10px;background:#191d2b;font-size:12px;color:#cbd5e1}',
    '.acp-compare-card b{display:block;color:#f8fafc;margin-bottom:4px}',
    '.acp-btn{padding:6px 12px;border:1px solid #334155;border-radius:8px;background:#1e293b;color:#f1f5f9;font-size:12px;cursor:pointer}',
    '.acp-btn:hover{background:#334155}'
  ].join('');

  var styleEl = document.createElement('style');
  styleEl.textContent = CSS;
  document.head.appendChild(styleEl);

  function canvasApi() {
    var root = document.getElementById('aiimgCanvasRoot');
    return (root && root.__aiImageCanvas) || null;
  }

  function toast(msg, type) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg, type || 'info');
      return;
    }
    var el = document.createElement('div');
    el.textContent = msg;
    el.style.cssText = 'position:fixed;left:50%;bottom:30px;transform:translateX(-50%);z-index:9999;'
      + 'background:rgba(15,23,42,.95);color:#fff;padding:9px 16px;border-radius:9px;font-size:13px;';
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 2500);
  }

  function pageData() {
    var el = document.getElementById('ai-canvas-data');
    try { return JSON.parse((el && el.textContent) || '{}'); } catch (e) { return {}; }
  }

  // ============ 1. 主流工作流模板库 ============
  var TEMPLATES = [
    {
      id: 'basic-t2i',
      icon: '🚀',
      name: '文生图基础流',
      desc: '最简洁的 Text 提示词 → Image 结果工作流，适合快速验证创意。',
      meta: '2 个节点 · 1 条连线',
      build: function (api, cx, cy) {
        var t = api.addNodeExternal('text', { x: cx - 220, y: cy }, { text: '一只在月球咖啡馆看书的橘猫，电影感光影，8K 细节' });
        var img = api.addNodeExternal('image', { x: cx + 180, y: cy }, {});
        if (t && img) api.connectExternal(t.id, img.id);
      }
    },
    {
      id: 'multi-ref-fusion',
      icon: '🎭',
      name: '多参考图风格融合',
      desc: '2 张参考图汇聚至同一条融合提示词节点，一键实现主体+画风融合。',
      meta: '5 个节点 · 含分组框',
      build: function (api, cx, cy) {
        api.addNodeExternal('group', { x: cx - 260, y: cy }, {
          x: cx - 500, y: cy - 250, width: 1000, height: 500, name: '多参考图融合工作流', color: 'blue'
        });
        var r1 = api.addNodeExternal('upload', { x: cx - 340, y: cy - 110 }, { name: '主体参考图' });
        var r2 = api.addNodeExternal('upload', { x: cx - 340, y: cy + 130 }, { name: '画风参考图' });
        var t = api.addNodeExternal('text', { x: cx, y: cy }, { text: '保留主体姿态与服饰，融合第二张参考图的光影与艺术笔触，高清细节' });
        var img = api.addNodeExternal('image', { x: cx + 340, y: cy }, {});
        if (r1 && t) api.connectExternal(r1.id, t.id);
        if (r2 && t) api.connectExternal(r2.id, t.id);
        if (t && img) api.connectExternal(t.id, img.id);
      }
    },
    {
      id: 'character-turnaround',
      icon: '🧍',
      name: '角色多视角延展',
      desc: '以 1 张角色参考图为源，扇形拓展正面特写、全身侧面、动态半身三条分支。',
      meta: '7 个节点 · 6 条连线',
      build: function (api, cx, cy) {
        var r = api.addNodeExternal('upload', { x: cx - 420, y: cy }, { name: '角色原画参考' });
        var specs = [
          { dy: -220, text: '同角色正面头部特写，眼神柔和，棚拍柔光，高清立绘' },
          { dy: 0, text: '同角色侧面全身三视图设定，服饰纹理清晰，纯白背景' },
          { dy: 220, text: '同角色动态半身插画，微风吹动发丝，电影感逆光' }
        ];
        specs.forEach(function (sp) {
          var t = api.addNodeExternal('text', { x: cx - 60, y: cy + sp.dy }, { text: sp.text });
          var img = api.addNodeExternal('image', { x: cx + 280, y: cy + sp.dy }, {});
          if (r && t) api.connectExternal(r.id, t.id);
          if (t && img) api.connectExternal(t.id, img.id);
        });
      }
    },
    {
      id: 'ecommerce-matrix',
      icon: '🛍️',
      name: '电商/海报视觉探索',
      desc: '同一产品描述快速衍生「摄影写实 / 3D 渲染 / 扁平插画」三种商业风格分支。',
      meta: '5 个节点 · 含评审便签',
      build: function (api, cx, cy) {
        api.addNodeExternal('note', { x: cx - 320, y: cy - 230 }, {
          name: '设计要点', color: 'amber', text: '目标：突出主体质感\n比例推荐：3:4 或 1:1\n交付前用双图对比复核光影'
        });
        var t1 = api.addNodeExternal('text', { x: cx - 320, y: cy + 20 }, { text: '极简磨砂玻璃香水瓶置于大理石台面，晨曦水滴，写实商业摄影' });
        var t2 = api.addNodeExternal('text', { x: cx + 60, y: cy - 180 }, { text: '同款香水瓶，Octane 3D 渲染，通透折射与悬浮花瓣' });
        var t3 = api.addNodeExternal('text', { x: cx + 60, y: cy + 160 }, { text: '同款香水瓶，高级杂志感扁平插画，低饱和莫兰迪配色' });
        if (t1 && t2) api.connectExternal(t1.id, t2.id);
        if (t1 && t3) api.connectExternal(t1.id, t3.id);
      }
    },
    {
      id: 'review-board',
      icon: '📋',
      name: '灵感与协作评审看板',
      desc: '双分区 Group 看板（「参考收集」「待评审成图」）配合便签，适合团队共创。',
      meta: '4 个节点 · 协作排版',
      build: function (api, cx, cy) {
        api.addNodeExternal('group', { x: cx - 320, y: cy }, {
          x: cx - 600, y: cy - 240, width: 560, height: 480, name: '① 参考素材收集区', color: 'blue'
        });
        api.addNodeExternal('group', { x: cx + 320, y: cy }, {
          x: cx + 20, y: cy - 240, width: 560, height: 480, name: '② 待评审候选成图', color: 'green'
        });
        api.addNodeExternal('note', { x: cx - 440, y: cy - 100 }, {
          name: '方向说明', color: 'blue', text: '把竞品截图、色彩情绪板拖进左侧分组框，再连线生成候选图。'
        });
        api.addNodeExternal('note', { x: cx + 180, y: cy - 100 }, {
          name: '评审记录', color: 'green', text: '框选两张成图点「⇆ 双图对比」，将结论写在这里。'
        });
      }
    }
  ];

  function openTemplatesModal() {
    var api = canvasApi();
    if (!api) return toast('画布尚未就绪', 'error');
    var existing = document.getElementById('aicTemplatesModal');
    if (existing) existing.remove();

    var mask = document.createElement('div');
    mask.className = 'acp-mask';
    mask.id = 'aicTemplatesModal';
    var dialog = document.createElement('div');
    dialog.className = 'acp-dialog';
    dialog.innerHTML =
      '<div class="acp-head"><h3 class="acp-title">🧩 主流工作流模板库</h3>' +
      '<button type="button" class="acp-close" aria-label="关闭">×</button></div>' +
      '<div class="acp-body"><div class="acp-tpl-grid"></div></div>';
    mask.appendChild(dialog);
    document.body.appendChild(mask);

    var grid = dialog.querySelector('.acp-tpl-grid');
    TEMPLATES.forEach(function (tpl) {
      var card = document.createElement('button');
      card.type = 'button';
      card.className = 'acp-tpl-card';
      card.innerHTML =
        '<div class="acp-tpl-icon">' + tpl.icon + '</div>' +
        '<div class="acp-tpl-name">' + tpl.name + '</div>' +
        '<div class="acp-tpl-desc">' + tpl.desc + '</div>' +
        '<div class="acp-tpl-meta">' + tpl.meta + ' · 点击追加到画布</div>';
      card.addEventListener('click', function () {
        var center = api.getViewportCenter ? api.getViewportCenter() : { x: 0, y: 0 };
        tpl.build(api, Math.round(center.x), Math.round(center.y));
        if (typeof api.fitView === 'function') api.fitView();
        mask.remove();
        toast('已追加模板「' + tpl.name + '」', 'success');
      });
      grid.appendChild(card);
    });

    function close() { mask.remove(); }
    dialog.querySelector('.acp-close').addEventListener('click', close);
    mask.addEventListener('click', function (e) { if (e.target === mask) close(); });
  }

  // ============ 2. 双图滑动对比弹窗 ============
  function openCompareModal(nodes) {
    if (!Array.isArray(nodes) || nodes.length !== 2) {
      return toast('请先在画布中框选恰好 2 个含图节点', 'error');
    }
    var leftNode = nodes[0];
    var rightNode = nodes[1];
    var existing = document.getElementById('aicCompareModal');
    if (existing) existing.remove();

    var mask = document.createElement('div');
    mask.className = 'acp-mask';
    mask.id = 'aicCompareModal';
    var dialog = document.createElement('div');
    dialog.className = 'acp-dialog acp-dialog--wide';
    dialog.innerHTML =
      '<div class="acp-head">' +
        '<h3 class="acp-title">⇆ 双图滑动对比</h3>' +
        '<div style="display:flex;gap:8px;align-items:center;">' +
          '<button type="button" class="acp-btn" id="acpSwapCompareBtn">⇄ 交换左右</button>' +
          '<button type="button" class="acp-close" aria-label="关闭">×</button>' +
        '</div>' +
      '</div>' +
      '<div class="acp-body">' +
        '<div class="acp-compare-stage">' +
          '<img id="acpCmpRight" alt="右图">' +
          '<div class="acp-compare-left" id="acpCmpLeftWrap"><img id="acpCmpLeft" alt="左图"></div>' +
          '<div class="acp-compare-line" id="acpCmpLine"></div>' +
          '<span class="acp-compare-tag l">A 图</span>' +
          '<span class="acp-compare-tag r">B 图</span>' +
          '<input type="range" min="0" max="100" value="50" class="acp-compare-range" id="acpCmpRange">' +
        '</div>' +
        '<div class="acp-compare-meta" id="acpCmpMeta"></div>' +
      '</div>';
    mask.appendChild(dialog);
    document.body.appendChild(mask);

    function render() {
      dialog.querySelector('#acpCmpLeft').src = leftNode.url || '';
      dialog.querySelector('#acpCmpRight').src = rightNode.url || '';
      var meta = dialog.querySelector('#acpCmpMeta');
      meta.textContent = '';
      [
        { label: 'A 图（左）', n: leftNode },
        { label: 'B 图（右）', n: rightNode }
      ].forEach(function (item) {
        var card = document.createElement('div');
        card.className = 'acp-compare-card';
        var b = document.createElement('b');
        b.textContent = item.label + ' · ' + ([item.n.provider, item.n.model, item.n.size].filter(Boolean).join(' · ') || '本地图片');
        var p = document.createElement('div');
        p.textContent = item.n.prompt || item.n.name || '无提示词';
        card.appendChild(b);
        card.appendChild(p);
        meta.appendChild(card);
      });
    }
    render();

    var range = dialog.querySelector('#acpCmpRange');
    var wrap = dialog.querySelector('#acpCmpLeftWrap');
    var line = dialog.querySelector('#acpCmpLine');
    range.addEventListener('input', function () {
      var val = parseInt(range.value, 10) || 50;
      wrap.style.clipPath = 'inset(0 ' + (100 - val) + '% 0 0)';
      line.style.left = val + '%';
    });
    dialog.querySelector('#acpSwapCompareBtn').addEventListener('click', function () {
      var tmp = leftNode;
      leftNode = rightNode;
      rightNode = tmp;
      render();
    });
    function close() { mask.remove(); }
    dialog.querySelector('.acp-close').addEventListener('click', close);
    mask.addEventListener('click', function (e) { if (e.target === mask) close(); });
  }

  // ============ 3. Ctrl+K 快速命令与节点定位面板 ============
  function openCommandPalette() {
    var api = canvasApi();
    if (!api) return toast('画布尚未就绪', 'error');
    var existing = document.getElementById('aicCmdModal');
    if (existing) { existing.remove(); return; }

    var mask = document.createElement('div');
    mask.className = 'acp-mask';
    mask.id = 'aicCmdModal';
    var dialog = document.createElement('div');
    dialog.className = 'acp-dialog acp-dialog--narrow';
    dialog.innerHTML =
      '<input type="text" class="acp-cmd-input" id="acpCmdInput" placeholder="搜索节点标题/提示词，或输入命令（Esc 关闭）…">' +
      '<div class="acp-cmd-list" id="acpCmdList"></div>';
    mask.appendChild(dialog);
    document.body.appendChild(mask);

    var input = dialog.querySelector('#acpCmdInput');
    var listEl = dialog.querySelector('#acpCmdList');
    var activeIdx = 0;
    var items = [];

    var commands = [
      { kind: 'cmd', badge: '命令', label: '🧩 打开工作流模板库', run: function () { openTemplatesModal(); } },
      { kind: 'cmd', badge: '命令', label: '✎ 添加评审便签（Note）', run: function () { api.addNodeExternal('note'); } },
      { kind: 'cmd', badge: '命令', label: '▭ 添加分组框（Group）', run: function () { api.addNodeExternal('group'); } },
      { kind: 'cmd', badge: '命令', label: '▭ 将选中节点打包为分组框', run: function () { api.wrapSelectionInGroup(); } },
      {
        kind: 'cmd', badge: '命令', label: '⇆ 双图滑动对比（需选中 2 张图）',
        run: function () {
          var imgs = (api.getSelectedNodes ? api.getSelectedNodes() : []).filter(function (n) { return n && n.url; });
          openCompareModal(imgs);
        }
      },
      { kind: 'cmd', badge: '命令', label: '▦ 自动整理布局', run: function () { if (api.autoLayout) api.autoLayout(); } },
      { kind: 'cmd', badge: '命令', label: '⌖ 适应视图（Fit View）', run: function () { if (api.fitView) api.fitView(); } }
    ];

    function close() { mask.remove(); }

    function buildList() {
      var kw = (input.value || '').trim().toLowerCase();
      var matchedCmds = commands.filter(function (c) { return !kw || c.label.toLowerCase().indexOf(kw) !== -1; });
      var allNodes = api.getNodes ? api.getNodes() : [];
      var matchedNodes = allNodes.filter(function (n) {
        if (!kw) return true;
        var hay = [n.name, n.prompt, n.text, n.model, n.type].filter(Boolean).join(' ').toLowerCase();
        return hay.indexOf(kw) !== -1;
      }).slice(0, 40).map(function (n) {
        var snippet = (n.prompt || n.text || n.name || n.type).slice(0, 42);
        return {
          kind: 'node',
          badge: n.type,
          label: snippet,
          sub: n.model || n.size || '',
          run: function () { api.focusNode(n.id); }
        };
      });

      items = matchedCmds.concat(matchedNodes);
      activeIdx = Math.min(activeIdx, Math.max(0, items.length - 1));
      listEl.textContent = '';

      if (matchedCmds.length) {
        var s1 = document.createElement('div');
        s1.className = 'acp-cmd-section';
        s1.textContent = '快捷命令';
        listEl.appendChild(s1);
      }
      matchedCmds.forEach(function (it, i) { appendItem(it, i); });
      if (matchedNodes.length) {
        var s2 = document.createElement('div');
        s2.className = 'acp-cmd-section';
        s2.textContent = '画布节点（' + matchedNodes.length + '）';
        listEl.appendChild(s2);
      }
      matchedNodes.forEach(function (it, i) { appendItem(it, matchedCmds.length + i); });

      if (!items.length) {
        var empty = document.createElement('div');
        empty.style.cssText = 'padding:22px;text-align:center;color:#64748b;font-size:13px;';
        empty.textContent = '未找到匹配的命令或节点';
        listEl.appendChild(empty);
      }
    }

    function appendItem(it, idx) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'acp-cmd-item' + (idx === activeIdx ? ' is-active' : '');
      var badge = document.createElement('span');
      badge.className = 'acp-cmd-badge';
      badge.textContent = it.badge;
      var text = document.createElement('span');
      text.textContent = it.label;
      btn.appendChild(badge);
      btn.appendChild(text);
      if (it.sub) {
        var sub = document.createElement('span');
        sub.className = 'acp-cmd-sub';
        sub.textContent = it.sub;
        btn.appendChild(sub);
      }
      btn.addEventListener('click', function () { close(); it.run(); });
      listEl.appendChild(btn);
    }

    input.addEventListener('input', function () { activeIdx = 0; buildList(); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); activeIdx = (activeIdx + 1) % Math.max(1, items.length); buildList(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); activeIdx = (activeIdx - 1 + Math.max(1, items.length)) % Math.max(1, items.length); buildList(); }
      else if (e.key === 'Enter' && items[activeIdx]) { e.preventDefault(); close(); items[activeIdx].run(); }
    });
    mask.addEventListener('click', function (e) { if (e.target === mask) close(); });
    buildList();
    setTimeout(function () { input.focus(); }, 20);
  }

  // ============ 4. 一键变体 & 4 风格对比矩阵 ============
  function pickProviderModel(sourceNode) {
    var d = pageData();
    var providers = d.providers || [];
    var chosen = providers.find(function (p) { return p.provider_key === sourceNode.provider; }) || providers[0];
    if (!chosen) return { provider: sourceNode.provider || '', model: sourceNode.model || '' };
    return {
      provider: chosen.provider_key,
      model: sourceNode.model || chosen.default_model || (chosen.models && chosen.models[0]) || ''
    };
  }

  function runBranchGeneration(sourceNode, branches) {
    var api = canvasApi();
    if (!api || typeof window.aiImageGenerate !== 'function') {
      return toast('生图服务尚未就绪', 'error');
    }
    var pm = pickProviderModel(sourceNode);
    if (!pm.provider) return toast('请先配置可用生图服务商', 'error');

    var baseX = sourceNode.x + 360;
    var startY = sourceNode.y - ((branches.length - 1) * 410) / 2;
    toast('已创建 ' + branches.length + ' 个分支节点，开始依次生成…', 'info');

    var chain = Promise.resolve();
    branches.forEach(function (br, idx) {
      var target = api.addNodeExternal('image', { x: baseX + 144, y: startY + idx * 410 + 45 }, {
        prompt: br.prompt,
        provider: pm.provider,
        model: pm.model,
        size: sourceNode.size || '1024x1024',
        name: br.label || '分支结果',
        status: 'generating'
      });
      if (!target) return;
      api.connectExternal(sourceNode.id, target.id);

      chain = chain.then(function () {
        var task = window.aiImageGenerate({
          prompt: br.prompt,
          provider: pm.provider,
          model: pm.model,
          size: sourceNode.size || '1024x1024',
          n: 1,
          seed: Math.floor(Math.random() * 2147483647),
          style: br.style || '',
          mode: 't2i'
        });
        return task.promise.then(function (res) {
          var first = res && res.images && res.images[0];
          if (first) {
            api.updateNodeExternal(target.id, {
              url: first.path || first.url || '',
              path: first.path || first.url || '',
              recordId: first.recordId || first.id || 0,
              status: ''
            });
          } else {
            api.updateNodeExternal(target.id, { status: '' });
          }
        }).catch(function (err) {
          api.updateNodeExternal(target.id, { status: '' });
          toast((br.label || '分支') + ' 生成失败：' + ((err && err.message) || '未知错误'), 'error');
        });
      });
    });
  }

  window.addEventListener('aic-open-compare', function (e) {
    openCompareModal((e && e.detail && e.detail.nodes) || []);
  });
  window.addEventListener('aic-spawn-variations', function (e) {
    var src = e && e.detail && e.detail.node;
    if (!src || !src.prompt) return toast('源节点缺少提示词，无法生成变体', 'error');
    runBranchGeneration(src, [
      { label: '变体 1', prompt: src.prompt, style: '' },
      { label: '变体 2', prompt: src.prompt, style: '' }
    ]);
  });
  window.addEventListener('aic-spawn-style-matrix', function (e) {
    var src = e && e.detail && e.detail.node;
    if (!src || !src.prompt) return toast('源节点缺少提示词，无法生成风格矩阵', 'error');
    runBranchGeneration(src, [
      { label: '📷 摄影写实', prompt: src.prompt + ', professional photography, photorealistic, 8k', style: 'photo' },
      { label: '🎨 数字插画', prompt: src.prompt + ', digital illustration, vibrant colors, highly detailed', style: 'illustration' },
      { label: '🧊 3D 渲染', prompt: src.prompt + ', 3D render, octane render, cinematic lighting', style: '3d' },
      { label: '🌸 动漫风格', prompt: src.prompt + ', anime style, beautiful detailed, studio quality', style: 'anime' }
    ]);
  });

  // 全局快捷键 Ctrl+K / Cmd+K
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCommandPalette();
    }
  });

  // 顶栏按钮绑定
  function bindButtons() {
    var tplBtn = document.getElementById('canvasTemplatesBtn');
    if (tplBtn) tplBtn.addEventListener('click', openTemplatesModal);
    var cmdBtn = document.getElementById('canvasCmdBtn');
    if (cmdBtn) cmdBtn.addEventListener('click', openCommandPalette);
  }

  window.aiCanvasOpenTemplates = openTemplatesModal;
  window.aiCanvasOpenCommandPalette = openCommandPalette;
  window.aiCanvasOpenCompare = openCompareModal;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindButtons);
  } else {
    bindButtons();
  }
})();
