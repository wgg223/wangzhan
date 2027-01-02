/**
 * AI 聊天 RP 角色扮演增强套件（window.AiChatRP）
 * 能力：
 *  - 玩家人设（Personas）管理弹窗与按会话切换
 *  - RPG 剧情状态栏 HUD（解析 <status>...</status> 渲染卡片与好感度/数值进度条）
 *  - RP 文学排版高亮（中文对话引号 + 括号动作柔化斜体，跳过代码块/链接）
 *  - 视觉小说（VN）沉浸模式（以当前角色立绘/头像做柔光背景氛围层）
 *  - 原生内联 Swipe 导航（< 2 / 4 > + ＋，支持 ←/→ 快捷键）
 *  - 按角色绑定 TTS 音色与自动朗读偏好
 *  - 多格式剧本导出触发（Markdown / TXT / JSON）
 */
(function (global) {
  'use strict';

  var ROLE_VOICES_KEY = 'ac_role_voices';
  var AUTO_TTS_KEY = 'ac_auto_tts';
  var RP_FORMAT_KEY = 'ac_rp_format';

  var hooks = null;
  var editingPersonaId = 0;

  function $(id) { return document.getElementById(id); }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(msg, type) {
    if (typeof global.showToast === 'function') global.showToast(msg, type);
  }

  // ============ 1. 剧情状态栏 HUD（解析 <status>...</status>） ============

  function stripStatusBlocks(text) {
    var s = String(text == null ? '' : text);
    if (s.toLowerCase().indexOf('<status>') === -1) return s;
    return s
      .replace(/<status>[\s\S]*?<\/status>/gi, '')
      .replace(/<status>[\s\S]*$/i, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function extractStatusFromText(text) {
    var s = String(text == null ? '' : text);
    if (s.toLowerCase().indexOf('<status>') === -1) return [];
    var latest = '';
    s.replace(/<status>([\s\S]*?)<\/status>/gi, function (_, inner) {
      var t = String(inner || '').trim();
      if (t) latest = t;
      return '';
    });
    if (!latest) return [];
    var items = [];
    latest.split(/\r?\n/).forEach(function (line) {
      var clean = line.replace(/^[-*•\s]+/, '').trim();
      if (!clean) return;
      var m = clean.match(/^([^:：=]{1,20})[:：=]\s*(.+)$/);
      if (!m) return;
      var entry = { key: m[1].trim(), value: m[2].trim() };
      var ratio = entry.value.match(/^(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
      if (ratio) {
        entry.current = Number(ratio[1]);
        entry.max = Number(ratio[2]);
      }
      items.push(entry);
    });
    return items.slice(0, 12);
  }

  function updateStatusHud(messages, hudEnabled) {
    var hud = $('acStatusHud');
    if (!hud) return;
    var found = [];
    if (Array.isArray(messages)) {
      for (var i = messages.length - 1; i >= 0; i--) {
        var m = messages[i];
        if (!m || m.role !== 'assistant' || !m.content) continue;
        var parsed = extractStatusFromText(m.content);
        if (parsed.length) { found = parsed; break; }
      }
    }
    if (!found.length && !hudEnabled) {
      hud.hidden = true;
      hud.innerHTML = '';
      return;
    }
    if (!found.length) {
      hud.hidden = false;
      hud.innerHTML = '<div class="ac-hud-empty">剧情状态栏已启用 · 下一轮 AI 回复后自动更新</div>';
      return;
    }
    hud.hidden = false;
    var html = '<div class="ac-hud-items">';
    found.forEach(function (it) {
      if (it.max > 0 && typeof it.current === 'number') {
        var pct = Math.max(0, Math.min(100, Math.round((it.current / it.max) * 100)));
        html += '<div class="ac-hud-chip is-bar">' +
          '<span class="ac-hud-k">' + esc(it.key) + '</span>' +
          '<span class="ac-hud-v">' + esc(it.value) + '</span>' +
          '<span class="ac-hud-track"><i style="width:' + pct + '%"></i></span>' +
          '</div>';
      } else {
        html += '<div class="ac-hud-chip"><span class="ac-hud-k">' + esc(it.key) + '</span><span class="ac-hud-v">' + esc(it.value) + '</span></div>';
      }
    });
    html += '</div>';
    hud.innerHTML = html;
  }

  // ============ 2. RP 文学排版（引号对话高亮 + 括号动作斜体） ============

  function isRpFormatEnabled() {
    try { return localStorage.getItem(RP_FORMAT_KEY) !== '0'; } catch (e) { return true; }
  }

  function setRpFormatEnabled(on) {
    try { localStorage.setItem(RP_FORMAT_KEY, on ? '1' : '0'); } catch (e) { /* ignore */ }
  }

  function applyRpFormatting(container) {
    if (!container || !isRpFormatEnabled() || typeof document === 'undefined') return;
    if (!document.createTreeWalker) return;
    var walker = document.createTreeWalker(container, global.NodeFilter ? global.NodeFilter.SHOW_TEXT : 4, null, false);
    var nodes = [];
    var node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || (!/[“”「」『』（）]/.test(node.nodeValue))) continue;
      var p = node.parentNode;
      if (!p || !p.tagName) continue;
      var tag = p.tagName.toUpperCase();
      if (tag === 'CODE' || tag === 'PRE' || tag === 'A' || tag === 'BUTTON' || tag === 'SCRIPT' || tag === 'STYLE') continue;
      if (p.closest && p.closest('pre, code, .ac-code-block, .katex')) continue;
      nodes.push(node);
    }
    var tokenRe = /(“[^”\n]{1,300}”|「[^」\n]{1,300}」|『[^』\n]{1,300}』|（[^）\n]{1,240}）)/g;
    nodes.forEach(function (textNode) {
      var val = textNode.nodeValue;
      tokenRe.lastIndex = 0;
      if (!tokenRe.test(val)) return;
      tokenRe.lastIndex = 0;
      var frag = document.createDocumentFragment();
      var last = 0;
      var m;
      while ((m = tokenRe.exec(val)) !== null) {
        if (m.index > last) frag.appendChild(document.createTextNode(val.slice(last, m.index)));
        var seg = m[0];
        var span = document.createElement('span');
        span.className = seg[0] === '（' ? 'ac-rp-action' : 'ac-rp-quote';
        span.textContent = seg;
        frag.appendChild(span);
        last = m.index + seg.length;
      }
      if (last < val.length) frag.appendChild(document.createTextNode(val.slice(last)));
      if (textNode.parentNode) textNode.parentNode.replaceChild(frag, textNode);
    });
  }

  // ============ 3. 视觉小说（VN）沉浸模式 ============

  function applyVnMode(enabled, avatarUrl) {
    if (typeof document === 'undefined' || !document.body) return;
    var active = Boolean(enabled);
    document.body.classList.toggle('ac-vn-mode', active);
    if (active && avatarUrl) {
      var safeUrl = String(avatarUrl).replace(/["'()\\\r\n]/g, '');
      document.body.style.setProperty('--ac-vn-bg', 'url("' + safeUrl + '")');
    } else {
      document.body.style.removeProperty('--ac-vn-bg');
    }
  }

  // ============ 4. 原生内联 Swipe 导航（< 2 / 4 > + ＋） ============

  function buildSwipeNav(opts) {
    var o = opts || {};
    var count = Math.max(1, Number(o.count) || 1);
    var index = Math.max(0, Math.min(count - 1, Number(o.index) || 0));
    var wrap = document.createElement('div');
    wrap.className = 'ac-swipe-bar';

    var prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'ac-swipe-btn';
    prevBtn.textContent = '‹';
    prevBtn.title = '上一个候选（←）';
    prevBtn.disabled = count <= 1 && !o.canLoop;
    prevBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (o.onPrev) o.onPrev();
    });

    var indicator = document.createElement('span');
    indicator.className = 'ac-swipe-count';
    indicator.textContent = (index + 1) + ' / ' + count;

    var nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'ac-swipe-btn';
    nextBtn.textContent = '›';
    nextBtn.title = '下一个候选（→）';
    nextBtn.disabled = count <= 1 && !o.canLoop;
    nextBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (o.onNext) o.onNext();
    });

    wrap.appendChild(prevBtn);
    wrap.appendChild(indicator);
    wrap.appendChild(nextBtn);

    if (typeof o.onNew === 'function') {
      var addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'ac-swipe-btn ac-swipe-add';
      addBtn.textContent = '＋';
      addBtn.title = '新生成一版候选回复';
      addBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        o.onNew();
      });
      wrap.appendChild(addBtn);
    }
    return wrap;
  }

  // ============ 5. 按角色绑定 TTS 音色 & 自动朗读 ============

  function readRoleVoices() {
    try { return JSON.parse(localStorage.getItem(ROLE_VOICES_KEY) || '{}') || {}; } catch (e) { return {}; }
  }

  function getRoleVoice(roleId) {
    if (!roleId) return null;
    var map = readRoleVoices();
    return map[String(roleId)] || null;
  }

  function saveRoleVoice(roleId, cfg) {
    if (!roleId) return false;
    var map = readRoleVoices();
    map[String(roleId)] = {
      voice: String((cfg && cfg.voice) || ''),
      rate: Number((cfg && cfg.rate) || 1),
      pitch: Number((cfg && cfg.pitch) || 1)
    };
    try { localStorage.setItem(ROLE_VOICES_KEY, JSON.stringify(map)); return true; } catch (e) { return false; }
  }

  function isAutoTts() {
    try { return localStorage.getItem(AUTO_TTS_KEY) === '1'; } catch (e) { return false; }
  }

  function setAutoTts(on) {
    try { localStorage.setItem(AUTO_TTS_KEY, on ? '1' : '0'); } catch (e) { /* ignore */ }
  }

  // ============ 6. 玩家人设（Personas）弹窗管理 ============

  function syncPersonaLabel() {
    var label = $('acPersonaLabel');
    if (!label || !hooks || !hooks.getState) return;
    var st = hooks.getState();
    var personas = st.personas || [];
    var activeId = st.rpConfig && st.rpConfig.persona_id;
    var found = activeId ? personas.filter(function (p) { return p.id === activeId; })[0] : null;
    if (!found) found = personas.filter(function (p) { return p.is_default; })[0] || null;
    label.textContent = found ? found.name : '我的人设';
  }

  function resetPersonaForm() {
    editingPersonaId = 0;
    var nameEl = $('acPersonaName');
    var avEl = $('acPersonaAvatar');
    var descEl = $('acPersonaDesc');
    var defEl = $('acPersonaDefault');
    if (nameEl) nameEl.value = '';
    if (avEl) avEl.value = '';
    if (descEl) descEl.value = '';
    if (defEl) defEl.checked = false;
  }

  function renderPersonaList() {
    var listEl = $('acPersonaList');
    if (!listEl || !hooks || !hooks.getState) return;
    var st = hooks.getState();
    var personas = st.personas || [];
    var activeId = st.rpConfig && st.rpConfig.persona_id;
    listEl.innerHTML = '';

    if (!personas.length) {
      listEl.innerHTML = '<div class="ac-conv-empty">暂未创建人设，在下方新增即可（将在 {{user}} / {{persona}} 宏与角色对话中自动生效）</div>';
      return;
    }

    personas.forEach(function (p) {
      var card = document.createElement('div');
      var isActive = activeId ? activeId === p.id : Boolean(p.is_default);
      card.className = 'ac-persona-card' + (isActive ? ' active' : '');
      card.innerHTML =
        '<div class="ac-persona-info">' +
          '<div class="ac-persona-name">' + esc(p.name) +
            (p.is_default ? ' <span class="ac-persona-tag">默认</span>' : '') +
            (activeId === p.id ? ' <span class="ac-persona-tag is-cur">当前会话</span>' : '') +
          '</div>' +
          '<div class="ac-persona-desc">' + esc((p.description || '未填写人设描述').slice(0, 120)) + '</div>' +
        '</div>' +
        '<div class="ac-persona-acts"></div>';

      var acts = card.querySelector('.ac-persona-acts');
      var useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = 'ac-btn ac-btn-sm ac-btn-primary';
      useBtn.textContent = '启用';
      useBtn.addEventListener('click', function () {
        if (hooks.onSelectPersona) hooks.onSelectPersona(p.id);
      });
      acts.appendChild(useBtn);

      var editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'ac-btn ac-btn-sm';
      editBtn.textContent = '编辑';
      editBtn.addEventListener('click', function () {
        editingPersonaId = p.id;
        if ($('acPersonaName')) $('acPersonaName').value = p.name || '';
        if ($('acPersonaAvatar')) $('acPersonaAvatar').value = p.avatar || '';
        if ($('acPersonaDesc')) $('acPersonaDesc').value = p.description || '';
        if ($('acPersonaDefault')) $('acPersonaDefault').checked = Boolean(p.is_default);
      });
      acts.appendChild(editBtn);

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'ac-btn ac-btn-sm ac-btn-danger';
      delBtn.textContent = '删';
      delBtn.addEventListener('click', function () {
        if (!global.confirm('确定删除人设「' + p.name + '」？')) return;
        if (hooks.onDeletePersona) hooks.onDeletePersona(p.id);
      });
      acts.appendChild(delBtn);

      listEl.appendChild(card);
    });
  }

  function openPersonaModal() {
    resetPersonaForm();
    renderPersonaList();
    var m = $('acPersonaModal');
    if (m) m.hidden = false;
  }

  function exportConversation(convId, format) {
    if (!convId) { toast('请先选择会话', 'warning'); return; }
    var fmt = ['md', 'txt', 'json', 'jsonl', 'st_jsonl'].indexOf(format) !== -1 ? format : 'md';
    global.location.href = '/ai-chat/api/conversations/' + convId + '/export?format=' + fmt;
  }

  function init(config) {
    hooks = config || {};
    var pBtn = $('acPersonaBtn');
    if (pBtn) pBtn.addEventListener('click', openPersonaModal);

    var saveBtn = $('acPersonaSave');
    if (saveBtn) {
      saveBtn.addEventListener('click', function () {
        var name = $('acPersonaName') ? $('acPersonaName').value.trim() : '';
        if (!name) { toast('请填写人设名称', 'warning'); return; }
        var payload = {
          id: editingPersonaId || undefined,
          name: name,
          avatar: $('acPersonaAvatar') ? $('acPersonaAvatar').value.trim() : '',
          description: $('acPersonaDesc') ? $('acPersonaDesc').value.trim() : '',
          is_default: $('acPersonaDefault') ? $('acPersonaDefault').checked : false
        };
        if (hooks.onSavePersona) {
          hooks.onSavePersona(payload, function () {
            resetPersonaForm();
            renderPersonaList();
            syncPersonaLabel();
          });
        }
      });
    }

    var clearBtn = $('acPersonaClearConv');
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        if (hooks.onSelectPersona) hooks.onSelectPersona(null);
      });
    }

    var rpFmt = $('acRpFormatToggle');
    if (rpFmt) {
      rpFmt.checked = isRpFormatEnabled();
      rpFmt.addEventListener('change', function () {
        setRpFormatEnabled(rpFmt.checked);
        toast(rpFmt.checked ? '已开启 RP 对话/动作排版（新消息与刷新后生效）' : '已关闭 RP 排版高亮');
      });
    }

    var autoTts = $('acTtsAutoToggle');
    if (autoTts) {
      autoTts.checked = isAutoTts();
      autoTts.addEventListener('change', function () {
        setAutoTts(autoTts.checked);
        toast(autoTts.checked ? '已开启回复完成自动朗读' : '已关闭自动朗读');
      });
    }

    // 键盘 ←/→ 快捷滑动最新 AI 消息候选（焦点不在输入框/弹窗时生效）
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      var active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable)) return;
      if (document.querySelector('.ac-modal-overlay:not([hidden])')) return;
      if (hooks.onSwipeKey) hooks.onSwipeKey(e.key === 'ArrowLeft' ? -1 : 1);
    });
  }

  // ============ 8. 去 AI 味 / 文风检测与高亮（净室实现） ============

  var DEFAULT_CLICHE_PATTERNS = [
    '不容置疑', '不易察觉', '难以察觉', '微不可察', '几不可察',
    '一抹', '弧度', '生理性', '指节泛白', '指节发白', '指尖泛白', '指尖发白',
    '风箱', '手术刀', '带着一种', '语气很平', '声音很平', '嘴角上扬',
    '空气仿佛凝固', '时间仿佛静止', '瞳孔骤缩', '倒吸一口凉气'
  ];

  function analyzeStyleCliches(text, customWordsRaw) {
    var clean = String(text == null ? '' : text)
      .replace(/```[\s\S]*?```/g, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return { count: 0, hits: [] };
    var extra = String(customWordsRaw || '')
      .split(/[,，、;；\n]+/)
      .map(function (w) { return w.trim(); })
      .filter(Boolean);
    var words = DEFAULT_CLICHE_PATTERNS.concat(extra);
    var seen = {};
    var unique = words.filter(function (w) { if (seen[w]) return false; seen[w] = true; return w.length >= 2; });
    var hits = [];
    unique.forEach(function (word) {
      var idx = 0;
      while ((idx = clean.indexOf(word, idx)) !== -1) {
        var start = Math.max(0, idx - 12);
        var end = Math.min(clean.length, idx + word.length + 12);
        hits.push({ word: word, snippet: clean.slice(start, end) });
        idx += word.length;
        if (hits.length >= 40) return;
      }
    });
    return { count: hits.length, hits: hits };
  }

  function buildStyleFilterBar(text, customWordsRaw) {
    var res = analyzeStyleCliches(text, customWordsRaw);
    if (!res.count) return null;
    var details = document.createElement('details');
    details.className = 'ac-style-filter-bar';
    var sum = document.createElement('summary');
    sum.innerHTML = '<svg class="ui-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg> 文风检测 · 命中 ' + res.count + ' 处';
    var body = document.createElement('div');
    body.className = 'ac-style-filter-body';
    var list = document.createElement('div');
    list.className = 'ac-style-filter-hits';
    res.hits.slice(0, 16).forEach(function (h) {
      var row = document.createElement('span');
      row.className = 'ac-style-hit-chip';
      row.innerHTML = esc(h.snippet).replace(esc(h.word), '<mark>' + esc(h.word) + '</mark>');
      list.appendChild(row);
    });
    var copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'ac-btn ac-btn-sm ac-style-fix-btn';
    copyBtn.textContent = '复制去味纠偏提示';
    copyBtn.addEventListener('click', function () {
      var found = Array.from(new Set(res.hits.map(function (h) { return h.word; }))).slice(0, 12).join('、');
      var prompt = '请避免以下高频套话并改用更具体自然的动作与细节描写：' + found + '。';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(prompt).then(function () { toast('已复制去味纠偏提示'); });
      } else {
        toast(prompt, 'info');
      }
    });
    body.appendChild(list);
    body.appendChild(copyBtn);
    details.appendChild(sum);
    details.appendChild(body);
    return details;
  }

  global.AiChatRP = {
    init: init,
    stripStatusBlocks: stripStatusBlocks,
    extractStatusFromText: extractStatusFromText,
    updateStatusHud: updateStatusHud,
    isRpFormatEnabled: isRpFormatEnabled,
    setRpFormatEnabled: setRpFormatEnabled,
    applyRpFormatting: applyRpFormatting,
    applyVnMode: applyVnMode,
    buildSwipeNav: buildSwipeNav,
    getRoleVoice: getRoleVoice,
    saveRoleVoice: saveRoleVoice,
    isAutoTts: isAutoTts,
    setAutoTts: setAutoTts,
    openPersonaModal: openPersonaModal,
    renderPersonaList: renderPersonaList,
    syncPersonaLabel: syncPersonaLabel,
    exportConversation: exportConversation,
    analyzeStyleCliches: analyzeStyleCliches,
    buildStyleFilterBar: buildStyleFilterBar
  };
})(window);
