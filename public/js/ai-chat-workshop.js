/**
 * AI 双工坊（角色卡工坊 / 对话转小说与书评团工坊）+ 16位提取码快照迁移 + 四槽位模型与高级开关控制器
 * 挂载于 window.AiChatWorkshop，供 ai-chat.js 调用。
 */
(function (global) {
  'use strict';

  var hooks = null;
  var currentWorkshopDraft = null;
  var currentDiffResult = null;
  var currentNovelProjects = [];

  function $(id) { return document.getElementById(id); }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(msg, type) {
    if (typeof global.showToast === 'function') global.showToast(msg, type);
  }

  function apiFetch(url, opts) {
    if (typeof global.csrfFetch === 'function') return global.csrfFetch(url, opts, 90000);
    var headers = Object.assign({ 'Content-Type': 'application/json' }, (opts && opts.headers) || {});
    var meta = document.querySelector('meta[name="csrf-token"]');
    if (meta) headers['X-CSRF-Token'] = meta.getAttribute('content');
    return fetch(url, Object.assign({}, opts, { headers: headers })).then(function (r) { return r.json(); });
  }

  // ============ 1. 顶部工作台视图切换 ============

  function switchWorkspaceView(viewName) {
    var views = ['chat', 'card-workshop', 'novel-workshop', 'transfer-pack'];
    var target = views.indexOf(viewName) !== -1 ? viewName : 'chat';
    document.querySelectorAll('.ac-view-tab').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-view') === target);
    });
    var mainChatArea = $('acChatViewWrap');
    var cardPane = $('acCardWorkshopPane');
    var novelPane = $('acNovelWorkshopPane');
    var transferPane = $('acTransferPackPane');
    if (mainChatArea) mainChatArea.hidden = target !== 'chat';
    if (cardPane) cardPane.hidden = target !== 'card-workshop';
    if (novelPane) novelPane.hidden = target !== 'novel-workshop';
    if (transferPane) transferPane.hidden = target !== 'transfer-pack';

    if (target === 'card-workshop') refreshCardWorkshopRoles();
    if (target === 'novel-workshop') refreshNovelWorkshop();
    if (target === 'transfer-pack') refreshTransferPackLists();
  }

  // ============ 2. 角色卡工坊（概念生卡 + 左右 Diff 改卡 + AI 立绘） ============

  function refreshCardWorkshopRoles() {
    var sel = $('acCwRoleSelect');
    if (!sel || !hooks) return;
    var roles = (hooks.getState().roles || []).filter(function (r) {
      return !r.is_official && r.source_type !== 'hub';
    });
    sel.innerHTML = '<option value="">— 新建角色卡草稿 —</option>' +
      roles.map(function (r) { return '<option value="' + r.id + '">' + esc(r.name) + '</option>'; }).join('');
  }

  function fillCardWorkshopEditor(card) {
    currentWorkshopDraft = card || {};
    if ($('acCwName')) $('acCwName').value = card.name || '';
    if ($('acCwDesc')) $('acCwDesc').value = card.description || '';
    if ($('acCwPersonality')) $('acCwPersonality').value = card.personality || '';
    if ($('acCwScenario')) $('acCwScenario').value = card.scenario || '';
    if ($('acCwSystemPrompt')) $('acCwSystemPrompt').value = card.system_prompt || '';
    if ($('acCwGreeting')) $('acCwGreeting').value = card.greeting || '';
    if ($('acCwAltGreetings')) $('acCwAltGreetings').value = Array.isArray(card.alternate_greetings) ? card.alternate_greetings.join('\n---\n') : '';
    if ($('acCwTags')) $('acCwTags').value = Array.isArray(card.tags) ? card.tags.join(', ') : '';
    if ($('acCwImgPrompt')) $('acCwImgPrompt').value = card.image_prompt || '';
    if ($('acCwWorldBook')) $('acCwWorldBook').value = JSON.stringify(card.world_book_entries || [], null, 2);
  }

  function generateCardFromConcept() {
    var concept = ($('acCwConceptInput') && $('acCwConceptInput').value || '').trim();
    if (!concept) return toast('请先输入角色卡创意概念', 'warning');
    var btn = $('acCwGenerateBtn');
    if (btn) { btn.disabled = true; btn.textContent = '正在构思生成…'; }
    apiFetch('/ai-chat/api/workshop/character/generate', {
      method: 'POST',
      body: JSON.stringify({
        concept: concept,
        includeWorldBook: $('acCwOptWb') ? $('acCwOptWb').checked : true,
        includeAltGreetings: $('acCwOptAlt') ? $('acCwOptAlt').checked : true,
        includeRegex: $('acCwOptRegex') ? $('acCwOptRegex').checked : false
      })
    }).then(function (res) {
      if (!res.success) return toast(res.error || '生成失败', 'error');
      fillCardWorkshopEditor(res.data.card);
      toast('角色卡草稿已生成，可在下方审阅或直接保存', 'success');
    }).catch(function (err) {
      toast(err.message || '生成失败', 'error');
    }).finally(function () {
      if (btn) { btn.disabled = false; btn.textContent = '✨ 一句话生成完整卡'; }
    });
  }

  function runCardDiffModify() {
    var instruction = ($('acCwDiffInstruction') && $('acCwDiffInstruction').value || '').trim();
    if (!instruction) return toast('请输入局部修改指令', 'warning');
    var roleId = ($('acCwRoleSelect') && $('acCwRoleSelect').value) || '';
    var draft = collectCardEditorValues();
    var btn = $('acCwDiffBtn');
    if (btn) { btn.disabled = true; btn.textContent = '正在分析修改…'; }
    apiFetch('/ai-chat/api/workshop/character/diff', {
      method: 'POST',
      body: JSON.stringify({ role_id: roleId || undefined, card: draft, instruction: instruction })
    }).then(function (res) {
      if (!res.success) return toast(res.error || '改卡失败', 'error');
      currentDiffResult = res.data;
      renderCardDiffModal(res.data.diffs || []);
    }).catch(function (err) {
      toast(err.message || '改卡失败', 'error');
    }).finally(function () {
      if (btn) { btn.disabled = false; btn.textContent = '🪄 AI 局部改卡 (Diff)'; }
    });
  }

  function renderCardDiffModal(diffs) {
    var list = $('acCwDiffList');
    var modal = $('acCwDiffModal');
    if (!list || !modal) return;
    if (!diffs.length) {
      toast('AI 认为当前设定已满足要求，无需修改', 'info');
      return;
    }
    list.innerHTML = diffs.map(function (d, i) {
      return '<div class="ac-diff-item">' +
        '<label class="ac-diff-check"><input type="checkbox" class="ac-cw-diff-cb" value="' + i + '" checked> <strong>' + esc(d.label) + '</strong></label>' +
        '<div class="ac-diff-cols">' +
        '<div class="ac-diff-col is-before"><div class="ac-diff-tag">原内容</div><pre>' + esc(d.beforePreview || '（空）') + '</pre></div>' +
        '<div class="ac-diff-col is-after"><div class="ac-diff-tag">修改后</div><pre>' + esc(d.afterPreview || '（空）') + '</pre></div>' +
        '</div></div>';
    }).join('');
    modal.hidden = false;
  }

  function applyCheckedDiffs() {
    if (!currentDiffResult || !Array.isArray(currentDiffResult.diffs)) return;
    var merged = collectCardEditorValues();
    document.querySelectorAll('.ac-cw-diff-cb:checked').forEach(function (cb) {
      var idx = parseInt(cb.value, 10);
      var item = currentDiffResult.diffs[idx];
      if (item) merged[item.field] = item.after;
    });
    fillCardWorkshopEditor(merged);
    if ($('acCwDiffModal')) $('acCwDiffModal').hidden = true;
    toast('已按勾选合并选中字段', 'success');
  }

  function collectCardEditorValues() {
    var altsRaw = ($('acCwAltGreetings') && $('acCwAltGreetings').value) || '';
    var wbRaw = ($('acCwWorldBook') && $('acCwWorldBook').value) || '[]';
    var wb = [];
    try { wb = JSON.parse(wbRaw); } catch (e) { wb = []; }
    return {
      name: ($('acCwName') && $('acCwName').value || '').trim(),
      description: ($('acCwDesc') && $('acCwDesc').value || '').trim(),
      personality: ($('acCwPersonality') && $('acCwPersonality').value || '').trim(),
      scenario: ($('acCwScenario') && $('acCwScenario').value || '').trim(),
      system_prompt: ($('acCwSystemPrompt') && $('acCwSystemPrompt').value || '').trim(),
      greeting: ($('acCwGreeting') && $('acCwGreeting').value || '').trim(),
      alternate_greetings: altsRaw.split(/\n---\n/).map(function (s) { return s.trim(); }).filter(Boolean),
      tags: (($('acCwTags') && $('acCwTags').value) || '').split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean),
      image_prompt: ($('acCwImgPrompt') && $('acCwImgPrompt').value || '').trim(),
      avatar: (currentWorkshopDraft && currentWorkshopDraft.avatar) || '',
      world_book_entries: Array.isArray(wb) ? wb : []
    };
  }

  function saveWorkshopCard() {
    var card = collectCardEditorValues();
    if (!card.name || !card.system_prompt) return toast('角色名称与核心系统设定不能为空', 'warning');
    var roleId = ($('acCwRoleSelect') && $('acCwRoleSelect').value) || '';
    var body = {
      id: roleId ? parseInt(roleId, 10) : undefined,
      name: card.name,
      description: card.description,
      personality: card.personality,
      scenario: card.scenario,
      system_prompt: card.system_prompt,
      greeting: card.greeting,
      alternate_greetings: card.alternate_greetings,
      tags: card.tags,
      avatar: card.avatar || '',
      world_book: card.world_book_entries.length ? { name: card.name + ' 世界书', entries: card.world_book_entries } : ''
    };
    apiFetch('/ai-chat/api/roles/save', {
      method: 'POST',
      body: JSON.stringify(body)
    }).then(function (res) {
      if (!res.success) return toast(res.error || '保存角色卡失败', 'error');
      toast('角色卡已保存到「我的角色卡」', 'success');
      if (hooks && typeof hooks.reloadBootstrap === 'function') hooks.reloadBootstrap();
    }).catch(function (err) {
      toast(err.message || '保存失败', 'error');
    });
  }

  // ============ 3. 对话转小说 & AI 书评团工坊 ============

  function refreshNovelWorkshop() {
    var convSel = $('acNwConvSelect');
    if (convSel && hooks) {
      var convs = hooks.getState().conversations || [];
      convSel.innerHTML = convs.map(function (c) {
        return '<option value="' + c.id + '">' + esc(c.title) + '</option>';
      }).join('');
      var cur = hooks.getState().currentConv;
      if (cur) convSel.value = String(cur.id);
    }
    apiFetch('/ai-chat/api/workshop/novels', { method: 'GET' }).then(function (res) {
      if (!res.success) return;
      currentNovelProjects = (res.data && res.data.projects) || [];
      renderNovelProjects(currentNovelProjects, (res.data && res.data.myNovels) || []);
    }).catch(function () {});
  }

  function renderNovelProjects(projects, myNovels) {
    var container = $('acNwProjectList');
    if (!container) return;
    if (!projects.length) {
      container.innerHTML = '<div class="ac-empty-hint">暂无小说工坊项目，选择上方会话分支即可提炼润色为章节。</div>';
      return;
    }
    var canPublish = hooks && hooks.getState().canPublishNovels;
    container.innerHTML = projects.map(function (p) {
      var chHtml = (p.chapters || []).map(function (ch) {
        var reviews = {};
        try { reviews = JSON.parse(ch.reviews_json || '{}'); } catch (e) { reviews = {}; }
        var revHtml = (reviews.public_reader || reviews.veteran_reader || reviews.pro_author)
          ? '<div class="ac-nw-reviews">' +
            '<div><strong>🍿 大众读者：</strong>' + esc(reviews.public_reader || '') + '</div>' +
            '<div><strong>🧐 资深书虫：</strong>' + esc(reviews.veteran_reader || '') + '</div>' +
            '<div><strong>✒️ 专业作者：</strong>' + esc(reviews.pro_author || '') + '</div>' +
            '</div>'
          : '';
        return '<div class="ac-nw-chapter">' +
          '<div class="ac-nw-chap-head"><strong>第 ' + ch.chapter_number + ' 章 · ' + esc(ch.title) + '</strong><span>' + (ch.word_count || 0) + ' 字</span>' +
          '<button type="button" class="ac-btn ac-btn-xs ac-nw-review-btn" data-chap-id="' + ch.id + '">🎭 三视角书评</button></div>' +
          '<div class="ac-nw-chap-body">' + esc(String(ch.content || '').slice(0, 600)) + (String(ch.content || '').length > 600 ? '…' : '') + '</div>' +
          revHtml + '</div>';
      }).join('');

      var pubBtn = canPublish
        ? '<button type="button" class="ac-btn ac-btn-xs ac-btn-primary ac-nw-pub-btn" data-proj-id="' + p.id + '">📚 一键发布到 /novels</button>'
        : '<a class="ac-btn ac-btn-xs" href="/permissions/apply?perm=novels.create" target="_blank">🔒 申请小说发布权限</a>';

      return '<div class="ac-nw-project">' +
        '<div class="ac-nw-proj-head"><strong>📖 ' + esc(p.title) + '</strong><div style="display:flex;gap:6px;">' + pubBtn + '</div></div>' +
        chHtml + '</div>';
    }).join('');

    container.querySelectorAll('.ac-nw-review-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var cid = btn.getAttribute('data-chap-id');
        btn.disabled = true;
        btn.textContent = '书评团点评中…';
        apiFetch('/ai-chat/api/workshop/novels/review', {
          method: 'POST',
          body: JSON.stringify({ chapter_id: parseInt(cid, 10) })
        }).then(function (r) {
          if (r.success) refreshNovelWorkshop();
          else toast(r.error || '点评失败', 'error');
        }).finally(function () { btn.disabled = false; });
      });
    });

    container.querySelectorAll('.ac-nw-pub-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var pid = btn.getAttribute('data-proj-id');
        apiFetch('/ai-chat/api/workshop/novels/publish', {
          method: 'POST',
          body: JSON.stringify({ project_id: parseInt(pid, 10) })
        }).then(function (r) {
          if (r.success) {
            toast(r.message || '发布成功', 'success');
            refreshNovelWorkshop();
          } else {
            toast(r.error || '发布失败', 'error');
          }
        });
      });
    });
  }

  function extractNovelChapter() {
    var convId = $('acNwConvSelect') && $('acNwConvSelect').value;
    if (!convId) return toast('请先选择要提炼的会话', 'warning');
    var btn = $('acNwExtractBtn');
    if (btn) { btn.disabled = true; btn.textContent = '正在提炼润色…'; }
    apiFetch('/ai-chat/api/workshop/novels/extract', {
      method: 'POST',
      body: JSON.stringify({
        conversation_id: parseInt(convId, 10),
        project_title: ($('acNwProjectTitle') && $('acNwProjectTitle').value || '').trim(),
        pov: ($('acNwPov') && $('acNwPov').value) || 'third',
        style_prompt: ($('acNwStyle') && $('acNwStyle').value || '').trim()
      })
    }).then(function (res) {
      if (!res.success) return toast(res.error || '提炼失败', 'error');
      toast('已生成小说草稿章节', 'success');
      refreshNovelWorkshop();
    }).catch(function (err) {
      toast(err.message || '提炼失败', 'error');
    }).finally(function () {
      if (btn) { btn.disabled = false; btn.textContent = '✨ 提炼对话为小说章节'; }
    });
  }

  // ============ 4. 16 位提取码快照迁移包 ============

  function refreshTransferPackLists() {
    var canExport = hooks && hooks.getState().canExport;
    var dlBtn = $('acTpDownloadBtn');
    if (dlBtn) dlBtn.hidden = !canExport;
  }

  function createTransferPackCode() {
    var btn = $('acTpCreateBtn');
    if (btn) { btn.disabled = true; btn.textContent = '正在打包…'; }
    apiFetch('/ai-chat/api/transfer/create', {
      method: 'POST',
      body: JSON.stringify({ includePersonas: true })
    }).then(function (res) {
      if (!res.success) return toast(res.error || '打包失败', 'error');
      var d = res.data;
      if ($('acTpResultBox')) {
        $('acTpResultBox').hidden = false;
        $('acTpCodeDisplay').textContent = d.pack_code;
        $('acTpMetaDisplay').textContent = '包含自建角色卡 ' + d.manifest.rolesCount + ' 张、会话 ' + d.manifest.conversationsCount + ' 个（15天有效，自动排除广场卡）';
        if ($('acTpDownloadBtn')) $('acTpDownloadBtn').setAttribute('data-code', d.pack_code);
      }
      toast('已生成 16 位提取码：' + d.pack_code, 'success');
    }).finally(function () {
      if (btn) { btn.disabled = false; btn.textContent = '☁️ 生成 16 位提取码'; }
    });
  }

  function importByTransferCode() {
    var code = ($('acTpImportCode') && $('acTpImportCode').value || '').trim();
    if (!code) return toast('请输入 16 位提取码', 'warning');
    apiFetch('/ai-chat/api/transfer/import', {
      method: 'POST',
      body: JSON.stringify({
        code: code,
        conflict_mode: ($('acTpConflictMode') && $('acTpConflictMode').value) || 'skip'
      })
    }).then(function (res) {
      if (!res.success) return toast(res.error || '恢复失败', 'error');
      toast(res.message || '快照恢复完成', 'success');
      if (hooks && typeof hooks.reloadBootstrap === 'function') hooks.reloadBootstrap();
    });
  }

  // ============ 5. [M#] 记忆溯源浮层 ============

  function openMemoryCitationPopover(convId, roundIndex, anchorEl) {
    if (!convId || !roundIndex) return;
    apiFetch('/ai-chat/api/conversations/' + convId + '/memories/round/' + roundIndex, { method: 'GET' })
      .then(function (res) {
        if (!res.success || !res.data) return toast(res.error || '未找到该轮记忆摘要', 'warning');
        var d = res.data;
        var pop = $('acMemCitePopover');
        if (!pop) return;
        $('acMemCiteTitle').textContent = '第 ' + d.roundIndex + ' 轮记忆溯源 [M' + d.roundIndex + ']';
        $('acMemCiteBody').textContent = d.summary || '（无摘要）';
        var jumpBtn = $('acMemCiteJump');
        if (jumpBtn) {
          jumpBtn.hidden = !d.sourceStartMsgId;
          jumpBtn.onclick = function () {
            pop.hidden = true;
            var msgEl = document.querySelector('.ac-msg-row[data-id="' + d.sourceStartMsgId + '"]');
            if (msgEl) {
              msgEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
              msgEl.classList.add('is-flash');
              setTimeout(function () { msgEl.classList.remove('is-flash'); }, 1800);
            } else {
              toast('该轮消息在更早分页中，可点击顶部「加载更早消息」后查看', 'info');
            }
          };
        }
        pop.hidden = false;
      }).catch(function () {});
  }

  function simulateWorkshopWorldBook() {
    var input = $('acCwSimInput');
    var box = $('acCwSimResult');
    if (!input || !box) return;
    var text = String(input.value || '').trim();
    var wbRaw = $('acCwWorldBook') ? String($('acCwWorldBook').value || '').trim() : '';
    var entries = [];
    if (wbRaw) {
      try { entries = JSON.parse(wbRaw); } catch (e) { return toast('世界书 JSON 格式有误：' + e.message, 'error'); }
    }
    var roleId = $('acCwRoleSelect') ? (parseInt($('acCwRoleSelect').value, 10) || 0) : 0;
    box.hidden = false;
    box.textContent = '正在模拟扫描…';
    apiFetch('/ai-chat/api/world-book/simulate', {
      method: 'POST',
      body: JSON.stringify({
        text: text || '（测试）',
        entries: Array.isArray(entries) && entries.length ? entries : undefined,
        role_id: roleId || undefined
      })
    }).then(function (res) {
      if (!res || !res.success) { box.textContent = (res && res.error) || '模拟失败'; return; }
      var d = res.data;
      var hits = (d.details || []).filter(function (x) { return x.activated; });
      var head = '命中 ' + d.activatedCount + '/' + d.total + ' 条 · Token ' + d.budgetUsed + '/' + d.budgetTokens +
        (d.guardedLargeBook ? ' · 已启用大卡防误触发保护' : '');
      var items = hits.slice(0, 20).map(function (h) {
        return '<div class="ac-cw-sim-item"><strong>' + esc(h.name || h.key || '常驻') + '</strong> <span>' +
          esc(h.reason || '') + (h.matchedKeys && h.matchedKeys.length ? (' [' + h.matchedKeys.join(', ') + ']') : '') +
          ' · ' + (h.tokens || 0) + ' tok</span></div>';
      }).join('');
      box.innerHTML = '<div style="margin-bottom:6px;font-weight:600;">' + esc(head) + '</div>' + (items || '<div style="opacity:.7;">无命中条目</div>');
    }).catch(function (err) { box.textContent = err.message || '模拟失败'; });
  }

  function init(h) {
    hooks = h;
    document.querySelectorAll('.ac-view-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchWorkspaceView(btn.getAttribute('data-view'));
      });
    });
    if ($('acCwGenerateBtn')) $('acCwGenerateBtn').addEventListener('click', generateCardFromConcept);
    if ($('acCwSimBtn')) $('acCwSimBtn').addEventListener('click', simulateWorkshopWorldBook);
    if ($('acCwDiffBtn')) $('acCwDiffBtn').addEventListener('click', runCardDiffModify);
    if ($('acCwApplyDiffBtn')) $('acCwApplyDiffBtn').addEventListener('click', applyCheckedDiffs);
    if ($('acCwSaveBtn')) $('acCwSaveBtn').addEventListener('click', saveWorkshopCard);
    if ($('acNwExtractBtn')) $('acNwExtractBtn').addEventListener('click', extractNovelChapter);
    if ($('acTpCreateBtn')) $('acTpCreateBtn').addEventListener('click', createTransferPackCode);
    if ($('acTpImportBtn')) $('acTpImportBtn').addEventListener('click', importByTransferCode);
    if ($('acTpDownloadBtn')) {
      $('acTpDownloadBtn').addEventListener('click', function () {
        var code = this.getAttribute('data-code') || '';
        if (code) window.location.href = '/ai-chat/api/transfer/download?code=' + encodeURIComponent(code);
      });
    }
    if ($('acCwRoleSelect')) {
      $('acCwRoleSelect').addEventListener('change', function () {
        var id = parseInt(this.value, 10);
        if (!id) return fillCardWorkshopEditor({});
        apiFetch('/ai-chat/api/roles/detail?id=' + id, { method: 'GET' }).then(function (r) {
          if (r && r.success && r.data) fillCardWorkshopEditor(r.data);
        });
      });
    }
    if ($('acMemCiteClose')) $('acMemCiteClose').addEventListener('click', function () { $('acMemCitePopover').hidden = true; });

    // 支持从 /characters 等外部页面通过 ?view=card-workshop 直达工坊
    try {
      var params = new URLSearchParams(window.location.search);
      var v = params.get('view');
      if (v) switchWorkspaceView(v);
    } catch (e) { /* ignore */ }
  }

  global.AiChatWorkshop = {
    init: init,
    switchWorkspaceView: switchWorkspaceView,
    openMemoryCitationPopover: openMemoryCitationPopover
  };
})(typeof window !== 'undefined' ? window : globalThis);
