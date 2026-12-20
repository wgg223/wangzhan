/* global katex, mermaid */
/**
 * AI 聊天高级渲染与 Artifact 实时预览引擎（window.AiChatRenderer）
 * 能力：
 *  - 实时流式 Markdown 渲染（自动闭合未完成代码块围栏，避免布局闪跳）
 *  - 统一识别正文内嵌 <think>...</think> 思考块（含流式未闭合态）
 *  - KaTeX 数学公式保护与按需懒加载（$$...$$ 与 $...$，离线自动降级源码）
 *  - 大厂级代码块头部（规范语言名、行数、超长折叠、带反馈复制、Artifact 预览）
 *  - 右侧 Artifact 实时预览抽屉（HTML/SVG 隔离沙盒 iframe + Mermaid 图表渲染 + 下载）
 */
(function (global) {
  'use strict';

  var KATEX_CSS = 'https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.16.9/katex.min.css';
  var KATEX_JS = 'https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.16.9/katex.min.js';
  var MERMAID_JS = 'https://cdnjs.cloudflare.com/ajax/libs/mermaid/10.9.1/mermaid.min.js';

  var katexState = { loading: false, ready: false, failed: false, waiters: [] };
  var mermaidState = { loading: false, ready: false, failed: false, waiters: [] };

  var LANG_LABELS = {
    js: 'JavaScript', javascript: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
    ts: 'TypeScript', typescript: 'TypeScript', jsx: 'JSX', tsx: 'TSX',
    py: 'Python', python: 'Python',
    html: 'HTML', htm: 'HTML', xml: 'XML', svg: 'SVG',
    css: 'CSS', scss: 'SCSS', less: 'LESS',
    json: 'JSON', yaml: 'YAML', yml: 'YAML', toml: 'TOML',
    sql: 'SQL', bash: 'Bash', sh: 'Shell', shell: 'Shell', powershell: 'PowerShell', ps1: 'PowerShell',
    go: 'Go', rust: 'Rust', rs: 'Rust', java: 'Java', kotlin: 'Kotlin',
    c: 'C', cpp: 'C++', 'c++': 'C++', csharp: 'C#', cs: 'C#',
    php: 'PHP', ruby: 'Ruby', rb: 'Ruby', swift: 'Swift',
    md: 'Markdown', markdown: 'Markdown', mermaid: 'Mermaid', diff: 'Diff', text: '文本', txt: '文本'
  };

  var PREVIEW_LANGS = { html: true, htm: true, svg: true, mermaid: true };
  var COLLAPSE_LINE_THRESHOLD = 28;

  var ICON_COPY = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  var ICON_CHECK = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
  var ICON_PLAY = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>';

  // ============ 懒加载第三方渲染器（CSP 白名单 cdnjs.cloudflare.com） ============

  function loadStylesheet(href) {
    if (document.querySelector('link[href="' + href + '"]')) return;
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }

  function loadScript(src, cb) {
    var existing = document.querySelector('script[src="' + src + '"]');
    if (existing) {
      existing.addEventListener('load', function () { cb(true); });
      existing.addEventListener('error', function () { cb(false); });
      return;
    }
    var s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = function () { cb(true); };
    s.onerror = function () { cb(false); };
    document.head.appendChild(s);
  }

  function ensureKatex(cb) {
    if (typeof global.katex !== 'undefined') { katexState.ready = true; cb(true); return; }
    if (katexState.failed) { cb(false); return; }
    katexState.waiters.push(cb);
    if (katexState.loading) return;
    katexState.loading = true;
    loadStylesheet(KATEX_CSS);
    loadScript(KATEX_JS, function (ok) {
      katexState.loading = false;
      katexState.ready = ok && typeof global.katex !== 'undefined';
      katexState.failed = !katexState.ready;
      var q = katexState.waiters.slice();
      katexState.waiters = [];
      q.forEach(function (fn) { fn(katexState.ready); });
    });
  }

  function ensureMermaid(cb) {
    if (typeof global.mermaid !== 'undefined') { mermaidState.ready = true; cb(true); return; }
    if (mermaidState.failed) { cb(false); return; }
    mermaidState.waiters.push(cb);
    if (mermaidState.loading) return;
    mermaidState.loading = true;
    loadScript(MERMAID_JS, function (ok) {
      mermaidState.loading = false;
      mermaidState.ready = ok && typeof global.mermaid !== 'undefined';
      mermaidState.failed = !mermaidState.ready;
      if (mermaidState.ready) {
        try {
          var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
          mermaid.initialize({ startOnLoad: false, theme: isDark ? 'dark' : 'default', securityLevel: 'strict' });
        } catch (e) { /* ignore */ }
      }
      var q = mermaidState.waiters.slice();
      mermaidState.waiters = [];
      q.forEach(function (fn) { fn(mermaidState.ready); });
    });
  }

  // ============ 思考标签提取 ============

  /**
   * 拆分正文中内嵌的 <think>...</think>（兼容流式未闭合块）
   * @param {string} text
   * @returns {{ thinking: string, body: string, thinkingOpen: boolean }}
   */
  function splitThinkTags(text) {
    var src = String(text == null ? '' : text);
    if (src.indexOf('<think>') === -1) {
      return { thinking: '', body: src, thinkingOpen: false };
    }
    var thinks = [];
    var thinkingOpen = false;
    var body = src.replace(/<think>([\s\S]*?)<\/think>/gi, function (_, inner) {
      var trimmed = String(inner || '').trim();
      if (trimmed) thinks.push(trimmed);
      return '';
    });
    var openIdx = body.toLowerCase().indexOf('<think>');
    if (openIdx !== -1) {
      thinkingOpen = true;
      var partial = body.slice(openIdx + 7).trim();
      if (partial) thinks.push(partial);
      body = body.slice(0, openIdx);
    }
    return {
      thinking: thinks.join('\n\n'),
      body: body.replace(/^\s+/, ''),
      thinkingOpen: thinkingOpen
    };
  }

  // ============ 数学公式占位保护 ============

  function protectMath(md) {
    var tokens = [];
    var codeBlocks = [];
    // 先保护 fenced code 与 inline code，避免误把代码里的 $ 当公式
    var out = md.replace(/```[\s\S]*?```|`[^`\n]+`/g, function (m) {
      var id = '@@ACCODE_' + codeBlocks.length + '@@';
      codeBlocks.push(m);
      return id;
    });
    // 块级公式 $$...$$ 与 \[...\]
    out = out.replace(/\$\$([\s\S]+?)\$\$/g, function (_, expr) {
      var id = '@@ACMATH_' + tokens.length + '@@';
      tokens.push({ display: true, expr: expr.trim() });
      return id;
    });
    out = out.replace(/\\\[([\s\S]+?)\\\]/g, function (_, expr) {
      var id = '@@ACMATH_' + tokens.length + '@@';
      tokens.push({ display: true, expr: expr.trim() });
      return id;
    });
    // 行内公式 $...$（避开货币 $100）与 \(...\)
    out = out.replace(/\\\((.+?)\\\)/g, function (_, expr) {
      var id = '@@ACMATH_' + tokens.length + '@@';
      tokens.push({ display: false, expr: expr.trim() });
      return id;
    });
    out = out.replace(/\$([^\s$][^$\n]{0,200}?[^\s$])\$/g, function (full, expr) {
      if (/^\d+(?:[.,]\d+)?$/.test(expr)) return full;
      var id = '@@ACMATH_' + tokens.length + '@@';
      tokens.push({ display: false, expr: expr.trim() });
      return id;
    });
    // 还原代码块
    out = out.replace(/@@ACCODE_(\d+)@@/g, function (_, idx) {
      return codeBlocks[Number(idx)] || '';
    });
    return { text: out, tokens: tokens };
  }

  function renderMathInContainer(el, tokens) {
    if (!tokens || !tokens.length) return;
    var apply = function (ok) {
      var html = el.innerHTML;
      html = html.replace(/@@ACMATH_(\d+)@@/g, function (_, idx) {
        var t = tokens[Number(idx)];
        if (!t) return '';
        if (ok && typeof global.katex !== 'undefined') {
          try {
            var rendered = katex.renderToString(t.expr, {
              displayMode: t.display,
              throwOnError: false,
              trust: false
            });
            return t.display ? '<div class="ac-math-block">' + rendered + '</div>' : rendered;
          } catch (e) { /* fallback */ }
        }
        var esc = t.expr.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return t.display ? '<div class="ac-math-block">$$' + esc + '$$</div>' : '<code>$' + esc + '$</code>';
      });
      el.innerHTML = html;
    };
    if (katexState.ready) {
      apply(true);
    } else if (katexState.failed) {
      apply(false);
    } else {
      ensureKatex(function (ok) { apply(ok); });
    }
  }

  function closeOpenFenceForStreaming(md) {
    var fences = md.match(/^\s*```/gm);
    if (fences && fences.length % 2 === 1) {
      return md + '\n```';
    }
    return md;
  }

  // ============ 剪贴板反馈 ============

  function copyWithFeedback(text, btn, defaultHtml) {
    var finish = function () {
      if (!btn) return;
      btn.classList.add('is-copied');
      btn.innerHTML = ICON_CHECK + '<span>已复制</span>';
      setTimeout(function () {
        btn.classList.remove('is-copied');
        btn.innerHTML = defaultHtml;
      }, 1600);
    };
    if (typeof global.copyToClipboard === 'function') {
      global.copyToClipboard(text, '已复制');
      finish();
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(finish, finish);
      return;
    }
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    document.body.removeChild(ta);
    finish();
  }

  // ============ 代码块增强（语言头 / 行数 / 折叠 / 预览 / 复制） ============

  function detectLang(codeEl) {
    if (!codeEl) return '';
    var cls = String(codeEl.className || '');
    var m = cls.match(/language-([a-zA-Z0-9_+#-]+)/);
    return m ? m[1].toLowerCase() : '';
  }

  function enhanceCodeBlocks(container, opts) {
    var streaming = !!(opts && opts.streaming);
    container.querySelectorAll('pre').forEach(function (pre) {
      if (pre.parentNode && pre.parentNode.classList && pre.parentNode.classList.contains('ac-code-block')) return;
      var codeEl = pre.querySelector('code');
      var rawCode = codeEl ? codeEl.textContent : pre.textContent;
      var lang = detectLang(codeEl);
      var langLabel = LANG_LABELS[lang] || (lang ? lang.toUpperCase() : '代码');
      var lineCount = rawCode ? rawCode.replace(/\n$/, '').split('\n').length : 0;

      var wrap = document.createElement('div');
      wrap.className = 'ac-code-block';
      if (lang) wrap.dataset.lang = lang;

      var header = document.createElement('div');
      header.className = 'ac-code-header';

      var meta = document.createElement('span');
      meta.className = 'ac-code-lang';
      meta.textContent = langLabel + (lineCount > 1 ? ' · ' + lineCount + ' 行' : '');
      header.appendChild(meta);

      var actions = document.createElement('div');
      actions.className = 'ac-code-actions';

      if (!streaming && PREVIEW_LANGS[lang]) {
        var previewBtn = document.createElement('button');
        previewBtn.type = 'button';
        previewBtn.className = 'ac-code-btn ac-code-preview-btn';
        previewBtn.innerHTML = ICON_PLAY + '<span>预览</span>';
        previewBtn.addEventListener('click', function () {
          openArtifact({ lang: lang, code: rawCode, title: langLabel + ' 预览' });
        });
        actions.appendChild(previewBtn);
      }

      if (!streaming && lineCount > COLLAPSE_LINE_THRESHOLD) {
        wrap.classList.add('is-collapsed');
        var foldBtn = document.createElement('button');
        foldBtn.type = 'button';
        foldBtn.className = 'ac-code-btn';
        foldBtn.textContent = '展开全部';
        foldBtn.addEventListener('click', function () {
          var collapsed = wrap.classList.toggle('is-collapsed');
          foldBtn.textContent = collapsed ? '展开全部' : '折叠代码';
        });
        actions.appendChild(foldBtn);
      }

      var copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'ac-code-btn';
      var copyDefault = ICON_COPY + '<span>复制</span>';
      copyBtn.innerHTML = copyDefault;
      copyBtn.addEventListener('click', function () {
        copyWithFeedback(rawCode, copyBtn, copyDefault);
      });
      actions.appendChild(copyBtn);

      header.appendChild(actions);
      pre.parentNode.insertBefore(wrap, pre);
      wrap.appendChild(header);
      wrap.appendChild(pre);

      if (!streaming && typeof global.hljs !== 'undefined' && codeEl && lang !== 'mermaid') {
        try { hljs.highlightElement(codeEl); } catch (e) { /* ignore */ }
      }
    });
  }

  // ============ 主渲染入口 ============

  function renderMarkdownContent(el, rawText, opts) {
    if (!el) return;
    var options = opts || {};
    var text = String(rawText == null ? '' : rawText);
    if (options.stripStatus !== false && text.toLowerCase().indexOf('<status>') !== -1) {
      text = text.replace(/<status>[\s\S]*?<\/status>/gi, '').replace(/<status>[\s\S]*$/i, '').replace(/\n{3,}/g, '\n\n').trim();
    }
    if (!options.streaming && typeof options.applyRegex === 'function') {
      text = options.applyRegex(text);
    }
    if (options.streaming) {
      text = closeOpenFenceForStreaming(text);
    }
    if (typeof global.marked === 'undefined' || typeof global.DOMPurify === 'undefined') {
      el.textContent = text;
      return;
    }
    try {
      var math = protectMath(text);
      var parsed = marked.parse(math.text, { breaks: true, gfm: true });
      el.innerHTML = DOMPurify.sanitize(parsed, { ADD_ATTR: ['target', 'rel'] });
      el.classList.add('markdown');
      if (math.tokens.length) {
        if (options.streaming) {
          // 流式阶段跳过外网异步 KaTeX 加载，仅保持安全可读
          var fallbackHtml = el.innerHTML.replace(/@@ACMATH_(\d+)@@/g, function (_, idx) {
            var t = math.tokens[Number(idx)];
            if (!t) return '';
            if (katexState.ready && typeof global.katex !== 'undefined') {
              try { return katex.renderToString(t.expr, { displayMode: t.display, throwOnError: false, trust: false }); } catch (e) { /* ignore */ }
            }
            var esc = t.expr.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            return t.display ? '<div class="ac-math-block">$$' + esc + '$$</div>' : '<code>$' + esc + '$</code>';
          });
          el.innerHTML = fallbackHtml;
        } else {
          renderMathInContainer(el, math.tokens);
        }
      }
      enhanceCodeBlocks(el, options);
      if (!options.streaming && options.rpFormat && global.AiChatRP && typeof global.AiChatRP.applyRpFormatting === 'function') {
        global.AiChatRP.applyRpFormatting(el);
      }
      // 外链安全新窗口打开
      el.querySelectorAll('a[href]').forEach(function (a) {
        a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
      });
    } catch (e) {
      el.textContent = text;
    }
  }

  // ============ Artifact 实时预览抽屉 ============

  var currentArtifact = null;
  var artifactBound = false;
  var mermaidSeq = 0;

  function getDrawerRefs() {
    var drawer = document.getElementById('acArtifactDrawer');
    if (!drawer) return null;
    return {
      drawer: drawer,
      title: document.getElementById('acArtTitle'),
      badge: document.getElementById('acArtBadge'),
      tabPreview: document.getElementById('acArtTabPreview'),
      tabCode: document.getElementById('acArtTabCode'),
      previewPane: document.getElementById('acArtPreviewPane'),
      codePane: document.getElementById('acArtCodePane'),
      codePre: document.getElementById('acArtCodePre'),
      btnCopy: document.getElementById('acArtCopy'),
      btnDownload: document.getElementById('acArtDownload'),
      btnFullscreen: document.getElementById('acArtFullscreen'),
      btnClose: document.getElementById('acArtClose')
    };
  }

  function bindDrawerEvents(refs) {
    if (artifactBound || !refs) return;
    artifactBound = true;

    refs.tabPreview.addEventListener('click', function () {
      refs.tabPreview.classList.add('active');
      refs.tabCode.classList.remove('active');
      refs.previewPane.hidden = false;
      refs.codePane.hidden = true;
    });
    refs.tabCode.addEventListener('click', function () {
      refs.tabCode.classList.add('active');
      refs.tabPreview.classList.remove('active');
      refs.codePane.hidden = false;
      refs.previewPane.hidden = true;
    });
    refs.btnCopy.addEventListener('click', function () {
      if (!currentArtifact) return;
      copyWithFeedback(currentArtifact.code, refs.btnCopy, refs.btnCopy.dataset.origHtml || refs.btnCopy.innerHTML);
    });
    refs.btnCopy.dataset.origHtml = refs.btnCopy.innerHTML;
    refs.btnDownload.addEventListener('click', function () {
      if (!currentArtifact) return;
      var extMap = { html: 'html', htm: 'html', svg: 'svg', mermaid: 'mmd' };
      var ext = extMap[currentArtifact.lang] || 'txt';
      var blob = new Blob([currentArtifact.code], { type: 'text/plain;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'artifact-' + Date.now() + '.' + ext;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    });
    refs.btnFullscreen.addEventListener('click', function () {
      refs.drawer.classList.toggle('is-wide');
    });
    refs.btnClose.addEventListener('click', closeArtifact);
  }

  function buildSvgDocument(svgCode) {
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:16px;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fff;box-sizing:border-box;}svg{max-width:100%;height:auto;}</style></head><body>' + svgCode + '</body></html>';
  }

  function openArtifact(info) {
    var refs = getDrawerRefs();
    if (!refs || !info) return;
    bindDrawerEvents(refs);
    currentArtifact = info;

    var lang = String(info.lang || 'html').toLowerCase();
    refs.title.textContent = info.title || '代码预览';
    refs.badge.textContent = LANG_LABELS[lang] || lang.toUpperCase();
    refs.codePre.textContent = info.code || '';
    refs.tabPreview.classList.add('active');
    refs.tabCode.classList.remove('active');
    refs.previewPane.hidden = false;
    refs.codePane.hidden = true;
    refs.previewPane.innerHTML = '';

    if (lang === 'mermaid') {
      var holder = document.createElement('div');
      holder.className = 'ac-art-mermaid';
      holder.innerHTML = '<div class="ac-loading"></div><p>正在渲染 Mermaid 图表…</p>';
      refs.previewPane.appendChild(holder);
      ensureMermaid(function (ok) {
        if (!ok) {
          holder.innerHTML = '<p class="ac-art-err">无法加载 Mermaid 渲染引擎（请检查网络），请切换至「源码」视图查看。</p>';
          return;
        }
        var renderId = 'ac-mmd-' + (++mermaidSeq);
        try {
          mermaid.render(renderId, String(info.code || '')).then(function (res) {
            holder.innerHTML = res.svg || '';
          }).catch(function (err) {
            holder.innerHTML = '<p class="ac-art-err">Mermaid 语法解析失败：' + String((err && err.message) || err) + '</p>';
          });
        } catch (err) {
          holder.innerHTML = '<p class="ac-art-err">Mermaid 渲染异常：' + String((err && err.message) || err) + '</p>';
        }
      });
    } else {
      var iframe = document.createElement('iframe');
      iframe.className = 'ac-art-iframe';
      iframe.setAttribute('sandbox', 'allow-scripts');
      iframe.setAttribute('referrerpolicy', 'no-referrer');
      iframe.srcdoc = lang === 'svg' ? buildSvgDocument(info.code || '') : String(info.code || '');
      refs.previewPane.appendChild(iframe);
    }

    refs.drawer.hidden = false;
    requestAnimationFrame(function () {
      refs.drawer.classList.add('open');
    });
  }

  function closeArtifact() {
    var refs = getDrawerRefs();
    if (!refs) return;
    refs.drawer.classList.remove('open');
    refs.drawer.classList.remove('is-wide');
    setTimeout(function () {
      if (!refs.drawer.classList.contains('open')) {
        refs.drawer.hidden = true;
        refs.previewPane.innerHTML = '';
      }
    }, 220);
  }

  global.AiChatRenderer = {
    splitThinkTags: splitThinkTags,
    renderMarkdownContent: renderMarkdownContent,
    openArtifact: openArtifact,
    closeArtifact: closeArtifact,
    copyWithFeedback: copyWithFeedback
  };
})(window);
