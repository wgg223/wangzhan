/**
 * 在线 Office（文档 / 演示文稿 / 表格）编辑器公共基础库
 * 挂载于 window.OfficeCommon，消除 3 个编辑器间的重复工具、模态框、Toast、轮询与协作条逻辑。
 */
(function (global) {
  'use strict';

  var AVATAR_COLORS = ['#6366f1', '#059669', '#d97706', '#dc2626', '#0891b2', '#7c3aed', '#db2777', '#4d7c0f'];
  var PERM_NAMES = { view: '查看', comment: '评论', edit: '编辑', download: '下载', copy: '创建副本' };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function fmtTime(v) {
    if (!v) return '';
    var d = new Date(String(v).replace(' ', 'T'));
    if (isNaN(d.getTime())) return String(v);
    return (d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function hashColor(str) {
    var h = 0;
    var s = String(str || '');
    for (var i = 0; i < s.length; i++) h = ((h * 31) + s.charCodeAt(i)) | 0;
    return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length];
  }

  function debounce(fn, ms) {
    var t = null;
    return function () {
      if (t) clearTimeout(t);
      var args = arguments;
      var self = this;
      t = setTimeout(function () {
        t = null;
        fn.apply(self, args);
      }, ms);
    };
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text)
        .then(function () { return true; }, function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }

  function createCsrfFetch(cfg) {
    var config = cfg || {};
    return function csrfFetch(url, options) {
      var opt = options || {};
      var headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': config.csrf || '' };
      if (opt.headers) {
        Object.keys(opt.headers).forEach(function (k) { headers[k] = opt.headers[k]; });
      }
      opt.headers = headers;
      opt.credentials = 'same-origin';
      return fetch(url, opt).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (json) {
          if (!res.ok) {
            var err = new Error((json && json.error) || ('请求失败（' + res.status + '）'));
            err.status = res.status;
            err.data = json || {};
            throw err;
          }
          return json;
        });
      });
    };
  }

  function showToast(msg, type, ms) {
    var root = $('ssToastRoot');
    if (!root) return;
    var t = document.createElement('div');
    t.className = 'ss-toast' + (type ? ' ss-toast-' + type : '');
    t.textContent = String(msg || '');
    root.appendChild(t);
    setTimeout(function () {
      t.classList.add('hiding');
      setTimeout(function () {
        if (t.parentNode) t.parentNode.removeChild(t);
      }, 300);
    }, ms || 3200);
  }

  function openModal(opts) {
    var backdrop = document.createElement('div');
    backdrop.className = 'ss-modal-backdrop';
    var modal = document.createElement('div');
    modal.className = 'ss-modal' + (opts.large ? ' ss-modal-lg' : '');

    var head = document.createElement('div');
    head.className = 'ss-modal-head';
    head.innerHTML = '<h3>' + escapeHtml(opts.title || '') + '</h3>';
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ss-modal-close';
    closeBtn.innerHTML = '&times;';
    head.appendChild(closeBtn);

    var body = document.createElement('div');
    body.className = 'ss-modal-body';
    if (typeof opts.body === 'string') body.innerHTML = opts.body;
    else if (opts.body) body.appendChild(opts.body);

    modal.appendChild(head);
    modal.appendChild(body);

    var actions = document.createElement('div');
    actions.className = 'ss-modal-actions';
    (opts.actions || []).forEach(function (a) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'ss-btn' + (a.className ? ' ' + a.className : '');
      b.textContent = a.label;
      b.addEventListener('click', function () {
        var keep = a.onClick && a.onClick(ctx) === false;
        if (!keep && !a.keep) ctx.close();
      });
      actions.appendChild(b);
    });
    if ((opts.actions || []).length) modal.appendChild(actions);

    backdrop.appendChild(modal);
    $('ssModalRoot').appendChild(backdrop);

    var closed = false;
    var ctx = {
      root: modal,
      body: body,
      close: function () {
        if (closed) return;
        closed = true;
        if (opts.onClose) opts.onClose();
        if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
      }
    };
    closeBtn.addEventListener('click', ctx.close);
    backdrop.addEventListener('mousedown', function (e) {
      if (e.target === backdrop) ctx.close();
    });
    return ctx;
  }

  function setLoading(visible, text) {
    var mask = $('ssLoadingMask');
    if (!mask) return;
    mask.hidden = !visible;
    if (visible && text) {
      var p = mask.querySelector('p');
      if (p) p.textContent = text;
    }
  }

  function setSaveStatus(cls, text) {
    var el = $('ssSaveStatus');
    if (!el) return;
    el.className = 'ss-save-status' + (cls ? ' ' + cls : '');
    el.textContent = text;
  }

  function renderPresenceBar(users, options) {
    var bar = $('ssPresenceBar');
    if (!bar) return;
    bar.innerHTML = '';
    if (!Array.isArray(users) || users.length === 0) return;

    var opt = options || {};
    var defaultName = opt.defaultName || '';
    var showMore = opt.showMore !== false;
    var formatTitle = opt.formatTitle || function (u) {
      var mode = u.mode === 'edit' ? '编辑中' : u.mode === 'cursor' ? '查看中' : '在线';
      return (u.username || '') + ' · ' + mode;
    };

    users.slice(0, 8).forEach(function (u) {
      var name = u.username || defaultName;
      var el = document.createElement('span');
      el.className = 'ss-presence-avatar';
      el.style.background = hashColor(name);
      el.textContent = (name || '?').charAt(0).toUpperCase();
      el.title = formatTitle(u);
      bar.appendChild(el);
    });
    if (showMore && users.length > 8) {
      var more = document.createElement('span');
      more.className = 'ss-presence-avatar';
      more.style.background = '#94a3b8';
      more.textContent = '+' + (users.length - 8);
      if (opt.moreTitle !== false) {
        more.title = '还有 ' + (users.length - 8) + ' 人在线';
      }
      bar.appendChild(more);
    }
  }

  function createPollingController(opts) {
    var pollTimer = null;
    var presenceTimer = null;
    var beatTimer = null;

    function start() {
      stop();
      pollTimer = setInterval(opts.pollChanges, opts.changesMs || 4000);
      presenceTimer = setInterval(opts.pollPresence, opts.presenceMs || 4000);
      beatTimer = setInterval(opts.beatPresence, opts.beatMs || 8000);
      opts.pollChanges();
      opts.pollPresence();
      opts.beatPresence();
    }

    function stop() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; }
      if (beatTimer) { clearInterval(beatTimer); beatTimer = null; }
    }

    return { start: start, stop: stop };
  }

  function renderShareModalContent(modal, d, opts) {
    var bodyHtml;
    if (d.shared && d.token) {
      var link = location.origin + (d.url || '/share/' + d.token);
      var embedUrl = location.origin + (d.embedUrl || ('/share/' + d.token + '/embed'));
      var embedCode = '<iframe src="' + embedUrl + '" width="100%" height="' + (opts.embedHeight || 640)
        + '" frameborder="0" style="border:1px solid #e0e4ea;border-radius:12px;" loading="lazy" allowfullscreen></iframe>';
      bodyHtml = (d.status !== 1 ? '<p class="ss-inline-error">分享当前处于停用状态。</p>' : '')
        + '<div class="ss-share-stats"><b>浏览 ' + (d.viewCount || 0) + '</b>'
        + (d.createdAt ? '<span>创建于 ' + escapeHtml(fmtTime(d.createdAt)) + '</span>' : '') + '</div>'
        + '<div class="ss-field"><label>分享链接</label>'
        + '<div class="ss-share-link-row">'
        + '<input type="text" class="ss-input" readonly value="' + escapeHtml(link) + '" id="shareLinkInput">'
        + '<button type="button" class="ss-btn" id="btnCopyShare">复制</button>'
        + '<button type="button" class="ss-btn" id="btnOpenShare">打开</button>'
        + '</div></div>'
        + '<div class="ss-field"><label>嵌入代码（iframe）</label>'
        + '<textarea class="ss-input" rows="2" readonly id="shareEmbedCode">' + escapeHtml(embedCode) + '</textarea></div>'
        + '<p class="ss-hint">' + escapeHtml(opts.enabledHint || '获得链接的人无需登录即可在线只读查看。') + '</p>'
        + '<button type="button" class="ss-btn ss-btn-danger" id="btnCancelShare">停止分享</button>';
    } else {
      bodyHtml = '<p class="ss-hint">' + escapeHtml(opts.disabledHint || '尚未开启分享，开启后所有获得链接的人可在线查看。') + '</p>'
        + '<button type="button" class="ss-btn ss-btn-primary" id="btnEnableShare">开启分享</button>';
    }
    modal.body.innerHTML = bodyHtml;

    if (d.shared && d.token) {
      var link2 = modal.body.querySelector('#shareLinkInput').value;
      modal.body.querySelector('#btnCopyShare').addEventListener('click', function () {
        copyText(link2).then(function (ok) {
          showToast(ok ? '链接已复制' : '复制失败，请手动选择复制', ok ? 'success' : 'error');
        });
      });
      modal.body.querySelector('#btnOpenShare').addEventListener('click', function () {
        window.open(link2, '_blank', 'noopener');
      });
      modal.body.querySelector('#btnCancelShare').addEventListener('click', function () {
        opts.csrfFetch(opts.apiShare, { method: 'DELETE' })
          .then(function () {
            showToast('分享已停止', 'success');
            renderShareModalContent(modal, { shared: false }, opts);
          })
          .catch(function (err) { showToast(err.message || '操作失败', 'error'); });
      });
    } else {
      var enableBtn = modal.body.querySelector('#btnEnableShare');
      enableBtn.addEventListener('click', function () {
        enableBtn.disabled = true;
        opts.csrfFetch(opts.apiShare, { method: 'POST', body: JSON.stringify({}) })
          .then(function (json) {
            showToast('分享已开启', 'success');
            renderShareModalContent(modal, json.data || { shared: false }, opts);
          })
          .catch(function (err) {
            enableBtn.disabled = false;
            showToast(err.message || '操作失败', 'error');
          });
      });
    }
  }

  function openShareDialog(opts) {
    var modal = openModal({ title: opts.title, body: '<div class="ss-inline-loading">加载分享状态…</div>' });
    opts.csrfFetch(opts.apiShare)
      .then(function (json) { renderShareModalContent(modal, json.data || {}, opts); })
      .catch(function (err) {
        modal.body.innerHTML = '<p class="ss-inline-error">' + escapeHtml(err.message || '加载分享状态失败') + '</p>';
      });
  }

  function openApplyPermDialog(opts) {
    var bodyHtml = '<p class="ss-hint">' + escapeHtml(opts.hint || '您目前没有编辑权限') + '</p>'
      + '<div class="ss-field"><label>' + escapeHtml(opts.typeLabel || '申请类型') + '</label><select id="applyPermType">';
    Object.keys(PERM_NAMES).forEach(function (k) {
      bodyHtml += '<option value="' + k + '">' + PERM_NAMES[k] + '</option>';
    });
    bodyHtml += '</select></div>'
      + '<div class="ss-field"><label>' + escapeHtml(opts.reasonLabel || '理由') + '</label>'
      + '<textarea id="applyReason" rows="3" maxlength="500"></textarea></div>';
    openModal({
      title: '🔓 申请权限',
      body: bodyHtml,
      actions: [
        { label: '取消', className: '' },
        {
          label: opts.submitLabel || '提交',
          className: 'ss-btn-primary',
          onClick: function (ctx) {
            var permType = ctx.body.querySelector('#applyPermType').value;
            var reason = ctx.body.querySelector('#applyReason').value.trim();
            opts.csrfFetch(opts.apiApply, {
              method: 'POST',
              body: JSON.stringify({ perm_type: permType, reason: reason })
            })
              .then(function () {
                ctx.close();
                showToast(opts.successMsg || '申请已提交', 'success');
              })
              .catch(function (err) { showToast(err.message || '申请失败', 'error'); });
            return false;
          }
        }
      ]
    });
  }

  global.OfficeCommon = {
    AVATAR_COLORS: AVATAR_COLORS,
    PERM_NAMES: PERM_NAMES,
    $: $,
    escapeHtml: escapeHtml,
    pad2: pad2,
    fmtTime: fmtTime,
    hashColor: hashColor,
    debounce: debounce,
    legacyCopy: legacyCopy,
    copyText: copyText,
    createCsrfFetch: createCsrfFetch,
    showToast: showToast,
    openModal: openModal,
    setLoading: setLoading,
    setSaveStatus: setSaveStatus,
    renderPresenceBar: renderPresenceBar,
    createPollingController: createPollingController,
    openShareDialog: openShareDialog,
    openApplyPermDialog: openApplyPermDialog
  };
})(window);
