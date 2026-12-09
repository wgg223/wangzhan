/* ============================================
   全站多元化图形验证码通用组件
   支持：扭曲字符 / 滑块拼图 / 图形顺序点选 / 旋转校准 / 视觉算术
   内置行为轨迹采样与自适应轻量 PoW（含非 HTTPS 环境纯 JS SHA-256 兜底）
   ============================================ */
(function () {
  'use strict';

  var TYPE_LABELS = {
    text: '字符验证',
    slider: '滑块拼图',
    click_order: '文字点选',
    rotate: '旋转验证',
    visual_math: '视觉算术'
  };

  // 纯 JS SHA-256 兜底（用于局域网非 HTTPS 环境下 crypto.subtle 不可用时）
  function sha256BytesFallback(str) {
    var bytes = [];
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code < 0x80) bytes.push(code);
      else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      else bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
    var l = bytes.length * 8;
    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) bytes.push(0);
    for (var hi = 0; hi < 4; hi++) bytes.push(0);
    bytes.push((l >>> 24) & 0xff, (l >>> 16) & 0xff, (l >>> 8) & 0xff, l & 0xff);

    var K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var W = new Array(64);
    var rotr = function (v, n) { return (v >>> n) | (v << (32 - n)); };

    for (var offset = 0; offset < bytes.length; offset += 64) {
      for (var t = 0; t < 16; t++) {
        var idx = offset + t * 4;
        W[t] = ((bytes[idx] << 24) | (bytes[idx + 1] << 16) | (bytes[idx + 2] << 8) | bytes[idx + 3]) >>> 0;
      }
      for (t = 16; t < 64; t++) {
        var s0 = rotr(W[t - 15], 7) ^ rotr(W[t - 15], 18) ^ (W[t - 15] >>> 3);
        var s1 = rotr(W[t - 2], 17) ^ rotr(W[t - 2], 19) ^ (W[t - 2] >>> 10);
        W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (t = 0; t < 64; t++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ ((~e) & g);
        var temp1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    var out = new Uint8Array(32);
    for (var j = 0; j < 8; j++) {
      out[j * 4] = (H[j] >>> 24) & 0xff;
      out[j * 4 + 1] = (H[j] >>> 16) & 0xff;
      out[j * 4 + 2] = (H[j] >>> 8) & 0xff;
      out[j * 4 + 3] = H[j] & 0xff;
    }
    return out;
  }

  function hasLeadingZeros(buf, zeroBits) {
    var fullBytes = Math.floor(zeroBits / 8);
    var remBits = zeroBits % 8;
    for (var i = 0; i < fullBytes; i++) {
      if (buf[i] !== 0) return false;
    }
    if (remBits > 0) {
      var mask = (0xff << (8 - remBits)) & 0xff;
      if ((buf[fullBytes] & mask) !== 0) return false;
    }
    return true;
  }

  function solvePowAsync(challengeId, pow) {
    if (!pow || !pow.salt || !pow.difficulty) return Promise.resolve('');
    var prefix = challengeId + ':' + pow.salt + ':';
    var useSubtle = Boolean(window.crypto && window.crypto.subtle && typeof TextEncoder !== 'undefined');
    var encoder = useSubtle ? new TextEncoder() : null;
    var nonce = 0;

    function step() {
      var batch = 0;
      if (!useSubtle) {
        while (batch < 200) {
          var bytes = sha256BytesFallback(prefix + nonce);
          if (hasLeadingZeros(bytes, pow.difficulty)) return Promise.resolve(String(nonce));
          nonce += 1;
          batch += 1;
        }
        return new Promise(function (resolve) { setTimeout(function () { resolve(step()); }, 0); });
      }
      var tasks = [];
      for (var k = 0; k < 64; k++) {
        (function (n) {
          tasks.push(
            window.crypto.subtle.digest('SHA-256', encoder.encode(prefix + n)).then(function (ab) {
              return hasLeadingZeros(new Uint8Array(ab), pow.difficulty) ? String(n) : null;
            })
          );
        })(nonce + k);
      }
      nonce += 64;
      return Promise.all(tasks).then(function (results) {
        for (var i = 0; i < results.length; i++) {
          if (results[i] !== null) return results[i];
        }
        return step();
      });
    }

    return step();
  }

  function create(container, options) {
    var opts = options || {};
    var purpose = opts.purpose || 'rate_limit';
    var scope = opts.scope || 'global';
    var currentChallenge = opts.initialChallenge || null;
    var startTime = Date.now();
    var trail = [];
    var clickTimes = [];
    var verified = false;
    var submitting = false;
    var powPromise = Promise.resolve('');

    var root = document.createElement('div');
    root.className = 'sc-widget';
    container.innerHTML = '';
    container.appendChild(root);

    function getCsrfHeader() {
      var meta = document.querySelector('meta[name="csrf-token"]');
      return meta ? meta.getAttribute('content') : '';
    }

    function setStatus(text, stateClass) {
      var st = root.querySelector('.sc-status-msg');
      if (!st) return;
      st.textContent = text || '';
      var box = st.parentElement;
      box.classList.remove('is-error', 'is-success');
      if (stateClass) box.classList.add(stateClass);
    }

    function loadNewChallenge(preferredType) {
      verified = false;
      setStatus('正在加载验证题目…', '');
      var url = '/security/challenge/new?purpose=' + encodeURIComponent(purpose) +
        '&scope=' + encodeURIComponent(scope);
      if (preferredType) url += '&type=' + encodeURIComponent(preferredType);
      return fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
        .then(function (r) { return r.json(); })
        .then(function (data) {
          if (data && data.challenge) {
            renderChallenge(data.challenge);
          } else {
            setStatus('题目加载失败，请点击刷新', 'is-error');
          }
        })
        .catch(function () {
          setStatus('网络错误，请点击刷新重试', 'is-error');
        });
    }

    function cycleType() {
      if (!currentChallenge || !Array.isArray(currentChallenge.enabledTypes) || currentChallenge.enabledTypes.length < 2) {
        return loadNewChallenge();
      }
      var list = currentChallenge.enabledTypes;
      var idx = list.indexOf(currentChallenge.type);
      var nextType = list[(idx + 1) % list.length];
      return loadNewChallenge(nextType);
    }

    function submitVerify(answer, extraBehavior) {
      if (submitting || verified || !currentChallenge) return Promise.resolve({ ok: false });
      submitting = true;
      setStatus('安全校验中…', '');
      var behavior = Object.assign({
        durationMs: Math.max(1, Date.now() - startTime),
        trail: trail.slice(-45),
        clicks: clickTimes.slice()
      }, extraBehavior || {});

      return powPromise.then(function (powNonce) {
        var headers = {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        };
        var csrf = getCsrfHeader();
        if (csrf) headers['X-CSRF-Token'] = csrf;

        return fetch('/security/challenge/verify', {
          method: 'POST',
          headers: headers,
          credentials: 'same-origin',
          body: JSON.stringify({
            challengeId: currentChallenge.id,
            purpose: purpose,
            scope: scope,
            answer: answer,
            behavior: behavior,
            powNonce: powNonce,
            returnTo: opts.returnTo || ''
          })
        });
      })
        .then(function (r) { return r.json(); })
        .then(function (data) {
          submitting = false;
          if (data && data.ok) {
            verified = true;
            setStatus('✓ 安全验证已通过', 'is-success');
            if (typeof opts.onVerified === 'function') {
              opts.onVerified(data);
            }
            return data;
          }
          var errMsg = (data && data.error) || '验证未通过，请重试';
          setStatus(errMsg, 'is-error');
          if (typeof opts.onError === 'function') opts.onError(errMsg);
          if (data && data.nextChallenge) {
            setTimeout(function () { renderChallenge(data.nextChallenge); }, 420);
          }
          return data;
        })
        .catch(function () {
          submitting = false;
          setStatus('网络异常，请重试', 'is-error');
          return { ok: false };
        });
    }

    function renderChallenge(ch) {
      currentChallenge = ch;
      startTime = Date.now();
      trail = [];
      clickTimes = [];
      verified = false;
      powPromise = solvePowAsync(ch.id, ch.pow);

      var canSwitch = Array.isArray(ch.enabledTypes) && ch.enabledTypes.length > 1;
      var typeBadge = TYPE_LABELS[ch.type] || '安全验证';

      root.innerHTML =
        '<div class="sc-header">' +
          '<div class="sc-prompt">' + (window.escapeHtml ? window.escapeHtml(ch.prompt || '请完成安全验证') : (ch.prompt || '请完成安全验证')) + '</div>' +
          '<div class="sc-actions">' +
            (canSwitch ? '<button type="button" class="sc-icon-btn sc-switch-btn" title="切换验证方式">换一类</button>' : '') +
            '<button type="button" class="sc-icon-btn sc-refresh-btn" title="刷新题目">↻</button>' +
          '</div>' +
        '</div>' +
        '<div class="sc-stage"></div>' +
        '<div class="sc-status">' +
          '<span class="sc-status-msg">' + (ch.pow ? '正在进行安全环境校验…' : '当前模式：' + typeBadge) + '</span>' +
          '<span class="sc-type-tag">' + typeBadge + '</span>' +
        '</div>';

      if (ch.pow) {
        powPromise.then(function () {
          if (!verified) setStatus('当前模式：' + typeBadge, '');
        });
      }

      root.querySelector('.sc-refresh-btn').addEventListener('click', function () {
        loadNewChallenge(ch.type);
      });
      var swBtn = root.querySelector('.sc-switch-btn');
      if (swBtn) swBtn.addEventListener('click', cycleType);

      var stage = root.querySelector('.sc-stage');

      if (ch.type === 'text' || ch.type === 'visual_math') {
        var box = document.createElement('div');
        box.className = 'sc-svg-box';
        box.innerHTML = ch.svg || '';
        box.style.cursor = 'pointer';
        box.title = '点击图片刷新';
        box.addEventListener('click', function () { loadNewChallenge(ch.type); });
        stage.appendChild(box);

        var row = document.createElement('div');
        row.className = 'sc-input-row';
        var input = document.createElement('input');
        input.type = 'text';
        input.className = 'sc-input';
        input.autocomplete = 'off';
        input.maxLength = 10;
        input.placeholder = ch.type === 'visual_math' ? '请输入计算/计数结果' : '请输入图中字符';
        row.appendChild(input);

        if (opts.showSubmitButton !== false) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'sc-submit-btn';
          btn.textContent = '验证';
          btn.addEventListener('click', function () {
            if (!input.value.trim()) {
              setStatus('请输入验证码内容', 'is-error');
              input.focus();
              return;
            }
            submitVerify({ text: input.value.trim() });
          });
          row.appendChild(btn);
        }

        input.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' && opts.submitOnEnter !== false) {
            ev.preventDefault();
            if (input.value.trim()) submitVerify({ text: input.value.trim() });
          }
        });
        stage.appendChild(row);
      } else if (ch.type === 'slider') {
        var canvas = document.createElement('div');
        canvas.className = 'sc-slider-canvas';
        var bg = document.createElement('div');
        bg.className = 'sc-slider-bg';
        bg.innerHTML = ch.bgSvg || '';
        canvas.appendChild(bg);

        var piece = document.createElement('div');
        piece.className = 'sc-slider-piece';
        piece.style.top = ((ch.y / (ch.height || 150)) * 100) + '%';
        piece.style.width = (((ch.pieceSize + (ch.pad || 10) * 2) / (ch.width || 300)) * 100) + '%';
        piece.innerHTML = ch.pieceSvg || '';
        canvas.appendChild(piece);
        stage.appendChild(canvas);

        var track = document.createElement('div');
        track.className = 'sc-slider-track';
        track.innerHTML = '<div class="sc-slider-fill"></div><span class="sc-slider-tip">向右拖动滑块完成拼图</span>';
        var thumb = document.createElement('button');
        thumb.type = 'button';
        thumb.className = 'sc-slider-thumb';
        thumb.setAttribute('aria-label', '拖动滑块完成拼图验证');
        thumb.textContent = '➔';
        track.appendChild(thumb);
        stage.appendChild(track);

        var fillEl = track.querySelector('.sc-slider-fill');
        var dragging = false;
        var startX = 0;
        var currentLogicalX = 0;
        var rafPending = false;
        var pendingPx = 0;
        var maxCanvasMove = (ch.width || 300) - (ch.pieceSize + (ch.pad || 10) * 2);

        var applyVisual = function (thumbPx) {
          var maxThumb = Math.max(1, track.clientWidth - thumb.offsetWidth - 4);
          var clamped = Math.max(0, Math.min(maxThumb, thumbPx));
          var ratio = clamped / maxThumb;
          currentLogicalX = ratio * maxCanvasMove;
          var piecePx = (currentLogicalX / (ch.width || 300)) * canvas.clientWidth;
          thumb.style.transform = 'translate3d(' + clamped + 'px, 0, 0)';
          piece.style.transform = 'translate3d(' + piecePx + 'px, 0, 0)';
          fillEl.style.transform = 'scaleX(' + Math.max(0.02, ratio) + ')';
        };

        thumb.addEventListener('pointerdown', function (ev) {
          if (verified || submitting) return;
          dragging = true;
          startX = ev.clientX;
          trail = [[0, 0, Date.now()]];
          thumb.classList.remove('is-snapping');
          if (thumb.setPointerCapture) thumb.setPointerCapture(ev.pointerId);
          ev.preventDefault();
        });

        thumb.addEventListener('pointermove', function (ev) {
          if (!dragging) return;
          pendingPx = ev.clientX - startX;
          if (trail.length < 60) trail.push([Math.round(pendingPx), Math.round(ev.clientY), Date.now()]);
          if (!rafPending) {
            rafPending = true;
            window.requestAnimationFrame(function () {
              rafPending = false;
              applyVisual(pendingPx);
            });
          }
        });

        var endDrag = function () {
          if (!dragging) return;
          dragging = false;
          submitVerify({ x: Math.round(currentLogicalX) }).then(function (res) {
            if (!res || !res.ok) {
              thumb.classList.add('is-snapping');
              applyVisual(0);
            }
          });
        };

        thumb.addEventListener('pointerup', endDrag);
        thumb.addEventListener('pointercancel', endDrag);
        thumb.addEventListener('keydown', function (ev) {
          var maxThumb = Math.max(1, track.clientWidth - thumb.offsetWidth - 4);
          var curThumb = (currentLogicalX / Math.max(1, maxCanvasMove)) * maxThumb;
          if (ev.key === 'ArrowRight') {
            ev.preventDefault();
            applyVisual(curThumb + 8);
          } else if (ev.key === 'ArrowLeft') {
            ev.preventDefault();
            applyVisual(curThumb - 8);
          } else if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            submitVerify({ x: Math.round(currentLogicalX) }, { keyboard: true });
          }
        });
      } else if (ch.type === 'click_order') {
        var clickCanvas = document.createElement('div');
        clickCanvas.className = 'sc-click-canvas';
        clickCanvas.innerHTML = ch.svg || '';
        stage.appendChild(clickCanvas);

        var pickedPoints = [];
        clickTimes = [];
        clickCanvas.addEventListener('click', function (ev) {
          if (verified || submitting) return;
          var rect = clickCanvas.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          var scaleX = (ch.width || 300) / rect.width;
          var scaleY = (ch.height || 160) / rect.height;
          var lx = Math.round((ev.clientX - rect.left) * scaleX);
          var ly = Math.round((ev.clientY - rect.top) * scaleY);
          pickedPoints.push({ x: lx, y: ly });
          clickTimes.push(Date.now());

          var dot = document.createElement('span');
          dot.className = 'sc-click-dot';
          dot.textContent = String(pickedPoints.length);
          dot.style.left = (((ev.clientX - rect.left) / rect.width) * 100) + '%';
          dot.style.top = (((ev.clientY - rect.top) / rect.height) * 100) + '%';
          clickCanvas.appendChild(dot);

          var needed = Array.isArray(ch.targets) ? ch.targets.length : 3;
          if (pickedPoints.length >= needed) {
            var toSubmit = pickedPoints.slice(0, needed);
            submitVerify({ points: toSubmit }).then(function (res) {
              if (!res || !res.ok) {
                pickedPoints = [];
                clickTimes = [];
                clickCanvas.querySelectorAll('.sc-click-dot').forEach(function (d) { d.remove(); });
              }
            });
          }
        });
      } else if (ch.type === 'rotate') {
        var rBox = document.createElement('div');
        rBox.className = 'sc-rotate-box';
        var rInner = document.createElement('div');
        rInner.className = 'sc-rotate-inner';
        rInner.innerHTML = ch.svg || '';
        var baseAngle = ch.initialAngle || 0;
        rInner.style.transform = 'rotate(' + baseAngle + 'deg)';
        rBox.appendChild(rInner);
        stage.appendChild(rBox);

        var rTrack = document.createElement('div');
        rTrack.className = 'sc-slider-track';
        rTrack.innerHTML = '<div class="sc-slider-fill"></div><span class="sc-slider-tip">拖动旋转至正向朝上</span>';
        var rThumb = document.createElement('button');
        rThumb.type = 'button';
        rThumb.className = 'sc-slider-thumb';
        rThumb.setAttribute('aria-label', '拖动旋转图片至正向朝上');
        rThumb.textContent = '↻';
        rTrack.appendChild(rThumb);
        stage.appendChild(rTrack);

        var rFill = rTrack.querySelector('.sc-slider-fill');
        var rDragging = false;
        var rStartX = 0;
        var rDelta = 0;
        var rPending = 0;
        var rRaf = false;

        var applyRotate = function (thumbPx) {
          var maxThumb = Math.max(1, rTrack.clientWidth - rThumb.offsetWidth - 4);
          var clamped = Math.max(0, Math.min(maxThumb, thumbPx));
          var ratio = clamped / maxThumb;
          rDelta = Math.round(ratio * 360);
          rThumb.style.transform = 'translate3d(' + clamped + 'px, 0, 0)';
          rInner.style.transform = 'rotate(' + (baseAngle + rDelta) + 'deg)';
          rFill.style.transform = 'scaleX(' + Math.max(0.02, ratio) + ')';
        };

        rThumb.addEventListener('pointerdown', function (ev) {
          if (verified || submitting) return;
          rDragging = true;
          rStartX = ev.clientX;
          trail = [[0, 0, Date.now()]];
          rThumb.classList.remove('is-snapping');
          if (rThumb.setPointerCapture) rThumb.setPointerCapture(ev.pointerId);
          ev.preventDefault();
        });

        rThumb.addEventListener('pointermove', function (ev) {
          if (!rDragging) return;
          rPending = ev.clientX - rStartX;
          if (trail.length < 60) trail.push([Math.round(rPending), Math.round(ev.clientY), Date.now()]);
          if (!rRaf) {
            rRaf = true;
            window.requestAnimationFrame(function () {
              rRaf = false;
              applyRotate(rPending);
            });
          }
        });

        var endRotate = function () {
          if (!rDragging) return;
          rDragging = false;
          submitVerify({ angle: rDelta }).then(function (res) {
            if (!res || !res.ok) {
              rThumb.classList.add('is-snapping');
              applyRotate(0);
            }
          });
        };

        rThumb.addEventListener('pointerup', endRotate);
        rThumb.addEventListener('pointercancel', endRotate);
        rThumb.addEventListener('keydown', function (ev) {
          var maxThumb = Math.max(1, rTrack.clientWidth - rThumb.offsetWidth - 4);
          var curThumb = (rDelta / 360) * maxThumb;
          if (ev.key === 'ArrowRight') {
            ev.preventDefault();
            applyRotate(curThumb + 8);
          } else if (ev.key === 'ArrowLeft') {
            ev.preventDefault();
            applyRotate(curThumb - 8);
          } else if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            submitVerify({ angle: rDelta }, { keyboard: true });
          }
        });
      }
    }

    if (currentChallenge) {
      renderChallenge(currentChallenge);
    } else if (opts.autoLoad !== false) {
      loadNewChallenge(opts.preferredType);
    }

    return {
      refresh: loadNewChallenge,
      cycleType: cycleType,
      isVerified: function () { return verified; },
      submitPendingInput: function () {
        var inp = root.querySelector('.sc-input');
        if (inp && inp.value.trim()) {
          return submitVerify({ text: inp.value.trim() });
        }
        return Promise.resolve({ ok: false, error: '请先完成安全验证' });
      },
      getType: function () { return currentChallenge ? currentChallenge.type : ''; }
    };
  }

  window.SiteCaptchaWidget = {
    create: create,
    TYPE_LABELS: TYPE_LABELS
  };
})();
