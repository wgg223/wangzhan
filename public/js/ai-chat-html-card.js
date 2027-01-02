/**
 * AI 聊天互动开场引擎 & 安全可执行 HTML 卡片运行时（window.AiChatHtmlCard）
 *
 * 净室自主实现（对标 RP-Hub 体验，安全架构全面加固）：
 *  1. 可执行 HTML 互动卡片沙盒：
 *     - 严格使用 sandbox="allow-scripts allow-forms allow-popups allow-modals"（绝不开启 allow-same-origin！）
 *     - 通过带每帧唯一 frameToken 的 postMessage 安全桥接：
 *       window.triggerSlash(cmd) / window.sendAction(cmd) / [data-slash] 点击 / 高度自适应
 *  2. 原生可视化互动开场卡片（类似图文落点选择网格 + 挂起命令 + 可折叠阅读开场白）
 *  3. 命令挂起胶囊（Pending Card Interaction：确认后挂起，点发送生效）
 *  4. 电影感全屏开局视频播放器（自动静音起播 + 一键开声 + 跳过开场 + 顶栏重播）
 *  5. 富预览多开场选择器（HTML/视频/互动卡徽标 + 净文本摘要）
 *  6. 可视化剧情分支路线图（树状父子连线 + 消息数 + 快速切换）
 *  7. 统一 Thinking + 工具调用垂直时间线组件
 */
(function (global) {
  'use strict';

  var frameRegistry = new Map();
  var frameSeq = 0;
  var bridgeBound = false;
  var pendingState = null;
  var onPendingChangeCb = null;
  var hostSnapshotProvider = null;
  var onWorldBookSyncCb = null;
  var currentVideoMedia = null;
  var videoFadeTimer = null;

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(raw, allowSvgData) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s || /[\r\n"'<>]/.test(s)) return '';
    if (allowSvgData && /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(s)) return s;
    if (s.indexOf('https://') === 0 || s.indexOf('/uploads/') === 0 || s.indexOf('/assets/') === 0) {
      if (s.indexOf('..') !== -1) return '';
      return s;
    }
    return '';
  }

  function randomToken() {
    frameSeq += 1;
    if (global.crypto && typeof global.crypto.getRandomValues === 'function') {
      var arr = new Uint32Array(2);
      global.crypto.getRandomValues(arr);
      return 'f' + frameSeq + '_' + arr[0].toString(36) + arr[1].toString(36);
    }
    return 'f' + frameSeq + '_' + Math.random().toString(36).slice(2, 10);
  }

  function showToastMsg(msg, type) {
    if (typeof global.showToast === 'function') global.showToast(msg, type);
  }

  // ============ 1. 挂起命令胶囊（Pending Card Interaction） ============

  function renderPendingBar() {
    var bar = document.getElementById('acPendingCardBar');
    if (!bar) return;
    if (!pendingState || !pendingState.command) {
      bar.hidden = true;
      bar.innerHTML = '';
      return;
    }
    bar.hidden = false;
    var label = pendingState.label ? (pendingState.label + ' · ') : '';
    bar.innerHTML =
      '<span class="ac-pending-badge">卡片交互</span>' +
      '<span class="ac-pending-text" title="' + esc(pendingState.command) + '">' + esc(label + pendingState.command) + '</span>' +
      '<span class="ac-pending-tip">点发送生效</span>' +
      '<button type="button" class="ac-pending-cancel" id="acPendingCardCancel" title="取消挂起指令" aria-label="取消">×</button>';
    var cancelBtn = document.getElementById('acPendingCardCancel');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', function () { clearPendingInteraction(); });
    }
  }

  function setPendingInteraction(command, label) {
    var cmd = String(command || '').trim().slice(0, 4000);
    if (!cmd) return false;
    pendingState = { command: cmd, label: String(label || '').trim().slice(0, 60) };
    renderPendingBar();
    if (typeof onPendingChangeCb === 'function') onPendingChangeCb(pendingState);
    var input = document.getElementById('acInput');
    if (input) input.focus();
    return true;
  }

  function getPendingInteraction() {
    return pendingState ? { command: pendingState.command, label: pendingState.label } : null;
  }

  function clearPendingInteraction() {
    pendingState = null;
    renderPendingBar();
    if (typeof onPendingChangeCb === 'function') onPendingChangeCb(null);
  }

  function onPendingChange(cb) {
    onPendingChangeCb = cb;
  }

  // ============ 2. 全局安全 postMessage 桥接（含 RP-Hub 虚拟宿主桥，严禁 allow-same-origin） ============

  function setHostSnapshotProvider(fn) {
    hostSnapshotProvider = typeof fn === 'function' ? fn : null;
  }

  function setWorldBookSyncHandler(fn) {
    onWorldBookSyncCb = typeof fn === 'function' ? fn : null;
  }

  function pushSnapshotToFrame(entry, token) {
    if (!entry || !entry.iframe || !entry.iframe.contentWindow || !hostSnapshotProvider) return;
    try {
      var snap = hostSnapshotProvider(entry.meta || {});
      if (!snap) return;
      entry.iframe.contentWindow.postMessage({ type: 'ac-host-snapshot', token: token, snapshot: snap }, '*');
    } catch (e) { /* ignore */ }
  }

  function pushHostSnapshotAll() {
    frameRegistry.forEach(function (entry, token) {
      pushSnapshotToFrame(entry, token);
    });
  }

  function bindGlobalBridge() {
    if (bridgeBound || typeof global.addEventListener !== 'function') return;
    bridgeBound = true;
    global.addEventListener('message', function (ev) {
      var data = ev && ev.data;
      if (!data || typeof data !== 'object') return;
      var type = data.type;
      if (type !== 'ac-html-resize' && type !== 'ac-html-slash' && type !== 'ac-host-ready' && type !== 'ac-card-worldbook-sync') return;
      var token = String(data.token || '');
      var entry = token ? frameRegistry.get(token) : null;
      if (!entry || !entry.iframe || ev.source !== entry.iframe.contentWindow) return;

      if (type === 'ac-html-resize') {
        var h = Number(data.height);
        if (Number.isFinite(h)) {
          var clamped = Math.max(80, Math.min(16000, Math.ceil(h)));
          entry.iframe.style.height = clamped + 'px';
        }
      } else if (type === 'ac-html-slash') {
        var cmd = String(data.command || '').trim();
        if (cmd) {
          setPendingInteraction(cmd, data.label || '');
          showToastMsg('指令已挂起，点聊天栏「发送」后生效', 'info');
        }
      } else if (type === 'ac-host-ready') {
        pushSnapshotToFrame(entry, token);
      } else if (type === 'ac-card-worldbook-sync') {
        if (onWorldBookSyncCb && Array.isArray(data.entries)) {
          onWorldBookSyncCb(data.entries);
        }
      }
    });
  }

  // ============ 3. 可执行 HTML 互动卡片沙盒渲染器 ============

  function hasExecutableHtml(text) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return false;
    if (/<!doctype\s+html\b|<html\b|<iframe\b/i.test(s)) return true;
    if (/```(?:html|htm)\b[\s\S]*?<script\b/i.test(s)) return true;
    if (/```(?:html|htm)\b[\s\S]*?(?:data-slash|triggerslash|sendaction|<style\b|<button\b)/i.test(s)) return true;
    if (/<(div|section|article)\b[^>]*>[\s\S]*?<script\b/i.test(s)) return true;
    return false;
  }

  function hasUnclosedHtmlBlock(text) {
    var s = String(text == null ? '' : text);
    if (/(?:<!doctype\s+html\b|<html\b)/i.test(s) && !/<\/html>/i.test(s)) return true;
    if (/```(?:html|htm)\b/i.test(s)) {
      var opens = s.match(/```/g);
      if (opens && opens.length % 2 === 1) return true;
    }
    return false;
  }

  function rewriteParentDocumentRefs(rawHtml) {
    return String(rawHtml || '').replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, function (full, attrs, code) {
      var patched = code
        .replace(/\bwindow\.parent\.document\b/g, 'window.__acVirtualParent.document')
        .replace(/\bparent\.document\b/g, 'window.__acVirtualParent.document')
        .replace(/\b(?:var|let|const)\s+p\s*=\s*window\.parent\b/g, function (m) {
          return m.replace('window.parent', 'window.__acVirtualParent');
        })
        .replace(/\bwindow\.parent\.(triggerSlash|RPHubUtils|__genesisLoreSync11|setInterval|clearInterval)\b/g, 'window.__acVirtualParent.$1')
        .replace(/\bparent\.(triggerSlash|RPHubUtils|__genesisLoreSync11)\b/g, 'window.__acVirtualParent.$1')
        .replace(/\bwindow\.frameElement\b/g, 'window.__acVirtualFrameEl');
      return '<script' + attrs + '>' + patched + '</script>';
    });
  }

  function setHostBusy(busy) {
    var flag = !!busy;
    frameRegistry.forEach(function (entry, token) {
      if (!entry || !entry.iframe || !entry.iframe.contentWindow) return;
      try {
        entry.iframe.contentWindow.postMessage({ type: 'ac-host-state', token: token, busy: flag }, '*');
      } catch (e) { /* ignore */ }
    });
  }

  function buildSandboxedSrcdoc(rawHtml, token, isDark, opts) {
    var safeTok = JSON.stringify(token);
    var chatIdxInit = (opts && Number.isFinite(Number(opts.chatIndex))) ? Number(opts.chatIndex) : -1;
    var themeFg = isDark ? '#e2e8f0' : '#1e293b';
    var resetStyle =
      '<style>' +
      'html,body{margin:0!important;padding:0!important;width:100%!important;height:auto!important;min-height:0!important;box-sizing:border-box!important;overflow-x:hidden!important;overflow-y:auto!important;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:' + themeFg + ';background:transparent!important;}' +
      '*,*::before,*::after{box-sizing:border-box;}' +
      'img,video,canvas,svg{max-width:100%!important;height:auto!important;}' +
      'pre{white-space:pre-wrap!important;word-break:break-word!important;}' +
      '</style>';
    var shim =
      '<script>' +
      '(function(){' +
      'var TOK=' + safeTok + ';' +
      'window.__acHostBusy=false;' +
      'var _watchers=[];' +
      'var _worldInfo=[];' +
      'var _lastSyncedHash="";' +
      'var _chatIdx=' + chatIdxInit + ';' +
      'var _vm={' +
      'currentCharacter:null,' +
      'chatHistory:[],' +
      'isGenerating:false,' +
      'isReceiving:false,' +
      'storyBranchSwitching:false,' +
      '$watch:function(getter,cb){var rec={getter:getter,cb:cb,prev:undefined};try{rec.prev=JSON.stringify(getter());}catch(e){} _watchers.push(rec);return function(){var i=_watchers.indexOf(rec);if(i>=0)_watchers.splice(i,1);};}' +
      '};' +
      'Object.defineProperty(_vm,"worldInfo",{enumerable:true,configurable:true,get:function(){return _worldInfo;},set:function(next){' +
      '_worldInfo=Array.isArray(next)?next:[];' +
      'try{var dyn=_worldInfo.filter(function(e){return e&&e.scope==="character"&&String(e.comment||"").indexOf("[创世纪::本局::")===0;});' +
      'var h=JSON.stringify(dyn);if(h!==_lastSyncedHash){_lastSyncedHash=h;parent.postMessage({type:"ac-card-worldbook-sync",token:TOK,entries:dyn},"*");}}catch(e){}' +
      '}});' +
      'function notifyWatchers(){_watchers.slice().forEach(function(w){try{var cur=JSON.stringify(w.getter());if(cur!==w.prev){w.prev=cur;w.cb(cur);}}catch(e){}});}' +
      'var _fakeApp={_vnode:{component:{proxy:_vm,setupState:_vm}},__vue_app__:{_container:{_vnode:{component:{proxy:_vm,setupState:_vm}}}}};' +
      'window.__acSafeParentDoc={' +
      'querySelector:function(sel){var s=String(sel||"");if(s==="#app")return _fakeApp;if(window.__acHostBusy&&/stop/i.test(s))return {};return null;},' +
      'querySelectorAll:function(){return [];}' +
      '};' +
      'function sendSlash(cmd,label){var t=String(cmd==null?"":cmd).trim();if(!t)return;parent.postMessage({type:"ac-html-slash",token:TOK,command:t,label:label||""},"*");}' +
      'window.triggerSlash=function(t){if(window.__acHostBusy)return false;sendSlash(t,"");return true;};' +
      'window.sendAction=function(t,l){if(window.__acHostBusy)return false;sendSlash(t,l||"");return true;};' +
      'window.__acVirtualParent={' +
      'document:window.__acSafeParentDoc,' +
      'triggerSlash:window.triggerSlash,' +
      'setInterval:function(fn,ms){return window.setInterval(fn,ms);},' +
      'clearInterval:function(id){return window.clearInterval(id);},' +
      'postMessage:function(m,t){window.parent.postMessage(m,t||"*");},' +
      'RPHubUtils:{parseCot:function(s){var raw=String(s==null?"":s);var think="";var main=raw.replace(/<(think|thinking|cot|thought)\\b[^>]*>([\\s\\S]*?)(?:<\\/\\1\\s*>|$)/gi,function(_,t,inner){think+=(inner||"");return "";}).trim();return {main:main,think:think.trim()};}}' +
      '};' +
      'window.__acVirtualFrameEl={closest:function(sel){if(/data-chat-index/.test(String(sel||""))&&_chatIdx>=0){return {getAttribute:function(a){return a==="data-chat-index"?String(_chatIdx):null;}};}return null;}};' +
      'window.addEventListener("message",function(e){' +
      'if(!e||!e.data||e.data.token!==TOK)return;' +
      'if(e.data.type==="ac-host-state"){window.__acHostBusy=!!e.data.busy;_vm.isGenerating=window.__acHostBusy;_vm.isReceiving=window.__acHostBusy;notifyWatchers();}' +
      'else if(e.data.type==="ac-host-snapshot"&&e.data.snapshot){' +
      'var sn=e.data.snapshot;' +
      'if(sn.currentCharacter!==undefined)_vm.currentCharacter=sn.currentCharacter;' +
      'if(Array.isArray(sn.chatHistory))_vm.chatHistory=sn.chatHistory;' +
      'if(Array.isArray(sn.worldInfo)){_worldInfo=sn.worldInfo;try{_lastSyncedHash=JSON.stringify(_worldInfo.filter(function(x){return x&&x.scope==="character"&&String(x.comment||"").indexOf("[创世纪::本局::")===0;}));}catch(err){}}' +
      'if(typeof sn.isGenerating==="boolean"){window.__acHostBusy=sn.isGenerating;_vm.isGenerating=sn.isGenerating;_vm.isReceiving=sn.isGenerating;}' +
      'if(typeof sn.storyBranchSwitching==="boolean")_vm.storyBranchSwitching=sn.storyBranchSwitching;' +
      'if(Number.isFinite(Number(sn.chatIndex)))_chatIdx=Number(sn.chatIndex);' +
      'notifyWatchers();' +
      '}});' +
      'window.addEventListener("click",function(e){' +
      'var el=e.target&&e.target.closest&&e.target.closest("[data-slash]");' +
      'if(!el)return;e.preventDefault();sendSlash(el.getAttribute("data-slash"),el.getAttribute("data-slash-label")||el.textContent.trim().slice(0,24));' +
      '});' +
      'var lastH=0,timer=null;' +
      'function measureContentHeight(){' +
      'if(!document.body)return 0;' +
      'var maxBottom=0,children=document.body.children;' +
      'for(var i=0;i<children.length;i++){' +
      'var el=children[i];' +
      'if(el.tagName==="SCRIPT"||el.tagName==="STYLE"||el.tagName==="LINK")continue;' +
      'var cs=window.getComputedStyle(el);' +
      'if(cs.display==="none"||cs.position==="fixed"||cs.visibility==="hidden")continue;' +
      'var rect=el.getBoundingClientRect();' +
      'var bottom=Math.max(rect.bottom,el.offsetTop+el.offsetHeight);' +
      'if(bottom>maxBottom)maxBottom=bottom;' +
      '}' +
      'return Math.ceil(maxBottom);' +
      '}' +
      'function reportHeight(){' +
      'var h=measureContentHeight();' +
      'if(h>0&&Math.abs(h-lastH)>2){lastH=h;parent.postMessage({type:"ac-html-resize",token:TOK,height:h},"*");}' +
      '}' +
      'function schedule(){clearTimeout(timer);timer=setTimeout(reportHeight,50);}' +
      'window.addEventListener("load",function(){parent.postMessage({type:"ac-host-ready",token:TOK},"*");reportHeight();setTimeout(reportHeight,220);setTimeout(reportHeight,900);});' +
      'window.addEventListener("resize",schedule);' +
      'document.addEventListener("DOMContentLoaded",function(){' +
      'parent.postMessage({type:"ac-host-ready",token:TOK},"*");' +
      'document.querySelectorAll("img,video").forEach(function(m){m.addEventListener("load",schedule);m.addEventListener("loadedmetadata",schedule);});' +
      'if(window.ResizeObserver){var ro=new ResizeObserver(schedule);for(var i=0;i<document.body.children.length;i++){var c=document.body.children[i];if(c.tagName!=="SCRIPT"&&c.tagName!=="STYLE"&&c.tagName!=="LINK")ro.observe(c);}}' +
      'if(window.MutationObserver){var mo=new MutationObserver(schedule);mo.observe(document.body,{childList:true,subtree:true,attributes:true});}' +
      'reportHeight();' +
      '});' +
      'document.addEventListener("click",function(){setTimeout(reportHeight,120);setTimeout(reportHeight,420);});' +
      '})();' +
      '<\/script>';

    var trimmed = rewriteParentDocumentRefs(String(rawHtml || '').trim());
    if (/^\s*(<!doctype|<html)/i.test(trimmed)) {
      if (/<head(\s[^>]*)?>/i.test(trimmed)) {
        return trimmed.replace(/<head(\s[^>]*)?>/i, function (m) {
          return m + '<meta name="viewport" content="width=device-width,initial-scale=1">' + resetStyle + shim;
        });
      }
      if (/<html(\s[^>]*)?>/i.test(trimmed)) {
        return trimmed.replace(/<html(\s[^>]*)?>/i, function (m) {
          return m + '<head><meta name="viewport" content="width=device-width,initial-scale=1">' + resetStyle + shim + '</head>';
        });
      }
    }
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' + resetStyle + shim + '</head><body>' + trimmed + '</body></html>';
  }

  function extractHtmlSegments(rawText) {
    var src = String(rawText == null ? '' : rawText);
    var segs = [];
    var docMatch = src.match(/(<!doctype\s+html\b[\s\S]*?(?:<\/html>|$)|<html\b[^>]*>[\s\S]*?(?:<\/html>|$))/i);
    if (docMatch && !/```(?:html|htm)\b/i.test(src)) {
      var pre = src.slice(0, docMatch.index).trim();
      var html = docMatch[0];
      var post = src.slice(docMatch.index + html.length).trim();
      if (pre) segs.push({ kind: 'md', text: pre });
      segs.push({ kind: 'html', text: html });
      if (post) segs.push({ kind: 'md', text: post });
      return segs;
    }
    var fenceRe = /```(?:html|htm)\b[^\n]*\n([\s\S]*?)```/gi;
    var cursor = 0;
    var m;
    while ((m = fenceRe.exec(src)) !== null) {
      var inner = m[1] || '';
      if (!/<script\b|data-slash|triggerslash|sendaction|<style\b|<button\b/i.test(inner)) continue;
      var before = src.slice(cursor, m.index).trim();
      if (before) segs.push({ kind: 'md', text: before });
      segs.push({ kind: 'html', text: inner });
      cursor = m.index + m[0].length;
    }
    if (segs.length) {
      var tail = src.slice(cursor).trim();
      if (tail) segs.push({ kind: 'md', text: tail });
      return segs;
    }
    segs.push({ kind: 'html', text: src });
    return segs;
  }

  function createHtmlFrameCard(htmlCode, meta) {
    bindGlobalBridge();
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    var token = randomToken();

    var wrap = document.createElement('div');
    wrap.className = 'ac-html-card-wrap';

    var tools = document.createElement('div');
    tools.className = 'ac-html-card-tools';
    var reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = 'ac-html-card-tbtn';
    reloadBtn.innerHTML = '<svg class="ui-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>';
    reloadBtn.title = '重载互动卡片';
    var expandBtn = document.createElement('button');
    expandBtn.type = 'button';
    expandBtn.className = 'ac-html-card-tbtn';
    expandBtn.innerHTML = '<svg class="ui-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
    expandBtn.title = '在侧栏放大预览';
    tools.appendChild(reloadBtn);
    tools.appendChild(expandBtn);
    wrap.appendChild(tools);

    var iframe = document.createElement('iframe');
    iframe.className = 'ac-html-card-frame';
    // 安全红线：严禁同时启用 allow-same-origin
    iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-modals');
    iframe.setAttribute('allow', 'clipboard-read; clipboard-write; autoplay; fullscreen; encrypted-media; picture-in-picture');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.style.height = '260px';
    iframe.srcdoc = buildSandboxedSrcdoc(htmlCode, token, isDark, meta);
    wrap.appendChild(iframe);

    frameRegistry.set(token, { iframe: iframe, html: htmlCode, meta: meta || {} });

    reloadBtn.addEventListener('click', function () {
      iframe.srcdoc = buildSandboxedSrcdoc(htmlCode, token, isDark, meta);
    });
    expandBtn.addEventListener('click', function () {
      if (global.AiChatRenderer && typeof global.AiChatRenderer.openArtifact === 'function') {
        global.AiChatRenderer.openArtifact({ lang: 'html', code: htmlCode, title: '互动卡片预览' });
      }
    });
    return wrap;
  }

  function registerExternalFrame(token, iframe, meta) {
    bindGlobalBridge();
    if (token && iframe) frameRegistry.set(token, { iframe: iframe, html: '', meta: meta || {} });
  }

  function renderExecutableHtmlMessage(container, rawText, opts) {
    if (!container) return;
    container.innerHTML = '';
    var segs = extractHtmlSegments(rawText);
    var mdFn = (opts && opts.renderMdFallback) || null;
    segs.forEach(function (seg) {
      if (seg.kind === 'html') {
        container.appendChild(createHtmlFrameCard(seg.text));
      } else {
        var mdDiv = document.createElement('div');
        mdDiv.className = 'ac-html-card-md';
        if (mdFn) {
          mdFn(mdDiv, seg.text);
        } else if (typeof global.marked !== 'undefined' && typeof global.DOMPurify !== 'undefined') {
          mdDiv.innerHTML = global.DOMPurify.sanitize(global.marked.parse(seg.text, { breaks: true, gfm: true }));
        } else {
          mdDiv.textContent = seg.text;
        }
        container.appendChild(mdDiv);
      }
    });
  }

  // ============ 4. 原生可视化互动开场卡片（3×3 图文网格 + 挂起 + 折叠开场白） ============

  function renderStructuredOpeningCard(container, config, opts) {
    if (!container || !config || !config.enabled || !Array.isArray(config.cards) || !config.cards.length) return false;
    var o = opts || {};
    var selectedCard = null;

    var card = document.createElement('div');
    card.className = 'ac-opening-card';

    // 头图横幅区
    var hero = document.createElement('div');
    hero.className = 'ac-opening-hero';
    var bannerUrl = safeUrl(config.banner_image, true);
    if (bannerUrl) {
      hero.style.backgroundImage = 'linear-gradient(180deg, rgba(8,15,30,.28) 0%, rgba(11,19,35,.94) 100%), url("' + bannerUrl.replace(/["'()]/g, '') + '")';
    }
    hero.innerHTML =
      (config.badge ? '<div class="ac-opening-badge">' + esc(config.badge) + '</div>' : '') +
      '<h3 class="ac-opening-title">' + esc(config.title || '选择你的开场') + '</h3>' +
      (config.subtitle ? '<div class="ac-opening-subtitle">' + esc(config.subtitle) + '</div>' : '');
    card.appendChild(hero);

    var body = document.createElement('div');
    body.className = 'ac-opening-body';

    if (config.notice) {
      var notice = document.createElement('div');
      notice.className = 'ac-opening-notice';
      notice.textContent = config.notice;
      body.appendChild(notice);
    }

    if (config.section_title) {
      var secTitle = document.createElement('div');
      secTitle.className = 'ac-opening-section-title';
      secTitle.textContent = config.section_title;
      body.appendChild(secTitle);
    }

    var grid = document.createElement('div');
    grid.className = 'ac-opening-grid';
    var descBox = document.createElement('div');
    descBox.className = 'ac-opening-desc';
    descBox.textContent = config.footer_hint || '点击任意一张卡片预览简介并选定起点。';

    var confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'ac-opening-confirm';
    confirmBtn.disabled = true;
    confirmBtn.textContent = config.confirm_placeholder || '请先选择起点';

    config.cards.forEach(function (item) {
      var tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'ac-opening-tile';
      if (item.accent) tile.style.setProperty('--tile-accent', item.accent);
      var imgUrl = safeUrl(item.image, true);
      if (imgUrl) {
        tile.style.backgroundImage = 'url("' + imgUrl.replace(/["'()]/g, '') + '")';
      } else {
        tile.classList.add('is-no-img');
      }
      tile.innerHTML =
        '<span class="ac-opening-tile-scrim"></span>' +
        '<span class="ac-opening-tile-title">' + esc(item.title) + '</span>';
      tile.addEventListener('click', function () {
        selectedCard = item;
        grid.querySelectorAll('.ac-opening-tile').forEach(function (t) { t.classList.remove('is-selected'); });
        tile.classList.add('is-selected');
        descBox.textContent = item.desc || ('已选定「' + item.title + '」。');
        confirmBtn.disabled = false;
        confirmBtn.textContent = (config.confirm_prefix || '确认选择：') + item.title;
      });
      grid.appendChild(tile);
    });

    confirmBtn.addEventListener('click', function () {
      if (!selectedCard) return;
      var cmd = selectedCard.command || ('我选择从「' + selectedCard.title + '」开始。');
      setPendingInteraction(cmd, selectedCard.title);
      confirmBtn.classList.add('is-confirmed');
      confirmBtn.textContent = '已挂起：' + selectedCard.title + '（请点发送）';
      showToastMsg('已挂起「' + selectedCard.title + '」，点击聊天栏发送生效', 'success');
    });

    body.appendChild(grid);
    body.appendChild(descBox);
    body.appendChild(confirmBtn);

    if (config.confirm_hint) {
      var hint = document.createElement('div');
      hint.className = 'ac-opening-hint';
      hint.textContent = config.confirm_hint;
      body.appendChild(hint);
    }

    var monoText = String(config.monologue_text || o.fallbackGreeting || '').trim();
    if (monoText) {
      var det = document.createElement('details');
      det.className = 'ac-opening-monologue';
      var sum = document.createElement('summary');
      sum.textContent = config.monologue_label || '阅读开场白';
      var monoBody = document.createElement('div');
      monoBody.className = 'ac-opening-monologue-body';
      if (typeof global.marked !== 'undefined' && typeof global.DOMPurify !== 'undefined') {
        monoBody.innerHTML = global.DOMPurify.sanitize(global.marked.parse(monoText, { breaks: true, gfm: true }));
      } else {
        monoBody.textContent = monoText;
      }
      det.appendChild(sum);
      det.appendChild(monoBody);
      body.appendChild(det);
    }

    card.appendChild(body);
    container.innerHTML = '';
    container.appendChild(card);
    return true;
  }

  // ============ 5. 电影感开局视频播放器 ============

  function getIntroSeenKey(convId, roleId) {
    return 'ac_intro_seen_' + (convId || 0) + '_' + (roleId || 0);
  }

  function closeIntroVideo() {
    var overlay = document.getElementById('acIntroVideoOverlay');
    var video = document.getElementById('acIntroVideoEl');
    if (!overlay) return;
    if (videoFadeTimer) { clearTimeout(videoFadeTimer); videoFadeTimer = null; }
    overlay.classList.remove('is-open');
    if (video) {
      try { video.pause(); } catch (e) { /* ignore */ }
    }
    videoFadeTimer = setTimeout(function () {
      overlay.hidden = true;
      if (video) { video.removeAttribute('src'); try { video.load(); } catch (e) { /* ignore */ } }
    }, 280);
  }

  function bindIntroVideoControls() {
    var overlay = document.getElementById('acIntroVideoOverlay');
    if (!overlay || overlay.dataset.bound === '1') return;
    overlay.dataset.bound = '1';
    var video = document.getElementById('acIntroVideoEl');
    var skipBtn = document.getElementById('acIntroVideoSkip');
    var unmuteBtn = document.getElementById('acIntroVideoUnmute');
    var replayBtn = document.getElementById('acIntroVideoBtn');

    if (skipBtn) skipBtn.addEventListener('click', closeIntroVideo);
    if (unmuteBtn && video) {
      unmuteBtn.addEventListener('click', function () {
        video.muted = !video.muted;
        unmuteBtn.textContent = video.muted ? ' 开启声音' : ' 已开声';
      });
    }
    if (video) {
      video.addEventListener('ended', closeIntroVideo);
    }
    if (replayBtn) {
      replayBtn.addEventListener('click', function () {
        if (currentVideoMedia && currentVideoMedia.intro_video_url) {
          playIntroVideo(currentVideoMedia, { force: true });
        }
      });
    }
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) closeIntroVideo();
    });
  }

  function syncTopbarReplayBtn(mediaExt) {
    currentVideoMedia = (mediaExt && mediaExt.intro_video_url) ? mediaExt : null;
    bindIntroVideoControls();
    var btn = document.getElementById('acIntroVideoBtn');
    if (btn) btn.hidden = !currentVideoMedia;
  }

  function playIntroVideo(mediaExt, opts) {
    var o = opts || {};
    syncTopbarReplayBtn(mediaExt);
    if (!mediaExt || !mediaExt.intro_video_url) return false;
    var url = safeUrl(mediaExt.intro_video_url, false);
    if (!url) return false;
    var seenKey = getIntroSeenKey(o.convId, o.roleId);
    if (!o.force) {
      if (mediaExt.intro_video_autoplay === 0) return false;
      try { if (sessionStorage.getItem(seenKey) === '1') return false; } catch (e) { /* ignore */ }
    }

    var overlay = document.getElementById('acIntroVideoOverlay');
    var video = document.getElementById('acIntroVideoEl');
    var titleEl = document.getElementById('acIntroVideoTitle');
    var skipBtn = document.getElementById('acIntroVideoSkip');
    var unmuteBtn = document.getElementById('acIntroVideoUnmute');
    if (!overlay || !video) return false;

    bindIntroVideoControls();
    if (videoFadeTimer) { clearTimeout(videoFadeTimer); videoFadeTimer = null; }
    if (titleEl) titleEl.textContent = o.roleName ? (o.roleName + ' · 开场影像') : '开场影像';
    if (skipBtn) skipBtn.hidden = !o.force && mediaExt.intro_video_skippable === 0;
    var poster = safeUrl(mediaExt.intro_video_poster, false);
    if (poster) video.setAttribute('poster', poster);
    else video.removeAttribute('poster');
    video.src = url;
    video.muted = true;
    video.playsInline = true;
    if (unmuteBtn) unmuteBtn.textContent = '开启声音';

    overlay.hidden = false;
    requestAnimationFrame(function () { overlay.classList.add('is-open'); });
    try { sessionStorage.setItem(seenKey, '1'); } catch (e) { /* ignore */ }
    var p = video.play();
    if (p && typeof p.catch === 'function') {
      p.catch(function () {
        // 浏览器拦截自动播放时保留控制条让用户手动点击播放
      });
    }
    return true;
  }

  // ============ 6. 富预览多开场选择器 ============

  function stripHtmlForPreview(raw) {
    return String(raw || '')
      .replace(/<style\b[\s\S]*?<\/style>/gi, '')
      .replace(/<script\b[\s\S]*?<\/script>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function renderGreetingPickerModal(listEl, list, roleMeta, onPick) {
    if (!listEl) return;
    listEl.innerHTML = '';
    list.forEach(function (text, idx) {
      var isHtml = hasExecutableHtml(text);
      var card = document.createElement('div');
      card.className = 'ac-greet-card';

      var head = document.createElement('div');
      head.className = 'ac-greet-card-head';
      var title = document.createElement('strong');
      title.textContent = idx === 0 ? '主开场白' : ('备选开场白 ' + idx);
      head.appendChild(title);

      var badges = document.createElement('div');
      badges.className = 'ac-greet-badges';
      if (idx === 0 && roleMeta && roleMeta.has_intro_video) {
        var vb = document.createElement('span');
        vb.className = 'ac-greet-badge is-video';
        vb.textContent = '含开局视频';
        badges.appendChild(vb);
      }
      if (idx === 0 && roleMeta && roleMeta.has_interactive_opening) {
        var ib = document.createElement('span');
        ib.className = 'ac-greet-badge is-interactive';
        ib.textContent = '图文互动开场';
        badges.appendChild(ib);
      }
      if (isHtml) {
        var hb = document.createElement('span');
        hb.className = 'ac-greet-badge is-html';
        hb.textContent = 'HTML 互动卡';
        badges.appendChild(hb);
      }
      head.appendChild(badges);
      card.appendChild(head);

      var preview = document.createElement('div');
      preview.className = 'ac-greet-card-preview';
      var clean = isHtml ? (stripHtmlForPreview(text) || '包含内嵌脚本的互动开场页面，选中后将在对话中安全运行。') : String(text || '');
      preview.textContent = clean.slice(0, 260) + (clean.length > 260 ? '…' : '');
      card.appendChild(preview);

      var acts = document.createElement('div');
      acts.className = 'ac-greet-card-acts';
      if (isHtml) {
        var pvBtn = document.createElement('button');
        pvBtn.type = 'button';
        pvBtn.className = 'ac-btn ac-btn-xs';
        pvBtn.textContent = '沙盒预览';
        pvBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          if (global.AiChatRenderer && typeof global.AiChatRenderer.openArtifact === 'function') {
            global.AiChatRenderer.openArtifact({ lang: 'html', code: text, title: title.textContent });
          }
        });
        acts.appendChild(pvBtn);
      }
      var chooseBtn = document.createElement('button');
      chooseBtn.type = 'button';
      chooseBtn.className = 'ac-btn ac-btn-primary ac-btn-xs';
      chooseBtn.textContent = '使用此开场';
      chooseBtn.addEventListener('click', function () {
        if (typeof onPick === 'function') onPick(idx);
      });
      acts.appendChild(chooseBtn);
      card.appendChild(acts);

      card.addEventListener('click', function () {
        if (typeof onPick === 'function') onPick(idx);
      });
      listEl.appendChild(card);
    });
  }

  // ============ 7. 可视化剧情分支路线图 ============

  function renderBranchTreeModal(container, data, callbacks) {
    if (!container) return;
    var cb = callbacks || {};
    var curId = Number(data.currentBranchId) || 0;
    var branches = Array.isArray(data.branches) ? data.branches : [];
    var mainWords = Number(data.mainBranchWordCount) || 0;
    var mainNode = { id: 0, name: '主线', parent_branch_id: null, fork_floor: 0, msg_count: data.mainBranchMsgCount || 0, word_count: mainWords, isMain: true };
    var byParent = new Map();
    byParent.set(0, []);
    branches.forEach(function (b) {
      var p = Number(b.parent_branch_id) || 0;
      if (!byParent.has(p)) byParent.set(p, []);
      byParent.get(p).push(b);
    });

    function fmtW(n) {
      var v = Math.max(0, Number(n) || 0) / 10000;
      return v >= 0.01 ? (v < 1 ? v.toFixed(2) : v.toFixed(1)).replace(/\.?0+$/, '') + 'W字' : (n || 0) + '字';
    }

    var nodes = [];
    var edges = [];
    var laneY = 0;
    function layoutSvgBranch(node, depth) {
      var kids = byParent.get(Number(node.id)) || [];
      var myX = 28 + depth * 210;
      var myY;
      if (!kids.length) {
        myY = 30 + laneY * 78;
        laneY++;
      } else {
        var childYs = kids.map(function (k) { return layoutSvgBranch(k, depth + 1); });
        myY = (childYs[0] + childYs[childYs.length - 1]) / 2;
        kids.forEach(function (k) { edges.push({ from: node.id, to: k.id }); });
      }
      nodes.push({ node: node, x: myX, y: myY });
      return myY;
    }

    container.innerHTML = '';

    // 交互式 SVG 路线图（可拖拽平移 / 滚轮缩放）
    if (branches.length > 0) {
      layoutSvgBranch(mainNode, 0);
      var posMap = new Map();
      var maxX = 260, maxY = 120;
      nodes.forEach(function (n) {
        posMap.set(n.node.id, n);
        if (n.x + 190 > maxX) maxX = n.x + 190;
        if (n.y + 72 > maxY) maxY = n.y + 72;
      });

      var wrap = document.createElement('div');
      wrap.className = 'ac-svg-branch-wrap';
      var toolbar = document.createElement('div');
      toolbar.className = 'ac-svg-branch-tools';
      toolbar.innerHTML = '<span>拖拽平移 · 滚轮缩放 · 点击节点切换</span><div style="display:flex;gap:4px;"><button type="button" class="ac-btn ac-btn-xs" data-z="-">－</button><button type="button" class="ac-btn ac-btn-xs" data-z="0">重置</button><button type="button" class="ac-btn ac-btn-xs" data-z="+">＋</button></div>';
      wrap.appendChild(toolbar);

      var stage = document.createElement('div');
      stage.className = 'ac-svg-branch-stage';
      var svgNS = 'http://www.w3.org/2000/svg';
      var svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('width', '100%');
      svg.setAttribute('height', String(Math.min(340, Math.max(150, maxY))));
      svg.setAttribute('viewBox', '0 0 ' + maxX + ' ' + maxY);
      var g = document.createElementNS(svgNS, 'g');
      svg.appendChild(g);

      edges.forEach(function (ed) {
        var a = posMap.get(ed.from), b = posMap.get(ed.to);
        if (!a || !b) return;
        var p = document.createElementNS(svgNS, 'path');
        var x1 = a.x + 156, y1 = a.y + 24;
        var x2 = b.x, y2 = b.y + 24;
        var mx = (x1 + x2) / 2;
        p.setAttribute('d', 'M ' + x1 + ' ' + y1 + ' C ' + mx + ' ' + y1 + ', ' + mx + ' ' + y2 + ', ' + x2 + ' ' + y2);
        p.setAttribute('class', 'ac-svg-branch-edge');
        g.appendChild(p);
      });

      nodes.forEach(function (it) {
        var nd = it.node;
        var active = Number(nd.id) === curId;
        var ng = document.createElementNS(svgNS, 'g');
        ng.setAttribute('transform', 'translate(' + it.x + ',' + it.y + ')');
        ng.setAttribute('class', 'ac-svg-branch-node' + (active ? ' is-active' : ''));
        var rect = document.createElementNS(svgNS, 'rect');
        rect.setAttribute('width', '156');
        rect.setAttribute('height', '48');
        rect.setAttribute('rx', '10');
        ng.appendChild(rect);
        var title = document.createElementNS(svgNS, 'text');
        title.setAttribute('x', '10');
        title.setAttribute('y', '20');
        title.setAttribute('class', 'ac-svg-branch-title');
        var nm = String(nd.name || ('分支 #' + nd.id));
        title.textContent = (nd.isMain ? ' ' : ' ') + (nm.length >10 ? nm.slice(0, 10) + '…' : nm);
        ng.appendChild(title);
        var sub = document.createElementNS(svgNS, 'text');
        sub.setAttribute('x', '10');
        sub.setAttribute('y', '37');
        sub.setAttribute('class', 'ac-svg-branch-sub');
        sub.textContent = (nd.fork_floor ? 'F' + nd.fork_floor + ' · ' : '') + (nd.msg_count || 0) + '条 · ' + fmtW(nd.word_count || 0);
        ng.appendChild(sub);
        ng.addEventListener('click', function () {
          if (!active && cb.onSwitch) cb.onSwitch(nd.id);
        });
        g.appendChild(ng);
      });

      var scale = 1, tx = 0, ty = 0, dragging = false, sx = 0, sy = 0;
      var applyT = function () { g.setAttribute('transform', 'translate(' + tx + ',' + ty + ') scale(' + scale + ')'); };
      stage.addEventListener('pointerdown', function (e) {
        if (e.target.closest && e.target.closest('.ac-svg-branch-node')) return;
        dragging = true; sx = e.clientX - tx; sy = e.clientY - ty;
      });
      window.addEventListener('pointermove', function (e) {
        if (!dragging) return;
        tx = e.clientX - sx; ty = e.clientY - sy; applyT();
      });
      window.addEventListener('pointerup', function () { dragging = false; });
      stage.addEventListener('wheel', function (e) {
        e.preventDefault();
        scale = Math.max(0.45, Math.min(2.2, scale + (e.deltaY < 0 ? 0.1 : -0.1)));
        applyT();
      }, { passive: false });
      toolbar.querySelectorAll('[data-z]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var z = btn.getAttribute('data-z');
          if (z === '0') { scale = 1; tx = 0; ty = 0; }
          else scale = Math.max(0.45, Math.min(2.2, scale + (z === '+' ? 0.15 : -0.15)));
          applyT();
        });
      });

      stage.appendChild(svg);
      wrap.appendChild(stage);
      container.appendChild(wrap);
    }

    var tree = document.createElement('div');
    tree.className = 'ac-branch-tree';

    function renderNode(node, depth) {
      var row = document.createElement('div');
      row.className = 'ac-branch-node' + (Number(node.id) === curId ? ' is-active' : '');
      row.style.marginLeft = Math.min(depth, 5) * 20 + 'px';

      var dot = document.createElement('span');
      dot.className = 'ac-branch-dot';
      row.appendChild(dot);

      var info = document.createElement('div');
      info.className = 'ac-branch-info';
      var titleLine = document.createElement('div');
      titleLine.className = 'ac-branch-name';
      titleLine.textContent = (node.isMain ? ' ' : ' ') + (node.name || ('分支 #' + node.id));
      if (Number(node.id) === curId) {
        var curTag = document.createElement('span');
        curTag.className = 'ac-branch-cur-tag';
        curTag.textContent = '当前';
        titleLine.appendChild(curTag);
      }
      info.appendChild(titleLine);

      var meta = document.createElement('div');
      meta.className = 'ac-branch-meta';
      var metaParts = [(node.msg_count || 0) + ' 条消息', fmtW(node.word_count || 0)];
      if (node.fork_floor) metaParts.push('F' + node.fork_floor + ' 分叉');
      if (node.fork_preview) metaParts.push(String(node.fork_preview).slice(0, 28));
      meta.textContent = metaParts.join(' · ');
      info.appendChild(meta);
      row.appendChild(info);

      var acts = document.createElement('div');
      acts.className = 'ac-branch-acts';
      if (Number(node.id) !== curId) {
        var swBtn = document.createElement('button');
        swBtn.type = 'button';
        swBtn.className = 'ac-btn ac-btn-xs ac-btn-primary';
        swBtn.textContent = '切换';
        swBtn.addEventListener('click', function () {
          if (cb.onSwitch) cb.onSwitch(node.id);
        });
        acts.appendChild(swBtn);
      }
      if (!node.isMain) {
        var rnBtn = document.createElement('button');
        rnBtn.type = 'button';
        rnBtn.className = 'ac-btn ac-btn-xs';
        rnBtn.textContent = '改名';
        rnBtn.addEventListener('click', function () {
          if (cb.onRename) cb.onRename(node);
        });
        acts.appendChild(rnBtn);
        var delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'ac-btn ac-btn-xs ac-btn-danger';
        delBtn.textContent = '删';
        delBtn.addEventListener('click', function () {
          if (cb.onDelete) cb.onDelete(node);
        });
        acts.appendChild(delBtn);
      }
      row.appendChild(acts);
      tree.appendChild(row);

      var kids = byParent.get(Number(node.id)) || [];
      kids.forEach(function (k) { renderNode(k, depth + 1); });
    }

    renderNode(mainNode, 0);
    if (!branches.length) {
      var empty = document.createElement('div');
      empty.className = 'ac-branch-empty';
      empty.textContent = '尚未创建支线：将鼠标移到任意 AI 消息上点击「分叉」即可从该节点开辟平行剧情。';
      tree.appendChild(empty);
    }
    container.appendChild(tree);
  }

  // ============ 8. 统一 Thinking + 工具调用垂直时间线 ============

  function buildUnifiedTimeline(reasoningText, toolTrace, opts) {
    var o = opts || {};
    var thinkStr = String(reasoningText || '').trim();
    var traces = Array.isArray(toolTrace) ? toolTrace : [];
    if (!thinkStr && !traces.length) return null;

    var det = document.createElement('details');
    det.className = 'ac-timeline-card' + (o.streaming ? ' is-live' : '');
    if (o.open) det.open = true;

    var stepCount = (thinkStr ? 1 : 0) + traces.length;
    var sum = document.createElement('summary');
    sum.className = 'ac-timeline-head';
    sum.innerHTML =
      '<span class="ac-timeline-title">' +
        (o.streaming ? '<span class="ac-timeline-dot is-pulse"></span>' : ' ') +
        'Thinking' +
      '</span>' +
      '<span class="ac-timeline-summary-meta">' +
        stepCount + ' 步' +
        (thinkStr ? ' · ' + thinkStr.length + ' 字' : '') +
        (traces.length ? ' · ' + traces.length + ' 次工具调用' : '') +
      '</span>';
    det.appendChild(sum);

    var body = document.createElement('div');
    body.className = 'ac-timeline-body';

    if (thinkStr) {
      var tNode = document.createElement('div');
      tNode.className = 'ac-timeline-step';
      tNode.innerHTML =
        '<div class="ac-timeline-step-head"><strong>深度思考</strong><span>' + thinkStr.length + ' 字</span></div>' +
        '<div class="ac-timeline-step-content">' + esc(thinkStr) + '</div>';
      body.appendChild(tNode);
    }

    traces.forEach(function (tr) {
      var sNode = document.createElement('div');
      sNode.className = 'ac-timeline-step is-tool';
      var outText = '';
      try {
        outText = typeof tr.result === 'string' ? tr.result : JSON.stringify(tr.result, null, 2);
      } catch (e) {
        outText = String(tr.result || '');
      }
      if (outText.length > 1200) outText = outText.slice(0, 1200) + '…';
      var isErr = tr.status === 'error';
      var durTxt = tr.duration_ms != null ? (' · ' + tr.duration_ms + 'ms') : '';
      var argHtml = tr.arguments ? ('<details style="margin-bottom:4px;"><summary style="font-size:11px;opacity:.7;cursor:pointer;">入参</summary><pre class="ac-timeline-tool-pre">' + esc(String(tr.arguments).slice(0, 500)) + '</pre></details>') : '';
      sNode.innerHTML =
        '<div class="ac-timeline-step-head"><strong> ' + esc(tr.name || 'tool') + '</strong><span class="' + (isErr ? 'is-err' : 'is-ok') + '">' + (isErr ? '异常' : '已完成') + esc(durTxt) + '</span></div>' +
        argHtml +
        '<pre class="ac-timeline-tool-pre">' + esc(outText) + '</pre>';
      body.appendChild(sNode);
    });

    det.appendChild(body);
    return det;
  }

  bindGlobalBridge();

  global.AiChatHtmlCard = {
    hasExecutableHtml: hasExecutableHtml,
    hasUnclosedHtmlBlock: hasUnclosedHtmlBlock,
    renderExecutableHtmlMessage: renderExecutableHtmlMessage,
    renderStructuredOpeningCard: renderStructuredOpeningCard,
    buildSandboxedSrcdoc: buildSandboxedSrcdoc,
    randomToken: randomToken,
    registerExternalFrame: registerExternalFrame,
    setHostSnapshotProvider: setHostSnapshotProvider,
    setWorldBookSyncHandler: setWorldBookSyncHandler,
    pushHostSnapshotAll: pushHostSnapshotAll,
    setPendingInteraction: setPendingInteraction,
    getPendingInteraction: getPendingInteraction,
    clearPendingInteraction: clearPendingInteraction,
    onPendingChange: onPendingChange,
    setHostBusy: setHostBusy,
    playIntroVideo: playIntroVideo,
    closeIntroVideo: closeIntroVideo,
    syncTopbarReplayBtn: syncTopbarReplayBtn,
    renderGreetingPickerModal: renderGreetingPickerModal,
    renderBranchTreeModal: renderBranchTreeModal,
    buildUnifiedTimeline: buildUnifiedTimeline
  };
})(typeof window !== 'undefined' ? window : globalThis);
