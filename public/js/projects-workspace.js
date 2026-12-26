/**
 * 项目管理前台工作台交互引擎（Kanban 拖拽 / 列表批量 / 甘特图 / 燃尽图 / 任务抽屉 / AI 助手 / DevOps SSE）
 */
(function () {
  'use strict';

  var rawEl = document.getElementById('pm-initial-data');
  if (!rawEl) return;
  var INIT = {};
  try { INIT = JSON.parse(rawEl.textContent || '{}'); } catch (e) { return; }

  var projectId = INIT.projectId;
  var state = {
    bundle: INIT.bundle || { project: {}, columns: [], milestones: [], sprints: [], members: [], tasks: [], links: [], rules: [], activities: [] },
    aiConfig: INIT.aiConfig || {},
    canDeploy: Boolean(INIT.canDeploy),
    selectedIds: new Set(),
    editingChecklist: [],
    currentTaskId: null,
    activeEventSource: null,
    runtimeEventSource: null
  };

  function csrf() {
    var m = document.querySelector('meta[name="csrf-token"]');
    return m ? (m.getAttribute('content') || '') : '';
  }

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function api(url, opts) {
    opts = opts || {};
    var headers = Object.assign({ 'X-Requested-With': 'XMLHttpRequest', 'X-CSRF-Token': csrf() }, opts.headers || {});
    var body = opts.body;
    if (body && typeof body !== 'string') {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    return fetch(url, { method: opts.method || 'GET', headers: headers, body: body })
      .then(function (r) { return r.json().catch(function () { return { success: false, error: 'HTTP ' + r.status }; }); });
  }

  function toast(msg) {
    var el = document.createElement('div');
    el.textContent = msg;
    el.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:9999;background:#0f172a;color:#fff;padding:9px 16px;border-radius:8px;font-size:13px;box-shadow:0 8px 24px rgba(0,0,0,.25);';
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 2600);
  }

  function $(id) { return document.getElementById(id); }

  function filteredTasks() {
    var q = ($('pmFilterQ').value || '').trim().toLowerCase();
    var prio = $('pmFilterPrio').value || '';
    var sp = $('pmFilterSprint').value || '';
    return (state.bundle.tasks || []).filter(function (t) {
      if (prio && t.priority !== prio) return false;
      if (sp && String(t.sprint_id || '') !== sp) return false;
      if (q) {
        var hay = (t.issue_key + ' ' + t.title + ' ' + (t.labels || []).join(' ')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
  }

  function reloadWorkspace() {
    return api('/projects/api/' + projectId + '/workspace').then(function (res) {
      if (res && res.success && res.data) {
        state.bundle = res.data;
        if (res.data.aiConfig) state.aiConfig = res.data.aiConfig;
        renderAll();
        if (res.data.runtime) renderRuntimeInfo(res.data.runtime);
      }
    });
  }

  function renderAll() {
    var p = state.bundle.project || {};
    $('pmStatsText').textContent = '进度 ' + (p.progress || 0) + '% · ' + (p.task_done || 0) + '/' + (p.task_total || 0) + ' 完成';
    var spSel = $('pmFilterSprint');
    var curSp = spSel.value;
    spSel.innerHTML = '<option value="">全部迭代</option>' + (state.bundle.sprints || []).map(function (s) {
      return '<option value="' + s.id + '">' + esc(s.name) + '</option>';
    }).join('');
    spSel.value = curSp;

    var shareLink = $('pmShareLink');
    if (p.share_enabled && p.share_token) {
      shareLink.href = '/share/' + p.share_token;
      shareLink.textContent = location.origin + '/share/' + p.share_token;
      shareLink.style.display = 'inline';
    } else {
      shareLink.style.display = 'none';
    }

    renderBoard();
    renderList();
    renderGantt();
    renderSprints();
    renderDevopsMeta();
    renderShowcaseState();
  }

  function renderShowcaseState() {
    var p = state.bundle.project || {};
    var sc = p.showcase || null;
    var badge = $('pmShowcaseBadge');
    var statusText = $('pmShowcaseStatusText');
    var noteEl = $('pmShowcaseNote');
    var reopenBtn = $('pmReopenBtn');
    var previewLink = $('pmShowcasePreviewLink');

    if (badge) {
      if (p.status === 'completed' && sc) {
        badge.style.display = 'inline-flex';
        if (sc.approval_status === 'approved') {
          badge.className = 'pm-status-pill is-running';
          badge.textContent = '🏁 已完工 · 已上架首页';
        } else if (sc.approval_status === 'rejected') {
          badge.className = 'pm-status-pill is-error';
          badge.textContent = '🏁 展示已驳回';
        } else {
          badge.className = 'pm-status-pill';
          badge.textContent = '🏁 已完工 · 待管理员审批';
        }
      } else {
        badge.style.display = 'none';
      }
    }
    if (statusText) {
      if (!sc || p.status !== 'completed') statusText.textContent = '尚未提交完工（提交后需管理员审批才能展示在首页「网站页面」）';
      else if (sc.approval_status === 'approved') statusText.textContent = '✅ 已通过管理员审批，当前已在首页「网站页面」公开展示';
      else if (sc.approval_status === 'rejected') statusText.textContent = '❌ 管理员已驳回或下架，可修改后重新提交审批';
      else statusText.textContent = '⏳ 已提交完工，等待超级管理员审批后自动展示在首页';
    }
    if (noteEl) {
      if (sc && sc.review_note) {
        noteEl.textContent = '审批备注：' + sc.review_note;
        noteEl.style.display = 'block';
      } else {
        noteEl.style.display = 'none';
      }
    }
    if (reopenBtn) {
      reopenBtn.style.display = (p.status === 'completed') ? '' : 'none';
    }
    if (previewLink) {
      if (sc && sc.demo_url) {
        previewLink.href = sc.demo_url;
        previewLink.style.display = '';
      } else {
        previewLink.style.display = 'none';
      }
    }
    if (sc) {
      if ($('pmShowcaseTitle') && !$('pmShowcaseTitle').value) $('pmShowcaseTitle').value = sc.showcase_title || p.name || '';
      if ($('pmShowcaseUrl') && !$('pmShowcaseUrl').value) $('pmShowcaseUrl').value = sc.demo_url || '';
      if ($('pmShowcaseSummary') && !$('pmShowcaseSummary').value) $('pmShowcaseSummary').value = sc.showcase_summary || '';
    }
  }

  function renderBoard() {
    var board = $('pmBoard');
    var tasks = filteredTasks();
    board.innerHTML = '';
    (state.bundle.columns || []).forEach(function (col) {
      var colTasks = tasks.filter(function (t) { return t.column_id === col.id; });
      var colEl = document.createElement('div');
      colEl.className = 'pm-col' + (col.wip_limit > 0 && colTasks.length > col.wip_limit ? ' is-wip-warn' : '');
      colEl.dataset.colId = col.id;
      colEl.innerHTML = '<div class="pm-col-head"><span><span class="pm-col-dot" style="background:' + esc(col.color) + '"></span>' + esc(col.name) + '</span><span>' + colTasks.length + (col.wip_limit > 0 ? '/' + col.wip_limit : '') + '</span></div>';

      var list = document.createElement('div');
      list.className = 'pm-col-list';
      colTasks.forEach(function (t) {
        var card = document.createElement('div');
        card.className = 'pm-task-card';
        card.draggable = true;
        card.dataset.taskId = t.id;
        var cl = t.checklist || [];
        var clDone = cl.filter(function (c) { return c.done; }).length;
        card.innerHTML =
          '<div class="pm-task-top"><span>' + esc(t.issue_key) + '</span><span class="pm-prio pm-prio-' + esc(t.priority) + '">' + esc(t.priority) + '</span></div>' +
          '<div class="pm-task-title">' + esc(t.title) + '</div>' +
          '<div class="pm-task-foot"><span>' + (cl.length ? ('☑ ' + clDone + '/' + cl.length) : '') + (t.comment_count ? (' 💬 ' + t.comment_count) : '') + (t.due_date ? (' 📅 ' + esc(t.due_date)) : '') + '</span>' +
          '<span>' + (t.labels || []).slice(0, 2).map(function (l) { return '<span class="pm-label">' + esc(l) + '</span>'; }).join(' ') + '</span></div>';
        card.addEventListener('click', function () { openTaskDrawer(t); });
        card.addEventListener('dragstart', function (e) {
          card.classList.add('is-dragging');
          e.dataTransfer.setData('text/plain', String(t.id));
        });
        card.addEventListener('dragend', function () { card.classList.remove('is-dragging'); });
        list.appendChild(card);
      });

      colEl.addEventListener('dragover', function (e) { e.preventDefault(); colEl.classList.add('is-over'); });
      colEl.addEventListener('dragleave', function () { colEl.classList.remove('is-over'); });
      colEl.addEventListener('drop', function (e) {
        e.preventDefault();
        colEl.classList.remove('is-over');
        var tid = parseInt(e.dataTransfer.getData('text/plain'), 10);
        if (!tid) return;
        api('/projects/api/' + projectId + '/tasks/' + tid, { method: 'PUT', body: { column_id: col.id } }).then(function (r) {
          if (r && r.success) reloadWorkspace();
          else toast((r && r.error) || '移动失败');
        });
      });

      colEl.appendChild(list);
      board.appendChild(colEl);
    });
  }

  function renderList() {
    var colMap = {};
    var batchCol = $('pmBatchCol');
    batchCol.innerHTML = '';
    (state.bundle.columns || []).forEach(function (c) {
      colMap[c.id] = c.name;
      batchCol.innerHTML += '<option value="' + c.id + '">' + esc(c.name) + '</option>';
    });
    var tbody = $('pmListBody');
    tbody.innerHTML = '';
    filteredTasks().forEach(function (t) {
      var tr = document.createElement('tr');
      var checked = state.selectedIds.has(t.id) ? ' checked' : '';
      tr.innerHTML =
        '<td><input type="checkbox" class="pm-row-chk" data-id="' + t.id + '"' + checked + '></td>' +
        '<td><code>' + esc(t.issue_key) + '</code></td>' +
        '<td style="cursor:pointer;font-weight:500;">' + esc(t.title) + '</td>' +
        '<td>' + esc(colMap[t.column_id] || '') + '</td>' +
        '<td><span class="pm-prio pm-prio-' + esc(t.priority) + '">' + esc(t.priority) + '</span></td>' +
        '<td>' + esc(t.due_date || '-') + '</td>' +
        '<td>' + esc(t.estimate_hours || 0) + 'h</td>';
      tr.querySelector('.pm-row-chk').addEventListener('change', function (e) {
        if (e.target.checked) state.selectedIds.add(t.id); else state.selectedIds.delete(t.id);
        updateBatchBar();
      });
      tr.children[2].addEventListener('click', function () { openTaskDrawer(t); });
      tbody.appendChild(tr);
    });
    updateBatchBar();
  }

  function updateBatchBar() {
    var bar = $('pmBatchBar');
    var n = state.selectedIds.size;
    $('pmBatchCount').textContent = '已选 ' + n + ' 项';
    bar.classList.toggle('is-open', n > 0);
  }

  function renderGantt() {
    var wrap = $('pmGanttBody');
    var dated = filteredTasks().filter(function (t) { return t.start_date || t.due_date; });
    if (!dated.length) {
      wrap.innerHTML = '<div style="color:var(--text-muted);font-size:13px;padding:24px;text-align:center;">暂无设置起止日期的任务，可在任务详情中添加日期，或使用 AI「智能排期」。</div>';
      return;
    }
    var minMs = Infinity, maxMs = -Infinity;
    dated.forEach(function (t) {
      var s = Date.parse(t.start_date || t.due_date);
      var e = Date.parse(t.due_date || t.start_date);
      if (s < minMs) minMs = s;
      if (e > maxMs) maxMs = e;
    });
    var span = Math.max(86400000 * 7, maxMs - minMs + 86400000);
    wrap.innerHTML = dated.map(function (t) {
      var s = Date.parse(t.start_date || t.due_date);
      var e = Math.max(s + 86400000, Date.parse(t.due_date || t.start_date) + 86400000);
      var left = Math.max(0, Math.min(95, ((s - minMs) / span) * 100));
      var width = Math.max(4, Math.min(100 - left, ((e - s) / span) * 100));
      return '<div class="pm-gantt-row"><div><strong>' + esc(t.issue_key) + '</strong> ' + esc(t.title.slice(0, 22)) + '</div>' +
        '<div class="pm-gantt-track"><div class="pm-gantt-bar" style="left:' + left.toFixed(1) + '%;width:' + width.toFixed(1) + '%;">' + esc((t.start_date || '') + ' → ' + (t.due_date || '')) + '</div></div></div>';
    }).join('');
  }

  function renderSprints() {
    var ms = state.bundle.milestones || [];
    $('pmMilestonesList').innerHTML = ms.length ? ms.map(function (m) {
      return '<div style="padding:8px 0;border-bottom:1px dashed var(--border-color);font-size:13px;">🚩 <strong>' + esc(m.title) + '</strong> <span style="color:var(--text-muted);">' + esc(m.due_date || '') + '</span></div>';
    }).join('') : '<div style="color:var(--text-muted);font-size:12px;">暂无里程碑</div>';

    var sp = state.bundle.sprints || [];
    $('pmSprintsList').innerHTML = sp.length ? sp.map(function (s) {
      return '<div style="padding:8px 0;border-bottom:1px dashed var(--border-color);font-size:13px;">🏃 <strong>' + esc(s.name) + '</strong> <span class="pm-label">' + esc(s.status) + '</span> <span style="color:var(--text-muted);">' + esc((s.start_date || '') + ' ~ ' + (s.end_date || '')) + '</span></div>';
    }).join('') : '<div style="color:var(--text-muted);font-size:12px;">暂无迭代</div>';

    api('/projects/api/' + projectId + '/burndown').then(function (r) {
      var wrap = $('pmBurndownWrap');
      if (!r || !r.success || !r.data || !r.data.series.length) { wrap.textContent = '暂无燃尽图数据'; return; }
      var series = r.data.series;
      var maxVal = Math.max(1, r.data.totalPoints || 1);
      var W = 680, H = 200, pad = 32;
      function pt(i, v) {
        var x = pad + (i / Math.max(1, series.length - 1)) * (W - pad * 2);
        var y = H - pad - (v / maxVal) * (H - pad * 2);
        return x.toFixed(1) + ',' + y.toFixed(1);
      }
      var idealPts = series.map(function (d, i) { return pt(i, d.ideal); }).join(' ');
      var remPts = series.map(function (d, i) { return pt(i, d.remaining); }).join(' ');
      wrap.innerHTML =
        '<svg viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;max-width:680px;height:auto;">' +
        '<line x1="' + pad + '" y1="' + (H - pad) + '" x2="' + (W - pad) + '" y2="' + (H - pad) + '" stroke="#94a3b8"/>' +
        '<line x1="' + pad + '" y1="' + pad + '" x2="' + pad + '" y2="' + (H - pad) + '" stroke="#94a3b8"/>' +
        '<polyline fill="none" stroke="#94a3b8" stroke-dasharray="4,4" stroke-width="2" points="' + idealPts + '"/>' +
        '<polyline fill="none" stroke="#2563eb" stroke-width="2.5" points="' + remPts + '"/>' +
        '<text x="' + pad + '" y="18" font-size="11" fill="#64748b">虚线=理想燃尽 · 蓝线=实际剩余 (总工作量 ' + maxVal + ')</text>' +
        '</svg>';
    });
  }

  function renderDevopsMeta() {
    var links = state.bundle.links || [];
    $('pmLinksList').innerHTML = links.length ? links.map(function (l) {
      return '<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px dashed var(--border-color);font-size:13px;"><a href="' + esc(l.url) + '" target="_blank" style="color:var(--primary);">[' + esc(l.link_type) + '] ' + esc(l.title) + '</a></div>';
    }).join('') : '<div style="color:var(--text-muted);font-size:12px;">暂未绑定关联资源</div>';

    var mems = state.bundle.members || [];
    $('pmMembersList').innerHTML = mems.map(function (m) {
      return '<span class="pm-label" style="margin-right:6px;">' + esc(m.nickname || m.username) + ' · ' + esc(m.role) + '</span>';
    }).join('');

    var rules = state.bundle.rules || [];
    $('pmRulesList').innerHTML = rules.map(function (r) {
      return '<div style="display:flex;justify-content:space-between;padding:6px 0;font-size:13px;"><span>' + esc(r.name) + '</span><span class="pm-label">' + (r.enabled ? '启用' : '停用') + '</span></div>';
    }).join('') || '<div style="color:var(--text-muted);font-size:12px;">暂无规则</div>';

    var acts = state.bundle.activities || [];
    $('pmActivitiesList').innerHTML = acts.slice(0, 25).map(function (a) {
      return '<div style="padding:4px 0;border-bottom:1px dashed var(--border-color);"><b>' + esc(a.nickname || a.username || '系统') + '</b> ' + esc(a.action) + ' <span style="color:var(--text-muted);">' + esc(a.created_at || '') + '</span></div>';
    }).join('');
  }

  function renderRuntimeInfo(rt) {
    if (!rt) return;
    var badge = $('pmRuntimeBadge');
    badge.className = 'pm-status-pill ' + (rt.status === 'running' ? 'is-running' : (rt.status === 'error' ? 'is-error' : ''));
    badge.textContent = rt.status === 'running' ? ('🟢 运行中' + (rt.port ? ' :' + rt.port : '')) : (rt.status === 'error' ? '🔴 异常' : '⚪ 已停止');

    $('pmRuntimeType').value = rt.runtime_type || 'auto';
    $('pmStaticDir').value = rt.static_dir || '';
    $('pmStartCmd').value = rt.start_command || '';
    $('pmPreviewPublic').checked = Boolean(rt.preview_public);
    $('pmAutoStart').checked = Boolean(rt.auto_start);

    var det = rt.detected ? (rt.detected.type + (rt.detected.entry ? ' (' + rt.detected.entry + ')' : (rt.detected.staticDir ? ' (' + rt.detected.staticDir + ')' : ''))) : '未检测';
    $('pmRuntimeMeta').textContent = '自动识别：' + det + (rt.port ? (' ｜ 直连端口：http://' + location.hostname + ':' + rt.port) : '') + (rt.last_error ? (' ｜ 错误：' + rt.last_error) : '');
    if (rt.logs && rt.logs.length && $('pmConsole').textContent === '等待部署或启动运行…') {
      $('pmConsole').textContent = rt.logs.join('\n');
    }
  }

  function loadRuntimeAndEnv() {
    api('/projects/api/' + projectId + '/runtime').then(function (r) { if (r && r.success) renderRuntimeInfo(r.data); });
    if (state.canDeploy) {
      api('/projects/api/' + projectId + '/env').then(function (r) {
        if (!r || !r.success) return;
        var el = $('pmEnvList');
        if (!el) return;
        el.innerHTML = (r.data || []).map(function (e) {
          return '<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px dashed var(--border-color);"><span><code>[' + esc(e.scope) + '] ' + esc(e.env_key) + '</code> = ' + esc(e.value_masked) + '</span><button type="button" class="btn btn-small" data-del-env="' + e.id + '">删</button></div>';
        }).join('') || '<span style="color:var(--text-muted);">暂无环境变量</span>';
        el.querySelectorAll('[data-del-env]').forEach(function (btn) {
          btn.addEventListener('click', function () {
            api('/projects/api/' + projectId + '/env/' + btn.dataset.delEnv, { method: 'DELETE' }).then(loadRuntimeAndEnv);
          });
        });
      });
    }
  }

  // Task Drawer
  function renderChecklistEditor() {
    var wrap = $('pmChecklistWrap');
    wrap.innerHTML = '';
    state.editingChecklist.forEach(function (item, idx) {
      var row = document.createElement('div');
      row.className = 'pm-checklist-item';
      row.innerHTML = '<input type="checkbox"' + (item.done ? ' checked' : '') + '><span style="flex:1;' + (item.done ? 'text-decoration:line-through;opacity:.6;' : '') + '">' + esc(item.text) + '</span><button type="button" class="btn btn-small">×</button>';
      row.querySelector('input').addEventListener('change', function (e) { state.editingChecklist[idx].done = e.target.checked; renderChecklistEditor(); });
      row.querySelector('button').addEventListener('click', function () { state.editingChecklist.splice(idx, 1); renderChecklistEditor(); });
      wrap.appendChild(row);
    });
  }

  function openTaskDrawer(task) {
    state.currentTaskId = task ? task.id : null;
    $('pmDrawerTitle').textContent = task ? ('编辑任务 ' + task.issue_key) : '新建任务';
    $('pmTaskId').value = task ? task.id : '';
    $('pmTaskTitle').value = task ? task.title : '';
    $('pmTaskDesc').value = task ? (task.description || '') : '';
    $('pmTaskPrio').value = task ? task.priority : 'P2';
    $('pmTaskStart').value = task ? (task.start_date || '') : '';
    $('pmTaskDue').value = task ? (task.due_date || '') : '';
    $('pmTaskEst').value = task ? (task.estimate_hours || '') : '';
    $('pmTaskLabels').value = task ? (task.labels || []).join(', ') : '';

    $('pmTaskCol').innerHTML = (state.bundle.columns || []).map(function (c) { return '<option value="' + c.id + '">' + esc(c.name) + '</option>'; }).join('');
    if (task) $('pmTaskCol').value = task.column_id;
    $('pmTaskMilestone').innerHTML = '<option value="">无</option>' + (state.bundle.milestones || []).map(function (m) { return '<option value="' + m.id + '">' + esc(m.title) + '</option>'; }).join('');
    if (task && task.milestone_id) $('pmTaskMilestone').value = task.milestone_id;
    $('pmTaskSprint').innerHTML = '<option value="">无</option>' + (state.bundle.sprints || []).map(function (s) { return '<option value="' + s.id + '">' + esc(s.name) + '</option>'; }).join('');
    if (task && task.sprint_id) $('pmTaskSprint').value = task.sprint_id;

    state.editingChecklist = task && Array.isArray(task.checklist) ? JSON.parse(JSON.stringify(task.checklist)) : [];
    renderChecklistEditor();

    $('pmTaskDeleteBtn').style.display = task ? 'inline-flex' : 'none';
    $('pmExistingTaskExtras').style.display = task ? 'block' : 'none';

    if (task) {
      $('pmDepsList').innerHTML = (task.dependencies || []).map(function (d) {
        return '<span class="pm-label" style="margin-right:6px;">' + (d.done ? '✅ ' : '⏳ ') + esc(d.issue_key) + '</span>';
      }).join('') || '<span style="color:var(--text-muted);">无前置依赖</span>';
      $('pmDepSelect').innerHTML = (state.bundle.tasks || []).filter(function (x) { return x.id !== task.id; }).map(function (x) {
        return '<option value="' + x.id + '">' + esc(x.issue_key + ' ' + x.title.slice(0, 20)) + '</option>';
      }).join('');
      api('/projects/api/' + projectId + '/tasks/' + task.id + '/comments').then(function (r) {
        $('pmCommentsList').innerHTML = (r.data || []).map(function (c) {
          return '<div class="pm-comment"><strong>' + esc(c.nickname || c.username) + '</strong> <span style="font-size:11px;color:var(--text-muted);">' + esc(c.created_at) + '</span><div style="margin-top:3px;">' + esc(c.content) + '</div></div>';
        }).join('');
      });
    }
    $('pmTaskDrawerMask').classList.add('is-open');
  }

  function closeTaskDrawer() { $('pmTaskDrawerMask').classList.remove('is-open'); }

  // Bind UI Events
  document.querySelectorAll('#pmViewTabs .pm-tab').forEach(function (tab) {
    tab.addEventListener('click', function () {
      document.querySelectorAll('#pmViewTabs .pm-tab').forEach(function (t) { t.classList.remove('is-active'); });
      document.querySelectorAll('.pm-view').forEach(function (v) { v.classList.remove('is-active'); });
      tab.classList.add('is-active');
      var target = $('view-' + tab.dataset.view);
      if (target) target.classList.add('is-active');
      if (tab.dataset.view === 'devops') loadRuntimeAndEnv();
    });
  });

  ['pmFilterQ', 'pmFilterPrio', 'pmFilterSprint'].forEach(function (id) {
    $(id).addEventListener('input', function () { renderBoard(); renderList(); renderGantt(); });
    $(id).addEventListener('change', function () { renderBoard(); renderList(); renderGantt(); });
  });

  $('pmNewTaskBtn').addEventListener('click', function () { openTaskDrawer(null); });
  $('pmDrawerClose').addEventListener('click', closeTaskDrawer);
  $('pmTaskCancelBtn').addEventListener('click', closeTaskDrawer);

  $('pmChecklistAddBtn').addEventListener('click', function () {
    var val = ($('pmChecklistInput').value || '').trim();
    if (!val) return;
    state.editingChecklist.push({ text: val, done: false });
    $('pmChecklistInput').value = '';
    renderChecklistEditor();
  });

  $('pmTaskSaveBtn').addEventListener('click', function () {
    var payload = {
      title: $('pmTaskTitle').value.trim(),
      description: $('pmTaskDesc').value,
      column_id: $('pmTaskCol').value,
      priority: $('pmTaskPrio').value,
      milestone_id: $('pmTaskMilestone').value || null,
      sprint_id: $('pmTaskSprint').value || null,
      start_date: $('pmTaskStart').value,
      due_date: $('pmTaskDue').value,
      estimate_hours: $('pmTaskEst').value || 0,
      labels: ($('pmTaskLabels').value || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean),
      checklist: state.editingChecklist
    };
    var url = state.currentTaskId ? ('/projects/api/' + projectId + '/tasks/' + state.currentTaskId) : ('/projects/api/' + projectId + '/tasks');
    api(url, { method: state.currentTaskId ? 'PUT' : 'POST', body: payload }).then(function (r) {
      if (r && r.success) { closeTaskDrawer(); reloadWorkspace(); toast('已保存任务'); }
      else toast((r && r.error) || '保存失败');
    });
  });

  $('pmTaskDeleteBtn').addEventListener('click', function () {
    if (!state.currentTaskId || !confirm('确认删除该任务？')) return;
    api('/projects/api/' + projectId + '/tasks/' + state.currentTaskId, { method: 'DELETE' }).then(function () {
      closeTaskDrawer(); reloadWorkspace(); toast('已删除任务');
    });
  });

  $('pmAddDepBtn').addEventListener('click', function () {
    var depId = $('pmDepSelect').value;
    if (!state.currentTaskId || !depId) return;
    api('/projects/api/' + projectId + '/tasks/' + state.currentTaskId + '/dependencies', {
      method: 'POST', body: { depends_on_task_id: depId }
    }).then(function (r) {
      if (r && r.success) { toast('已添加依赖'); reloadWorkspace().then(function () {
        var t = (state.bundle.tasks || []).find(function (x) { return x.id === state.currentTaskId; });
        if (t) openTaskDrawer(t);
      }); } else toast((r && r.error) || '添加失败');
    });
  });

  $('pmAddCommentBtn').addEventListener('click', function () {
    var content = $('pmCommentInput').value.trim();
    if (!state.currentTaskId || !content) return;
    api('/projects/api/' + projectId + '/tasks/' + state.currentTaskId + '/comments', {
      method: 'POST', body: { content: content }
    }).then(function (r) {
      if (r && r.success) {
        $('pmCommentInput').value = '';
        var t = (state.bundle.tasks || []).find(function (x) { return x.id === state.currentTaskId; });
        if (t) openTaskDrawer(t);
      } else toast((r && r.error) || '评论失败');
    });
  });

  // Batch toolbar
  $('pmSelectAll').addEventListener('change', function (e) {
    state.selectedIds.clear();
    if (e.target.checked) filteredTasks().forEach(function (t) { state.selectedIds.add(t.id); });
    renderList();
  });
  $('pmBatchMoveBtn').addEventListener('click', function () {
    api('/projects/api/' + projectId + '/tasks/batch', { method: 'POST', body: { task_ids: Array.from(state.selectedIds), action: 'move_column', column_id: $('pmBatchCol').value } })
      .then(function () { state.selectedIds.clear(); reloadWorkspace(); });
  });
  $('pmBatchPrioBtn').addEventListener('click', function () {
    api('/projects/api/' + projectId + '/tasks/batch', { method: 'POST', body: { task_ids: Array.from(state.selectedIds), action: 'set_priority', priority: $('pmBatchPrio').value } })
      .then(function () { state.selectedIds.clear(); reloadWorkspace(); });
  });
  $('pmBatchDelBtn').addEventListener('click', function () {
    if (!confirm('确认批量删除选中的 ' + state.selectedIds.size + ' 项？')) return;
    api('/projects/api/' + projectId + '/tasks/batch', { method: 'POST', body: { task_ids: Array.from(state.selectedIds), action: 'delete' } })
      .then(function () { state.selectedIds.clear(); reloadWorkspace(); });
  });

  // Milestones / Sprints / Links / Members / Share
  $('pmAddMilestoneBtn').addEventListener('click', function () {
    var title = prompt('里程碑标题'); if (!title) return;
    var due = prompt('目标截止日期 (YYYY-MM-DD，可空)') || '';
    api('/projects/api/' + projectId + '/milestones', { method: 'POST', body: { title: title, due_date: due } }).then(reloadWorkspace);
  });
  $('pmAddSprintBtn').addEventListener('click', function () {
    var name = prompt('迭代名称，如 Sprint 1'); if (!name) return;
    var start = prompt('开始日期 (YYYY-MM-DD)') || '';
    var end = prompt('结束日期 (YYYY-MM-DD)') || '';
    api('/projects/api/' + projectId + '/sprints', { method: 'POST', body: { name: name, start_date: start, end_date: end, status: 'active' } }).then(reloadWorkspace);
  });
  $('pmAddLinkBtn').addEventListener('click', function () {
    var type = $('pmLinkType').value;
    var val = $('pmLinkUrl').value.trim();
    var payload = { link_type: type, title: $('pmLinkTitle').value.trim() };
    if (type === 'url') payload.url = val; else payload.target_id = val;
    api('/projects/api/' + projectId + '/links', { method: 'POST', body: payload }).then(function (r) {
      if (r && r.success) { $('pmLinkTitle').value = ''; $('pmLinkUrl').value = ''; reloadWorkspace(); toast('已绑定关联'); }
      else toast((r && r.error) || '绑定失败');
    });
  });
  $('pmAddMemberBtn').addEventListener('click', function () {
    var u = $('pmMemberName').value.trim(); if (!u) return;
    api('/projects/api/' + projectId + '/members', { method: 'POST', body: { username: u, role: $('pmMemberRole').value } }).then(function (r) {
      if (r && r.success) { $('pmMemberName').value = ''; reloadWorkspace(); toast('已邀请成员'); }
      else toast((r && r.error) || '邀请失败');
    });
  });
  $('pmToggleShareBtn').addEventListener('click', function () {
    var next = !state.bundle.project.share_enabled;
    api('/projects/api/' + projectId + '/share', { method: 'POST', body: { enabled: next } }).then(function (r) {
      if (r && r.success) { reloadWorkspace(); toast(next ? '已开启公开只读进度页' : '已关闭分享'); }
    });
  });

  // DevOps & Runtime Controls
  function appendConsole(line) {
    var con = $('pmConsole');
    con.textContent += (con.textContent === '等待部署或启动运行…' ? '' : '\n') + line;
    if (con.textContent.indexOf('等待部署或启动运行…') === 0) con.textContent = line;
    con.scrollTop = con.scrollHeight;
  }

  function streamDeploy(deployId) {
    if (state.activeEventSource) state.activeEventSource.close();
    $('pmConsole').textContent = '开始连接实时部署日志…';
    var es = new EventSource('/projects/api/' + projectId + '/deployments/' + deployId + '/stream');
    state.activeEventSource = es;
    es.addEventListener('log', function (e) {
      try {
        appendConsole(JSON.parse(e.data).line);
      } catch (err) {
        appendConsole(e.data || '');
      }
    });
    es.addEventListener('done', function (e) {
      try {
        var d = JSON.parse(e.data);
        appendConsole('--- 部署结束: ' + d.status + ' ' + (d.commitSha || '') + ' ---');
      } catch (err) {
        appendConsole('--- 部署结束 ---');
      }
      es.close();
      loadRuntimeAndEnv();
    });
  }

  if ($('pmSaveDeployCfgBtn')) {
    $('pmSaveDeployCfgBtn').addEventListener('click', function () {
      api('/projects/api/' + projectId, {
        method: 'PUT',
        body: { github_url: $('pmGithubUrl').value.trim(), default_branch: $('pmBranch').value.trim(), build_preset: $('pmBuildPreset').value }
      }).then(function (r) {
        if (!r || !r.success) return toast((r && r.error) || '保存失败');
        return api('/projects/api/' + projectId + '/runtime', {
          method: 'PUT',
          body: {
            runtime_type: $('pmRuntimeType').value,
            static_dir: $('pmStaticDir').value.trim(),
            start_command: $('pmStartCmd').value.trim(),
            preview_public: $('pmPreviewPublic').checked,
            auto_start: $('pmAutoStart').checked
          }
        });
      }).then(function (r2) {
        if (r2 && r2.success) { renderRuntimeInfo(r2.data); toast('配置已保存'); }
        else if (r2) toast(r2.error || '运行配置保存失败');
      });
    });
  }

  if ($('pmDeployBtn')) {
    $('pmDeployBtn').addEventListener('click', function () {
      api('/projects/api/' + projectId + '/deploy', {
        method: 'POST',
        body: { target_ref: $('pmBranch').value.trim(), build_preset: $('pmBuildPreset').value, auto_start: $('pmAutoStart').checked }
      }).then(function (r) {
        if (r && r.success && r.data && r.data.deployId) streamDeploy(r.data.deployId);
        else toast((r && r.error) || '触发部署失败');
      });
    });
  }
  ['pmRtStartBtn', 'pmRtRestartBtn', 'pmRtStopBtn'].forEach(function (btnId) {
    var btn = $(btnId);
    if (!btn) return;
    var act = btnId === 'pmRtStartBtn' ? 'start' : (btnId === 'pmRtRestartBtn' ? 'restart' : 'stop');
    btn.addEventListener('click', function () {
      api('/projects/api/' + projectId + '/runtime/' + act, { method: 'POST' }).then(function (r) {
        toast(r && r.success ? ('已执行 ' + act) : ((r && r.error) || '操作失败'));
        loadRuntimeAndEnv();
      });
    });
  });

  if ($('pmAddEnvBtn')) {
    $('pmAddEnvBtn').addEventListener('click', function () {
      api('/projects/api/' + projectId + '/env', {
        method: 'POST',
        body: { env_key: $('pmEnvKey').value, env_value: $('pmEnvVal').value, scope: $('pmEnvScope').value }
      }).then(function (r) {
        if (r && r.success) { $('pmEnvKey').value = ''; $('pmEnvVal').value = ''; loadRuntimeAndEnv(); toast('已加密保存'); }
        else toast((r && r.error) || '保存失败');
      });
    });
  }

  if ($('pmCompleteBtn')) {
    $('pmCompleteBtn').addEventListener('click', function () {
      var btn = $('pmCompleteBtn');
      btn.disabled = true;
      btn.textContent = '提交中…';
      api('/projects/api/' + projectId + '/complete', {
        method: 'POST',
        body: {
          showcase_title: $('pmShowcaseTitle').value.trim(),
          showcase_summary: $('pmShowcaseSummary').value.trim(),
          demo_url: $('pmShowcaseUrl').value.trim()
        }
      }).then(function (r) {
        btn.disabled = false;
        btn.textContent = '🏁 标记完工并提交审批';
        if (r && r.success) {
          toast('已标记完工并提交管理员审批');
          reloadWorkspace();
        } else {
          toast((r && r.error) || '提交失败');
        }
      });
    });
  }

  if ($('pmReopenBtn')) {
    $('pmReopenBtn').addEventListener('click', function () {
      api('/projects/api/' + projectId + '/reopen', { method: 'POST' }).then(function (r) {
        if (r && r.success) {
          toast('已撤回完工状态，项目恢复进行中');
          reloadWorkspace();
        } else {
          toast((r && r.error) || '操作失败');
        }
      });
    });
  }

  if ($('pmDeleteProjectBtn')) {
    $('pmDeleteProjectBtn').addEventListener('click', function () {
      var btn = $('pmDeleteProjectBtn');
      if (!btn.dataset.armed) {
        btn.dataset.armed = '1';
        btn.textContent = '⚠️ 再次点击确认永久删除';
        setTimeout(function () {
          if (btn.dataset.armed) { delete btn.dataset.armed; btn.textContent = '🗑️ 删除此协作项目'; }
        }, 6000);
        return;
      }
      delete btn.dataset.armed;
      btn.disabled = true;
      btn.textContent = '删除中…';
      api('/projects/api/' + projectId, { method: 'DELETE' }).then(function (r) {
        if (r && r.success) {
          toast('协作项目已删除，正在返回列表…');
          setTimeout(function () { location.href = '/projects'; }, 400);
        } else {
          btn.disabled = false;
          btn.textContent = '🗑️ 删除此协作项目';
          toast((r && r.error) || '删除失败');
        }
      });
    });
  }

  if ($('pmWebhookRotateBtn')) {
    $('pmWebhookRotateBtn').addEventListener('click', function () {
      api('/projects/api/' + projectId + '/webhook/rotate', { method: 'POST', body: { enabled: true } }).then(function (r) {
        if (r && r.success) {
          $('pmWebhookInfo').textContent = 'URL: ' + location.origin + r.data.webhook_url + ' ｜ Secret: ' + r.data.secret;
        }
      });
    });
  }

  $('pmLoadCommitsBtn').addEventListener('click', function () {
    api('/projects/api/' + projectId + '/commits').then(function (r) {
      var list = (r && r.data) || [];
      $('pmCommitsList').innerHTML = list.map(function (c) {
        return '<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px dashed var(--border-color);"><span><code>' + esc(c.sha) + '</code> ' + esc(c.message) + '</span>' +
          (state.canDeploy ? '<button type="button" class="btn btn-small" data-rb="' + esc(c.sha) + '">回滚</button>' : '') + '</div>';
      }).join('') || '<span style="color:var(--text-muted);">暂无提交记录（请先拉取部署）</span>';
      $('pmCommitsList').querySelectorAll('[data-rb]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (!confirm('确认回滚至 ' + btn.dataset.rb + ' 并重启？')) return;
          api('/projects/api/' + projectId + '/rollback', { method: 'POST', body: { commit_sha: btn.dataset.rb } })
            .then(function (res) { if (res && res.success) streamDeploy(res.data.deployId); else toast((res && res.error) || '回滚失败'); });
        });
      });
    });
  });

  // AI Drawer
  function syncAiMode() {
    var isCustom = $('pmAiMode').value === 'custom';
    $('pmAiSiteWrap').style.display = isCustom ? 'none' : 'block';
    $('pmAiCustomWrap').style.display = isCustom ? 'block' : 'none';
  }
  $('pmAiMode').addEventListener('change', syncAiMode);
  $('pmAiBtn').addEventListener('click', function () {
    $('pmAiMode').value = state.aiConfig.mode || 'site_model';
    $('pmAiSiteModel').value = state.aiConfig.siteModelId || '';
    $('pmAiBase').value = state.aiConfig.apiBase || '';
    $('pmAiModel').value = state.aiConfig.model || '';
    $('pmAiCfgStatus').textContent = state.aiConfig.hasKey ? '已配置加密 Key' : '';
    syncAiMode();
    $('pmAiDrawerMask').classList.add('is-open');
  });
  $('pmAiClose').addEventListener('click', function () { $('pmAiDrawerMask').classList.remove('is-open'); });
  $('pmAiSaveCfgBtn').addEventListener('click', function () {
    api('/projects/api/' + projectId + '/ai/config', {
      method: 'PUT',
      body: { mode: $('pmAiMode').value, siteModelId: $('pmAiSiteModel').value, apiBase: $('pmAiBase').value, model: $('pmAiModel').value, apiKey: $('pmAiKey').value }
    }).then(function (r) {
      if (r && r.success) { state.aiConfig = r.data; $('pmAiKey').value = ''; $('pmAiCfgStatus').textContent = '已保存'; toast('AI 配置已保存'); }
      else toast((r && r.error) || '保存失败');
    });
  });

  $('pmAiDecomposeBtn').addEventListener('click', function () {
    $('pmAiOutput').textContent = '正在拆解需求…';
    api('/projects/api/' + projectId + '/ai/decompose', { method: 'POST', body: { requirement: $('pmAiReqInput').value } }).then(function (r) {
      if (!r || !r.success) { $('pmAiOutput').textContent = (r && r.error) || '拆解失败'; return; }
      var tasks = r.data.tasks || [];
      $('pmAiOutput').innerHTML = '<div style="margin-bottom:8px;">来源：<b>' + esc(r.data.source) + '</b>，拆解出 ' + tasks.length + ' 项任务：</div>' +
        tasks.map(function (t, i) { return '<div class="pm-comment" style="margin-bottom:6px;"><b>' + (i + 1) + '. [' + esc(t.priority) + ']</b> ' + esc(t.title) + ' (' + esc(t.estimate_hours) + 'h)</div>'; }).join('') +
        '<button type="button" class="btn btn-small btn-primary" id="pmAiImportTasksBtn">一键全部导入看板</button>';
      $('pmAiImportTasksBtn').addEventListener('click', function () {
        Promise.all(tasks.map(function (t) { return api('/projects/api/' + projectId + '/tasks', { method: 'POST', body: t }); }))
          .then(function () { reloadWorkspace(); toast('已导入 ' + tasks.length + ' 个任务'); });
      });
    });
  });
  $('pmAiRisksBtn').addEventListener('click', function () {
    api('/projects/api/' + projectId + '/ai/risks', { method: 'POST' }).then(function (r) {
      if (!r || !r.success) return;
      $('pmAiOutput').innerHTML = '<div><b>健康分：' + esc(r.data.score) + '/100</b> — ' + esc(r.data.summary) + '</div>' +
        (r.data.risks || []).map(function (rk) { return '<div class="pm-comment" style="margin-top:6px;">[' + esc(rk.level) + '] ' + esc(rk.title) + '</div>'; }).join('');
    });
  });
  $('pmAiScheduleBtn').addEventListener('click', function () {
    api('/projects/api/' + projectId + '/ai/schedule', { method: 'POST' }).then(function (r) {
      if (!r || !r.success) return;
      $('pmAiOutput').innerHTML = (r.data.plan || []).map(function (p) {
        return '<div class="pm-comment" style="margin-top:6px;"><b>' + esc(p.issue_key) + '</b> ' + esc(p.title) + ' → ' + esc(p.suggested_start) + ' ~ ' + esc(p.suggested_due) + '</div>';
      }).join('') || '暂无待排期任务';
    });
  });
  $('pmAiReportBtn').addEventListener('click', function () {
    $('pmAiOutput').textContent = '正在生成周报…';
    api('/projects/api/' + projectId + '/ai/weekly-report', { method: 'POST', body: { days: 7 } }).then(function (r) {
      if (!r || !r.success) return;
      var pre = document.createElement('pre');
      pre.className = 'pm-console';
      pre.textContent = r.data.markdown || '';
      $('pmAiOutput').innerHTML = '';
      $('pmAiOutput').appendChild(pre);
    });
  });

  // Command Palette (Ctrl+K) & Quick Create (C)
  function openCmdPalette() {
    $('pmCmdModal').classList.add('is-open');
    $('pmCmdInput').value = '';
    renderCmdList('');
    $('pmCmdInput').focus();
  }
  function renderCmdList(q) {
    q = q.trim().toLowerCase();
    var items = [
      { label: '新建任务', hint: 'C', action: function () { openTaskDrawer(null); } },
      { label: '打开 AI 助手', hint: 'AI', action: function () { $('pmAiBtn').click(); } },
      { label: '切换至看板视图', hint: 'View', action: function () { document.querySelector('[data-view="board"]').click(); } },
      { label: '切换至列表视图', hint: 'View', action: function () { document.querySelector('[data-view="list"]').click(); } },
      { label: '切换至甘特图', hint: 'View', action: function () { document.querySelector('[data-view="gantt"]').click(); } },
      { label: '打开 DevOps 与托管运行', hint: 'Ops', action: function () { document.querySelector('[data-view="devops"]').click(); } }
    ];
    (state.bundle.tasks || []).forEach(function (t) {
      items.push({ label: t.issue_key + ' ' + t.title, hint: t.priority, action: function () { openTaskDrawer(t); } });
    });
    var list = $('pmCmdList');
    list.innerHTML = '';
    items.filter(function (it) { return !q || it.label.toLowerCase().indexOf(q) !== -1; }).slice(0, 14).forEach(function (it) {
      var div = document.createElement('div');
      div.className = 'pm-cmd-item';
      div.innerHTML = '<span>' + esc(it.label) + '</span><span style="color:var(--text-muted);">' + esc(it.hint) + '</span>';
      div.addEventListener('click', function () { $('pmCmdModal').classList.remove('is-open'); it.action(); });
      list.appendChild(div);
    });
  }
  $('pmCmdBtn').addEventListener('click', openCmdPalette);
  $('pmCmdInput').addEventListener('input', function (e) { renderCmdList(e.target.value); });
  $('pmCmdModal').addEventListener('click', function (e) { if (e.target === $('pmCmdModal')) $('pmCmdModal').classList.remove('is-open'); });

  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openCmdPalette(); return; }
    if (e.key === 'Escape') { closeTaskDrawer(); $('pmAiDrawerMask').classList.remove('is-open'); $('pmCmdModal').classList.remove('is-open'); return; }
    var tag = (e.target && e.target.tagName) || '';
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'c' && !/INPUT|TEXTAREA|SELECT/.test(tag)) {
      e.preventDefault();
      openTaskDrawer(null);
    }
  });

  renderAll();
  api('/projects/api/' + projectId + '/runtime').then(function (r) { if (r && r.success) renderRuntimeInfo(r.data); });
})();
