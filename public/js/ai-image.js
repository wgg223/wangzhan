/**
 * AI 图片生成标准工作室交互（Phase A + B + C 全量版）
 * 依赖 /js/utils.js（escapeHtml / showToast / csrfFetch）与 /js/ai-image-workspace-nav.js
 * 数据来自 #ai-image-data JSON（服务端渲染）
 */
(function () {
  'use strict';

  var dataEl = document.getElementById('ai-image-data');
  if (!dataEl) return;
  var data = JSON.parse(dataEl.textContent || '{}');
  var providers = data.providers || [];
  var prompts = data.prompts || [];
  var sizeMatrix = data.sizeMatrix || {};
  var canPickPrompt = Boolean(data.canPickPrompt);
  var canShare = Boolean(data.canShare);
  var canShareLink = Boolean(data.canShareLink);
  var userKeySet = new Set(data.userKeys || []);
  var uiPrefs = data.uiPrefs || {};

  var MAX_CONCURRENT = 3;
  var activeTasks = [];      // [{ localId, taskId, prompt, provider, model, size, seed, startAt, timer, waitShown, cancelled }]
  var taskSeq = 1;
  var currentPage = 1;
  var totalPages = 1;
  var galleryView = (uiPrefs.gallery_view === 'list' || uiPrefs.gallery_view === 'masonry') ? uiPrefs.gallery_view : 'grid';
  var DRAFT_KEY = 'ai_image_draft_v1';
  var preEnhancePrompt = '';
  var galleryRecords = [];   // 当前页记录（供灯箱 ←/→ 切图、Remix）
  var selectedIds = new Set();
  var favOnly = false;
  var refPreviewObjectUrl = '';
  var currentRefUrl = '';    // 站内已有图片转参考图 URL
  var seedLocked = false;
  var activeRatio = '1:1';
  var activeQuality = '1k';
  var lastTaskForWait = null;

  var SURPRISE_PROMPTS = [
    '一只戴着宇航员头盔的橘猫漂浮在星云之间，柔光逆照，超高清细节，电影感构图，8k',
    '江南烟雨古镇夜景，红灯笼倒映在青石板河面，细雨朦胧，胶片质感，写实摄影',
    '赛博朋克风格未来书店，霓虹蓝紫灯带与木质书架交错，玻璃穹顶外是高楼与飞车，广角镜头',
    '极简主义奶油风客厅，落地窗洒入午后暖阳，亚麻沙发与绿植阴影，室内建筑摄影',
    '水晶玻璃打造的机械蝴蝶停在樱花枝上，微距镜头，浅景深，柔和春日光影，高细节渲染',
    '国风水墨山水之间有一座悬空仙亭，云海翻涌，金边晨曦，留白意境，艺术插画'
  ];

  var TAG_GROUPS = [
    { name: '光影', tags: ['电影感光影', '丁达尔效应', '柔和自然光', '霓虹赛博光', '黄金时刻逆光'] },
    { name: '镜头', tags: ['特写微距', '广角镜头', '浅景深虚化', '航拍俯视', '85mm 人像镜头'] },
    { name: '画质', tags: ['8K 超高清', '极致细节', '皮克斯质感', '胶片颗粒感', 'HDR 动态范围'] },
    { name: '氛围', tags: ['梦幻唯美', '史诗壮阔', '温馨治愈', '极简留白', '复古怀旧'] }
  ];

  var DEFAULT_NEG_PRESET = '低质量, 模糊, 过曝, 变形, 多余手指, 畸形肢体, 水印, 文字, 杂乱背景, 噪点';

  var els = {
    provider: document.getElementById('aiimgProvider'),
    model: document.getElementById('aiimgModel'),
    noKeyBanner: document.getElementById('aiimgNoKeyBanner'),
    noKeyJumpBtn: document.getElementById('aiimgNoKeyJumpBtn'),
    prompt: document.getElementById('aiimgPrompt'),
    promptCount: document.getElementById('aiimgPromptCount'),
    enhance: document.getElementById('aiimgEnhancePrompt'),
    undoEnhanceBtn: document.getElementById('aiimgUndoEnhanceBtn'),
    clearPromptBtn: document.getElementById('aiimgClearPromptBtn'),
    surpriseBtn: document.getElementById('aiimgSurpriseBtn'),
    pick: document.getElementById('aiimgPickPrompt'),
    savePresetQuickBtn: document.getElementById('aiimgSavePresetQuickBtn'),
    tagGroups: document.getElementById('aiimgTagGroups'),
    negWrap: document.getElementById('aiimgNegWrap'),
    negPrompt: document.getElementById('aiimgNegPrompt'),
    negCount: document.getElementById('aiimgNegCount'),
    negPresetBtn: document.getElementById('aiimgNegPresetBtn'),
    mode: document.getElementById('aiimgMode'),
    modeTabs: document.querySelectorAll('.aiimg-mode-tab'),
    size: document.getElementById('aiimgSize'),
    sizeBadge: document.getElementById('aiimgSizeBadge'),
    ratioGrid: document.getElementById('aiimgRatioGrid'),
    qualityPills: document.getElementById('aiimgQualityPills'),
    style: document.getElementById('aiimgStyle'),
    stylePills: document.getElementById('aiimgStylePills'),
    nWrap: document.getElementById('aiimgNWrap'),
    n: document.getElementById('aiimgN'),
    seed: document.getElementById('aiimgSeed'),
    seedLockBtn: document.getElementById('aiimgSeedLockBtn'),
    seedRandBtn: document.getElementById('aiimgSeedRandBtn'),
    refWrap: document.getElementById('aiimgRefWrap'),
    dropzone: document.getElementById('aiimgDropzone'),
    ref: document.getElementById('aiimgRef'),
    refHint: document.getElementById('aiimgRefHint'),
    refPreview: document.getElementById('aiimgRefPreview'),
    refPreviewImg: document.getElementById('aiimgRefPreviewImg'),
    refPreviewName: document.getElementById('aiimgRefPreviewName'),
    refRemove: document.getElementById('aiimgRefRemove'),
    generate: document.getElementById('aiimgGenerate'),
    generateHint: document.getElementById('aiimgGenerateHint'),
    queueBar: document.getElementById('aiimgQueueBar'),
    queueSummary: document.getElementById('aiimgQueueSummary'),
    results: document.getElementById('aiimgResults'),
    quota: document.getElementById('aiimgRemain'),
    history: document.getElementById('aiimgHistory'),
    pagination: document.getElementById('aiimgPagination'),
    historySearch: document.getElementById('aiimgHistorySearch'),
    historyStatus: document.getElementById('aiimgHistoryStatus'),
    historyProvider: document.getElementById('aiimgHistoryProvider'),
    historyFavOnlyBtn: document.getElementById('aiimgHistoryFavOnlyBtn'),
    viewGridBtn: document.getElementById('aiimgViewGridBtn'),
    viewMasonryBtn: document.getElementById('aiimgViewMasonryBtn'),
    viewListBtn: document.getElementById('aiimgViewListBtn'),
    batchDownloadBtn: document.getElementById('aiimgBatchDownloadBtn'),
    selectedDlCount: document.getElementById('aiimgSelectedDlCount'),
    batchDeleteBtn: document.getElementById('aiimgBatchDeleteBtn'),
    selectedCount: document.getElementById('aiimgSelectedCount'),
    keysCount: document.getElementById('aiimgKeysCount'),
    openKeysBtn: document.getElementById('aiimgOpenKeysBtn'),
    keysModalMask: document.getElementById('aiimgKeysModalMask'),
    keysModalClose: document.getElementById('aiimgKeysModalClose'),
    keySearch: document.getElementById('aiimgKeySearch'),
    keyOnlyConfiguredBtn: document.getElementById('aiimgKeyOnlyConfiguredBtn'),
    openPresetsBtn: document.getElementById('aiimgOpenPresetsBtn'),
    presetsModalMask: document.getElementById('aiimgPresetsModalMask'),
    presetsModalClose: document.getElementById('aiimgPresetsModalClose'),
    presetNameInput: document.getElementById('aiimgPresetNameInput'),
    presetSaveBtn: document.getElementById('aiimgPresetSaveBtn'),
    presetsList: document.getElementById('aiimgPresetsList'),
    modalMask: document.getElementById('aiimgModalMask'),
    modalClose: document.getElementById('aiimgModalClose'),
    promptSearch: document.getElementById('aiimgPromptSearch'),
    promptList: document.getElementById('aiimgPromptList'),
    waitMask: document.getElementById('aiimgWaitMask'),
    waitSec: document.getElementById('aiimgWaitSec'),
    waitContinue: document.getElementById('aiimgWaitContinue'),
    waitCancel: document.getElementById('aiimgWaitCancel'),
    shareMask: document.getElementById('aiimgShareMask'),
    shareClose: document.getElementById('aiimgShareClose'),
    shareUrl: document.getElementById('aiimgShareUrl'),
    shareCopy: document.getElementById('aiimgShareCopy'),
    lightbox: document.getElementById('aiimgLightbox'),
    lightboxClose: document.getElementById('aiimgLightboxClose'),
    lightboxStage: document.getElementById('aiimgLightboxStage'),
    lightboxImg: document.getElementById('aiimgLightboxImg'),
    lbPrev: document.getElementById('aiimgLbPrev'),
    lbNext: document.getElementById('aiimgLbNext'),
    lbCompare: document.getElementById('aiimgLbCompare'),
    lbCompareBeforeWrap: document.getElementById('aiimgLbCompareBeforeWrap'),
    lbCompareBefore: document.getElementById('aiimgLbCompareBefore'),
    lbCompareAfter: document.getElementById('aiimgLbCompareAfter'),
    lbCompareLine: document.getElementById('aiimgLbCompareLine'),
    lbCompareRange: document.getElementById('aiimgLbCompareRange'),
    lightboxPrompt: document.getElementById('aiimgLightboxPrompt'),
    lightboxMeta: document.getElementById('aiimgLightboxMeta'),
    lightboxActions: document.getElementById('aiimgLightboxActions')
  };

  function updateKeysBadge() {
    if (els.keysCount) els.keysCount.textContent = String(userKeySet.size);
  }

  function refreshNoKeyBanner() {
    if (!els.noKeyBanner || !els.provider) return;
    var p = getProvider(els.provider.value);
    var show = Boolean(p && p.requires_key && !userKeySet.has(p.provider_key));
    els.noKeyBanner.style.display = show ? 'flex' : 'none';
  }

  // ============ API Key 管理弹窗（全局 saveKeyLine / clearKeyLine 保留供 onclick 调用） ============
  window.saveKeyLine = function (providerKey) {
    var input = document.getElementById('keyLineInput-' + providerKey);
    if (!input) return;
    var key = (input.value || '').trim();
    if (!key) {
      showToast('请输入 API Key', 'warning');
      input.focus();
      return;
    }
    input.disabled = true;
    csrfFetch('/ai-image/api/keys/save', {
      method: 'POST',
      body: JSON.stringify({ provider_key: providerKey, api_key: key })
    }, 60000).then(function (json) {
      input.disabled = false;
      if (json.success) {
        input.value = '';
        userKeySet.add(providerKey);
        updateKeysBadge();
        refreshNoKeyBanner();
        var status = document.getElementById('keyLineStatus-' + providerKey);
        var line = status && status.closest('.aiimg-key-line');
        if (line) line.setAttribute('data-configured', '1');
        var statusText = '✓ 已配置';
        if (json.balance && json.balance.label) statusText += ' · ' + json.balance.label;
        if (status) {
          status.textContent = statusText;
          status.style.color = '#10b981';
          status.title = json.balance && json.balance.label ? '账户余额：' + json.balance.label : (json.balanceError || '');
        }
        var clearBtn = document.getElementById('keyLineClear-' + providerKey);
        if (clearBtn) clearBtn.style.display = '';
        var balanceSuffix = json.balance && json.balance.label ? '，余额 ' + json.balance.label : '';
        if (json.verified) {
          var modelCount = (json.models && json.models.length) || 0;
          showToast(json.message + (modelCount ? '，同步 ' + modelCount + ' 个模型' : '') + balanceSuffix, 'success');
          if (modelCount) {
            providers.forEach(function (p) {
              if (p.provider_key === providerKey) {
                p.models = (json.models || []).slice();
                p.default_model = json.default_model || json.models[0] || '';
              }
            });
            if (els.provider && els.provider.value === providerKey) renderModels();
          }
        } else {
          showToast(json.message + '；' + (json.verifyError || '该平台暂不支持自动验证') + balanceSuffix, 'warning');
        }
      } else {
        showToast(json.error || '保存失败', 'error');
      }
    }).catch(function () {
      input.disabled = false;
      showToast('保存请求失败', 'error');
    });
  };

  window.clearKeyLine = function (providerKey) {
    csrfFetch('/ai-image/api/keys/delete', {
      method: 'POST',
      body: JSON.stringify({ provider_key: providerKey })
    }, 20000).then(function (json) {
      if (json.success) {
        userKeySet.delete(providerKey);
        updateKeysBadge();
        refreshNoKeyBanner();
        var status = document.getElementById('keyLineStatus-' + providerKey);
        var line = status && status.closest('.aiimg-key-line');
        if (line) line.setAttribute('data-configured', '0');
        if (status) {
          status.textContent = '未配置';
          status.style.color = 'var(--text-muted)';
        }
        var clearBtn = document.getElementById('keyLineClear-' + providerKey);
        if (clearBtn) clearBtn.style.display = 'none';
        showToast(json.message, 'success');
      } else {
        showToast(json.error || '清除失败', 'error');
      }
    }).catch(function () {
      showToast('清除请求失败', 'error');
    });
  };

  var keyOnlyConfigured = false;
  function filterKeyLines() {
    var kw = (els.keySearch && els.keySearch.value || '').trim().toLowerCase();
    document.querySelectorAll('#aiimgKeysList .aiimg-key-line').forEach(function (line) {
      var name = line.getAttribute('data-provider-name') || '';
      var cfg = line.getAttribute('data-configured') === '1';
      var show = (!kw || name.indexOf(kw) !== -1) && (!keyOnlyConfigured || cfg);
      line.style.display = show ? '' : 'none';
    });
  }
  function openKeysModal() {
    if (els.keysModalMask) els.keysModalMask.style.display = 'flex';
    filterKeyLines();
  }
  function closeKeysModal() {
    if (els.keysModalMask) els.keysModalMask.style.display = 'none';
  }
  if (els.openKeysBtn) els.openKeysBtn.addEventListener('click', openKeysModal);
  if (els.noKeyJumpBtn) els.noKeyJumpBtn.addEventListener('click', openKeysModal);
  if (els.keysModalClose) els.keysModalClose.addEventListener('click', closeKeysModal);
  if (els.keysModalMask) {
    els.keysModalMask.addEventListener('click', function (e) { if (e.target === els.keysModalMask) closeKeysModal(); });
  }
  if (els.keySearch) els.keySearch.addEventListener('input', filterKeyLines);
  if (els.keyOnlyConfiguredBtn) {
    els.keyOnlyConfiguredBtn.addEventListener('click', function () {
      keyOnlyConfigured = !keyOnlyConfigured;
      els.keyOnlyConfiguredBtn.textContent = keyOnlyConfigured ? '✓ 仅看已配置' : '仅看已配置';
      els.keyOnlyConfiguredBtn.style.borderColor = keyOnlyConfigured ? 'var(--primary)' : '';
      filterKeyLines();
    });
  }

  // ============ 辅助函数 ============
  function getProvider(key) {
    for (var i = 0; i < providers.length; i++) {
      if (providers[i].provider_key === key) return providers[i];
    }
    return null;
  }

  function renderModels() {
    if (!els.provider || !els.model) return;
    var p = getProvider(els.provider.value);
    els.model.innerHTML = '';
    if (!p) return;
    var models = p.models && p.models.length ? p.models : (p.default_model ? [p.default_model] : ['default']);
    models.forEach(function (m) {
      var opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      if (m === p.default_model) opt.selected = true;
      els.model.appendChild(opt);
    });
    if (els.negWrap) els.negWrap.style.display = p.supports_negative ? '' : 'none';
    if (els.nWrap) els.nWrap.style.display = p.supports_n ? '' : 'none';
    updateModeUI(p);
    refreshNoKeyBanner();
  }

  function setMode(mode) {
    mode = mode === 'i2i' ? 'i2i' : 't2i';
    if (els.mode) els.mode.value = mode;
    els.modeTabs.forEach(function (tab) {
      tab.classList.toggle('is-active', tab.getAttribute('data-mode') === mode);
    });
    var p = els.provider ? getProvider(els.provider.value) : null;
    updateModeUI(p);
  }

  function updateModeUI(p) {
    var isI2i = els.mode && els.mode.value === 'i2i';
    if (els.refWrap) els.refWrap.style.display = isI2i ? '' : 'none';
    if (isI2i && p && !p.supports_img2img) {
      if (els.refHint) els.refHint.textContent = '⚠ 当前服务商不支持图生图，请切换服务商或回到文生图';
      if (els.generateHint) {
        els.generateHint.textContent = '当前服务商不支持图生图';
        els.generateHint.style.display = '';
      }
    } else {
      if (els.refHint) els.refHint.textContent = '';
      if (els.generateHint) els.generateHint.style.display = 'none';
    }
  }

  els.modeTabs.forEach(function (tab) {
    tab.addEventListener('click', function () { setMode(tab.getAttribute('data-mode')); });
  });
  if (els.provider) els.provider.addEventListener('change', renderModels);

  // 字符计数
  function bindCount(input, counter) {
    if (!input || !counter) return;
    input.addEventListener('input', function () { counter.textContent = input.value.length; });
  }
  bindCount(els.prompt, els.promptCount);
  bindCount(els.negPrompt, els.negCount);

  // 提示词积木渲染
  if (els.tagGroups) {
    var tgHtml = '';
    TAG_GROUPS.forEach(function (g) {
      tgHtml += '<div><div class="aiimg-tag-group-title">' + escapeHtml(g.name) + '</div><div class="aiimg-tag-list">';
      g.tags.forEach(function (t) {
        tgHtml += '<button type="button" class="aiimg-tag-pill" data-tag="' + escapeHtml(t) + '">+ ' + escapeHtml(t) + '</button>';
      });
      tgHtml += '</div></div>';
    });
    els.tagGroups.innerHTML = tgHtml;
    els.tagGroups.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('.aiimg-tag-pill') : null;
      if (!btn || !els.prompt) return;
      var tag = btn.getAttribute('data-tag');
      var cur = els.prompt.value.trim();
      if (cur.indexOf(tag) !== -1) return;
      els.prompt.value = (cur ? cur + '，' : '') + tag;
      els.promptCount.textContent = els.prompt.value.length;
    });
  }

  // 随机灵感 & 防畸变负向预设
  if (els.surpriseBtn) {
    els.surpriseBtn.addEventListener('click', function () {
      var pick = SURPRISE_PROMPTS[Math.floor(Math.random() * SURPRISE_PROMPTS.length)];
      els.prompt.value = pick;
      els.promptCount.textContent = pick.length;
      showToast('已填入灵感提示词', 'info');
    });
  }
  if (els.negPresetBtn) {
    els.negPresetBtn.addEventListener('click', function () {
      if (!els.negPrompt) return;
      els.negPrompt.value = DEFAULT_NEG_PRESET;
      if (els.negCount) els.negCount.textContent = DEFAULT_NEG_PRESET.length;
      showToast('已填入通用防畸变负向词', 'success');
    });
  }

  // 可视化比例 × 清晰度联动
  function applyRatioQuality() {
    var mapped = sizeMatrix && sizeMatrix[activeQuality] && sizeMatrix[activeQuality][activeRatio];
    if (!mapped) {
      var fallback = {
        '1k': { '1:1': '1024x1024', '16:9': '1024x576', '9:16': '576x1024', '4:3': '1024x768', '3:4': '768x1024', '21:9': '1024x432' },
        '2k': { '1:1': '2048x2048', '16:9': '2048x1152', '9:16': '1152x2048', '4:3': '2048x1536', '3:4': '1536x2048', '21:9': '2048x880' },
        '4k': { '1:1': '2880x2880', '16:9': '3840x2160', '9:16': '2160x3840', '4:3': '3840x2880', '3:4': '2880x3840', '21:9': '3840x1648' }
      };
      mapped = fallback[activeQuality] && fallback[activeQuality][activeRatio];
    }
    if (mapped && els.size) {
      var exists = false;
      for (var i = 0; i < els.size.options.length; i++) {
        if (els.size.options[i].value === mapped) { exists = true; break; }
      }
      if (!exists) {
        var opt = document.createElement('option');
        opt.value = mapped;
        opt.textContent = activeRatio + ' · ' + mapped;
        els.size.appendChild(opt);
      }
      els.size.value = mapped;
      if (els.sizeBadge) els.sizeBadge.textContent = mapped.replace('x', '×');
    }
  }
  function syncRatioPillsFromSize(val) {
    if (els.sizeBadge) els.sizeBadge.textContent = String(val || '').replace('x', '×');
  }
  if (els.ratioGrid) {
    els.ratioGrid.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('.aiimg-ratio-card') : null;
      if (!btn) return;
      activeRatio = btn.getAttribute('data-ratio') || '1:1';
      els.ratioGrid.querySelectorAll('.aiimg-ratio-card').forEach(function (c) {
        c.classList.toggle('is-active', c === btn);
      });
      applyRatioQuality();
    });
  }
  if (els.qualityPills) {
    els.qualityPills.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('.aiimg-quality-pill') : null;
      if (!btn) return;
      activeQuality = btn.getAttribute('data-quality') || '1k';
      els.qualityPills.querySelectorAll('.aiimg-quality-pill').forEach(function (c) {
        c.classList.toggle('is-active', c === btn);
      });
      applyRatioQuality();
    });
  }
  if (els.size) {
    els.size.addEventListener('change', function () { syncRatioPillsFromSize(els.size.value); });
  }

  // 风格快捷胶囊
  function setStyleValue(val) {
    val = val || '';
    if (els.style) els.style.value = val;
    if (els.stylePills) {
      els.stylePills.querySelectorAll('.aiimg-style-pill').forEach(function (btn) {
        btn.classList.toggle('is-active', (btn.getAttribute('data-style') || '') === val);
      });
    }
  }
  if (els.stylePills) {
    els.stylePills.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('.aiimg-style-pill') : null;
      if (!btn) return;
      setStyleValue(btn.getAttribute('data-style') || '');
    });
  }

  // Seed 锁与随机
  if (els.seedLockBtn) {
    els.seedLockBtn.addEventListener('click', function () {
      seedLocked = !seedLocked;
      els.seedLockBtn.textContent = seedLocked ? '🔒' : '🔓';
      els.seedLockBtn.classList.toggle('is-locked', seedLocked);
      showToast(seedLocked ? '已锁定种子，下次出图沿用当前 Seed' : '已解锁种子', 'info');
    });
  }
  if (els.seedRandBtn) {
    els.seedRandBtn.addEventListener('click', function () {
      if (!els.seed) return;
      els.seed.value = String(Math.floor(Math.random() * 2147483647));
    });
  }

  // ============ 参考图（点击 / 拖拽 / Ctrl+V / 站内图直转） ============
  function clearRefPreview() {
    if (refPreviewObjectUrl) {
      URL.revokeObjectURL(refPreviewObjectUrl);
      refPreviewObjectUrl = '';
    }
    currentRefUrl = '';
    if (els.ref) els.ref.value = '';
    if (els.refPreview) els.refPreview.style.display = 'none';
    if (els.refPreviewImg) els.refPreviewImg.removeAttribute('src');
    if (els.refPreviewName) els.refPreviewName.textContent = '';
  }

  function applyRefFile(file) {
    if (!file) return;
    if (['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].indexOf(file.type) === -1) {
      showToast('参考图仅支持 JPG / PNG / WebP 格式', 'warning');
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      showToast('参考图不能超过 100MB', 'warning');
      return;
    }
    clearRefPreview();
    try {
      var dt = new DataTransfer();
      dt.items.add(file);
      els.ref.files = dt.files;
    } catch (e) {
      // 旧浏览器兜底
    }
    refPreviewObjectUrl = URL.createObjectURL(file);
    els.refPreviewImg.src = refPreviewObjectUrl;
    var sizeText = file.size >= 1048576
      ? (file.size / 1048576).toFixed(1) + ' MB'
      : Math.max(1, Math.round(file.size / 1024)) + ' KB';
    els.refPreviewName.textContent = (file.name || '粘贴的图片') + ' · ' + sizeText;
    els.refPreview.style.display = 'flex';
  }

  function useLocalImageAsRef(url) {
    if (!url) return;
    clearRefPreview();
    currentRefUrl = url;
    setMode('i2i');
    els.refPreviewImg.src = url;
    els.refPreviewName.textContent = '站内参考图：' + url.split('/').pop();
    els.refPreview.style.display = 'flex';
    if (els.formCard || els.provider) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    showToast('已载入为图生图参考图', 'success');
  }

  if (els.dropzone && els.ref) {
    els.dropzone.addEventListener('click', function () { els.ref.click(); });
    els.dropzone.addEventListener('dragover', function (e) {
      e.preventDefault();
      els.dropzone.classList.add('is-dragover');
    });
    els.dropzone.addEventListener('dragleave', function () {
      els.dropzone.classList.remove('is-dragover');
    });
    els.dropzone.addEventListener('drop', function (e) {
      e.preventDefault();
      els.dropzone.classList.remove('is-dragover');
      var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) applyRefFile(file);
    });
    els.ref.addEventListener('change', function () {
      var file = els.ref.files && els.ref.files[0];
      if (file) applyRefFile(file);
    });
  }
  if (els.refRemove) els.refRemove.addEventListener('click', clearRefPreview);

  // Ctrl+V 粘贴剪贴板图片（图生图模式下自动填入参考图）
  document.addEventListener('paste', function (e) {
    var items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (var i = 0; i < items.length; i++) {
      if (items[i].type && items[i].type.indexOf('image/') === 0) {
        var file = items[i].getAsFile();
        if (file) {
          setMode('i2i');
          applyRefFile(file);
          showToast('已粘贴参考图', 'success');
          break;
        }
      }
    }
  });

  // ============ 多任务并发队列 ============
  function fmtElapsed(ms) {
    var s = Math.max(0, Math.floor((ms || 0) / 1000));
    if (s < 60) return s + 's';
    return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
  }

  function renderQueue() {
    if (!els.queueBar) return;
    if (els.queueSummary) {
      els.queueSummary.textContent = activeTasks.length
        ? ('进行中 ' + activeTasks.length + ' / ' + MAX_CONCURRENT)
        : ('支持最多 ' + MAX_CONCURRENT + ' 个任务并发');
    }
    if (!activeTasks.length) {
      els.queueBar.style.display = 'none';
      els.queueBar.innerHTML = '';
      return;
    }
    els.queueBar.style.display = 'flex';
    var html = '';
    activeTasks.forEach(function (t) {
      var elapsed = Date.now() - t.startAt;
      var pct = Math.min(94, 8 + Math.floor(elapsed / 900));
      html += '<div class="aiimg-queue-item" data-lid="' + t.localId + '">' +
        '<div class="aiimg-queue-body">' +
          '<div class="aiimg-queue-title">⏳ ' + escapeHtml(t.prompt) + '</div>' +
          '<div class="aiimg-progress-track"><div class="aiimg-progress-fill" style="width:' + pct + '%;"></div></div>' +
          '<div class="aiimg-queue-meta">' +
            '<span>' + escapeHtml(t.message || '正在生成…') + '</span>' +
            '<span>' + fmtElapsed(elapsed) + ' · ' + escapeHtml(t.provider) + '</span>' +
          '</div>' +
        '</div>' +
        '<button type="button" class="aiimg-btn aiimg-btn-sm aiimg-btn-danger aiimg-queue-cancel" data-lid="' + t.localId + '">取消</button>' +
      '</div>';
    });
    els.queueBar.innerHTML = html;
    els.queueBar.querySelectorAll('.aiimg-queue-cancel').forEach(function (btn) {
      btn.addEventListener('click', function () {
        cancelTaskByLocalId(parseInt(btn.getAttribute('data-lid'), 10));
      });
    });
  }

  function removeTask(localId) {
    activeTasks = activeTasks.filter(function (t) { return t.localId !== localId; });
    renderQueue();
  }

  function cancelTaskByLocalId(localId) {
    var task = activeTasks.find(function (t) { return t.localId === localId; });
    if (!task) return;
    task.cancelled = true;
    if (task.timer) clearTimeout(task.timer);
    if (task.taskId) {
      csrfFetch('/ai-image/api/cancel', {
        method: 'POST',
        body: JSON.stringify({ task: task.taskId })
      }, 10000).catch(function () {});
    }
    removeTask(localId);
    showToast('已取消任务', 'info');
  }

  function collectFormData() {
    var fd = new FormData();
    var prompt = els.prompt.value.trim();
    var styleKey = els.style ? els.style.value : '';
    var styleText = styleKey && data.stylePresets ? data.stylePresets[styleKey] : '';
    if (styleText && prompt.indexOf(styleText) === -1) {
      prompt = prompt + ', ' + styleText;
    }
    fd.append('prompt', prompt);
    fd.append('negative_prompt', els.negPrompt ? els.negPrompt.value.trim() : '');
    fd.append('size', els.size ? els.size.value : '1024x1024');
    fd.append('provider', els.provider ? els.provider.value : '');
    fd.append('model', els.model ? els.model.value : '');
    fd.append('mode', els.mode ? els.mode.value : 't2i');
    fd.append('n', els.n ? els.n.value : '1');
    fd.append('seed', els.seed && els.seed.value !== '' ? els.seed.value : '0');
    fd.append('style', styleKey);
    if (els.ref && els.ref.files && els.ref.files[0]) {
      fd.append('reference_image', els.ref.files[0]);
    } else if (currentRefUrl) {
      fd.append('reference_url', currentRefUrl);
    }
    return fd;
  }

  function pollTaskItem(t) {
    if (t.cancelled || !t.taskId) return;
    csrfFetch('/ai-image/api/status?task=' + encodeURIComponent(t.taskId), { method: 'GET' }, 15000)
      .then(function (json) {
        if (t.cancelled) return;
        if (!json.success) {
          removeTask(t.localId);
          renderFailure(json.error || '查询任务状态失败', null, Date.now() - t.startAt);
          return;
        }
        var d = json.data || {};
        t.message = d.message || '正在生成…';
        var elapsed = d.elapsedMs || (Date.now() - t.startAt);
        renderQueue();

        if (!t.waitShown && elapsed >= 60000 && d.status !== 'success' && d.status !== 'failed') {
          t.waitShown = true;
          lastTaskForWait = t;
          if (els.waitSec) els.waitSec.textContent = String(Math.round(elapsed / 1000));
          if (els.waitMask) els.waitMask.style.display = 'flex';
        }

        if (d.status === 'success') {
          removeTask(t.localId);
          var res = d.result || {};
          renderResults(res);
          var units = res.usedQuota || (res.images && res.images.length) || 1;
          refreshQuota(units);
          loadHistory(1);
          showToast('生成完成！', 'success');
          if (!seedLocked && els.seed && res.seed) {
            // 仅在未锁定时不强制覆盖，便于用户主动锁定
          }
          return;
        }
        if (d.status === 'failed' || d.status === 'cancelled') {
          removeTask(t.localId);
          if (d.status === 'failed') {
            renderFailure((d.result && d.result.error) || d.message || '生成失败', d.result && d.result.attempts, elapsed);
            loadHistory(1);
          }
          return;
        }
        t.timer = setTimeout(function () { pollTaskItem(t); }, elapsed < 15000 ? 1500 : 2500);
      })
      .catch(function () {
        if (t.cancelled) return;
        t.timer = setTimeout(function () { pollTaskItem(t); }, 3000);
      });
  }

  function doGenerate(modelOverride) {
    if (!providers.length) return showToast('暂无可用服务商，请先配置 API Key', 'warning');
    var p = getProvider(els.provider.value);
    if (!p) return showToast('请选择服务商', 'warning');
    var prompt = els.prompt.value.trim();
    if (!prompt) {
      els.prompt.focus();
      return showToast('请输入提示词', 'warning');
    }
    if (els.mode.value === 'i2i') {
      if (!p.supports_img2img) return showToast('当前服务商不支持图生图', 'warning');
      var hasFile = els.ref && els.ref.files && els.ref.files[0];
      if (!hasFile && !currentRefUrl) return showToast('请先上传或选择参考图', 'warning');
    }
    if (activeTasks.length >= MAX_CONCURRENT) {
      return showToast('并发队列已满（最多 ' + MAX_CONCURRENT + ' 个任务），请稍候', 'warning');
    }

    var fd = collectFormData();
    if (modelOverride) fd.set('model', modelOverride);
    var task = {
      localId: taskSeq++,
      taskId: '',
      prompt: prompt,
      provider: p.name || p.provider_key,
      model: modelOverride || (els.model && els.model.value) || '',
      size: els.size ? els.size.value : '1024x1024',
      startAt: Date.now(),
      timer: null,
      message: '正在提交到服务商…',
      waitShown: false,
      cancelled: false
    };
    activeTasks.push(task);
    renderQueue();

    csrfFetch('/ai-image/api/generate', { method: 'POST', body: fd }, 30000)
      .then(function (json) {
        if (task.cancelled) return;
        if (!json.success || !json.taskId) {
          removeTask(task.localId);
          renderFailure(json.error || '提交生成任务失败', null, 0);
          return;
        }
        task.taskId = json.taskId;
        task.message = '排队生成中…';
        renderQueue();
        pollTaskItem(task);
      })
      .catch(function (err) {
        if (task.cancelled) return;
        removeTask(task.localId);
        renderFailure((err && err.message) || '网络异常，请重试', null, 0);
      });
  }

  if (els.generate) {
    els.generate.addEventListener('click', function () { doGenerate(); });
  }
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      if (document.activeElement === els.prompt || document.activeElement === els.negPrompt) {
        e.preventDefault();
        doGenerate();
      }
    }
  });
  if (els.waitContinue) {
    els.waitContinue.addEventListener('click', function () {
      if (els.waitMask) els.waitMask.style.display = 'none';
    });
  }
  if (els.waitCancel) {
    els.waitCancel.addEventListener('click', function () {
      if (els.waitMask) els.waitMask.style.display = 'none';
      if (lastTaskForWait) cancelTaskByLocalId(lastTaskForWait.localId);
    });
  }

  function renderFailure(error, attempts, elapsedMs) {
    var html = '<div class="aiimg-fail-card">' +
      '<div class="aiimg-fail-title">✕ 生成失败</div>' +
      (elapsedMs ? '<div class="aiimg-fail-meta">耗时 ' + fmtElapsed(elapsedMs) + '</div>' : '') +
      '<div class="aiimg-fail-msg">' + escapeHtml(error || '未知错误') + '</div>';
    if (Array.isArray(attempts) && attempts.length > 1) {
      html += '<div class="aiimg-fail-attempts"><div class="aiimg-fail-attempts-title">尝试记录</div>';
      attempts.forEach(function (a) {
        html += '<div class="aiimg-fail-attempt"><b>' + escapeHtml(a.model || '') + '</b>：' + escapeHtml(a.error || '') + '</div>';
      });
      html += '</div>';
    }
    html += '<button type="button" class="aiimg-btn aiimg-btn-primary" id="aiimgRetryBtn">↻ 重试生成</button></div>';
    els.results.innerHTML = html;
    var retryBtn = document.getElementById('aiimgRetryBtn');
    if (retryBtn) retryBtn.addEventListener('click', function () { doGenerate(); });
  }

  function renderResults(d) {
    var images = d.images || [];
    if (!images.length) {
      els.results.innerHTML = '<div class="aiimg-empty">未返回图片</div>';
      return;
    }
    var html = '<div class="aiimg-result-time">✓ 本次生成 ' + images.length + ' 张 · ' +
      escapeHtml(d.provider || '') + (d.model ? ' · ' + escapeHtml(d.model) : '') + '</div>' +
      '<div class="aiimg-result-grid">';
    images.forEach(function (img, idx) {
      var url = img.path || img.url || '';
      var recId = img.recordId || img.id || 0;
      html += '<div class="aiimg-result-item">' +
        '<img src="' + escapeHtml(url) + '" alt="生成结果" class="aiimg-clickable-img" data-idx="' + idx + '">' +
        '<div class="aiimg-result-actions">' +
          '<a class="aiimg-btn" href="' + escapeHtml(url) + '" download target="_blank" rel="noopener">下载</a>' +
          '<button type="button" class="aiimg-btn aiimg-res-copyimg" data-url="' + escapeHtml(url) + '" title="复制图片到剪贴板">复制图</button>' +
          '<button type="button" class="aiimg-btn aiimg-res-vary" data-idx="' + idx + '" title="保持参数换新种子生成变体">🎲 变体</button>' +
          '<button type="button" class="aiimg-btn aiimg-res-ref" data-url="' + escapeHtml(url) + '">作参考</button>' +
          (recId ? '<a class="aiimg-btn" href="/ai-canvas?stay=1&import=' + recId + '">画布</a>' : '') +
          '<button type="button" class="aiimg-btn aiimg-res-bg" data-url="' + escapeHtml(url) + '" title="设为 AI 聊天背景">聊天背景</button>' +
          (canShare ? '<button type="button" class="aiimg-btn aiimg-res-share" data-url="' + escapeHtml(url) + '">分享</button>' : '') +
        '</div></div>';
    });
    html += '</div>';
    els.results.innerHTML = html;

    var items = images.map(function (img) {
      return {
        id: img.recordId || img.id || 0,
        image_path: img.path || img.url || '',
        prompt: els.prompt.value.trim(),
        provider: d.provider || '',
        model: d.model || '',
        size: d.size || (els.size ? els.size.value : ''),
        seed: d.seed || 0,
        reference_image: currentRefUrl || ''
      };
    });
    els.results.querySelectorAll('.aiimg-clickable-img').forEach(function (el) {
      el.addEventListener('click', function () {
        var idx = parseInt(el.getAttribute('data-idx'), 10) || 0;
        openLightboxFromList(items, idx);
      });
    });
    els.results.querySelectorAll('.aiimg-res-ref').forEach(function (btn) {
      btn.addEventListener('click', function () { useLocalImageAsRef(btn.getAttribute('data-url')); });
    });
    els.results.querySelectorAll('.aiimg-res-copyimg').forEach(function (btn) {
      btn.addEventListener('click', function () { copyImageToClipboard(btn.getAttribute('data-url')); });
    });
    els.results.querySelectorAll('.aiimg-res-vary').forEach(function (btn) {
      btn.addEventListener('click', function () { varyRecord(items[parseInt(btn.getAttribute('data-idx'), 10) || 0]); });
    });
    els.results.querySelectorAll('.aiimg-res-bg').forEach(function (btn) {
      btn.addEventListener('click', function () { setAsChatBg(btn.getAttribute('data-url')); });
    });
    els.results.querySelectorAll('.aiimg-res-share').forEach(function (btn) {
      btn.addEventListener('click', function () { shareImage(btn.getAttribute('data-url')); });
    });
  }

  // ============ 跨模块联动：复制图片 / 变体 / 设 AI 聊天背景 / 分享 ============
  function copyImageToClipboard(imageUrl) {
    if (!imageUrl) return;
    if (!navigator.clipboard || typeof window.ClipboardItem !== 'function') {
      return showToast('当前浏览器不支持复制图片，请右键另存为', 'warning');
    }
    var img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = function () {
      try {
        var canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        canvas.getContext('2d').drawImage(img, 0, 0);
        canvas.toBlob(function (blob) {
          if (!blob) return showToast('转换图片失败', 'error');
          navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })])
            .then(function () { showToast('图片已复制到剪贴板，可直接粘贴发送', 'success'); })
            .catch(function () { showToast('写入剪贴板失败，请检查浏览器权限', 'warning'); });
        }, 'image/png');
      } catch (e) {
        showToast('复制图片失败，可能受跨域限制', 'warning');
      }
    };
    img.onerror = function () { showToast('加载图片失败，无法复制', 'error'); };
    img.src = imageUrl;
  }

  function varyRecord(r) {
    if (!r) return;
    remixRecord(r);
    if (els.seed) {
      els.seed.value = String(Math.floor(Math.random() * 2147483647));
    }
    showToast('已生成新随机种子并加入队列（变体）', 'info');
    doGenerate();
  }

  function setAsChatBg(imageUrl) {
    if (!imageUrl) return;
    csrfFetch('/ai-image/api/set-chat-bg', {
      method: 'POST',
      body: JSON.stringify({ image_url: imageUrl })
    }, 15000).then(function (json) {
      if (json.success) showToast('已设为 AI 聊天背景，前往 AI 聊天即可生效', 'success');
      else showToast(json.error || '设置失败', 'error');
    }).catch(function () { showToast('设置聊天背景失败', 'error'); });
  }

  function findRecordByImage(imageUrl, cb) {
    csrfFetch('/ai-image/api/history?page=1&pageSize=48', { method: 'GET' }, 15000).then(function (json) {
      if (!json.success) return cb(null);
      var rec = (json.data.records || []).find(function (r) { return r.image_path === imageUrl; }) || null;
      cb(rec);
    }).catch(function () { cb(null); });
  }

  function shareImage(imageUrl) {
    findRecordByImage(imageUrl, function (rec) {
      if (!rec) return showToast('未找到对应记录，请稍后在画廊操作', 'warning');
      csrfFetch('/ai-image/api/share', {
        method: 'POST',
        body: JSON.stringify({ record_id: rec.id })
      }, 20000).then(function (json) {
        if (json.success) { showToast(json.message, 'success'); loadHistory(currentPage); }
        else showToast(json.error || '分享失败', 'error');
      }).catch(function () { showToast('分享请求失败', 'error'); });
    });
  }

  function createShareLink(recordId) {
    csrfFetch('/ai-canvas/api/share-link', {
      method: 'POST',
      body: JSON.stringify({ record_id: recordId })
    }, 20000).then(function (json) {
      var rawUrl = (json && (json.url || json.shareUrl)) || '';
      if (json && json.success && rawUrl) {
        els.shareUrl.value = /^https?:\/\//i.test(rawUrl) ? rawUrl : (window.location.origin + rawUrl);
        els.shareMask.style.display = 'flex';
      } else {
        showToast((json && json.error) || '生成分享链接失败', 'error');
      }
    }).catch(function () { showToast('生成分享链接请求失败', 'error'); });
  }
  if (els.shareClose) els.shareClose.addEventListener('click', function () { els.shareMask.style.display = 'none'; });
  if (els.shareCopy) {
    els.shareCopy.addEventListener('click', function () {
      els.shareUrl.select();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(els.shareUrl.value).then(function () { showToast('分享链接已复制', 'success'); });
      } else {
        document.execCommand('copy');
        showToast('分享链接已复制', 'success');
      }
    });
  }

  // ============ 做同款 (Remix) ============
  function remixRecord(r) {
    if (!r) return;
    if (r.prompt && els.prompt) {
      els.prompt.value = r.prompt;
      els.promptCount.textContent = r.prompt.length;
    }
    if (r.provider && els.provider && getProvider(r.provider)) {
      els.provider.value = r.provider;
      renderModels();
    }
    if (r.model && els.model) {
      var hasOpt = false;
      for (var i = 0; i < els.model.options.length; i++) {
        if (els.model.options[i].value === r.model) { hasOpt = true; break; }
      }
      if (!hasOpt) {
        var opt = document.createElement('option');
        opt.value = r.model;
        opt.textContent = r.model;
        els.model.appendChild(opt);
      }
      els.model.value = r.model;
    }
    if (r.size && els.size) {
      var hasSize = false;
      for (var j = 0; j < els.size.options.length; j++) {
        if (els.size.options[j].value === r.size) { hasSize = true; break; }
      }
      if (!hasSize) {
        var sOpt = document.createElement('option');
        sOpt.value = r.size;
        sOpt.textContent = r.size;
        els.size.appendChild(sOpt);
      }
      els.size.value = r.size;
      syncRatioPillsFromSize(r.size);
    }
    if (r.style !== undefined) setStyleValue(r.style || '');
    if (els.seed && r.seed) els.seed.value = String(r.seed);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    showToast('已回填参数（做同款），可微调后直接生成', 'success');
  }

  // ============ 视觉画廊（搜索 / 筛选 / 网格瀑布流列表切换 / 收藏 / 批量删除与下载） ============
  function updateBatchBar() {
    if (els.batchDeleteBtn && els.selectedCount) {
      els.selectedCount.textContent = String(selectedIds.size);
      els.batchDeleteBtn.style.display = selectedIds.size > 0 ? '' : 'none';
    }
    if (els.batchDownloadBtn && els.selectedDlCount) {
      var dlCount = galleryRecords.filter(function (r) { return selectedIds.has(r.id) && r.image_path; }).length;
      els.selectedDlCount.textContent = String(dlCount);
      els.batchDownloadBtn.style.display = dlCount > 0 ? '' : 'none';
    }
  }

  function applyViewToggleUI() {
    if (els.viewGridBtn) els.viewGridBtn.classList.toggle('is-active', galleryView === 'grid');
    if (els.viewMasonryBtn) els.viewMasonryBtn.classList.toggle('is-active', galleryView === 'masonry');
    if (els.viewListBtn) els.viewListBtn.classList.toggle('is-active', galleryView === 'list');
  }

  function buildHistoryCard(r, idx) {
    var isSelected = selectedIds.has(r.id);
    var statusLabel = r.status === 'success' ? '✓ 成功' : (r.status === 'cancelled' ? '已取消' : '✗ 失败');
    var statusColor = r.status === 'success' ? '#10b981' : '#ef4444';
    if (galleryView === 'list') {
      var thumb = r.image_path
        ? '<img class="aiimg-history-thumb aiimg-clickable-img" src="' + escapeHtml(r.image_path) + '" alt="" loading="lazy" data-idx="' + idx + '" onerror="var d=document.createElement(\'div\');d.className=\'aiimg-history-thumb\';d.style.cssText=\'display:flex;align-items:center;justify-content:center;color:var(--text-muted);font-size:11px;\';d.textContent=\'失效\';this.replaceWith(d);">'
        : '<div class="aiimg-history-thumb" style="display:flex;align-items:center;justify-content:center;color:var(--text-muted);font-size:11px;">无图</div>';
      return '<div class="aiimg-history-item" data-id="' + r.id + '">' +
        '<input type="checkbox" class="aiimg-sel-check" data-id="' + r.id + '"' + (isSelected ? ' checked' : '') + '>' +
        thumb +
        '<div class="aiimg-history-info">' +
          '<div class="aiimg-history-prompt">' + escapeHtml(r.prompt || '') + '</div>' +
          '<div class="aiimg-history-meta">' + escapeHtml(r.provider || '') + ' · ' + escapeHtml(r.model || '-') +
            ' · ' + escapeHtml(r.size || '-') + ' · <span style="color:' + statusColor + ';">' + statusLabel + '</span> · ' + escapeHtml(r.created_at || '') + '</div>' +
          (r.status === 'failed' && r.error ? '<div class="aiimg-history-error">' + escapeHtml(r.error) + '</div>' : '') +
        '</div>' +
        '<div class="aiimg-history-actions">' +
          '<button type="button" class="aiimg-btn aiimg-btn-sm aiimg-h-fav" data-id="' + r.id + '" data-fav="' + (r.favorite ? '1' : '0') + '">' + (r.favorite ? '★' : '☆') + '</button>' +
          '<button type="button" class="aiimg-btn aiimg-btn-sm aiimg-h-remix" data-idx="' + idx + '">做同款</button>' +
          (r.image_path ? '<button type="button" class="aiimg-btn aiimg-btn-sm aiimg-h-ref" data-url="' + escapeHtml(r.image_path) + '">作参考</button>' : '') +
          (r.image_path ? '<a class="aiimg-btn aiimg-btn-sm" href="/ai-canvas?stay=1&import=' + r.id + '">画布</a>' : '') +
          (r.image_path ? '<a class="aiimg-btn aiimg-btn-sm" href="' + escapeHtml(r.image_path) + '" download target="_blank" rel="noopener">下载</a>' : '') +
          '<button type="button" class="aiimg-btn aiimg-btn-sm aiimg-btn-danger aiimg-h-del" data-id="' + r.id + '">删</button>' +
        '</div></div>';
    }

    var media = r.image_path
      ? '<img src="' + escapeHtml(r.image_path) + '" alt="" loading="lazy" class="aiimg-clickable-img" data-idx="' + idx + '" onerror="var d=document.createElement(\'div\');d.style.cssText=\'display:flex;align-items:center;justify-content:center;height:100%;min-height:120px;font-size:12px;color:var(--text-muted);padding:12px;text-align:center;\';d.textContent=\'图片已失效\';this.replaceWith(d);">'
      : '<div style="font-size:12px;color:#ef4444;padding:12px;text-align:center;">' + escapeHtml(r.error || statusLabel) + '</div>';
    return '<article class="aiimg-gcard' + (isSelected ? ' is-selected' : '') + '" data-id="' + r.id + '">' +
      '<div class="aiimg-gcard-media">' + media +
        '<div class="aiimg-gcard-top">' +
          '<label class="aiimg-gcard-check" title="勾选批量删除"><input type="checkbox" class="aiimg-sel-check" data-id="' + r.id + '"' + (isSelected ? ' checked' : '') + '></label>' +
          '<button type="button" class="aiimg-gcard-fav aiimg-h-fav' + (r.favorite ? ' is-fav' : '') + '" data-id="' + r.id + '" data-fav="' + (r.favorite ? '1' : '0') + '" title="收藏">' + (r.favorite ? '★' : '☆') + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="aiimg-gcard-body">' +
        '<div class="aiimg-gcard-prompt" title="' + escapeHtml(r.prompt || '') + '">' + escapeHtml(r.prompt || '') + '</div>' +
        '<div class="aiimg-gcard-meta">' + escapeHtml(r.provider || '') + ' · ' + escapeHtml(r.size || '-') + ' · <span style="color:' + statusColor + ';">' + statusLabel + '</span></div>' +
        '<div class="aiimg-gcard-actions">' +
          '<button type="button" class="aiimg-btn aiimg-btn-sm aiimg-h-remix" data-idx="' + idx + '" title="一键回填全部参数">🔁 同款</button>' +
          (r.image_path ? '<button type="button" class="aiimg-btn aiimg-btn-sm aiimg-h-vary" data-idx="' + idx + '" title="保持参数换随机种子再出图">🎲 变体</button>' : '') +
          (r.image_path ? '<button type="button" class="aiimg-btn aiimg-btn-sm aiimg-h-ref" data-url="' + escapeHtml(r.image_path) + '" title="设为图生图参考图">🖼 参考</button>' : '') +
          (r.image_path ? '<a class="aiimg-btn aiimg-btn-sm" href="/ai-canvas?stay=1&import=' + r.id + '" title="发送到 AI 创作画布">🧩 画布</a>' : '') +
          (r.image_path && canShare && !r.shared ? '<button type="button" class="aiimg-btn aiimg-btn-sm aiimg-h-share" data-id="' + r.id + '">分享</button>' : '') +
          (r.image_path && canShareLink ? '<button type="button" class="aiimg-btn aiimg-btn-sm aiimg-h-sharelink" data-id="' + r.id + '" title="生成分享链接">🔗</button>' : '') +
          '<button type="button" class="aiimg-btn aiimg-btn-sm aiimg-btn-danger aiimg-h-del" data-id="' + r.id + '" title="删除">🗑</button>' +
        '</div>' +
      '</div></article>';
  }

  function loadHistory(page) {
    currentPage = page;
    var qs = 'page=' + page + '&pageSize=12';
    var q = els.historySearch ? els.historySearch.value.trim() : '';
    var st = els.historyStatus ? els.historyStatus.value : '';
    var pv = els.historyProvider ? els.historyProvider.value : '';
    if (q) qs += '&q=' + encodeURIComponent(q);
    if (st) qs += '&status=' + encodeURIComponent(st);
    if (pv) qs += '&provider=' + encodeURIComponent(pv);
    if (favOnly) qs += '&favorite=1';

    csrfFetch('/ai-image/api/history?' + qs, { method: 'GET' }, 15000).then(function (json) {
      if (!json.success) {
        els.history.innerHTML = '<div class="aiimg-empty">加载失败，请刷新重试</div>';
        return;
      }
      var d = json.data || {};
      galleryRecords = d.records || [];
      if (!galleryRecords.length) {
        els.history.innerHTML = '<div class="aiimg-empty">暂无符合条件的作品</div>';
        els.pagination.style.display = 'none';
        return;
      }
      var wrapClass = galleryView === 'masonry' ? 'aiimg-gallery-masonry' : galleryView === 'grid' ? 'aiimg-gallery-grid' : '';
      var html = wrapClass ? '<div class="' + wrapClass + '">' : '';
      galleryRecords.forEach(function (r, idx) { html += buildHistoryCard(r, idx); });
      if (wrapClass) html += '</div>';
      els.history.innerHTML = html;
      updateBatchBar();

      els.history.querySelectorAll('.aiimg-sel-check').forEach(function (cb) {
        cb.addEventListener('change', function () {
          var id = parseInt(cb.getAttribute('data-id'), 10);
          var card = cb.closest('.aiimg-gcard');
          if (cb.checked) { selectedIds.add(id); if (card) card.classList.add('is-selected'); }
          else { selectedIds.delete(id); if (card) card.classList.remove('is-selected'); }
          updateBatchBar();
        });
      });
      els.history.querySelectorAll('.aiimg-h-fav').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = parseInt(btn.getAttribute('data-id'), 10);
          var next = btn.getAttribute('data-fav') !== '1';
          csrfFetch('/ai-image/api/history/favorite', {
            method: 'POST',
            body: JSON.stringify({ id: id, favorite: next })
          }, 10000).then(function (r) {
            if (r.success) {
              btn.setAttribute('data-fav', next ? '1' : '0');
              btn.textContent = next ? '★' : '☆';
              btn.classList.toggle('is-fav', next);
              var rec = galleryRecords.find(function (x) { return x.id === id; });
              if (rec) rec.favorite = next;
              showToast(next ? '已收藏' : '已取消收藏', 'info');
            }
          });
        });
      });
      els.history.querySelectorAll('.aiimg-h-remix').forEach(function (btn) {
        btn.addEventListener('click', function () {
          remixRecord(galleryRecords[parseInt(btn.getAttribute('data-idx'), 10)]);
        });
      });
      els.history.querySelectorAll('.aiimg-h-vary').forEach(function (btn) {
        btn.addEventListener('click', function () {
          varyRecord(galleryRecords[parseInt(btn.getAttribute('data-idx'), 10)]);
        });
      });
      els.history.querySelectorAll('.aiimg-h-ref').forEach(function (btn) {
        btn.addEventListener('click', function () { useLocalImageAsRef(btn.getAttribute('data-url')); });
      });
      els.history.querySelectorAll('.aiimg-h-share').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = parseInt(btn.getAttribute('data-id'), 10);
          csrfFetch('/ai-image/api/share', { method: 'POST', body: JSON.stringify({ record_id: id }) }, 20000)
            .then(function (res) {
              if (res.success) { showToast(res.message, 'success'); loadHistory(currentPage); }
              else showToast(res.error || '分享失败', 'error');
            });
        });
      });
      els.history.querySelectorAll('.aiimg-h-sharelink').forEach(function (btn) {
        btn.addEventListener('click', function () { createShareLink(parseInt(btn.getAttribute('data-id'), 10)); });
      });
      els.history.querySelectorAll('.aiimg-h-del').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = parseInt(btn.getAttribute('data-id'), 10);
          if (!confirm('确认删除该条生成记录？')) return;
          deleteRecords([id]);
        });
      });
      els.history.querySelectorAll('.aiimg-clickable-img').forEach(function (img) {
        img.addEventListener('click', function () {
          openLightboxFromList(galleryRecords, parseInt(img.getAttribute('data-idx'), 10) || 0);
        });
      });

      totalPages = Math.max(Math.ceil((d.total || 0) / (d.pageSize || 12)), 1);
      if (totalPages > 1) {
        var ph = '<button type="button" class="aiimg-btn aiimg-btn-sm" data-page="' + Math.max(1, page - 1) + '"' + (page <= 1 ? ' disabled' : '') + '>‹ 上页</button>';
        var winStart = Math.max(1, page - 2);
        var winEnd = Math.min(totalPages, page + 2);
        if (winStart > 1) {
          ph += '<button type="button" class="aiimg-btn aiimg-btn-sm" data-page="1">1</button>';
          if (winStart > 2) ph += '<span class="aiimg-hint" style="padding:0 4px;">…</span>';
        }
        for (var i = winStart; i <= winEnd; i++) {
          ph += '<button type="button" class="aiimg-btn aiimg-btn-sm' + (i === page ? ' active' : '') + '" data-page="' + i + '">' + i + '</button>';
        }
        if (winEnd < totalPages) {
          if (winEnd < totalPages - 1) ph += '<span class="aiimg-hint" style="padding:0 4px;">…</span>';
          ph += '<button type="button" class="aiimg-btn aiimg-btn-sm" data-page="' + totalPages + '">' + totalPages + '</button>';
        }
        ph += '<button type="button" class="aiimg-btn aiimg-btn-sm" data-page="' + Math.min(totalPages, page + 1) + '"' + (page >= totalPages ? ' disabled' : '') + '>下页 ›</button>';
        els.pagination.innerHTML = ph;
        els.pagination.style.display = 'flex';
        els.pagination.querySelectorAll('button:not([disabled])').forEach(function (b) {
          b.addEventListener('click', function () { loadHistory(parseInt(b.getAttribute('data-page'), 10)); });
        });
      } else {
        els.pagination.style.display = 'none';
      }
    }).catch(function () {
      els.history.innerHTML = '<div class="aiimg-empty">加载失败</div>';
    });
  }

  function deleteRecords(ids) {
    csrfFetch('/ai-image/api/history/delete', {
      method: 'POST',
      body: JSON.stringify({ ids: ids })
    }, 15000).then(function (json) {
      if (json.success) {
        ids.forEach(function (id) { selectedIds.delete(id); });
        updateBatchBar();
        showToast('已删除 ' + (json.deleted || ids.length) + ' 条记录', 'success');
        loadHistory(currentPage);
      } else {
        showToast(json.error || '删除失败', 'error');
      }
    }).catch(function () { showToast('删除请求失败', 'error'); });
  }

  var searchTimer = null;
  if (els.historySearch) {
    els.historySearch.addEventListener('input', function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () { loadHistory(1); }, 300);
    });
  }
  if (els.historyStatus) els.historyStatus.addEventListener('change', function () { loadHistory(1); });
  if (els.historyProvider) els.historyProvider.addEventListener('change', function () { loadHistory(1); });
  if (els.historyFavOnlyBtn) {
    els.historyFavOnlyBtn.addEventListener('click', function () {
      favOnly = !favOnly;
      els.historyFavOnlyBtn.textContent = favOnly ? '★ 仅看收藏' : '☆ 仅看收藏';
      els.historyFavOnlyBtn.style.borderColor = favOnly ? 'var(--primary)' : '';
      loadHistory(1);
    });
  }
  if (els.viewGridBtn) {
    els.viewGridBtn.addEventListener('click', function () {
      galleryView = 'grid';
      applyViewToggleUI();
      if (window.aiImageSaveUiPrefs) window.aiImageSaveUiPrefs({ gallery_view: 'grid' }).catch(function () {});
      loadHistory(currentPage);
    });
  }
  if (els.viewMasonryBtn) {
    els.viewMasonryBtn.addEventListener('click', function () {
      galleryView = 'masonry';
      applyViewToggleUI();
      if (window.aiImageSaveUiPrefs) window.aiImageSaveUiPrefs({ gallery_view: 'masonry' }).catch(function () {});
      loadHistory(currentPage);
    });
  }
  if (els.viewListBtn) {
    els.viewListBtn.addEventListener('click', function () {
      galleryView = 'list';
      applyViewToggleUI();
      if (window.aiImageSaveUiPrefs) window.aiImageSaveUiPrefs({ gallery_view: 'list' }).catch(function () {});
      loadHistory(currentPage);
    });
  }
  if (els.batchDownloadBtn) {
    els.batchDownloadBtn.addEventListener('click', function () {
      var list = galleryRecords.filter(function (r) { return selectedIds.has(r.id) && r.image_path; });
      if (!list.length) return showToast('所选记录中没有可下载图片', 'warning');
      list.forEach(function (r, idx) {
        setTimeout(function () {
          var a = document.createElement('a');
          a.href = r.image_path;
          a.download = 'ai-image-' + r.id + '.png';
          document.body.appendChild(a);
          a.click();
          a.remove();
        }, idx * 220);
      });
      showToast('已开始批量下载 ' + list.length + ' 张图片', 'success');
    });
  }
  if (els.batchDeleteBtn) {
    els.batchDeleteBtn.addEventListener('click', function () {
      var ids = Array.from(selectedIds);
      if (!ids.length) return;
      if (!confirm('确认批量删除选中的 ' + ids.length + ' 条记录？')) return;
      deleteRecords(ids);
    });
  }

  // ============ 配方模板弹窗 ============
  function loadPresets() {
    if (!els.presetsList) return;
    csrfFetch('/ai-image/api/presets', { method: 'GET' }, 15000).then(function (json) {
      var list = (json.success && json.data) || [];
      if (!list.length) {
        els.presetsList.innerHTML = '<div class="aiimg-empty">暂无保存的模板，输入名称即可保存当前参数组合</div>';
        return;
      }
      var html = '';
      list.forEach(function (p) {
        html += '<div class="aiimg-preset-item">' +
          '<div class="aiimg-preset-main">' +
            '<div class="aiimg-preset-name">' + escapeHtml(p.name) + '</div>' +
            (p.prompt ? '<div class="aiimg-preset-prompt">' + escapeHtml(p.prompt) + '</div>' : '') +
            '<div class="aiimg-preset-meta">' + escapeHtml(p.provider || '默认') + ' · ' + escapeHtml(p.size || '-') + (p.style ? ' · ' + escapeHtml(p.style) : '') + '</div>' +
          '</div>' +
          '<div class="aiimg-preset-actions">' +
            '<button type="button" class="aiimg-btn aiimg-btn-sm aiimg-preset-apply" data-id="' + p.id + '">套用</button>' +
            '<button type="button" class="aiimg-btn aiimg-btn-sm aiimg-btn-danger aiimg-preset-del" data-id="' + p.id + '">删除</button>' +
          '</div></div>';
      });
      els.presetsList.innerHTML = html;
      els.presetsList.querySelectorAll('.aiimg-preset-apply').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var found = list.find(function (x) { return x.id === parseInt(btn.getAttribute('data-id'), 10); });
          if (found) {
            remixRecord(found);
            if (els.negPrompt && found.negative_prompt !== undefined) {
              els.negPrompt.value = found.negative_prompt || '';
              if (els.negCount) els.negCount.textContent = els.negPrompt.value.length;
            }
            if (els.presetsModalMask) els.presetsModalMask.style.display = 'none';
          }
        });
      });
      els.presetsList.querySelectorAll('.aiimg-preset-del').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = parseInt(btn.getAttribute('data-id'), 10);
          csrfFetch('/ai-image/api/presets/delete', { method: 'POST', body: JSON.stringify({ id: id }) }, 10000)
            .then(function (r) { if (r.success) { showToast('已删除模板', 'info'); loadPresets(); } });
        });
      });
    });
  }
  function openPresetsModal() {
    if (els.presetsModalMask) els.presetsModalMask.style.display = 'flex';
    loadPresets();
  }
  if (els.openPresetsBtn) els.openPresetsBtn.addEventListener('click', openPresetsModal);
  if (els.savePresetQuickBtn) els.savePresetQuickBtn.addEventListener('click', openPresetsModal);
  if (els.presetsModalClose) {
    els.presetsModalClose.addEventListener('click', function () { els.presetsModalMask.style.display = 'none'; });
  }
  if (els.presetsModalMask) {
    els.presetsModalMask.addEventListener('click', function (e) { if (e.target === els.presetsModalMask) els.presetsModalMask.style.display = 'none'; });
  }
  if (els.presetSaveBtn) {
    els.presetSaveBtn.addEventListener('click', function () {
      var name = (els.presetNameInput && els.presetNameInput.value || '').trim();
      if (!name) return showToast('请填写模板名称', 'warning');
      csrfFetch('/ai-image/api/presets', {
        method: 'POST',
        body: JSON.stringify({
          name: name,
          prompt: els.prompt.value.trim(),
          negative_prompt: els.negPrompt ? els.negPrompt.value.trim() : '',
          provider: els.provider ? els.provider.value : '',
          model: els.model ? els.model.value : '',
          size: els.size ? els.size.value : '',
          style: els.style ? els.style.value : ''
        })
      }, 15000).then(function (json) {
        if (json.success) {
          els.presetNameInput.value = '';
          showToast('配方模板已保存', 'success');
          loadPresets();
        } else {
          showToast(json.error || '保存失败', 'error');
        }
      });
    });
  }

  // ============ 增强灯箱（缩放拖动 + ←/→ 切图 + i2i 对比 + 复制配方） ============
  var lbState = { items: [], idx: 0, scale: 1, tx: 0, ty: 0, dragging: false, sx: 0, sy: 0, compareOn: false };

  function applyLbTransform() {
    if (!els.lightboxImg) return;
    els.lightboxImg.style.transform = 'translate(' + lbState.tx + 'px,' + lbState.ty + 'px) scale(' + lbState.scale + ')';
  }
  function resetLbTransform() { lbState.scale = 1; lbState.tx = 0; lbState.ty = 0; applyLbTransform(); }

  function renderLightboxCurrent() {
    var item = lbState.items[lbState.idx];
    if (!item || !item.image_path) return;
    lbState.compareOn = false;
    resetLbTransform();
    els.lightboxImg.style.display = '';
    els.lightboxImg.src = item.image_path;
    if (els.lbCompare) els.lbCompare.style.display = 'none';
    if (els.lbPrev) els.lbPrev.style.display = lbState.items.length > 1 ? '' : 'none';
    if (els.lbNext) els.lbNext.style.display = lbState.items.length > 1 ? '' : 'none';
    if (els.lightboxPrompt) els.lightboxPrompt.textContent = item.prompt || '';
    if (els.lightboxMeta) {
      els.lightboxMeta.textContent = [item.provider, item.model, item.size, item.seed ? 'Seed ' + item.seed : '', item.created_at]
        .filter(Boolean).join(' · ');
    }
    var hasRef = Boolean(item.reference_image);
    var actionsHtml =
      '<button type="button" class="aiimg-btn" id="lbCopyRecipeBtn">📋 复制配方</button>' +
      '<button type="button" class="aiimg-btn" id="lbCopyImgBtn">🖼 复制图片</button>' +
      '<button type="button" class="aiimg-btn" id="lbRemixBtn">🔁 做同款</button>' +
      '<button type="button" class="aiimg-btn" id="lbVaryBtn">🎲 变体</button>' +
      '<button type="button" class="aiimg-btn" id="lbSetRefBtn">作参考图</button>' +
      (hasRef ? '<button type="button" class="aiimg-btn" id="lbCompareBtn">⇆ 前后对比</button>' : '') +
      (item.id ? '<a class="aiimg-btn" href="/ai-canvas?stay=1&import=' + item.id + '">🧩 发画布</a>' : '') +
      '<button type="button" class="aiimg-btn" id="lbChatBgBtn">💬 设聊天背景</button>' +
      '<a class="aiimg-btn" href="' + escapeHtml(item.image_path) + '" download target="_blank" rel="noopener">⬇ 下载</a>';
    els.lightboxActions.innerHTML = actionsHtml;

    document.getElementById('lbCopyRecipeBtn').addEventListener('click', function () {
      var recipe = 'Prompt: ' + (item.prompt || '') + '\nProvider: ' + (item.provider || '') +
        '\nModel: ' + (item.model || '') + '\nSize: ' + (item.size || '') +
        (item.seed ? '\nSeed: ' + item.seed : '');
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(recipe).then(function () { showToast('完整生成配方已复制', 'success'); });
      }
    });
    document.getElementById('lbCopyImgBtn').addEventListener('click', function () { copyImageToClipboard(item.image_path); });
    document.getElementById('lbRemixBtn').addEventListener('click', function () { closeLightbox(); remixRecord(item); });
    document.getElementById('lbVaryBtn').addEventListener('click', function () { closeLightbox(); varyRecord(item); });
    document.getElementById('lbSetRefBtn').addEventListener('click', function () { closeLightbox(); useLocalImageAsRef(item.image_path); });
    document.getElementById('lbChatBgBtn').addEventListener('click', function () { setAsChatBg(item.image_path); });
    if (hasRef) {
      document.getElementById('lbCompareBtn').addEventListener('click', function () {
        lbState.compareOn = !lbState.compareOn;
        els.lightboxImg.style.display = lbState.compareOn ? 'none' : '';
        els.lbCompare.style.display = lbState.compareOn ? 'block' : 'none';
        if (lbState.compareOn) {
          els.lbCompareBefore.src = item.reference_image;
          els.lbCompareAfter.src = item.image_path;
          els.lbCompareRange.value = '50';
          els.lbCompareBeforeWrap.style.clipPath = 'inset(0 50% 0 0)';
          els.lbCompareLine.style.left = '50%';
        }
      });
    }
  }

  function openLightboxFromList(items, idx) {
    var valid = (items || []).filter(function (x) { return x && x.image_path; });
    if (!valid.length) return;
    var target = items[idx];
    var nextIdx = Math.max(0, valid.indexOf(target));
    lbState.items = valid;
    lbState.idx = nextIdx;
    els.lightbox.style.display = 'flex';
    renderLightboxCurrent();
  }
  function closeLightbox() { if (els.lightbox) els.lightbox.style.display = 'none'; }
  function stepLightbox(delta) {
    if (!lbState.items.length) return;
    lbState.idx = (lbState.idx + delta + lbState.items.length) % lbState.items.length;
    renderLightboxCurrent();
  }
  if (els.lbCompareRange) {
    els.lbCompareRange.addEventListener('input', function () {
      var val = parseInt(els.lbCompareRange.value, 10) || 50;
      els.lbCompareBeforeWrap.style.clipPath = 'inset(0 ' + (100 - val) + '% 0 0)';
      els.lbCompareLine.style.left = val + '%';
    });
  }
  if (els.lbPrev) els.lbPrev.addEventListener('click', function () { stepLightbox(-1); });
  if (els.lbNext) els.lbNext.addEventListener('click', function () { stepLightbox(1); });
  if (els.lightboxClose) els.lightboxClose.addEventListener('click', closeLightbox);
  if (els.lightbox) els.lightbox.addEventListener('click', function (e) { if (e.target === els.lightbox) closeLightbox(); });
  if (els.lightboxStage) {
    els.lightboxStage.addEventListener('wheel', function (e) {
      if (lbState.compareOn) return;
      e.preventDefault();
      lbState.scale = Math.min(5, Math.max(0.5, lbState.scale * (e.deltaY < 0 ? 1.15 : 0.87)));
      applyLbTransform();
    }, { passive: false });
    els.lightboxStage.addEventListener('pointerdown', function (e) {
      if (lbState.compareOn || e.target !== els.lightboxImg) return;
      lbState.dragging = true;
      lbState.sx = e.clientX - lbState.tx;
      lbState.sy = e.clientY - lbState.ty;
      els.lightboxStage.classList.add('dragging');
    });
    els.lightboxStage.addEventListener('pointermove', function (e) {
      if (!lbState.dragging) return;
      lbState.tx = e.clientX - lbState.sx;
      lbState.ty = e.clientY - lbState.sy;
      applyLbTransform();
    });
    var endDrag = function () { lbState.dragging = false; els.lightboxStage.classList.remove('dragging'); };
    els.lightboxStage.addEventListener('pointerup', endDrag);
    els.lightboxStage.addEventListener('pointercancel', endDrag);
    els.lightboxStage.addEventListener('dblclick', function () {
      if (lbState.compareOn) return;
      if (lbState.scale > 1.05) resetLbTransform();
      else { lbState.scale = 2; applyLbTransform(); }
    });
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      closeLightbox();
      closeKeysModal();
      if (els.presetsModalMask) els.presetsModalMask.style.display = 'none';
      if (els.modalMask) els.modalMask.style.display = 'none';
      if (els.shareMask) els.shareMask.style.display = 'none';
    } else if (els.lightbox && els.lightbox.style.display === 'flex') {
      if (e.key === 'ArrowLeft') stepLightbox(-1);
      else if (e.key === 'ArrowRight') stepLightbox(1);
    }
  });

  function refreshQuota(units) {
    if (els.quota) {
      var remain = parseInt(els.quota.textContent, 10) || 0;
      els.quota.textContent = String(Math.max(0, remain - (parseInt(units, 10) || 1)));
    }
  }

  // ============ 提示词库弹窗 & AI 优化 ============
  var PROMPT_PAGE_SIZE = 100;
  var promptFilter = '';
  var promptShown = 0;
  function matchedPrompts() {
    var f = promptFilter.toLowerCase();
    if (!f) return prompts;
    return prompts.filter(function (p) {
      return (p.title || '').toLowerCase().indexOf(f) !== -1 || (p.excerpt || '').toLowerCase().indexOf(f) !== -1;
    });
  }
  function renderPromptList(append) {
    if (!els.promptList) return;
    var list = matchedPrompts();
    if (!append) { els.promptList.innerHTML = ''; promptShown = 0; }
    var chunk = list.slice(promptShown, promptShown + PROMPT_PAGE_SIZE);
    promptShown += chunk.length;
    if (!chunk.length && promptShown === 0) {
      els.promptList.innerHTML = '<div class="aiimg-empty">未找到匹配的提示词</div>';
    } else {
      var html = '';
      chunk.forEach(function (p) {
        html += '<div class="aiimg-prompt-item" data-id="' + p.id + '">' +
          '<div class="aiimg-prompt-item-title">' + escapeHtml(p.title) + '</div>' +
          (p.excerpt ? '<div class="aiimg-prompt-item-excerpt">' + escapeHtml(p.excerpt) + '</div>' : '') +
          '</div>';
      });
      if (append) els.promptList.insertAdjacentHTML('beforeend', html);
      else els.promptList.innerHTML = html;
    }
    var cnt = document.getElementById('aiimgPromptCount');
    if (cnt) cnt.textContent = '共 ' + list.length + ' 条';
    var more = document.getElementById('aiimgPromptMore');
    if (more) more.style.display = promptShown < list.length ? '' : 'none';
  }
  if (els.promptList) {
    els.promptList.addEventListener('click', function (e) {
      var item = e.target && e.target.closest ? e.target.closest('.aiimg-prompt-item') : null;
      if (!item) return;
      var found = prompts.find(function (p) { return p.id === parseInt(item.getAttribute('data-id'), 10); });
      if (found) {
        els.prompt.value = found.excerpt || found.title;
        els.promptCount.textContent = els.prompt.value.length;
        showToast('已填充提示词', 'success');
      }
      els.modalMask.style.display = 'none';
    });
  }
  if (els.pick) {
    els.pick.addEventListener('click', function () {
      els.modalMask.style.display = 'flex';
      els.promptSearch.value = '';
      promptFilter = '';
      renderPromptList(false);
      els.promptSearch.focus();
    });
  }
  if (els.modalClose) els.modalClose.addEventListener('click', function () { els.modalMask.style.display = 'none'; });
  if (els.modalMask) els.modalMask.addEventListener('click', function (e) { if (e.target === els.modalMask) els.modalMask.style.display = 'none'; });
  if (els.promptSearch) els.promptSearch.addEventListener('input', function () { promptFilter = els.promptSearch.value.trim(); renderPromptList(false); });
  var moreBtn = document.getElementById('aiimgPromptMore');
  if (moreBtn) moreBtn.addEventListener('click', function () { renderPromptList(true); });

  if (els.enhance) {
    els.enhance.addEventListener('click', function () {
      if (els.enhance.disabled) return;
      var src = els.prompt.value.trim();
      if (!src) { els.prompt.focus(); return showToast('请先输入描述', 'warning'); }
      var orig = els.enhance.textContent;
      els.enhance.disabled = true;
      els.enhance.textContent = '⏳ 优化中…';
      csrfFetch('/ai-image/api/enhance-prompt', {
        method: 'POST',
        body: JSON.stringify({ prompt: src })
      }, 90000).then(function (json) {
        els.enhance.disabled = false;
        els.enhance.textContent = orig;
        if (json.success && json.enhanced) {
          preEnhancePrompt = src;
          if (els.undoEnhanceBtn) els.undoEnhanceBtn.style.display = '';
          els.prompt.value = json.enhanced;
          els.promptCount.textContent = json.enhanced.length;
          saveDraft();
          showToast('提示词已优化，不满意可点「撤回原词」', 'success');
        } else {
          showToast(json.error || '优化失败', 'error');
        }
      }).catch(function () {
        els.enhance.disabled = false;
        els.enhance.textContent = orig;
        showToast('优化请求失败', 'error');
      });
    });
  }

  // ============ 草稿自动保存 / 优化撤回 / 清空 / 画布回流 ?remix= ============
  var draftTimer = null;
  function saveDraft() {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({
        prompt: els.prompt ? els.prompt.value : '',
        neg: els.negPrompt ? els.negPrompt.value : ''
      }));
    } catch (e) {
      // 忽略隐私模式
    }
  }
  function scheduleDraftSave() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, 400);
  }
  function restoreDraft() {
    try {
      var raw = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      if (!raw) return;
      if (raw.prompt && els.prompt && !els.prompt.value) {
        els.prompt.value = raw.prompt;
        els.promptCount.textContent = raw.prompt.length;
      }
      if (raw.neg && els.negPrompt && !els.negPrompt.value) {
        els.negPrompt.value = raw.neg;
        if (els.negCount) els.negCount.textContent = raw.neg.length;
      }
    } catch (e) {
      // 忽略损坏草稿
    }
  }
  if (els.prompt) els.prompt.addEventListener('input', scheduleDraftSave);
  if (els.negPrompt) els.negPrompt.addEventListener('input', scheduleDraftSave);
  if (els.undoEnhanceBtn) {
    els.undoEnhanceBtn.addEventListener('click', function () {
      if (!preEnhancePrompt) return;
      els.prompt.value = preEnhancePrompt;
      els.promptCount.textContent = preEnhancePrompt.length;
      preEnhancePrompt = '';
      els.undoEnhanceBtn.style.display = 'none';
      saveDraft();
      showToast('已撤回至优化前的提示词', 'info');
    });
  }
  if (els.clearPromptBtn) {
    els.clearPromptBtn.addEventListener('click', function () {
      if (els.prompt) { els.prompt.value = ''; els.promptCount.textContent = '0'; }
      if (els.negPrompt) { els.negPrompt.value = ''; if (els.negCount) els.negCount.textContent = '0'; }
      preEnhancePrompt = '';
      if (els.undoEnhanceBtn) els.undoEnhanceBtn.style.display = 'none';
      try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* ignore */ }
      showToast('已清空提示词与草稿', 'info');
    });
  }

  function handleIncomingRemix() {
    var params;
    try { params = new URLSearchParams(location.search); } catch (e) { return; }
    var remixId = parseInt(params.get('remix'), 10);
    var promptParam = params.get('prompt');
    if (remixId && remixId > 0) {
      csrfFetch('/ai-image/api/records/' + remixId, { method: 'GET' }, 15000).then(function (json) {
        if (json.success && json.data) {
          remixRecord(json.data);
          saveDraft();
        }
      }).catch(function () {});
      try {
        params.delete('remix');
        var qs = params.toString();
        history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
      } catch (e) { /* ignore */ }
    } else if (promptParam && els.prompt) {
      els.prompt.value = promptParam;
      els.promptCount.textContent = promptParam.length;
      saveDraft();
      showToast('已从创作画布带入提示词', 'success');
    } else {
      restoreDraft();
    }
  }

  // ============ 启动初始化 ============
  applyViewToggleUI();
  updateKeysBadge();
  renderModels();
  if (els.size) syncRatioPillsFromSize(els.size.value);
  handleIncomingRemix();
  loadHistory(1);
})();
