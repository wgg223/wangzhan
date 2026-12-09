/* ============================================
   全站限流无感安全验证拦截器
   职责：
     1. 拦截 fetch / XMLHttpRequest 收到的 X-RateLimit-Challenge (429)；
     2. 自动合并并发请求队列，仅弹出 1 个流畅的安全验证弹窗；
     3. 验证通过后关闭弹窗并自动重放被拦截请求（携带通行证/一次性验证码凭证）；
     4. 为带有 data-require-captcha 的原生表单提供提交前顺滑弹窗校验。
   ============================================ */
(function () {
  'use strict';

  if (window.__siteSecurityChallengeInstalled) return;
  window.__siteSecurityChallengeInstalled = true;

  var activeModalPromise = null;

  function openSecurityChallengeModal(options) {
    var opts = options || {};
    if (activeModalPromise && !opts.forceNew) {
      return activeModalPromise;
    }

    activeModalPromise = new Promise(function (resolve, reject) {
      var overlay = document.createElement('div');
      overlay.className = 'sc-modal-overlay';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-label', '安全验证');

      var dialog = document.createElement('div');
      dialog.className = 'sc-modal-dialog';
      dialog.innerHTML =
        '<div class="sc-modal-head">' +
          '<h3>🛡️ 安全验证</h3>' +
          '<button type="button" class="sc-modal-close" aria-label="关闭">&times;</button>' +
        '</div>' +
        '<div class="sc-modal-body">' +
          '<p class="sc-modal-desc"></p>' +
          '<div class="sc-modal-slot"></div>' +
        '</div>';

      var descEl = dialog.querySelector('.sc-modal-desc');
      descEl.textContent = opts.message || '检测到当前请求较为频繁，完成下方安全验证后将自动继续您的操作：';
      overlay.appendChild(dialog);
      document.body.appendChild(overlay);

      window.requestAnimationFrame(function () {
        overlay.classList.add('is-open');
      });

      var closed = false;
      function closeWith(ok, result) {
        if (closed) return;
        closed = true;
        overlay.classList.remove('is-open');
        setTimeout(function () {
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        }, 240);
        activeModalPromise = null;
        if (ok) resolve(result);
        else reject(new Error('用户取消了安全验证'));
      }

      dialog.querySelector('.sc-modal-close').addEventListener('click', function () {
        closeWith(false);
      });

      var onKeyDown = function (ev) {
        if (ev.key === 'Escape') {
          document.removeEventListener('keydown', onKeyDown);
          closeWith(false);
        }
      };
      document.addEventListener('keydown', onKeyDown);

      var slot = dialog.querySelector('.sc-modal-slot');
      if (window.SiteCaptchaWidget) {
        window.SiteCaptchaWidget.create(slot, {
          purpose: opts.purpose || 'rate_limit',
          scope: opts.scope || 'global',
          initialChallenge: opts.challenge || null,
          autoLoad: !opts.challenge,
          onVerified: function (res) {
            document.removeEventListener('keydown', onKeyDown);
            setTimeout(function () {
              closeWith(true, res);
            }, 320);
          }
        });
      } else {
        closeWith(false);
      }
    });

    return activeModalPromise;
  }

  window.openSecurityChallengeModal = openSecurityChallengeModal;

  // 1. 包装 window.fetch：遇到限流挑战自动弹窗并在通过后无缝重放
  if (typeof window.fetch === 'function') {
    var nativeFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      var reqUrl = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      // 跳过验证接口本身，避免递归拦截
      if (reqUrl.indexOf('/security/challenge/') !== -1) {
        return nativeFetch(input, init);
      }

      var retryOpts = init ? Object.assign({}, init) : {};
      var canRetry = typeof input === 'string' || !(input instanceof Request);

      return nativeFetch(input, init).then(function (response) {
        if (response.status !== 429) return response;
        var hasChallengeHeader = response.headers.get('X-RateLimit-Challenge') === '1';
        if (!hasChallengeHeader) return response;

        return response.clone().json().catch(function () { return null; }).then(function (payload) {
          if (!payload || !payload.captchaRequired) return response;
          var purpose = (payload.challenge && payload.challenge.purpose) || 'rate_limit';
          return openSecurityChallengeModal({
            purpose: purpose,
            scope: payload.scope || 'global',
            message: payload.error,
            challenge: payload.challenge || null
          }).then(function (verifyResult) {
            if (!canRetry) return response;
            if (verifyResult && verifyResult.captchaToken) {
              var hdrs = new Headers(retryOpts.headers || {});
              hdrs.set('X-Captcha-Token', verifyResult.captchaToken);
              retryOpts.headers = hdrs;
            }
            if (verifyResult && verifyResult.passToken) {
              var passHdrs = new Headers(retryOpts.headers || {});
              passHdrs.set('X-RateLimit-Pass', verifyResult.passToken);
              retryOpts.headers = passHdrs;
            }
            return nativeFetch(input, retryOpts);
          }).catch(function () {
            return response;
          });
        });
      });
    };
  }

  // 2. 包装 XMLHttpRequest：兼容使用 XHR 的上传或旧脚本
  if (typeof window.XMLHttpRequest === 'function') {
    var OrigOpen = window.XMLHttpRequest.prototype.open;
    var OrigSend = window.XMLHttpRequest.prototype.send;
    var OrigSetHeader = window.XMLHttpRequest.prototype.setRequestHeader;

    window.XMLHttpRequest.prototype.open = function (method, url) {
      this.__scMeta = { method: method, url: url, headers: {}, retried: false };
      return OrigOpen.apply(this, arguments);
    };

    window.XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
      if (this.__scMeta) this.__scMeta.headers[k] = v;
      return OrigSetHeader.apply(this, arguments);
    };

    window.XMLHttpRequest.prototype.send = function (body) {
      var xhr = this;
      var meta = xhr.__scMeta;
      if (!meta || String(meta.url || '').indexOf('/security/challenge/') !== -1) {
        return OrigSend.apply(xhr, arguments);
      }

      var origOnReady = xhr.onreadystatechange;
      var origOnLoad = xhr.onload;
      var handled = false;

      var interceptIfNeeded = function () {
        if (handled || meta.retried || xhr.readyState !== 4 || xhr.status !== 429) return false;
        var h = '';
        try { h = xhr.getResponseHeader('X-RateLimit-Challenge') || ''; } catch (e) { h = ''; }
        if (h !== '1') return false;

        var payload = null;
        try { payload = JSON.parse(xhr.responseText); } catch (e) { payload = null; }
        if (!payload || !payload.captchaRequired) return false;

        handled = true;
        meta.retried = true;
        openSecurityChallengeModal({
          purpose: (payload.challenge && payload.challenge.purpose) || 'rate_limit',
          scope: payload.scope || 'global',
          message: payload.error,
          challenge: payload.challenge || null
        }).then(function (verifyResult) {
          OrigOpen.call(xhr, meta.method, meta.url, true);
          Object.keys(meta.headers).forEach(function (k) {
            OrigSetHeader.call(xhr, k, meta.headers[k]);
          });
          if (verifyResult && verifyResult.captchaToken) {
            OrigSetHeader.call(xhr, 'X-Captcha-Token', verifyResult.captchaToken);
          }
          if (verifyResult && verifyResult.passToken) {
            OrigSetHeader.call(xhr, 'X-RateLimit-Pass', verifyResult.passToken);
          }
          OrigSend.call(xhr, body);
        }).catch(function () {
          if (typeof origOnReady === 'function') origOnReady.call(xhr);
          if (typeof origOnLoad === 'function') origOnLoad.call(xhr);
        });
        return true;
      };

      xhr.onreadystatechange = function () {
        if (interceptIfNeeded()) return;
        if (typeof origOnReady === 'function') origOnReady.apply(xhr, arguments);
      };
      xhr.onload = function () {
        if (interceptIfNeeded()) return;
        if (typeof origOnLoad === 'function') origOnLoad.apply(xhr, arguments);
      };

      return OrigSend.apply(xhr, arguments);
    };
  }

  // 3. 原生表单（如文章评论）按需弹窗验证
  document.addEventListener('submit', function (ev) {
    var form = ev.target;
    if (!form || !form.getAttribute) return;
    var reqPurpose = form.getAttribute('data-require-captcha');
    if (!reqPurpose) return;

    var tokenInput = form.querySelector('input[name="captcha_token"]');
    if (tokenInput && tokenInput.value) return;

    ev.preventDefault();
    openSecurityChallengeModal({
      purpose: reqPurpose,
      scope: reqPurpose,
      message: '请先完成图形安全验证后再提交'
    }).then(function (res) {
      if (!res || !res.captchaToken) return;
      if (!tokenInput) {
        tokenInput = document.createElement('input');
        tokenInput.type = 'hidden';
        tokenInput.name = 'captcha_token';
        form.appendChild(tokenInput);
      }
      tokenInput.value = res.captchaToken;
      form.submit();
    }).catch(function () {});
  });
})();
