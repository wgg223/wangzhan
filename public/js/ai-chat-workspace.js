(function () {
  'use strict';

  var activeFolderFilter = 'all'; // 'all' | 'unassigned' | '<id>'
  var searchTimer = null;

  var ttsQueueState = {
    synth: (typeof window !== 'undefined' && window.speechSynthesis) || null,
    sentences: [],
    index: 0,
    rate: 1.0,
    pitch: 1.0,
    voiceName: '',
    paused: false,
    active: false,
    onDone: null
  };

  function inferCapabilities(modelKey) {
    var k = String(modelKey || '').toLowerCase();
    var caps = [];
    if (/(gpt-4o|gpt-4\.1|gpt-4\.5|claude-3|claude-4|gemini|vl|vision|pixtral|qvq|glm-4v|llava)/.test(k)) {
      caps.push({ key: 'vision', label: '视觉' });
    }
    if (/(r1|reasoner|thinking|qwq|o1|o3|o4-mini|deepseek-r|gemini-2\.5-pro)/.test(k)) {
      caps.push({ key: 'reasoning', label: '推理' });
    }
    return caps;
  }

  function buildCapabilityBadges(modelKey) {
    var wrap = document.createElement('span');
    wrap.className = 'ac-cap-badges';
    inferCapabilities(modelKey).forEach(function (c) {
      var b = document.createElement('span');
      b.className = 'ac-cap-badge is-' + c.key;
      b.textContent = c.label;
      wrap.appendChild(b);
    });
    return wrap;
  }

  function matchesActiveFolder(convId, folderMap) {
    if (activeFolderFilter === 'all') return true;
    var assigned = folderMap && folderMap[convId];
    if (activeFolderFilter === 'unassigned') return !assigned;
    return String(assigned) === String(activeFolderFilter);
  }

  function renderFolderBar(container, opts) {
    if (!container) return;
    var folders = (opts && opts.folders) || [];
    var onFilterChange = opts && opts.onFilterChange;
    var onCreateFolder = opts && opts.onCreateFolder;
    var onDeleteFolder = opts && opts.onDeleteFolder;

    container.textContent = '';

    function addChip(key, label, color, deletableId) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ac-folder-chip' + (String(activeFolderFilter) === String(key) ? ' is-active' : '');
      if (color) {
        var dot = document.createElement('span');
        dot.className = 'ac-folder-dot';
        dot.style.background = color;
        btn.appendChild(dot);
      }
      var txt = document.createElement('span');
      txt.textContent = label;
      btn.appendChild(txt);
      btn.addEventListener('click', function () {
        activeFolderFilter = key;
        if (onFilterChange) onFilterChange(key);
      });
      if (deletableId) {
        btn.title = '右键可删除文件夹';
        btn.addEventListener('contextmenu', function (e) {
          e.preventDefault();
          if (onDeleteFolder) onDeleteFolder(deletableId, label);
        });
      }
      container.appendChild(btn);
    }

    addChip('all', '全部', '', 0);
    addChip('unassigned', '未分组', '', 0);
    folders.forEach(function (f) {
      addChip(String(f.id), f.name, f.color || '', f.id);
    });

    if (activeFolderFilter !== 'all' && activeFolderFilter !== 'unassigned') {
      var exists = folders.some(function (f) { return String(f.id) === String(activeFolderFilter); });
      if (!exists) activeFolderFilter = 'all';
    }

    // 快速创建文件夹按钮
    var addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'ac-folder-chip is-add';
    addBtn.title = '新建文件夹';
    addBtn.textContent = '＋';
    addBtn.addEventListener('click', function () {
      if (onCreateFolder) onCreateFolder();
    });
    container.appendChild(addBtn);
  }

  function initGlobalSearch(opts) {
    var input = document.getElementById('acGlobalSearchInput');
    var results = document.getElementById('acGlobalSearchResults');
    if (!input || !results || input.dataset.acWsBound === '1') return;
    input.dataset.acWsBound = '1';

    var onJump = opts && opts.onJump;

    function clearResults() {
      results.textContent = '';
      results.hidden = true;
    }

    input.addEventListener('input', function () {
      clearTimeout(searchTimer);
      var q = input.value.trim();
      if (q.length < 1) { clearResults(); return; }
      searchTimer = setTimeout(function () {
        fetch('/ai-chat/api/search?q=' + encodeURIComponent(q), {
          headers: { 'X-Requested-With': 'XMLHttpRequest' }
        })
          .then(function (r) { return r.json(); })
          .then(function (json) {
            if (!json || !json.success) { clearResults(); return; }
            var list = json.data || [];
            results.textContent = '';
            if (!list.length) {
              var empty = document.createElement('div');
              empty.className = 'ac-gs-empty';
              empty.textContent = '未找到匹配的会话或消息';
              results.appendChild(empty);
              results.hidden = false;
              return;
            }
            list.forEach(function (item) {
              var row = document.createElement('button');
              row.type = 'button';
              row.className = 'ac-gs-item';
              var title = document.createElement('div');
              title.className = 'ac-gs-title';
              title.textContent = item.conv_title || '新对话';
              var snip = document.createElement('div');
              snip.className = 'ac-gs-snip';
              snip.textContent = (item.role === 'user' ? '我：' : 'AI：') + (item.snippet || '');
              row.appendChild(title);
              row.appendChild(snip);
              row.addEventListener('click', function () {
                clearResults();
                if (onJump) onJump(item.conversation_id, item.message_id);
              });
              results.appendChild(row);
            });
            results.hidden = false;
          })
          .catch(function () { clearResults(); });
      }, 260);
    });

    input.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        input.value = '';
        clearResults();
      }
    });

    document.addEventListener('click', function (e) {
      if (!results.hidden && e.target !== input && !results.contains(e.target)) {
        results.hidden = true;
      }
    });
  }

  // ============ 角色卡世界书可视化编辑器与宏预览 ============
  function initRoleWbEditor() {
    var toggleBtn = document.getElementById('acRoleWbVisualBtn');
    var visualWrap = document.getElementById('acRoleWbVisualWrap');
    var addBtn = document.getElementById('acRoleWbAddEntry');
    var listEl = document.getElementById('acRoleWbEntryList');
    var ta = document.getElementById('acNewRoleWorldBook');
    var previewBtn = document.getElementById('acRoleMacroPreviewBtn');
    var previewBox = document.getElementById('acRoleMacroPreviewBox');
    if (!ta || ta.dataset.acWbInit === '1') return;
    ta.dataset.acWbInit = '1';

    var entries = [];

    function writeBackJson() {
      var obj = {
        name: (document.getElementById('acNewRoleName') && document.getElementById('acNewRoleName').value.trim()) || 'Character Book',
        entries: entries.map(function (e, i) {
          return {
            key: String(e.key || '').split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean),
            content: String(e.content || ''),
            position: e.position || 'before_char',
            constant: !!e.constant,
            enabled: e.enabled !== false,
            sort_order: i
          };
        })
      };
      ta.value = JSON.stringify(obj, null, 2);
    }

    function renderEntries() {
      if (!listEl) return;
      listEl.textContent = '';
      if (!entries.length) {
        var empty = document.createElement('div');
        empty.className = 'ac-wb-empty';
        empty.textContent = '暂无条目，点击「＋ 添加条目」开始编辑';
        listEl.appendChild(empty);
        return;
      }
      entries.forEach(function (entry, idx) {
        var card = document.createElement('div');
        card.className = 'ac-wb-row';

        var top = document.createElement('div');
        top.className = 'ac-wb-row-top';

        var keyInput = document.createElement('input');
        keyInput.type = 'text';
        keyInput.placeholder = '关键词（逗号分隔，留空=常驻）';
        keyInput.value = entry.key || '';
        keyInput.addEventListener('input', function () { entry.key = keyInput.value; writeBackJson(); });

        var posSel = document.createElement('select');
        [['before_char', '角色前'], ['after_char', '角色后'], ['system_top', '系统顶层'], ['in_chat', '按深度']].forEach(function (pair) {
          var opt = document.createElement('option');
          opt.value = pair[0];
          opt.textContent = pair[1];
          if ((entry.position || 'before_char') === pair[0]) opt.selected = true;
          posSel.appendChild(opt);
        });
        posSel.addEventListener('change', function () { entry.position = posSel.value; writeBackJson(); });

        var delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'ac-btn ac-btn-xs ac-btn-danger';
        delBtn.textContent = '删除';
        delBtn.addEventListener('click', function () {
          entries.splice(idx, 1);
          renderEntries();
          writeBackJson();
        });

        top.appendChild(keyInput);
        top.appendChild(posSel);
        top.appendChild(delBtn);

        var contentInput = document.createElement('textarea');
        contentInput.rows = 2;
        contentInput.placeholder = '注入给 AI 的世界设定内容…';
        contentInput.value = entry.content || '';
        contentInput.addEventListener('input', function () { entry.content = contentInput.value; writeBackJson(); });

        card.appendChild(top);
        card.appendChild(contentInput);
        listEl.appendChild(card);
      });
    }

    if (toggleBtn && visualWrap) {
      toggleBtn.addEventListener('click', function () {
        var opening = visualWrap.hidden;
        if (opening) {
          try {
            var parsed = ta.value.trim() ? JSON.parse(ta.value) : null;
            var rawArr = (parsed && Array.isArray(parsed.entries)) ? parsed.entries : (Array.isArray(parsed) ? parsed : []);
            entries = rawArr.map(function (r) {
              var k = Array.isArray(r.key) ? r.key.join(', ') : (Array.isArray(r.keys) ? r.keys.join(', ') : String(r.key || ''));
              return {
                key: k,
                content: String(r.content || ''),
                position: String(r.position || 'before_char'),
                constant: Boolean(r.constant),
                enabled: r.enabled !== false
              };
            });
          } catch (e) {
            entries = [];
          }
          renderEntries();
        }
        visualWrap.hidden = !opening;
        toggleBtn.textContent = opening ? '收起可视化编辑' : '可视化编辑条目';
      });
    }

    if (addBtn) {
      addBtn.addEventListener('click', function () {
        entries.push({ key: '', content: '', position: 'before_char', constant: false, enabled: true });
        renderEntries();
        writeBackJson();
      });
    }

    if (previewBtn && previewBox) {
      previewBtn.addEventListener('click', function () {
        var charName = (document.getElementById('acNewRoleName') && document.getElementById('acNewRoleName').value.trim()) || '角色';
        var greeting = (document.getElementById('acNewRoleGreeting') && document.getElementById('acNewRoleGreeting').value) || '';
        var promptTxt = (document.getElementById('acNewRolePrompt') && document.getElementById('acNewRolePrompt').value) || '';
        var sample = (greeting || promptTxt || '').slice(0, 600);
        if (!sample) {
          previewBox.textContent = '请先填写「开场白」或「设定」后再预览宏替换效果。';
          previewBox.hidden = false;
          return;
        }
        var now = new Date();
        var expanded = sample
          .replace(/\{\{\s*char\s*\}\}/gi, charName)
          .replace(/\{\{\s*user\s*\}\}/gi, '玩家')
          .replace(/\{\{\s*persona\s*\}\}/gi, '（当前人设描述）')
          .replace(/\{\{\s*date\s*\}\}/gi, now.toISOString().slice(0, 10))
          .replace(/\{\{\s*time\s*\}\}/gi, now.toTimeString().slice(0, 5))
          .replace(/\{\{\s*roll(?:\s+|\s*:\s*)(\d{1,2})d(\d{1,4})\s*\}\}/gi, function (_, cnt, sides) {
            var c = Math.min(Math.max(parseInt(cnt, 10) || 1, 1), 20);
            var s = Math.min(Math.max(parseInt(sides, 10) || 6, 2), 1000);
            var sum = 0;
            for (var i = 0; i < c; i++) sum += 1 + Math.floor(Math.random() * s);
            return String(sum);
          });
        previewBox.textContent = expanded;
        previewBox.hidden = false;
      });
    }
  }

  // ============ 增强版 TTS 分句队列播放条 ============
  function splitIntoSentences(text) {
    var clean = String(text || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/<status>[\s\S]*?<\/status>/gi, '')
      .replace(/```[\s\S]*?```/g, '（代码块已略过）')
      .replace(/[#>*_`~]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return [];
    var parts = clean.match(/[^。！？.!?;；\n]+[。！？.!?;；\n]?/g) || [clean];
    return parts.map(function (s) { return s.trim(); }).filter(Boolean);
  }

  function updateTtsBar() {
    var bar = document.getElementById('acTtsPlayerBar');
    if (!bar) return;
    if (!ttsQueueState.active) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    var prog = document.getElementById('acTtsBarProgress');
    var playBtn = document.getElementById('acTtsBarPause');
    var rateBtn = document.getElementById('acTtsBarRate');
    if (prog) {
      prog.textContent = (Math.min(ttsQueueState.index + 1, ttsQueueState.sentences.length)) + ' / ' + ttsQueueState.sentences.length + ' 句';
    }
    if (playBtn) playBtn.textContent = ttsQueueState.paused ? '继续' : '暂停';
    if (rateBtn) rateBtn.textContent = ttsQueueState.rate.toFixed(2).replace(/\.00$/, '.0').replace(/0$/, '') + 'x';
  }

  function bindTtsBarControls() {
    var bar = document.getElementById('acTtsPlayerBar');
    if (!bar || bar.dataset.acBound === '1') return;
    bar.dataset.acBound = '1';

    var pauseBtn = document.getElementById('acTtsBarPause');
    var nextBtn = document.getElementById('acTtsBarNext');
    var stopBtn = document.getElementById('acTtsBarStop');
    var rateBtn = document.getElementById('acTtsBarRate');

    if (pauseBtn) {
      pauseBtn.addEventListener('click', function () {
        if (!ttsQueueState.synth || !ttsQueueState.active) return;
        if (ttsQueueState.paused) {
          ttsQueueState.paused = false;
          try { ttsQueueState.synth.resume(); } catch (e) { /* ignore */ }
        } else {
          ttsQueueState.paused = true;
          try { ttsQueueState.synth.pause(); } catch (e) { /* ignore */ }
        }
        updateTtsBar();
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', function () {
        if (!ttsQueueState.active) return;
        try { if (ttsQueueState.synth) ttsQueueState.synth.cancel(); } catch (e) { /* ignore */ }
        ttsQueueState.index++;
        ttsQueueState.paused = false;
        speakCurrentSentence();
      });
    }
    if (stopBtn) {
      stopBtn.addEventListener('click', stopQueue);
    }
    if (rateBtn) {
      var rates = [0.8, 1.0, 1.25, 1.5, 2.0];
      rateBtn.addEventListener('click', function () {
        var cur = rates.findIndex(function (r) { return Math.abs(r - ttsQueueState.rate) < 0.05; });
        ttsQueueState.rate = rates[(cur + 1) % rates.length];
        updateTtsBar();
      });
    }
  }

  function speakCurrentSentence() {
    if (!ttsQueueState.active || !ttsQueueState.synth) return;
    if (ttsQueueState.index >= ttsQueueState.sentences.length) {
      var doneCb = ttsQueueState.onDone;
      stopQueue();
      if (doneCb) doneCb();
      return;
    }
    updateTtsBar();
    var text = ttsQueueState.sentences[ttsQueueState.index];
    var utt = new SpeechSynthesisUtterance(text);
    utt.rate = ttsQueueState.rate || 1.0;
    utt.pitch = ttsQueueState.pitch || 1.0;
    if (ttsQueueState.voiceName) {
      var voices = [];
      try { voices = ttsQueueState.synth.getVoices() || []; } catch (e) { voices = []; }
      var found = voices.filter(function (v) { return v.name === ttsQueueState.voiceName; })[0];
      if (found) utt.voice = found;
    }
    utt.onend = function () {
      if (!ttsQueueState.active) return;
      ttsQueueState.index++;
      speakCurrentSentence();
    };
    utt.onerror = function () {
      if (!ttsQueueState.active) return;
      ttsQueueState.index++;
      speakCurrentSentence();
    };
    try {
      ttsQueueState.synth.speak(utt);
    } catch (e) {
      stopQueue();
    }
  }

  function speakQueue(text, opts) {
    if (!ttsQueueState.synth) return false;
    var sentences = splitIntoSentences(text);
    if (!sentences.length) return false;
    bindTtsBarControls();
    try { ttsQueueState.synth.cancel(); } catch (e) { /* ignore */ }
    ttsQueueState.sentences = sentences;
    ttsQueueState.index = 0;
    ttsQueueState.rate = (opts && Number(opts.rate)) || 1.0;
    ttsQueueState.pitch = (opts && Number(opts.pitch)) || 1.0;
    ttsQueueState.voiceName = (opts && opts.voiceName) || '';
    ttsQueueState.paused = false;
    ttsQueueState.active = true;
    ttsQueueState.onDone = (opts && opts.onDone) || null;
    speakCurrentSentence();
    return true;
  }

  function stopQueue() {
    ttsQueueState.active = false;
    ttsQueueState.paused = false;
    ttsQueueState.sentences = [];
    ttsQueueState.index = 0;
    if (ttsQueueState.synth) {
      try { ttsQueueState.synth.cancel(); } catch (e) { /* ignore */ }
    }
    updateTtsBar();
  }

  window.AiChatWorkspace = {
    inferCapabilities: inferCapabilities,
    buildCapabilityBadges: buildCapabilityBadges,
    matchesActiveFolder: matchesActiveFolder,
    renderFolderBar: renderFolderBar,
    getActiveFolderFilter: function () { return activeFolderFilter; },
    setActiveFolderFilter: function (v) { activeFolderFilter = v || 'all'; },
    initGlobalSearch: initGlobalSearch,
    initRoleWbEditor: initRoleWbEditor,
    speakQueue: speakQueue,
    stopQueue: stopQueue
  };
})();
