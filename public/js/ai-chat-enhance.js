/**
 * AI 聊天交互效率增强套件（window.AiChatEnhance）
 * 能力：
 *  - 侧边栏会话时间分组（置顶 / 今天 / 昨天 / 最近 7 天 / 更早）+ 置顶按钮 + 内联重命名
 *  - 多模态附件管理（选择 / Ctrl+V 粘贴截图 / 全窗拖拽投放 / 缩略图灯箱）
 *  - 消息引用回复条 + 收藏消息定位弹层 + 平滑跳转高亮
 *  - 会话内消息搜索条（Ctrl+F 高亮与上下跳）
 *  - 全局命令面板（Ctrl+K 检索会话 / 模型 / 角色 / 动作）
 *  - 输入框 / 斜杠快捷指令菜单
 *  - Web Speech 语音输入（特性探测，不支持自动隐藏）
 *  - 全局快捷键（Ctrl+K / Ctrl+Shift+O / Ctrl+B / Esc）
 */
(function (global) {
  'use strict';

  var MAX_IMAGES = 4;
  var MAX_IMAGE_BYTES = 5 * 1024 * 1024;
  var MAX_TEXT_FILES = 3;
  var MAX_TEXT_CHARS = 60000;
  var ALLOWED_TEXT_EXT = /\.(txt|md|markdown|json|csv|js|mjs|cjs|ts|tsx|jsx|py|html|htm|css|scss|sql|xml|yaml|yml|log|sh|go|rs|java|c|cpp|h)$/i;

  var hooks = null;
  var pendingAttachments = [];
  var currentQuote = null;
  var searchMatches = [];
  var searchCursor = -1;
  var cmdItems = [];
  var cmdCursor = 0;
  var slashItems = [];
  var slashCursor = 0;
  var recognition = null;
  var recognizing = false;

  var ICON_PIN = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>';
  var ICON_EDIT = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>';
  var ICON_TRASH = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>';
  var ICON_FOLDER = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>';
  var ICON_GROUP = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>';
  var ICON_MSG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';

  var SLASH_COMMANDS = [
    // 对话控制（18）
    { cmd: '/new', label: '新建对话', desc: '立即开始一段全新对话', action: 'newChat' },
    { cmd: '/send', label: '发送消息', desc: '发送指定文本给当前角色', usage: '<文本>', action: 'sendText' },
    { cmd: '/sendas', label: '模拟发言', desc: '以指定角色/旁白身份插入消息', usage: '<角色> <内容>', action: 'sendAs' },
    { cmd: '/sys', label: '系统备注', desc: '插入一条仅对 AI 生效的系统提示', usage: '<内容>', action: 'sysNote' },
    { cmd: '/continue', label: '继续生成', desc: '无缝续写最后一条 AI 回复', action: 'continue' },
    { cmd: '/regen', label: '重新生成', desc: '重新生成最后一条 AI 回复', action: 'regen' },
    { cmd: '/swipe', label: '切换候选', desc: '在当前楼层候选回复间切换', action: 'swipe' },
    { cmd: '/impersonate', label: '模仿用户', desc: '让 AI 替你拟写下一句发言', action: 'impersonate' },
    { cmd: '/stop', label: '停止生成', desc: '立即中止当前流式输出', action: 'stop' },
    { cmd: '/clear', label: '清空输入', desc: '清空输入框与待发附件', action: 'clearInput' },
    { cmd: '/rename', label: '重命名会话', desc: '修改当前会话标题', usage: '<新标题>', action: 'renameConv' },
    { cmd: '/fork', label: '创建分支', desc: '从最新消息开辟平行剧情线', action: 'fork' },
    { cmd: '/branch', label: '分支路线图', desc: '打开交互式 SVG 剧情分支树', action: 'openBranch' },
    { cmd: '/hide', label: '隐藏楼层', desc: '将最近一条消息设为对 AI 隐藏', action: 'hideLast' },
    { cmd: '/unhide', label: '取消隐藏', desc: '恢复最近隐藏消息参与上下文', action: 'unhideLast' },
    { cmd: '/del', label: '删除末条', desc: '删除最新一条消息', action: 'deleteLast' },
    { cmd: '/rewind', label: '回溯对话', desc: '打开批量/回溯选择模式', action: 'toggleBatch' },
    { cmd: '/compress', label: '压缩历史', desc: '总结较早消息节省上下文', action: 'compress' },
    // 书签与批量（3）
    { cmd: '/bookmark', label: '添加书签', desc: '为当前楼层创建命名书签', usage: '<书签名>', action: 'addBookmark' },
    { cmd: '/bookmarks', label: '书签列表', desc: '查看并跳转本会话楼层书签', action: 'openBookmarks' },
    { cmd: '/batch', label: '批量编辑', desc: '进入多选批量隐藏/删除/导出模式', action: 'toggleBatch' },
    // 设定、变量与预设（12）
    { cmd: '/var', label: '查看变量', desc: '打开会话变量数值面板', action: 'openVars' },
    { cmd: '/setvar', label: '设置变量', desc: '设置变量值（例 /setvar hp 100）', usage: '<键> <值>', action: 'setVar' },
    { cmd: '/getvar', label: '读取变量', desc: '查询指定会话变量当前值', usage: '<键>', action: 'getVar' },
    { cmd: '/incvar', label: '变量加一', desc: '将指定数值变量 +1', usage: '<键>', action: 'incVar' },
    { cmd: '/decvar', label: '变量减一', desc: '将指定数值变量 -1', usage: '<键>', action: 'decVar' },
    { cmd: '/addvar', label: '变量累加', desc: '将指定数值变量增加 delta', usage: '<键> <增量>', action: 'addVar' },
    { cmd: '/vars', label: '全部变量', desc: '列出当前分支全部变量', action: 'openVars' },
    { cmd: '/note', label: '作者注释', desc: '打开作者注释与深度设置', action: 'openNote' },
    { cmd: '/persona', label: '切换人设', desc: '打开玩家人设管理弹窗', action: 'openPersona' },
    { cmd: '/role', label: '切换角色', desc: '打开角色卡选择器（含3D展台）', action: 'openRole' },
    { cmd: '/model', label: '切换模型', desc: '选择当前会话模型（支持4协议）', action: 'openModel' },
    { cmd: '/preset', label: '上下文预设', desc: '打开模型/预设动态上下文面板', action: 'openToken' },
    { cmd: '/stpreset', label: 'ST 预设导入', desc: '导入/管理 SillyTavern 预设 JSON', action: 'openStPreset' },
    { cmd: '/context', label: '上下文预览', desc: '查看真实 Prompt 与世界书命中楼层', action: 'openContext' },
    { cmd: '/wb', label: '世界书面板', desc: '打开实时合并世界书管理面板', action: 'openWorldBook' },
    { cmd: '/trigger', label: '试算触发', desc: '模拟一句台词检测世界书命中', usage: '<测试句>', action: 'triggerTest' },
    // 工具、多模态与数据（11）
    { cmd: '/roll', label: '安全掷骰', desc: '掷出 NdM 骰子（例 /roll 1d20）', usage: '<NdM>', action: 'rollDice' },
    { cmd: '/pick', label: '随机抽取', desc: '从逗号分隔列表中随机选一项', usage: '<A,B,C>', action: 'pickRandom' },
    { cmd: '/image', label: '生成图片', desc: '打开聊天内联场景生图', action: 'genImage' },
    { cmd: '/img', label: '快速生图', desc: '/image 的简写别名', action: 'genImage' },
    { cmd: '/illust', label: '段间插图', desc: '管理自动剧情插图与单张重绘', action: 'openIllust' },
    { cmd: '/tts', label: '朗读设置', desc: '配置 Edge/SoVITS/ElevenLabs 或浏览器朗读', action: 'openTts' },
    { cmd: '/vn', label: '视觉小说模式', desc: '切换 VN 沉浸立绘对话模式', action: 'toggleVn' },
    { cmd: '/hud', label: '剧情状态栏', desc: '开关 RPG 轻量化状态 HUD', action: 'toggleHud' },
    { cmd: '/translate', label: '翻译消息', desc: '翻译最新回复（不污染原文）', action: 'translateLast' },
    { cmd: '/gallery', label: '统一图库', desc: '浏览头像/表情/插图/生图资产', action: 'openGallery' },
    { cmd: '/export', label: '导出对话', desc: '导出当前会话记录', action: 'exportChat' },
    { cmd: '/prompt', label: '提示词库', desc: '从提示词库插入模板', action: 'openPrompt' },
    { cmd: '/search', label: '搜索对话', desc: '打开会话内全文搜索', action: 'openSearch' },
    { cmd: '/help', label: '使用指南', desc: '打开 AI 聊天 Q&A 与故障排查', action: 'openHelp' }
  ];

  function $(id) { return document.getElementById(id); }

  function toast(msg, type) {
    if (typeof global.showToast === 'function') global.showToast(msg, type);
  }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function parseConvTime(v) {
    if (!v) return 0;
    var s = String(v).replace(' ', 'T');
    var d = new Date(s);
    if (isNaN(d.getTime())) d = new Date(s + 'Z');
    return isNaN(d.getTime()) ? 0 : d.getTime();
  }

  // ============ 1. 侧边栏会话时间分组 + 置顶 + 内联重命名 ============

  function groupBucket(c) {
    if (c.status === 'pinned') return '置顶';
    var ts = parseConvTime(c.updated_at);
    if (!ts) return '更早';
    var now = new Date();
    var startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var dayMs = 86400000;
    if (ts >= startToday) return '今天';
    if (ts >= startToday - dayMs) return '昨天';
    if (ts >= startToday - 7 * dayMs) return '最近 7 天';
    return '更早';
  }

  function startInlineRename(itemEl, c, onRename) {
    if (itemEl.classList.contains('is-renaming')) return;
    var titleEl = itemEl.querySelector('.ac-conv-title-sm');
    if (!titleEl) return;
    itemEl.classList.add('is-renaming');
    var oldTitle = c.title || '新对话';
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'ac-conv-rename-input';
    input.value = oldTitle;
    input.maxLength = 100;
    titleEl.style.display = 'none';
    itemEl.insertBefore(input, titleEl);
    input.focus();
    input.select();

    var done = false;
    function finish(save) {
      if (done) return;
      done = true;
      var nextVal = input.value.trim();
      input.remove();
      titleEl.style.display = '';
      itemEl.classList.remove('is-renaming');
      if (save && nextVal && nextVal !== oldTitle && typeof onRename === 'function') {
        onRename(c, nextVal);
      }
    }
    input.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('click', function (e) { e.stopPropagation(); });
    input.addEventListener('blur', function () { finish(true); });
  }

  function renderGroupedConversations(container, list, currentConvId, callbacks) {
    if (!container) return;
    var cb = callbacks || {};
    container.innerHTML = '';
    if (!list || !list.length) {
      container.innerHTML = '<div class="ac-conv-empty">暂无会话，点击上方「新对话」开始</div>';
      return;
    }

    var order = ['置顶', '今天', '昨天', '最近 7 天', '更早'];
    var buckets = {};
    order.forEach(function (k) { buckets[k] = []; });
    list.forEach(function (c) {
      var b = groupBucket(c);
      if (!buckets[b]) buckets[b] = [];
      buckets[b].push(c);
    });

    order.forEach(function (label) {
      var rows = buckets[label];
      if (!rows || !rows.length) return;
      var head = document.createElement('div');
      head.className = 'ac-conv-group-label';
      head.textContent = label === '置顶' ? '置顶会话' : label;
      container.appendChild(head);

      rows.forEach(function (c) {
        var isPinned = c.status === 'pinned';
        var item = document.createElement('div');
        item.className = 'ac-conv-item' + (currentConvId === c.id ? ' active' : '') + (isPinned ? ' is-pinned' : '');
        item.setAttribute('tabindex', '0');

        var icon = document.createElement('span');
        icon.className = 'ac-conv-icon';
        icon.innerHTML = c.is_group ? ICON_GROUP : (isPinned ? ICON_PIN : ICON_MSG);
        item.appendChild(icon);

        var title = document.createElement('span');
        title.className = 'ac-conv-title-sm';
        title.textContent = c.title || (c.is_group ? '新群聊' : '新对话');
        item.appendChild(title);

        var acts = document.createElement('span');
        acts.className = 'ac-conv-item-acts';

        var pinBtn = document.createElement('button');
        pinBtn.type = 'button';
        pinBtn.className = 'ac-conv-act-btn ac-conv-pin' + (isPinned ? ' is-active' : '');
        pinBtn.title = isPinned ? '取消置顶' : '置顶会话';
        pinBtn.innerHTML = ICON_PIN;
        pinBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          if (cb.onPin) cb.onPin(c, !isPinned);
        });
        acts.appendChild(pinBtn);

        var renBtn = document.createElement('button');
        renBtn.type = 'button';
        renBtn.className = 'ac-conv-act-btn ac-conv-rename';
        renBtn.title = '重命名';
        renBtn.innerHTML = ICON_EDIT;
        renBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          startInlineRename(item, c, cb.onRename);
        });
        acts.appendChild(renBtn);

        if (cb.onFolder) {
          var fldBtn = document.createElement('button');
          fldBtn.type = 'button';
          fldBtn.className = 'ac-conv-act-btn ac-conv-folder';
          fldBtn.title = '移动到文件夹';
          fldBtn.setAttribute('aria-label', '移动到文件夹');
          fldBtn.innerHTML = ICON_FOLDER;
          fldBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            cb.onFolder(c);
          });
          acts.appendChild(fldBtn);
        }

        var delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'ac-conv-act-btn ac-conv-del';
        delBtn.title = '删除会话';
        delBtn.innerHTML = ICON_TRASH;
        delBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          if (cb.onDelete) cb.onDelete(c);
        });
        acts.appendChild(delBtn);

        item.appendChild(acts);
        item.addEventListener('click', function () {
          if (item.classList.contains('is-renaming')) return;
          if (cb.onSelect) cb.onSelect(c.id);
        });
        item.addEventListener('dblclick', function () {
          startInlineRename(item, c, cb.onRename);
        });
        container.appendChild(item);
      });
    });
  }

  // ============ 2. 多模态附件（图片上传 + 文本文件读取 + 粘贴/拖拽 + 灯箱） ============

  function formatSize(bytes) {
    var b = Number(bytes) || 0;
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1024 / 1024).toFixed(1) + ' MB';
  }

  function renderAttachBar() {
    var bar = $('acAttachBar');
    if (!bar) return;
    if (!pendingAttachments.length) {
      bar.hidden = true;
      bar.innerHTML = '';
      return;
    }
    bar.hidden = false;
    bar.innerHTML = '';
    pendingAttachments.forEach(function (att, idx) {
      var chip = document.createElement('div');
      chip.className = 'ac-attach-chip' + (att.uploading ? ' is-loading' : '');
      if (att.type === 'image') {
        var img = document.createElement('img');
        img.src = att.previewUrl || att.url || '';
        img.alt = att.name || '图片';
        chip.appendChild(img);
        if (att.uploading) {
          var spin = document.createElement('span');
          spin.className = 'ac-attach-spin';
          chip.appendChild(spin);
        }
      } else {
        var info = document.createElement('div');
        info.className = 'ac-attach-file-meta';
        info.innerHTML = '<strong>' + esc(att.name) + '</strong><span>' + formatSize(att.size) + '</span>';
        chip.appendChild(info);
      }
      var rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'ac-attach-rm';
      rm.title = '移除';
      rm.textContent = '×';
      rm.addEventListener('click', function () {
        pendingAttachments.splice(idx, 1);
        renderAttachBar();
      });
      chip.appendChild(rm);
      bar.appendChild(chip);
    });
  }

  function uploadImageFile(file) {
    var imgCount = pendingAttachments.filter(function (a) { return a.type === 'image'; }).length;
    if (imgCount >= MAX_IMAGES) {
      toast('单条消息最多附加 ' + MAX_IMAGES + ' 张图片', 'warning');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      toast('单张图片不能超过 5MB', 'warning');
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var dataUrl = String(reader.result || '');
      var entry = { type: 'image', name: file.name || 'image.png', previewUrl: dataUrl, uploading: true, size: file.size };
      pendingAttachments.push(entry);
      renderAttachBar();

      var csrf = hooks && hooks.getCsrfToken ? hooks.getCsrfToken() : '';
      fetch('/ai-chat/api/attachments', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: JSON.stringify({ dataUrl: dataUrl, name: file.name || 'image.png' })
      })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, json: j }; }); })
        .then(function (res) {
          if (!res.ok || !res.json.success) {
            throw new Error((res.json && res.json.error) || '图片上传失败');
          }
          entry.uploading = false;
          entry.filename = res.json.data.filename;
          entry.url = res.json.data.url;
          entry.mime = res.json.data.mime;
          entry.size = res.json.data.size;
          renderAttachBar();
        })
        .catch(function (err) {
          pendingAttachments = pendingAttachments.filter(function (x) { return x !== entry; });
          renderAttachBar();
          toast(err.message || '图片上传失败', 'error');
        });
    };
    reader.readAsDataURL(file);
  }

  function readTextAttachment(file) {
    var fileCount = pendingAttachments.filter(function (a) { return a.type === 'file'; }).length;
    if (fileCount >= MAX_TEXT_FILES) {
      toast('单条消息最多附加 ' + MAX_TEXT_FILES + ' 个文本文件', 'warning');
      return;
    }
    if (file.size > 200 * 1024) {
      toast('文本/代码文件请控制在 200KB 以内', 'warning');
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var text = String(reader.result || '');
      if (text.length > MAX_TEXT_CHARS) {
        text = text.slice(0, MAX_TEXT_CHARS);
        toast('文件过长，已自动截取前 60,000 字符', 'warning');
      }
      pendingAttachments.push({
        type: 'file',
        name: file.name || 'file.txt',
        size: file.size,
        text: text,
        uploading: false
      });
      renderAttachBar();
    };
    reader.readAsText(file);
  }

  function handleFiles(fileList) {
    if (!fileList || !fileList.length) return;
    Array.prototype.forEach.call(fileList, function (f) {
      if (f.type && f.type.indexOf('image/') === 0) {
        uploadImageFile(f);
      } else if (ALLOWED_TEXT_EXT.test(f.name || '') || (f.type && f.type.indexOf('text/') === 0)) {
        readTextAttachment(f);
      } else {
        toast('暂不支持该文件格式：' + (f.name || ''), 'warning');
      }
    });
  }

  function getPendingAttachments() {
    var uploading = pendingAttachments.some(function (a) { return a.uploading; });
    if (uploading) return { uploading: true, items: [] };
    return {
      uploading: false,
      items: pendingAttachments.map(function (a) {
        if (a.type === 'image') {
          return { type: 'image', filename: a.filename, name: a.name, url: a.url, mime: a.mime, size: a.size };
        }
        return { type: 'file', name: a.name, size: a.size, text: a.text };
      })
    };
  }

  function clearPendingAttachments() {
    pendingAttachments = [];
    renderAttachBar();
  }

  function openImageLightbox(url, caption) {
    var box = $('acImgLightbox');
    if (!box) return;
    var img = $('acLightboxImg');
    var cap = $('acLightboxCap');
    if (img) img.src = url;
    if (cap) cap.textContent = caption || '';
    box.hidden = false;
  }

  function closeImageLightbox() {
    var box = $('acImgLightbox');
    if (box) box.hidden = true;
  }

  // ============ 3. 引用回复 & 收藏导航 ============

  function setQuote(msg) {
    if (!msg) { clearQuote(); return; }
    currentQuote = {
      id: msg.id,
      role: msg.role,
      excerpt: String(msg.content || '').replace(/\s+/g, ' ').trim().slice(0, 120)
    };
    var bar = $('acQuoteBar');
    var textEl = $('acQuoteText');
    if (bar && textEl) {
      textEl.textContent = (msg.role === 'assistant' ? '引用 AI：' : '引用我：') + currentQuote.excerpt;
      bar.hidden = false;
    }
    var input = $('acInput');
    if (input) input.focus();
  }

  function clearQuote() {
    currentQuote = null;
    var bar = $('acQuoteBar');
    if (bar) bar.hidden = true;
  }

  function getQuote() {
    return currentQuote;
  }

  function scrollToMessage(msgId) {
    var target = document.querySelector('.ac-msg[data-id="' + msgId + '"]');
    if (!target) {
      toast('未在当前分支中找到该消息', 'warning');
      return;
    }
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.remove('ac-msg-flash');
    // 强制重排以重放高亮闪烁
    target.getBoundingClientRect();
    target.classList.add('ac-msg-flash');
  }

  function openPinnedModal(messages) {
    var overlay = $('acPinnedModal');
    var listEl = $('acPinnedList');
    if (!overlay || !listEl) return;
    var pinned = (messages || []).filter(function (m) { return Number(m.is_pinned) === 1; });
    listEl.innerHTML = '';
    if (!pinned.length) {
      listEl.innerHTML = '<div class="ac-conv-empty">暂无收藏消息，在任意消息底部点击「收藏」即可添加</div>';
    } else {
      pinned.forEach(function (m) {
        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'ac-pinned-item';
        var excerpt = String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 140);
        row.innerHTML = '<span class="ac-pinned-role">' + (m.role === 'assistant' ? 'AI' : '我') + '</span>' +
          '<span class="ac-pinned-text">' + esc(excerpt || '[图片/附件]') + '</span>';
        row.addEventListener('click', function () {
          overlay.hidden = true;
          scrollToMessage(m.id);
        });
        listEl.appendChild(row);
      });
    }
    overlay.hidden = false;
  }

  // ============ 4. 会话内搜索 ============

  function clearSearchHighlights() {
    document.querySelectorAll('.ac-msg.is-search-hit, .ac-msg.is-search-active').forEach(function (el) {
      el.classList.remove('is-search-hit', 'is-search-active');
    });
    searchMatches = [];
    searchCursor = -1;
  }

  function updateSearchCount() {
    var cnt = $('acInChatSearchCount');
    if (!cnt) return;
    cnt.textContent = searchMatches.length ? ((searchCursor + 1) + ' / ' + searchMatches.length) : '0 / 0';
  }

  function runInChatSearch(query) {
    clearSearchHighlights();
    var q = String(query || '').trim().toLowerCase();
    if (!q) { updateSearchCount(); return; }
    document.querySelectorAll('.ac-msg').forEach(function (el) {
      var content = el.querySelector('.ac-msg-content');
      if (content && String(content.textContent || '').toLowerCase().indexOf(q) !== -1) {
        el.classList.add('is-search-hit');
        searchMatches.push(el);
      }
    });
    if (searchMatches.length) {
      searchCursor = 0;
      focusSearchMatch(0);
    } else {
      updateSearchCount();
    }
  }

  function focusSearchMatch(idx) {
    if (!searchMatches.length) return;
    document.querySelectorAll('.ac-msg.is-search-active').forEach(function (el) {
      el.classList.remove('is-search-active');
    });
    searchCursor = (idx + searchMatches.length) % searchMatches.length;
    var el = searchMatches[searchCursor];
    el.classList.add('is-search-active');
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    updateSearchCount();
  }

  function toggleInChatSearch(force) {
    var bar = $('acInChatSearch');
    var input = $('acInChatSearchInput');
    if (!bar) return;
    var open = force === undefined ? bar.hidden : Boolean(force);
    bar.hidden = !open;
    if (open && input) {
      input.focus();
      input.select();
      if (input.value) runInChatSearch(input.value);
    } else {
      clearSearchHighlights();
    }
  }

  // ============ 5. Ctrl+K 全局命令面板 ============

  function buildCmdCatalog(query) {
    var q = String(query || '').trim().toLowerCase();
    var st = hooks && hooks.getState ? hooks.getState() : { conversations: [], models: [], roles: [] };
    var out = [];

    var quickActions = [
      { group: '快捷操作', title: '新建对话', hint: 'Ctrl+Shift+O', run: function () { hooks.onAction('newChat'); } },
      { group: '快捷操作', title: '新建群聊', hint: '多角色对话', run: function () { hooks.onAction('newGroup'); } },
      { group: '快捷操作', title: '折叠 / 展开侧边栏', hint: 'Ctrl+B', run: function () { hooks.onAction('toggleSidebar'); } },
      { group: '快捷操作', title: '切换深色 / 浅色主题', hint: '外观', run: function () { hooks.onAction('toggleTheme'); } },
      { group: '快捷操作', title: '管理我的 API 模型', hint: '配置 Key', run: function () { hooks.onAction('openMyModels'); } },
      { group: '快捷操作', title: '外观设置面板', hint: '配色 / 气泡 / 字体', run: function () { hooks.onAction('openAppearance'); } },
      { group: '快捷操作', title: '预览上下文', hint: 'Token 与世界书诊断', run: function () { hooks.onAction('contextPreview'); } },
      { group: '快捷操作', title: '导出当前对话', hint: 'JSON', run: function () { hooks.onAction('exportChat'); } }
    ];
    quickActions.forEach(function (a) { out.push(a); });

    (st.conversations || []).slice(0, 25).forEach(function (c) {
      out.push({
        group: '会话',
        title: c.title || (c.is_group ? '新群聊' : '新对话'),
        hint: c.status === 'pinned' ? '已置顶' : (c.is_group ? '群聊' : '切换会话'),
        run: function () { hooks.onAction('selectConv', c.id); }
      });
    });

    (st.roles || []).slice(0, 20).forEach(function (r) {
      out.push({
        group: '角色',
        title: r.name,
        hint: r.is_official ? '官方角色' : '我的角色',
        run: function () { hooks.onAction('startRole', r.id); }
      });
    });

    if (!q) return out.slice(0, 18);
    return out.filter(function (item) {
      return (item.title + ' ' + item.group + ' ' + item.hint).toLowerCase().indexOf(q) !== -1;
    }).slice(0, 24);
  }

  function renderCmdList() {
    var listEl = $('acCmdList');
    if (!listEl) return;
    listEl.innerHTML = '';
    if (!cmdItems.length) {
      listEl.innerHTML = '<div class="ac-cmd-empty">未找到匹配项</div>';
      return;
    }
    var lastGroup = '';
    cmdItems.forEach(function (item, idx) {
      if (item.group !== lastGroup) {
        lastGroup = item.group;
        var g = document.createElement('div');
        g.className = 'ac-cmd-group';
        g.textContent = lastGroup;
        listEl.appendChild(g);
      }
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'ac-cmd-item' + (idx === cmdCursor ? ' active' : '');
      row.innerHTML = '<span class="ac-cmd-title">' + esc(item.title) + '</span><span class="ac-cmd-hint">' + esc(item.hint) + '</span>';
      row.addEventListener('mouseenter', function () {
        cmdCursor = idx;
        renderCmdList();
      });
      row.addEventListener('click', function () {
        closeCmdPalette();
        item.run();
      });
      listEl.appendChild(row);
    });
  }

  function openCmdPalette() {
    var overlay = $('acCmdPalette');
    var input = $('acCmdInput');
    if (!overlay || !input) return;
    overlay.hidden = false;
    input.value = '';
    cmdCursor = 0;
    cmdItems = buildCmdCatalog('');
    renderCmdList();
    setTimeout(function () { input.focus(); }, 10);
  }

  function closeCmdPalette() {
    var overlay = $('acCmdPalette');
    if (overlay) overlay.hidden = true;
  }

  // ============ 6. 输入框 / 斜杠指令菜单 ============

  function updateSlashMenu() {
    var input = $('acInput');
    var menu = $('acSlashMenu');
    if (!input || !menu) return;
    var val = input.value;
    if (!val || val[0] !== '/' || val.indexOf('\n') !== -1 || val.indexOf(' ') !== -1) {
      menu.hidden = true;
      slashItems = [];
      return;
    }
    var q = val.toLowerCase();
    slashItems = SLASH_COMMANDS.filter(function (c) {
      return c.cmd.indexOf(q) === 0 || c.label.indexOf(q.slice(1)) !== -1;
    });
    if (!slashItems.length) {
      menu.hidden = true;
      return;
    }
    if (slashCursor >= slashItems.length) slashCursor = 0;
    menu.hidden = false;
    menu.innerHTML = '';
    slashItems.forEach(function (c, idx) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ac-slash-item' + (idx === slashCursor ? ' active' : '');
      btn.innerHTML = '<code>' + esc(c.cmd) + '</code><strong>' + esc(c.label) + '</strong><span>' + esc(c.desc) + '</span>';
      btn.addEventListener('mousedown', function (e) {
        e.preventDefault();
        executeSlash(c);
      });
      menu.appendChild(btn);
    });
  }

  function executeSlash(cmd) {
    var input = $('acInput');
    var menu = $('acSlashMenu');
    if (menu) menu.hidden = true;
    slashItems = [];
    if (cmd.action === 'clearInput') {
      if (input) { input.value = ''; input.style.height = ''; }
      clearPendingAttachments();
      clearQuote();
      return;
    }
    if (cmd.usage && input) {
      input.value = cmd.cmd + ' ';
      input.focus();
      try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) { /* ignore */ }
      return;
    }
    if (input) input.value = '';
    if (hooks && hooks.onAction) hooks.onAction(cmd.action, { args: '', raw: cmd.cmd });
  }

  function tryExecuteTypedSlash(rawText) {
    var text = String(rawText || '').trim();
    if (!text || text[0] !== '/') return false;
    var m = text.match(/^(\/[a-z0-9_-]+)(?:\s+([\s\S]*))?$/i);
    if (!m) return false;
    var head = m[1].toLowerCase();
    var args = (m[2] || '').trim();
    var found = null;
    for (var i = 0; i < SLASH_COMMANDS.length; i++) {
      if (SLASH_COMMANDS[i].cmd.toLowerCase() === head) {
        found = SLASH_COMMANDS[i];
        break;
      }
    }
    if (!found) return false;
    var menu = $('acSlashMenu');
    if (menu) menu.hidden = true;
    slashItems = [];
    var input = $('acInput');
    if (input) { input.value = ''; input.style.height = ''; }
    if (found.action === 'clearInput') {
      clearPendingAttachments();
      clearQuote();
      return true;
    }
    if (hooks && hooks.onAction) hooks.onAction(found.action, { args: args, raw: text, cmd: found.cmd });
    return true;
  }

  function handleSlashKeydown(e) {
    var menu = $('acSlashMenu');
    if (!menu || menu.hidden || !slashItems.length) return false;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      slashCursor = (slashCursor + 1) % slashItems.length;
      updateSlashMenu();
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      slashCursor = (slashCursor - 1 + slashItems.length) % slashItems.length;
      updateSlashMenu();
      return true;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      executeSlash(slashItems[slashCursor]);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      menu.hidden = true;
      slashItems = [];
      return true;
    }
    return false;
  }

  // ============ 7. 语音输入（Web Speech API） ============

  function initVoiceInput() {
    var btn = $('acVoiceBtn');
    if (!btn) return;
    var SR = global.SpeechRecognition || global.webkitSpeechRecognition;
    if (!SR) {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;
    btn.addEventListener('click', function () {
      if (recognizing && recognition) {
        recognition.stop();
        return;
      }
      var input = $('acInput');
      recognition = new SR();
      recognition.lang = 'zh-CN';
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.onstart = function () {
        recognizing = true;
        btn.classList.add('is-recording');
        btn.title = '正在听写…点击停止';
      };
      recognition.onresult = function (ev) {
        var text = '';
        for (var i = ev.resultIndex; i < ev.results.length; i++) {
          if (ev.results[i][0]) text += ev.results[i][0].transcript;
        }
        if (text && input) {
          input.value = (input.value ? input.value + ' ' : '') + text;
          input.dispatchEvent(new Event('input'));
          input.focus();
        }
      };
      recognition.onerror = function () {
        toast('语音识别失败，请检查麦克风权限', 'warning');
      };
      recognition.onend = function () {
        recognizing = false;
        btn.classList.remove('is-recording');
        btn.title = '语音输入';
      };
      try {
        recognition.start();
      } catch (e) {
        recognizing = false;
        btn.classList.remove('is-recording');
      }
    });
  }

  // ============ 初始化 ============

  function init(configHooks) {
    hooks = configHooks || {};

    // 附件按钮 + 文件选择
    var attachBtn = $('acAttachBtn');
    var attachInput = $('acAttachInput');
    if (attachBtn && attachInput) {
      attachBtn.addEventListener('click', function () { attachInput.click(); });
      attachInput.addEventListener('change', function () {
        handleFiles(attachInput.files);
        attachInput.value = '';
      });
    }

    // 剪贴板粘贴图片
    var input = $('acInput');
    if (input) {
      input.addEventListener('paste', function (e) {
        var items = e.clipboardData && e.clipboardData.items;
        if (!items) return;
        var files = [];
        for (var i = 0; i < items.length; i++) {
          if (items[i].type && items[i].type.indexOf('image/') === 0) {
            var f = items[i].getAsFile();
            if (f) files.push(f);
          }
        }
        if (files.length) {
          e.preventDefault();
          handleFiles(files);
        }
      });
      input.addEventListener('input', updateSlashMenu);
    }

    // 全窗拖拽上传
    var app = $('acApp');
    var dropOverlay = $('acDropOverlay');
    var dragDepth = 0;
    if (app && dropOverlay) {
      app.addEventListener('dragenter', function (e) {
        if (!e.dataTransfer || !e.dataTransfer.types || Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') === -1) return;
        e.preventDefault();
        dragDepth++;
        dropOverlay.hidden = false;
      });
      app.addEventListener('dragover', function (e) {
        if (!e.dataTransfer || !e.dataTransfer.types || Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') === -1) return;
        e.preventDefault();
      });
      app.addEventListener('dragleave', function () {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) dropOverlay.hidden = true;
      });
      app.addEventListener('drop', function (e) {
        e.preventDefault();
        dragDepth = 0;
        dropOverlay.hidden = true;
        if (e.dataTransfer && e.dataTransfer.files) handleFiles(e.dataTransfer.files);
      });
    }

    // 灯箱关闭
    var lb = $('acImgLightbox');
    if (lb) {
      lb.addEventListener('click', closeImageLightbox);
    }

    // 引用条关闭
    var qClose = $('acQuoteClose');
    if (qClose) qClose.addEventListener('click', clearQuote);

    // 收藏弹窗关闭
    var pinModal = $('acPinnedModal');
    if (pinModal) {
      pinModal.addEventListener('click', function (e) {
        if (e.target === pinModal) pinModal.hidden = true;
      });
    }

    // 会话内搜索事件
    var sInput = $('acInChatSearchInput');
    var sPrev = $('acInChatSearchPrev');
    var sNext = $('acInChatSearchNext');
    var sClose = $('acInChatSearchClose');
    if (sInput) {
      sInput.addEventListener('input', function () { runInChatSearch(sInput.value); });
      sInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          focusSearchMatch(e.shiftKey ? searchCursor - 1 : searchCursor + 1);
        } else if (e.key === 'Escape') {
          toggleInChatSearch(false);
        }
      });
    }
    if (sPrev) sPrev.addEventListener('click', function () { focusSearchMatch(searchCursor - 1); });
    if (sNext) sNext.addEventListener('click', function () { focusSearchMatch(searchCursor + 1); });
    if (sClose) sClose.addEventListener('click', function () { toggleInChatSearch(false); });

    // 命令面板事件
    var cmdOverlay = $('acCmdPalette');
    var cmdInput = $('acCmdInput');
    if (cmdOverlay) {
      cmdOverlay.addEventListener('click', function (e) {
        if (e.target === cmdOverlay) closeCmdPalette();
      });
    }
    if (cmdInput) {
      cmdInput.addEventListener('input', function () {
        cmdCursor = 0;
        cmdItems = buildCmdCatalog(cmdInput.value);
        renderCmdList();
      });
      cmdInput.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (cmdItems.length) { cmdCursor = (cmdCursor + 1) % cmdItems.length; renderCmdList(); }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (cmdItems.length) { cmdCursor = (cmdCursor - 1 + cmdItems.length) % cmdItems.length; renderCmdList(); }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          if (cmdItems[cmdCursor]) {
            var fn = cmdItems[cmdCursor].run;
            closeCmdPalette();
            fn();
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closeCmdPalette();
        }
      });
    }

    // 全局快捷键
    document.addEventListener('keydown', function (e) {
      var mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        var co = $('acCmdPalette');
        if (co && !co.hidden) closeCmdPalette();
        else openCmdPalette();
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        if (hooks.onAction) hooks.onAction('newChat');
        return;
      }
      if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        if (hooks.onAction) hooks.onAction('toggleSidebar');
        return;
      }
      if (mod && e.key.toLowerCase() === 'f') {
        var active = document.activeElement;
        var inInput = active && (active.tagName === 'TEXTAREA' || (active.tagName === 'INPUT' && active.id !== 'acInChatSearchInput'));
        if (!inInput) {
          e.preventDefault();
          toggleInChatSearch(true);
        }
      }
      if (e.key === 'Escape') {
        if (lb && !lb.hidden) { closeImageLightbox(); return; }
        var co2 = $('acCmdPalette');
        if (co2 && !co2.hidden) { closeCmdPalette(); return; }
        var pm = $('acPinnedModal');
        if (pm && !pm.hidden) { pm.hidden = true; return; }
        if (global.AiChatRenderer) {
          var dr = $('acArtifactDrawer');
          if (dr && !dr.hidden) { global.AiChatRenderer.closeArtifact(); return; }
        }
      }
    });

    initVoiceInput();
  }

  global.AiChatEnhance = {
    init: init,
    renderGroupedConversations: renderGroupedConversations,
    getPendingAttachments: getPendingAttachments,
    clearPendingAttachments: clearPendingAttachments,
    openImageLightbox: openImageLightbox,
    setQuote: setQuote,
    clearQuote: clearQuote,
    getQuote: getQuote,
    scrollToMessage: scrollToMessage,
    openPinnedModal: openPinnedModal,
    toggleInChatSearch: toggleInChatSearch,
    openCmdPalette: openCmdPalette,
    closeCmdPalette: closeCmdPalette,
    handleSlashKeydown: handleSlashKeydown,
    tryExecuteTypedSlash: tryExecuteTypedSlash,
    SLASH_COMMANDS: SLASH_COMMANDS,
    formatSize: formatSize
  };
})(window);
