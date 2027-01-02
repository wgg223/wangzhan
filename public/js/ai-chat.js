/* global AiChatRenderer, AiChatEnhance, AiChatRP, AiChatWorkspace, AiChatLayout, AiChatHelp, AiAppearance, AiChatUiCards, AiChatWorkshop, AiChatHtmlCard */
/**
 * AI 聊天前端逻辑：会话管理、SSE 流式对话、消息操作、世界书/记忆/分支/角色/模型
 * 依赖 views/frontend/layout 的 utils.js（csrfFetch/showToast/escapeHtml/copyToClipboard）
 */
(function () {
  'use strict';

  var dataEl = document.getElementById('ai-chat-data');
  var page = dataEl ? JSON.parse(dataEl.textContent) : {};
  var ICON_TTS_PLAY = '<svg class="ui-icon ui-icon--sm" viewBox="0 0 24 24" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
  var ICON_TTS_STOP = '<svg class="ui-icon ui-icon--sm" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1"/></svg>';
  var ICON_MUTE = '<svg class="ui-icon ui-icon--sm" viewBox="0 0 24 24" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>';
  var csrfToken = page.csrfToken || getCsrfToken() || '';
  var canPickPrompt = !!page.canPickPrompt;
  var canShareLink = !!page.canShareLink;
  var canExport = !!page.canExport;
  var canGenerateImage = !!page.canGenerateImage;
  var prompts = page.prompts || [];

  var state = {
    conversations: [],
    roles: [],
    models: [],
    globalModels: [],
    providers: [],
    settings: { aiEnabled: true, streamEnabled: true },
    quota: null,
    quotaUnlimited: false,
    currentConv: null,
    messages: [],
    branches: [],
    worldBook: [],
    summaries: [],
    streaming: false,
    abortController: null,
    convSearch: '',
    presets: [],
    promptTemplates: [],
    folders: [],
    folderMap: {},
    rpDefaults: {},
    visualPrefs: { user_avatar: '', bg_mode: 'none', bg_url: '', bg_opacity: 24, bg_blur: 8 },
    regexScripts: [],
    roleRegexScripts: [],
    roleMediaExt: null,
    advConfig: null,
    uiStates: {},
    effectiveUiTemplates: [],
    messageUiSnapshots: {},
    dwLoreSnapshot: null,
    rpRules: { anti_robbery: false, anti_deification: false, anti_repeat: false, de_user_centric: false, story_panels: false, person_mode: 'auto' },
    mainBranchMsgCount: 0,
    helpSeen: false,
    tokenMode: 'balanced',
    contextSize: 16000,
    personas: [],
    rpConfig: { persona_id: null, prefill: '', hud_enabled: 0, hud_prompt: '', vn_mode: 0, group_muted: [] },
    hasMoreMessages: false,
    greetingCount: 0,
    greetingIndex: 0
  };

  var els = {};
  ['acConvList', 'acConvSearch', 'acNewChat', 'acQuotaBadge', 'acConvTitle', 'acMessages', 'acEmpty',
    'acInput', 'acSend', 'acStop', 'acRoleBtn', 'acRoleLabel',
    'acModelBtn', 'acModelLabel', 'acModelModal', 'acModelList',
    'acRoleModal', 'acRoleList', 'acRoleCreate', 'acRoleCreateModal', 'acNewRoleName', 'acNewRolePrompt', 'acNewRoleGreeting', 'acNewRoleDesc', 'acNewRolePersonality', 'acNewRoleScenario', 'acNewRoleExamples', 'acRoleSave',
    'acWorldList', 'acWorldAdd', 'acWorldImport', 'acWorldEditModal', 'acWorldEditTitle', 'acWorldName', 'acWorldKey', 'acWorldPos', 'acWorldInjectRole',
    'acWorldContent', 'acWorldConstant', 'acWorldSave', 'acWorldDelete', 'acWorldSecondary', 'acWorldSelective', 'acWorldSelLogic', 'acWorldGroup', 'acWorldGroupWeight', 'acWorldGroupOverride', 'acWorldMinAct', 'acWorldCaseSens', 'acWorldWholeWord', 'acWorldPreventRec', 'acWorldDelayRec', 'acWorldVectorized', 'acWorldUseRegex', 'acWorldUseProb', 'acWorldScanDepth', 'acWorldProbability', 'acWorldDepth', 'acWorldSelectiveWrap', 'acWorldDepthWrap', 'acWorldAutoHint', 'acWorldSourceTabs',
    'acMemoryEnabled', 'acRagEnabled', 'acMemoryMode', 'acMemorySave', 'acMemoryRefresh',
    'acAutoCompress', 'acCompressKeep', 'acCompressKeepVal', 'acCompressNow',
    'acMemoryBackfill', 'acMemoryBackfillModal', 'acBackfillStatus', 'acBackfillEmbWarn',
    'acBackfillProgress', 'acBackfillPhase', 'acBackfillBar', 'acBackfillMeta',
    'acBackfillCancel', 'acBackfillSummaries', 'acBackfillVectors', 'acBackfillGroups', 'acBackfillAll',
    'acImageGenBtn', 'acPredictBtn', 'acSuggestions',
    'acBranchList', 'acMenuBtn', 'acSidebar',
    'acModelsToggle', 'acModelsBody', 'acMyModels', 'acGlobalModels', 'acModelAddBtn', 'acModelAddRow',
    'acmProvider', 'acmKey', 'acmEndpoint', 'acmApiKey', 'acmDefault', 'acmSave', 'acmCancel', 'acmGetWrap', 'acmGetLink',
    'acmFetch', 'acmFetchWrap', 'acmFetchList', 'acmFetchUse', 'acmFetchTip',
    'acShareBtn', 'acShareModal', 'acShareUrl', 'acShareCopy', 'acShareToggle',
    'acPickPrompt', 'acPromptModal', 'acPromptSearch', 'acPromptList', 'acPromptCount', 'acPromptMore',
    'acFullscreenBtn', 'acApp', 'acThemeBtn',
    'acTtsVoice', 'acTtsRate', 'acTtsRateVal', 'acTtsPitch', 'acTtsPitchVal', 'acTtsToggle',
    'acRoleImport', 'acRoleExport', 'acRoleFileInput',
    'acRoleImportUrl', 'acRoleUrlModal', 'acRoleUrlInput', 'acRoleUrlFetch',
    'acRoleSearch', 'acRoleFilter', 'acChatExport', 'acChatImport', 'acChatFileInput',
    'acNewRoleAvatar', 'acNewRoleAvatarFile', 'acNewRoleAvatarBtn', 'acNewRoleAvatarPreview',
    'acWorldSearch', 'acWorldCount', 'acWorldEnableAll', 'acWorldDisableAll', 'acWorldDeleteAll',
    'acWorldFileImport', 'acWorldFileInput',
    'acInputTokens',
    'acPanel', 'acPanelToggle', 'acPanelRoleAvatar', 'acPanelRoleName', 'acPanelRoleDesc', 'acPanelRoleSwitch', 'acPanelBranchList',
    'acPresetSelect', 'acPresetSave', 'acPresetDelete',
    'acGenTemp', 'acGenTempVal', 'acGenTopP', 'acGenTopPVal', 'acGenTopK', 'acGenTopKVal',
    'acGenFreq', 'acGenFreqVal', 'acGenPres', 'acGenPresVal', 'acGenMax', 'acGenMaxVal', 'acGenSave',
    'acGenMinP', 'acGenMinPVal', 'acGenTopA', 'acGenTopAVal', 'acGenRepPen', 'acGenRepPenVal', 'acGenSeed', 'acGenStop',
    'acAuthorNote', 'acAuthorNoteDepth', 'acAuthorNoteDepthVal',
    'acPromptTemplate', 'acPromptTemplateManage',
    'acContextPreview', 'acContinueBtn', 'acImpersonateBtn',
    'acTemplateModal', 'acTemplateList', 'acTemplateName', 'acTemplateContent', 'acTemplateSave',
    'acPresetSaveModal', 'acPresetName', 'acPresetDefault', 'acPresetSaveConfirm',
    'acContextModal', 'acContextInfo', 'acContextProfileBar', 'acContextMessages',
    'acContextTestInput', 'acContextTestBtn', 'acContextWorld', 'acContextWorldWrap',
    'acBranchModal',
    'acNewGroup', 'acGroupBar', 'acGroupMembers', 'acGroupEdit',
    'acGroupModal', 'acGroupModalTitle', 'acGroupName', 'acGroupMode', 'acGroupMemberList', 'acGroupSave',
    'acRegexBtn', 'acRegexModal', 'acRegexModalTitle', 'acRegexListView', 'acRegexList', 'acRegexAdd', 'acRegexEditView',
    'acRegexName', 'acRegexFind', 'acRegexReplace', 'acRegexFlags', 'acRegexPlacement', 'acRegexSort', 'acRegexEnabled',
    'acRegexMinDepth', 'acRegexMaxDepth', 'acRegexTestSample', 'acRegexTestBtn', 'acRegexTestResult',
    'acRegexDelete', 'acRegexBack', 'acRegexSave',
    'acHelpBtn', 'acHelpModal', 'acHelpSearch', 'acHelpCats', 'acHelpCount', 'acHelpList', 'acHelpOk',
    'acConvTokens',
    'acNewRoleTags', 'acNewRolePostHistory', 'acNewRoleAltGreetings', 'acNewRoleCreator',
    'acNewRoleCreatorNotes', 'acNewRoleWorldBook',
    'acBookModal', 'acBookTitle', 'acBookDesc', 'acBookList', 'acBookCount', 'acBookAll', 'acBookNone',
    'acBookApply', 'acBookSkip',
    'acRoleShareModal', 'acRoleShareToggle', 'acRoleShareLicense', 'acRoleShareNotes', 'acRoleShareUrl',
    'acRoleShareCopy', 'acRoleShareSave',
    'acGreetingModal', 'acGreetingList',
    'acSidebarCollapse', 'acSidebarExpand', 'acSidebarBackdrop',
    'acMyModelsModal', 'acOpenMyModelsFromPicker', 'acAppearanceBtn',
    'acCmdOpenBtn', 'acInChatSearchBtn', 'acPinnedBtn', 'acScrollBottom',
    'acMoreToolsBtn', 'acMorePopover', 'acEmptyGreeting', 'acStarterGrid',
    'acTokenModeBtn', 'acTokenModal', 'acTmCtxBar', 'acTmCtxText',
    'acTmConvIn', 'acTmConvOut', 'acTmConvCached', 'acTmConvTotal',
    'acTmQuotaSummary', 'acTmCompressBtn', 'acTmPreviewBtn',
    'acTmReasoningEffort', 'acTmCtxCap', 'acTmWbPct', 'acTmSaveProfileBtn',
    'acTmAuditBtn', 'acTmAuditBox', 'acRoleViewToggle',
    'acPersonaBtn', 'acPersonaLabel', 'acPersonaModal', 'acStatusHud',
    'acLoadOlderWrap', 'acLoadOlderBtn',
    'acPrefillInput', 'acHudToggle', 'acVnToggle', 'acRpFormatToggle', 'acRpConfigSave',
    'acTtsAutoToggle', 'acTtsRoleBindBtn', 'acExportMd', 'acExportTxt', 'acExportJsonl', 'acExportStJsonl',
    'acWorldSticky', 'acWorldCooldown', 'acWorldDelay', 'acWorldExcludeRec']
    .forEach(function (id) { els[id] = document.getElementById(id); });

  // ============ 通用请求 ============

  function api(url, data, timeout) {
    return csrfFetch(url, {
      method: 'POST',
      body: JSON.stringify(data || {})
    }, timeout || 20000).catch(function (err) {
      throw new Error((err && err.message) || '网络请求失败');
    });
  }

  // 自动获取模型列表（更长超时，服务商 /models 接口可能较慢）
  function fetchModelsApi(payload) {
    return csrfFetch('/ai-chat/api/models/fetch', {
      method: 'POST',
      body: JSON.stringify(payload || {})
    }, 35000).catch(function (err) {
      throw new Error((err && err.message) || '获取模型失败');
    });
  }

  // SSE 流式请求（自定义：外部 signal + X-CSRF-Token；onEvent(event, data)，结束回调 '__end__'）
  function streamFetch(url, body, onEvent, signal) {
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': csrfToken
      },
      body: JSON.stringify(body),
      signal: signal
    }).then(function (resp) {
      if (!resp.ok) {
        // 错误响应可能不是 JSON（如网关 502 HTML 页），兜底显示 HTTP 状态
        return resp.json().catch(function () { return null; }).then(function (j) {
          var err = new Error((j && j.error) || '请求失败（HTTP ' + resp.status + '）');
          err.status = resp.status;
          throw err;
        });
      }
      if (!resp.body || !resp.body.getReader) {
        throw new Error('当前浏览器不支持流式响应');
      }
      var reader = resp.body.getReader();
      var decoder = new TextDecoder();
      var buffer = '';
      function parseBlock(block) {
        var event = 'message';
        var dataLines = [];
        block.split(/\r?\n/).forEach(function (line) {
          if (line.indexOf('event:') === 0) event = line.slice(6).trim();
          else if (line.indexOf('data:') === 0) dataLines.push(line.charAt(5) === ' ' ? line.slice(6) : line.slice(5));
        });
        if (!dataLines.length) return;
        try { onEvent(event, JSON.parse(dataLines.join('\n'))); } catch (e) { /* 忽略解析失败 */ }
      }
      function pump() {
        return reader.read().then(function (result) {
          if (result.done) {
            buffer += decoder.decode();
            if (buffer.trim()) {
              buffer.split(/\r?\n\r?\n/).forEach(function (b) { if (b.trim()) parseBlock(b); });
              buffer = '';
            }
            onEvent('__end__', null);
            return;
          }
          buffer += decoder.decode(result.value, { stream: true });
          var blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop();
          blocks.forEach(parseBlock);
          return pump();
        });
      }
      return pump();
    });
  }

  // ============ 引导数据 ============

  function loadBootstrap(opts) {
    var autoSelect = !opts || opts.autoSelect !== false;
    return fetch('/ai-chat/api/bootstrap', { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then(function (r) { return r.json(); })
      .then(function (json) {
        if (!json.success) throw new Error(json.error || '加载失败');
        var d = json.data;
        state.conversations = d.conversations || [];
        state.roles = d.roles || [];
        state.models = d.models || [];
        state.globalModels = d.globalModels || [];
        state.providers = d.providers || [];
        state.settings = {
          aiEnabled: !!d.aiEnabled,
          streamEnabled: !!d.streamEnabled,
          allowUserModels: !!d.allowUserModels,
          predictEnabled: !!d.predictEnabled,
          predictCount: d.predictCount || 3,
          defaultModelIsOwn: !!d.defaultModelIsOwn,
          memoryDefaults: d.memoryDefaults || {}
        };
        if (d.contextSize) state.contextSize = Number(d.contextSize) || 16000;
        var savedMode = null;
        try { savedMode = localStorage.getItem('ac_token_mode'); } catch (e) { /* ignore */ }
        state.tokenMode = (savedMode && ['economy', 'balanced', 'full'].indexOf(savedMode) !== -1)
          ? savedMode
          : (d.defaultTokenMode || 'balanced');
        syncTokenModeUI();
        applyPredictAvailability();
        state.quota = d.quota || null;
        state.quotaUnlimited = !!d.quotaUnlimited;
        canExport = !!d.canExport;
        canGenerateImage = !!d.canGenerateImage;
        state.canPublishNovels = !!d.canPublishNovels;
        state.modelSlots = d.modelSlots || {};
        state.uiTemplates = d.uiTemplates || [];
        state.illustStyles = d.illustStyles || [];
        applyExportVisibility();
        applyImageGenVisibility();
        state.presets = d.presets || [];
        state.promptTemplates = d.promptTemplates || [];
        state.regexScripts = d.regexScripts || [];
        state.personas = d.personas || [];
        state.folders = d.folders || [];
        state.folderMap = d.folderMap || {};
        state.rpDefaults = d.rpDefaults || {};
        state.visualPrefs = Object.assign(
          { user_avatar: '', bg_mode: 'none', bg_url: '', bg_opacity: 24, bg_blur: 8 },
          d.visualPrefs || {}
        );
        syncUserAvatarDisplays();
        applyChatBackground();
        renderBgRolePicker();
        if (window.AiChatRP) AiChatRP.syncPersonaLabel();
        if (window.AiChatLayout) {
          AiChatLayout.init({
            getCsrfToken: function () { return csrfToken; },
            getInitialLayout: function () { return d.layoutPrefs || null; }
          });
        }
        if (window.AiChatWorkshop && typeof AiChatWorkshop.init === 'function') {
          AiChatWorkshop.init({
            getState: function () { return state; },
            reloadBootstrap: function () { return loadBootstrap({ autoSelect: false }); }
          });
        }
        if (window.AiChatUiCards && typeof AiChatUiCards.bindGlobalActionBridge === 'function') {
          AiChatUiCards.bindGlobalActionBridge(function (actText) {
            if (window.AiChatHtmlCard && typeof AiChatHtmlCard.setPendingInteraction === 'function') {
              AiChatHtmlCard.setPendingInteraction(actText, '状态卡');
              showToast('指令已挂起，点聊天栏「发送」后生效', 'info');
            } else if (els.acInput) {
              els.acInput.value = actText;
              els.acInput.dispatchEvent(new Event('input', { bubbles: true }));
              els.acInput.focus();
            }
          });
        }
        probeActiveModelLatency();
        if (window.AiChatWorkspace) {
          AiChatWorkspace.initGlobalSearch({
            onJump: function (convId) {
              selectConversation(convId);
              if (window.innerWidth <= 820) closeMobileSidebar();
            }
          });
          AiChatWorkspace.initRoleWbEditor();
        }
        state.helpSeen = state.helpSeen || !!d.helpSeen;
        renderConversations();
        renderQuota();
        renderMyModels();
        renderProviderOptions();
        renderPresetSelect();
        renderPromptTemplateSelect();
        if (autoSelect && state.conversations.length) {
          selectConversation(state.conversations[0].id);
        }
        // 每个账户首次进入聊天页自动弹出使用指南（仅初始加载触发一次，已看过则不打扰）
        if (autoSelect && !state.helpSeen && !helpAutoShown) {
          helpAutoShown = true;
          setTimeout(function () { openHelp(); }, 450);
        }
        return true;
      });
  }

  // ============ 我的 API 模型（与 AI 生图 Key 填写一致） ============

  function renderProviderOptions() {
    if (!els.acmProvider) return;
    var cur = els.acmProvider.value;
    els.acmProvider.innerHTML = '<option value="">自定义</option>';
    state.providers.forEach(function (p) {
      var opt = document.createElement('option');
      opt.value = p.provider_key;
      opt.textContent = p.name + (p.requires_key ? '' : '（免费）');
      els.acmProvider.appendChild(opt);
    });
    if (cur) els.acmProvider.value = cur;
  }

  // 选择内置提供商 → 自动带出端点/默认模型/获取链接
  function applyProviderPreset() {
    var key = els.acmProvider.value;
    if (!key) {
      els.acmEndpoint.value = '';
      els.acmKey.value = '';
      els.acmGetWrap.hidden = true;
      return;
    }
    var p = state.providers.filter(function (x) { return x.provider_key === key; })[0];
    if (!p) return;
    els.acmEndpoint.value = p.api_base || '';
    els.acmKey.value = p.default_model || '';
    if (p.api_key_url) {
      els.acmGetLink.href = p.api_key_url;
      els.acmGetWrap.hidden = false;
    } else {
      els.acmGetWrap.hidden = true;
    }
  }

  function renderMyModels() {
    // 全局模型（只读展示）
    var g = els.acGlobalModels;
    g.innerHTML = '';
    if (state.globalModels.length) {
      var label = document.createElement('span');
      label.textContent = '站长全局模型：';
      g.appendChild(label);
      state.globalModels.forEach(function (m) {
        var s = document.createElement('span');
        s.textContent = m.name + (m.is_default ? ' ★' : '');
        g.appendChild(s);
      });
    } else {
      g.textContent = '站长未配置全局模型；添加我的模型优先使用，未配置时走免费兜底。';
    }

    // 我的模型行
    var wrap = els.acMyModels;
    wrap.innerHTML = '';
    if (!state.models.length) {
      wrap.innerHTML = '<p style="font-size:12px;color:var(--ac-muted);padding:6px 0;">还没有我的模型。选择下方内置提供商，填入 API Key 即可使用。</p>';
      return;
    }
    state.models.forEach(function (m) {
      var row = document.createElement('div');
      row.className = 'ac-model-line';
      row.dataset.modelId = m.id;

      var name = document.createElement('div');
      name.className = 'ac-model-line-name';
      var nm = document.createElement('span');
      nm.textContent = m.name;
      var mk = document.createElement('small');
      mk.textContent = m.model_key + (m.is_default ? ' ★默认' : '');
      name.appendChild(nm);
      name.appendChild(mk);
      if (window.AiChatWorkspace) {
        name.appendChild(AiChatWorkspace.buildCapabilityBadges(m.model_key));
      }

      var status = document.createElement('span');
      status.className = 'ac-model-line-status' + (m.has_key ? ' ok' : '');
      status.textContent = m.has_key ? '已配置' : '未配置';

      var ep = document.createElement('input');
      ep.type = 'text';
      ep.className = 'ac-model-input';
      ep.value = m.api_endpoint || '';
      ep.placeholder = 'API 端点';
      ep.setAttribute('data-f-role', 'ep');

      var key = document.createElement('input');
      key.type = 'password';
      key.className = 'ac-model-input';
      key.placeholder = m.has_key ? '已配置，填入覆盖' : 'API Key';
      key.setAttribute('data-f-role', 'key');

      var def = document.createElement('button');
      def.type = 'button';
      def.className = 'ac-btn ac-btn-sm';
      def.textContent = m.is_default ? '★ 默认' : '设为默认';
      def.addEventListener('click', function () { setDefaultMyModel(m.id); });

      var save = document.createElement('button');
      save.type = 'button';
      save.className = 'ac-btn ac-btn-primary ac-btn-sm';
      save.textContent = '保存';
      save.addEventListener('click', function () { saveMyModel(m, ep.value.trim(), key.value.trim()); });

      var test = document.createElement('button');
      test.type = 'button';
      test.className = 'ac-btn ac-btn-sm';
      test.textContent = '测试';
      test.addEventListener('click', function () { testMyModel(m.id, test); });

      var fetchBtn = document.createElement('button');
      fetchBtn.type = 'button';
      fetchBtn.className = 'ac-btn ac-btn-sm';
      fetchBtn.textContent = '获取';
      fetchBtn.title = '按端点 + Key 自动获取可用模型';
      fetchBtn.setAttribute('data-f-role', 'fetch');
      fetchBtn.addEventListener('click', function () { fetchModelsForRow(m, row); });

      var profileBtn = document.createElement('button');
      profileBtn.type = 'button';
      profileBtn.className = 'ac-btn ac-btn-sm';
      profileBtn.textContent = '画像';
      profileBtn.title = '配置上下文窗口、最大输出与思考支持';
      profileBtn.addEventListener('click', function () {
        if (window.__acOpenModelProfile) window.__acOpenModelProfile(m);
      });

      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'ac-btn ac-btn-sm';
      del.textContent = '删除';
      del.addEventListener('click', function () { deleteMyModel(m.id); });

      row.appendChild(name);
      row.appendChild(status);
      row.appendChild(ep);
      row.appendChild(key);
      row.appendChild(def);
      row.appendChild(save);
      row.appendChild(test);
      row.appendChild(fetchBtn);
      row.appendChild(profileBtn);
      row.appendChild(del);
      wrap.appendChild(row);
    });
  }

  function saveMyModel(m, endpoint, apiKey, modelKey) {
    api('/ai-chat/api/models', {
      id: m.id,
      name: m.name,
      model_key: modelKey || m.model_key,
      provider: m.provider,
      api_endpoint: endpoint,
      api_key: apiKey,
      is_default: m.is_default ? 1 : 0
    }).then(function () {
      showToast('已保存', 'success');
      loadBootstrap({ autoSelect: false });
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  // 已有模型行：按行内端点 + Key 获取模型列表，选择后直接更新该模型的 model_key
  function fetchModelsForRow(m, rowEl) {
    var ep = rowEl.querySelector('[data-f-role="ep"]').value.trim();
    var key = rowEl.querySelector('[data-f-role="key"]').value.trim();
    var btn = rowEl.querySelector('[data-f-role="fetch"]');
    if (!ep && !key) { showToast('请先填写 API 端点与 API Key', 'error'); return; }
    btn.disabled = true;
    btn.textContent = '…';
    fetchModelsApi({ id: m.id, api_endpoint: ep, api_key: key })
      .then(function (json) {
        var list = json.data || [];
        var old = rowEl.parentNode.querySelector('.ac-model-fetch-row[data-for="' + m.id + '"]');
        if (old) old.remove();
        var bar = document.createElement('div');
        bar.className = 'ac-model-fetch-row';
        bar.dataset.for = m.id;
        var sel = document.createElement('select');
        sel.className = 'ac-model-input';
        list.forEach(function (md) {
          var opt = document.createElement('option');
          opt.value = md.id;
          opt.textContent = md.id + (md.owned_by ? '（' + md.owned_by + '）' : '');
          sel.appendChild(opt);
        });
        var use = document.createElement('button');
        use.type = 'button';
        use.className = 'ac-btn ac-btn-primary ac-btn-sm';
        use.textContent = '设为模型';
        use.addEventListener('click', function () {
          if (!sel.value) return;
          saveMyModel(m, ep, key, sel.value);
          bar.remove();
        });
        var cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'ac-btn ac-btn-sm';
        cancel.textContent = '取消';
        cancel.addEventListener('click', function () { bar.remove(); });
        var tip = document.createElement('span');
        tip.className = 'ac-model-fetch-tip';
        tip.textContent = '共 ' + list.length + ' 个模型';
        bar.appendChild(sel);
        bar.appendChild(use);
        bar.appendChild(cancel);
        bar.appendChild(tip);
        rowEl.after(bar);
      })
      .catch(function (err) { showToast(err.message, 'error'); })
      .then(function () {
        btn.disabled = false;
        btn.textContent = '获取';
      });
  }

  function setDefaultMyModel(id) {
    var m = state.models.filter(function (x) { return x.id === id; })[0];
    if (!m) return;
    api('/ai-chat/api/models', {
      id: m.id, name: m.name, model_key: m.model_key, provider: m.provider,
      api_endpoint: m.api_endpoint, api_key: '', is_default: 1
    }).then(function () {
      showToast('已设为默认', 'success');
      loadBootstrap({ autoSelect: false });
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  function deleteMyModel(id) {
    if (!window.confirm('确定删除该模型？')) return;
    api('/ai-chat/api/models/delete', { id: id }).then(function () {
      showToast('已删除', 'success');
      loadBootstrap({ autoSelect: false });
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  function testMyModel(id, btn) {
    btn.disabled = true;
    btn.textContent = '测试中…';
    api('/ai-chat/api/models/test', { id: id }).then(function (json) {
      var ms = json.data && json.data.latencyMs != null ? json.data.latencyMs : null;
      var suffix = ms != null ? '（' + ms + 'ms）' : '';
      showToast('连接成功' + suffix + '：' + String((json.data && json.data.reply) || '').slice(0, 50), 'success');
      var row = document.querySelector('.ac-model-line[data-model-id="' + id + '"] .ac-model-line-status');
      if (row && ms != null) { row.textContent = ' ' + ms + 'ms'; row.classList.add('ok'); }
    }).catch(function (err) {
      showToast(err.message || '测试失败', 'error');
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '测试';
    });
  }

  function resetAddModelForm() {
    els.acModelAddRow.hidden = true;
    els.acModelAddBtn.style.display = '';
    els.acmProvider.value = '';
    els.acmKey.value = '';
    els.acmEndpoint.value = '';
    els.acmApiKey.value = '';
    els.acmDefault.checked = false;
    els.acmGetWrap.hidden = true;
    els.acmFetchWrap.hidden = true;
    els.acmFetchList.innerHTML = '';
    els.acmFetchTip.textContent = '';
  }

  // ============ 提示词库选择（同 AI 生图：浏览全部 + 搜索 + 分页） ============
  var PROMPT_PAGE_SIZE = 100;
  var promptFilter = '';
  var promptShown = 0;

  function matchedPrompts() {
    var f = promptFilter.toLowerCase();
    if (!f) return prompts;
    return prompts.filter(function (p) {
      return (p.title || '').toLowerCase().indexOf(f) !== -1 ||
        (p.excerpt || '').toLowerCase().indexOf(f) !== -1;
    });
  }

  function renderPromptList(append) {
    if (!els.acPromptList) return;
    var list = matchedPrompts();
    if (!append) {
      els.acPromptList.innerHTML = '';
      promptShown = 0;
    }
    var chunk = list.slice(promptShown, promptShown + PROMPT_PAGE_SIZE);
    promptShown += chunk.length;
    if (!chunk.length) {
      if (promptShown === 0) {
        els.acPromptList.innerHTML = '<p style="font-size:13px;color:var(--text-muted);padding:14px 0;">未找到匹配的提示词</p>';
      }
      els.acPromptCount.textContent = '共 ' + list.length + ' 条';
      els.acPromptMore.style.display = 'none';
      return;
    }
    var html = '';
    chunk.forEach(function (p) {
      html += '<div class="ac-prompt-item" data-id="' + p.id + '">' +
        '<div class="ac-prompt-item-title">' + escapeHtml(p.title) + '</div>' +
        (p.excerpt ? '<div class="ac-prompt-item-excerpt">' + escapeHtml(p.excerpt) + '</div>' : '') +
        '</div>';
    });
    if (append) {
      els.acPromptList.insertAdjacentHTML('beforeend', html);
    } else {
      els.acPromptList.innerHTML = html;
    }
    els.acPromptCount.textContent = '共 ' + list.length + ' 条' + (promptShown < list.length ? ' · 已显示 ' + promptShown : '');
    els.acPromptMore.style.display = promptShown < list.length ? '' : 'none';
  }

  function openPromptPicker() {
    els.acPromptSearch.value = '';
    promptFilter = '';
    renderPromptList(false);
    showModal('acPromptModal');
    els.acPromptSearch.focus();
  }

  // ============ 会话分享链接（同 AI 生图分享链接） ============
  var shareToken = null;
  var shareEnabled = true;

  function updateShareBtn() {
    if (!els.acShareBtn) return;
    els.acShareBtn.style.display = (canShareLink && state.currentConv) ? '' : 'none';
  }

  function openShareModal() {
    if (!state.currentConv) return;
    api('/share/api/create', { source_type: 'ai_chat', source_id: state.currentConv.id })
      .then(function (json) {
        if (json.success) {
          shareToken = json.token;
          shareEnabled = true;
          els.acShareUrl.value = location.origin + json.url;
          els.acShareToggle.style.display = 'inline-block';
          els.acShareToggle.textContent = '停用链接';
          els.acShareToggle.className = 'ac-btn ac-btn-danger ac-btn-sm';
          showModal('acShareModal');
          els.acShareUrl.select();
        } else {
          showToast(json.error || '创建分享链接失败', 'error');
        }
      })
      .catch(function (err) { showToast(err.message || '创建分享链接失败', 'error'); });
  }

  function toggleShare() {
    if (!shareToken) return;
    api('/share/api/' + (shareEnabled ? 'disable' : 'enable'), { token: shareToken })
      .then(function (json) {
        if (json.success) {
          shareEnabled = !shareEnabled;
          els.acShareToggle.textContent = shareEnabled ? '停用链接' : '启用链接';
          els.acShareToggle.className = shareEnabled
            ? 'ac-btn ac-btn-danger ac-btn-sm'
            : 'ac-btn ac-btn-primary ac-btn-sm';
          showToast(shareEnabled ? '链接已启用' : '链接已停用', 'success');
        } else {
          showToast(json.error || '操作失败', 'error');
        }
      })
      .catch(function (err) { showToast(err.message || '操作失败', 'error'); });
  }

  // ============ 渲染：会话栏 ============

  function sortConversations() {
    state.conversations.sort(function (a, b) {
      var pa = a.status === 'pinned' ? 1 : 0;
      var pb = b.status === 'pinned' ? 1 : 0;
      if (pa !== pb) return pb - pa;
      var ta = String(a.updated_at || '');
      var tb = String(b.updated_at || '');
      if (ta !== tb) return tb.localeCompare(ta);
      return (b.id || 0) - (a.id || 0);
    });
  }

  function pinConversation(c, pinned) {
    api('/ai-chat/api/conversations/pin', { id: c.id, pinned: !!pinned }).then(function (json) {
      c.status = (json.data && json.data.status) || (pinned ? 'pinned' : 'active');
      if (state.currentConv && state.currentConv.id === c.id) state.currentConv.status = c.status;
      sortConversations();
      renderConversations();
      showToast(pinned ? '已置顶会话' : '已取消置顶');
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  function renameConversationTo(c, newTitle) {
    var title = String(newTitle || '').trim();
    if (!title || title === c.title) return;
    api('/ai-chat/api/conversations/rename', { id: c.id, title: title }).then(function () {
      c.title = title;
      if (state.currentConv && state.currentConv.id === c.id && els.acConvTitle) {
        els.acConvTitle.textContent = c.title;
      }
      renderConversations();
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  function deleteConversationItem(c) {
    // 流式中删除当前会话会清空 state.messages/DOM，导致进行中的回复渲染错位
    if (state.streaming && state.currentConv && state.currentConv.id === c.id) {
      showToast('正在生成中，请稍候再删除当前会话', 'error');
      return;
    }
    if (!window.confirm('确定删除该会话？所有消息将一并删除')) return;
    api('/ai-chat/api/conversations/delete', { id: c.id }).then(function () {
      state.conversations = state.conversations.filter(function (x) { return x.id !== c.id; });
      if (state.currentConv && state.currentConv.id === c.id) {
        state.currentConv = null;
        state.messages = [];
        renderMessages();
        els.acConvTitle.textContent = '新对话';
        updateModelLabel();
      }
      renderConversations();
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  function startTopbarTitleRename() {
    if (!state.currentConv || !els.acConvTitle) return;
    if (els.acConvTitle.dataset.renaming === '1') return;
    var conv = state.currentConv;
    var oldTitle = conv.title || '新对话';
    els.acConvTitle.dataset.renaming = '1';
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'ac-topbar-rename-input';
    input.value = oldTitle;
    input.maxLength = 100;
    els.acConvTitle.textContent = '';
    els.acConvTitle.appendChild(input);
    input.focus();
    input.select();
    var done = false;
    function finish(save) {
      if (done) return;
      done = true;
      var val = input.value.trim();
      els.acConvTitle.dataset.renaming = '';
      els.acConvTitle.textContent = (save && val) ? val : oldTitle;
      if (save && val && val !== oldTitle) renameConversationTo(conv, val);
    }
    input.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', function () { finish(true); });
  }

  function promptMoveConvToFolder(conv) {
    if (!conv) return;
    if (!state.folders.length) {
      showToast('请先点击文件夹栏的「＋」创建文件夹', 'info');
      return;
    }
    var hint = state.folders.map(function (f, i) { return (i + 1) + '. ' + f.name; }).join('\n');
    var ans = window.prompt('将「' + (conv.title || '新对话') + '」移动到哪个文件夹？（输入编号，输入 0 移出文件夹）：\n' + hint, '');
    if (ans === null) return;
    var num = parseInt(ans.trim(), 10);
    var folderId = null;
    if (num > 0 && state.folders[num - 1]) folderId = state.folders[num - 1].id;
    else if (num !== 0) { showToast('编号无效', 'warning'); return; }
    api('/ai-chat/api/conversations/folder', { conversation_id: conv.id, folder_id: folderId }).then(function () {
      if (folderId) state.folderMap[conv.id] = folderId;
      else delete state.folderMap[conv.id];
      renderConversations();
      showToast(folderId ? '已移入文件夹' : '已移出文件夹', 'success');
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  function renderConversations() {
    var folderBar = document.getElementById('acFolderBar');
    if (window.AiChatWorkspace && folderBar) {
      AiChatWorkspace.renderFolderBar(folderBar, {
        folders: state.folders,
        folderMap: state.folderMap,
        onFilterChange: function () { renderConversations(); },
        onCreateFolder: function () {
          var name = window.prompt('输入新文件夹名称（最多 40 字）：', '');
          if (!name || !name.trim()) return;
          api('/ai-chat/api/folders', { name: name.trim() }).then(function (json) {
            if (json.success && json.data) {
              state.folders.push(json.data);
              renderConversations();
              showToast('文件夹已创建', 'success');
            }
          }).catch(function (err) { showToast(err.message, 'error'); });
        },
        onDeleteFolder: function (fid, fname) {
          if (!window.confirm('删除文件夹「' + fname + '」？（其中的会话不会被删除，会归回未分组）')) return;
          api('/ai-chat/api/folders/delete', { id: fid }).then(function () {
            state.folders = state.folders.filter(function (f) { return f.id !== fid; });
            Object.keys(state.folderMap).forEach(function (cid) {
              if (state.folderMap[cid] === fid) delete state.folderMap[cid];
            });
            renderConversations();
            showToast('文件夹已删除', 'success');
          }).catch(function (err) { showToast(err.message, 'error'); });
        }
      });
    }
    var kw = state.convSearch.toLowerCase();
    var list = state.conversations.filter(function (c) {
      if (kw && String(c.title || '').toLowerCase().indexOf(kw) === -1) return false;
      if (window.AiChatWorkspace && !AiChatWorkspace.matchesActiveFolder(c.id, state.folderMap)) return false;
      return true;
    });
    if (window.AiChatEnhance && typeof AiChatEnhance.renderGroupedConversations === 'function') {
      AiChatEnhance.renderGroupedConversations(els.acConvList, list, state.currentConv ? state.currentConv.id : null, {
        onSelect: function (id) {
          selectConversation(id);
          if (window.innerWidth <= 820) closeMobileSidebar();
        },
        onPin: pinConversation,
        onRename: renameConversationTo,
        onFolder: promptMoveConvToFolder,
        onDelete: deleteConversationItem
      });
      return;
    }
    els.acConvList.innerHTML = '';
    if (!list.length) {
      els.acConvList.innerHTML = '<div style="padding:14px;font-size:12px;color:var(--ac-muted);text-align:center;">暂无会话</div>';
      return;
    }
    list.forEach(function (c) {
      var item = document.createElement('div');
      item.className = 'ac-conv-item' + (state.currentConv && state.currentConv.id === c.id ? ' active' : '');
      item.textContent = (c.is_group ? ' ' : '') + (c.title || '新对话');
      item.addEventListener('click', function () { selectConversation(c.id); });
      els.acConvList.appendChild(item);
    });
  }

  function renderQuota() {
    if (state.quotaUnlimited) {
      els.acQuotaBadge.textContent = '管理员 · 不限量';
      els.acQuotaBadge.className = 'ac-quota-badge';
      return;
    }
    // 当前会话走用户自己的 API：不受站内配额/条数限制
    if (convUsesOwnModel(state.currentConv)) {
      els.acQuotaBadge.textContent = '自有 API · 不限量';
      els.acQuotaBadge.className = 'ac-quota-badge own';
      return;
    }
    var q = state.quota || {};
    var remaining = typeof q.remaining === 'number' ? q.remaining : q.dailyLimit - q.dailyUsed;
    var tokRem = typeof q.remainingTokens === 'number' ? q.remainingTokens : null;
    var tokLimit = q.dailyTokenLimit || 0;
    var tokBlocked = tokLimit > 0 && tokRem != null && tokRem <= 0;
    var tokWarn = tokLimit > 0 && tokRem != null && tokRem <= tokLimit * 0.15;
    els.acQuotaBadge.textContent = '今日剩余 ' + Math.max(0, remaining) + '/' + (q.dailyLimit || 0);
    if (tokLimit > 0) {
      els.acQuotaBadge.title = '今日 Token 剩余 ' + formatCompactTokens(Math.max(0, tokRem)) + '/' + formatCompactTokens(tokLimit) +
        '（累计缓存命中 ' + formatCompactTokens(q.cachedTokensTotal || 0) + '）';
    } else if (q.dailyTokensUsed > 0) {
      els.acQuotaBadge.title = '今日已用 ' + formatCompactTokens(q.dailyTokensUsed) + ' tokens';
    } else {
      els.acQuotaBadge.title = '';
    }
    els.acQuotaBadge.className = 'ac-quota-badge' + ((remaining <= 0 || tokBlocked) ? ' blocked' : (remaining <= 5 || tokWarn) ? ' warn' : '');
  }

  // ============ 会话选择 / 消息加载 ============

  function selectConversation(convId) {
    // 流式生成中禁止切换/刷新会话：否则 state.messages 被新会话覆盖，
    // startStream 闭包里的 finalizeMessage 会把完成回复渲染进错误会话的 DOM
    if (state.streaming) { showToast('正在生成中，请稍候再切换会话', 'error'); return; }
    var conv = state.conversations.filter(function (c) { return c.id === convId; })[0];
    if (!conv) return;
    clearSuggestions();
    state.currentConv = conv;
    renderConversations();
    els.acConvTitle.textContent = conv.title || '新对话';
    updateRoleLabel();
    updateModelLabel();
    renderQuota();
    updateShareBtn();
    renderGroupBar();
    closeAllModals();
    fetch('/ai-chat/api/conversations/' + conv.id + '/messages?limit=40', { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then(function (r) { return r.json(); })
      .then(function (json) {
        if (!json.success) throw new Error(json.error || '加载失败');
        state.messages = (json.data.messages || []).map(function (m) {
          if (m.is_image) { m.isImage = true; m.imageUrl = m.image_url; m.imagePrompt = m.content; }
          return m;
        });
        state.branches = json.data.branches || [];
        state.mainBranchMsgCount = Number(json.data.mainBranchMsgCount) || 0;
        state.mainBranchWordCount = Number(json.data.mainBranchWordCount) || 0;
        state.worldBook = json.data.worldBook || [];
        state.roleWorldBook = json.data.roleWorldBook || [];
        state.contextProfile = json.data.contextProfile || null;
        if (state.contextProfile && state.contextProfile.contextSize) {
          state.contextSize = state.contextProfile.contextSize;
        }
        state.summaries = json.data.summaries || [];
        state.rpConfig = json.data.rpConfig || { persona_id: null, prefill: '', hud_enabled: 0, hud_prompt: '', vn_mode: 0, group_muted: [] };
        state.rpRules = json.data.rpRules || { anti_robbery: false, anti_deification: false, anti_repeat: false, de_user_centric: false, story_panels: false, person_mode: 'auto' };
        state.roleMediaExt = json.data.roleMediaExt || null;
        state.roleRegexScripts = json.data.roleRegexScripts || [];
        state.advConfig = json.data.advConfig || {};
        state.uiStates = json.data.uiStates || {};
        state.effectiveUiTemplates = json.data.effectiveUiTemplates || [];
        state.messageUiSnapshots = json.data.messageUiSnapshots || {};
        state.dwLoreSnapshot = json.data.dwLoreSnapshot || null;
        syncStyleFilterUI();
        renderActiveUiStateCards();
        if (window.AiChatHtmlCard && typeof AiChatHtmlCard.pushHostSnapshotAll === 'function') {
          setTimeout(function () { AiChatHtmlCard.pushHostSnapshotAll(); }, 80);
        }
        state.hasMoreMessages = !!json.data.hasMore;
        state.greetingCount = Number(json.data.greetingCount) || 0;
        state.greetingIndex = 0;
        if (els.acLoadOlderWrap) els.acLoadOlderWrap.hidden = !state.hasMoreMessages;
        syncRpConfigUI();
        syncRpRulesUI();
        if (window.AiChatHtmlCard) {
          var roleObj = conv.role_id ? state.roles.filter(function (r) { return r.id === conv.role_id; })[0] : null;
          AiChatHtmlCard.syncTopbarReplayBtn(state.roleMediaExt);
          if (state.roleMediaExt && state.roleMediaExt.intro_video_url) {
            AiChatHtmlCard.playIntroVideo(state.roleMediaExt, {
              convId: conv.id,
              roleId: conv.role_id,
              roleName: roleObj ? roleObj.name : ''
            });
          }
        }
        renderGroupBar();
        renderMessages();
        populatePanel();
        checkAutoCompress();
        fetchPredictions(); // 切回已有对话时也补一次建议，不必等下一轮回复
      })
      .catch(function (err) { showToast(err.message, 'error'); });
  }

  function syncRpConfigUI() {
    var cfg = state.rpConfig || {};
    if (els.acPrefillInput) els.acPrefillInput.value = cfg.prefill || '';
    if (els.acHudToggle) els.acHudToggle.checked = !!cfg.hud_enabled;
    if (els.acVnToggle) els.acVnToggle.checked = !!cfg.vn_mode;
    if (window.AiChatRP) {
      AiChatRP.syncPersonaLabel();
      AiChatRP.updateStatusHud(state.messages, !!cfg.hud_enabled);
      var role = (state.currentConv && state.currentConv.role_id)
        ? state.roles.filter(function (r) { return r.id === state.currentConv.role_id; })[0]
        : null;
      AiChatRP.applyVnMode(!!cfg.vn_mode, role ? role.avatar : '');
    }
    syncUserAvatarDisplays();
    applyChatBackground();
    renderBgRolePicker();
  }

  // ============ 对话头像（角色卡默认图 / 用户头像）与聊天背景 ============

  function getActiveUserIdentity() {
    var personas = state.personas || [];
    var activeId = state.rpConfig && state.rpConfig.persona_id;
    var activePersona = activeId ? personas.filter(function (p) { return p.id === activeId; })[0] : null;
    if (!activePersona) activePersona = personas.filter(function (p) { return p.is_default; })[0] || null;
    var vp = state.visualPrefs || {};
    var pageUser = (page && page.user) || {};
    return {
      name: (activePersona && activePersona.name) || pageUser.nickname || pageUser.username || '我',
      avatar: (activePersona && activePersona.avatar) || vp.user_avatar || pageUser.avatar || ''
    };
  }

  function syncUserAvatarDisplays() {
    var ident = getActiveUserIdentity();
    var sideImg = document.getElementById('acSidebarUserAvatar');
    if (sideImg) {
      if (ident.avatar) { sideImg.src = ident.avatar; sideImg.hidden = false; }
      else { sideImg.hidden = true; }
    }
    var vp = state.visualPrefs || {};
    var pageUser = (page && page.user) || {};
    var previewSrc = vp.user_avatar || pageUser.avatar || '';
    var pImg = document.getElementById('acMyAvatarPreview');
    var pFallback = document.getElementById('acMyAvatarFallback');
    if (pImg) {
      if (previewSrc) { pImg.src = previewSrc; pImg.hidden = false; if (pFallback) pFallback.hidden = true; }
      else { pImg.hidden = true; if (pFallback) { pFallback.hidden = false; pFallback.textContent = (ident.name || '我').slice(0, 1); } }
    }
  }

  function applyChatBackground() {
    if (!document.body) return;
    var vp = state.visualPrefs || {};
    var mode = vp.bg_mode || 'none';
    var role = (state.currentConv && state.currentConv.role_id)
      ? state.roles.filter(function (r) { return r.id === state.currentConv.role_id; })[0]
      : null;
    var url = '';
    if (mode === 'role') url = (role && role.avatar) || '';
    else if (mode === 'custom') url = vp.bg_url || '';

    var modeSel = document.getElementById('acBgModeSelect');
    if (modeSel) modeSel.value = mode;
    var opSlider = document.getElementById('acBgOpacity');
    var opVal = document.getElementById('acBgOpacityVal');
    var blSlider = document.getElementById('acBgBlur');
    var blVal = document.getElementById('acBgBlurVal');
    var opacity = Math.min(Math.max(Number(vp.bg_opacity) || 24, 5), 85);
    var blur = Math.min(Math.max(vp.bg_blur != null ? Number(vp.bg_blur) : 8, 0), 24);
    if (opSlider) opSlider.value = opacity;
    if (opVal) opVal.textContent = opacity;
    if (blSlider) blSlider.value = blur;
    if (blVal) blVal.textContent = blur;

    if (url) {
      var safeUrl = String(url).replace(/["'()\\\r\n]/g, '');
      document.body.classList.add('ac-has-chat-bg');
      document.body.style.setProperty('--ac-chat-bg-img', 'url("' + safeUrl + '")');
      document.body.style.setProperty('--ac-chat-bg-opacity', (opacity / 100).toFixed(2));
      document.body.style.setProperty('--ac-chat-bg-blur', blur + 'px');
    } else {
      document.body.classList.remove('ac-has-chat-bg');
      document.body.style.removeProperty('--ac-chat-bg-img');
      document.body.style.removeProperty('--ac-chat-bg-opacity');
      document.body.style.removeProperty('--ac-chat-bg-blur');
    }
  }

  function renderBgRolePicker() {
    var wrap = document.getElementById('acBgRolePicker');
    if (!wrap) return;
    wrap.textContent = '';
    var withImg = state.roles.filter(function (r) { return r && r.avatar; });
    if (!withImg.length) {
      var empty = document.createElement('span');
      empty.className = 'ac-bg-empty';
      empty.textContent = '上传带图片的角色卡后，可在此一键设为对话背景';
      wrap.appendChild(empty);
      return;
    }
    var vp = state.visualPrefs || {};
    withImg.slice(0, 12).forEach(function (r) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ac-bg-role-thumb' + (vp.bg_mode === 'custom' && vp.bg_url === r.avatar ? ' is-active' : '');
      btn.title = '用「' + (r.name || '角色') + '」图片作为背景';
      var img = document.createElement('img');
      img.src = r.avatar;
      img.alt = r.name || '';
      btn.appendChild(img);
      btn.addEventListener('click', function () {
        saveVisualPrefs({ bg_mode: 'custom', bg_url: r.avatar });
        showToast('已将背景切换为「' + r.name + '」', 'success');
      });
      wrap.appendChild(btn);
    });
  }

  function saveVisualPrefs(patch) {
    state.visualPrefs = Object.assign({}, state.visualPrefs || {}, patch || {});
    syncUserAvatarDisplays();
    applyChatBackground();
    renderBgRolePicker();
    if (patch && patch.user_avatar !== undefined) renderMessages();
    return api('/ai-chat/api/visual-prefs', patch || {}).then(function (json) {
      if (json && json.success && json.data) {
        state.visualPrefs = json.data;
        syncUserAvatarDisplays();
        applyChatBackground();
        renderBgRolePicker();
      }
      return json;
    }).catch(function (err) {
      showToast((err && err.message) || '保存外观偏好失败', 'error');
    });
  }

  function uploadChatMedia(file) {
    if (!file) return Promise.reject(new Error('未选择文件'));
    if (file.size > 4 * 1024 * 1024) return Promise.reject(new Error('图片不能超过 4MB'));
    var fd = new FormData();
    fd.append('file', file);
    return fetch('/ai-chat/api/media/upload', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrfToken, 'X-Requested-With': 'XMLHttpRequest' },
      body: fd
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || !j.success || !j.data || !j.data.url) {
          throw new Error(j.error || '图片上传失败');
        }
        return j.data.url;
      });
    });
  }

  function loadOlderMessages() {
    if (!state.currentConv || !state.messages.length || !state.hasMoreMessages) return;
    var oldestId = state.messages[0].id;
    var prevScrollH = els.acMessages.scrollHeight;
    var prevScrollTop = els.acMessages.scrollTop;
    if (els.acLoadOlderBtn) { els.acLoadOlderBtn.disabled = true; els.acLoadOlderBtn.textContent = '加载中…'; }
    fetch('/ai-chat/api/conversations/' + state.currentConv.id + '/messages?limit=40&before_id=' + oldestId, {
      headers: { 'X-Requested-With': 'XMLHttpRequest' }
    })
      .then(function (r) { return r.json(); })
      .then(function (json) {
        if (!json.success) throw new Error(json.error || '加载失败');
        var older = (json.data.messages || []).map(function (m) {
          if (m.is_image) { m.isImage = true; m.imageUrl = m.image_url; m.imagePrompt = m.content; }
          return m;
        });
        state.messages = older.concat(state.messages);
        state.hasMoreMessages = !!json.data.hasMore;
        if (els.acLoadOlderWrap) els.acLoadOlderWrap.hidden = !state.hasMoreMessages;
        renderMessages();
        els.acMessages.scrollTop = els.acMessages.scrollHeight - prevScrollH + prevScrollTop;
      })
      .catch(function (err) { showToast(err.message, 'error'); })
      .then(function () {
        if (els.acLoadOlderBtn) { els.acLoadOlderBtn.disabled = false; els.acLoadOlderBtn.textContent = '加载更早消息'; }
      });
  }

  function updateRoleLabel() {
    if (state.currentConv && state.currentConv.is_group) {
      els.acRoleLabel.textContent = '群聊';
      els.acRoleBtn.classList.add('active');
      return;
    }
    var role = null;
    if (state.currentConv && state.currentConv.role_id) {
      role = state.roles.filter(function (r) { return r.id === state.currentConv.role_id; })[0] || null;
    }
    els.acRoleLabel.textContent = role ? role.name : '角色';
    els.acRoleBtn.classList.toggle('active', !!role);
  }

  // ============ 会话模型选择 ============

  function updateModelLabel() {
    var key = state.currentConv ? (state.currentConv.model || '') : '';
    var name = '';
    if (key) {
      var m = state.models.filter(function (x) { return x.model_key === key; })[0] ||
        state.globalModels.filter(function (x) { return x.model_key === key; })[0];
      name = m ? m.name : key;
    }
    els.acModelLabel.textContent = name || '自动';
    els.acModelBtn.classList.toggle('active', !!name);
  }

  function openModelModal() {
    if (!state.currentConv) { showToast('请先创建会话', 'error'); return; }
    renderModelList();
    showModal('acModelModal');
  }

  function renderModelList() {
    var wrap = els.acModelList;
    wrap.innerHTML = '';
    var cur = state.currentConv.model || '';

    var auto = document.createElement('div');
    auto.className = 'ac-model-pick-item' + (cur ? '' : ' active');
    auto.innerHTML = '<div class="ac-model-pick-info"><div class="ac-model-pick-name">自动选择<small>我的模型 → 全局模型 → 默认/免费兜底</small></div></div><span class="ac-model-pick-tag">推荐</span>';
    auto.addEventListener('click', function () { pickModel(''); });
    wrap.appendChild(auto);

    var items = [];
    state.models.forEach(function (m) { items.push({ m: m, scope: '我的' }); });
    state.globalModels.forEach(function (m) { items.push({ m: m, scope: '全局' }); });
    if (!items.length) {
      wrap.appendChild(emptyModelHint());
      return;
    }
    items.forEach(function (it) {
      var m = it.m;
      var usable = it.scope !== '我的' || !!m.has_key;
      var item = document.createElement('div');
      item.className = 'ac-model-pick-item' + (cur === m.model_key ? ' active' : '') + (usable ? '' : ' disabled');
      var info = document.createElement('div');
      info.className = 'ac-model-pick-info';
      var name = document.createElement('div');
      name.className = 'ac-model-pick-name';
      name.textContent = m.name;
      var sub = document.createElement('small');
      sub.textContent = m.model_key + (m.is_default ? ' · 默认' : '');
      name.appendChild(sub);
      info.appendChild(name);
      item.appendChild(info);
      var tag = document.createElement('span');
      tag.className = 'ac-model-pick-tag';
      tag.textContent = usable ? it.scope : '未配置 Key';
      item.appendChild(tag);
      if (usable) {
        item.addEventListener('click', function () { pickModel(m.model_key); });
      }
      wrap.appendChild(item);
    });
  }

  function emptyModelHint() {
    var p = document.createElement('p');
    p.style.cssText = 'font-size:13px;color:var(--text-muted);padding:14px 0;';
    p.textContent = '当前没有可用模型，可在上方「我的 API 模型」卡片添加，或等待站长配置全局模型。';
    return p;
  }

  function pickModel(modelKey) {
    api('/ai-chat/api/conversations/model', { id: state.currentConv.id, model: modelKey })
      .then(function () {
        state.currentConv.model = modelKey;
        updateModelLabel();
        renderQuota();
        hideModal('acModelModal');
        showToast(modelKey ? '模型已切换' : '已切换为自动选择', 'success');
      })
      .catch(function (err) { showToast(err.message, 'error'); });
  }

  // ============ 消息渲染 ============

  function formatCompactTokens(n) {
    var v = Number(n) || 0;
    if (v >= 1000000) return (v / 1000000).toFixed(2).replace(/\.00$/, '') + 'M';
    if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(v);
  }

  function syncTokenModeUI() {
    var mode = state.tokenMode || 'balanced';
    var labels = { economy: '省流', balanced: '均衡', full: '完整' };
    if (els.acTokenModeBtn) {
      els.acTokenModeBtn.textContent = labels[mode] || '均衡';
      els.acTokenModeBtn.setAttribute('data-mode', mode);
    }
    document.querySelectorAll('[data-token-mode]').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-token-mode') === mode);
    });
  }

  function setTokenMode(mode) {
    if (['economy', 'balanced', 'full'].indexOf(mode) === -1) return;
    state.tokenMode = mode;
    try { localStorage.setItem('ac_token_mode', mode); } catch (e) { /* ignore */ }
    syncTokenModeUI();
    showToast('已切换为「' + ({ economy: '省流', balanced: '均衡', full: '完整' }[mode]) + '」模式');
    if (els.acTokenModal && !els.acTokenModal.hidden) refreshTokenModal();
  }

  function refreshTokenModal() {
    if (!els.acTokenModal) return;
    var qUrl = '/ai-chat/api/token-stats?mode=' + encodeURIComponent(state.tokenMode || 'balanced');
    if (state.currentConv && state.currentConv.id) qUrl += '&conversation_id=' + state.currentConv.id;
    fetch(qUrl, { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then(function (r) { return r.json(); })
      .then(function (json) {
        if (!json.success || !json.data) return;
        var d = json.data;
        if (d.contextProfile) {
          state.contextProfile = d.contextProfile;
          state.contextSize = d.contextProfile.contextSize || state.contextSize;
          document.querySelectorAll('[data-ctx-preset]').forEach(function (btn) {
            btn.classList.toggle('active', btn.getAttribute('data-ctx-preset') === d.contextProfile.presetKey);
          });
          if (els.acTmReasoningEffort) els.acTmReasoningEffort.value = d.contextProfile.reasoningEffort || '';
        }
        var conv = d.conversation;
        if (conv) {
          if (els.acTmConvIn) els.acTmConvIn.textContent = formatCompactTokens(conv.inputTokens);
          if (els.acTmConvOut) els.acTmConvOut.textContent = formatCompactTokens(conv.outputTokens);
          if (els.acTmConvCached) els.acTmConvCached.textContent = formatCompactTokens(conv.cachedTokens);
          if (els.acTmConvTotal) els.acTmConvTotal.textContent = formatCompactTokens(conv.totalTokens);
          var pct = Math.max(0, Math.min(100, conv.usagePercent || 0));
          var presetTag = d.contextProfile && d.contextProfile.presetName ? (' · ' + d.contextProfile.presetName) : '';
          if (els.acTmCtxText) {
            els.acTmCtxText.textContent = formatCompactTokens(conv.estimatedContextTokens) + ' / ' + formatCompactTokens(conv.contextBudget) + ' (' + pct + '%)' + presetTag;
          }
          if (els.acTmCtxBar) {
            els.acTmCtxBar.style.width = pct + '%';
            els.acTmCtxBar.classList.toggle('warn', pct >= 75 && pct < 90);
            els.acTmCtxBar.classList.toggle('over', pct >= 90);
          }
        } else {
          if (els.acTmConvIn) els.acTmConvIn.textContent = '0';
          if (els.acTmConvOut) els.acTmConvOut.textContent = '0';
          if (els.acTmConvCached) els.acTmConvCached.textContent = '0';
          if (els.acTmConvTotal) els.acTmConvTotal.textContent = '0';
          if (els.acTmCtxText) els.acTmCtxText.textContent = '0 / ' + formatCompactTokens(d.contextBudget || state.contextSize) + ' (0%)';
          if (els.acTmCtxBar) { els.acTmCtxBar.style.width = '0%'; els.acTmCtxBar.classList.remove('warn', 'over'); }
        }
        updateConvTokens();
        if (els.acTmQuotaSummary) {
          var q = d.quota || {};
          var hardStr = d.contextProfile ? (' · 模型上限 ' + formatCompactTokens(d.contextProfile.modelHardLimit) + '（预留输出 ' + formatCompactTokens(d.contextProfile.reservedOutput) + '）') : '';
          if (d.unlimited) {
            els.acTmQuotaSummary.textContent = '管理员账户不限额 · 今日已用 ' + formatCompactTokens(q.dailyTokensUsed) + ' tokens · 累计 ' + formatCompactTokens(q.totalTokensUsed) + ' tokens（缓存命中 ' + formatCompactTokens(q.cachedTokensTotal) + '）' + hardStr;
          } else {
            var dayLim = q.dailyTokenLimit > 0 ? formatCompactTokens(q.dailyTokenLimit) : '不限';
            var totLim = q.totalTokenLimit > 0 ? formatCompactTokens(q.totalTokenLimit) : '不限';
            els.acTmQuotaSummary.textContent = '今日次数 ' + (q.dailyUsed || 0) + '/' + (q.dailyLimit || 0) +
              ' · 今日 Token ' + formatCompactTokens(q.dailyTokensUsed) + '/' + dayLim +
              ' · 累计 Token ' + formatCompactTokens(q.totalTokensUsed) + '/' + totLim +
              ' · 缓存命中节省 ' + formatCompactTokens(q.cachedTokensTotal) + hardStr;
          }
        }
      })
      .catch(function () {
        if (els.acTmQuotaSummary) els.acTmQuotaSummary.textContent = '暂无法拉取 Token 统计';
      });
  }

  function openTokenModal() {
    syncTokenModeUI();
    showModal('acTokenModal');
    refreshTokenModal();
  }

  function updateConvTokens() {
    if (!els.acConvTokens) return;
    var total = state.messages.reduce(function (sum, m) { return sum + (m.tokens || 0); }, 0);
    var totalInput = state.messages.reduce(function (sum, m) { return sum + (m.input_tokens || 0); }, 0);
    var totalOutput = state.messages.reduce(function (sum, m) { return sum + (m.output_tokens || 0); }, 0);
    var totalCached = state.messages.reduce(function (sum, m) {
      if (m.cached_tokens) return sum + m.cached_tokens;
      var gi = m.genInfo || (m.gen_info ? tryParseJson(m.gen_info) : null);
      return sum + ((gi && gi.cached_tokens) ? Number(gi.cached_tokens) : 0);
    }, 0);
    if (total > 0) {
      if (totalInput > 0 || totalOutput > 0) {
        var label = '↑' + formatCompactTokens(totalInput) + ' ↓' + formatCompactTokens(totalOutput);
        if (totalCached > 0) label += ' · ' + formatCompactTokens(totalCached);
        els.acConvTokens.textContent = label;
        els.acConvTokens.title = '本会话输入 ' + totalInput + ' + 输出 ' + totalOutput + ' = ' + total + ' tokens' +
          (totalCached > 0 ? '（缓存命中 ' + totalCached + '）' : '') + ' · 点击查看详情';
      } else {
        var budTxt = state.contextSize ? (' / ' + formatCompactTokens(state.contextSize)) : '';
        var pName = state.contextProfile && state.contextProfile.presetName ? (' · ' + state.contextProfile.presetName) : '';
        els.acConvTokens.textContent = '≈ ' + formatCompactTokens(total) + budTxt + ' tok' + pName;
        els.acConvTokens.title = '本会话约 ' + total + ' / 有效上下文上限 ' + (state.contextSize || 0) + ' tokens' + pName + ' · 点击调整预设与模型预算';
      }
      var pct = state.contextSize > 0 ? (total / state.contextSize) : 0;
      els.acConvTokens.classList.toggle('warn', pct >= 0.75 && pct < 1.2);
      els.acConvTokens.classList.toggle('over', pct >= 1.2);
    } else {
      els.acConvTokens.textContent = '';
      els.acConvTokens.title = '';
      els.acConvTokens.classList.remove('warn', 'over');
    }
  }

  function renderMessages() {
    els.acMessages.innerHTML = '';
    els.acEmpty.style.display = state.messages.length ? 'none' : 'block';
    if (!state.messages.length) {
      renderEmptyHint();
      updateConvTokens();
      return;
    }
    state.messages.forEach(function (m) {
      appendMessageEl(m, false);
    });
    updateConvTokens();
    scrollToBottom(true);
  }

  function renderEmptyHint() {
    if (els.acEmptyGreeting) {
      var hr = new Date().getHours();
      var salut = hr < 6 ? '夜深了' : hr < 12 ? '早上好' : hr < 18 ? '下午好' : '晚上好';
      var nameEl = document.querySelector('.ac-user-name');
      var uname = (nameEl && nameEl.textContent.trim()) || (page.user && page.user.username) || '';
      els.acEmptyGreeting.textContent = uname ? (salut + '，' + uname + '，有什么可以帮你？') : (salut + '，有什么可以帮你？');
    }
    var hint = els.acEmpty.querySelector('.ac-empty-hint');
    if (!hint) return;
    var official = state.roles.filter(function (r) { return r.is_official; }).slice(0, 4);
    hint.innerHTML = '';
    official.forEach(function (r) {
      var chip = document.createElement('button');
      chip.className = 'ac-btn ac-btn-sm';
      chip.style.cssText = 'margin:4px;';
      chip.textContent = ' ' + r.name;
      chip.addEventListener('click', function () { startWithRole(r.id); });
      hint.appendChild(chip);
    });
  }

  function createReasoningBox(text, opts) {
    var o = opts || {};
    var rbox = document.createElement('div');
    rbox.className = 'ac-msg-reasoning' + (o.streaming ? ' streaming' : '') + ' collapsed';
    var rhead = document.createElement('div');
    rhead.className = 'ac-reasoning-head';
    if (o.streaming) {
      var dot = document.createElement('span');
      dot.className = 'ac-reasoning-dot';
      rhead.appendChild(dot);
    }
    var rlabel = document.createElement('span');
    rlabel.className = 'ac-reasoning-label';
    if (o.streaming) {
      rlabel.textContent = o.elapsedSec != null ? ('思考中 ' + o.elapsedSec.toFixed(1) + 's') : '思考中…';
    } else if (o.durationMs && o.durationMs > 0) {
      rlabel.textContent = '已深度思考 · ' + (o.durationMs / 1000).toFixed(1) + 's';
    } else {
      rlabel.textContent = '已深度思考';
    }
    var rtgl = document.createElement('button');
    rtgl.type = 'button';
    rtgl.className = 'ac-reasoning-toggle';
    rtgl.textContent = '展开';
    rtgl.addEventListener('click', function (e) {
      e.stopPropagation();
      rbox.classList.toggle('collapsed');
      rbox.dataset.userToggled = '1';
      rtgl.textContent = rbox.classList.contains('collapsed') ? '展开' : '收起';
    });
    rhead.appendChild(rlabel);
    rhead.appendChild(rtgl);
    var rbody = document.createElement('div');
    rbody.className = 'ac-reasoning-body';
    rbody.textContent = text || '';
    rbox.appendChild(rhead);
    rbox.appendChild(rbody);
    return rbox;
  }

  function appendMessageEl(m, streaming) {
    var isPinned = Number(m.is_pinned) === 1;
    var isHiddenAi = Number(m.hidden_from_ai) === 1;
    var el = document.createElement('div');
    el.className = 'ac-msg ' + (m.role === 'user' ? 'user' : 'assistant') + (isPinned ? ' is-pinned-msg' : '') + (isHiddenAi ? ' is-hidden-from-ai' : '');
    el.dataset.id = m.id;

    var gi = m.genInfo || (m.gen_info ? tryParseJson(m.gen_info) : null);
    var speaker = m.speaker_role_id ? state.roles.filter(function (r) { return r.id === m.speaker_role_id; })[0] : null;
    var convRole = (!speaker && state.currentConv && state.currentConv.role_id)
      ? state.roles.filter(function (r) { return r.id === state.currentConv.role_id; })[0]
      : null;
    var effectiveRole = speaker || convRole;
    var avatarSrc = (effectiveRole && effectiveRole.avatar) ? effectiveRole.avatar : (m.speaker_avatar || '');
    var userIdent = m.role === 'user' ? getActiveUserIdentity() : null;
    var avatar = document.createElement('div');
    avatar.className = 'ac-msg-avatar';
    if (m.role === 'user') {
      avatar.title = '点击更换我的头像或人设';
      avatar.style.cursor = 'pointer';
      avatar.addEventListener('click', function () {
        if (window.AiChatRP) AiChatRP.openPersonaModal();
      });
      if (userIdent && userIdent.avatar) {
        var uImg = document.createElement('img');
        uImg.src = userIdent.avatar;
        uImg.alt = userIdent.name || '我';
        uImg.onerror = function () { avatar.textContent = (userIdent.name || '我').slice(0, 1); };
        avatar.appendChild(uImg);
      } else {
        avatar.textContent = ((userIdent && userIdent.name) || '我').slice(0, 1);
      }
    } else if (avatarSrc) {
      var avImg = document.createElement('img');
      avImg.src = avatarSrc;
      avImg.alt = (effectiveRole && effectiveRole.name) || 'AI';
      avImg.onerror = function () {
        avatar.textContent = (effectiveRole && effectiveRole.name) ? effectiveRole.name.slice(0, 1) : 'AI';
      };
      avatar.appendChild(avImg);
    } else {
      avatar.textContent = (effectiveRole || m.speaker_name) ? (effectiveRole ? effectiveRole.name : m.speaker_name).slice(0, 1) : 'AI';
    }

    var body = document.createElement('div');
    body.className = 'ac-msg-body';

    var meta = document.createElement('div');
    meta.className = 'ac-msg-meta';
    var name = document.createElement('span');
    name.textContent = m.role === 'user'
      ? ((userIdent && userIdent.name) || '我')
      : (speaker ? speaker.name : (m.speaker_name || getCurrentRoleName() || 'AI'));
    meta.appendChild(name);
    if (m.branch_id && m.branch_id !== 0) {
      var tag = document.createElement('span');
      tag.className = 'ac-msg-branch-tag';
      tag.textContent = '分支' + m.branch_id;
      meta.appendChild(tag);
    }
    if (m.role === 'assistant' && m.model) {
      var mtag = document.createElement('span');
      mtag.className = 'ac-msg-model-tag';
      mtag.textContent = m.model;
      if (gi) {
        var parts = [];
        if (gi.finish_reason) parts.push('结束：' + gi.finish_reason);
        if (gi.continued) parts.push('自动续写 ' + gi.continued + ' 次');
        if (gi.temperature != null) parts.push('temp ' + gi.temperature);
        if (gi.max_tokens != null) parts.push('max ' + gi.max_tokens);
        if (parts.length) mtag.title = parts.join(' · ');
      }
      meta.appendChild(mtag);
    }
    if (m.tokens != null && m.tokens > 0) {
      var ttag = document.createElement('span');
      ttag.className = 'ac-msg-token-tag';
      var mIn = m.input_tokens != null ? m.input_tokens : (m.inputTokens || 0);
      var mOut = m.output_tokens != null ? m.output_tokens : (m.outputTokens || 0);
      if (mIn > 0 || mOut > 0) {
        ttag.textContent = '↑' + formatCompactTokens(mIn) + ' ↓' + formatCompactTokens(mOut);
        ttag.title = '输入 ' + mIn + ' + 输出 ' + mOut + ' = ' + m.tokens + ' tokens';
      } else {
        ttag.textContent = formatCompactTokens(m.tokens) + ' tokens';
      }
      meta.appendChild(ttag);
    }
    var mCached = m.cached_tokens || (gi && gi.cached_tokens ? Number(gi.cached_tokens) : 0);
    if (m.role === 'assistant' && mCached > 0) {
      var ctag = document.createElement('span');
      ctag.className = 'ac-msg-cache-tag';
      ctag.textContent = '缓存 ' + formatCompactTokens(mCached);
      ctag.title = 'Prompt 缓存命中 ' + mCached + ' tokens';
      meta.appendChild(ctag);
    }
    if (isHiddenAi) {
      var htag = document.createElement('span');
      htag.className = 'ac-msg-hidden-tag';
      htag.textContent = '已对 AI 隐藏';
      meta.appendChild(htag);
    }
    body.appendChild(meta);

    // 引用回复来源条（可点击定位并闪烁原消息）
    if (m.quoted_message_id) {
      var qTarget = state.messages.filter(function (x) { return String(x.id) === String(m.quoted_message_id); })[0];
      if (qTarget) {
        var qRef = document.createElement('button');
        qRef.type = 'button';
        qRef.className = 'ac-msg-quote-ref';
        var qExcerpt = String(qTarget.content || '').replace(/\s+/g, ' ').trim().slice(0, 80) || '[图片/附件]';
        qRef.textContent = '回复 ' + (qTarget.role === 'assistant' ? 'AI' : '我') + '：' + qExcerpt;
        qRef.addEventListener('click', function () {
          if (window.AiChatEnhance) AiChatEnhance.scrollToMessage(qTarget.id);
        });
        body.appendChild(qRef);
      }
    }

    // 统一拆分原生 reasoning 与正文内嵌 <think>...</think>
    var displayBodyText = m.content || '';
    var combinedReasoning = String(m.reasoning || '').trim();
    if (m.role === 'assistant' && !m.isImage && window.AiChatRenderer && typeof AiChatRenderer.splitThinkTags === 'function') {
      var parsedThink = AiChatRenderer.splitThinkTags(displayBodyText);
      if (parsedThink.thinking) {
        combinedReasoning = combinedReasoning ? (combinedReasoning + '\n\n' + parsedThink.thinking) : parsedThink.thinking;
      }
      displayBodyText = parsedThink.body;
    }

    if (m.role === 'assistant' && !streaming) {
      var traceArr = Array.isArray(m.toolTrace) ? m.toolTrace : (gi && Array.isArray(gi.tool_trace) ? gi.tool_trace : []);
      if (window.AiChatHtmlCard && typeof AiChatHtmlCard.buildUnifiedTimeline === 'function' && (combinedReasoning || traceArr.length)) {
        var tl = AiChatHtmlCard.buildUnifiedTimeline(combinedReasoning, traceArr, { streaming: false });
        if (tl) body.appendChild(tl);
      } else if (combinedReasoning) {
        body.appendChild(createReasoningBox(combinedReasoning, {
          streaming: false,
          durationMs: gi && gi.duration_ms ? gi.duration_ms : null
        }));
      }
    }

    // 用户附件展示（图片缩略图灯箱 + 文本文件标签）
    if (m.role === 'user' && gi && Array.isArray(gi.attachments) && gi.attachments.length) {
      var imgAtts = gi.attachments.filter(function (a) { return a && a.type === 'image' && a.url; });
      var fileAtts = gi.attachments.filter(function (a) { return a && a.type !== 'image' && a.name; });
      if (imgAtts.length) {
        var grid = document.createElement('div');
        grid.className = 'ac-msg-attach-grid';
        imgAtts.forEach(function (att) {
          var th = document.createElement('img');
          th.src = att.url;
          th.alt = att.name || '图片附件';
          th.loading = 'lazy';
          th.addEventListener('click', function () {
            if (window.AiChatEnhance) AiChatEnhance.openImageLightbox(att.url, att.name || '');
            else window.open(att.url, '_blank');
          });
          grid.appendChild(th);
        });
        body.appendChild(grid);
      }
      if (fileAtts.length) {
        var fWrap = document.createElement('div');
        fWrap.className = 'ac-msg-attach-files';
        fileAtts.forEach(function (att) {
          var chip = document.createElement('span');
          chip.className = 'ac-msg-attach-file';
          var sz = (window.AiChatEnhance && att.size) ? (' · ' + AiChatEnhance.formatSize(att.size)) : '';
          chip.textContent = ' ' + att.name + sz;
          fWrap.appendChild(chip);
        });
        body.appendChild(fWrap);
      }
    }

    var content = document.createElement('div');
    content.className = 'ac-msg-content';
    var isCardInteractionMsg = m.role === 'user' && gi && !!gi.card_interaction;
    var isStructuredOpeningMsg = m.role === 'assistant' && !m.isImage && !streaming && !m.model &&
      state.messages.length && state.messages[0].id === m.id &&
      state.roleMediaExt && state.roleMediaExt.opening_config &&
      state.roleMediaExt.opening_config.enabled &&
      Array.isArray(state.roleMediaExt.opening_config.cards) &&
      state.roleMediaExt.opening_config.cards.length > 0 &&
      (state.greetingIndex || 0) === 0 &&
      window.AiChatHtmlCard && typeof AiChatHtmlCard.renderStructuredOpeningCard === 'function';

    if (isCardInteractionMsg) {
      var det = document.createElement('details');
      det.className = 'ac-card-interaction-bubble';
      var sum = document.createElement('summary');
      sum.textContent = '触发了卡片交互（点击查看指令）';
      var raw = document.createElement('div');
      raw.className = 'ac-card-interaction-raw';
      raw.textContent = displayBodyText;
      det.appendChild(sum);
      det.appendChild(raw);
      content.appendChild(det);
    } else if (isStructuredOpeningMsg) {
      AiChatHtmlCard.renderStructuredOpeningCard(content, state.roleMediaExt.opening_config, {
        fallbackGreeting: displayBodyText
      });
    } else if (m.isImage && m.imageUrl) {
      var img = document.createElement('img');
      img.src = m.imageUrl;
      img.alt = m.imagePrompt || '生成的图片';
      img.style.cssText = 'max-width:100%;border-radius:10px;cursor:pointer;';
      img.onclick = function () {
        if (window.AiChatEnhance) AiChatEnhance.openImageLightbox(m.imageUrl, m.imagePrompt || '');
        else window.open(m.imageUrl, '_blank');
      };
      content.appendChild(img);
      if (m.imagePrompt) {
        var caption = document.createElement('div');
        caption.style.cssText = 'font-size:12px;color:var(--text-muted);margin-top:6px;';
        caption.textContent = m.imagePrompt;
        content.appendChild(caption);
      }
    } else if (m.isImage && m.status === 'generating') {
      content.innerHTML = '<div style="padding:20px;text-align:center;color:var(--text-muted);"><div class="ac-loading"></div>正在生成场景图片…</div>';
    } else if (m.role === 'assistant' && m.status !== 'error' && displayBodyText) {
      if (window.AiChatRenderer && typeof AiChatRenderer.renderMarkdownContent === 'function') {
        var cacheKey = !streaming && m.id
          ? (m.id + ':' + displayBodyText.length + ':' + (state.regexScripts ? state.regexScripts.length : 0) + ':' + (state.roleRegexScripts ? state.roleRegexScripts.length : 0))
          : '';
        var cachedHtml = cacheKey && AiChatRenderer.getCachedRender ? AiChatRenderer.getCachedRender(cacheKey) : null;
        if (cachedHtml) {
          content.innerHTML = cachedHtml;
        } else {
          var msgIdx = state.messages.indexOf(m);
          var depthFromEnd = msgIdx >= 0 ? Math.max(0, state.messages.length - 1 - msgIdx) : 0;
          var dwReceipt = null;
          if (state.dwLoreSnapshot) {
            if (state.dwLoreSnapshot.changesByMsgId && m.id && state.dwLoreSnapshot.changesByMsgId[String(m.id)]) {
              dwReceipt = state.dwLoreSnapshot.changesByMsgId[String(m.id)];
            } else if (state.dwLoreSnapshot.changesByMsgIndex && msgIdx >= 0 && state.dwLoreSnapshot.changesByMsgIndex[msgIdx]) {
              dwReceipt = state.dwLoreSnapshot.changesByMsgIndex[msgIdx];
            }
          }
          AiChatRenderer.renderMarkdownContent(content, displayBodyText, {
            streaming: !!streaming,
            applyRegex: streaming ? null : function (t) { return applyDisplayRegex(t, depthFromEnd); },
            stripStatus: true,
            rpFormat: !streaming,
            dwLoreReceipt: dwReceipt
          });
          if (cacheKey && AiChatRenderer.setCachedRender && !content.querySelector('.ac-html-card-wrap')) {
            AiChatRenderer.setCachedRender(cacheKey, content.innerHTML);
          }
        }
        if (content.querySelector('.ac-html-card-wrap, .ac-opening-card, [data-genesis]')) {
          body.classList.add('is-wide-card');
        }
        if (!streaming) {
          if (AiChatRenderer.decorateMemoryCitations) AiChatRenderer.decorateMemoryCitations(content);
          if (AiChatRenderer.decorateIllustAnchors) AiChatRenderer.decorateIllustAnchors(content, m.illustrations || []);
          content.querySelectorAll('.ac-mem-cite').forEach(function (btn) {
            btn.addEventListener('click', function () {
              var roundIdx = btn.getAttribute('data-mem-round');
              if (window.AiChatWorkshop && state.currentConv) {
                AiChatWorkshop.openMemoryCitationPopover(state.currentConv.id, roundIdx, btn);
              }
            });
          });
        }
      } else {
        content.textContent = displayBodyText;
      }
    } else {
      content.textContent = displayBodyText;
    }
    if (m.status === 'error') content.classList.add('error');
    if (m.status === 'stopped') content.classList.add('stopped');
    body.appendChild(content);

    // 去 AI 味 / 文风检测与高亮折叠条
    if (!streaming && m.role === 'assistant' && m.status === 'done' && displayBodyText &&
        (!state.advConfig || state.advConfig.style_filter_enabled !== 0) &&
        window.AiChatRP && typeof AiChatRP.buildStyleFilterBar === 'function') {
      var sfBar = AiChatRP.buildStyleFilterBar(displayBodyText, (state.advConfig && state.advConfig.style_filter_custom_words) || '');
      if (sfBar) body.appendChild(sfBar);
    }

    // 底部独立操作条（仅非流式态渲染，保持版面干净利落；最新 AI 消息/多开场白自带原生内联 Swipe）
    if (!streaming && !m.isImage) {
      var actionsBar = document.createElement('div');
      actionsBar.className = 'ac-msg-actions-bar';
      var isFirstGreeting = m.role === 'assistant' && state.messages.length && state.messages[0].id === m.id &&
        state.greetingCount > 1 && !m.model && state.currentConv && state.currentConv.role_id && !state.currentConv.is_group;
      var lastAsst = null;
      for (var li = state.messages.length - 1; li >= 0; li--) {
        if (state.messages[li].role === 'assistant' && !state.messages[li].isImage) { lastAsst = state.messages[li]; break; }
      }
      var isLatestAsst = lastAsst && lastAsst.id === m.id && !isFirstGreeting && typeof m.id === 'number';
      if (window.AiChatRP && isFirstGreeting) {
        actionsBar.appendChild(AiChatRP.buildSwipeNav({
          count: state.greetingCount,
          index: state.greetingIndex || 0,
          canLoop: true,
          onPrev: function () { swipeGreeting(m, -1); },
          onNext: function () { swipeGreeting(m, 1); }
        }));
      } else if (window.AiChatRP && isLatestAsst && (m.alt_count > 1 || m.status === 'done')) {
        actionsBar.appendChild(AiChatRP.buildSwipeNav({
          count: m.alt_count || 1,
          index: m.alt_index || 0,
          onPrev: function () { stepSwipe(m, -1); },
          onNext: function () { stepSwipe(m, 1); },
          onNew: function () { regenerateAsSwipe(m); }
        }));
      }
      var giFr = String((gi && gi.finish_reason) || '').toLowerCase();
      var isTruncatedMsg = giFr === 'length' || giFr === 'max_tokens' || giFr === 'model_length' ||
        Boolean(gi && gi.continue_error) || m.status === 'stopped';
      if (isLatestAsst && isTruncatedMsg && m.content) {
        var truncBar = document.createElement('div');
        truncBar.className = 'ac-msg-truncated-bar';
        var truncTip = document.createElement('span');
        if (gi && gi.continue_error) {
          truncTip.textContent = '自动续写遇阻（已保留已生成内容）：' + String(gi.continue_error).slice(0, 80);
        } else if (m.status === 'stopped') {
          truncTip.textContent = '回复已手动中止，可从断点继续生成';
        } else {
          truncTip.textContent = '回复达到单次输出上限，可能尚未说完';
        }
        var contBtn = document.createElement('button');
        contBtn.type = 'button';
        contBtn.className = 'ac-btn ac-btn-xs ac-btn-primary';
        contBtn.textContent = '继续生成';
        contBtn.addEventListener('click', function () { continueLatestAssistant(); });
        truncBar.appendChild(truncTip);
        truncBar.appendChild(contBtn);
        body.appendChild(truncBar);
      }
      var actions = document.createElement('div');
      actions.className = 'ac-msg-actions';
      buildMsgActions(actions, m, el);
      actionsBar.appendChild(actions);
      if (m.role === 'assistant' && gi && (gi.tps || gi.duration_ms)) {
        var stag = document.createElement('span');
        stag.className = 'ac-msg-speed-tag';
        var spParts = [];
        if (gi.tps) spParts.push(gi.tps + ' tok/s');
        if (gi.duration_ms) spParts.push((gi.duration_ms / 1000).toFixed(1) + 's');
        stag.textContent = spParts.join(' · ');
        actionsBar.appendChild(stag);
      }
      body.appendChild(actionsBar);
    }

    el.appendChild(avatar);
    el.appendChild(body);
    els.acMessages.appendChild(el);

    if (!streaming && m.role === 'assistant' && m.status !== 'error' && m.status !== 'stopped' && displayBodyText && !window.AiChatRenderer) {
      renderMarkdown(content);
    }
    return el;
  }

  function tryParseJson(v) {
    if (v == null) return null;
    if (typeof v === 'object') return v;
    try { return JSON.parse(v); } catch (e) { return null; }
  }

  // ============ 正则后处理（display 侧，与后端 regex.js 等价） ============
  var REGEX_ALLOWED_FLAGS = ['g', 'i', 'm', 's', 'u', 'y'];
  var REGEX_MAX_INPUT = 1000000;

  function regexSanitizeFlags(flags) {
    var set = {};
    String(flags || 'g').split('').forEach(function (f) { set[f] = true; });
    var out = '';
    REGEX_ALLOWED_FLAGS.forEach(function (f) { if (set[f]) out += f; });
    return out || 'g';
  }

  function regexApplyOne(text, script) {
    var pattern = String(script.find_regex || '');
    if (!pattern) return text;
    var input = String(text == null ? '' : text);
    if (input.length > REGEX_MAX_INPUT) return input;
    var re;
    try { re = new RegExp(pattern, regexSanitizeFlags(script.flags)); } catch (e) { return input; }
    try { return input.replace(re, String(script.replace_string == null ? '' : script.replace_string)); } catch (e) { return input; }
  }

  // 对正文应用所有启用的 display/both 脚本（合并全局正则 + 当前角色卡专属正则，支持 depthFromEnd 深度过滤）
  function applyDisplayRegex(text, depthFromEnd) {
    var scripts = (state.regexScripts || []).concat(state.roleRegexScripts || []);
    var out = String(text == null ? '' : text);
    var depth = Number.isFinite(Number(depthFromEnd)) ? Number(depthFromEnd) : 0;
    scripts.forEach(function (s) {
      if (!s || !s.enabled) return;
      var p = String(s.placement || 'display');
      if (p !== 'display' && p !== 'both') return;
      if (s.min_depth != null && depth < Number(s.min_depth)) return;
      if (s.max_depth != null && depth > Number(s.max_depth)) return;
      out = regexApplyOne(out, s);
    });
    return out;
  }

  function renderMarkdown(el) {
    if (!window.marked || !window.DOMPurify) return;
    try {
      var raw = marked.parse(applyDisplayRegex(el.textContent));
      el.innerHTML = DOMPurify.sanitize(raw);
      el.classList.add('markdown');
      // 代码块添加复制按钮 + 语法高亮
      el.querySelectorAll('pre').forEach(function (pre) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ac-code-copy';
        btn.textContent = '复制';
        btn.addEventListener('click', function () {
          var code = pre.querySelector('code');
          copyToClipboard(code ? code.textContent : pre.textContent, '代码已复制');
        });
        pre.appendChild(btn);
        if (window.hljs) {
          var codeEl = pre.querySelector('code');
          try { if (codeEl) window.hljs.highlightElement(codeEl); } catch (e) { /* 忽略高亮失败 */ }
        }
      });
    } catch (e) { /* 渲染失败保留纯文本 */ }
  }

  function getCurrentRoleName() {
    if (!state.currentConv || !state.currentConv.role_id) return '';
    var role = state.roles.filter(function (r) { return r.id === state.currentConv.role_id; })[0];
    return role ? role.name : '';
  }

  function toggleMessagePin(m, btn, msgEl) {
    if (!m || !m.id || typeof m.id !== 'number') {
      showToast('该消息尚未落库，请稍候再收藏', 'warning');
      return;
    }
    var nextPinned = Number(m.is_pinned) !== 1;
    api('/ai-chat/api/messages/pin', { message_id: m.id, pinned: nextPinned }).then(function (json) {
      m.is_pinned = (json.data && json.data.is_pinned) ? 1 : 0;
      if (btn) {
        btn.textContent = m.is_pinned ? '已收藏' : '收藏';
        btn.classList.toggle('is-active', !!m.is_pinned);
      }
      if (msgEl) msgEl.classList.toggle('is-pinned-msg', !!m.is_pinned);
      showToast(m.is_pinned ? '已收藏消息' : '已取消收藏');
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  function toggleMessageHidden(m, btn, msgEl) {
    if (!m || !m.id || typeof m.id !== 'number') {
      showToast('该消息尚未落库，请稍候再操作', 'warning');
      return;
    }
    var next = Number(m.hidden_from_ai) !== 1;
    api('/ai-chat/api/messages/hide', { message_id: m.id, hidden: next }).then(function (json) {
      m.hidden_from_ai = (json.data && json.data.hidden_from_ai) ? 1 : 0;
      if (btn) {
        btn.textContent = m.hidden_from_ai ? '已隐藏' : '隐藏';
        btn.classList.toggle('is-active', !!m.hidden_from_ai);
      }
      if (msgEl) msgEl.classList.toggle('is-hidden-from-ai', !!m.hidden_from_ai);
      renderMessages();
      showToast(m.hidden_from_ai ? '已对 AI 隐藏此条消息（不计入后续上下文）' : '已恢复 AI 可见');
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  function swipeGreeting(m, delta) {
    if (!state.currentConv || state.streaming) return;
    var nextIdx = ((state.greetingIndex || 0) + delta + state.greetingCount) % state.greetingCount;
    api('/ai-chat/api/messages/greeting-swipe', {
      conversation_id: state.currentConv.id,
      message_id: m.id,
      index: nextIdx
    }).then(function (json) {
      if (!json.success || !json.data) return;
      state.greetingIndex = json.data.index;
      m.content = json.data.content;
      m.tokens = json.data.tokens;
      renderMessages();
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  function stepSwipe(m, delta) {
    if (!m || !m.id || typeof m.id !== 'number' || state.streaming) return;
    fetch('/ai-chat/api/messages/' + m.id + '/alternates', { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then(function (r) { return r.json(); })
      .then(function (json) {
        var list = (json && json.data) || [];
        if (list.length <= 1) {
          if (delta > 0) regenerateAsSwipe(m);
          return;
        }
        var curIdx = list.findIndex(function (x) { return x.id === m.id || x.is_active; });
        if (curIdx === -1) curIdx = 0;
        var nextIdx = (curIdx + delta + list.length) % list.length;
        var target = list[nextIdx];
        if (!target || target.id === m.id) return;
        api('/ai-chat/api/messages/swipe', { message_id: target.id }).then(function () {
          selectConversation(state.currentConv.id);
        });
      })
      .catch(function (err) { showToast(err.message, 'error'); });
  }

  function regenerateAsSwipe(m) {
    if (!m || !state.currentConv || state.streaming) return;
    var placeholder = { id: 'sw' + Date.now(), role: 'assistant', content: '', status: 'streaming', branch_id: m.branch_id || 0 };
    state.messages.push(placeholder);
    appendMessageEl(placeholder, true);
    scrollToBottom(true);
    startStream('/ai-chat/api/messages/swipe-regenerate', { conversation_id: state.currentConv.id, message_id: m.id, token_mode: state.tokenMode || 'balanced' }, placeholder);
  }

  function buildMsgActions(container, m, msgEl) {
    if (m.role === 'user') {
      addAction(container, '引用', function (e) { e.stopPropagation(); if (window.AiChatEnhance) AiChatEnhance.setQuote(m); });
      addAction(container, '编辑', function (e) { e.stopPropagation(); editMessageInline(m); });
      var uHide = addAction(container, Number(m.hidden_from_ai) === 1 ? '已隐藏' : '隐藏', function (e) {
        e.stopPropagation();
        toggleMessageHidden(m, uHide, msgEl);
      });
      if (Number(m.hidden_from_ai) === 1) uHide.classList.add('is-active');
      var uCopy = addAction(container, '复制', function (e) {
        e.stopPropagation();
        if (window.AiChatRenderer) AiChatRenderer.copyWithFeedback(m.content || '', uCopy, '复制');
        else copyToClipboard(m.content || '', '已复制');
      });
      addAction(container, '删除', function (e) { e.stopPropagation(); deleteMessage(m, 'single'); });
      addAction(container, '回溯', function (e) { e.stopPropagation(); deleteMessage(m, 'rewind'); });
    } else {
      // TTS 朗读按钮
      if (tts.synth && tts.enabled && m.content) {
        var ttsBtn = document.createElement('button');
        ttsBtn.type = 'button';
        ttsBtn.className = 'ac-tts-btn';
        ttsBtn.innerHTML = ICON_TTS_PLAY;
        ttsBtn.title = '朗读消息';
        ttsBtn.setAttribute('aria-label', '朗读消息');
        ttsBtn.dataset.msgId = m.id;
        ttsBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          speakMessage(m.id, m.content || '', m.speaker_role_id || (state.currentConv && state.currentConv.role_id));
        });
        container.appendChild(ttsBtn);
      }
      addAction(container, '引用', function (e) { e.stopPropagation(); if (window.AiChatEnhance) AiChatEnhance.setQuote(m); });
      addAction(container, '编辑', function (e) { e.stopPropagation(); editMessageInline(m); });
      var pinBtn = addAction(container, Number(m.is_pinned) === 1 ? '已收藏' : '收藏', function (e) {
        e.stopPropagation();
        toggleMessagePin(m, pinBtn, msgEl);
      });
      if (Number(m.is_pinned) === 1) pinBtn.classList.add('is-active');
      var aHide = addAction(container, Number(m.hidden_from_ai) === 1 ? '已隐藏' : '隐藏', function (e) {
        e.stopPropagation();
        toggleMessageHidden(m, aHide, msgEl);
      });
      if (Number(m.hidden_from_ai) === 1) aHide.classList.add('is-active');
      addAction(container, '重生成', function (e) { e.stopPropagation(); regenerateMessage(m); });
      addAction(container, '滑动', function (e) { e.stopPropagation(); showSwipeUI(m, container); });
      addAction(container, '分叉', function (e) { e.stopPropagation(); forkAt(m); });
      var aCopy = addAction(container, '复制', function (e) {
        e.stopPropagation();
        if (window.AiChatRenderer) AiChatRenderer.copyWithFeedback(m.content || '', aCopy, '复制');
        else copyToClipboard(m.content || '', '已复制');
      });
      addAction(container, '删除', function (e) { e.stopPropagation(); deleteMessage(m, 'single'); });
      addAction(container, '回溯', function (e) { e.stopPropagation(); deleteMessage(m, 'rewind'); });
    }
  }

  function addAction(container, label, onClick) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ac-msg-act';
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    container.appendChild(btn);
    return btn;
  }

  function scrollToBottom(force) {
    // 流式增量/渲染结束时不强制拉底：用户上滑阅读历史消息时不被打断（距底 80px 内视为贴底）
    if (!force && els.acMessages.scrollHeight - els.acMessages.scrollTop - els.acMessages.clientHeight > 80) return;
    els.acMessages.scrollTop = els.acMessages.scrollHeight;
  }

  // ============ 发送 / 停止 ============

  // 判断会话是否走「用户自己的 API」（自填模型）——与后端 resolveModel 优先级一致：
  // 显式 conv.model 命中自有模型即自有；命中站内全局模型即站内；为空或未匹配时回落到后端默认解析结果。
  function convUsesOwnModel(conv) {
    var ownKeys = (state.models || []).map(function (m) { return m.model_key; });
    var globalKeys = (state.globalModels || []).map(function (m) { return m.model_key; });
    var key = (conv && conv.model) ? String(conv.model) : '';
    if (key) {
      if (ownKeys.indexOf(key) !== -1) return true;
      if (globalKeys.indexOf(key) !== -1) return false;
    }
    return !!(state.settings && state.settings.defaultModelIsOwn);
  }

  function send() {
    if (state.streaming) return;
    var attachState = window.AiChatEnhance ? AiChatEnhance.getPendingAttachments() : { uploading: false, items: [] };
    if (attachState.uploading) {
      showToast('附件仍在上传中，请稍候', 'warning');
      return;
    }
    var pendingItems = attachState.items || [];
    var pendingCard = (window.AiChatHtmlCard && typeof AiChatHtmlCard.getPendingInteraction === 'function')
      ? AiChatHtmlCard.getPendingInteraction()
      : null;
    var cardCmd = pendingCard && pendingCard.command ? pendingCard.command : '';
    var content = els.acInput.value.trim();
    if (!content && !pendingItems.length && !cardCmd) return;
    if (content && !pendingItems.length && !cardCmd && window.AiChatEnhance && typeof AiChatEnhance.tryExecuteTypedSlash === 'function') {
      if (AiChatEnhance.tryExecuteTypedSlash(content)) return;
    }
    if (!content && pendingItems.length) content = '请分析我上传的附件';
    if (!state.settings.aiEnabled) {
      showToast('AI 聊天功能暂未开放', 'error');
      return;
    }
    // 站内 API 才受配额/条数限制；用户自己的 API 不限制
    if (state.quota && !state.quotaUnlimited && !convUsesOwnModel(state.currentConv) && state.quota.remaining <= 0) {
      showToast('今日对话次数已用完', 'error');
      return;
    }
    var quoteObj = window.AiChatEnhance ? AiChatEnhance.getQuote() : null;
    var quotedId = quoteObj && quoteObj.id ? quoteObj.id : null;
    // 同步置位：startStream 在微任务中才执行，若此时不置位，连点 Enter/发送按钮会重复发送同一内容
    state.streaming = true;
    if (window.AiChatHtmlCard && typeof AiChatHtmlCard.setHostBusy === 'function') AiChatHtmlCard.setHostBusy(true);

    var convPromise;
    if (state.currentConv) {
      convPromise = Promise.resolve(state.currentConv);
    } else {
      convPromise = api('/ai-chat/api/conversations', { title: '新对话' })
        .then(function (json) {
          var conv = json.data;
          state.conversations.unshift(conv);
          state.currentConv = conv;
          renderConversations();
          els.acConvTitle.textContent = conv.title || '新对话';
          updateModelLabel();
          return conv;
        });
    }

    convPromise.then(function (conv) {
      els.acInput.value = '';
      els.acInput.style.height = 'auto';
      updateTokenEstimate();
      clearSuggestions();
      if (window.AiChatEnhance) {
        AiChatEnhance.clearQuote();
        AiChatEnhance.clearPendingAttachments();
      }
      if (cardCmd && window.AiChatHtmlCard && typeof AiChatHtmlCard.clearPendingInteraction === 'function') {
        AiChatHtmlCard.clearPendingInteraction();
      }
      var attachPreview = pendingItems.map(function (a) {
        return a.type === 'image'
          ? { type: 'image', filename: a.filename, name: a.name, url: a.url, mime: a.mime, size: a.size }
          : { type: 'file', name: a.name, size: a.size };
      });
      // 若有挂起的卡片交互指令，先上屏一条可折叠的「⚡ 触发了卡片交互」气泡
      if (cardCmd) {
        var cardMsg = {
          id: 'c' + Date.now(),
          role: 'user',
          content: cardCmd,
          branch_id: conv.current_branch_id || 0,
          genInfo: { card_interaction: true }
        };
        state.messages.push(cardMsg);
        els.acEmpty.style.display = 'none';
        appendMessageEl(cardMsg, false);
      }
      if (content) {
        // 用户消息立即上屏
        var userMsg = {
          id: 'u' + Date.now(),
          role: 'user',
          content: content,
          branch_id: conv.current_branch_id || 0,
          quoted_message_id: quotedId,
          genInfo: attachPreview.length ? { attachments: attachPreview } : null
        };
        state.messages.push(userMsg);
        els.acEmpty.style.display = 'none';
        appendMessageEl(userMsg, false);
      }
      scrollToBottom(true);

      // AI 回复占位气泡：流式增量写入此条，避免 AI 内容追加到用户消息里
      // 群聊手动模式仅落用户消息，由成员芯片触发回复，不建占位气泡
      var assistantMsg = null;
      if (!(conv.is_group && conv.group_mode === 'manual')) {
        assistantMsg = { id: 'a' + Date.now(), role: 'assistant', content: '', status: 'streaming', branch_id: conv.current_branch_id || 0 };
        state.messages.push(assistantMsg);
        appendMessageEl(assistantMsg, true);
        scrollToBottom(true);
      }

      var sendPayload = { conversation_id: conv.id, content: content, token_mode: state.tokenMode || 'balanced' };
      if (cardCmd) sendPayload.card_interaction = cardCmd;
      if (quotedId) sendPayload.quoted_message_id = quotedId;
      if (pendingItems.length) sendPayload.attachments = pendingItems;
      startStream('/ai-chat/api/send', sendPayload, assistantMsg);
    }).catch(function (err) {
      state.streaming = false;
      if (window.AiChatHtmlCard && typeof AiChatHtmlCard.setHostBusy === 'function') AiChatHtmlCard.setHostBusy(false);
      showToast(err.message, 'error');
    });
  }

  function regenerateMessage(m) {
    if (state.streaming || !state.currentConv) return;
    var placeholder = { id: 'r' + Date.now(), role: 'assistant', content: '', status: 'streaming', branch_id: m.branch_id || 0 };
    state.messages.push(placeholder);
    appendMessageEl(placeholder, true);
    scrollToBottom(true);
    startStream('/ai-chat/api/messages/regenerate', { conversation_id: state.currentConv.id, message_id: m.id, token_mode: state.tokenMode || 'balanced' }, placeholder);
  }

  function showSwipeUI(m, container) {
    fetch('/ai-chat/api/messages/' + m.id + '/alternates', { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then(function (r) { return r.json(); })
      .then(function (json) {
        if (!json.success) throw new Error(json.error || '加载失败');
        var alts = json.data || [];
        if (alts.length <= 1) {
          showToast('暂无备选回复，可点「重生成」创建', 'info');
          return;
        }
        var activeIdx = 0;
        alts.forEach(function (a, i) { if (a.is_active) activeIdx = i; });
        var existing = container.querySelector('.ac-msg-swipe');
        if (existing) existing.remove();
        var swipe = document.createElement('span');
        swipe.className = 'ac-msg-swipe';
        var prev = document.createElement('button');
        prev.textContent = '‹';
        prev.title = '上一条备选';
        prev.setAttribute('aria-label', '上一条备选');
        var count = document.createElement('span');
        count.className = 'ac-swipe-count';
        count.textContent = (activeIdx + 1) + '/' + alts.length;
        var next = document.createElement('button');
        next.textContent = '›';
        next.title = '下一条备选';
        next.setAttribute('aria-label', '下一条备选');
        var regen = document.createElement('button');
        regen.textContent = '＋';
        regen.title = '生成新备选';
        function navigate(idx) {
          if (idx < 0 || idx >= alts.length) return;
          api('/ai-chat/api/messages/swipe', { message_id: alts[idx].id }).then(function () {
            activeIdx = idx;
            count.textContent = (idx + 1) + '/' + alts.length;
            selectConversation(state.currentConv.id);
          }).catch(function (err) { showToast(err.message, 'error'); });
        }
        prev.addEventListener('click', function (e) { e.stopPropagation(); navigate(activeIdx - 1); });
        next.addEventListener('click', function (e) { e.stopPropagation(); navigate(activeIdx + 1); });
        regen.addEventListener('click', function (e) {
          e.stopPropagation();
          regenerateAsSwipe(m);
        });
        swipe.appendChild(prev);
        swipe.appendChild(count);
        swipe.appendChild(next);
        swipe.appendChild(regen);
        container.appendChild(swipe);
      })
      .catch(function (err) { showToast(err.message, 'error'); });
  }

  // 流式发送核心：管理中止、增量渲染、结束落库；群聊支持多说话人顺序切换
  function startStream(url, body, placeholderMsg) {
    state.streaming = true;
    if (window.AiChatHtmlCard && typeof AiChatHtmlCard.setHostBusy === 'function') AiChatHtmlCard.setHostBusy(true);
    els.acSend.style.display = 'none';
    els.acStop.style.display = 'inline-block';
    var controller = new AbortController();
    state.abortController = controller;

    var currentMsg = placeholderMsg;
    var lastEl = placeholderMsg ? els.acMessages.lastElementChild : null;
    var typingEl = appendTypingDots();
    var noReply = false;
    var streamStartMs = Date.now();

    function updateContent(text) {
      var contentEl = lastEl && lastEl.querySelector('.ac-msg-content');
      if (!contentEl) return;
      if (typingEl && text) { typingEl.remove(); typingEl = null; }
      if (window.AiChatRenderer && typeof AiChatRenderer.renderMarkdownContent === 'function') {
        AiChatRenderer.renderMarkdownContent(contentEl, text, { streaming: true });
      } else {
        contentEl.textContent = text;
      }
      contentEl.classList.add('streaming');
      scrollToBottom();
    }

    // 思维链（reasoning_content 或 <think> 标签）流式渲染：折叠盒展示 + 实时计时
    function updateReasoning(text) {
      if (!lastEl) return;
      var body = lastEl.querySelector('.ac-msg-body');
      if (!body) return;
      var box = body.querySelector('.ac-msg-reasoning');
      if (!box) {
        box = createReasoningBox(text, { streaming: true, elapsedSec: (Date.now() - streamStartMs) / 1000 });
        var contentEl = body.querySelector('.ac-msg-content');
        if (contentEl) body.insertBefore(box, contentEl); else body.appendChild(box);
      } else {
        var rlbl = box.querySelector('.ac-reasoning-label');
        if (rlbl && box.classList.contains('streaming')) {
          rlbl.textContent = '思考中 ' + ((Date.now() - streamStartMs) / 1000).toFixed(1) + 's';
        }
        box.querySelector('.ac-reasoning-body').textContent = text;
      }
      scrollToBottom();
    }

    function finishReasoning() {
      if (!lastEl) return;
      var box = lastEl.querySelector('.ac-msg-reasoning');
      if (!box) return;
      box.classList.remove('streaming');
      if (box.dataset.userToggled !== '1') box.classList.add('collapsed');
      var label = box.querySelector('.ac-reasoning-label');
      if (label) {
        var dur = (currentMsg && currentMsg.genInfo && currentMsg.genInfo.duration_ms) || (Date.now() - streamStartMs);
        label.textContent = '已深度思考 · ' + (dur / 1000).toFixed(1) + 's';
      }
      var tgl = box.querySelector('.ac-reasoning-toggle');
      if (tgl) tgl.textContent = box.classList.contains('collapsed') ? '展开' : '收起';
    }

    // 平滑节流渲染：累积增量 ~80ms 批量增量刷新 Markdown，避免快流抖动；结束时立即 flush
    var renderTimer = null;
    var renderDirty = false;
    function flushRender() {
      renderDirty = false;
      if (!currentMsg || !lastEl) return;
      var bodyText = currentMsg.content || '';
      var thinkText = String(currentMsg.reasoning || '').trim();
      if (bodyText && window.AiChatRenderer && typeof AiChatRenderer.splitThinkTags === 'function') {
        var parsed = AiChatRenderer.splitThinkTags(bodyText);
        if (parsed.thinking) {
          thinkText = thinkText ? (thinkText + '\n\n' + parsed.thinking) : parsed.thinking;
        }
        bodyText = parsed.body;
      }
      if (thinkText) updateReasoning(thinkText);
      if (bodyText) updateContent(bodyText);
    }
    function scheduleRender() {
      renderDirty = true;
      if (renderTimer) return;
      renderTimer = setTimeout(function () {
        renderTimer = null;
        if (renderDirty) flushRender();
      }, 80);
    }
    function stopRenderTimer() {
      if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; }
      renderDirty = false;
    }
    // 正文到达即折叠原生思考块（RP-Hub app.js:4813 语义），每个说话人只折叠一次
    var reasoningAutoCollapsed = false;
    function autoCollapseReasoning() {
      if (reasoningAutoCollapsed || !lastEl) return;
      var box = lastEl.querySelector('.ac-msg-reasoning');
      // 用户手动展开过的盒子不再自动折叠，避免和用户操作打架
      if (box && box.dataset.userToggled !== '1' && box.classList.contains('streaming') && !box.classList.contains('collapsed')) {
        reasoningAutoCollapsed = true;
        box.classList.add('collapsed');
        var tgl = box.querySelector('.ac-reasoning-toggle');
        if (tgl) tgl.textContent = '展开';
      }
    }

    // 截断续写提示（防截断自动续写）
    function showContinue(pass, max) {
      if (!lastEl) return;
      var body = lastEl.querySelector('.ac-msg-body');
      if (!body) return;
      var tip = body.querySelector('.ac-msg-continue');
      if (!tip) {
        tip = document.createElement('div');
        tip.className = 'ac-msg-continue';
        body.appendChild(tip);
      }
      var progress = max ? ('第 ' + pass + '/' + max + ' 次') : ('第 ' + pass + ' 次');
      tip.textContent = '回复较长，正在无缝自动续写（' + progress + '）…';
      scrollToBottom();
    }

    // 说话人切换时把上一条占位气泡就地定稿
    function settleCurrent() {
      if (!currentMsg) return;
      stopRenderTimer();
      if (currentMsg.content) {
        currentMsg.status = currentMsg.status === 'error' ? 'error' : 'done';
        if (lastEl && lastEl.parentNode) lastEl.remove();
        appendMessageEl(currentMsg, false);
      } else {
        if (lastEl && lastEl.parentNode) lastEl.remove();
        state.messages = state.messages.filter(function (x) { return x !== currentMsg; });
      }
      currentMsg = null;
      lastEl = null;
    }

    streamFetch(url, body, function (event, data) {
      if (event === 'speaker') {
        settleCurrent();
        reasoningAutoCollapsed = false;
        if (typingEl) { typingEl.remove(); typingEl = null; }
        currentMsg = {
          id: 'g' + Date.now(), role: 'assistant', content: '', status: 'streaming',
          speaker_role_id: data.role_id, speaker_name: data.name, speaker_avatar: data.avatar,
          branch_id: state.currentConv ? (state.currentConv.current_branch_id || 0) : 0
        };
        state.messages.push(currentMsg);
        lastEl = appendMessageEl(currentMsg, true);
        typingEl = appendTypingDots();
        scrollToBottom(true);
      } else if (event === 'delta') {
        if (!currentMsg) return;
        var hadContent = !!(currentMsg.content && currentMsg.content.length);
        currentMsg.content = (currentMsg.content || '') + (data.delta || '');
        if (!hadContent && currentMsg.content) autoCollapseReasoning();
        scheduleRender();
      } else if (event === 'reasoning') {
        if (!currentMsg) return;
        currentMsg.reasoning = (currentMsg.reasoning || '') + (data.delta || '');
        scheduleRender();
      } else if (event === 'continue') {
        if (!currentMsg) return;
        showContinue(data.pass || 1, data.max || 0);
      } else if (event === 'message') {
        if (!currentMsg) return;
        stopRenderTimer();
        currentMsg.id = data.id;
        currentMsg.content = data.content || currentMsg.content;
        currentMsg.tokens = data.tokens;
        currentMsg.inputTokens = data.inputTokens || 0;
        currentMsg.outputTokens = data.outputTokens || 0;
        currentMsg.input_tokens = data.inputTokens || 0;
        currentMsg.output_tokens = data.outputTokens || 0;
        currentMsg.cached_tokens = data.cachedTokens || 0;
        if (data.reasoning != null) currentMsg.reasoning = data.reasoning;
        if (data.gen_info) currentMsg.genInfo = data.gen_info;
        if (data.model) currentMsg.model = data.model;
        if (data.speaker_role_id) currentMsg.speaker_role_id = data.speaker_role_id;
        if (data.speaker_name) currentMsg.speaker_name = data.speaker_name;
        if (data.quota) state.quota = data.quota;
        if (Array.isArray(data.toolTrace) && data.toolTrace.length) {
          currentMsg.toolTrace = data.toolTrace;
        }
        if (data.dwLoreSnapshot) {
          state.dwLoreSnapshot = data.dwLoreSnapshot;
          if (window.AiChatHtmlCard && typeof AiChatHtmlCard.pushHostSnapshotAll === 'function') {
            AiChatHtmlCard.pushHostSnapshotAll();
          }
        }
        if (data.uiStates) {
          state.uiStates = data.uiStates;
          renderActiveUiStateCards();
        }
        if (Array.isArray(data.illustAnchors) && data.illustAnchors.length && state.currentConv) {
          triggerAutoIllustrations(state.currentConv.id, data.id, data.illustAnchors);
        }
        renderQuota();
      } else if (event === 'ui_state_analyzing') {
        showToast('正在使用副模型分析剧情状态卡…', 'info');
      } else if (event === 'ui_state_update') {
        if (data.uiStates) {
          state.uiStates = data.uiStates;
          renderActiveUiStateCards();
          showToast('状态卡变量已更新', 'success');
        } else if (data.error) {
          showToast('变量分析失败：' + data.error, 'warning');
        }
      } else if (event === 'error') {
        if (!currentMsg) return;
        stopRenderTimer();
        currentMsg.status = 'error';
        currentMsg.content = data.message || '生成失败';
        if (data.messageId) currentMsg.id = data.messageId;
      } else if (event === 'done') {
        noReply = !!data.noReply;
        if (data.dwLoreSnapshot) state.dwLoreSnapshot = data.dwLoreSnapshot;
        stopRenderTimer();
        flushRender();
        finishReasoning();
        if (currentMsg) currentMsg.status = currentMsg.status === 'error' ? 'error' : (data.aborted ? 'stopped' : 'done');
        if (window.AiChatHtmlCard && typeof AiChatHtmlCard.pushHostSnapshotAll === 'function') {
          setTimeout(function () { AiChatHtmlCard.pushHostSnapshotAll(); }, 100);
        }
      }
    }, controller.signal)
      .catch(function (err) {
        stopRenderTimer();
        if (!currentMsg) return;
        if (err && err.name === 'AbortError') {
          currentMsg.status = 'stopped';
        } else {
          currentMsg.status = 'error';
          currentMsg.content = (err && err.message) || '网络请求失败';
        }
      })
      .then(function () {
        stopRenderTimer();
        state.streaming = false;
      if (window.AiChatHtmlCard && typeof AiChatHtmlCard.setHostBusy === 'function') AiChatHtmlCard.setHostBusy(false);
        els.acSend.style.display = '';
        els.acStop.style.display = 'none';
        if (typingEl) typingEl.remove();
        if (noReply) {
          if (lastEl && lastEl.parentNode) lastEl.remove();
          state.messages = state.messages.filter(function (x) { return x !== currentMsg; });
          if (state.currentConv) selectConversation(state.currentConv.id);
          return;
        }
        if (!currentMsg) {
          if (state.currentConv) selectConversation(state.currentConv.id);
          return;
        }
        finalizeMessage(currentMsg, lastEl);
      });
  }

  function appendTypingDots() {
    var lastEl = els.acMessages.lastElementChild;
    if (!lastEl) return null;
    var body = lastEl.querySelector('.ac-msg-body');
    if (!body) return null;
    var dots = document.createElement('div');
    dots.className = 'ac-typing-dots';
    dots.innerHTML = '<span></span><span></span><span></span>';
    body.appendChild(dots);
    scrollToBottom(true);
    return dots;
  }

  function requestAutoTitle(conv) {
    if (!conv || !conv.id) return;
    if (conv.title !== '新对话' && conv.title !== '新群聊') return;
    if (state.messages.length < 2) return;
    api('/ai-chat/api/conversations/auto-title', { id: conv.id }, 15000).then(function (json) {
      var d = json && json.data;
      if (!d || !d.updated || !d.title) return;
      var target = state.conversations.filter(function (c) { return c.id === conv.id; })[0];
      if (target) target.title = d.title;
      if (state.currentConv && state.currentConv.id === conv.id) {
        state.currentConv.title = d.title;
        if (els.acConvTitle) els.acConvTitle.textContent = d.title;
      }
      renderConversations();
    }).catch(function () { /* 静默失败不打扰对话 */ });
  }

  function finalizeMessage(m, placeholderEl) {
    // 移除流式占位气泡（m.id 已被服务端 id 覆盖，DOM 上的临时 id 对不上，需用元素引用判断）
    if (placeholderEl && placeholderEl.parentNode) placeholderEl.remove();
    appendMessageEl(m, false);
    updateConvTokens();
    // 刷新会话列表（标题/计数可能变化）与配额，保持当前会话选中
    var convId = state.currentConv ? state.currentConv.id : null;
    var doneConv = state.currentConv;
    // 首轮回复完成后静默生成精简标题（不扣配额）
    if (doneConv && m.role === 'assistant' && m.status === 'done') {
      requestAutoTitle(doneConv);
      if (window.AiChatRP) {
        AiChatRP.updateStatusHud(state.messages, !!(state.rpConfig && state.rpConfig.hud_enabled));
        if (AiChatRP.isAutoTts() && tts.synth && m.content) {
          var cleanForTts = AiChatRP.stripStatusBlocks(m.content).replace(/<think>[\s\S]*?<\/think>/gi, '');
          if (cleanForTts.trim()) speakMessage(m.id, cleanForTts, m.speaker_role_id || doneConv.role_id);
        }
      }
    }
    // 预测与 bootstrap 解耦：即使会话列表刷新失败，每轮回复后也必须重新拉一次建议
    fetchPredictions();
    loadBootstrap({ autoSelect: false })
      .then(function () {
        if (convId) {
          state.currentConv = state.conversations.filter(function (c) { return c.id === convId; })[0] || state.currentConv;
          renderConversations();
          updateModelLabel();
        }
      })
      .catch(function (err) {
        console.warn('[predict] bootstrap 刷新失败: ' + ((err && err.message) || err));
      });
    scrollToBottom();
  }

  function stopStream() {
    if (!state.streaming || !state.abortController) return;
    state.abortController.abort();
  }

  // ============ 群聊（SillyTavern Group Chats） ============

  var groupEditId = null;

  function groupMemberIds(conv) {
    try {
      var ids = JSON.parse(conv.group_members || '[]');
      return Array.isArray(ids) ? ids : [];
    } catch (e) { return []; }
  }

  function renderGroupBar() {
    if (!els.acGroupBar) return;
    var conv = state.currentConv;
    if (!conv || !conv.is_group) {
      els.acGroupBar.hidden = true;
      return;
    }
    els.acGroupBar.hidden = false;
    els.acGroupMembers.innerHTML = '';
    var ids = groupMemberIds(conv);
    var mutedList = (state.rpConfig && Array.isArray(state.rpConfig.group_muted)) ? state.rpConfig.group_muted : [];
    ids.forEach(function (id) {
      var role = state.roles.filter(function (r) { return r.id === id; })[0];
      if (!role) return;
      var isMuted = mutedList.indexOf(role.id) !== -1;
      var wrap = document.createElement('span');
      wrap.className = 'ac-group-member-chip' + (isMuted ? ' is-muted' : '');
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'ac-group-chip';
      chip.title = '让「' + role.name + '」回复';
      if (role.avatar) {
        var img = document.createElement('img');
        img.src = role.avatar;
        img.alt = '';
        img.onerror = function () { chip.textContent = role.name; };
        chip.appendChild(img);
      }
      chip.appendChild(document.createTextNode(role.name));
      chip.addEventListener('click', function () { groupReplyAs(role); });
      var muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.className = 'ac-group-mute-btn';
      muteBtn.innerHTML = isMuted ? ICON_MUTE : ICON_TTS_PLAY;
      muteBtn.title = isMuted ? '取消静音' : '静音该成员（自然/轮流模式跳过）';
      muteBtn.setAttribute('aria-label', muteBtn.title);
      muteBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var nextMuted = mutedList.slice();
        var idx = nextMuted.indexOf(role.id);
        if (idx === -1) nextMuted.push(role.id); else nextMuted.splice(idx, 1);
        api('/ai-chat/api/conversations/rp-config', { conversation_id: conv.id, group_muted: nextMuted }).then(function (json) {
          if (json.success && json.data) {
            state.rpConfig = json.data;
            renderGroupBar();
          }
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
      wrap.appendChild(chip);
      wrap.appendChild(muteBtn);
      els.acGroupMembers.appendChild(wrap);
    });
    var modeTag = document.createElement('span');
    modeTag.className = 'ac-group-mode';
    modeTag.textContent = conv.group_mode === 'manual' ? '手动' : conv.group_mode === 'natural' ? '自然点名' : '轮流';
    els.acGroupMembers.appendChild(modeTag);
  }

  function groupReplyAs(role) {
    if (state.streaming) return;
    if (!state.currentConv || !state.currentConv.is_group) return;
    var placeholder = {
      id: 'gr' + Date.now(), role: 'assistant', content: '', status: 'streaming',
      speaker_role_id: role.id, speaker_name: role.name, speaker_avatar: role.avatar || '',
      branch_id: state.currentConv.current_branch_id || 0
    };
    state.messages.push(placeholder);
    els.acEmpty.style.display = 'none';
    appendMessageEl(placeholder, true);
    scrollToBottom(true);
    startStream('/ai-chat/api/group/reply', { conversation_id: state.currentConv.id, role_id: role.id, token_mode: state.tokenMode || 'balanced' }, placeholder);
  }

  function openGroupModal(conv) {
    groupEditId = conv ? conv.id : null;
    els.acGroupModalTitle.textContent = conv ? '管理群聊' : '创建群聊';
    els.acGroupSave.textContent = conv ? '保存' : '创建';
    els.acGroupName.value = conv ? (conv.title || '') : '';
    els.acGroupMode.value = (conv && ['round', 'manual', 'natural'].indexOf(conv.group_mode) !== -1) ? conv.group_mode : 'round';
    var selected = conv ? groupMemberIds(conv) : [];
    els.acGroupMemberList.innerHTML = '';
    state.roles.forEach(function (r) {
      var label = document.createElement('label');
      label.className = 'ac-group-member-item';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = r.id;
      cb.checked = selected.indexOf(r.id) !== -1;
      label.appendChild(cb);
      label.appendChild(document.createTextNode((r.is_official ? ' ' : ' ') + r.name));
      els.acGroupMemberList.appendChild(label);
    });
    showModal('acGroupModal');
  }

  function saveGroup() {
    // 流式中禁止创建/编辑群聊后跳转，避免与进行中的回复竞态
    if (state.streaming) { showToast('正在生成中，请稍候再操作', 'error'); return; }
    var members = [];
    els.acGroupMemberList.querySelectorAll('input[type="checkbox"]:checked').forEach(function (cb) {
      members.push(parseInt(cb.value, 10));
    });
    if (members.length < 2) { showToast('群聊至少需要 2 个角色', 'error'); return; }
    if (members.length > 16) { showToast('群聊最多 16 个角色', 'error'); return; }
    var payload = {
      title: els.acGroupName.value.trim() || (groupEditId ? undefined : '新群聊'),
      members: members,
      mode: els.acGroupMode.value
    };
    var promise;
    if (groupEditId) {
      payload.id = groupEditId;
      promise = api('/ai-chat/api/conversations/group', payload);
    } else {
      promise = api('/ai-chat/api/conversations', {
        is_group: 1, group_members: members, group_mode: els.acGroupMode.value,
        title: els.acGroupName.value.trim() || '新群聊'
      });
    }
    promise.then(function (json) {
      if (!json.success) { showToast(json.error || '操作失败', 'error'); return; }
      closeAllModals();
      showToast(groupEditId ? '群聊已更新' : '群聊已创建', 'success');
      var id = json.data.id;
      loadBootstrap({ autoSelect: false }).then(function () {
        selectConversation(id);
      });
    }).catch(function (err) { showToast(err.message || '操作失败', 'error'); });
  }

  // ============ 消息操作 ============

  function deleteMessage(m, mode) {
    var delMode = mode === 'single' ? 'single' : 'rewind';
    var confirmMsg = delMode === 'single' ? '仅删除这一条消息？（后续消息保留）' : '回溯至此？将删除该消息及其后的所有同分支消息';
    if (!window.confirm(confirmMsg)) return;
    api('/ai-chat/api/messages/delete', { message_id: m.id, conversation_id: state.currentConv.id, mode: delMode })
      .then(function () {
        if (delMode === 'single') {
          state.messages = state.messages.filter(function (x) { return x.id !== m.id; });
          renderMessages();
          showToast('已删除该条消息');
        } else {
          selectConversation(state.currentConv.id);
        }
      })
      .catch(function (err) { showToast(err.message, 'error'); });
  }

  function editMessageInline(m) {
    var el = document.querySelector('.ac-msg[data-id="' + m.id + '"]');
    if (!el) return;
    var contentEl = el.querySelector('.ac-msg-content');
    var old = m.content || '';
    var ta = document.createElement('textarea');
    ta.className = 'ac-field-ta';
    ta.value = old;
    ta.maxLength = 32000;
    ta.style.cssText = 'width:100%;min-height:70px;background:rgba(148,163,184,.07);border:1px solid var(--ac-border);border-radius:8px;color:var(--ac-text);font-size:13px;padding:9px 11px;outline:none;font-family:inherit;resize:vertical;';
    contentEl.replaceWith(ta);
    ta.focus();

    var bar = document.createElement('div');
    bar.style.cssText = 'display:flex;gap:8px;margin-top:8px;justify-content:flex-end;';
    var cancel = document.createElement('button');
    cancel.className = 'ac-btn ac-btn-sm';
    cancel.textContent = '取消';
    var save = document.createElement('button');
    save.className = 'ac-btn ac-btn-primary ac-btn-sm';
    save.textContent = '保存';
    bar.appendChild(cancel);
    bar.appendChild(save);
    ta.after(bar);

    function done(saveIt) {
      bar.remove();
      if (saveIt && ta.value.trim() !== old) {
        api('/ai-chat/api/messages/edit', { message_id: m.id, content: ta.value })
          .then(function () {
            m.content = ta.value;
            renderMessages();
          })
          .catch(function (err) { showToast(err.message, 'error'); ta.replaceWith(contentEl); });
      } else {
        ta.replaceWith(contentEl);
      }
    }
    cancel.addEventListener('click', function () { done(false); });
    save.addEventListener('click', function () { done(true); });
    ta.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); done(true); }
      if (e.key === 'Escape') done(false);
    });
  }

  function forkAt(m) {
    if (state.streaming) return;
    api('/ai-chat/api/messages/fork', { message_id: m.id, conversation_id: state.currentConv.id })
      .then(function () {
        showToast('已创建新分支', 'success');
        if (state.currentConv) {
          state.currentConv.current_branch_id = (state.currentConv.current_branch_id || 0); // 由服务端返回后刷新
        }
        selectConversation(state.currentConv.id);
      })
      .catch(function (err) { showToast(err.message, 'error'); });
  }

  // ============ 角色 ============

  function openRoleModal() {
    renderRoleList();
    showModal('acRoleModal');
  }

  var roleFilter = { category: '', search: '', favOnly: false };

  function getRoleFavs() {
    try { return JSON.parse(localStorage.getItem('ac_role_favs') || '[]'); } catch (e) { return []; }
  }
  function setRoleFavs(arr) {
    try { localStorage.setItem('ac_role_favs', JSON.stringify(arr)); } catch (e) { /* ignore */ }
  }
  function toggleRoleFav(roleId) {
    var favs = getRoleFavs();
    var idx = favs.indexOf(roleId);
    if (idx >= 0) favs.splice(idx, 1); else favs.push(roleId);
    setRoleFavs(favs);
    renderRoleList();
  }

  function renderRoleList() {
    els.acRoleList.innerHTML = '';
    var kw = roleFilter.search.toLowerCase();
    var favs = getRoleFavs();

    var filtered = state.roles.filter(function (r) {
      if (roleFilter.favOnly && favs.indexOf(r.id) < 0) return false;
      if (roleFilter.category === 'my' && r.is_official) return false;
      if (roleFilter.category === 'fav') return favs.indexOf(r.id) >= 0;
      if (roleFilter.category === 'shared') return !r.is_official && r.is_shared;
      if (roleFilter.category === 'hub') return r.source_type === 'hub';
      if (roleFilter.category && ['my', 'fav', 'shared', 'hub'].indexOf(roleFilter.category) < 0 && r.category !== roleFilter.category) return false;
      if (kw) {
        // lean 视图不含 personality/system_prompt 全文，搜索走名称+简介+标签+作者
        var hay = (r.name + ' ' + (r.description || '') + ' ' + (r.tags || []).join(' ') + ' ' + (r.creator || '')).toLowerCase();
        if (hay.indexOf(kw) < 0) return false;
      }
      return true;
    });

    if (!filtered.length) {
      els.acRoleList.innerHTML = '<p style="grid-column:1/-1;font-size:13px;color:var(--ac-muted);text-align:center;padding:20px 0;">' +
        (kw ? '未找到匹配的角色' : '该分类下暂无角色') + '</p>';
      return;
    }

    filtered.forEach(function (r) {
      var card = document.createElement('div');
      card.className = 'ac-role-card' + (state.currentConv && state.currentConv.role_id === r.id ? ' active' : '');

      // 收藏按钮
      var isFav = favs.indexOf(r.id) >= 0;
      var favBtn = document.createElement('button');
      favBtn.type = 'button';
      favBtn.className = 'ac-role-fav' + (isFav ? ' active' : '');
      favBtn.textContent = isFav ? '' : '☆';
      favBtn.title = isFav ? '取消收藏' : '收藏角色';
      favBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleRoleFav(r.id);
      });
      card.appendChild(favBtn);

      // 头像 + 名称
      var header = document.createElement('div');
      header.className = 'ac-role-card-header';
      var avatar = document.createElement('div');
      avatar.className = 'ac-role-card-avatar';
      if (r.avatar) {
        var img = document.createElement('img');
        img.src = r.avatar;
        img.alt = r.name;
        img.onerror = function () { this.style.display = 'none'; this.parentNode.textContent = (r.name || '角').charAt(0).toUpperCase(); };
        avatar.appendChild(img);
      } else {
        avatar.textContent = (r.name || '角').charAt(0).toUpperCase();
      }
      var h = document.createElement('h3');
      h.textContent = r.name;
      header.appendChild(avatar);
      header.appendChild(h);
      card.appendChild(header);

      var p = document.createElement('p');
      p.textContent = r.description || (r.greeting ? String(r.greeting).slice(0, 120) : '') || '（暂无简介）';
      card.appendChild(p);

      var foot = document.createElement('div');
      foot.className = 'ac-role-card-foot';
      var tag = document.createElement('span');
      tag.className = 'ac-role-tag';
      tag.textContent = r.is_official ? '官方' : (r.source_type === 'hub' ? '广场导入' : '我的');
      foot.appendChild(tag);
      if (r.category && r.category !== 'default') {
        var catTag = document.createElement('span');
        catTag.className = 'ac-role-tag';
        catTag.textContent = r.category;
        foot.appendChild(catTag);
      }
      if (r.greeting) {
        var g = document.createElement('span');
        g.className = 'ac-role-tag ac-role-tag-greeting';
        g.textContent = r.alternate_count ? ('开场白 ×' + (r.alternate_count + 1)) : '有开场白';
        foot.appendChild(g);
      }
      if (r.book_count) {
        var bk = document.createElement('span');
        bk.className = 'ac-role-tag ac-role-tag-greeting';
        bk.textContent = (r.book_name || '世界书') + ' ×' + r.book_count;
        bk.title = '该角色卡内嵌世界书，新建会话时会弹窗让你勾选注入';
        foot.appendChild(bk);
      }
      if (r.is_shared) {
        var sh = document.createElement('span');
        sh.className = 'ac-role-tag ac-role-tag-greeting';
        sh.textContent = '已分享 · 导入 ' + (r.import_count || 0);
        foot.appendChild(sh);
      }
      // 用户自建角色：分享 / 导出 / 删除（导出受权限与来源双重限制）
      if (!r.is_official) {
        var actions = document.createElement('div');
        actions.style.cssText = 'display:flex;gap:4px;margin-left:auto;';
        if (r.can_share) {
          var shareBtn = document.createElement('button');
          shareBtn.type = 'button';
          shareBtn.className = 'ac-role-tag';
          shareBtn.textContent = r.is_shared ? '已分享' : '分享';
          shareBtn.title = r.is_shared ? '复制分享链接 / 取消分享' : '分享到角色卡广场';
          shareBtn.addEventListener('click', function (e) { e.stopPropagation(); openRoleShare(r); });
          actions.appendChild(shareBtn);
        }
        if (r.can_export) {
          var expBtn = document.createElement('button');
          expBtn.type = 'button';
          expBtn.className = 'ac-role-tag';
          expBtn.textContent = '导出';
          expBtn.title = '导出角色卡（chara_card_v2 JSON）';
          expBtn.addEventListener('click', function (e) { e.stopPropagation(); exportRole(r); });
          actions.appendChild(expBtn);
        }
        var delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'ac-role-tag';
        delBtn.textContent = '✕';
        delBtn.title = '删除角色';
        delBtn.style.color = 'var(--danger)';
        delBtn.addEventListener('click', function (e) { e.stopPropagation(); deleteRole(r); });
        actions.appendChild(delBtn);
        foot.appendChild(actions);
      }
      card.appendChild(foot);
      card.addEventListener('click', function () {
        hideModal('acRoleModal');
        startWithRole(r.id);
      });
      els.acRoleList.appendChild(card);
    });
  }

  // 导出指定角色卡：改由服务端生成（chara_card_v2，含 character_book 世界书）。
  // 服务端会校验 aichat.export 高危权限，并拒绝导出从广场导入的卡（source_type='hub'），防内容外溢。
  function exportRole(role) {
    if (!role || !role.id) { showToast('角色不存在', 'error'); return; }
    if (role.can_export === false) {
      showToast(role.source_type === 'hub' ? '从广场导入的角色卡仅支持站内使用，不能导出' : '该角色卡不支持导出', 'error');
      return;
    }
    var a = document.createElement('a');
    a.href = '/ai-chat/api/roles/export?id=' + encodeURIComponent(role.id);
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    showToast('角色卡导出已开始（服务端生成）', 'success');
  }

  // 删除用户自建角色
  function deleteRole(role) {
    if (!window.confirm('确定删除角色「' + role.name + '」？')) return;
    api('/ai-chat/api/roles/delete', { id: role.id }).then(function () {
      state.roles = state.roles.filter(function (r) { return r.id !== role.id; });
      renderRoleList();
      showToast('角色已删除', 'success');
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  // 选择角色 → 开启新会话（沿用旧会话若为空则复用）
  // greetingIndex：0 = 主开场白，1..n = 备选开场白（角色卡 alternate_greetings）
  function startWithRole(roleId, greetingIndex) {
    // 流式中禁止开新会话/复用空会话：此路径会先改写 state.currentConv 再加载消息
    if (state.streaming) { showToast('正在生成中，请稍候再切换会话', 'error'); return; }
    var role = state.roles.filter(function (r) { return r.id === roleId; })[0];
    // 带备选开场白的角色：先让用户挑一条，再建会话
    if (role && role.alternate_count > 0 && greetingIndex === undefined) {
      openGreetingPicker(role, function (idx) { startWithRole(roleId, idx); });
      return;
    }
    var payload = { role_id: roleId };
    if (greetingIndex !== undefined) payload.greeting_index = greetingIndex;

    if (state.currentConv && !state.messages.length) {
      var switchPayload = Object.assign({ id: state.currentConv.id }, payload);
      api('/ai-chat/api/conversations/role', switchPayload)
        .then(function (json) {
          state.currentConv.role_id = roleId;
          if (json && json.data) state.currentConv.book_imported = json.data.book_imported;
          updateRoleLabel();
          showToast('已切换角色', 'success');
          // 重新加载消息（角色带开场白时会注入第一条 AI 消息）
          selectConversation(state.currentConv.id);
          maybeAskBook(json);
        })
        .catch(function (err) { showToast(err.message, 'error'); });
      return;
    }
    api('/ai-chat/api/conversations', Object.assign({ title: '新对话' }, payload))
      .then(function (json) {
        var conv = json.data;
        state.conversations.unshift(conv);
        state.currentConv = conv;
        renderConversations();
        els.acConvTitle.textContent = conv.title || '新对话';
        updateRoleLabel();
        updateModelLabel();
        // 加载消息（含开场白）
        selectConversation(conv.id);
        maybeAskBook(json);
      })
      .catch(function (err) { showToast(err.message, 'error'); });
  }

  // ============ 角色卡内嵌世界书（character_book）注入 ============
  // 服务端只下发条目预览，全文留在后端；用户勾选后按 index 提交，服务端取全文写入会话世界书。
  var pendingBook = null;

  function maybeAskBook(json) {
    if (!json || !json.pending_book || !json.pending_book.entries || !json.pending_book.entries.length) return;
    openBookModal(json.pending_book);
  }

  function openBookModal(book) {
    pendingBook = book;
    els.acBookTitle.textContent = ' ' + (book.book_name || (book.role_name + '的世界书'));
    els.acBookDesc.textContent = book.book_description ||
      ('角色「' + book.role_name + '」自带 ' + book.total + ' 条世界书设定，勾选后注入本会话（可随时在世界书面板修改）。');
    renderBookList();
    showModal('acBookModal');
  }

  function renderBookList() {
    if (!pendingBook) return;
    els.acBookList.innerHTML = '';
    var frag = document.createDocumentFragment();
    pendingBook.entries.forEach(function (e) {
      var row = document.createElement('label');
      row.className = 'ac-book-entry';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = e.enabled !== 0;
      cb.value = e.index;
      cb.addEventListener('change', updateBookCount);
      var main = document.createElement('div');
      main.style.cssText = 'flex:1;min-width:0;';
      var title = document.createElement('div');
      title.style.cssText = 'font-size:13px;font-weight:600;';
      title.textContent = (e.name || e.key || ('条目 ' + (e.index + 1))) +
        (e.constant ? '  · 常驻' : (e.key ? '  · 触发词：' + e.key : ''));
      var preview = document.createElement('div');
      preview.style.cssText = 'font-size:12px;color:var(--ac-muted);white-space:pre-wrap;word-break:break-word;max-height:60px;overflow:hidden;';
      preview.textContent = e.content_preview + (e.content_length > 200 ? '…' : '');
      var meta = document.createElement('div');
      meta.style.cssText = 'font-size:11px;color:var(--ac-muted);opacity:.8;';
      meta.textContent = e.content_length + ' 字符 · 位置 ' + e.position + (e.position === 'in_chat' ? ('（深度 ' + e.depth + '）') : '') + ' · 概率 ' + e.probability + '%';
      main.appendChild(title);
      main.appendChild(preview);
      main.appendChild(meta);
      row.appendChild(cb);
      row.appendChild(main);
      frag.appendChild(row);
    });
    els.acBookList.appendChild(frag);
    updateBookCount();
  }

  function selectedBookIndexes() {
    return Array.prototype.slice.call(els.acBookList.querySelectorAll('input[type=checkbox]'))
      .filter(function (c) { return c.checked; })
      .map(function (c) { return parseInt(c.value, 10); });
  }

  function updateBookCount() {
    if (!pendingBook) return;
    var n = selectedBookIndexes().length;
    els.acBookCount.textContent = '已选 ' + n + ' / ' + pendingBook.total + ' 条';
    els.acBookApply.disabled = n === 0;
  }

  function applyBook(skip) {
    if (!pendingBook || !state.currentConv) return;
    var convId = state.currentConv.id;
    var payload = { id: convId };
    if (skip) payload.skip = true;
    else payload.selected = selectedBookIndexes();
    api('/ai-chat/api/conversations/book-apply', payload).then(function (json) {
      hideModal('acBookModal');
      var d = (json && json.data) || {};
      if (skip) {
        showToast('已跳过世界书注入', 'info');
      } else {
        showToast('已注入 ' + (d.imported || 0) + ' 条世界书' + (d.skipped ? ('（跳过重复 ' + d.skipped + ' 条）') : ''), 'success');
      }
      state.currentConv.book_imported = 1;
      pendingBook = null;
      // 刷新会话世界书面板
      fetch('/ai-chat/api/world-book?conversation_id=' + convId, { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
        .then(function (r) { return r.json(); })
        .then(function (j) { if (j.success) { state.worldBook = j.data || []; renderWorldList(); } })
        .catch(function () { /* 刷新失败不影响注入结果 */ });
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  if (els.acBookAll) els.acBookAll.addEventListener('click', function () { setAllBook(true); });
  if (els.acBookNone) els.acBookNone.addEventListener('click', function () { setAllBook(false); });
  function setAllBook(checked) {
    Array.prototype.slice.call(els.acBookList.querySelectorAll('input[type=checkbox]')).forEach(function (c) { c.checked = checked; });
    updateBookCount();
  }
  if (els.acBookApply) els.acBookApply.addEventListener('click', function () { applyBook(false); });
  if (els.acBookSkip) els.acBookSkip.addEventListener('click', function () { applyBook(true); });

  // ============ 备选开场白选择 ============
  var greetingCallback = null;

  function openGreetingPicker(role, cb) {
    greetingCallback = cb;
    els.acGreetingList.innerHTML = '<p class="ac-modal-hint">加载开场白…</p>';
    showModal('acGreetingModal');
    // bootstrap 是 lean 视图，不含备选开场白全文 → 按 id 拉详情
    csrfFetch('/ai-chat/api/roles/' + encodeURIComponent(role.id), { method: 'GET' }, 20000)
      .then(function (json) {
        if (!json.success) throw new Error(json.error || '加载失败');
        var list = [json.data.greeting].concat(json.data.alternate_greetings || []).filter(function (s) { return String(s || '').trim(); });
        els.acGreetingList.innerHTML = '';
        if (list.length <= 1) {
          hideModal('acGreetingModal');
          if (greetingCallback) greetingCallback(0);
          return;
        }
        if (window.AiChatHtmlCard && typeof AiChatHtmlCard.renderGreetingPickerModal === 'function') {
          AiChatHtmlCard.renderGreetingPickerModal(els.acGreetingList, list, role, function (idx) {
            hideModal('acGreetingModal');
            if (greetingCallback) greetingCallback(idx);
          });
          return;
        }
        list.forEach(function (text, idx) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ac-greeting-item';
          var head = document.createElement('div');
          head.style.cssText = 'font-size:12px;color:var(--ac-muted);margin-bottom:4px;';
          head.textContent = idx === 0 ? '主开场白' : ('备选开场白 ' + idx);
          var body = document.createElement('div');
          body.style.cssText = 'font-size:13px;white-space:pre-wrap;word-break:break-word;max-height:120px;overflow:auto;text-align:left;';
          body.textContent = text;
          btn.appendChild(head);
          btn.appendChild(body);
          btn.addEventListener('click', function () {
            hideModal('acGreetingModal');
            if (greetingCallback) greetingCallback(idx);
          });
          els.acGreetingList.appendChild(btn);
        });
      })
      .catch(function (err) {
        hideModal('acGreetingModal');
        showToast(err.message || '加载开场白失败', 'error');
        if (greetingCallback) greetingCallback(0);
      });
  }

  // ============ 分享角色卡到广场 ============
  var shareTargetRole = null;

  function openRoleShare(role) {
    shareTargetRole = role;
    els.acRoleShareToggle.checked = !!role.is_shared;
    els.acRoleShareLicense.value = role.license || '';
    els.acRoleShareUrl.value = role.share_url ? (location.origin + role.share_url) : '';
    els.acRoleShareNotes.value = role.creator_notes || '';
    // 备注全文不在 lean 视图里，按需补拉
    if (role.is_shared || !role.creator_notes) {
      csrfFetch('/ai-chat/api/roles/' + encodeURIComponent(role.id), { method: 'GET' }, 20000)
        .then(function (json) {
          if (json.success && json.data) els.acRoleShareNotes.value = json.data.creator_notes || '';
        })
        .catch(function () { /* 忽略：备注非关键字段 */ });
    }
    showModal('acRoleShareModal');
  }

  if (els.acRoleShareSave) {
    els.acRoleShareSave.addEventListener('click', function () {
      if (!shareTargetRole) return;
      api('/characters/api/cards/share', {
        id: shareTargetRole.id,
        shared: els.acRoleShareToggle.checked ? 1 : 0,
        license: els.acRoleShareLicense.value.trim(),
        creator_notes: els.acRoleShareNotes.value.trim()
      }).then(function (json) {
        if (!json.success) { showToast(json.error || '操作失败', 'error'); return; }
        var d = json.data;
        var local = state.roles.filter(function (r) { return r.id === shareTargetRole.id; })[0];
        if (local) {
          local.is_shared = d.is_shared;
          local.share_token = d.token || '';
          local.share_url = d.share_url || '';
          local.license = d.license || '';
        }
        els.acRoleShareUrl.value = d.share_url ? (location.origin + d.share_url) : '';
        hideModal('acRoleShareModal');
        renderRoleList();
        showToast(d.is_shared ? '已分享到角色卡广场' : '已取消分享', 'success');
      }).catch(function (err) { showToast(err.message, 'error'); });
    });
  }

  if (els.acRoleShareCopy) {
    els.acRoleShareCopy.addEventListener('click', function () {
      var url = els.acRoleShareUrl.value;
      if (!url) { showToast('尚未生成分享链接，请先勾选分享并保存', 'error'); return; }
      copyToClipboard(url).then(function () { showToast('分享链接已复制', 'success'); })
        .catch(function () { showToast('复制失败，请手动选择链接', 'error'); });
    });
  }

  function createRole() {
    var name = els.acNewRoleName.value.trim();
    var prompt = els.acNewRolePrompt.value.trim();
    var greeting = els.acNewRoleGreeting.value.trim();
    if (!name) { showToast('请输入角色名称', 'error'); return; }
    if (!prompt && !greeting) { showToast('角色设定或开场白至少填写一项', 'error'); return; }

    // 世界书 JSON 先本地校验，避免把非法内容提交后被静默丢弃
    var bookRaw = els.acNewRoleWorldBook ? els.acNewRoleWorldBook.value.trim() : '';
    if (bookRaw) {
      try { JSON.parse(bookRaw); } catch (e) {
        showToast('世界书不是合法 JSON：' + e.message, 'error');
        return;
      }
    }
    var altGreetings = els.acNewRoleAltGreetings
      ? els.acNewRoleAltGreetings.value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean)
      : [];
    var tags = els.acNewRoleTags
      ? els.acNewRoleTags.value.split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean)
      : [];

    api('/ai-chat/api/roles', {
      name: name,
      system_prompt: prompt,
      greeting: greeting,
      description: els.acNewRoleDesc.value.trim(),
      personality: els.acNewRolePersonality.value.trim(),
      scenario: els.acNewRoleScenario.value.trim(),
      examples: els.acNewRoleExamples.value.trim(),
      post_history_instructions: els.acNewRolePostHistory ? els.acNewRolePostHistory.value.trim() : '',
      alternate_greetings: altGreetings,
      creator: els.acNewRoleCreator ? els.acNewRoleCreator.value.trim() : '',
      creator_notes: els.acNewRoleCreatorNotes ? els.acNewRoleCreatorNotes.value.trim() : '',
      tags: tags,
      world_book: bookRaw,
      source_type: 'self',
      avatar: els.acNewRoleAvatar ? els.acNewRoleAvatar.value.trim() : '',
      media_ext: collectRoleMediaExtForm()
    }).then(function (json) {
      if (!json.success || !json.data) { showToast(json.error || '角色创建失败', 'error'); return; }
      state.roles.push(json.data);
      ['acNewRoleName', 'acNewRolePrompt', 'acNewRoleGreeting', 'acNewRoleDesc', 'acNewRolePersonality',
        'acNewRoleScenario', 'acNewRoleExamples', 'acNewRolePostHistory', 'acNewRoleAltGreetings',
        'acNewRoleCreator', 'acNewRoleCreatorNotes', 'acNewRoleTags', 'acNewRoleWorldBook'].forEach(function (id) {
        if (els[id]) els[id].value = '';
      });
      if (els.acNewRoleAvatar) els.acNewRoleAvatar.value = '';
      resetRoleMediaExtForm();
      updateAvatarPreview('');
      hideModal('acRoleCreateModal');
      renderRoleList();
      showToast(json.data.book_count ? ('角色已创建（含 ' + json.data.book_count + ' 条世界书）') : '角色已创建', 'success');
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  // ============ 角色卡导入/导出 ============

  // 导出为独立高危权限（aichat.export），无权限隐藏入口
  function applyExportVisibility() {
    if (els.acChatExport) els.acChatExport.style.display = canExport ? '' : 'none';
    if (els.acRoleExport) els.acRoleExport.style.display = canExport ? '' : 'none';
  }
  applyExportVisibility();

  // 场景生图是独立权限，未授权时隐藏入口（服务端接口仍会强制校验）。
  function applyImageGenVisibility() {
    if (els.acImageGenBtn) els.acImageGenBtn.style.display = canGenerateImage ? '' : 'none';
    var cfgBtn = document.getElementById('acImageGenCfgBtn');
    var pCfgBtn = document.getElementById('acPanelImgCfgBtn');
    if (cfgBtn) cfgBtn.style.display = canGenerateImage ? '' : 'none';
    if (pCfgBtn) pCfgBtn.style.display = canGenerateImage ? '' : 'none';
  }
  applyImageGenVisibility();

  // 导出当前会话角色为 JSON（兼容 SillyTavern V2 格式）
  function exportCurrentRole() {
    if (!canExport) { showToast('无导出权限，请先申请 AI聊天导出 权限', 'error'); return; }
    if (!state.currentConv || !state.currentConv.role_id) {
      showToast('当前会话未选择角色', 'error');
      return;
    }
    var role = state.roles.filter(function (r) { return r.id === state.currentConv.role_id; })[0];
    if (!role) { showToast('角色不存在', 'error'); return; }
    exportRole(role);
  }

  // 统一角色卡文件批量导入（直接走后端 POST /ai-chat/api/roles/import，支持 .json/.png/.webp/.charx/.byaf 与 2000 条世界书）
  function importRoleFiles(files) {
    var list = files ? Array.prototype.slice.call(files) : [];
    if (!list.length) return;
    var fd = new FormData();
    list.forEach(function (f) { fd.append('files', f, f.name); });
    showToast('正在解析并导入 ' + list.length + ' 个角色卡文件…', 'info');
    fetch('/ai-chat/api/roles/import', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrfToken, 'X-Requested-With': 'XMLHttpRequest' },
      body: fd
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok || j.error) throw new Error((j && j.error) || ('HTTP ' + r.status));
        return j;
      });
    }).then(function (json) {
      var d = json.data || {};
      var msg = json.message || ('已导入 ' + (d.imported || 0) + ' 张角色卡');
      if (d.errors && d.errors.length) {
        showToast(msg + '；' + d.errors[0], d.imported ? 'warning' : 'error');
      } else {
        showToast(msg, 'success');
      }
      if (d.imported) loadBootstrap({ autoSelect: false });
    }).catch(function (err) {
      showToast('导入失败：' + ((err && err.message) || '网络异常'), 'error');
    }).then(function () {
      if (els.acRoleFileInput) els.acRoleFileInput.value = '';
    });
  }

  function importRoleFile(file) {
    if (file) importRoleFiles([file]);
  }

  function decodePngCharaPayload(rawVal) {
    var s = String(rawVal || '').trim();
    if (!s) return null;
    if (s.charAt(0) === '{' || s.charAt(0) === '[') return s;
    try {
      var binary = atob(s);
      var utf8Bytes = new Uint8Array(binary.length);
      for (var m = 0; m < binary.length; m++) utf8Bytes[m] = binary.charCodeAt(m);
      var decoded = new TextDecoder('utf-8').decode(utf8Bytes).trim();
      if (decoded.charAt(0) === '{' || decoded.charAt(0) === '[') return decoded;
    } catch (e) { /* ignore */ }
    return null;
  }

  // 从 PNG 二进制数据中提取 tEXt / iTXt chunk 的 chara 或 ccv3 字段（兼容 SillyTavern V2/V3 与 RP-Hub）
  function extractPngChara(buffer) {
    var bytes = new Uint8Array(buffer);
    var pngSig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    for (var i = 0; i < 8; i++) {
      if (bytes[i] !== pngSig[i]) return null;
    }
    var utf8Decoder = new TextDecoder('utf-8');
    var chunks = {};
    var offset = 8;
    while (offset + 8 <= bytes.length) {
      var len = ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
      var type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
      offset += 8;
      if (offset + len > bytes.length) break;
      if (type === 'tEXt' && len > 0) {
        var chunkData = bytes.subarray(offset, offset + len);
        var nullIdx = -1;
        for (var j = 0; j < chunkData.length; j++) {
          if (chunkData[j] === 0) { nullIdx = j; break; }
        }
        if (nullIdx > 0) {
          var key = String.fromCharCode.apply(null, chunkData.subarray(0, nullIdx));
          chunks[key] = utf8Decoder.decode(chunkData.subarray(nullIdx + 1));
        }
      } else if (type === 'iTXt' && len > 0) {
        var iData = bytes.subarray(offset, offset + len);
        var cur = 0;
        while (cur < iData.length && iData[cur] !== 0) cur++;
        var iKey = String.fromCharCode.apply(null, iData.subarray(0, cur));
        cur++;
        if (iKey && cur + 2 <= iData.length) {
          var compFlag = iData[cur];
          cur += 2; // compression flag + method
          while (cur < iData.length && iData[cur] !== 0) cur++; // language tag
          cur++;
          while (cur < iData.length && iData[cur] !== 0) cur++; // translated keyword
          cur++;
          if (compFlag === 0 && cur < iData.length) {
            chunks[iKey] = utf8Decoder.decode(iData.subarray(cur));
          }
        }
      }
      offset += len + 4; // 跳过数据 + CRC
      if (type === 'IEND') break;
    }
    var preferred = [chunks.chara, chunks.ccv3];
    for (var p = 0; p < preferred.length; p++) {
      var res = decodePngCharaPayload(preferred[p]);
      if (res) return res;
    }
    var keys = Object.keys(chunks);
    for (var k = 0; k < keys.length; k++) {
      var val = String(chunks[keys[k]] || '').trim();
      if (val.length > 50 && (val.charAt(0) === '{' || val.indexOf('ey') === 0)) {
        var fallback = decodePngCharaPayload(val);
        if (fallback) return fallback;
      }
    }
    return null;
  }

  // 从角色卡对象创建角色（JSON / PNG 通用）
  // 完整卡片直接交给服务端归一：兼容 SillyTavern / RP-Hub 的 Character Card V1/V2/V3，
  // 内嵌世界书（character_book）、备选开场白、post_history_instructions 等一并落库。
  function createRoleFromCard(card, fileName) {
    if (!card || typeof card !== 'object') { showToast('角色卡格式不正确', 'error'); return; }
    api('/ai-chat/api/roles', {
      card: card,
      avatar: card.avatar || '',
      file_name: fileName || '',
      source_type: 'external'
    }).then(function (json) {
      if (!json.success || !json.data) { showToast(json.error || '角色导入失败', 'error'); return; }
      state.roles.push(json.data);
      renderRoleList();
      renderBgRolePicker();
      var extra = [];
      if (json.data.book_count) extra.push(json.data.book_count + ' 条世界书');
      if (json.data.alternate_count) extra.push(json.data.alternate_count + ' 条备选开场白');
      showToast('角色「' + json.data.name + '」已导入' + (extra.length ? '（含 ' + extra.join('、') + '）' : ''), 'success');
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  // 角色卡导入/导出事件绑定
  if (els.acRoleExport) {
    els.acRoleExport.addEventListener('click', exportCurrentRole);
  }
  if (els.acRoleImport) {
    els.acRoleImport.addEventListener('click', function () {
      if (els.acRoleFileInput) els.acRoleFileInput.click();
    });
  }
  if (els.acRoleFileInput) {
    els.acRoleFileInput.addEventListener('change', function () {
      var files = els.acRoleFileInput.files;
      if (files && files.length) importRoleFiles(files);
    });
  }

  // 从 URL 抓取角色卡
  if (els.acRoleImportUrl) {
    els.acRoleImportUrl.addEventListener('click', function () {
      if (els.acRoleUrlInput) els.acRoleUrlInput.value = '';
      showModal('acRoleUrlModal');
      if (els.acRoleUrlInput) els.acRoleUrlInput.focus();
    });
  }
  if (els.acRoleUrlFetch) {
    els.acRoleUrlFetch.addEventListener('click', function () {
      var url = (els.acRoleUrlInput && els.acRoleUrlInput.value || '').trim();
      if (!url) { showToast('请输入角色卡页面 URL', 'error'); return; }
      var btn = els.acRoleUrlFetch;
      btn.disabled = true;
      btn.textContent = '抓取中…';
      api('/ai-chat/api/roles/fetch-url', { url: url })
        .then(function (json) {
          if (json.success && json.data && json.data.name) {
            hideModal('acRoleUrlModal');
            // 用抓取到的数据创建角色
            return api('/ai-chat/api/roles', {
              name: json.data.name,
              system_prompt: json.data.system_prompt || '',
              greeting: json.data.greeting || '',
              description: json.data.description || '',
              personality: json.data.personality || '',
              scenario: json.data.scenario || '',
              examples: json.data.examples || ''
            }).then(function (createJson) {
              if (!createJson.success || !createJson.data) { showToast(createJson.error || '角色创建失败', 'error'); return; }
              state.roles.push(createJson.data);
              renderRoleList();
              showToast('角色「' + json.data.name + '」已从 URL 导入', 'success');
            });
          } else {
            showToast(json.error || '抓取失败', 'error');
          }
        })
        .catch(function (err) { showToast(err.message || '抓取失败', 'error'); })
        .then(function () {
          btn.disabled = false;
          btn.textContent = '抓取并导入';
        });
    });
  }

  // ============ 角色分类筛选 ============
  if (els.acRoleFilter) {
    els.acRoleFilter.addEventListener('click', function (e) {
      var tag = e.target.closest('.ac-role-filter-tag');
      if (!tag) return;
      var cat = tag.dataset.cat || '';
      roleFilter.favOnly = cat === 'fav';
      roleFilter.category = cat === 'fav' ? '' : cat;
      els.acRoleFilter.querySelectorAll('.ac-role-filter-tag').forEach(function (t) {
        t.classList.toggle('active', t === tag);
      });
      renderRoleList();
    });
  }
  if (els.acRoleSearch) {
    els.acRoleSearch.addEventListener('input', function () {
      roleFilter.search = els.acRoleSearch.value;
      renderRoleList();
    });
  }

  // ============ 头像上传 ============
  if (els.acNewRoleAvatarBtn) {
    els.acNewRoleAvatarBtn.addEventListener('click', function () {
      if (els.acNewRoleAvatarFile) els.acNewRoleAvatarFile.click();
    });
  }
  if (els.acNewRoleAvatarPreview) {
    els.acNewRoleAvatarPreview.addEventListener('click', function () {
      if (els.acNewRoleAvatarFile) els.acNewRoleAvatarFile.click();
    });
  }
  if (els.acNewRoleAvatarFile) {
    els.acNewRoleAvatarFile.addEventListener('change', function () {
      var file = els.acNewRoleAvatarFile.files && els.acNewRoleAvatarFile.files[0];
      if (!file) return;
      if (file.size > 4 * 1024 * 1024) { showToast('图片不能超过 4MB', 'error'); return; }
      uploadChatMedia(file).then(function (url) {
        if (els.acNewRoleAvatar) els.acNewRoleAvatar.value = url;
        updateAvatarPreview(url);
        showToast('角色图片已上传', 'success');
      }).catch(function (err) {
        showToast((err && err.message) || '上传失败', 'error');
      }).then(function () {
        els.acNewRoleAvatarFile.value = '';
      });
    });
  }
  if (els.acNewRoleAvatar) {
    els.acNewRoleAvatar.addEventListener('input', function () {
      updateAvatarPreview(els.acNewRoleAvatar.value);
    });
  }
  function updateAvatarPreview(src) {
    var preview = els.acNewRoleAvatarPreview;
    if (!preview) return;
    if (src) {
      preview.textContent = '';
      var img = document.createElement('img');
      img.src = src;
      img.alt = '头像预览';
      img.onerror = function () { preview.textContent = ''; };
      preview.appendChild(img);
    } else {
      preview.textContent = '';
    }
  }

  // ============ 聊天记录导出 ============
  if (els.acChatExport) {
    els.acChatExport.addEventListener('click', exportChatHistory);
  }

  function exportChatHistory() {
    if (!canExport) { showToast('无导出权限，请先申请 AI聊天导出 权限', 'error'); return; }
    if (!state.currentConv) { showToast('请先选择一个会话', 'error'); return; }
    // 直接走服务端权威导出（完整拉取未分页加载的历史与全部分支）
    if (window.AiChatRP && typeof AiChatRP.exportConversation === 'function') {
      AiChatRP.exportConversation(state.currentConv.id, 'json');
    } else {
      window.location.href = '/ai-chat/api/conversations/' + encodeURIComponent(state.currentConv.id) + '/export?format=json';
    }
    showToast('正在导出完整会话 JSON…', 'success');
  }

  // 聊天记录导入（统一交由服务端权威解析：支持 RP-Hub 多分支/单分支 .jsonl、SillyTavern .jsonl 与本站 .json）
  if (els.acChatImport) {
    els.acChatImport.addEventListener('click', function () {
      if (els.acChatFileInput) els.acChatFileInput.click();
    });
  }
  if (els.acChatFileInput) {
    els.acChatFileInput.addEventListener('change', function () {
      var file = els.acChatFileInput.files && els.acChatFileInput.files[0];
      if (!file) return;
      els.acChatFileInput.value = '';
      if (file.size > 20 * 1024 * 1024) {
        showToast('剧情文件不能超过 20MB', 'error');
        return;
      }
      var reader = new FileReader();
      reader.onload = function (e) {
        var text = String((e && e.target && e.target.result) || '');
        if (!text.trim()) {
          showToast('文件内容为空', 'error');
          return;
        }
        postChatImport({ raw_text: text, filename: file.name });
      };
      reader.readAsText(file, 'UTF-8');
    });
  }

  function postChatImport(data) {
    api('/ai-chat/api/conversations/import', data, 60000).then(function (json) {
      if (json.success && json.data) {
        var meta = json.meta || {};
        var msgText = meta.branchCount > 1
          ? ('已导入 ' + meta.branchCount + ' 个分支，共 ' + meta.messageCount + ' 条剧情消息')
          : ('聊天记录已导入（' + (meta.messageCount || 0) + ' 条消息）');
        showToast(msgText, 'success');
        loadBootstrap({ autoSelect: false }).then(function () {
          var newConv = state.conversations.filter(function (c) { return c.id === json.data.id; })[0];
          if (newConv) selectConversation(newConv.id);
        });
      } else {
        showToast(json.error || '导入失败', 'error');
      }
    }).catch(function (err) { showToast(err.message || '导入失败', 'error'); });
  }

  // ============ 世界书 ============

  function openWorldModal() {
    if (!state.currentConv) { showToast('请先创建会话', 'error'); return; }
    renderWorldList();
    switchPanelTab('worldbook');
    showPanel();
  }

  function renderWorldList() {
    els.acWorldList.innerHTML = '';
    var kw = (els.acWorldSearch && els.acWorldSearch.value || '').trim().toLowerCase();
    var clearBtn = document.getElementById('acWorldSearchClear');
    if (clearBtn) clearBtn.hidden = !kw;
    var tab = state.wbTab || 'all';
    var onlyEnabled = Boolean(state.wbOnlyEnabled);
    var onlyConst = Boolean(state.wbOnlyConst);
    var convItems = Array.isArray(state.worldBook) ? state.worldBook : [];
    var roleItems = Array.isArray(state.roleWorldBook) ? state.roleWorldBook : [];
    var merged = tab === 'role' ? roleItems : (tab === 'conv' ? convItems : roleItems.concat(convItems));
    var list = merged.filter(function (w) {
      if (onlyEnabled && !w.enabled) return false;
      if (onlyConst && !(w.constant || w.auto_constant)) return false;
      if (!kw) return true;
      var autoSec = Array.isArray(w.auto_secondary_keys) ? w.auto_secondary_keys.join(' ') : '';
      return (w.name || '').toLowerCase().indexOf(kw) !== -1 ||
        (w.key || '').toLowerCase().indexOf(kw) !== -1 ||
        (w.secondary_keys || '').toLowerCase().indexOf(kw) !== -1 ||
        autoSec.toLowerCase().indexOf(kw) !== -1 ||
        (w.content || '').toLowerCase().indexOf(kw) !== -1;
    });

    if (els.acWorldCount) {
      var enabledCount = merged.filter(function (w) { return w.enabled; }).length;
      els.acWorldCount.textContent = (list.length !== merged.length ? (list.length + ' / ') : '') +
        merged.length + ' 条（' + enabledCount + ' 启用 · 卡 ' + roleItems.length + ' / 会话 ' + convItems.length + '）';
    }

    if (!list.length) {
      els.acWorldList.innerHTML = '<p style="font-size:12.5px;color:var(--ac-muted);padding:10px 0;">' +
        ((kw || onlyEnabled || onlyConst) ? '未找到匹配的世界书条目' : '还没有世界书条目，点击「添加」创建或绑定带世界书的角色卡。') + '</p>';
      return;
    }

    if (!state.wbExpandedIds) state.wbExpandedIds = {};
    var pageLimit = state.wbRenderLimit || 120;
    var slice = list.slice(0, pageLimit);
    var frag = document.createDocumentFragment();
    var addBadge = function (box, text, cls, title) {
      var tag = document.createElement('span');
      tag.className = 'ac-world-pos' + (cls ? (' ' + cls) : '');
      tag.textContent = text;
      if (title) tag.title = title;
      box.appendChild(tag);
    };

    slice.forEach(function (w, idx) {
      var isRole = w.source === 'role';
      var itemUid = (isRole ? 'r_' : 'c_') + (w.entry_uid || w.id || idx);
      var isExpanded = Boolean(state.wbExpandedIds[itemUid]);

      var item = document.createElement('div');
      item.className = 'ac-world-item' + (w.enabled ? '' : ' off') + ((w.constant || w.auto_constant) ? ' constant' : '') + (isExpanded ? ' is-expanded' : '');

      var head = document.createElement('div');
      head.className = 'ac-world-item-head';
      head.title = isExpanded ? '点击收起详情' : '点击展开完整内容';

      var chevron = document.createElement('span');
      chevron.className = 'ac-world-chevron';
      chevron.textContent = isExpanded ? '▾' : '▸';
      head.appendChild(chevron);

      var titleWrap = document.createElement('div');
      titleWrap.className = 'ac-world-title-wrap';
      var key = document.createElement('span');
      key.className = 'ac-world-key';
      key.textContent = (w.name ? (w.name + ' · ') : '') + (w.key || '（常驻）');
      titleWrap.appendChild(key);
      var prev = document.createElement('span');
      prev.className = 'ac-world-preview';
      prev.textContent = (w.content || '').replace(/\s+/g, ' ').slice(0, 120);
      titleWrap.appendChild(prev);
      head.appendChild(titleWrap);

      var headBtns = document.createElement('div');
      headBtns.className = 'ac-world-head-btns';
      var tog = document.createElement('button');
      tog.type = 'button';
      tog.className = 'ac-world-toggle';
      tog.textContent = w.enabled ? '停用' : '启用';
      tog.addEventListener('click', function (e) {
        e.stopPropagation();
        if (isRole) toggleRoleWorldEntry(w);
        else toggleWorldEntry(w);
      });
      headBtns.appendChild(tog);
      head.appendChild(headBtns);
      item.appendChild(head);

      var badges = document.createElement('div');
      badges.className = 'ac-world-badges';
      addBadge(badges, positionLabel(w.position));
      if (isRole) addBadge(badges, '角色卡', 'ac-world-role-badge');
      else addBadge(badges, '会话', '');
      if (w.use_regex) addBadge(badges, '正则', 'ac-world-regex-badge');
      if (w.constant) addBadge(badges, '常驻', 'ac-world-const');
      if (w.selective && w.secondary_keys) addBadge(badges, '二级键', 'ac-world-sel', '需同时命中：' + w.secondary_keys);
      if (w.auto_constant) addBadge(badges, '自动常驻', 'ac-world-auto', w.auto_reason || '自动识别为全局设定，始终注入');
      if (w.auto_secondary_keys && w.auto_secondary_keys.length) {
        addBadge(badges, '自动二级键 ' + w.auto_secondary_keys.length, 'ac-world-auto', '自动补充触发词：' + w.auto_secondary_keys.join('、'));
      }
      var prob = w.probability == null ? 100 : Number(w.probability);
      if (prob < 100 && w.use_probability !== 0) addBadge(badges, prob + '%', 'ac-world-prob');
      if (w.position === 'in_chat') addBadge(badges, '深度' + (w.depth == null ? 4 : w.depth), 'ac-world-depth');
      item.appendChild(badges);

      var detail = document.createElement('div');
      detail.className = 'ac-world-detail';
      detail.hidden = !isExpanded;

      var metaLines = [];
      metaLines.push('主键：' + (w.key || '（常驻 / 无触发词）'));
      if (w.secondary_keys) metaLines.push('二级键：' + w.secondary_keys);
      if (w.auto_secondary_keys && w.auto_secondary_keys.length) metaLines.push('自动二级键：' + w.auto_secondary_keys.join('、'));
      var extraInfo = ['位置：' + positionLabel(w.position)];
      if (w.position === 'in_chat') extraInfo.push('深度：' + (w.depth == null ? 4 : w.depth));
      if (w.scan_depth != null && w.scan_depth !== '') extraInfo.push('扫描深度：' + w.scan_depth);
      extraInfo.push('概率：' + prob + '%');
      metaLines.push(extraInfo.join(' · '));

      var metaBox = document.createElement('div');
      metaBox.className = 'ac-world-detail-meta';
      metaLines.forEach(function (line) {
        var row = document.createElement('div');
        row.textContent = line;
        metaBox.appendChild(row);
      });
      detail.appendChild(metaBox);

      var bodyBox = document.createElement('div');
      bodyBox.className = 'ac-world-detail-body';
      bodyBox.textContent = w.content || '（空正文）';
      detail.appendChild(bodyBox);

      var actRow = document.createElement('div');
      actRow.className = 'ac-world-detail-actions';
      var copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'ac-btn ac-btn-xs';
      copyBtn.textContent = '复制正文';
      copyBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (navigator.clipboard && w.content) {
          navigator.clipboard.writeText(w.content).then(function () {
            showToast('已复制世界书正文', 'success');
          }).catch(function () { showToast('复制失败', 'error'); });
        }
      });
      actRow.appendChild(copyBtn);

      if (isRole) {
        var cloneBtn = document.createElement('button');
        cloneBtn.type = 'button';
        cloneBtn.className = 'ac-btn ac-btn-xs ac-btn-primary';
        cloneBtn.textContent = '复制到会话编辑';
        cloneBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          openWorldEdit({
            key: w.key || '',
            name: w.name || '',
            content: w.content || '',
            position: w.position || 'before_char',
            depth: w.depth == null ? 4 : w.depth,
            secondary_keys: w.secondary_keys || '',
            selective: w.selective ? 1 : 0,
            constant: w.constant ? 1 : 0,
            probability: prob,
            use_regex: w.use_regex ? 1 : 0,
            scan_depth: w.scan_depth
          });
        });
        actRow.appendChild(cloneBtn);
      } else {
        var editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'ac-btn ac-btn-xs ac-btn-primary';
        editBtn.textContent = '编辑条目';
        editBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          openWorldEdit(w);
        });
        actRow.appendChild(editBtn);
      }
      detail.appendChild(actRow);
      item.appendChild(detail);

      head.addEventListener('click', function () {
        var next = !state.wbExpandedIds[itemUid];
        if (next) state.wbExpandedIds[itemUid] = true;
        else delete state.wbExpandedIds[itemUid];
        detail.hidden = !next;
        chevron.textContent = next ? '▾' : '▸';
        item.classList.toggle('is-expanded', next);
      });

      frag.appendChild(item);
    });
    if (list.length > pageLimit) {
      var moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'ac-btn ac-btn-sm ac-world-more-btn';
      moreBtn.textContent = '加载更多（剩余 ' + (list.length - pageLimit) + ' 条）';
      moreBtn.addEventListener('click', function () {
        state.wbRenderLimit = pageLimit + 180;
        renderWorldList();
      });
      frag.appendChild(moreBtn);
    }
    els.acWorldList.appendChild(frag);
  }

  function toggleRoleWorldEntry(w) {
    if (!state.currentConv || !w || !w.entry_uid) return;
    var nextEnabled = w.enabled ? 0 : 1;
    api('/ai-chat/api/world-book/role-override', {
      conversation_id: state.currentConv.id,
      role_id: w.role_id || state.currentConv.role_id,
      entry_uid: w.entry_uid,
      enabled: nextEnabled
    }).then(function () {
      w.enabled = nextEnabled;
      renderWorldList();
      showToast(nextEnabled ? '角色卡条目已在当前会话启用' : '角色卡条目已在当前会话停用', 'success');
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  // 构造世界书条目完整写入负载（保留所有字段，避免部分更新丢字段）
  function worldPayload(w, enabled) {
    return {
      conversation_id: state.currentConv.id,
      id: w.id,
      key: w.key || '',
      content: w.content || '',
      position: w.position || 'before_char',
      enabled: enabled,
      constant: w.constant ? 1 : 0,
      secondary_keys: w.secondary_keys || '',
      selective: w.selective ? 1 : 0,
      probability: w.probability == null ? 100 : w.probability,
      depth: w.depth == null ? 4 : w.depth
    };
  }

  // 快速启用/停用世界书条目（保留原字段）
  function toggleWorldEntry(w) {
    api('/ai-chat/api/world-book', {
      conversation_id: state.currentConv.id,
      id: w.id,
      key: w.key || '',
      content: w.content || '',
      position: w.position || 'before_char',
      enabled: w.enabled ? 0 : 1,
      constant: w.constant ? 1 : 0,
      secondary_keys: w.secondary_keys || '',
      selective: w.selective ? 1 : 0,
      probability: w.probability == null ? 100 : w.probability,
      depth: w.depth == null ? 4 : w.depth
    }).then(function () {
      w.enabled = w.enabled ? 0 : 1;
      renderWorldList();
      showToast(w.enabled ? '条目已启用' : '条目已停用', 'success');
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  function positionLabel(pos) {
    var map = { system_top: '系统前', global_note: '全局注释', before_char: '角色前', after_char: '角色后', user_top: '最新用户前', assistant_top: '最新AI前', in_chat: '按深度插入' };
    return map[pos] || pos;
  }

  // 从默认世界书模板导入到当前会话（已存在的 key 跳过）
  function importDefaultWorldBook() {
    if (!state.currentConv) { showToast('请先创建会话', 'error'); return; }
    api('/ai-chat/api/world-book/import-defaults', { conversation_id: state.currentConv.id }).then(function (json) {
      if (json && json.data && json.data.imported > 0) {
        selectConversation(state.currentConv.id);
        showToast('已从默认模板导入 ' + json.data.imported + ' 条', 'success');
      } else {
        showToast('默认模板中无新条目可导入（可能已全部存在）', 'info');
      }
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  // 世界书文件导入：SillyTavern lorebook JSON（entries 对象/数组）或 Markdown（按标题拆条目）
  function parseWorldJson(data) {
    var raw = [];
    if (Array.isArray(data)) raw = data;
    else if (data && typeof data === 'object') {
      if (Array.isArray(data.entries)) raw = data.entries;
      else if (data.entries && typeof data.entries === 'object') raw = Object.keys(data.entries).map(function (k) { return data.entries[k]; });
      else if (data.content) raw = [data];
    }
    // SillyTavern position 数值 → 本站位置（0=beforeCharDefs 前, 1=afterCharDefs 前, 2=@Depth, 3=before EM, 4=after EM, 5=before AN, 6=after AN）
    var posMap = { 0: 'before_char', 1: 'after_char', 2: 'in_chat', 3: 'system_top', 4: 'system_top', 5: 'user_top', 6: 'assistant_top' };
    var posStrMap = { beforeChar: 'before_char', afterChar: 'after_char', beforeEM: 'system_top', afterEM: 'system_top', beforeAN: 'user_top', afterAN: 'assistant_top', atDepth: 'in_chat' };
    var positions = ['system_top', 'before_char', 'after_char', 'user_top', 'assistant_top', 'in_chat'];
    function normKeys(v) {
      if (Array.isArray(v)) return v.map(function (k) { return String(k).trim(); }).filter(Boolean);
      return String(v || '').split(/[,，]/).map(function (k) { return k.trim(); }).filter(Boolean);
    }
    var out = [];
    raw.forEach(function (e, i) {
      if (!e || typeof e !== 'object') return;
      var key = normKeys(e.key || e.keys).join(',');
      if (!key && e.comment) key = String(e.comment).trim();
      if (!key && e.name) key = String(e.name).trim();
      var secondary = normKeys(e.key_secondary || e.secondary_keys).join(',');
      var content = String(e.content || '').trim();
      if (!content) return;
      var pos;
      if (positions.indexOf(e.position) !== -1) pos = e.position;
      else if (posStrMap[e.position]) pos = posStrMap[e.position];
      else if (e.injection_position === 2 || Number(e.position) === 2) pos = 'in_chat';
      else pos = posMap[Number(e.position)] || 'before_char';
      var selective = (e.selective === true || e.selective === 1) ? 1 : (secondary ? 1 : 0);
      var prob = e.probability == null ? 100 : parseInt(e.probability, 10);
      if (isNaN(prob)) prob = 100;
      var depth = e.depth != null ? parseInt(e.depth, 10) : (e.injection_depth != null ? parseInt(e.injection_depth, 10) : 4);
      if (isNaN(depth)) depth = 4;
      out.push({
        key: key,
        content: content,
        position: pos,
        enabled: (e.disable === true || e.enabled === false || e.enabled === 0) ? 0 : 1,
        constant: (e.constant === true || e.constant === 1) ? 1 : 0,
        secondary_keys: secondary,
        selective: selective,
        probability: prob,
        depth: depth,
        sort_order: parseInt(e.insertion_order, 10) || parseInt(e.order, 10) || parseInt(e.sort_order, 10) || i
      });
    });
    return out;
  }

  function parseWorldMarkdown(text, fileName) {
    var parts = String(text).split(/^#{1,3}[ \t]+(.+)$/m);
    var base = String(fileName || '').replace(/\.(md|markdown)$/i, '');
    var out = [];
    if (parts[0] && parts[0].trim()) out.push({ key: base, content: parts[0].trim() });
    for (var i = 1; i + 1 < parts.length; i += 2) {
      var body = (parts[i + 1] || '').trim();
      if (body) out.push({ key: parts[i].trim(), content: body });
    }
    if (!out.length && String(text).trim()) out.push({ key: base, content: String(text).trim() });
    return out;
  }

  function importWorldFile(file) {
    if (!file) return;
    if (!state.currentConv) { showToast('请先创建会话', 'error'); return; }
    var reader = new FileReader();
    reader.onload = function (e) {
      var text = String(e.target.result);
      var entries;
      if (/\.(md|markdown)$/i.test(file.name)) {
        entries = parseWorldMarkdown(text, file.name);
      } else {
        var data;
        try { data = JSON.parse(text); } catch (err) { showToast('JSON 解析失败：' + err.message, 'error'); return; }
        entries = parseWorldJson(data);
      }
      if (!entries.length) { showToast('未找到可导入的世界书条目', 'error'); return; }
      api('/ai-chat/api/world-book/import', { conversation_id: state.currentConv.id, entries: entries }, 60000).then(function (json) {
        if (json.success) {
          showToast('世界书已导入 ' + json.data.imported + ' 条' + (json.data.skipped ? '，跳过 ' + json.data.skipped + ' 条' : ''), 'success');
          return fetch('/ai-chat/api/world-book?conversation_id=' + state.currentConv.id, { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
            .then(function (r) { return r.json(); })
            .then(function (j) { if (j.success) { state.worldBook = j.data || []; renderWorldList(); } });
        }
        showToast(json.error || '导入失败', 'error');
      }).catch(function (err) { showToast(err.message || '导入失败', 'error'); });
    };
    reader.readAsText(file, 'UTF-8');
  }

  function openWorldEdit(w) {
    els.acWorldEditTitle.textContent = w ? '编辑条目' : '添加条目';
    if (els.acWorldName) els.acWorldName.value = w ? (w.name || '') : '';
    els.acWorldKey.value = w ? (w.key || '') : '';
    els.acWorldPos.value = w ? (w.position || 'before_char') : 'before_char';
    if (els.acWorldInjectRole) els.acWorldInjectRole.value = w ? (w.inject_role || '') : '';
    els.acWorldConstant.checked = Boolean(w && w.constant);
    els.acWorldContent.value = w ? (w.content || '') : '';
    if (els.acWorldSecondary) els.acWorldSecondary.value = w ? (w.secondary_keys || '') : '';
    if (els.acWorldSelective) els.acWorldSelective.checked = Boolean(w && w.selective);
    if (els.acWorldSelLogic) els.acWorldSelLogic.value = String((w && w.selective_logic != null) ? w.selective_logic : 0);
    if (els.acWorldGroup) els.acWorldGroup.value = w ? (w.inclusion_group || '') : '';
    if (els.acWorldGroupWeight) els.acWorldGroupWeight.value = (w && w.group_weight != null) ? w.group_weight : 100;
    if (els.acWorldGroupOverride) els.acWorldGroupOverride.checked = Boolean(w && w.group_override);
    if (els.acWorldMinAct) els.acWorldMinAct.value = (w && w.min_activations != null) ? w.min_activations : 0;
    if (els.acWorldCaseSens) els.acWorldCaseSens.checked = Boolean(w && w.case_sensitive);
    if (els.acWorldWholeWord) els.acWorldWholeWord.checked = Boolean(w && w.match_whole_words);
    if (els.acWorldPreventRec) els.acWorldPreventRec.checked = Boolean(w && w.prevent_recursion);
    if (els.acWorldDelayRec) els.acWorldDelayRec.checked = Boolean(w && w.delay_until_recursion);
    if (els.acWorldVectorized) els.acWorldVectorized.checked = Boolean(w && w.vectorized);
    if (els.acWorldUseRegex) els.acWorldUseRegex.checked = Boolean(w && w.use_regex);
    if (els.acWorldUseProb) els.acWorldUseProb.checked = !(w && w.use_probability === 0);
    if (els.acWorldScanDepth) els.acWorldScanDepth.value = (w && w.scan_depth != null) ? w.scan_depth : '';
    if (els.acWorldProbability) els.acWorldProbability.value = w && w.probability != null ? w.probability : 100;
    if (els.acWorldDepth) els.acWorldDepth.value = w && w.depth != null ? w.depth : 4;
    if (els.acWorldSticky) els.acWorldSticky.value = w && w.sticky != null ? w.sticky : 0;
    if (els.acWorldCooldown) els.acWorldCooldown.value = w && w.cooldown != null ? w.cooldown : 0;
    if (els.acWorldDelay) els.acWorldDelay.value = w && w.delay != null ? w.delay : 0;
    if (els.acWorldExcludeRec) els.acWorldExcludeRec.checked = Boolean(w && w.exclude_recursion);
    els.acWorldDelete.style.display = w ? 'inline-block' : 'none';
    els.acWorldEditModal.dataset.id = w ? w.id : '';
    renderWorldAutoHint(w);
    updateWorldAdvancedVisibility();
    showModal('acWorldEditModal');
  }

  // 自动识别提示：告诉用户这条会被自动常驻 / 自动补了哪些触发词（不改用户填写的字段）
  function renderWorldAutoHint(w) {
    var box = els.acWorldAutoHint;
    if (!box) return;
    if (!w) { box.hidden = true; box.textContent = ''; return; }
    var parts = [];
    if (w.auto_constant) parts.push('自动常驻：' + (w.auto_reason || '识别为全局设定') + '（始终注入，无需命中触发词）');
    if (w.auto_secondary_keys && w.auto_secondary_keys.length) {
      parts.push('自动补充触发词：' + w.auto_secondary_keys.join('、') + '（主键或这些词任一命中即注入；想固定触发词请自行填写二级键）');
    }
    if (!parts.length) { box.hidden = true; box.textContent = ''; return; }
    box.hidden = false;
    box.textContent = ' ' + parts.join('；');
  }

  // 依据「位置」联动显示深度输入。
  // 二级键不再随「选择性」禁用：未勾选选择性时它是补充触发词（OR），同样有效。
  function updateWorldAdvancedVisibility() {
    if (els.acWorldDepthWrap) {
      els.acWorldDepthWrap.style.display = (els.acWorldPos && els.acWorldPos.value === 'in_chat') ? '' : 'none';
    }
    if (els.acWorldSecondary) els.acWorldSecondary.disabled = false;
  }

  function saveWorldEntry() {
    var convId = state.currentConv.id;
    var id = parseInt(els.acWorldEditModal.dataset.id, 10) || 0;
    var payload = {
      conversation_id: convId,
      id: id,
      name: els.acWorldName ? els.acWorldName.value : '',
      key: els.acWorldKey.value,
      content: els.acWorldContent.value,
      position: els.acWorldPos.value,
      inject_role: els.acWorldInjectRole ? els.acWorldInjectRole.value : '',
      constant: els.acWorldConstant.checked ? 1 : 0,
      secondary_keys: els.acWorldSecondary ? els.acWorldSecondary.value : '',
      selective: els.acWorldSelective && els.acWorldSelective.checked ? 1 : 0,
      selective_logic: els.acWorldSelLogic ? (parseInt(els.acWorldSelLogic.value, 10) || 0) : 0,
      inclusion_group: els.acWorldGroup ? els.acWorldGroup.value : '',
      group_weight: els.acWorldGroupWeight ? (parseInt(els.acWorldGroupWeight.value, 10) || 100) : 100,
      group_override: els.acWorldGroupOverride && els.acWorldGroupOverride.checked ? 1 : 0,
      min_activations: els.acWorldMinAct ? (parseInt(els.acWorldMinAct.value, 10) || 0) : 0,
      case_sensitive: els.acWorldCaseSens && els.acWorldCaseSens.checked ? 1 : 0,
      match_whole_words: els.acWorldWholeWord && els.acWorldWholeWord.checked ? 1 : 0,
      prevent_recursion: els.acWorldPreventRec && els.acWorldPreventRec.checked ? 1 : 0,
      delay_until_recursion: els.acWorldDelayRec && els.acWorldDelayRec.checked ? 1 : 0,
      vectorized: els.acWorldVectorized && els.acWorldVectorized.checked ? 1 : 0,
      use_regex: els.acWorldUseRegex && els.acWorldUseRegex.checked ? 1 : 0,
      use_probability: (!els.acWorldUseProb || els.acWorldUseProb.checked) ? 1 : 0,
      scan_depth: (els.acWorldScanDepth && els.acWorldScanDepth.value !== '') ? parseInt(els.acWorldScanDepth.value, 10) : null,
      probability: els.acWorldProbability ? parseInt(els.acWorldProbability.value, 10) : 100,
      depth: els.acWorldDepth ? parseInt(els.acWorldDepth.value, 10) : 4,
      sticky: els.acWorldSticky ? (parseInt(els.acWorldSticky.value, 10) || 0) : 0,
      cooldown: els.acWorldCooldown ? (parseInt(els.acWorldCooldown.value, 10) || 0) : 0,
      delay: els.acWorldDelay ? (parseInt(els.acWorldDelay.value, 10) || 0) : 0,
      exclude_recursion: els.acWorldExcludeRec && els.acWorldExcludeRec.checked ? 1 : 0
    };
    if (isNaN(payload.probability)) payload.probability = 100;
    if (isNaN(payload.depth)) payload.depth = 4;
    api('/ai-chat/api/world-book', payload).then(function () {
      hideModal('acWorldEditModal');
      selectConversation(convId);
      showToast(id ? '条目已更新' : '条目已添加', 'success');
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  function deleteWorldEntry() {
    var id = parseInt(els.acWorldEditModal.dataset.id, 10);
    var convId = state.currentConv.id;
    if (!id || !window.confirm('确定删除该条目？')) return;
    api('/ai-chat/api/world-book/delete', { conversation_id: convId, id: id }).then(function () {
      hideModal('acWorldEditModal');
      selectConversation(convId);
      showToast('条目已删除', 'success');
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  // 批量启用/停用/删除世界书条目
  function batchWorldAction(action) {
    if (!state.currentConv) return;
    var convId = state.currentConv.id;

    if (action === 'deleteAll') {
      if (!window.confirm('确定清空所有世界书条目？此操作不可恢复')) return;
    }

    var promises = state.worldBook.map(function (w) {
      if (action === 'enableAll' && !w.enabled) {
        return api('/ai-chat/api/world-book', worldPayload(w, 1)).then(function () { w.enabled = 1; });
      } else if (action === 'disableAll' && w.enabled) {
        return api('/ai-chat/api/world-book', worldPayload(w, 0)).then(function () { w.enabled = 0; });
      } else if (action === 'deleteAll') {
        return api('/ai-chat/api/world-book/delete', { conversation_id: convId, id: w.id });
      }
      return Promise.resolve();
    });

    Promise.all(promises).then(function () {
      if (action === 'deleteAll') {
        state.worldBook = [];
      }
      renderWorldList();
      showToast(action === 'enableAll' ? '已全部启用' : action === 'disableAll' ? '已全部停用' : '已清空', 'success');
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  // 世界书搜索与快捷筛选
  if (els.acWorldSearch) {
    els.acWorldSearch.addEventListener('input', function () {
      state.wbRenderLimit = 120;
      renderWorldList();
    });
    els.acWorldSearch.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && els.acWorldSearch.value) {
        e.stopPropagation();
        els.acWorldSearch.value = '';
        state.wbRenderLimit = 120;
        renderWorldList();
      }
    });
  }
  var wbClearBtn = document.getElementById('acWorldSearchClear');
  if (wbClearBtn) {
    wbClearBtn.addEventListener('click', function () {
      if (els.acWorldSearch) els.acWorldSearch.value = '';
      state.wbRenderLimit = 120;
      renderWorldList();
      if (els.acWorldSearch) els.acWorldSearch.focus();
    });
  }
  var wbFilterEn = document.getElementById('acWorldFilterEnabled');
  if (wbFilterEn) {
    wbFilterEn.addEventListener('click', function () {
      state.wbOnlyEnabled = !state.wbOnlyEnabled;
      wbFilterEn.classList.toggle('active', state.wbOnlyEnabled);
      state.wbRenderLimit = 120;
      renderWorldList();
    });
  }
  var wbFilterCo = document.getElementById('acWorldFilterConst');
  if (wbFilterCo) {
    wbFilterCo.addEventListener('click', function () {
      state.wbOnlyConst = !state.wbOnlyConst;
      wbFilterCo.classList.toggle('active', state.wbOnlyConst);
      state.wbRenderLimit = 120;
      renderWorldList();
    });
  }
  // 世界书批量操作
  if (els.acWorldEnableAll) {
    els.acWorldEnableAll.addEventListener('click', function () { batchWorldAction('enableAll'); });
  }
  if (els.acWorldDisableAll) {
    els.acWorldDisableAll.addEventListener('click', function () { batchWorldAction('disableAll'); });
  }
  if (els.acWorldDeleteAll) {
    els.acWorldDeleteAll.addEventListener('click', function () { batchWorldAction('deleteAll'); });
  }

  // ============ 记忆 ============

  function openMemoryModal() {
    if (!state.currentConv) { showToast('请先创建会话', 'error'); return; }
    els.acMemoryEnabled.checked = state.currentConv.memory_enabled !== 0;
    els.acRagEnabled.checked = state.currentConv.rag_enabled !== 0;
    els.acMemoryMode.value = state.currentConv.memory_mode || 'summary';
    switchPanelTab('memory');
    showPanel();
  }

  function saveMemorySettings() {
    api('/ai-chat/api/memory/settings', {
      conversation_id: state.currentConv.id,
      memory_enabled: els.acMemoryEnabled.checked ? 1 : 0,
      memory_mode: els.acMemoryMode.value
    }).then(function () {
      state.currentConv.memory_enabled = els.acMemoryEnabled.checked ? 1 : 0;
      state.currentConv.memory_mode = els.acMemoryMode.value;
      // 知识库（RAG）开关独立保存
      return api('/ai-chat/api/conversations/rag', {
        conversation_id: state.currentConv.id,
        rag_enabled: els.acRagEnabled.checked ? 1 : 0
      });
    }).then(function () {
      state.currentConv.rag_enabled = els.acRagEnabled.checked ? 1 : 0;
      showToast('记忆与知识库设置已保存', 'success');
    }).catch(function (err) { showToast(err.message, 'error'); });
  }

  function refreshMemory() {
    api('/ai-chat/api/memory/refresh', { conversation_id: state.currentConv.id })
      .then(function () {
        showToast('记忆已更新', 'success');
        selectConversation(state.currentConv.id);
      })
      .catch(function (err) { showToast(err.message, 'error'); });
  }

  // ============ 记忆补录 ============

  var backfillTimer = null;
  var BACKFILL_PHASE_NAMES = { summaries: '逐轮总结', vectors: '向量坐标', groups: '二次压缩' };

  function backfillGet(url) {
    return fetch(url, { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then(function (r) { return r.json(); })
      .then(function (json) {
        if (!json.success) throw new Error(json.error || '请求失败');
        return json.data;
      });
  }

  function fmtEta(ms) {
    if (ms == null || isNaN(ms)) return '计算中…';
    if (ms < 1000) return '即将完成';
    var s = Math.round(ms / 1000);
    if (s < 60) return '约 ' + s + ' 秒';
    var m = Math.round(s / 60);
    if (m < 60) return '约 ' + m + ' 分钟';
    return '约 ' + Math.round(m / 60) + ' 小时';
  }

  function renderBackfillStatus(d) {
    if (!els.acBackfillStatus) return;
    var lines = [];
    lines.push('总轮次：<b>' + d.totalRounds + '</b>（空轮 ' + d.emptyRounds + ' 个跳过）· 模式：' + escapeHtml(d.mode || 'summary'));
    lines.push('逐轮总结：已完成 <b>' + d.summariesDone + '</b> · 失败 <b>' + (d.summariesFailed || 0) + '</b> · 待补 <b>' + d.summariesMissing + '</b>');
    var vecLine = '向量坐标：已完成 <b>' + d.vectorsDone + '</b> · 过期 <b>' + (d.vectorsStale || 0) + '</b> · 待补 <b>' + d.vectorsMissing + '</b>';
    lines.push(vecLine);
    lines.push('二次压缩：已完成 <b>' + d.groupsDone + '</b> / 预计 <b>' + d.groupsExpected + '</b> 组' + (d.rawChars ? (' · 压缩率 <b>' + (d.compressionRatio || 0) + '%</b>（' + d.rawChars + ' → ' + ((d.compressedChars || 0) + Math.max(0, d.rawChars - (d.compressedChars || 0) * 2)) + ' 字符参考）') : ''));
    lines.push('向量模型：' + (d.hasEmbeddings ? escapeHtml(d.embModel || '已配置') : '<span style="color:#e0a800;">未配置</span>'));
    if (Array.isArray(d.rounds) && d.rounds.length) {
      var failedRounds = d.rounds.filter(function (r) { return r.status === 'failed'; });
      if (failedRounds.length) {
        lines.push('失败轮次：' + failedRounds.slice(0, 8).map(function (r) {
          return '<button type="button" class="ac-btn ac-btn-sm ac-mem-retry-btn" data-retry-round="' + r.roundIndex + '" style="margin:2px 4px 2px 0;">重试第 ' + r.roundIndex + ' 轮</button>';
        }).join(''));
      }
    }
    els.acBackfillStatus.innerHTML = lines.join('<br>');
    els.acBackfillStatus.querySelectorAll('.ac-mem-retry-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!state.currentConv) return;
        var rnd = btn.getAttribute('data-retry-round');
        btn.disabled = true;
        api('/ai-chat/api/memory/round/' + encodeURIComponent(rnd) + '/retry', { conversation_id: state.currentConv.id })
          .then(function () {
            showToast('第 ' + rnd + ' 轮记忆重试成功', 'success');
            openMemoryBackfill();
          })
          .catch(function (err) { btn.disabled = false; showToast(err.message || '重试失败', 'error'); });
      });
    });

    // 向量模型未配置 / 更换后需重新补录的提示
    var warn = '';
    if (!d.hasEmbeddings) {
      warn = '增强（向量）补录需要先在后台配置向量模型，否则「向量坐标」阶段无法执行。';
    } else if (d.vectorsStale > 0) {
      warn = '检测到 ' + d.vectorsStale + ' 条向量坐标来自旧的向量模型，已过期。请重新补录「向量坐标」以使用当前模型 ' + escapeHtml(d.embModel || '') + '。';
    }
    if (els.acBackfillEmbWarn) {
      els.acBackfillEmbWarn.textContent = warn;
      els.acBackfillEmbWarn.style.display = warn ? 'block' : 'none';
    }
    // 未配置向量模型时禁用向量按钮
    if (els.acBackfillVectors) els.acBackfillVectors.disabled = !d.hasEmbeddings;
  }

  function setBackfillButtonsDisabled(disabled) {
    ['acBackfillSummaries', 'acBackfillVectors', 'acBackfillGroups', 'acBackfillAll'].forEach(function (id) {
      if (els[id]) els[id].disabled = disabled || (id === 'acBackfillVectors' && !state.backfillHasEmb);
    });
    if (els.acBackfillCancel) els.acBackfillCancel.style.display = disabled ? 'inline-block' : 'none';
  }

  function renderBackfillProgress(job) {
    if (!els.acBackfillProgress) return;
    if (!job || (!job.running && !job.finished)) {
      els.acBackfillProgress.style.display = 'none';
      return;
    }
    els.acBackfillProgress.style.display = 'block';
    var phaseName = BACKFILL_PHASE_NAMES[job.phase] || job.phase || '';
    var pct = job.total > 0 ? Math.round(job.done / job.total * 100) : 0;
    if (els.acBackfillBar) els.acBackfillBar.style.width = pct + '%';
    if (job.finished) {
      els.acBackfillPhase.textContent = job.error ? '补录失败' : '补录完成';
      els.acBackfillMeta.textContent = job.error ? job.error : '全部阶段已处理完毕。';
      if (els.acBackfillBar) els.acBackfillBar.style.width = '100%';
      return;
    }
    els.acBackfillPhase.textContent = (job.waiting ? '等待当前回复结束… ' : ' ') + phaseName;
    var meta = job.done + ' / ' + job.total + '（' + pct + '%）';
    if (!job.waiting) meta += ' · 预计剩余 ' + fmtEta(job.etaMs);
    els.acBackfillMeta.textContent = meta;
  }

  function stopBackfillPolling() {
    if (backfillTimer) { clearTimeout(backfillTimer); backfillTimer = null; }
  }

  function pollBackfillProgress() {
    if (!state.currentConv) { stopBackfillPolling(); return; }
    backfillGet('/ai-chat/api/memory/backfill/progress?conversation_id=' + state.currentConv.id)
      .then(function (job) {
        renderBackfillProgress(job);
        if (job && job.running) {
          backfillTimer = setTimeout(pollBackfillProgress, 1200);
        } else {
          stopBackfillPolling();
          setBackfillButtonsDisabled(false);
          // 补录结束后刷新状态统计
          loadBackfillStatus();
        }
      })
      .catch(function () { stopBackfillPolling(); setBackfillButtonsDisabled(false); });
  }

  function loadBackfillStatus() {
    if (!state.currentConv) return Promise.resolve();
    return backfillGet('/ai-chat/api/memory/status?conversation_id=' + state.currentConv.id)
      .then(function (d) {
        state.backfillHasEmb = !!d.hasEmbeddings;
        renderBackfillStatus(d);
      })
      .catch(function (err) {
        if (els.acBackfillStatus) els.acBackfillStatus.textContent = err.message;
      });
  }

  function openMemoryBackfill() {
    if (!state.currentConv) { showToast('请先创建会话', 'error'); return; }
    showModal('acMemoryBackfillModal');
    if (els.acBackfillStatus) els.acBackfillStatus.textContent = '加载中…';
    loadBackfillStatus();
    // 若已有任务在跑，立即恢复轮询
    backfillGet('/ai-chat/api/memory/backfill/progress?conversation_id=' + state.currentConv.id)
      .then(function (job) {
        if (job && job.running) {
          setBackfillButtonsDisabled(true);
          renderBackfillProgress(job);
          stopBackfillPolling();
          backfillTimer = setTimeout(pollBackfillProgress, 1200);
        } else {
          renderBackfillProgress(job);
        }
      })
      .catch(function () { /* ignore */ });
  }

  function startMemoryBackfill(phases) {
    if (!state.currentConv) return;
    setBackfillButtonsDisabled(true);
    api('/ai-chat/api/memory/backfill', { conversation_id: state.currentConv.id, phases: phases })
      .then(function () {
        showToast('补录已开始（后台进行，可关闭弹窗）', 'info');
        renderBackfillProgress({ running: true, phase: phases[0], done: 0, total: 0, waiting: false });
        els.acBackfillProgress.style.display = 'block';
        stopBackfillPolling();
        backfillTimer = setTimeout(pollBackfillProgress, 800);
      })
      .catch(function (err) {
        setBackfillButtonsDisabled(false);
        showToast(err.message, 'error');
      });
  }

  function cancelMemoryBackfill() {
    if (!state.currentConv) return;
    api('/ai-chat/api/memory/backfill/cancel', { conversation_id: state.currentConv.id })
      .then(function () { showToast('已请求取消补录', 'info'); })
      .catch(function (err) { showToast(err.message, 'error'); });
  }


  // ============ 对话压缩 ============

  function compressConversation() {
    if (!state.currentConv) { showToast('请先创建会话', 'error'); return; }
    var keepRecent = els.acCompressKeep ? parseInt(els.acCompressKeep.value, 10) || 10 : 10;
    if (!confirm('将压缩 ' + state.messages.length + ' 条消息中的旧消息，保留最近 ' + keepRecent + ' 条。确定继续？')) return;

    showToast('正在压缩对话…', 'info');
    api('/ai-chat/api/conversations/compress', {
      id: state.currentConv.id,
      keep_recent: keepRecent
    }, 60000).then(function (res) {
      if (res.success) {
        showToast('压缩完成：' + res.compressed + ' 条消息已摘要', 'success');
        selectConversation(state.currentConv.id);
      } else {
        showToast(res.error || '压缩失败', 'error');
      }
    }).catch(function (err) {
      showToast(err.message || '压缩失败', 'error');
    });
  }

  // 自动压缩检查（消息过多时提示）
  function checkAutoCompress() {
    if (!els.acAutoCompress || !els.acAutoCompress.checked) return;
    if (!state.currentConv || !state.messages) return;
    var threshold = els.acCompressKeep ? (parseInt(els.acCompressKeep.value, 10) || 10) * 3 : 30;
    if (state.messages.length > threshold) {
      showToast('对话较长（' + state.messages.length + '条），建议点击 压缩历史消息', 'info', 5000);
    }
  }

  // ============ 场景图片生成 ============

  function generateSceneImage() {
    if (!canGenerateImage) { showToast('无 AI 生图权限，请先申请 imagegen.use 权限', 'error'); return; }
    if (!state.currentConv) { showToast('请先创建会话', 'error'); return; }
    if (state.streaming) { showToast('请等待当前消息生成完成', 'error'); return; }

    var conversationId = state.currentConv.id;
    showToast('正在根据对话场景生成图片描述…', 'info');

    // 添加一个占位消息
    var placeholder = {
      id: 'img_' + Date.now(),
      role: 'system',
      content: '正在生成场景图片…',
      status: 'generating',
      isImage: true
    };
    state.messages.push(placeholder);
    appendMessageEl(placeholder, true);
    scrollToBottom(true);

    api('/ai-chat/api/image/generate', {
      conversation_id: conversationId
    }, 120000).then(function (res) {
      if (res.success && res.data && res.data.taskId) {
        // 开始轮询任务状态
        pollImageTask(res.data.taskId, placeholder, res.data.prompt, conversationId);
      } else {
        // 移除占位消息
        var idx = state.messages.indexOf(placeholder);
        if (idx >= 0) state.messages.splice(idx, 1);
        renderMessages();
        showToast(res.error || '图片生成失败', 'error');
      }
    }).catch(function (err) {
      // 移除占位消息
      var idx = state.messages.indexOf(placeholder);
      if (idx >= 0) state.messages.splice(idx, 1);
      renderMessages();
      showToast(err.message || '图片生成失败', 'error');
    });
  }

  // 轮询图片生成任务状态
  function pollImageTask(taskId, placeholder, prompt, conversationId) {
    var pollCount = 0;
    var maxPolls = 360; // ComfyUI 工作流可能需要约 10 分钟，最多轮询约 12 分钟
    var pollInterval = 2000; // 每 2 秒轮询一次

    function poll() {
      pollCount++;
      fetch('/ai-chat/api/image/status?task=' + encodeURIComponent(taskId), {
        headers: { 'X-Requested-With': 'XMLHttpRequest' }
      })
        .then(function (r) { return r.json(); })
        .then(function (res) {
          if (!res.success) {
            if (pollCount >= maxPolls) {
              updateImagePlaceholder(placeholder, null, '图片生成超时');
              return;
            }
            setTimeout(poll, pollInterval);
            return;
          }

          var task = res.data;
          if (task.status === 'running' || task.status === 'pending') {
            // 继续轮询
            if (pollCount >= maxPolls) {
              updateImagePlaceholder(placeholder, null, '图片生成超时');
              return;
            }
            setTimeout(poll, pollInterval);
          } else if (task.status === 'success') {
            // 生成成功：images 为 [{ path, url }] 对象数组
            var first = task.result && task.result.images && task.result.images[0];
            var imageUrl = first ? (first.url || first.path) : null;
            updateImagePlaceholder(placeholder, imageUrl, prompt);
            showToast('场景图片已生成', 'success');
            // 持久化图片消息到会话
            if (imageUrl && conversationId) {
              var oldId = placeholder.id;
              api('/ai-chat/api/image/save', {
                conversation_id: conversationId,
                task_id: taskId,
                image_url: imageUrl,
                prompt: prompt || ''
              }, 15000).then(function (saveRes) {
                if (saveRes.success && saveRes.data && saveRes.data.id) {
                  placeholder.id = saveRes.data.id;
                  var msgEl = document.querySelector('.ac-msg[data-id="' + oldId + '"]');
                  if (msgEl) msgEl.setAttribute('data-id', saveRes.data.id);
                }
              }).catch(function () { /* 保存失败不影响展示 */ });
            }
          } else if (task.status === 'failed' || task.status === 'cancelled') {
            updateImagePlaceholder(placeholder, null, task.message || (task.result && task.result.error) || '图片生成失败');
          }
        })
        .catch(function (err) {
          if (pollCount < maxPolls) {
            setTimeout(poll, pollInterval);
          } else {
            updateImagePlaceholder(placeholder, null, '轮询失败：' + err.message);
          }
        });
    }

    poll();
  }

  // 更新图片占位消息
  function updateImagePlaceholder(placeholder, imageUrl, promptOrError) {
    var idx = state.messages.indexOf(placeholder);
    if (idx < 0) return;

    if (imageUrl) {
      placeholder.status = 'done';
      placeholder.imageUrl = imageUrl;
      placeholder.imagePrompt = promptOrError;
      placeholder.content = ' ' + (promptOrError || '场景图片');
    } else {
      placeholder.status = 'error';
      placeholder.content = ' ' + (promptOrError || '图片生成失败');
      placeholder.isImage = false;
    }

    // 重新渲染该消息
    var el = document.querySelector('.ac-msg[data-id="' + placeholder.id + '"]');
    if (el) {
      var content = el.querySelector('.ac-msg-content');
      if (content) {
        content.innerHTML = '';
        if (imageUrl) {
          var img = document.createElement('img');
          img.src = imageUrl;
          img.alt = promptOrError || '生成的图片';
          img.style.cssText = 'max-width:100%;border-radius:8px;cursor:pointer;';
          img.onclick = function () { window.open(imageUrl, '_blank'); };
          content.appendChild(img);
          if (promptOrError) {
            var caption = document.createElement('div');
            caption.style.cssText = 'font-size:12px;color:var(--text-muted);margin-top:6px;';
            caption.textContent = ' ' + promptOrError;
            content.appendChild(caption);
          }
        } else {
          content.textContent = placeholder.content;
          content.classList.add('error');
        }
      }
    }
    scrollToBottom(true);
  }

  // ============ 分支 ============

  function openBranchModal() {
    if (!state.currentConv) { showToast('请先创建会话', 'error'); return; }
    renderBranchList();
    var modalList = document.getElementById('acBranchList');
    if (modalList && window.AiChatHtmlCard && typeof AiChatHtmlCard.renderBranchTreeModal === 'function') {
      AiChatHtmlCard.renderBranchTreeModal(modalList, {
        currentBranchId: state.currentConv.current_branch_id || 0,
        branches: state.branches || [],
        mainBranchMsgCount: state.mainBranchMsgCount || 0,
        mainBranchWordCount: state.mainBranchWordCount || 0
      }, {
        onSwitch: function (bid) {
          hideModal('acBranchModal');
          switchBranch(bid);
        },
        onRename: function (node) {
          var nextName = window.prompt('输入新的分支名称：', node.name || '');
          if (!nextName || !nextName.trim()) return;
          api('/ai-chat/api/branches/rename', { conversation_id: state.currentConv.id, branch_id: node.id, name: nextName.trim() })
            .then(function () {
              node.name = nextName.trim();
              openBranchModal();
            })
            .catch(function (err) { showToast(err.message || '改名失败', 'error'); });
        },
        onDelete: function (node) {
          if (!window.confirm('删除分支「' + (node.name || node.id) + '」及其消息？')) return;
          api('/ai-chat/api/branches/delete', { conversation_id: state.currentConv.id, branch_id: node.id })
            .then(function () { hideModal('acBranchModal'); selectConversation(state.currentConv.id); })
            .catch(function (err) { showToast(err.message || '删除失败', 'error'); });
        }
      });
      showModal('acBranchModal');
      return;
    }
    switchPanelTab('character');
    showPanel();
  }

  function renderBranchList() {
    els.acBranchList.innerHTML = '';
    var main = document.createElement('div');
    main.className = 'ac-branch-item' + ((state.currentConv.current_branch_id || 0) === 0 ? ' active' : '');
    main.innerHTML = '<span class="ac-branch-name">主分支</span>';
    main.addEventListener('click', function () {
      switchBranch(0);
    });
    els.acBranchList.appendChild(main);
    state.branches.forEach(function (b) {
      var item = document.createElement('div');
      item.className = 'ac-branch-item' + (state.currentConv.current_branch_id === b.id ? ' active' : '');
      var name = document.createElement('span');
      name.className = 'ac-branch-name';
      name.textContent = b.name + '（#' + b.id + '）';
      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'ac-branch-del';
      del.textContent = '✕';
      del.title = '删除分支';
      del.addEventListener('click', function (e) {
        e.stopPropagation();
        if (!window.confirm('删除该分支及其消息？')) return;
        api('/ai-chat/api/branches/delete', { conversation_id: state.currentConv.id, branch_id: b.id })
          .then(function () { selectConversation(state.currentConv.id); })
          .catch(function (err) { showToast(err.message, 'error'); });
      });
      item.appendChild(name);
      item.appendChild(del);
      item.addEventListener('click', function () { switchBranch(b.id); });
      els.acBranchList.appendChild(item);
    });
  }

  function switchBranch(branchId) {
    api('/ai-chat/api/branches/switch', { conversation_id: state.currentConv.id, branch_id: branchId })
      .then(function () {
        state.currentConv.current_branch_id = branchId;
        hideModal('acBranchModal');
        selectConversation(state.currentConv.id);
      })
      .catch(function (err) { showToast(err.message, 'error'); });
  }

  // ============ 弹窗通用 ============

  function showModal(id) {
    var m = document.getElementById(id);
    if (m) m.hidden = false;
  }

  function hideModal(id) {
    var m = document.getElementById(id);
    if (m) m.hidden = true;
  }

  function closeAllModals() {
    ['acRoleModal', 'acRoleCreateModal', 'acRoleUrlModal', 'acWorldEditModal', 'acBranchModal',
      'acShareModal', 'acPromptModal', 'acModelModal', 'acMyModelsModal', 'acPinnedModal', 'acTokenModal', 'acPersonaModal', 'acImageGenConfigModal',
      'acTemplateModal', 'acPresetSaveModal', 'acContextModal', 'acRegexModal', 'acHelpModal']
      .forEach(hideModal);
  }

  // ============ 事件绑定 ============

  els.acNewChat.addEventListener('click', function () {
    if (state.streaming) return;
    api('/ai-chat/api/conversations', { title: '新对话' }).then(function (json) {
      var conv = json.data;
      state.conversations.unshift(conv);
      state.currentConv = conv;
      state.messages = [];
      renderConversations();
      els.acConvTitle.textContent = '新对话';
      renderMessages();
      updateRoleLabel();
      updateModelLabel();
      els.acInput.focus();
    }).catch(function (err) { showToast(err.message, 'error'); });
  });

  els.acNewGroup.addEventListener('click', function () {
    if (state.streaming) return;
    openGroupModal(null);
  });
  els.acGroupEdit.addEventListener('click', function () {
    if (state.currentConv && state.currentConv.is_group) openGroupModal(state.currentConv);
  });
  els.acGroupSave.addEventListener('click', saveGroup);

  els.acConvSearch.addEventListener('input', function () {
    // 浏览器自动填充用户名时也会触发 input 事件，但输入框不会获得焦点；此时清空，避免列表被过滤为空
    if (els.acConvSearch.value && document.activeElement !== els.acConvSearch) {
      els.acConvSearch.value = '';
    }
    state.convSearch = els.acConvSearch.value;
    renderConversations();
  });

  // 浏览器可能把用户名自动填充进搜索框（页面存在 password 输入），导致列表被过滤为空；加载后清空非用户输入的值
  window.addEventListener('load', function () {
    setTimeout(function () {
      if (els.acConvSearch && els.acConvSearch.value && document.activeElement !== els.acConvSearch) {
        els.acConvSearch.value = '';
        state.convSearch = '';
        renderConversations();
      }
    }, 300);
  });

  els.acSend.addEventListener('click', send);
  els.acStop.addEventListener('click', stopStream);
  els.acInput.addEventListener('keydown', function (e) {
    if (window.AiChatEnhance && AiChatEnhance.handleSlashKeydown(e)) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  });

  // 输入框自适应高度 + token 估算
  function autoResizeInput() {
    els.acInput.style.height = 'auto';
    els.acInput.style.height = Math.min(els.acInput.scrollHeight, 190) + 'px';
    updateTokenEstimate();
  }
  function updateTokenEstimate() {
    if (!els.acInputTokens) return;
    var text = els.acInput.value || '';
    var attachState = window.AiChatEnhance ? AiChatEnhance.getPendingAttachments() : { items: [] };
    var attItems = (attachState && attachState.items) || [];
    var attTokens = attItems.reduce(function (sum, a) {
      if (!a) return sum;
      if (a.type === 'image') return sum + 256;
      return sum + estimateTokens(a.text || '');
    }, 0);
    if (!text.trim() && attTokens === 0) { els.acInputTokens.textContent = ''; return; }
    var tokens = estimateTokens(text) + attTokens;
    els.acInputTokens.textContent = '≈ ' + formatCompactTokens(tokens) + ' tok';
    els.acInputTokens.title = attTokens > 0 ? ('正文 ' + estimateTokens(text) + ' + 附件约 ' + attTokens + ' tokens') : ('约 ' + tokens + ' tokens');
    els.acInputTokens.classList.remove('warn', 'over');
    if (tokens > 4000) els.acInputTokens.classList.add('over');
    else if (tokens > 2000) els.acInputTokens.classList.add('warn');
  }
  // 粗略 token 估算（与服务端同算法：CJK ≈ 1 token/字，其他 ≈ 4 字符/token）
  function estimateTokens(text) {
    if (!text) return 0;
    var str = String(text);
    var cjk = (str.match(/[一-鿿぀-ヿ가-힯]/g) || []).length;
    return Math.ceil(cjk + (str.length - cjk) / 4);
  }
  els.acInput.addEventListener('input', autoResizeInput);

  els.acRoleBtn.addEventListener('click', function () {
    if (state.currentConv && state.currentConv.is_group) openGroupModal(state.currentConv);
    else openRoleModal();
  });
  els.acModelBtn.addEventListener('click', openModelModal);
  els.acRoleCreate.addEventListener('click', function () { showModal('acRoleCreateModal'); });
  els.acRoleSave.addEventListener('click', createRole);

  els.acWorldAdd.addEventListener('click', function () { openWorldEdit(null); });
  els.acWorldImport.addEventListener('click', importDefaultWorldBook);
  if (els.acWorldFileImport) {
    els.acWorldFileImport.addEventListener('click', function () { if (els.acWorldFileInput) els.acWorldFileInput.click(); });
  }
  if (els.acWorldFileInput) {
    els.acWorldFileInput.addEventListener('change', function () {
      var f = els.acWorldFileInput.files && els.acWorldFileInput.files[0];
      els.acWorldFileInput.value = '';
      importWorldFile(f);
    });
  }
  els.acWorldSave.addEventListener('click', saveWorldEntry);
  els.acWorldDelete.addEventListener('click', deleteWorldEntry);
  if (els.acWorldPos) els.acWorldPos.addEventListener('change', updateWorldAdvancedVisibility);
  if (els.acWorldSelective) els.acWorldSelective.addEventListener('change', updateWorldAdvancedVisibility);

  els.acMemorySave.addEventListener('click', saveMemorySettings);
  els.acMemoryRefresh.addEventListener('click', refreshMemory);

  // 记忆补录
  if (els.acMemoryBackfill) els.acMemoryBackfill.addEventListener('click', openMemoryBackfill);
  if (els.acBackfillSummaries) els.acBackfillSummaries.addEventListener('click', function () { startMemoryBackfill(['summaries']); });
  if (els.acBackfillVectors) els.acBackfillVectors.addEventListener('click', function () { startMemoryBackfill(['vectors']); });
  if (els.acBackfillGroups) els.acBackfillGroups.addEventListener('click', function () { startMemoryBackfill(['groups']); });
  if (els.acBackfillAll) els.acBackfillAll.addEventListener('click', function () {
    var phases = ['summaries', 'groups'];
    if (state.backfillHasEmb) phases.splice(1, 0, 'vectors');
    startMemoryBackfill(phases);
  });
  if (els.acBackfillCancel) els.acBackfillCancel.addEventListener('click', cancelMemoryBackfill);

  // 对话压缩
  if (els.acCompressKeep) {
    els.acCompressKeep.addEventListener('input', function () {
      if (els.acCompressKeepVal) els.acCompressKeepVal.textContent = this.value;
      try { localStorage.setItem('ac_compress_keep', this.value); } catch (e) { /* ignore */ }
    });
    // 恢复设置
    try {
      var savedKeep = localStorage.getItem('ac_compress_keep');
      if (savedKeep) {
        els.acCompressKeep.value = savedKeep;
        if (els.acCompressKeepVal) els.acCompressKeepVal.textContent = savedKeep;
      }
      var autoCompress = localStorage.getItem('ac_auto_compress') === '1';
      if (els.acAutoCompress) els.acAutoCompress.checked = autoCompress;
    } catch (e) { /* ignore */ }
  }
  if (els.acAutoCompress) {
    els.acAutoCompress.addEventListener('change', function () {
      try { localStorage.setItem('ac_auto_compress', this.checked ? '1' : '0'); } catch (e) { /* ignore */ }
    });
  }
  if (els.acCompressNow) {
    els.acCompressNow.addEventListener('click', compressConversation);
  }

  // 弹窗关闭（点击 × / 遮罩）
  document.querySelectorAll('[data-ac-close]').forEach(function (btn) {
    btn.addEventListener('click', function () { hideModal(btn.getAttribute('data-ac-close')); });
  });
  document.querySelectorAll('.ac-modal-overlay').forEach(function (ov) {
    ov.addEventListener('click', function (e) {
      if (e.target === ov) ov.hidden = true;
    });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      closeAllModals();
      hideModal('acMsgMenu');
    }
  });

  // 侧边栏折叠（桌面）与抽屉（移动端）
  function closeMobileSidebar() {
    if (els.acSidebar) els.acSidebar.classList.remove('open');
    if (els.acSidebarBackdrop) els.acSidebarBackdrop.hidden = true;
  }
  function setSidebarCollapsed(collapsed) {
    if (!els.acApp) return;
    els.acApp.classList.toggle('sidebar-collapsed', !!collapsed);
    try { localStorage.setItem('ac_sidebar_collapsed', collapsed ? '1' : '0'); } catch (e) { /* ignore */ }
  }
  function toggleSidebar() {
    if (window.innerWidth <= 820) {
      var open = els.acSidebar.classList.toggle('open');
      if (els.acSidebarBackdrop) els.acSidebarBackdrop.hidden = !open;
    } else {
      setSidebarCollapsed(!els.acApp.classList.contains('sidebar-collapsed'));
    }
  }
  try {
    if (window.innerWidth > 820 && localStorage.getItem('ac_sidebar_collapsed') === '1') {
      els.acApp.classList.add('sidebar-collapsed');
    }
  } catch (e) { /* ignore */ }

  if (els.acMenuBtn) els.acMenuBtn.addEventListener('click', toggleSidebar);
  if (els.acSidebarCollapse) els.acSidebarCollapse.addEventListener('click', toggleSidebar);
  if (els.acSidebarExpand) els.acSidebarExpand.addEventListener('click', function () { setSidebarCollapsed(false); });
  if (els.acSidebarBackdrop) els.acSidebarBackdrop.addEventListener('click', closeMobileSidebar);
  if (els.acConvTitle) els.acConvTitle.addEventListener('click', startTopbarTitleRename);
  if (els.acConvTokens) els.acConvTokens.addEventListener('click', openTokenModal);
  if (els.acTokenModeBtn) {
    els.acTokenModeBtn.addEventListener('click', function () {
      var order = ['economy', 'balanced', 'full'];
      var idx = order.indexOf(state.tokenMode || 'balanced');
      setTokenMode(order[(idx + 1) % order.length]);
    });
  }
  document.querySelectorAll('[data-token-mode]').forEach(function (btn) {
    btn.addEventListener('click', function () { setTokenMode(btn.getAttribute('data-token-mode')); });
  });
  document.querySelectorAll('[data-ctx-preset]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var pKey = btn.getAttribute('data-ctx-preset');
      if (!state.currentConv) return;
      api('/ai-chat/api/conversations/' + state.currentConv.id + '/context-profile', { preset_key: pKey }).then(function (json) {
        if (json.success && json.data && json.data.resolved) {
          state.contextProfile = json.data.resolved;
          state.contextSize = json.data.resolved.contextSize;
          refreshTokenModal();
          showToast('已切换上下文预设：' + json.data.resolved.presetName, 'success');
        }
      }).catch(function (err) { showToast(err.message, 'error'); });
    });
  });
  if (els.acTmSaveProfileBtn) {
    els.acTmSaveProfileBtn.addEventListener('click', function () {
      if (!state.currentConv) { showToast('请先选择会话', 'error'); return; }
      var ov = {};
      if (els.acTmReasoningEffort) ov.reasoning_effort = els.acTmReasoningEffort.value || '';
      var cap = els.acTmCtxCap ? (parseInt(els.acTmCtxCap.value, 10) || 0) : 0;
      if (cap > 0) { ov.budget_mode = 'fixed'; ov.context_window = cap; }
      var wbPct = els.acTmWbPct ? (parseInt(els.acTmWbPct.value, 10) || 0) : 0;
      if (wbPct > 0) ov.world_budget_percent = wbPct;
      api('/ai-chat/api/conversations/' + state.currentConv.id + '/context-profile', { context_override: ov }).then(function (json) {
        if (json.success && json.data && json.data.resolved) {
          state.contextProfile = json.data.resolved;
          state.contextSize = json.data.resolved.contextSize;
          refreshTokenModal();
          showToast('上下文覆盖策略已保存（有效上限 ' + formatCompactTokens(json.data.resolved.contextSize) + '）', 'success');
        }
      }).catch(function (err) { showToast(err.message, 'error'); });
    });
  }
  if (els.acTmAuditBtn && els.acTmAuditBox) {
    els.acTmAuditBtn.addEventListener('click', function () {
      if (!els.acTmAuditBox.hidden) { els.acTmAuditBox.hidden = true; return; }
      els.acTmAuditBox.hidden = false;
      els.acTmAuditBox.textContent = '加载中…';
      fetch('/ai-chat/api/usage/audit?days=30', { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
        .then(function (r) { return r.json(); })
        .then(function (json) {
          if (!json.success || !json.data) { els.acTmAuditBox.textContent = '暂无审计数据'; return; }
          var s = json.data.summary || {};
          var rows = (json.data.byModel || []).slice(0, 6).map(function (m) {
            return '<div>' + escapeHtml(m.model || '默认') + ' · ' + m.requests + '次 · ' + formatCompactTokens((m.prompt_tokens || 0) + (m.completion_tokens || 0)) + ' tok</div>';
          }).join('');
          els.acTmAuditBox.innerHTML = '<div><strong>请求 ' + (s.requests || 0) + ' 次 · 世界书占比 ' + (s.wb_ratio || 0) + '% · 缓存命中 ' + (s.cache_hit_rate || 0) + '%</strong></div>' + (rows || '<div style="opacity:.7;">暂无记录</div>');
        }).catch(function (e) { els.acTmAuditBox.textContent = e.message || '加载失败'; });
    });
  }
  if (els.acWorldSourceTabs) {
    els.acWorldSourceTabs.querySelectorAll('[data-wb-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.wbTab = btn.getAttribute('data-wb-tab') || 'all';
        state.wbRenderLimit = 120;
        els.acWorldSourceTabs.querySelectorAll('[data-wb-tab]').forEach(function (b) { b.classList.toggle('active', b === btn); });
        renderWorldList();
      });
    });
  }
  if (els.acRoleViewToggle && els.acRoleList) {
    els.acRoleViewToggle.addEventListener('click', function () {
      var isDeck = els.acRoleList.classList.toggle('is-deck-mode');
      els.acRoleViewToggle.textContent = isDeck ? '⊞ 网格视图' : '🃏 展台视图';
    });
  }
  if (els.acTmCompressBtn) {
    els.acTmCompressBtn.addEventListener('click', function () {
      hideModal('acTokenModal');
      compressConversation();
    });
  }
  if (els.acTmPreviewBtn) {
    els.acTmPreviewBtn.addEventListener('click', function () {
      hideModal('acTokenModal');
      if (els.acContextPreview) els.acContextPreview.click();
    });
  }

  document.addEventListener('click', function (e) {
    if (window.innerWidth <= 820 && els.acSidebar.classList.contains('open') &&
        !els.acSidebar.contains(e.target) && e.target !== els.acMenuBtn && !(els.acMenuBtn && els.acMenuBtn.contains(e.target))) {
      closeMobileSidebar();
    }
  });

  // ============ 我的 API 模型配置弹窗 ============
  if (els.acModelsToggle) {
    els.acModelsToggle.addEventListener('click', function () {
      showModal('acMyModelsModal');
    });
  }
  if (els.acOpenMyModelsFromPicker) {
    els.acOpenMyModelsFromPicker.addEventListener('click', function () {
      hideModal('acModelModal');
      showModal('acMyModelsModal');
    });
  }
  if (els.acAppearanceBtn) {
    els.acAppearanceBtn.addEventListener('click', function () {
      if (window.AiAppearance && typeof AiAppearance.open === 'function') AiAppearance.open();
      else if (window.ACAppearance && typeof window.ACAppearance.openPanel === 'function') window.ACAppearance.openPanel();
    });
  }
  if (els.acCmdOpenBtn) {
    els.acCmdOpenBtn.addEventListener('click', function () {
      if (window.AiChatEnhance) AiChatEnhance.openCmdPalette();
    });
  }
  if (els.acInChatSearchBtn) {
    els.acInChatSearchBtn.addEventListener('click', function () {
      if (window.AiChatEnhance) AiChatEnhance.toggleInChatSearch();
    });
  }
  if (els.acPinnedBtn) {
    els.acPinnedBtn.addEventListener('click', function () {
      if (window.AiChatEnhance) AiChatEnhance.openPinnedModal(state.messages);
    });
  }

  // 底部更多工具弹层
  if (els.acMoreToolsBtn && els.acMorePopover) {
    els.acMoreToolsBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      els.acMorePopover.hidden = !els.acMorePopover.hidden;
    });
    els.acMorePopover.addEventListener('click', function (e) {
      if (e.target.closest('button')) els.acMorePopover.hidden = true;
    });
    document.addEventListener('click', function (e) {
      if (!els.acMorePopover.hidden && !els.acMorePopover.contains(e.target) && e.target !== els.acMoreToolsBtn && !els.acMoreToolsBtn.contains(e.target)) {
        els.acMorePopover.hidden = true;
      }
    });
  }

  // 回到底部悬浮按钮
  if (els.acMessages && els.acScrollBottom) {
    els.acMessages.addEventListener('scroll', function () {
      var dist = els.acMessages.scrollHeight - els.acMessages.scrollTop - els.acMessages.clientHeight;
      els.acScrollBottom.hidden = dist <= 120;
    });
    els.acScrollBottom.addEventListener('click', function () {
      els.acMessages.scrollTo({ top: els.acMessages.scrollHeight, behavior: 'smooth' });
    });
  }

  // 欢迎页快捷提示词卡片
  if (els.acStarterGrid) {
    els.acStarterGrid.querySelectorAll('.ac-starter-card').forEach(function (card) {
      card.addEventListener('click', function () {
        var prompt = card.getAttribute('data-prompt') || '';
        if (!prompt || !els.acInput) return;
        els.acInput.value = prompt;
        autoResizeInput();
        send();
      });
    });
  }

  els.acModelAddBtn.addEventListener('click', function () {
    els.acModelAddRow.hidden = false;
    els.acModelAddBtn.style.display = 'none';
    els.acmProvider.focus();
  });
  els.acmCancel.addEventListener('click', resetAddModelForm);
  els.acmProvider.addEventListener('change', applyProviderPreset);

  // 添加模型：填写端点 + Key 后自动获取可用模型
  els.acmFetch.addEventListener('click', function () {
    var endpoint = els.acmEndpoint.value.trim();
    var apiKey = els.acmApiKey.value.trim();
    if (!endpoint && !apiKey) { showToast('请先填写 API 端点与 API Key', 'error'); return; }
    els.acmFetch.disabled = true;
    els.acmFetch.textContent = '获取中…';
    fetchModelsApi({ api_endpoint: endpoint, api_key: apiKey })
      .then(function (json) {
        var list = json.data || [];
        els.acmFetchList.innerHTML = '';
        list.forEach(function (md) {
          var opt = document.createElement('option');
          opt.value = md.id;
          opt.textContent = md.id + (md.owned_by ? '（' + md.owned_by + '）' : '');
          els.acmFetchList.appendChild(opt);
        });
        els.acmFetchTip.textContent = '共 ' + list.length + ' 个模型';
        els.acmFetchWrap.hidden = false;
      })
      .catch(function (err) { showToast(err.message, 'error'); })
      .then(function () {
        els.acmFetch.disabled = false;
        els.acmFetch.textContent = '⟳ 获取模型';
      });
  });
  els.acmFetchUse.addEventListener('click', function () {
    var v = els.acmFetchList.value;
    if (v) {
      els.acmKey.value = v;
      els.acmKey.focus();
      showToast('已选用模型：' + v, 'success');
    }
    els.acmFetchWrap.hidden = true;
  });

  els.acmSave.addEventListener('click', function () {
    var providerKey = els.acmProvider.value;
    var modelKey = els.acmKey.value.trim();
    var endpoint = els.acmEndpoint.value.trim();
    var apiKey = els.acmApiKey.value.trim();
    if (!modelKey) { showToast('请填写模型标识', 'error'); return; }
    var preset = state.providers.filter(function (x) { return x.provider_key === providerKey; })[0];
    var name = preset ? preset.name : (modelKey.split('/').pop() || modelKey);
    var acmCtx = document.getElementById('acmContextWindow');
    var acmOut = document.getElementById('acmMaxOutput');
    var acmEff = document.getElementById('acmReasoningEffort');
    var acmRea = document.getElementById('acmSupportsReasoning');
    var acmSys = document.getElementById('acmSupportsSystemInChat');
    api('/ai-chat/api/models', {
      name: name,
      model_key: modelKey,
      provider: providerKey || 'custom',
      api_endpoint: endpoint,
      api_key: apiKey,
      is_default: els.acmDefault.checked ? 1 : 0,
      context_window: acmCtx && acmCtx.value ? parseInt(acmCtx.value, 10) : 0,
      max_output_tokens: acmOut && acmOut.value ? parseInt(acmOut.value, 10) : 0,
      default_reasoning_effort: acmEff ? acmEff.value : '',
      supports_reasoning: acmRea && acmRea.checked ? 1 : 0,
      supports_system_in_chat: acmSys && !acmSys.checked ? 0 : 1
    }).then(function () {
      showToast('模型已添加', 'success');
      if (acmCtx) acmCtx.value = '';
      if (acmOut) acmOut.value = '';
      if (acmEff) acmEff.value = '';
      if (acmRea) acmRea.checked = false;
      if (acmSys) acmSys.checked = true;
      resetAddModelForm();
      loadBootstrap({ autoSelect: false });
    }).catch(function (err) { showToast(err.message, 'error'); });
  });

  // ============ 提示词库选择 ============
  if (canPickPrompt && els.acPickPrompt) {
    els.acPickPrompt.style.display = '';
  }
  if (els.acPickPrompt) {
    els.acPickPrompt.addEventListener('click', openPromptPicker);
  }
  if (els.acPromptSearch) {
    els.acPromptSearch.addEventListener('input', function () {
      promptFilter = els.acPromptSearch.value;
      renderPromptList(false);
    });
  }
  if (els.acPromptMore) {
    els.acPromptMore.addEventListener('click', function () { renderPromptList(true); });
  }
  if (els.acPromptList) {
    els.acPromptList.addEventListener('click', function (e) {
      var item = e.target && e.target.closest ? e.target.closest('.ac-prompt-item') : null;
      if (!item) return;
      var id = parseInt(item.getAttribute('data-id'), 10);
      var found = null;
      prompts.forEach(function (p) { if (p.id === id) found = p; });
      if (found) {
        els.acInput.value = found.excerpt || found.title;
        els.acInput.focus();
        showToast('已填充提示词，可编辑后发送', 'success');
      }
      hideModal('acPromptModal');
    });
  }

  // ============ 会话分享链接 ============
  if (els.acShareBtn) {
    els.acShareBtn.addEventListener('click', openShareModal);
  }
  if (els.acShareCopy) {
    els.acShareCopy.addEventListener('click', function () {
      copyToClipboard(els.acShareUrl.value, '分享链接已复制');
    });
  }
  if (els.acShareToggle) {
    els.acShareToggle.addEventListener('click', toggleShare);
  }

  // ============ 全屏聊天模式 ============
  var fullscreenState = false;

  function toggleFullscreen() {
    fullscreenState = !fullscreenState;
    var app = els.acApp || document.getElementById('acApp');
    if (!app) return;
    app.classList.toggle('fullscreen', fullscreenState);
    els.acFullscreenBtn.innerHTML = fullscreenState ? ' <span>退出</span>' : ' <span>全屏</span>';
    els.acFullscreenBtn.title = fullscreenState ? '退出全屏' : '全屏聊天';
    try { localStorage.setItem('ac_fullscreen', fullscreenState ? '1' : '0'); } catch (e) { /* ignore */ }
    if (fullscreenState) {
      scrollToBottom(true);
      els.acInput && els.acInput.focus();
    }
  }

  // 恢复上次全屏状态
  try {
    if (localStorage.getItem('ac_fullscreen') === '1') {
      fullscreenState = false;
      toggleFullscreen();
    }
  } catch (e) { /* ignore */ }

  if (els.acFullscreenBtn) {
    els.acFullscreenBtn.addEventListener('click', toggleFullscreen);
  }

  // ============ 深色/浅色主题切换 ============
  // 外观自定义模块（ai-appearance.js）接管主题落地；此处按钮仅做快捷切换与图标同步。
  function syncThemeBtn() {
    if (!els.acThemeBtn) return;
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    els.acThemeBtn.innerHTML = dark
      ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>'
      : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
    els.acThemeBtn.title = dark ? '切换到浅色' : '切换到深色';
  }
  function applyTheme(theme) {
    // 优先走外观模块，保证与设置面板 / 落库偏好一致
    if (window.ACAppearance) { window.ACAppearance.set({ theme: theme }); } else {
      var root = document.documentElement;
      if (theme === 'dark') root.setAttribute('data-theme', 'dark');
      else root.removeAttribute('data-theme');
      try { localStorage.setItem('ac_theme', theme); } catch (e) { /* 忽略存储失败 */ }
    }
    syncThemeBtn();
  }
  function initTheme() {
    // 外观模块已在页面加载时应用主题（含 auto→系统）；无模块时回退到旧的本地偏好逻辑
    if (window.ACAppearance) { syncThemeBtn(); return; }
    var saved = null;
    try { saved = localStorage.getItem('ac_theme'); } catch (e) { /* 忽略 */ }
    if (!saved) {
      saved = (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
    }
    applyTheme(saved);
  }
  if (els.acThemeBtn) {
    els.acThemeBtn.addEventListener('click', function () {
      var cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      applyTheme(cur === 'dark' ? 'light' : 'dark');
    });
  }
  initTheme();

  // ============ 智能预测（推荐用户可能发送的下一条消息） ============
  var predictOn = false;
  var predictInFlight = false;
  var predictWarned = false; // 失败提示只弹一次，避免每轮刷屏

  function applyPredictAvailability() {
    // 管理员总开关关闭时，彻底隐藏按钮与建议区
    var allowed = !!(state.settings && state.settings.predictEnabled);
    if (els.acPredictBtn) els.acPredictBtn.style.display = allowed ? '' : 'none';
    if (!allowed) { clearSuggestions(); }
  }

  function applyPredict(on) {
    predictOn = !!on;
    if (els.acPredictBtn) {
      els.acPredictBtn.classList.toggle('active', predictOn);
      els.acPredictBtn.title = predictOn ? '智能预测：已开启（点击关闭）' : '智能预测：已关闭（点击开启）';
    }
    try { localStorage.setItem('ac_predict_on', predictOn ? '1' : '0'); } catch (e) { /* 忽略存储失败 */ }
    if (!predictOn) clearSuggestions();
  }

  function initPredict() {
    var saved = null;
    try { saved = localStorage.getItem('ac_predict_on'); } catch (e) { /* 忽略 */ }
    // 首次访问默认开启：AI 回复后自动弹出建议；用户手动关过则尊重其选择
    applyPredict(saved === null ? true : saved === '1');
  }

  function clearSuggestions() {
    if (els.acSuggestions) { els.acSuggestions.innerHTML = ''; els.acSuggestions.hidden = true; }
  }

  function renderSuggestions(list) {
    if (!els.acSuggestions) return;
    els.acSuggestions.innerHTML = '';
    if (!list || !list.length) { els.acSuggestions.hidden = true; return; }
    var label = document.createElement('span');
    label.className = 'ac-suggestions-label';
    label.textContent = '你可能想说';
    els.acSuggestions.appendChild(label);
    list.forEach(function (text) {
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'ac-suggestion-chip';
      chip.textContent = text;
      chip.title = '点击填入输入框';
      chip.addEventListener('click', function () {
        els.acInput.value = text;
        clearSuggestions();
        els.acInput.focus();
        updateTokenEstimate();
        autoResizeInput();
      });
      els.acSuggestions.appendChild(chip);
    });
    els.acSuggestions.hidden = false;
  }

  function fetchPredictions() {
    if (!predictOn || predictInFlight) return;
    if (state.tokenMode === 'economy') return; // 省流模式自动跳过额外预测调用
    if (state.streaming || !state.currentConv) return;
    if (state.settings && !state.settings.predictEnabled) return;
    if (state.quota && !state.quotaUnlimited && !convUsesOwnModel(state.currentConv) && state.quota.remaining <= 0) return;
    var convId = state.currentConv.id;
    predictInFlight = true;
    if (els.acPredictBtn) els.acPredictBtn.classList.add('loading');
    api('/ai-chat/api/predict', { conversation_id: convId })
      .then(function (json) {
        // 期间用户可能已切换会话，丢弃过期结果
        if (!state.currentConv || state.currentConv.id !== convId) return;
        if (json && json.success) renderSuggestions(json.suggestions || []);
        else console.warn('[predict] 接口返回异常: ' + JSON.stringify(json || {}));
      })
      .catch(function (err) {
        // 不再完全静默：控制台留痕 + 首次失败提示一次，方便定位「没弹出」的原因
        var msg = (err && err.message) || '预测失败';
        console.warn('[predict] ' + msg);
        if (!predictWarned) { predictWarned = true; showToast('预测建议获取失败：' + msg, 'info'); }
      })
      .then(function () {
        predictInFlight = false;
        if (els.acPredictBtn) els.acPredictBtn.classList.remove('loading');
      });
  }

  if (els.acPredictBtn) {
    els.acPredictBtn.addEventListener('click', function () {
      applyPredict(!predictOn);
      if (predictOn) fetchPredictions();
    });
  }
  initPredict();

  // ESC 退出全屏
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && fullscreenState) {
      var anyModalOpen = document.querySelector('.ac-modal-overlay:not([hidden])');
      if (!anyModalOpen) {
        toggleFullscreen();
      }
    }
  });

  // ============ TTS 语音朗读 ============
  var tts = {
    synth: window.speechSynthesis || null,
    voices: [],
    currentUtterance: null,
    speakingMsgId: null,
    enabled: false,
    selectedVoice: '',
    rate: 1,
    pitch: 1
  };

  function initTts() {
    if (!tts.synth) return;
    // 恢复 TTS 设置
    try {
      tts.enabled = localStorage.getItem('ac_tts_enabled') === '1';
      tts.selectedVoice = localStorage.getItem('ac_tts_voice') || '';
      tts.rate = parseFloat(localStorage.getItem('ac_tts_rate')) || 1;
      tts.pitch = parseFloat(localStorage.getItem('ac_tts_pitch')) || 1;
    } catch (e) { /* ignore */ }

    function loadVoices() {
      tts.voices = tts.synth.getVoices();
      if (!tts.voices.length) return;
      renderVoiceSelect();
      // 恢复设置值
      if (tts.rate !== 1) {
        els.acTtsRate.value = tts.rate;
        els.acTtsRateVal.textContent = tts.rate.toFixed(1);
      }
      if (tts.pitch !== 1) {
        els.acTtsPitch.value = tts.pitch;
        els.acTtsPitchVal.textContent = tts.pitch.toFixed(1);
      }
      if (tts.selectedVoice) {
        els.acTtsVoice.value = tts.selectedVoice;
      }
      if (tts.enabled) {
        els.acTtsToggle.classList.add('active');
      }
    }

    loadVoices();
    if (tts.synth.onvoiceschanged !== undefined) {
      tts.synth.onvoiceschanged = loadVoices;
    }
  }

  function renderVoiceSelect() {
    if (!els.acTtsVoice) return;
    els.acTtsVoice.innerHTML = '';
    var defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = '默认';
    els.acTtsVoice.appendChild(defaultOpt);

    var zhVoices = tts.voices.filter(function (v) { return /zh|cmn|中文|普通话|国语/i.test(v.lang + ' ' + v.name); });
    var otherVoices = tts.voices.filter(function (v) { return !/zh|cmn|中文|普通话|国语/i.test(v.lang + ' ' + v.name); });

    function addVoiceOption(parent, v) {
      var opt = document.createElement('option');
      opt.value = v.name;
      opt.textContent = v.name + ' (' + v.lang + ')';
      parent.appendChild(opt);
    }

    if (zhVoices.length) {
      var grp = document.createElement('optgroup');
      grp.label = '中文';
      zhVoices.forEach(function (v) { addVoiceOption(grp, v); });
      els.acTtsVoice.appendChild(grp);
    }
    if (otherVoices.length) {
      var grp2 = document.createElement('optgroup');
      grp2.label = '其他语言';
      otherVoices.forEach(function (v) { addVoiceOption(grp2, v); });
      els.acTtsVoice.appendChild(grp2);
    }
  }

  function saveTtsSettings() {
    try {
      localStorage.setItem('ac_tts_enabled', tts.enabled ? '1' : '0');
      localStorage.setItem('ac_tts_voice', tts.selectedVoice);
      localStorage.setItem('ac_tts_rate', String(tts.rate));
      localStorage.setItem('ac_tts_pitch', String(tts.pitch));
    } catch (e) { /* ignore */ }
  }

  function toggleTtsEnabled() {
    tts.enabled = !tts.enabled;
    if (!tts.enabled) {
      stopSpeaking();
    }
    saveTtsSettings();
  }

  function speakMessage(msgId, text, roleId) {
    if (!tts.synth) return;
    // 如果正在朗读同一条消息，停止
    if (tts.speakingMsgId === msgId) {
      stopSpeaking();
      return;
    }
    // 停止当前朗读
    stopSpeaking();

    var cleanText = window.AiChatRP ? AiChatRP.stripStatusBlocks(text) : String(text || '');
    var rv = (window.AiChatRP && roleId) ? AiChatRP.getRoleVoice(roleId) : null;
    var rate = (rv && rv.rate) ? rv.rate : tts.rate;
    var pitch = (rv && rv.pitch) ? rv.pitch : tts.pitch;
    var targetVoice = (rv && rv.voice) ? rv.voice : tts.selectedVoice;

    if (window.AiChatWorkspace && typeof AiChatWorkspace.speakQueue === 'function') {
      tts.speakingMsgId = msgId;
      updateTtsButton(msgId, true);
      var ok = AiChatWorkspace.speakQueue(cleanText, {
        rate: rate,
        pitch: pitch,
        voiceName: targetVoice,
        onDone: function () {
          tts.speakingMsgId = null;
          updateTtsButton(msgId, false);
        }
      });
      if (ok) return;
      tts.speakingMsgId = null;
      updateTtsButton(msgId, false);
    }

    var utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.rate = rate;
    utterance.pitch = pitch;
    if (targetVoice) {
      var voice = tts.voices.filter(function (v) { return v.name === targetVoice; })[0];
      if (voice) utterance.voice = voice;
    }
    utterance.onend = function () {
      tts.speakingMsgId = null;
      updateTtsButton(msgId, false);
    };
    utterance.onerror = function () {
      tts.speakingMsgId = null;
      updateTtsButton(msgId, false);
    };

    tts.currentUtterance = utterance;
    tts.speakingMsgId = msgId;
    updateTtsButton(msgId, true);
    tts.synth.speak(utterance);
  }

  function stopSpeaking() {
    if (window.AiChatWorkspace && typeof AiChatWorkspace.stopQueue === 'function') {
      AiChatWorkspace.stopQueue();
    } else if (tts.synth) {
      tts.synth.cancel();
    }
    if (tts.speakingMsgId) {
      updateTtsButton(tts.speakingMsgId, false);
      tts.speakingMsgId = null;
    }
    tts.currentUtterance = null;
  }

  function updateTtsButton(msgId, speaking) {
    var btn = document.querySelector('.ac-tts-btn[data-msg-id="' + msgId + '"]');
    if (btn) {
      btn.classList.toggle('speaking', speaking);
      btn.innerHTML = speaking ? ICON_TTS_STOP : ICON_TTS_PLAY;
      btn.title = speaking ? '停止朗读' : '朗读消息';
      btn.setAttribute('aria-label', btn.title);
    }
  }

  // TTS 事件绑定
  if (els.acTtsVoice) {
    els.acTtsVoice.addEventListener('change', function () {
      tts.selectedVoice = els.acTtsVoice.value;
      saveTtsSettings();
    });
  }
  if (els.acTtsRate) {
    els.acTtsRate.addEventListener('input', function () {
      tts.rate = parseFloat(els.acTtsRate.value);
      els.acTtsRateVal.textContent = tts.rate.toFixed(1);
      saveTtsSettings();
    });
  }
  if (els.acTtsPitch) {
    els.acTtsPitch.addEventListener('input', function () {
      tts.pitch = parseFloat(els.acTtsPitch.value);
      els.acTtsPitchVal.textContent = tts.pitch.toFixed(1);
      saveTtsSettings();
    });
  }
  if (els.acTtsToggle) {
    els.acTtsToggle.addEventListener('click', function () {
      if (!tts.synth) {
        showToast('当前浏览器不支持语音朗读', 'error');
        return;
      }
      toggleTtsEnabled();
      els.acTtsToggle.classList.toggle('active', tts.enabled);
      els.acTtsToggle.textContent = tts.enabled ? '朗读中（点击关闭）' : '启用朗读按钮';
      // 重新渲染消息以显示/隐藏 TTS 按钮
      if (state.messages.length) {
        renderMessages();
      }
      showToast(tts.enabled ? '语音朗读已开启' : '语音朗读已关闭', 'success');
    });
    // 恢复 TTS 按钮状态
    if (tts.enabled) {
      els.acTtsToggle.classList.add('active');
      els.acTtsToggle.textContent = '朗读中（点击关闭）';
    }
  }

  // ============ 右侧设置面板 ============

  function showPanel() {
    if (els.acPanel) {
      els.acPanel.classList.remove('collapsed');
      els.acPanel.hidden = false;
      els.acPanel.dataset.acUserCollapsed = '0';
    }
    if (els.acPanelToggle) els.acPanelToggle.classList.add('active');
    try { localStorage.setItem('ac_panel_open', '1'); } catch (e) { /* ignore */ }
    if (window.AiChatLayout && typeof window.AiChatLayout.applyLayout === 'function') {
      window.AiChatLayout.applyLayout();
    }
  }
  function hidePanel() {
    if (els.acPanel) {
      els.acPanel.classList.add('collapsed');
      els.acPanel.dataset.acUserCollapsed = '1';
      if (els.acPanel.classList.contains('ac-layout-floating')) {
        els.acPanel.hidden = true;
      } else {
        els.acPanel.style.width = '';
        els.acPanel.style.flexBasis = '';
      }
    }
    if (els.acPanelToggle) els.acPanelToggle.classList.remove('active');
    try { localStorage.setItem('ac_panel_open', '0'); } catch (e) { /* ignore */ }
  }
  function switchPanelTab(name) {
    document.querySelectorAll('.ac-panel-tab').forEach(function (t) {
      t.classList.toggle('active', t.getAttribute('data-panel') === name);
    });
    document.querySelectorAll('.ac-panel-page').forEach(function (p) {
      p.classList.toggle('active', p.id === 'panel-' + name);
    });
    if (name === 'worldbook') renderWorldList();
    if (name === 'character') renderPanelBranches();
  }

  if (els.acPanelToggle) {
    els.acPanelToggle.addEventListener('click', function () {
      if (els.acPanel.classList.contains('collapsed')) { showPanel(); } else { hidePanel(); }
    });
  }
  document.querySelectorAll('.ac-panel-tab').forEach(function (tab) {
    tab.addEventListener('click', function () { switchPanelTab(tab.getAttribute('data-panel')); });
  });

  // 右侧高级面板默认折叠（记忆用户上次展开状态）
  try {
    if (window.innerWidth > 1100 && localStorage.getItem('ac_panel_open') === '1') showPanel();
    else hidePanel();
  } catch (e) { hidePanel(); }

  function populatePanel() {
    var conv = state.currentConv;
    if (!conv) return;
    // 角色信息
    var role = conv.role_id ? state.roles.filter(function (r) { return r.id === conv.role_id; })[0] : null;
    if (els.acPanelRoleName) els.acPanelRoleName.textContent = role ? role.name : '未选择角色';
    if (els.acPanelRoleDesc) els.acPanelRoleDesc.textContent = role ? (role.description || role.system_prompt || '').slice(0, 80) : '选择角色开始对话';
    if (els.acPanelRoleAvatar) {
      if (role && role.avatar) {
        els.acPanelRoleAvatar.innerHTML = '<img src="' + escapeHtml(role.avatar) + '" alt="">';
      } else {
        els.acPanelRoleAvatar.textContent = '';
      }
    }
    // 生成参数
    setSlider('acGenTemp', 'acGenTempVal', conv.gen_temperature != null ? conv.gen_temperature : 0.7);
    setSlider('acGenTopP', 'acGenTopPVal', conv.gen_top_p != null ? conv.gen_top_p : 1);
    setSlider('acGenTopK', 'acGenTopKVal', conv.gen_top_k != null ? conv.gen_top_k : 0);
    setSlider('acGenFreq', 'acGenFreqVal', conv.gen_frequency_penalty != null ? conv.gen_frequency_penalty : 0);
    setSlider('acGenPres', 'acGenPresVal', conv.gen_presence_penalty != null ? conv.gen_presence_penalty : 0);
    setSlider('acGenMax', 'acGenMaxVal', (conv.gen_max_tokens != null && conv.gen_max_tokens > 0) ? conv.gen_max_tokens : 0);
    var sExt = conv.sampler_ext || {};
    setSlider('acGenMinP', 'acGenMinPVal', sExt.min_p != null ? sExt.min_p : 0);
    setSlider('acGenTopA', 'acGenTopAVal', sExt.top_a != null ? sExt.top_a : 0);
    setSlider('acGenRepPen', 'acGenRepPenVal', sExt.repetition_penalty != null ? sExt.repetition_penalty : 1);
    if (els.acGenSeed) els.acGenSeed.value = sExt.seed != null ? sExt.seed : '';
    if (els.acGenStop) els.acGenStop.value = Array.isArray(sExt.stop) ? sExt.stop.join(',') : '';
    if (window.__acRefreshQuickReplies) window.__acRefreshQuickReplies();
    // 作者注释
    if (els.acAuthorNote) els.acAuthorNote.value = conv.author_note || '';
    setSlider('acAuthorNoteDepth', 'acAuthorNoteDepthVal', conv.author_note_depth != null ? conv.author_note_depth : 4);
    // 模板
    if (els.acPromptTemplate) els.acPromptTemplate.value = conv.prompt_template_id || '';
    // 记忆
    if (els.acMemoryEnabled) els.acMemoryEnabled.checked = conv.memory_enabled !== 0;
    if (els.acRagEnabled) els.acRagEnabled.checked = conv.rag_enabled !== 0;
    if (els.acMemoryMode) els.acMemoryMode.value = conv.memory_mode || 'summary';
    // 分支
    renderPanelBranches();
    // 世界书
    renderWorldList();
  }

  function setSlider(inputId, valId, value) {
    if (els[inputId]) els[inputId].value = value;
    if (els[valId]) els[valId].textContent = (inputId === 'acGenMax' && Number(value) <= 0) ? '自动' : value;
  }

  function renderPanelBranches() {
    if (!els.acPanelBranchList || !state.currentConv) return;
    els.acPanelBranchList.innerHTML = '';
    var main = document.createElement('div');
    main.className = 'ac-branch-item' + ((state.currentConv.current_branch_id || 0) === 0 ? ' active' : '');
    main.innerHTML = '<span class="ac-branch-name">主分支</span>';
    main.addEventListener('click', function () { switchBranch(0); });
    els.acPanelBranchList.appendChild(main);
    state.branches.forEach(function (b) {
      var item = document.createElement('div');
      item.className = 'ac-branch-item' + (state.currentConv.current_branch_id === b.id ? ' active' : '');
      item.innerHTML = '<span class="ac-branch-name">' + escapeHtml(b.name) + '（#' + b.id + '）</span>';
      item.addEventListener('click', function () { switchBranch(b.id); });
      els.acPanelBranchList.appendChild(item);
    });
  }

  if (els.acPanelRoleSwitch) {
    els.acPanelRoleSwitch.addEventListener('click', openRoleModal);
  }

  // ============ 生成参数滑块 ============

  var genSliders = [
    ['acGenTemp', 'acGenTempVal'], ['acGenTopP', 'acGenTopPVal'], ['acGenTopK', 'acGenTopKVal'],
    ['acGenFreq', 'acGenFreqVal'], ['acGenPres', 'acGenPresVal'], ['acGenMax', 'acGenMaxVal'],
    ['acGenMinP', 'acGenMinPVal'], ['acGenTopA', 'acGenTopAVal'], ['acGenRepPen', 'acGenRepPenVal'],
    ['acAuthorNoteDepth', 'acAuthorNoteDepthVal']
  ];
  genSliders.forEach(function (pair) {
    if (els[pair[0]]) {
      els[pair[0]].addEventListener('input', function () {
        if (els[pair[1]]) {
          els[pair[1]].textContent = (pair[0] === 'acGenMax' && Number(els[pair[0]].value) <= 0) ? '自动' : els[pair[0]].value;
        }
      });
    }
  });

  if (els.acGenSave) {
    els.acGenSave.addEventListener('click', function () {
      if (!state.currentConv) { showToast('请先创建会话', 'error'); return; }
      var rawGenMax = parseInt(els.acGenMax.value, 10) || 0;
      var payload = {
        id: state.currentConv.id,
        conversation_id: state.currentConv.id,
        gen_temperature: parseFloat(els.acGenTemp.value),
        gen_top_p: parseFloat(els.acGenTopP.value),
        gen_top_k: parseInt(els.acGenTopK.value, 10),
        gen_frequency_penalty: parseFloat(els.acGenFreq.value),
        gen_presence_penalty: parseFloat(els.acGenPres.value),
        gen_max_tokens: rawGenMax > 0 ? rawGenMax : 0,
        min_p: els.acGenMinP ? parseFloat(els.acGenMinP.value) : 0,
        top_a: els.acGenTopA ? parseFloat(els.acGenTopA.value) : 0,
        repetition_penalty: els.acGenRepPen ? parseFloat(els.acGenRepPen.value) : 1,
        seed: els.acGenSeed && els.acGenSeed.value !== '' ? parseInt(els.acGenSeed.value, 10) : null,
        stop: els.acGenStop ? els.acGenStop.value.trim() : '',
        author_note: els.acAuthorNote ? els.acAuthorNote.value : '',
        author_note_depth: parseInt(els.acAuthorNoteDepth.value, 10),
        prompt_template_id: els.acPromptTemplate ? (parseInt(els.acPromptTemplate.value, 10) || null) : null
      };
      api('/ai-chat/api/conversations/gen-settings', payload).then(function (json) {
        var conv = state.currentConv;
        conv.gen_temperature = payload.gen_temperature;
        conv.gen_top_p = payload.gen_top_p;
        conv.gen_top_k = payload.gen_top_k;
        conv.gen_frequency_penalty = payload.gen_frequency_penalty;
        conv.gen_presence_penalty = payload.gen_presence_penalty;
        conv.gen_max_tokens = rawGenMax > 0 ? rawGenMax : null;
        conv.sampler_ext = (json && json.data && json.data.sampler_ext) || {
          min_p: payload.min_p, top_a: payload.top_a, repetition_penalty: payload.repetition_penalty,
          seed: payload.seed, stop: payload.stop ? payload.stop.split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean) : []
        };
        conv.author_note = payload.author_note;
        conv.author_note_depth = payload.author_note_depth;
        conv.prompt_template_id = payload.prompt_template_id;
        showToast('参数已保存到会话', 'success');
      }).catch(function (err) { showToast(err.message, 'error'); });
    });
  }

  // ============ 预设管理 ============

  function renderPresetSelect() {
    if (!els.acPresetSelect) return;
    var cur = els.acPresetSelect.value;
    els.acPresetSelect.innerHTML = '<option value="">自定义</option>';
    state.presets.forEach(function (p) {
      var opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = (p.is_global ? ' ' : '') + p.name + (p.is_default ? ' ★' : '');
      els.acPresetSelect.appendChild(opt);
    });
    if (cur) els.acPresetSelect.value = cur;
  }

  if (els.acPresetSelect) {
    els.acPresetSelect.addEventListener('change', function () {
      var id = parseInt(els.acPresetSelect.value, 10);
      if (!id) return;
      var p = state.presets.filter(function (x) { return x.id === id; })[0];
      if (!p) return;
      setSlider('acGenTemp', 'acGenTempVal', p.temperature);
      setSlider('acGenTopP', 'acGenTopPVal', p.top_p);
      setSlider('acGenTopK', 'acGenTopKVal', p.top_k);
      setSlider('acGenFreq', 'acGenFreqVal', p.frequency_penalty);
      setSlider('acGenPres', 'acGenPresVal', p.presence_penalty);
      setSlider('acGenMax', 'acGenMaxVal', p.max_tokens);
      var pExt = p.sampler_ext || {};
      setSlider('acGenMinP', 'acGenMinPVal', pExt.min_p != null ? pExt.min_p : 0);
      setSlider('acGenTopA', 'acGenTopAVal', pExt.top_a != null ? pExt.top_a : 0);
      setSlider('acGenRepPen', 'acGenRepPenVal', pExt.repetition_penalty != null ? pExt.repetition_penalty : 1);
      if (els.acGenSeed) els.acGenSeed.value = pExt.seed != null ? pExt.seed : '';
      if (els.acGenStop) els.acGenStop.value = Array.isArray(pExt.stop) ? pExt.stop.join(',') : '';
      showToast('已加载预设：' + p.name, 'success');
    });
  }
  if (els.acPresetSave) {
    els.acPresetSave.addEventListener('click', function () {
      if (els.acPresetName) els.acPresetName.value = '';
      if (els.acPresetDefault) els.acPresetDefault.checked = false;
      showModal('acPresetSaveModal');
    });
  }
  if (els.acPresetSaveConfirm) {
    els.acPresetSaveConfirm.addEventListener('click', function () {
      var name = (els.acPresetName.value || '').trim();
      if (!name) { showToast('请输入预设名称', 'error'); return; }
      api('/ai-chat/api/presets', {
        name: name,
        temperature: parseFloat(els.acGenTemp.value),
        top_p: parseFloat(els.acGenTopP.value),
        top_k: parseInt(els.acGenTopK.value, 10),
        frequency_penalty: parseFloat(els.acGenFreq.value),
        presence_penalty: parseFloat(els.acGenPres.value),
        max_tokens: parseInt(els.acGenMax.value, 10),
        min_p: els.acGenMinP ? parseFloat(els.acGenMinP.value) : 0,
        top_a: els.acGenTopA ? parseFloat(els.acGenTopA.value) : 0,
        repetition_penalty: els.acGenRepPen ? parseFloat(els.acGenRepPen.value) : 1,
        seed: els.acGenSeed && els.acGenSeed.value !== '' ? parseInt(els.acGenSeed.value, 10) : null,
        stop: els.acGenStop ? els.acGenStop.value.trim() : '',
        is_default: els.acPresetDefault.checked ? 1 : 0
      }).then(function () {
        hideModal('acPresetSaveModal');
        showToast('预设已保存', 'success');
        return fetch('/ai-chat/api/presets', { headers: { 'X-Requested-With': 'XMLHttpRequest' } }).then(function (r) { return r.json(); });
      }).then(function (json) {
        if (json.success) { state.presets = json.data || []; renderPresetSelect(); }
      }).catch(function (err) { showToast(err.message, 'error'); });
    });
  }
  if (els.acPresetDelete) {
    els.acPresetDelete.addEventListener('click', function () {
      var id = parseInt(els.acPresetSelect.value, 10);
      if (!id) { showToast('请先选择一个预设', 'error'); return; }
      if (!window.confirm('删除该预设？')) return;
      api('/ai-chat/api/presets/delete', { id: id }).then(function () {
        showToast('预设已删除', 'success');
        state.presets = state.presets.filter(function (p) { return p.id !== id; });
        renderPresetSelect();
      }).catch(function (err) { showToast(err.message, 'error'); });
    });
  }

  // ============ 提示词模板管理 ============

  function renderPromptTemplateSelect() {
    if (!els.acPromptTemplate) return;
    var cur = els.acPromptTemplate.value;
    els.acPromptTemplate.innerHTML = '<option value="">无模板</option>';
    state.promptTemplates.forEach(function (t) {
      var opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = (t.is_global ? ' ' : '') + t.name;
      els.acPromptTemplate.appendChild(opt);
    });
    if (cur) els.acPromptTemplate.value = cur;
  }

  function renderTemplateList() {
    if (!els.acTemplateList) return;
    els.acTemplateList.innerHTML = '';
    if (!state.promptTemplates.length) {
      els.acTemplateList.innerHTML = '<p style="font-size:12px;color:var(--text-muted);">暂无模板</p>';
      return;
    }
    state.promptTemplates.forEach(function (t) {
      var item = document.createElement('div');
      item.className = 'ac-prompt-item';
      item.style.cssText = 'display:flex;align-items:center;gap:8px;';
      var info = document.createElement('div');
      info.style.flex = '1';
      info.innerHTML = '<div class="ac-prompt-item-title">' + escapeHtml(t.name) + (t.is_global ? ' ' : '') + '</div>' +
        '<div class="ac-prompt-item-excerpt">' + escapeHtml((t.content || '').slice(0, 100)) + '</div>';
      item.appendChild(info);
      if (!t.is_global) {
        var del = document.createElement('button');
        del.className = 'ac-btn ac-btn-danger ac-btn-sm';
        del.textContent = '删除';
        del.addEventListener('click', function (e) {
          e.stopPropagation();
          if (!window.confirm('删除模板「' + t.name + '」？')) return;
          api('/ai-chat/api/prompt-templates/delete', { id: t.id }).then(function () {
            state.promptTemplates = state.promptTemplates.filter(function (x) { return x.id !== t.id; });
            renderTemplateList();
            renderPromptTemplateSelect();
            showToast('已删除', 'success');
          }).catch(function (err) { showToast(err.message, 'error'); });
        });
        item.appendChild(del);
      }
      els.acTemplateList.appendChild(item);
    });
  }

  if (els.acPromptTemplateManage) {
    els.acPromptTemplateManage.addEventListener('click', function () {
      renderTemplateList();
      showModal('acTemplateModal');
    });
  }
  if (els.acTemplateSave) {
    els.acTemplateSave.addEventListener('click', function () {
      var name = (els.acTemplateName.value || '').trim();
      var content = (els.acTemplateContent.value || '').trim();
      if (!name || !content) { showToast('请填写名称和内容', 'error'); return; }
      api('/ai-chat/api/prompt-templates', { name: name, content: content }).then(function () {
        els.acTemplateName.value = '';
        els.acTemplateContent.value = '';
        showToast('模板已保存', 'success');
        return fetch('/ai-chat/api/prompt-templates', { headers: { 'X-Requested-With': 'XMLHttpRequest' } }).then(function (r) { return r.json(); });
      }).then(function (json) {
        if (json.success) { state.promptTemplates = json.data || []; renderTemplateList(); renderPromptTemplateSelect(); }
      }).catch(function (err) { showToast(err.message, 'error'); });
    });
  }

  // ============ 正则后处理脚本管理 ============

  var regexEditingId = null;

  function regexPlacementLabel(p) {
    return p === 'prompt' ? '发送' : (p === 'both' ? '两者' : '渲染');
  }

  function reloadRegexScripts() {
    return fetch('/ai-chat/api/regex', { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then(function (r) { return r.json(); })
      .then(function (json) { if (json.success) state.regexScripts = json.data || []; });
  }

  // display 侧脚本变更后，重渲染当前会话已有消息以立即生效（流式中不打断）
  function refreshMessagesForRegex() {
    if (state.streaming) return;
    if (state.currentConv && state.messages.length) renderMessages();
  }

  function renderRegexList() {
    if (!els.acRegexList) return;
    els.acRegexList.innerHTML = '';
    if (!state.regexScripts.length) {
      els.acRegexList.innerHTML = '<p style="font-size:12px;color:var(--text-muted);">暂无脚本。可新建用于去除思考标签、统一格式、清理多余空白等。</p>';
      return;
    }
    state.regexScripts.forEach(function (s) {
      var item = document.createElement('div');
      item.className = 'ac-regex-item' + (s.enabled ? '' : ' disabled');
      var info = document.createElement('div');
      info.className = 'ac-regex-item-info';
      info.innerHTML = '<div class="ac-regex-item-title">' + escapeHtml(s.name || '(未命名)') +
        ' <span class="ac-regex-badge">' + regexPlacementLabel(s.placement) + '</span>' +
        (s.enabled ? '' : ' <span class="ac-regex-off">停用</span>') + '</div>' +
        '<div class="ac-regex-item-pattern"><code>' + escapeHtml(s.find_regex || '') + '</code> → ' +
        escapeHtml(s.replace_string ? s.replace_string : '(删除)') + '</div>';
      info.addEventListener('click', function () { showRegexEdit(s); });
      item.appendChild(info);

      var toggle = document.createElement('button');
      toggle.className = 'ac-btn ac-btn-sm';
      toggle.textContent = s.enabled ? '停用' : '启用';
      toggle.addEventListener('click', function (e) {
        e.stopPropagation();
        var payload = Object.assign({}, s, { enabled: s.enabled ? 0 : 1 });
        api('/ai-chat/api/regex', payload).then(function () {
          return reloadRegexScripts();
        }).then(function () {
          renderRegexList();
          refreshMessagesForRegex();
          showToast(s.enabled ? '已停用' : '已启用', 'success');
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
      item.appendChild(toggle);

      var del = document.createElement('button');
      del.className = 'ac-btn ac-btn-danger ac-btn-sm';
      del.textContent = '删除';
      del.addEventListener('click', function (e) {
        e.stopPropagation();
        if (!window.confirm('删除脚本「' + (s.name || '') + '」？')) return;
        api('/ai-chat/api/regex/delete', { id: s.id }).then(function () {
          return reloadRegexScripts();
        }).then(function () {
          renderRegexList();
          refreshMessagesForRegex();
          showToast('已删除', 'success');
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
      item.appendChild(del);
      els.acRegexList.appendChild(item);
    });
  }

  function showRegexList() {
    regexEditingId = null;
    if (els.acRegexListView) els.acRegexListView.hidden = false;
    if (els.acRegexEditView) els.acRegexEditView.hidden = true;
    if (els.acRegexBack) els.acRegexBack.hidden = true;
    if (els.acRegexSave) els.acRegexSave.hidden = true;
    if (els.acRegexDelete) els.acRegexDelete.hidden = true;
    if (els.acRegexModalTitle) els.acRegexModalTitle.textContent = '正则后处理脚本';
    renderRegexList();
  }

  function showRegexEdit(script) {
    var s = script || {};
    regexEditingId = s.id || null;
    if (els.acRegexListView) els.acRegexListView.hidden = true;
    if (els.acRegexEditView) els.acRegexEditView.hidden = false;
    if (els.acRegexBack) els.acRegexBack.hidden = false;
    if (els.acRegexSave) els.acRegexSave.hidden = false;
    if (els.acRegexDelete) els.acRegexDelete.hidden = !regexEditingId;
    if (els.acRegexModalTitle) els.acRegexModalTitle.textContent = regexEditingId ? '编辑正则脚本' : '新建正则脚本';
    if (els.acRegexName) els.acRegexName.value = s.name || '';
    if (els.acRegexFind) els.acRegexFind.value = s.find_regex || '';
    if (els.acRegexReplace) els.acRegexReplace.value = s.replace_string || '';
    if (els.acRegexFlags) els.acRegexFlags.value = s.flags != null ? s.flags : 'g';
    if (els.acRegexPlacement) els.acRegexPlacement.value = s.placement || 'display';
    if (els.acRegexSort) els.acRegexSort.value = s.sort_order != null ? s.sort_order : 0;
    if (els.acRegexEnabled) els.acRegexEnabled.checked = s.enabled == null ? true : !!s.enabled;
    if (els.acRegexMinDepth) els.acRegexMinDepth.value = s.min_depth == null ? '' : s.min_depth;
    if (els.acRegexMaxDepth) els.acRegexMaxDepth.value = s.max_depth == null ? '' : s.max_depth;
    if (els.acRegexTestSample) els.acRegexTestSample.value = '';
    if (els.acRegexTestResult) { els.acRegexTestResult.hidden = true; els.acRegexTestResult.textContent = ''; }
  }

  function collectRegexForm() {
    return {
      id: regexEditingId || 0,
      name: (els.acRegexName.value || '').trim(),
      find_regex: els.acRegexFind.value || '',
      replace_string: els.acRegexReplace.value || '',
      flags: (els.acRegexFlags.value || 'g').trim(),
      placement: els.acRegexPlacement.value || 'display',
      sort_order: parseInt(els.acRegexSort.value, 10) || 0,
      enabled: els.acRegexEnabled.checked ? 1 : 0,
      min_depth: els.acRegexMinDepth.value === '' ? null : parseInt(els.acRegexMinDepth.value, 10),
      max_depth: els.acRegexMaxDepth.value === '' ? null : parseInt(els.acRegexMaxDepth.value, 10)
    };
  }

  if (els.acRegexBtn) {
    els.acRegexBtn.addEventListener('click', function () {
      showRegexList();
      showModal('acRegexModal');
    });
  }
  if (els.acRegexAdd) {
    els.acRegexAdd.addEventListener('click', function () { showRegexEdit(null); });
  }
  if (els.acRegexBack) {
    els.acRegexBack.addEventListener('click', function () { showRegexList(); });
  }
  if (els.acRegexSave) {
    els.acRegexSave.addEventListener('click', function () {
      var payload = collectRegexForm();
      if (!payload.name) { showToast('请填写名称', 'error'); return; }
      if (!payload.find_regex) { showToast('请填写查找正则', 'error'); return; }
      api('/ai-chat/api/regex', payload).then(function () {
        showToast('脚本已保存', 'success');
        return reloadRegexScripts();
      }).then(function () {
        showRegexList();
        refreshMessagesForRegex();
      }).catch(function (err) { showToast(err.message, 'error'); });
    });
  }
  if (els.acRegexDelete) {
    els.acRegexDelete.addEventListener('click', function () {
      if (!regexEditingId) return;
      var name = (els.acRegexName.value || '').trim();
      if (!window.confirm('删除脚本「' + name + '」？')) return;
      api('/ai-chat/api/regex/delete', { id: regexEditingId }).then(function () {
        showToast('已删除', 'success');
        return reloadRegexScripts();
      }).then(function () {
        showRegexList();
        refreshMessagesForRegex();
      }).catch(function (err) { showToast(err.message, 'error'); });
    });
  }
  if (els.acRegexTestBtn) {
    els.acRegexTestBtn.addEventListener('click', function () {
      var find = els.acRegexFind.value || '';
      if (!find) { showToast('请填写查找正则', 'error'); return; }
      var payload = {
        find_regex: find,
        replace_string: els.acRegexReplace.value || '',
        flags: (els.acRegexFlags.value || 'g').trim(),
        sample: els.acRegexTestSample.value || ''
      };
      els.acRegexTestResult.hidden = false;
      els.acRegexTestResult.textContent = '测试中…';
      api('/ai-chat/api/regex/test', payload).then(function (json) {
        if (!json.success) throw new Error(json.error || '测试失败');
        var d = json.data || {};
        els.acRegexTestResult.textContent = (d.changed ? '已命中并替换：\n\n' : '○ 未命中（无变化）：\n\n') + (d.output || '(空)');
        els.acRegexTestResult.classList.toggle('changed', !!d.changed);
      }).catch(function (err) {
        els.acRegexTestResult.textContent = ' ' + err.message;
        els.acRegexTestResult.classList.remove('changed');
      });
    });
  }

  // ============ AI 聊天使用指南与故障排查（Q&A，委托 window.AiChatHelp 模块） ============

  var helpAutoShown = false;

  // 标记账户已看过指南（幂等；乐观更新避免重复请求，失败则回退以便下次仍可弹出）
  function markHelpSeen() {
    if (state.helpSeen) return;
    state.helpSeen = true;
    api('/ai-chat/api/help-seen', {}).catch(function () { state.helpSeen = false; });
  }

  function openHelp(catOrAlias) {
    if (window.AiChatHelp && typeof AiChatHelp.open === 'function') {
      AiChatHelp.open(catOrAlias);
      return;
    }
    showModal('acHelpModal');
    markHelpSeen();
  }

  if (window.AiChatHelp && typeof AiChatHelp.init === 'function') {
    AiChatHelp.init({ els: els, onOpen: markHelpSeen });
  } else {
    if (els.acHelpBtn) els.acHelpBtn.addEventListener('click', function () { openHelp(); });
    if (els.acHelpOk) els.acHelpOk.addEventListener('click', function () { hideModal('acHelpModal'); });
  }

  // ============ 上下文预览 ============

  // 世界书逐条命中诊断：让用户看清「为什么这条注入/没注入」，以及哪些是自动识别的结果
  function renderWorldDiagnostics(wb) {
    if (!els.acContextWorld || !els.acContextWorldWrap) return;
    if (!wb || !wb.details || !wb.details.length) {
      els.acContextWorldWrap.hidden = true;
      els.acContextWorld.innerHTML = '';
      return;
    }
    els.acContextWorldWrap.hidden = false;
    var cfg = wb.config || {};
    var head = '命中 ' + (wb.activatedCount || 0) + '/' + (wb.total || 0) + ' 条 · 世界书用 ' + (wb.budgetUsed || 0) +
      '/' + (cfg.budgetTokens || 0) + ' tokens · 扫描最近 ' + (cfg.scanDepth || 0) + ' 条消息' +
      (cfg.recursion ? ' · 递归 ' + (cfg.recursionSteps || 0) + ' 层' : ' · 递归关闭');
    var autoLine = cfg.autoEnhance
      ? '自动识别：开启（本次自动常驻 ' + (wb.autoConstantCount || 0) + ' 条 · 自动补二级键 ' + (wb.autoSecondaryCount || 0) + ' 条' + (cfg.guardedLargeBook ? ' · 已启用大卡防误触发保护' : '') + '）'
      : '自动识别：关闭（后台「AI 聊天 → 世界书」可开启）';
    var html = '<div class="ac-context-wmeta">' + escapeHtml(head) + '<br>' + escapeHtml(autoLine) + '</div><div class="ac-context-wlist">';
    wb.details.slice(0, 120).forEach(function (d) {
      var auto = d.auto || {};
      var tags = '';
      if (d.source === 'role') tags += '<span class="ac-context-wtag const">角色卡</span>';
      if (d.use_regex) tags += '<span class="ac-context-wtag sel">正则</span>';
      if (d.constant) tags += '<span class="ac-context-wtag const">常驻</span>';
      if (auto.constant) tags += '<span class="ac-context-wtag auto" title="' + escapeHtml(auto.reason || '自动识别为全局设定') + '">自动常驻</span>';
      if (d.selective) tags += '<span class="ac-context-wtag sel">选择性 AND</span>';
      if (auto.keys && auto.keys.length) {
        tags += '<span class="ac-context-wtag auto" title="' + escapeHtml('自动补充触发词：' + auto.keys.join('、')) + '">自动二级键 ' + auto.keys.length + '</span>';
      }
      var floors = (d.matchedFloors && d.matchedFloors.length) ? ' (' + d.matchedFloors.map(function (f) { return 'F' + f; }).join(', ') + ')' : '';
      var matched = (d.matchedKeys && d.matchedKeys.length) ? ' · 命中：' + d.matchedKeys.join('、') + floors : '';
      var step = (d.activated && d.step > 0) ? ' · 第 ' + (d.step + 1) + ' 层递归激活' : '';
      html += '<div class="ac-context-witem ' + (d.activated ? 'on' : 'off') + '">' +
        '<div class="ac-context-whead"><span class="ac-context-wkey">' + escapeHtml((d.name ? d.name + ' · ' : '') + (d.key || '（无触发词）')) + '</span>' + tags +
        '<span class="ac-context-wpos">' + escapeHtml(positionLabel(d.position)) + (d.position === 'in_chat' ? (' D' + (d.depth != null ? d.depth : 4)) : '') + '</span>' +
        '<span class="ac-context-wtok">' + (d.tokens || 0) + ' tok</span></div>' +
        '<div class="ac-context-wreason">' + escapeHtml((d.reason || '') + matched + step) + '</div>' +
        (d.excerpt ? '<div class="ac-context-wexcerpt">' + escapeHtml(d.excerpt) + '…</div>' : '') +
        '</div>';
    });
    if (wb.details.length > 120) {
      html += '<div class="ac-context-wmeta">仅显示前 120 / ' + wb.details.length + ' 条诊断记录</div>';
    }
    els.acContextWorld.innerHTML = html + '</div>';
  }

  function loadContextPreview(msg) {
    if (!state.currentConv) { showToast('请先创建会话', 'error'); return; }
    els.acContextInfo.textContent = '加载中…';
    els.acContextMessages.innerHTML = '';
    var url = '/ai-chat/api/conversations/' + state.currentConv.id + '/context-preview?mode=' + encodeURIComponent(state.tokenMode || 'balanced');
    if (msg) url += '&msg=' + encodeURIComponent(msg);
    fetch(url, { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
      .then(function (r) { return r.json(); })
      .then(function (json) {
        if (!json.success) throw new Error(json.error || '加载失败');
        var d = json.data;
        var prof = d.contextProfile;
        if (els.acContextProfileBar && prof) {
          els.acContextProfileBar.hidden = false;
          var chips = [
            '预设：' + (prof.presetName || prof.presetKey),
            '模型上限：' + formatCompactTokens(prof.modelHardLimit),
            '输出预留：' + formatCompactTokens(prof.reservedOutput),
            '有效上限：' + formatCompactTokens(prof.contextSize) + (prof.cappedByModel ? '（已安全封顶）' : ''),
            '世界书预算：' + formatCompactTokens(prof.worldBudgetTokens) + ' (' + prof.worldBudgetPercent + '%)',
            '历史窗口：' + formatCompactTokens(prof.historyWindow),
            '单条截断：' + (prof.msgTokenLimit === 0 ? '不截断' : prof.msgTokenLimit + ' tok'),
            '深度角色：' + prof.atDepthRole
          ];
          els.acContextProfileBar.innerHTML = chips.map(function (c) {
            return '<span class="ac-ctx-chip">' + escapeHtml(c) + '</span>';
          }).join('');
        }
        els.acContextInfo.textContent = '共 ' + (d.messages || []).length + ' 条消息 · 估算 ' + (d.totalTokens || 0) +
          (d.budgetSize ? ' / ' + d.budgetSize : '') + ' tokens' +
          (d.worldBookStats && d.worldBookStats.guardedLargeBook ? ' · 已启用大卡防误触发保护' : '') +
          (d.previewMsg && d.previewMsg !== '（预览）' ? ' · 试算输入：' + d.previewMsg : '');
        renderWorldDiagnostics(d.worldBook);
        var hlKeys = [];
        (d.triggeredWorldInfos || []).forEach(function (wi) {
          (wi.matchedKeys || []).forEach(function (k) {
            var s = String(k || '').trim();
            if (s && s !== '常驻' && s !== 'Sticky' && s.length >= 2 && hlKeys.indexOf(s) === -1) hlKeys.push(s);
          });
        });
        hlKeys.sort(function (a, b) { return b.length - a.length; });
        function highlightPreview(rawText) {
          var out = escapeHtml(rawText || '');
          hlKeys.slice(0, 20).forEach(function (k) {
            var escRe = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            try { out = out.replace(new RegExp('(' + escRe + ')(?![^<]*>)', 'gi'), '<mark class="ac-ctx-hl">$1</mark>'); } catch (e) { /* ignore */ }
          });
          return out;
        }
        els.acContextMessages.innerHTML = '';
        (d.messages || []).forEach(function (m) {
          var div = document.createElement('div');
          div.className = 'ac-context-msg ' + (m.role || 'system');
          var floorTag = m.floor != null ? '<span class="ac-context-src">F' + m.floor + '</span>' : '';
          var srcTag = m.source ? '<span class="ac-context-src">' + escapeHtml(m.source) + '</span>' : '';
          var tokTag = m.tokens != null ? '<span class="ac-context-tok">' + m.tokens + ' tok' + (m.worldInfoChars ? (' · 含世界书 ' + m.worldInfoChars + '字') : '') + '</span>' : '';
          var wiHtml = '';
          if (m.wiTriggers && m.wiTriggers.length) {
            wiHtml = '<div class="ac-ctx-wi-badges">' + m.wiTriggers.slice(0, 8).map(function (w) {
              return '<span class="ac-ctx-wi-badge" title="' + escapeHtml(w.triggers || '') + '">' + escapeHtml(w.name || '条目') + '</span>';
            }).join('') + (m.wiTriggers.length > 8 ? '<span class="ac-ctx-wi-badge">+' + (m.wiTriggers.length - 8) + '</span>' : '') + '</div>';
          }
          var bodyText = Array.isArray(m.content) ? m.content.filter(function (p) { return p && p.type === 'text'; }).map(function (p) { return p.text; }).join('\n') : String(m.content || '');
          div.innerHTML = '<div class="ac-context-msg-role">' + escapeHtml(m.role || 'system') + floorTag + srcTag + tokTag + '</div>' +
            wiHtml +
            '<div class="ac-context-msg-content">' + highlightPreview(bodyText) + '</div>';
          els.acContextMessages.appendChild(div);
        });
      })
      .catch(function (err) { els.acContextInfo.textContent = err.message; });
  }

  if (els.acContextPreview) {
    els.acContextPreview.addEventListener('click', function () {
      if (!state.currentConv) { showToast('请先创建会话', 'error'); return; }
      showModal('acContextModal');
      loadContextPreview(els.acContextTestInput ? String(els.acContextTestInput.value || '').trim() : '');
    });
  }
  if (els.acContextTestBtn) {
    els.acContextTestBtn.addEventListener('click', function () {
      loadContextPreview(els.acContextTestInput ? String(els.acContextTestInput.value || '').trim() : '');
    });
  }
  if (els.acContextTestInput) {
    els.acContextTestInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        loadContextPreview(String(els.acContextTestInput.value || '').trim());
      }
    });
  }

  // ============ 继续生成 / 模仿用户 ============

  function continueLatestAssistant() {
    if (!state.currentConv || state.streaming) return;
    var lastAssistant = null;
    for (var i = state.messages.length - 1; i >= 0; i--) {
      if (state.messages[i].role === 'assistant' && !state.messages[i].isImage) { lastAssistant = state.messages[i]; break; }
    }
    if (!lastAssistant) { showToast('没有可继续的 AI 消息', 'error'); return; }
    var existingEl = els.acMessages.querySelector('.ac-msg[data-id="' + String(lastAssistant.id) + '"]');
    if (existingEl && existingEl.parentNode) existingEl.remove();
    lastAssistant.status = 'streaming';
    appendMessageEl(lastAssistant, true);
    scrollToBottom(true);
    startStream('/ai-chat/api/messages/continue', { conversation_id: state.currentConv.id, token_mode: state.tokenMode || 'balanced' }, lastAssistant);
  }

  if (els.acContinueBtn) {
    els.acContinueBtn.addEventListener('click', continueLatestAssistant);
  }
  if (els.acImpersonateBtn) {
    els.acImpersonateBtn.addEventListener('click', function () {
      if (!state.currentConv || state.streaming) return;
      var placeholder = { id: 'imp' + Date.now(), role: 'user', content: '', status: 'streaming', branch_id: state.currentConv.current_branch_id || 0 };
      state.messages.push(placeholder);
      appendMessageEl(placeholder, true);
      scrollToBottom(true);
      startStream('/ai-chat/api/messages/impersonate', { conversation_id: state.currentConv.id, token_mode: state.tokenMode || 'balanced' }, placeholder);
    });
  }

  // 压缩对话按钮（工具栏）
  var acCompressBtn = document.getElementById('acCompressBtn');
  if (acCompressBtn) {
    acCompressBtn.addEventListener('click', compressConversation);
  }

  // 生成场景图片按钮（工具栏）
  if (els.acImageGenBtn) {
    els.acImageGenBtn.addEventListener('click', generateSceneImage);
  }

  // 初始化 TTS、RP 套件与交互增强套件
  initTts();
  if (els.acLoadOlderBtn) els.acLoadOlderBtn.addEventListener('click', loadOlderMessages);
  if (els.acRpConfigSave) {
    els.acRpConfigSave.addEventListener('click', function () {
      if (!state.currentConv) { showToast('请先创建会话', 'warning'); return; }
      api('/ai-chat/api/conversations/rp-config', {
        conversation_id: state.currentConv.id,
        prefill: els.acPrefillInput ? els.acPrefillInput.value : '',
        hud_enabled: els.acHudToggle && els.acHudToggle.checked ? 1 : 0,
        vn_mode: els.acVnToggle && els.acVnToggle.checked ? 1 : 0
      }).then(function (json) {
        if (json.success && json.data) {
          state.rpConfig = json.data;
          syncRpConfigUI();
          showToast('RP 设置已保存', 'success');
        }
      }).catch(function (err) { showToast(err.message, 'error'); });
    });
  }
  if (els.acTtsRoleBindBtn) {
    els.acTtsRoleBindBtn.addEventListener('click', function () {
      var rid = state.currentConv && state.currentConv.role_id;
      if (!rid) { showToast('请先为当前会话选择角色', 'warning'); return; }
      if (window.AiChatRP && AiChatRP.saveRoleVoice(rid, { voice: tts.selectedVoice, rate: tts.rate, pitch: tts.pitch })) {
        showToast('已绑定为当前角色专属音色', 'success');
      }
    });
  }
  if (els.acExportJsonl) els.acExportJsonl.addEventListener('click', function () {
    if (!canExport) { showToast('无导出权限，请先申请 AI聊天导出 权限', 'error'); return; }
    if (window.AiChatRP && state.currentConv) AiChatRP.exportConversation(state.currentConv.id, 'jsonl');
  });
  if (els.acExportStJsonl) els.acExportStJsonl.addEventListener('click', function () {
    if (!canExport) { showToast('无导出权限，请先申请 AI聊天导出 权限', 'error'); return; }
    if (window.AiChatRP && state.currentConv) AiChatRP.exportConversation(state.currentConv.id, 'st_jsonl');
  });
  if (els.acExportMd) els.acExportMd.addEventListener('click', function () {
    if (!canExport) { showToast('无导出权限，请先申请 AI聊天导出 权限', 'error'); return; }
    if (window.AiChatRP && state.currentConv) AiChatRP.exportConversation(state.currentConv.id, 'md');
  });
  if (els.acExportTxt) els.acExportTxt.addEventListener('click', function () {
    if (!canExport) { showToast('无导出权限，请先申请 AI聊天导出 权限', 'error'); return; }
    if (window.AiChatRP && state.currentConv) AiChatRP.exportConversation(state.currentConv.id, 'txt');
  });
  if (window.AiChatRP && typeof AiChatRP.init === 'function') {
    AiChatRP.init({
      getState: function () { return state; },
      onSavePersona: function (payload, cb) {
        api('/ai-chat/api/personas', payload).then(function (json) {
          if (!json.success) return;
          fetch('/ai-chat/api/personas', { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
            .then(function (r) { return r.json(); })
            .then(function (listJson) {
              if (listJson.success) state.personas = listJson.data || [];
              if (cb) cb();
              showToast('人设已保存', 'success');
            });
        }).catch(function (err) { showToast(err.message, 'error'); });
      },
      onDeletePersona: function (id) {
        api('/ai-chat/api/personas/delete', { id: id }).then(function () {
          state.personas = state.personas.filter(function (p) { return p.id !== id; });
          if (state.rpConfig && state.rpConfig.persona_id === id) state.rpConfig.persona_id = null;
          AiChatRP.renderPersonaList();
          AiChatRP.syncPersonaLabel();
          showToast('人设已删除');
        }).catch(function (err) { showToast(err.message, 'error'); });
      },
      onSelectPersona: function (personaId) {
        if (!state.currentConv) { showToast('请先选择会话，或在编辑时勾选「设为默认」', 'warning'); return; }
        api('/ai-chat/api/conversations/rp-config', { conversation_id: state.currentConv.id, persona_id: personaId }).then(function (json) {
          if (json.success && json.data) {
            state.rpConfig = json.data;
            AiChatRP.renderPersonaList();
            AiChatRP.syncPersonaLabel();
            syncUserAvatarDisplays();
            renderMessages();
            hideModal('acPersonaModal');
            showToast(personaId ? '已切换当前会话人设' : '已恢复默认人设', 'success');
          }
        }).catch(function (err) { showToast(err.message, 'error'); });
      },
      onSwipeKey: function (delta) {
        if (!state.messages.length || state.streaming) return;
        var lastAsst = null;
        for (var i = state.messages.length - 1; i >= 0; i--) {
          if (state.messages[i].role === 'assistant' && !state.messages[i].isImage) { lastAsst = state.messages[i]; break; }
        }
        if (!lastAsst) return;
        if (state.messages[0].id === lastAsst.id && state.greetingCount > 1 && !lastAsst.model) {
          swipeGreeting(lastAsst, delta);
        } else if (typeof lastAsst.id === 'number') {
          stepSwipe(lastAsst, delta);
        }
      }
    });
  }
  if (window.AiChatEnhance && typeof AiChatEnhance.init === 'function') {
    AiChatEnhance.init({
      getCsrfToken: function () { return csrfToken; },
      getState: function () { return state; },
      onAction: function (action, payload) {
        var args = (payload && typeof payload === 'object' && payload.args != null) ? String(payload.args).trim() : '';
        var openPanelTab = function (tabName) {
          if (els.acPanel) els.acPanel.classList.remove('collapsed');
          var tBtn = document.querySelector('.ac-panel-tab[data-panel="' + tabName + '"]');
          if (tBtn) tBtn.click();
        };
        var lastMsgOf = function (roleFilter) {
          for (var i = state.messages.length - 1; i >= 0; i--) {
            if (!roleFilter || state.messages[i].role === roleFilter) return state.messages[i];
          }
          return null;
        };
        if (action === 'newChat') { if (els.acNewChat) els.acNewChat.click(); }
        else if (action === 'newGroup') { if (els.acNewGroup) els.acNewGroup.click(); }
        else if (action === 'toggleSidebar') toggleSidebar();
        else if (action === 'toggleTheme') { if (els.acThemeBtn) els.acThemeBtn.click(); }
        else if (action === 'openMyModels') showModal('acMyModelsModal');
        else if (action === 'openAppearance') {
          if (window.AiAppearance && typeof AiAppearance.open === 'function') AiAppearance.open();
          else if (window.ACAppearance && typeof window.ACAppearance.openPanel === 'function') window.ACAppearance.openPanel();
        }
        else if (action === 'contextPreview' || action === 'openContext') { if (els.acContextPreview) els.acContextPreview.click(); }
        else if (action === 'exportChat') exportChatHistory();
        else if (action === 'selectConv' && payload) selectConversation(payload);
        else if (action === 'startRole' && payload) startWithRole(payload);
        else if (action === 'openModel') openModelModal();
        else if (action === 'openRole') openRoleModal();
        else if (action === 'genImage') generateSceneImage();
        else if (action === 'openPrompt') { if (canPickPrompt) openPromptPicker(); else showToast('当前账户无提示词库权限', 'warning'); }
        else if (action === 'compress') compressConversation();
        else if (action === 'sendText') {
          if (args && els.acInput) { els.acInput.value = args; send(); }
        }
        else if (action === 'sendAs') {
          if (!state.currentConv || !args) { showToast('用法：/sendas <角色/旁白> <内容>', 'warning'); return; }
          var sp = args.indexOf(' ');
          var speaker = sp > 0 ? args.slice(0, sp) : '旁白';
          var body = sp > 0 ? args.slice(sp + 1).trim() : args;
          api('/ai-chat/api/messages/insert', { conversation_id: state.currentConv.id, role: 'assistant', content: '【' + speaker + '】' + body })
            .then(function () { return selectConversation(state.currentConv.id); })
            .catch(function (err) { showToast(err.message || '插入失败', 'error'); });
        }
        else if (action === 'sysNote') {
          if (!state.currentConv || !args) { showToast('用法：/sys <系统提示>', 'warning'); return; }
          api('/ai-chat/api/messages/insert', { conversation_id: state.currentConv.id, role: 'system', content: args })
            .then(function () { return selectConversation(state.currentConv.id); })
            .catch(function (err) { showToast(err.message || '插入失败', 'error'); });
        }
        else if (action === 'continue') { if (els.acContinueBtn) els.acContinueBtn.click(); }
        else if (action === 'regen') {
          var regenBtn = document.querySelector('.ac-msg:last-child [data-act="regen"]');
          if (regenBtn) regenBtn.click();
          else showToast('当前没有可重新生成的回复', 'info');
        }
        else if (action === 'swipe') {
          var la = lastMsgOf('assistant');
          if (!la) { showToast('暂无可切换的回复', 'info'); return; }
          if (state.messages[0] && state.messages[0].id === la.id && state.greetingCount > 1 && !la.model) swipeGreeting(la, 1);
          else if (typeof la.id === 'number') stepSwipe(la, 1);
        }
        else if (action === 'impersonate') { if (els.acImpersonateBtn) els.acImpersonateBtn.click(); }
        else if (action === 'stop') { if (els.acStop && els.acStop.style.display !== 'none') els.acStop.click(); }
        else if (action === 'renameConv') {
          if (!state.currentConv) return;
          var newT = args || window.prompt('新会话标题：', state.currentConv.title || '');
          if (!newT) return;
          api('/ai-chat/api/conversations/rename', { id: state.currentConv.id, title: newT })
            .then(function () { state.currentConv.title = newT; els.acConvTitle.textContent = newT; renderConversations(); showToast('已重命名', 'success'); })
            .catch(function (err) { showToast(err.message, 'error'); });
        }
        else if (action === 'fork') {
          var lmFork = lastMsgOf();
          if (!state.currentConv || !lmFork) { showToast('暂无消息可分叉', 'info'); return; }
          api('/ai-chat/api/messages/fork', { message_id: lmFork.id })
            .then(function (j) { showToast('已创建新分支', 'success'); if (j && j.data && j.data.id) selectConversation(state.currentConv.id); })
            .catch(function (err) { showToast(err.message, 'error'); });
        }
        else if (action === 'openBranch') openBranchModal();
        else if (action === 'hideLast' || action === 'unhideLast') {
          var lmHide = lastMsgOf();
          if (!lmHide || typeof lmHide.id !== 'number') { showToast('暂无可操作消息', 'info'); return; }
          api('/ai-chat/api/messages/batch', { conversation_id: state.currentConv.id, message_ids: [lmHide.id], action: action === 'hideLast' ? 'hide' : 'unhide' })
            .then(function () { showToast(action === 'hideLast' ? '已对 AI 隐藏末条消息' : '已取消隐藏', 'success'); return selectConversation(state.currentConv.id); })
            .catch(function (err) { showToast(err.message, 'error'); });
        }
        else if (action === 'deleteLast') {
          var lmDel = lastMsgOf();
          if (lmDel) deleteMessage(lmDel, 'single');
        }
        else if (action === 'toggleBatch') { if (window.__acToggleBatchMode) window.__acToggleBatchMode(); }
        else if (action === 'addBookmark') {
          var lmBm = lastMsgOf();
          if (!state.currentConv || !lmBm) { showToast('暂无楼层可收藏', 'info'); return; }
          api('/ai-chat/api/bookmarks', { message_id: lmBm.id, title: args || '剧情书签' })
            .then(function () { showToast('已添加书签', 'success'); })
            .catch(function (err) { showToast(err.message, 'error'); });
        }
        else if (action === 'openBookmarks') { if (window.__acOpenBookmarksModal) window.__acOpenBookmarksModal(); }
        else if (action === 'openVars') { if (window.__acOpenVarsModal) window.__acOpenVarsModal(); }
        else if (action === 'setVar' || action === 'getVar' || action === 'incVar' || action === 'decVar' || action === 'addVar') {
          if (!state.currentConv) { showToast('请先打开会话', 'warning'); return; }
          var parts = args.split(/\s+/).filter(Boolean);
          var vKey = parts[0];
          if (!vKey) { showToast('请指定变量名', 'warning'); return; }
          fetch('/ai-chat/api/conversations/' + state.currentConv.id + '/vars', { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
            .then(function (r) { return r.json(); })
            .then(function (j) {
              var map = (j && j.data) || {};
              var curVal = map[vKey];
              if (action === 'getVar') { showToast(vKey + ' = ' + (curVal === undefined ? '（未设置）' : curVal), 'info'); return null; }
              var nextVal;
              if (action === 'setVar') nextVal = parts.slice(1).join(' ');
              else if (action === 'incVar') nextVal = (parseFloat(curVal) || 0) + 1;
              else if (action === 'decVar') nextVal = (parseFloat(curVal) || 0) - 1;
              else nextVal = (parseFloat(curVal) || 0) + (parseFloat(parts[1]) || 0);
              return api('/ai-chat/api/conversations/' + state.currentConv.id + '/vars', { key: vKey, value: nextVal })
                .then(function () { showToast('已更新 ' + vKey + ' = ' + nextVal, 'success'); });
            }).catch(function (err) { showToast(err.message || '变量操作失败', 'error'); });
        }
        else if (action === 'openNote') { openPanelTab('advanced'); if (els.acAuthorNote) els.acAuthorNote.focus(); }
        else if (action === 'openPersona') { var pb = document.getElementById('acPersonaBtn'); if (pb) pb.click(); }
        else if (action === 'openToken') openTokenModal();
        else if (action === 'openStPreset') { if (window.__acOpenStPresetModal) window.__acOpenStPresetModal(); }
        else if (action === 'openWorldBook') openPanelTab('worldbook');
        else if (action === 'triggerTest') {
          if (window.AiChatWorkshop) AiChatWorkshop.switchWorkspaceView('card-workshop');
          var si = document.getElementById('acCwSimInput');
          var sb = document.getElementById('acCwSimBtn');
          if (si) { if (args) si.value = args; si.focus(); }
          if (args && sb) sb.click();
        }
        else if (action === 'rollDice') {
          var expr = (args || '1d20').trim();
          var dm = expr.match(/^(\d{1,2})d(\d{1,4})([+-]\d{1,4})?$/i);
          if (!dm) { showToast('格式示例：/roll 2d6+3', 'warning'); return; }
          var cnt = Math.min(Math.max(parseInt(dm[1], 10), 1), 20);
          var sides = Math.min(Math.max(parseInt(dm[2], 10), 2), 1000);
          var mod = dm[3] ? parseInt(dm[3], 10) : 0;
          var rolls = []; var sum = 0;
          for (var ri = 0; ri < cnt; ri++) { var rv = 1 + Math.floor(Math.random() * sides); rolls.push(rv); sum += rv; }
          showToast(' ' + expr + ' = [' + rolls.join(', ') + ']' + (mod ? (mod > 0 ? ' + ' + mod : ' - ' + Math.abs(mod)) : '') + ' = ' + (sum + mod), 'info');
        }
        else if (action === 'pickRandom') {
          var opts = args.split(/[,，|]/).map(function (x) { return x.trim(); }).filter(Boolean);
          if (!opts.length) { showToast('格式示例：/pick 选项A,选项B,选项C', 'warning'); return; }
          showToast('随机抽中：' + opts[Math.floor(Math.random() * opts.length)], 'info');
        }
        else if (action === 'openIllust') { openPanelTab('advanced'); var ib = document.getElementById('acOpenAutoIllustFromPanel'); if (ib) ib.focus(); showToast('可在高级面板或模型弹窗内配置段间自动插图', 'info'); }
        else if (action === 'openTts') openPanelTab('memory');
        else if (action === 'toggleVn') { var vn = document.getElementById('acVnToggle'); if (vn) { vn.checked = !vn.checked; var sv = document.getElementById('acRpConfigSave'); if (sv) sv.click(); } }
        else if (action === 'toggleHud') { var hd = document.getElementById('acHudToggle'); if (hd) { hd.checked = !hd.checked; var sv2 = document.getElementById('acRpConfigSave'); if (sv2) sv2.click(); } }
        else if (action === 'translateLast') { if (window.__acTranslateLast) window.__acTranslateLast(); }
        else if (action === 'openGallery') { if (window.__acOpenGalleryModal) window.__acOpenGalleryModal(); }
        else if (action === 'openSearch') { if (window.AiChatEnhance) AiChatEnhance.toggleInChatSearch(true); }
        else if (action === 'openHelp') openHelp();
        else if (action === 'clearInput') {
          if (els.acInput) { els.acInput.value = ''; autoResizeInput(); }
          AiChatEnhance.clearPendingAttachments();
          AiChatEnhance.clearQuote();
        }
      }
    });
  }

  // ============ 聊天生图 API 设置弹窗（与 /ai-image 共享服务商与 Key） ============
  (function bindImageGenConfigModal() {
    var imgCfgData = null;

    function syncModelSelect(providerKey, selectedModel) {
      var mSel = document.getElementById('acImgCfgModelSelect');
      var mInp = document.getElementById('acImgCfgModelInput');
      if (!mSel || !imgCfgData) return;
      var p = (imgCfgData.providers || []).filter(function (x) { return x.provider_key === providerKey; })[0];
      mSel.textContent = '';
      var defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = (p && p.default_model) ? ('默认：' + p.default_model) : '使用服务商默认模型';
      mSel.appendChild(defOpt);
      var models = (p && Array.isArray(p.models)) ? p.models : [];
      models.forEach(function (md) {
        var val = typeof md === 'string' ? md : (md.id || md.name || '');
        if (!val) return;
        var opt = document.createElement('option');
        opt.value = val;
        opt.textContent = val;
        mSel.appendChild(opt);
      });
      if (selectedModel && models.some(function (md) { return (typeof md === 'string' ? md : md.id) === selectedModel; })) {
        mSel.value = selectedModel;
        if (mInp) mInp.value = '';
      } else {
        mSel.value = '';
        if (mInp && selectedModel !== undefined) mInp.value = selectedModel || '';
      }
    }

    function syncKeyLink(providerKey) {
      var link = document.getElementById('acImgKeyGetLink');
      if (!link || !imgCfgData) return;
      var p = (imgCfgData.providers || []).filter(function (x) { return x.provider_key === providerKey; })[0];
      if (p && p.api_key_url) {
        link.href = p.api_key_url;
        link.hidden = false;
      } else {
        link.hidden = true;
      }
    }

    function renderImgCfgUI(data) {
      imgCfgData = data;
      var pSel = document.getElementById('acImgCfgProvider');
      var kSel = document.getElementById('acImgKeyProvider');
      var sSel = document.getElementById('acImgCfgSize');
      var chips = document.getElementById('acImgKeyChips');
      var prefs = data.prefs || {};
      var userKeySet = {};
      (data.userKeys || []).forEach(function (k) { userKeySet[k] = true; });

      if (pSel) {
        pSel.textContent = '';
        var autoOpt = document.createElement('option');
        autoOpt.value = '';
        autoOpt.textContent = '跟随后台默认' + (data.defaultProvider ? ('（' + data.defaultProvider + '）') : '');
        pSel.appendChild(autoOpt);
        (data.providers || []).forEach(function (p) {
          var tags = [];
          if (p.has_user_key) tags.push('自有Key');
          if (!p.requires_key) tags.push('免Key');
          else if (p.enabled) tags.push('已启用');
          else tags.push('未启用');
          var opt = document.createElement('option');
          opt.value = p.provider_key;
          opt.textContent = p.name + '（' + tags.join(' / ') + '）';
          pSel.appendChild(opt);
        });
        pSel.value = prefs.provider_key || '';
      }

      if (kSel) {
        kSel.textContent = '';
        (data.providers || []).forEach(function (p) {
          var opt = document.createElement('option');
          opt.value = p.provider_key;
          opt.textContent = p.name + (userKeySet[p.provider_key] ? '已存Key' : '');
          kSel.appendChild(opt);
        });
        var pickKey = prefs.provider_key || data.defaultProvider || ((data.providers && data.providers[0] && data.providers[0].provider_key) || '');
        kSel.value = pickKey;
        syncKeyLink(pickKey);
      }

      if (sSel) {
        sSel.textContent = '';
        var presets = data.sizePresets || [{ size: '1024x1024', label: '1024×1024 正方形' }];
        presets.forEach(function (sp) {
          var val = typeof sp === 'string' ? sp : (sp.size || sp.value || '1024x1024');
          var lab = typeof sp === 'string' ? sp : (sp.label || val);
          var opt = document.createElement('option');
          opt.value = val;
          opt.textContent = lab;
          sSel.appendChild(opt);
        });
        sSel.value = prefs.size || '1024x1024';
      }

      if (chips) {
        chips.textContent = '';
        var keys = data.userKeys || [];
        if (!keys.length) {
          var none = document.createElement('span');
          none.className = 'ac-modal-hint';
          none.textContent = '暂未保存自有生图 API Key（未填时自动使用站长全局配置）';
          chips.appendChild(none);
        } else {
          keys.forEach(function (k) {
            var ch = document.createElement('span');
            ch.className = 'ac-img-key-chip';
            ch.textContent = ' ' + k;
            chips.appendChild(ch);
          });
        }
      }

      var styleEl = document.getElementById('acImgCfgStyle');
      var negEl = document.getElementById('acImgCfgNeg');
      if (styleEl) styleEl.value = prefs.style || '';
      if (negEl) negEl.value = prefs.negative_prompt || '';
      syncModelSelect(prefs.provider_key || data.defaultProvider || '', prefs.model || '');
    }

    function openImageGenConfigModal() {
      if (!canGenerateImage) { showToast('无 AI 生图权限，请先申请 imagegen.use 权限', 'error'); return; }
      fetch('/ai-chat/api/image/config', { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
        .then(function (r) { return r.json(); })
        .then(function (json) {
          if (!json.success || !json.data) throw new Error(json.error || '加载生图配置失败');
          renderImgCfgUI(json.data);
          showModal('acImageGenConfigModal');
        })
        .catch(function (err) { showToast((err && err.message) || '加载生图配置失败', 'error'); });
    }

    ['acImageGenCfgBtn', 'acPanelImgCfgBtn'].forEach(function (id) {
      var b = document.getElementById(id);
      if (b) b.addEventListener('click', openImageGenConfigModal);
    });

    var pSel = document.getElementById('acImgCfgProvider');
    if (pSel) {
      pSel.addEventListener('change', function () {
        syncModelSelect(pSel.value || (imgCfgData && imgCfgData.defaultProvider) || '', '');
      });
    }

    var kSel = document.getElementById('acImgKeyProvider');
    if (kSel) {
      kSel.addEventListener('change', function () { syncKeyLink(kSel.value); });
    }

    var saveKeyBtn = document.getElementById('acImgKeySave');
    if (saveKeyBtn) {
      saveKeyBtn.addEventListener('click', function () {
        var pk = document.getElementById('acImgKeyProvider').value;
        var ak = document.getElementById('acImgKeyInput').value.trim();
        if (!pk || !ak) { showToast('请选择服务商并填入 API Key', 'warning'); return; }
        api('/ai-chat/api/image/keys/save', { provider_key: pk, api_key: ak }).then(function () {
          document.getElementById('acImgKeyInput').value = '';
          showToast('生图 API Key 已保存（与 AI 生图工作台同步）', 'success');
          openImageGenConfigModal();
        }).catch(function (err) { showToast((err && err.message) || '保存失败', 'error'); });
      });
    }

    var delKeyBtn = document.getElementById('acImgKeyDelete');
    if (delKeyBtn) {
      delKeyBtn.addEventListener('click', function () {
        var pk = document.getElementById('acImgKeyProvider').value;
        if (!pk) return;
        if (!window.confirm('确定删除「' + pk + '」的自有生图 API Key？（AI 生图工作台也会同步删除）')) return;
        api('/ai-chat/api/image/keys/delete', { provider_key: pk }).then(function () {
          showToast('已删除生图 API Key', 'success');
          openImageGenConfigModal();
        }).catch(function (err) { showToast((err && err.message) || '删除失败', 'error'); });
      });
    }

    var saveCfgBtn = document.getElementById('acImgCfgSave');
    if (saveCfgBtn) {
      saveCfgBtn.addEventListener('click', function () {
        var mInp = document.getElementById('acImgCfgModelInput').value.trim();
        var mSel = document.getElementById('acImgCfgModelSelect').value;
        api('/ai-chat/api/image/prefs', {
          provider_key: document.getElementById('acImgCfgProvider').value,
          model: mInp || mSel || '',
          size: document.getElementById('acImgCfgSize').value,
          style: document.getElementById('acImgCfgStyle').value.trim(),
          negative_prompt: document.getElementById('acImgCfgNeg').value.trim()
        }).then(function () {
          hideModal('acImageGenConfigModal');
          showToast('聊天生图设置已保存', 'success');
        }).catch(function (err) { showToast((err && err.message) || '保存失败', 'error'); });
      });
    }
  })();

  // ============ 绑定用户头像与对话背景控件 ============
  (function bindVisualPrefControls() {
    var sideUserBox = document.getElementById('acSidebarUserBox');
    if (sideUserBox) {
      sideUserBox.addEventListener('click', function () {
        if (window.AiChatRP) AiChatRP.openPersonaModal();
      });
    }

    var myAvBtn = document.getElementById('acMyAvatarUploadBtn');
    var myAvFile = document.getElementById('acMyAvatarFile');
    if (myAvBtn && myAvFile) {
      myAvBtn.addEventListener('click', function () { myAvFile.click(); });
      myAvFile.addEventListener('change', function () {
        var file = myAvFile.files && myAvFile.files[0];
        if (!file) return;
        uploadChatMedia(file).then(function (url) {
          return saveVisualPrefs({ user_avatar: url });
        }).then(function () {
          showToast('已更新我的对话头像', 'success');
        }).catch(function (err) {
          showToast((err && err.message) || '头像上传失败', 'error');
        }).then(function () { myAvFile.value = ''; });
      });
    }

    var myAvReset = document.getElementById('acMyAvatarResetBtn');
    if (myAvReset) {
      myAvReset.addEventListener('click', function () {
        saveVisualPrefs({ user_avatar: '' }).then(function () {
          showToast('已恢复默认账号头像');
        });
      });
    }

    var pAvBtn = document.getElementById('acPersonaAvatarUploadBtn');
    var pAvFile = document.getElementById('acPersonaAvatarFile');
    var pAvInput = document.getElementById('acPersonaAvatar');
    if (pAvBtn && pAvFile && pAvInput) {
      pAvBtn.addEventListener('click', function () { pAvFile.click(); });
      pAvFile.addEventListener('change', function () {
        var file = pAvFile.files && pAvFile.files[0];
        if (!file) return;
        uploadChatMedia(file).then(function (url) {
          pAvInput.value = url;
          showToast('人设头像已上传，记得点击「保存人设」', 'success');
        }).catch(function (err) {
          showToast((err && err.message) || '上传失败', 'error');
        }).then(function () { pAvFile.value = ''; });
      });
    }

    var bgModeSel = document.getElementById('acBgModeSelect');
    if (bgModeSel) {
      bgModeSel.addEventListener('change', function () {
        saveVisualPrefs({ bg_mode: bgModeSel.value });
      });
    }

    var bgUseRoleBtn = document.getElementById('acBgUseRoleBtn');
    if (bgUseRoleBtn) {
      bgUseRoleBtn.addEventListener('click', function () {
        var role = (state.currentConv && state.currentConv.role_id)
          ? state.roles.filter(function (r) { return r.id === state.currentConv.role_id; })[0]
          : null;
        if (!role || !role.avatar) {
          showToast('当前会话角色暂无上传图片', 'warning');
          return;
        }
        saveVisualPrefs({ bg_mode: 'role', bg_url: role.avatar }).then(function () {
          showToast('已将背景设为当前角色卡图片', 'success');
        });
      });
    }

    var bgUpBtn = document.getElementById('acBgUploadBtn');
    var bgUpFile = document.getElementById('acBgUploadFile');
    if (bgUpBtn && bgUpFile) {
      bgUpBtn.addEventListener('click', function () { bgUpFile.click(); });
      bgUpFile.addEventListener('change', function () {
        var file = bgUpFile.files && bgUpFile.files[0];
        if (!file) return;
        uploadChatMedia(file).then(function (url) {
          return saveVisualPrefs({ bg_mode: 'custom', bg_url: url });
        }).then(function () {
          showToast('自定义背景已应用', 'success');
        }).catch(function (err) {
          showToast((err && err.message) || '背景上传失败', 'error');
        }).then(function () { bgUpFile.value = ''; });
      });
    }

    var bgResetBtn = document.getElementById('acBgResetBtn');
    if (bgResetBtn) {
      bgResetBtn.addEventListener('click', function () {
        saveVisualPrefs({ bg_mode: 'none', bg_url: '' }).then(function () {
          showToast('已恢复默认背景');
        });
      });
    }

    var bgOp = document.getElementById('acBgOpacity');
    var bgOpVal = document.getElementById('acBgOpacityVal');
    if (bgOp) {
      bgOp.addEventListener('input', function () {
        state.visualPrefs.bg_opacity = parseInt(bgOp.value, 10) || 24;
        if (bgOpVal) bgOpVal.textContent = state.visualPrefs.bg_opacity;
        applyChatBackground();
      });
      bgOp.addEventListener('change', function () {
        saveVisualPrefs({ bg_opacity: parseInt(bgOp.value, 10) || 24 });
      });
    }

    var bgBl = document.getElementById('acBgBlur');
    var bgBlVal = document.getElementById('acBgBlurVal');
    if (bgBl) {
      bgBl.addEventListener('input', function () {
        state.visualPrefs.bg_blur = parseInt(bgBl.value, 10) || 0;
        if (bgBlVal) bgBlVal.textContent = state.visualPrefs.bg_blur;
        applyChatBackground();
      });
      bgBl.addEventListener('change', function () {
        saveVisualPrefs({ bg_blur: parseInt(bgBl.value, 10) || 0 });
      });
    }
  })();

  // 初始化
  function probeActiveModelLatency() {
    var badge = document.getElementById('acModelLatency');
    if (!badge) return;
    api('/ai-chat/api/models/probe', { model_key: state.currentConv ? state.currentConv.model : '' })
      .then(function (json) {
        if (json && json.data && json.success) {
          badge.textContent = '● ' + json.data.latencyMs + 'ms';
          badge.classList.remove('is-err');
        } else {
          badge.textContent = '● 离线';
          badge.classList.add('is-err');
        }
      }).catch(function () {
        badge.textContent = '';
      });
  }

  function triggerAutoIllustrations(convId, messageId, anchors) {
    var styleKey = (state.advConfig && state.advConfig.auto_illust_style) || 'anime';
    (anchors || []).forEach(function (anc) {
      api('/ai-chat/api/image/illustrate', {
        conversation_id: convId,
        message_id: messageId,
        anchor_index: anc.index,
        tags: anc.tags,
        style_key: styleKey
      }).then(function (res) {
        if (!res || !res.data) return;
        if (res.quota_degraded) {
          var degSlot = document.querySelector('.ac-msg-row[data-id="' + messageId + '"] .ac-illust-slot[data-illust-idx="' + anc.index + '"]');
          if (degSlot) {
            degSlot.className = 'ac-illust-slot is-degraded';
            degSlot.innerHTML = '<div class="ac-illust-msg"> 今日免费生图配额已满</div><button type="button"class="ac-btn ac-btn-xs ac-illust-retry">配置自有 Key 或重试</button>';
          }
          return;
        }
        var taskId = res.data.taskId || res.data.task_id;
        if (!taskId) return;
        var poll = function (tries) {
          if (tries > 40) return;
          fetch('/ai-chat/api/image/status?task=' + encodeURIComponent(taskId))
            .then(function (r) { return r.json(); })
            .then(function (st) {
              var d = st && st.data;
              if (!d) return;
              if (d.status === 'success' && d.result && d.result.images && d.result.images[0]) {
                var imgUrl = d.result.images[0].url || d.result.images[0].path;
                api('/ai-chat/api/image/illustrate/complete', {
                  conversation_id: convId, message_id: messageId, anchor_index: anc.index,
                  tags: anc.tags, style_key: styleKey, task_id: taskId, image_url: imgUrl
                });
                var slot = document.querySelector('.ac-msg-row[data-id="' + messageId + '"] .ac-illust-slot[data-illust-idx="' + anc.index + '"]');
                if (slot && imgUrl) {
                  slot.className = 'ac-illust-slot is-done';
                  slot.innerHTML = '<img src="' + escapeHtml(imgUrl) + '" alt="' + escapeHtml(anc.tags) + '" loading="lazy">';
                }
              } else if (d.status === 'running' || d.status === 'pending') {
                setTimeout(function () { poll(tries + 1); }, 1800);
              }
            }).catch(function () {});
        };
        setTimeout(function () { poll(0); }, 1200);
      }).catch(function () {});
    });
  }

  // ============ 模块化 RP 规则 & 角色开局视频/互动开场编辑器 ============

  function syncRpRulesUI() {
    var r = state.rpRules || {};
    var setChk = function (id, val) { var el = document.getElementById(id); if (el) el.checked = !!val; };
    setChk('acRuleAntiRobbery', r.anti_robbery);
    setChk('acRuleAntiDeification', r.anti_deification);
    setChk('acRuleAntiRepeat', r.anti_repeat);
    setChk('acRuleDeUserCentric', r.de_user_centric);
    setChk('acRuleStoryPanels', r.story_panels);
    var pm = document.getElementById('acRulePersonMode');
    if (pm) pm.value = r.person_mode || 'auto';
  }

  function bindPhaseABExtras() {
    var quickCtx = document.getElementById('acQuickContextBtn');
    if (quickCtx) {
      quickCtx.addEventListener('click', function () {
        if (els.acContextPreview) els.acContextPreview.click();
      });
    }
    var quickBr = document.getElementById('acQuickBranchBtn');
    if (quickBr) {
      quickBr.addEventListener('click', function () {
        openBranchModal();
      });
    }
    var saveRulesBtn = document.getElementById('acRpRulesSaveBtn');
    if (saveRulesBtn) {
      saveRulesBtn.addEventListener('click', function () {
        if (!state.currentConv) { showToast('请先选择或创建会话', 'warning'); return; }
        var payload = {
          anti_robbery: !!(document.getElementById('acRuleAntiRobbery') && document.getElementById('acRuleAntiRobbery').checked),
          anti_deification: !!(document.getElementById('acRuleAntiDeification') && document.getElementById('acRuleAntiDeification').checked),
          anti_repeat: !!(document.getElementById('acRuleAntiRepeat') && document.getElementById('acRuleAntiRepeat').checked),
          de_user_centric: !!(document.getElementById('acRuleDeUserCentric') && document.getElementById('acRuleDeUserCentric').checked),
          story_panels: !!(document.getElementById('acRuleStoryPanels') && document.getElementById('acRuleStoryPanels').checked),
          person_mode: (document.getElementById('acRulePersonMode') && document.getElementById('acRulePersonMode').value) || 'auto'
        };
        api('/ai-chat/api/conversations/' + state.currentConv.id + '/rp-rules', payload)
          .then(function (json) {
            state.rpRules = (json && json.data) || payload;
            showToast('RP 规则开关已保存', 'success');
          })
          .catch(function (err) { showToast(err.message || '保存失败', 'error'); });
      });
    }

    // 角色创建弹窗：开局视频上传 + 封面上传
    var vidBtn = document.getElementById('acNewRoleVideoUploadBtn');
    var vidFile = document.getElementById('acNewRoleVideoFile');
    if (vidBtn && vidFile) {
      vidBtn.addEventListener('click', function () { vidFile.click(); });
      vidFile.addEventListener('change', function () {
        var f = vidFile.files && vidFile.files[0];
        vidFile.value = '';
        if (!f) return;
        if (f.size > 30 * 1024 * 1024) { showToast('视频文件不能超过 30MB', 'error'); return; }
        vidBtn.disabled = true;
        vidBtn.textContent = '上传中…';
        var fd = new FormData();
        fd.append('file', f);
        fetch('/ai-chat/api/media/video-upload', {
          method: 'POST',
          headers: { 'X-CSRF-Token': csrfToken, 'X-Requested-With': 'XMLHttpRequest' },
          body: fd
        }).then(function (r) { return r.json(); })
          .then(function (json) {
            if (!json.success || !json.data || !json.data.url) throw new Error(json.error || '上传失败');
            var urlEl = document.getElementById('acNewRoleVideoUrl');
            if (urlEl) urlEl.value = json.data.url;
            showToast('开局视频已上传', 'success');
          })
          .catch(function (err) { showToast(err.message || '视频上传失败', 'error'); })
          .finally(function () { vidBtn.disabled = false; vidBtn.textContent = '上传视频'; });
      });
    }

    var addOptBtn = document.getElementById('acNewRoleOpenAddCard');
    if (addOptBtn) {
      addOptBtn.addEventListener('click', function () {
        appendOpeningCardEditorRow({ title: '', image: '', desc: '', command: '' });
      });
    }
  }

  function appendOpeningCardEditorRow(item) {
    var list = document.getElementById('acNewRoleOpenCardList');
    if (!list) return;
    if (list.children.length >= 12) { showToast('最多添加 12 张互动开场卡片', 'warning'); return; }
    var row = document.createElement('div');
    row.className = 'ac-open-card-editor-row';
    row.innerHTML =
      '<div class="ac-field-row">' +
        '<input type="text" class="ac-model-input ac-oc-title" placeholder="卡片标题（如：深海热泉）" maxlength="40">' +
        '<input type="text" class="ac-model-input ac-oc-image" placeholder="配图 URL（https:// 或 /uploads/...，可选）" maxlength="1000">' +
        '<button type="button" class="ac-btn ac-btn-xs ac-btn-danger ac-oc-del">删除</button>' +
      '</div>' +
      '<input type="text" class="ac-model-input ac-oc-desc" placeholder="选中后显示的简介（可选）" maxlength="200">' +
      '<input type="text" class="ac-model-input ac-oc-cmd" placeholder="确认后挂起的指令（如：选择「深海热泉」作为初始落点）" maxlength="1000">';
    row.querySelector('.ac-oc-title').value = (item && item.title) || '';
    row.querySelector('.ac-oc-image').value = (item && item.image) || '';
    row.querySelector('.ac-oc-desc').value = (item && item.desc) || '';
    row.querySelector('.ac-oc-cmd').value = (item && item.command) || '';
    row.querySelector('.ac-oc-del').addEventListener('click', function () { row.remove(); });
    list.appendChild(row);
  }

  function collectRoleMediaExtForm() {
    var val = function (id) { var e = document.getElementById(id); return e ? String(e.value || '').trim() : ''; };
    var chk = function (id, def) { var e = document.getElementById(id); return e ? !!e.checked : def; };
    var cards = [];
    var list = document.getElementById('acNewRoleOpenCardList');
    if (list) {
      Array.prototype.slice.call(list.querySelectorAll('.ac-open-card-editor-row')).forEach(function (row, idx) {
        var title = row.querySelector('.ac-oc-title').value.trim();
        if (!title) return;
        cards.push({
          id: 'opt_' + (idx + 1),
          title: title,
          image: row.querySelector('.ac-oc-image').value.trim(),
          desc: row.querySelector('.ac-oc-desc').value.trim(),
          command: row.querySelector('.ac-oc-cmd').value.trim()
        });
      });
    }
    var openEnabled = chk('acNewRoleOpenEnabled', false) && cards.length > 0;
    return {
      intro_video_url: val('acNewRoleVideoUrl'),
      intro_video_poster: val('acNewRoleVideoPoster'),
      intro_video_autoplay: chk('acNewRoleVideoAutoplay', true) ? 1 : 0,
      intro_video_skippable: chk('acNewRoleVideoSkippable', true) ? 1 : 0,
      opening_config: openEnabled ? {
        enabled: true,
        badge: val('acNewRoleOpenBadge'),
        title: val('acNewRoleOpenTitle'),
        subtitle: val('acNewRoleOpenSubtitle'),
        notice: val('acNewRoleOpenNotice'),
        section_title: val('acNewRoleOpenSection'),
        banner_image: val('acNewRoleOpenBanner'),
        monologue_text: val('acNewRoleOpenMonologue'),
        cards: cards
      } : null
    };
  }

  function resetRoleMediaExtForm() {
    ['acNewRoleVideoUrl', 'acNewRoleVideoPoster', 'acNewRoleOpenBadge', 'acNewRoleOpenTitle',
      'acNewRoleOpenSubtitle', 'acNewRoleOpenNotice', 'acNewRoleOpenSection',
      'acNewRoleOpenBanner', 'acNewRoleOpenMonologue'].forEach(function (id) {
      var e = document.getElementById(id);
      if (e) e.value = '';
    });
    var en = document.getElementById('acNewRoleOpenEnabled');
    if (en) en.checked = false;
    var ap = document.getElementById('acNewRoleVideoAutoplay');
    if (ap) ap.checked = true;
    var sk = document.getElementById('acNewRoleVideoSkippable');
    if (sk) sk.checked = true;
    var list = document.getElementById('acNewRoleOpenCardList');
    if (list) list.innerHTML = '';
  }

  // ============ 前后端补齐设置与扩展弹窗控制器 ============
  (function bindSettingsExtAndModals() {
    var batchMode = false;
    var batchSelected = {};
    var currentGallerySource = '';
    var TR_LANG_KEY = 'ac_translate_lang';
    var TR_MODE_KEY = 'ac_translate_mode';

    function el(id) { return document.getElementById(id); }
    function escH(v) {
      return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function apiDelete(url) {
      return fetch(url, {
        method: 'DELETE',
        headers: { 'X-Requested-With': 'XMLHttpRequest', 'X-CSRF-Token': csrfToken }
      }).then(function (r) { return r.json().then(function (j) { if (!r.ok || j.error) throw new Error(j.error || '请求失败'); return j; }); });
    }
    function apiGet(url) {
      return fetch(url, { headers: { 'X-Requested-With': 'XMLHttpRequest' } })
        .then(function (r) { return r.json().then(function (j) { if (!r.ok || j.error) throw new Error(j.error || '请求失败'); return j; }); });
    }

    // ---- 1. 模型上下文画像弹窗 ----
    window.__acOpenModelProfile = function (m) {
      if (!m || !el('acModelProfileModal')) return;
      el('acMpModelId').value = m.id;
      el('acMpTitle').textContent = '模型画像：' + (m.name || m.model_key);
      showModal('acModelProfileModal');
      apiGet('/ai-chat/api/models/' + m.id + '/profile').then(function (j) {
        var p = (j.data && j.data.profile) || {};
        var inf = (j.data && j.data.inferred) || {};
        el('acMpInferred').textContent = '自动识别参考：' + (inf.contextWindow ? Math.round(inf.contextWindow / 1000) + 'K 上下文' : '默认') + (inf.supportsReasoning ? ' · 支持思考' : '');
        el('acMpContextWindow').value = p.context_window || '';
        el('acMpMaxOutput').value = p.max_output_tokens || '';
        el('acMpReasoningEffort').value = p.default_reasoning_effort || '';
        el('acMpSupportsReasoning').checked = !!p.supports_reasoning;
        el('acMpSupportsSystemInChat').checked = p.supports_system_in_chat !== 0;
      }).catch(function (err) { showToast(err.message, 'error'); });
    };
    if (el('acMpSaveBtn')) {
      el('acMpSaveBtn').addEventListener('click', function () {
        var id = parseInt(el('acMpModelId').value, 10);
        if (!id) return;
        api('/ai-chat/api/models/' + id + '/profile', {
          context_window: el('acMpContextWindow').value ? parseInt(el('acMpContextWindow').value, 10) : 0,
          max_output_tokens: el('acMpMaxOutput').value ? parseInt(el('acMpMaxOutput').value, 10) : 0,
          default_reasoning_effort: el('acMpReasoningEffort').value,
          supports_reasoning: el('acMpSupportsReasoning').checked ? 1 : 0,
          supports_system_in_chat: el('acMpSupportsSystemInChat').checked ? 1 : 0
        }).then(function () {
          showToast('模型上下文画像已保存', 'success');
          hideModal('acModelProfileModal');
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
    }

    // ---- 2. 面板快捷跳转按钮 ----
    if (el('acOpenCtxProfileFromGen')) el('acOpenCtxProfileFromGen').addEventListener('click', openTokenModal);
    if (el('acOpenUsageAuditFromPanel')) {
      el('acOpenUsageAuditFromPanel').addEventListener('click', function () {
        openTokenModal();
        var ab = el('acTmAuditBtn');
        if (ab) ab.click();
      });
    }
    if (el('acOpenWbSimFromPanel')) {
      el('acOpenWbSimFromPanel').addEventListener('click', function () {
        if (window.AiChatWorkshop) AiChatWorkshop.switchWorkspaceView('card-workshop');
        var si = el('acCwSimInput');
        if (si) setTimeout(function () { si.focus(); }, 100);
      });
    }
    if (el('acOpenSlotsFromPanel')) el('acOpenSlotsFromPanel').addEventListener('click', openSlotsToolsModal);
    if (el('acOpenUiTplFromPanel')) el('acOpenUiTplFromPanel').addEventListener('click', openUiTplModal);
    if (el('acOpenCardInspectBtn')) el('acOpenCardInspectBtn').addEventListener('click', openCardInspectModal);
    if (el('acOpenBatchIoBtn')) el('acOpenBatchIoBtn').addEventListener('click', function () { showModal('acBatchIoModal'); });
    bindRpParityEvents();
    if (el('acOpenAutoIllustFromPanel')) {
      el('acOpenAutoIllustFromPanel').addEventListener('click', function () {
        if (!state.currentConv) { showToast('请先打开会话', 'warning'); return; }
        api('/ai-chat/api/conversations/' + state.currentConv.id + '/advanced-config', { auto_illust_enabled: 1 })
          .then(function () { showToast('已为当前会话开启段间自动剧情插图', 'success'); })
          .catch(function (err) { showToast(err.message, 'error'); });
      });
    }
    if (el('acExportCharxBtn')) {
      el('acExportCharxBtn').addEventListener('click', function () {
        var rid = state.currentConv && state.currentConv.role_id;
        if (!rid) { showToast('请先选择角色开启会话', 'warning'); return; }
        window.location.href = '/ai-chat/api/roles/export?id=' + encodeURIComponent(rid) + '&format=charx';
      });
    }
    if (el('acWbVectorizeBtn')) {
      el('acWbVectorizeBtn').addEventListener('click', function () {
        if (!state.currentConv) { showToast('请先打开会话', 'warning'); return; }
        var btn = el('acWbVectorizeBtn');
        btn.disabled = true;
        api('/ai-chat/api/world-book/vectorize', { conversation_id: state.currentConv.id })
          .then(function (j) { showToast('已向量化 ' + ((j.data && j.data.indexed) || 0) + ' 条世界书', 'success'); })
          .catch(function (err) { showToast(err.message, 'error'); })
          .then(function () { btn.disabled = false; });
      });
    }

    // ---- 3. 服务端多通道 TTS 配置 ----
    var loadServerTtsConfig = function () {
      if (!el('acServerTtsProvider')) return;
      apiGet('/ai-chat/api/tts/config').then(function (j) {
        var c = j.data || {};
        el('acServerTtsProvider').value = c.driver || 'browser';
        el('acServerTtsEndpoint').value = c.endpoint || '';
        el('acServerTtsVoice').value = c.voice_id || '';
        el('acServerTtsSpeed').value = c.speed != null ? c.speed : 1.0;
        el('acServerTtsEnabled').checked = !!c.enabled;
        el('acServerTtsApiKey').placeholder = c.has_key ? '已加密配置，留空保持不变' : '可选 API Key';
      }).catch(function () { /* ignore */ });
    };
    loadServerTtsConfig();
    if (el('acServerTtsSave')) {
      el('acServerTtsSave').addEventListener('click', function () {
        api('/ai-chat/api/tts/config', {
          driver: el('acServerTtsProvider').value,
          endpoint: el('acServerTtsEndpoint').value.trim(),
          api_key: el('acServerTtsApiKey').value.trim(),
          voice_id: el('acServerTtsVoice').value.trim(),
          speed: parseFloat(el('acServerTtsSpeed').value) || 1.0,
          enabled: el('acServerTtsEnabled').checked ? 1 : 0
        }).then(function () {
          el('acServerTtsApiKey').value = '';
          showToast('服务端语音配置已保存', 'success');
          loadServerTtsConfig();
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
    }
    if (el('acServerTtsTest')) {
      el('acServerTtsTest').addEventListener('click', function () {
        fetch('/ai-chat/api/tts/synthesize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken, 'X-Requested-With': 'XMLHttpRequest' },
          body: JSON.stringify({
            text: '你好，这是一段语音合成试听测试。',
            role_id: state.currentConv ? state.currentConv.role_id : 0,
            voice_id: el('acServerTtsVoice').value.trim(),
            speed: parseFloat(el('acServerTtsSpeed').value) || 1.0
          })
        }).then(function (r) {
          var ct = (r.headers.get('Content-Type') || '').toLowerCase();
          if (ct.indexOf('audio/') === 0) {
            return r.blob().then(function (blob) {
              var url = URL.createObjectURL(blob);
              var audio = new Audio(url);
              audio.onended = function () { URL.revokeObjectURL(url); };
              audio.play();
              showToast('正在播放服务端 TTS 试听', 'success');
            });
          }
          return r.json().then(function (j) {
            showToast(j.reason || '已回退浏览器内置朗读', 'info');
          });
        }).catch(function (err) { showToast(err.message || '试听失败', 'error'); });
      });
    }

    // ---- 4. 消息翻译设置与非破坏性渲染 ----
    if (el('acTranslateLang')) {
      el('acTranslateLang').value = localStorage.getItem(TR_LANG_KEY) || 'zh-CN';
      el('acTranslateLang').addEventListener('change', function () { localStorage.setItem(TR_LANG_KEY, this.value); });
    }
    if (el('acTranslateMode')) {
      el('acTranslateMode').value = localStorage.getItem(TR_MODE_KEY) || 'bilingual';
      el('acTranslateMode').addEventListener('change', function () {
        localStorage.setItem(TR_MODE_KEY, this.value);
        document.querySelectorAll('.ac-msg.is-tr-only').forEach(function (n) { n.classList.remove('is-tr-only'); });
      });
    }
    var translateLast = function () {
      var target = null;
      for (var i = state.messages.length - 1; i >= 0; i--) {
        if (state.messages[i].role === 'assistant' && typeof state.messages[i].id === 'number') { target = state.messages[i]; break; }
      }
      if (!target) { showToast('暂无可翻译的 AI 回复', 'info'); return; }
      var lang = (el('acTranslateLang') && el('acTranslateLang').value) || 'zh-CN';
      var mode = (el('acTranslateMode') && el('acTranslateMode').value) || 'bilingual';
      showToast('翻译中…', 'info');
      api('/ai-chat/api/messages/' + target.id + '/translate', { target_lang: lang }).then(function (j) {
        var tr = (j.data && j.data.translated_text) || '';
        if (!tr) { showToast('未返回译文', 'warning'); return; }
        var msgEl = document.querySelector('.ac-msg[data-msg-id="' + target.id + '"]');
        if (msgEl) {
          var box = msgEl.querySelector('.ac-msg-translation');
          if (!box) {
            box = document.createElement('div');
            box.className = 'ac-msg-translation';
            msgEl.appendChild(box);
          }
          box.innerHTML = '<small>译文 · ' + escH(lang) + '</small>' + escH(tr);
          msgEl.classList.toggle('is-tr-only', mode === 'translated');
        }
        showToast('翻译完成', 'success');
      }).catch(function (err) { showToast(err.message, 'error'); });
    };
    window.__acTranslateLast = translateLast;
    if (el('acTranslateLastBtn')) el('acTranslateLastBtn').addEventListener('click', translateLast);

    // ---- 5. 会话变量弹窗 ----
    var loadVars = function () {
      if (!state.currentConv) { showToast('请先打开会话', 'warning'); return; }
      apiGet('/ai-chat/api/conversations/' + state.currentConv.id + '/vars').then(function (j) {
        var map = j.data || {};
        var keys = Object.keys(map);
        var wrap = el('acVarsList');
        if (!wrap) return;
        if (!keys.length) { wrap.innerHTML = '<p class="ac-modal-hint">暂无变量，上方输入键值即可添加。</p>'; return; }
        wrap.innerHTML = '';
        keys.forEach(function (k) {
          var row = document.createElement('div');
          row.className = 'ac-ext-row';
          row.innerHTML = '<div class="ac-ext-row-main"><strong>' + escH(k) + '</strong><small>' + escH(map[k]) + '</small></div>';
          var acts = document.createElement('div');
          acts.className = 'ac-ext-row-actions';
          var ed = document.createElement('button');
          ed.type = 'button'; ed.className = 'ac-btn ac-btn-xs'; ed.textContent = '编辑';
          ed.addEventListener('click', function () { el('acVarKeyInput').value = k; el('acVarValInput').value = String(map[k]); });
          var rm = document.createElement('button');
          rm.type = 'button'; rm.className = 'ac-btn ac-btn-xs ac-btn-danger'; rm.textContent = '删除';
          rm.addEventListener('click', function () {
            apiDelete('/ai-chat/api/conversations/' + state.currentConv.id + '/vars/' + encodeURIComponent(k)).then(loadVars).catch(function (err) { showToast(err.message, 'error'); });
          });
          acts.appendChild(ed); acts.appendChild(rm);
          row.appendChild(acts); wrap.appendChild(row);
        });
      }).catch(function (err) { showToast(err.message, 'error'); });
    };
    window.__acOpenVarsModal = function () { showModal('acVarsModal'); loadVars(); };
    if (el('acOpenVarsBtn')) el('acOpenVarsBtn').addEventListener('click', window.__acOpenVarsModal);
    if (el('acVarSaveBtn')) {
      el('acVarSaveBtn').addEventListener('click', function () {
        if (!state.currentConv) return;
        var k = el('acVarKeyInput').value.trim();
        var v = el('acVarValInput').value;
        if (!k) { showToast('变量名不能为空', 'warning'); return; }
        api('/ai-chat/api/conversations/' + state.currentConv.id + '/vars', { key: k, value: v }).then(function () {
          el('acVarKeyInput').value = ''; el('acVarValInput').value = '';
          showToast('变量已保存', 'success'); loadVars();
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
    }

    // ---- 6. 楼层命名书签弹窗 ----
    var loadBookmarks = function () {
      if (!state.currentConv) { showToast('请先打开会话', 'warning'); return; }
      apiGet('/ai-chat/api/bookmarks?conversation_id=' + state.currentConv.id).then(function (j) {
        var rows = j.data || [];
        var wrap = el('acBookmarksList');
        if (!wrap) return;
        if (!rows.length) { wrap.innerHTML = '<p class="ac-modal-hint">暂无书签，可在上方收藏最新楼层。</p>'; return; }
        wrap.innerHTML = '';
        rows.forEach(function (b) {
          var row = document.createElement('div');
          row.className = 'ac-ext-row';
          row.innerHTML = '<div class="ac-ext-row-main"><strong>' + escH(b.title) + '</strong><small>' + escH((b.note ? b.note + ' · ' : '') + (b.excerpt || '')) + '</small></div>';
          var acts = document.createElement('div');
          acts.className = 'ac-ext-row-actions';
          var jmp = document.createElement('button');
          jmp.type = 'button'; jmp.className = 'ac-btn ac-btn-xs ac-btn-primary'; jmp.textContent = '定位';
          jmp.addEventListener('click', function () {
            hideModal('acBookmarksModal');
            if (window.AiChatEnhance) AiChatEnhance.scrollToMessage(b.message_id);
          });
          var rm = document.createElement('button');
          rm.type = 'button'; rm.className = 'ac-btn ac-btn-xs ac-btn-danger'; rm.textContent = '删除';
          rm.addEventListener('click', function () {
            apiDelete('/ai-chat/api/bookmarks/' + b.id).then(loadBookmarks).catch(function (err) { showToast(err.message, 'error'); });
          });
          acts.appendChild(jmp); acts.appendChild(rm);
          row.appendChild(acts); wrap.appendChild(row);
        });
      }).catch(function (err) { showToast(err.message, 'error'); });
    };
    window.__acOpenBookmarksModal = function () { showModal('acBookmarksModal'); loadBookmarks(); };
    if (el('acOpenBookmarksBtn')) el('acOpenBookmarksBtn').addEventListener('click', window.__acOpenBookmarksModal);
    if (el('acBmAddLastBtn')) {
      el('acBmAddLastBtn').addEventListener('click', function () {
        if (!state.currentConv || !state.messages.length) { showToast('当前没有可收藏楼层', 'info'); return; }
        var last = state.messages[state.messages.length - 1];
        api('/ai-chat/api/bookmarks', {
          message_id: last.id,
          title: el('acBmTitleInput').value.trim() || '剧情书签',
          note: el('acBmNoteInput').value.trim()
        }).then(function () {
          el('acBmTitleInput').value = ''; el('acBmNoteInput').value = '';
          showToast('书签已添加', 'success'); loadBookmarks();
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
    }

    // ---- 7. Quick Replies 快捷栏与管理弹窗 ----
    var refreshQuickReplies = function () {
      var bar = el('acQuickRepliesBar');
      if (!bar) return;
      var rid = (state.currentConv && state.currentConv.role_id) || 0;
      apiGet('/ai-chat/api/quick-replies?role_id=' + rid).then(function (j) {
        var sets = j.data || [];
        var flat = [];
        sets.forEach(function (s) {
          if (s.enabled === 0) return;
          (s.items || []).forEach(function (it) { if (it && it.label && it.message) flat.push(it); });
        });
        if (!flat.length) { bar.hidden = true; bar.innerHTML = ''; return; }
        bar.hidden = false; bar.innerHTML = '';
        flat.slice(0, 20).forEach(function (it) {
          var btn = document.createElement('button');
          btn.type = 'button'; btn.className = 'ac-qr-chip'; btn.textContent = it.label;
          btn.title = it.message;
          btn.addEventListener('click', function () {
            if (!els.acInput) return;
            els.acInput.value = it.message;
            send();
          });
          bar.appendChild(btn);
        });
      }).catch(function () { bar.hidden = true; });
    };
    window.__acRefreshQuickReplies = refreshQuickReplies;
    var loadQrSets = function () {
      var rid = (state.currentConv && state.currentConv.role_id) || 0;
      apiGet('/ai-chat/api/quick-replies?role_id=' + rid).then(function (j) {
        var sets = j.data || [];
        var wrap = el('acQrSetList');
        if (!wrap) return;
        if (!sets.length) { wrap.innerHTML = '<p class="ac-modal-hint">暂无快捷回复组。</p>'; return; }
        wrap.innerHTML = '';
        sets.forEach(function (s) {
          var row = document.createElement('div');
          row.className = 'ac-ext-row';
          row.innerHTML = '<div class="ac-ext-row-main"><strong>' + escH(s.set_name) + '</strong><small>' + escH((s.scope === 'role' ? '当前角色' : '全局') + ' · ' + ((s.items && s.items.length) || 0) + ' 个按钮') + '</small></div>';
          var acts = document.createElement('div');
          acts.className = 'ac-ext-row-actions';
          var ed = document.createElement('button');
          ed.type = 'button'; ed.className = 'ac-btn ac-btn-xs'; ed.textContent = '编辑';
          ed.addEventListener('click', function () {
            el('acQrSetId').value = s.id;
            el('acQrSetName').value = s.set_name || '';
            el('acQrScope').value = s.scope || 'global';
            el('acQrItemsInput').value = (s.items || []).map(function (it) { return it.label + ' | ' + it.message; }).join('\n');
          });
          var rm = document.createElement('button');
          rm.type = 'button'; rm.className = 'ac-btn ac-btn-xs ac-btn-danger'; rm.textContent = '删除';
          rm.addEventListener('click', function () {
            apiDelete('/ai-chat/api/quick-replies/' + s.id).then(function () { loadQrSets(); refreshQuickReplies(); }).catch(function (err) { showToast(err.message, 'error'); });
          });
          acts.appendChild(ed); acts.appendChild(rm);
          row.appendChild(acts); wrap.appendChild(row);
        });
      }).catch(function (err) { showToast(err.message, 'error'); });
    };
    if (el('acOpenQrBtn')) el('acOpenQrBtn').addEventListener('click', function () { showModal('acQrModal'); loadQrSets(); });
    if (el('acQrResetFormBtn')) el('acQrResetFormBtn').addEventListener('click', function () { el('acQrSetId').value = ''; el('acQrSetName').value = ''; el('acQrItemsInput').value = ''; });
    if (el('acQrSaveBtn')) {
      el('acQrSaveBtn').addEventListener('click', function () {
        var name = el('acQrSetName').value.trim();
        var items = el('acQrItemsInput').value.split('\n').map(function (line) {
          var p = line.split('|');
          var label = (p[0] || '').trim();
          var message = (p.slice(1).join('|') || label).trim();
          return label ? { label: label, message: message } : null;
        }).filter(Boolean);
        if (!name || !items.length) { showToast('请填写组名和至少一条按钮', 'warning'); return; }
        api('/ai-chat/api/quick-replies', {
          id: parseInt(el('acQrSetId').value, 10) || undefined,
          set_name: name,
          scope: el('acQrScope').value,
          role_id: (state.currentConv && state.currentConv.role_id) || 0,
          items: items
        }).then(function () {
          showToast('快捷回复组已保存', 'success');
          el('acQrSetId').value = ''; el('acQrSetName').value = ''; el('acQrItemsInput').value = '';
          loadQrSets(); refreshQuickReplies();
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
    }
    if (el('acQrImportFileBtn')) el('acQrImportFileBtn').addEventListener('click', function () { el('acQrImportFile').click(); });
    if (el('acQrImportFile')) {
      el('acQrImportFile').addEventListener('change', function () {
        var f = this.files && this.files[0];
        if (!f) return;
        var fr = new FileReader();
        fr.onload = function () { el('acQrImportJson').value = String(fr.result || ''); };
        fr.readAsText(f);
      });
    }
    if (el('acQrImportBtn')) {
      el('acQrImportBtn').addEventListener('click', function () {
        var raw = el('acQrImportJson').value.trim();
        if (!raw) { showToast('请先粘贴或选择 JSON', 'warning'); return; }
        var parsed;
        try { parsed = JSON.parse(raw); } catch (e) { showToast('JSON 格式有误', 'error'); return; }
        api('/ai-chat/api/quick-replies/import', { qr_json: parsed, scope: el('acQrScope').value, role_id: (state.currentConv && state.currentConv.role_id) || 0 })
          .then(function () { showToast('ST Quick Replies 已导入', 'success'); el('acQrImportJson').value = ''; loadQrSets(); refreshQuickReplies(); })
          .catch(function (err) { showToast(err.message, 'error'); });
      });
    }

    // ---- 8. ST 预设与 PromptManager 弹窗 ----
    var loadStPresets = function () {
      apiGet('/ai-chat/api/st-presets').then(function (j) {
        var rows = j.data || [];
        var wrap = el('acStPresetList');
        if (!wrap) return;
        if (!rows.length) { wrap.innerHTML = '<p class="ac-modal-hint">暂无已导入的 SillyTavern 预设。</p>'; return; }
        wrap.innerHTML = '';
        rows.forEach(function (p) {
          var row = document.createElement('div');
          row.className = 'ac-ext-row';
          row.innerHTML = '<div class="ac-ext-row-main"><strong>' + escH(p.name) + '</strong><small>' + ((p.prompts && p.prompts.length) || 0) + ' 个 Prompt 块</small></div>';
          var acts = document.createElement('div');
          acts.className = 'ac-ext-row-actions';
          var view = document.createElement('button');
          view.type = 'button'; view.className = 'ac-btn ac-btn-xs'; view.textContent = '查看/预算';
          view.addEventListener('click', function () {
            var det = el('acStPresetDetail');
            if (!det) return;
            det.hidden = false;
            var html = '<strong>' + escH(p.name) + ' — Prompt 块明细</strong>';
            (p.prompts || []).forEach(function (it) {
              html += '<div class="ac-cw-sim-item"><span>' + (it.enabled ? '● ' : '○ ') + escH(it.name || it.identifier) + '</span><span>' + escH(it.role || 'system') + ' · ' + ((it.content || '').length) + '字</span></div>';
            });
            det.innerHTML = html;
          });
          var applyBtn = document.createElement('button');
          applyBtn.type = 'button'; applyBtn.className = 'ac-btn ac-btn-xs ac-btn-primary'; applyBtn.textContent = '应用采样';
          applyBtn.addEventListener('click', function () {
            var s = p.sampler || {};
            if (s.temperature != null) setSlider('acGenTemp', 'acGenTempVal', s.temperature);
            if (s.top_p != null) setSlider('acGenTopP', 'acGenTopPVal', s.top_p);
            if (s.top_k != null) setSlider('acGenTopK', 'acGenTopKVal', s.top_k);
            if (s.min_p != null) setSlider('acGenMinP', 'acGenMinPVal', s.min_p);
            if (s.top_a != null) setSlider('acGenTopA', 'acGenTopAVal', s.top_a);
            if (s.repetition_penalty != null) setSlider('acGenRepPen', 'acGenRepPenVal', s.repetition_penalty);
            showToast('已填充采样参数到生成面板，点「保存参数到会话」生效', 'success');
          });
          var rm = document.createElement('button');
          rm.type = 'button'; rm.className = 'ac-btn ac-btn-xs ac-btn-danger'; rm.textContent = '删除';
          rm.addEventListener('click', function () {
            apiDelete('/ai-chat/api/st-presets/' + p.id).then(loadStPresets).catch(function (err) { showToast(err.message, 'error'); });
          });
          acts.appendChild(view); acts.appendChild(applyBtn); acts.appendChild(rm);
          row.appendChild(acts); wrap.appendChild(row);
        });
      }).catch(function (err) { showToast(err.message, 'error'); });
    };
    window.__acOpenStPresetModal = function () { showModal('acStPresetModal'); loadStPresets(); };
    if (el('acOpenStPresetBtn')) el('acOpenStPresetBtn').addEventListener('click', window.__acOpenStPresetModal);
    if (el('acStPresetFileBtn')) el('acStPresetFileBtn').addEventListener('click', function () { el('acStPresetFile').click(); });
    if (el('acStPresetFile')) {
      el('acStPresetFile').addEventListener('change', function () {
        var f = this.files && this.files[0];
        if (!f) return;
        if (!el('acStPresetName').value.trim()) el('acStPresetName').value = f.name.replace(/\.json$/i, '');
        var fr = new FileReader();
        fr.onload = function () { el('acStPresetJson').value = String(fr.result || ''); };
        fr.readAsText(f);
      });
    }
    if (el('acStPresetImportBtn')) {
      el('acStPresetImportBtn').addEventListener('click', function () {
        var raw = el('acStPresetJson').value.trim();
        if (!raw) { showToast('请先粘贴或选择 ST 预设 JSON', 'warning'); return; }
        api('/ai-chat/api/st-presets/import', {
          name: el('acStPresetName').value.trim() || undefined,
          preset_json: raw,
          model_key: state.currentConv ? state.currentConv.model : ''
        }).then(function (j) {
          showToast('ST 预设已导入（总预算约 ' + ((j.budget && j.budget.totalTokens) || 0) + ' tok）', 'success');
          el('acStPresetJson').value = '';
          loadStPresets();
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
    }

    // ---- 9. 表情差分立绘弹窗 ----
    var loadExpressions = function () {
      var rid = state.currentConv && state.currentConv.role_id;
      if (!rid) { showToast('请先选择角色开启会话', 'warning'); return; }
      apiGet('/ai-chat/api/roles/' + rid + '/expressions').then(function (j) {
        var rows = j.data || [];
        var grid = el('acExprGrid');
        if (!grid) return;
        if (!rows.length) { grid.innerHTML = '<p class="ac-modal-hint">暂无表情差分，上方输入情绪标识与图片 URL 即可添加。</p>'; return; }
        grid.innerHTML = '';
        rows.forEach(function (it) {
          var card = document.createElement('div');
          card.className = 'ac-expr-card';
          card.innerHTML = '<img src="' + escH(it.image_url) + '" alt="' + escH(it.emotion_key) + '"><div class="ac-expr-meta"><strong>' + escH(it.label || it.emotion_key) + '</strong><span>' + escH(it.emotion_key) + '</span></div>';
          var rm = document.createElement('button');
          rm.type = 'button'; rm.className = 'ac-btn ac-btn-xs ac-btn-danger'; rm.textContent = '删除'; rm.style.margin = '0 6px 6px';
          rm.addEventListener('click', function () {
            apiDelete('/ai-chat/api/roles/' + rid + '/expressions/' + encodeURIComponent(it.emotion_key)).then(loadExpressions).catch(function (err) { showToast(err.message, 'error'); });
          });
          card.appendChild(rm);
          grid.appendChild(card);
        });
      }).catch(function (err) { showToast(err.message, 'error'); });
    };
    if (el('acOpenExpressionsBtn')) {
      el('acOpenExpressionsBtn').addEventListener('click', function () {
        if (!state.currentConv || !state.currentConv.role_id) { showToast('请先选择角色开启会话', 'warning'); return; }
        showModal('acExpressionsModal'); loadExpressions();
      });
    }
    if (el('acExprSaveBtn')) {
      el('acExprSaveBtn').addEventListener('click', function () {
        var rid = state.currentConv && state.currentConv.role_id;
        if (!rid) return;
        api('/ai-chat/api/roles/' + rid + '/expressions', {
          emotion_key: el('acExprKeyInput').value.trim(),
          label: el('acExprLabelInput').value.trim(),
          image_url: el('acExprUrlInput').value.trim()
        }).then(function () {
          el('acExprKeyInput').value = ''; el('acExprLabelInput').value = ''; el('acExprUrlInput').value = '';
          showToast('表情立绘已保存', 'success'); loadExpressions();
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
    }

    // ---- 10. 统一资产图库弹窗 ----
    var loadGallery = function (src) {
      currentGallerySource = src || '';
      apiGet('/ai-chat/api/gallery' + (currentGallerySource ? ('?source=' + encodeURIComponent(currentGallerySource)) : '')).then(function (j) {
        var rows = j.data || [];
        var grid = el('acGalleryGrid');
        if (!grid) return;
        if (!rows.length) { grid.innerHTML = '<p class="ac-modal-hint">暂无匹配资产。</p>'; return; }
        grid.innerHTML = '';
        rows.forEach(function (it) {
          var card = document.createElement('div');
          card.className = 'ac-gallery-card';
          card.innerHTML = '<img src="' + escH(it.url) + '" alt="" loading="lazy"><div class="ac-gallery-meta"><span>' + escH(it.label || it.source) + '</span><div class="ac-gallery-actions"></div></div>';
          var actBox = card.querySelector('.ac-gallery-actions');
          var bgBtn = document.createElement('button');
          bgBtn.type = 'button'; bgBtn.className = 'ac-btn ac-btn-xs ac-btn-primary'; bgBtn.textContent = '设为背景';
          bgBtn.addEventListener('click', function () {
            document.documentElement.style.setProperty('--ac-custom-bg', 'url("' + String(it.url).replace(/"/g, '') + '")');
            var chatBg = el('acApp');
            if (chatBg) chatBg.style.backgroundImage = 'url("' + String(it.url).replace(/"/g, '') + '")';
            showToast('已应用为对话背景预览', 'success');
          });
          var cpBtn = document.createElement('button');
          cpBtn.type = 'button'; cpBtn.className = 'ac-btn ac-btn-xs'; cpBtn.textContent = '复制';
          cpBtn.addEventListener('click', function () {
            if (navigator.clipboard) navigator.clipboard.writeText(it.url);
            showToast('已复制图片 URL', 'success');
          });
          actBox.appendChild(bgBtn); actBox.appendChild(cpBtn);
          grid.appendChild(card);
        });
      }).catch(function (err) { showToast(err.message, 'error'); });
    };
    window.__acOpenGalleryModal = function () { showModal('acGalleryModal'); loadGallery(''); };
    if (el('acOpenGalleryBtn')) el('acOpenGalleryBtn').addEventListener('click', window.__acOpenGalleryModal);
    if (el('acGalleryFilters')) {
      el('acGalleryFilters').addEventListener('click', function (e) {
        var btn = e.target.closest('[data-gal-src]');
        if (!btn) return;
        el('acGalleryFilters').querySelectorAll('button').forEach(function (b) { b.classList.remove('ac-btn-primary'); });
        btn.classList.add('ac-btn-primary');
        loadGallery(btn.getAttribute('data-gal-src'));
      });
    }

    // ---- 11. 数据查重清理与全量导出 ----
    var scanData = function () {
      var box = el('acDataMgrStats');
      if (box) box.textContent = '扫描中…';
      apiGet('/ai-chat/api/data-manager/scan').then(function (j) {
        var d = j.data || {};
        var counts = d.counts || d;
        var dups = d.duplicates || {};
        if (!box) return;
        box.innerHTML =
          '<div class="ac-dm-stat"><span>角色卡</span><strong>' + (counts.roles || 0) + '</strong></div>' +
          '<div class="ac-dm-stat"><span>会话</span><strong>' + (counts.conversations || 0) + '</strong></div>' +
          '<div class="ac-dm-stat"><span>消息</span><strong>' + (counts.messages || 0) + '</strong></div>' +
          '<div class="ac-dm-stat"><span>可清理重复项</span><strong>' + ((dups.roles || 0) + (dups.worldBook || 0) + (dups.presets || 0)) + '</strong></div>';
      }).catch(function (err) { if (box) box.textContent = '扫描失败：' + err.message; });
    };
    if (el('acOpenDataMgrBtn')) el('acOpenDataMgrBtn').addEventListener('click', function () { showModal('acDataMgrModal'); scanData(); });
    if (el('acDmRescanBtn')) el('acDmRescanBtn').addEventListener('click', scanData);
    if (el('acDmCleanupBtn')) {
      el('acDmCleanupBtn').addEventListener('click', function () {
        if (!window.confirm('确认安全清理重复角色卡/世界书条目？')) return;
        api('/ai-chat/api/data-manager/cleanup', {}).then(function () {
          showToast('重复项已清理', 'success'); scanData();
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
    }
    if (el('acDmExportAllBtn')) el('acDmExportAllBtn').addEventListener('click', function () { window.location.href = '/ai-chat/api/data-manager/export-all'; });

    // ---- 12. 消息多选批量编辑 ----
    var updateBatchCount = function () {
      var n = Object.keys(batchSelected).filter(function (k) { return batchSelected[k]; }).length;
      if (el('acBatchCount')) el('acBatchCount').textContent = '已选 ' + n + ' 条';
    };
    var toggleBatchMode = function (forceVal) {
      batchMode = forceVal !== undefined ? !!forceVal : !batchMode;
      batchSelected = {};
      var msgBox = els.acMessages;
      var bar = el('acBatchBar');
      if (msgBox) msgBox.classList.toggle('ac-batch-mode', batchMode);
      if (bar) bar.hidden = !batchMode;
      document.querySelectorAll('.ac-msg').forEach(function (node) {
        node.classList.remove('is-batch-selected');
        var oldChk = node.querySelector('.ac-msg-batch-chk');
        if (batchMode && !oldChk) {
          var mid = node.getAttribute('data-msg-id');
          if (!mid) return;
          var chk = document.createElement('input');
          chk.type = 'checkbox'; chk.className = 'ac-msg-batch-chk';
          chk.addEventListener('click', function (ev) {
            ev.stopPropagation();
            batchSelected[mid] = chk.checked;
            node.classList.toggle('is-batch-selected', chk.checked);
            updateBatchCount();
          });
          node.insertBefore(chk, node.firstChild);
        } else if (!batchMode && oldChk) {
          oldChk.remove();
        }
      });
      updateBatchCount();
    };
    window.__acToggleBatchMode = toggleBatchMode;
    if (el('acToggleBatchBtn')) el('acToggleBatchBtn').addEventListener('click', function () { toggleBatchMode(); });
    if (el('acBatchExitBtn')) el('acBatchExitBtn').addEventListener('click', function () { toggleBatchMode(false); });
    if (el('acBatchSelectAll')) {
      el('acBatchSelectAll').addEventListener('click', function () {
        document.querySelectorAll('.ac-msg .ac-msg-batch-chk').forEach(function (chk) {
          var node = chk.closest('.ac-msg');
          var mid = node && node.getAttribute('data-msg-id');
          if (!mid) return;
          chk.checked = true; batchSelected[mid] = true; node.classList.add('is-batch-selected');
        });
        updateBatchCount();
      });
    }
    var runBatch = function (action) {
      if (!state.currentConv) return;
      var ids = Object.keys(batchSelected).filter(function (k) { return batchSelected[k]; }).map(function (k) { return parseInt(k, 10); }).filter(Boolean);
      if (!ids.length) { showToast('请先勾选至少一条消息', 'warning'); return; }
      if (action === 'delete' && !window.confirm('确定批量删除选中的 ' + ids.length + ' 条消息？')) return;
      api('/ai-chat/api/messages/batch', { conversation_id: state.currentConv.id, message_ids: ids, action: action }).then(function (j) {
        if (action === 'export') {
          var blob = new Blob([(j.data && j.data.markdown) || ''], { type: 'text/markdown;charset=utf-8' });
          var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'selected-messages.md'; a.click();
          showToast('已导出选中消息 MD', 'success');
          return;
        }
        showToast('批量操作完成（' + ((j.data && j.data.count) || ids.length) + ' 条）', 'success');
        toggleBatchMode(false);
        selectConversation(state.currentConv.id);
      }).catch(function (err) { showToast(err.message, 'error'); });
    };
    if (el('acBatchHideBtn')) el('acBatchHideBtn').addEventListener('click', function () { runBatch('hide'); });
    if (el('acBatchUnhideBtn')) el('acBatchUnhideBtn').addEventListener('click', function () { runBatch('unhide'); });
    if (el('acBatchExportBtn')) el('acBatchExportBtn').addEventListener('click', function () { runBatch('export'); });
    if (el('acBatchDeleteBtn')) el('acBatchDeleteBtn').addEventListener('click', function () { runBatch('delete'); });
  })();

  bindPhaseABExtras();

  // ============ RP-Hub 全功能对齐：虚拟宿主桥、双模式变量分析、五槽位工具、卡内资源、批量导出演示 ============

  var currentVarEditKey = '';

  function rpApiGet(url) {
    return csrfFetch(url, { method: 'GET' });
  }

  function syncStyleFilterUI() {
    var adv = state.advConfig || {};
    var chk = document.getElementById('acStyleFilterToggle');
    var custom = document.getElementById('acStyleFilterCustom');
    if (chk) chk.checked = adv.style_filter_enabled !== 0;
    if (custom) custom.value = adv.style_filter_custom_words || '';
  }

  function renderActiveUiStateCards() {
    var box = document.getElementById('acUiStateCards');
    if (!box || !window.AiChatUiCards) return;
    var templates = (state.effectiveUiTemplates && state.effectiveUiTemplates.length)
      ? state.effectiveUiTemplates
      : (state.uiTemplates || []);
    // 若角色卡自带启用模板且尚未初始化 state.uiStates，用其 default_vars_json 渲染以便开局即见星舆地球仪等面板
    var statesToShow = Object.assign({}, state.uiStates || {});
    templates.forEach(function (t) {
      if (t && t.source === 'card' && t.enabled !== 0 && !statesToShow[t.template_key]) {
        try { statesToShow[t.template_key] = JSON.parse(t.default_vars_json || '{}'); } catch (e) { statesToShow[t.template_key] = {}; }
      }
    });
    if (!Object.keys(statesToShow).length) {
      box.innerHTML = '';
      box.hidden = true;
      return;
    }
    AiChatUiCards.renderCardsContainer(box, statesToShow, templates, function (actText) {
      if (window.AiChatHtmlCard && typeof AiChatHtmlCard.setPendingInteraction === 'function') {
        AiChatHtmlCard.setPendingInteraction(actText, '状态卡');
        showToast('已挂起行动指令，点发送生效', 'info');
      } else {
        var inp = document.getElementById('acInput');
        if (inp) { inp.value = actText; inp.focus(); }
      }
    }, {
      chatIndex: state.messages.length ? state.messages.length - 1 : -1,
      onReanalyze: function () { triggerReanalyzeLatestMessage(); },
      onEditJson: function (k, vars) { openVarEditModal(k, vars); }
    });
  }

  function buildVirtualHostSnapshot(meta) {
    if (!state.currentConv) return null;
    var roleObj = state.currentConv.role_id
      ? state.roles.filter(function (r) { return r.id === state.currentConv.role_id; })[0]
      : null;
    var wi = [];
    // 1. 角色卡世界书映射为 scope:'character'（保留 comment 供卡内校验如 S01｜常驻｜造物主的席位）
    (state.roleWorldBook || []).forEach(function (e) {
      if (!e) return;
      wi.push({
        scope: 'character',
        comment: String(e.comment || e.name || e.key || ''),
        keys: String(e.key || '').split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean),
        content: e.content || '',
        constant: !!e.constant,
        enabled: e.enabled !== 0
      });
    });
    // 2. 权威分支 <dw_lore> 条目（前缀 [创世纪::本局::分类] 名称）
    if (state.dwLoreSnapshot && Array.isArray(state.dwLoreSnapshot.entries)) {
      state.dwLoreSnapshot.entries.forEach(function (de) {
        if (!de) return;
        wi.push({
          scope: 'character',
          comment: de.comment || ('[创世纪::本局::' + de.category + '] ' + de.name),
          keys: Array.isArray(de.keys) ? de.keys : [],
          content: de.content || '',
          constant: !!de.constant,
          enabled: true
        });
      });
    }
    // 3. 会话/全局世界书映射为 scope:'global'
    (state.worldBook || []).forEach(function (e) {
      if (!e) return;
      wi.push({
        scope: 'global',
        comment: String(e.comment || e.key || ''),
        keys: String(e.key || '').split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean),
        content: e.content || '',
        constant: !!e.constant,
        enabled: e.enabled !== 0
      });
    });
    return {
      currentCharacter: roleObj
        ? { id: roleObj.id, name: roleObj.name }
        : (state.currentConv.role_id
          ? { id: state.currentConv.role_id, name: state.currentConv.title || ('Role #' + state.currentConv.role_id) }
          : null),
      worldInfo: wi,
      chatHistory: (state.messages || []).map(function (m) {
        return { id: m.id, role: m.role, content: m.content || '' };
      }),
      isGenerating: !!state.streaming,
      storyBranchSwitching: false,
      chatIndex: (meta && Number.isFinite(Number(meta.chatIndex))) ? Number(meta.chatIndex) : -1
    };
  }

  function installVirtualHostBridge() {
    if (!window.AiChatHtmlCard || typeof AiChatHtmlCard.setHostSnapshotProvider !== 'function') return;
    AiChatHtmlCard.setHostSnapshotProvider(buildVirtualHostSnapshot);
    AiChatHtmlCard.setWorldBookSyncHandler(function (entries) {
      if (!state.currentConv || !Array.isArray(entries)) return;
      api('/ai-chat/api/conversations/' + state.currentConv.id + '/dw-lore/sync', { entries: entries })
        .catch(function () { /* 静默容错 */ });
    });
  }

  function triggerReanalyzeLatestMessage() {
    if (!state.currentConv) { showToast('请先打开会话', 'warning'); return; }
    var lastAsst = null;
    for (var i = state.messages.length - 1; i >= 0; i--) {
      if (state.messages[i] && state.messages[i].role === 'assistant' && state.messages[i].id) {
        lastAsst = state.messages[i];
        break;
      }
    }
    if (!lastAsst) { showToast('当前没有可分析的助手回复', 'warning'); return; }
    showToast('正在重新分析状态卡变量…', 'info');
    api('/ai-chat/api/messages/' + lastAsst.id + '/ui-analyze', { force_llm: true })
      .then(function (j) {
        if (j && j.data && j.data.uiStates) {
          state.uiStates = j.data.uiStates;
          renderActiveUiStateCards();
          showToast('状态卡已重新分析并更新', 'success');
        } else {
          showToast((j && j.error) || '未提取到新变更', 'warning');
        }
      })
      .catch(function (err) { showToast(err.message || '变量分析失败', 'error'); });
  }

  function openVarEditModal(tplKey, vars) {
    currentVarEditKey = tplKey || '';
    var titleEl = document.getElementById('acVarEditTitle');
    var ta = document.getElementById('acVarEditTextarea');
    if (titleEl) titleEl.textContent = '编辑状态变量：' + currentVarEditKey;
    if (ta) ta.value = JSON.stringify(vars || {}, null, 2);
    showModal('acVarEditModal');
  }

  function openUiTplModal() {
    if (!state.currentConv) { showToast('请先打开会话', 'warning'); return; }
    var adv = state.advConfig || {};
    var g = function (id) { return document.getElementById(id); };
    if (g('acUiTplEnabled')) g('acUiTplEnabled').checked = !!adv.ui_template_enabled;
    if (g('acUiInjectContext')) g('acUiInjectContext').checked = adv.ui_inject_context !== 0;
    if (g('acUiAnalysisMode')) g('acUiAnalysisMode').value = adv.ui_analysis_mode || 'main';
    if (g('acUiAnalysisDepth')) g('acUiAnalysisDepth').value = adv.ui_analysis_depth || 4;
    if (g('acUiAnalysisModelKey')) g('acUiAnalysisModelKey').value = adv.ui_analysis_model_key || '';
    var logsEl = g('acUiTplLogs');
    if (logsEl) logsEl.hidden = true;
    var rid = state.currentConv.role_id || 0;
    rpApiGet('/ai-chat/api/ui-templates?role_id=' + encodeURIComponent(rid)).then(function (j) {
      var list = (j && j.data) || [];
      state.effectiveUiTemplates = list;
      var box = g('acUiTplList');
      if (!box) return;
      var selectedIds = Array.isArray(adv.ui_template_ids) ? adv.ui_template_ids : [];
      box.innerHTML = list.map(function (t) {
        var checked = selectedIds.indexOf(t.template_key) !== -1 || (t.source === 'card' && !selectedIds.length);
        var srcLabel = t.source === 'card' ? '卡内' : (t.is_builtin ? '内置' : '自定义');
        return '<label class="ac-list-row" style="cursor:pointer;"><span><input type="checkbox" class="ac-uitpl-chk" value="' + escapeHtml(t.template_key) + '"' + (checked ? ' checked' : '') + '> <b>' + escapeHtml(t.name) + '</b> <span class="ac-badge-sm">' + srcLabel + '</span></span><span style="font-size:11px;opacity:.7;">' + escapeHtml(t.template_key) + '</span></label>';
      }).join('') || '<div style="opacity:.7;">暂无可用模板</div>';
    }).catch(function (err) { showToast(err.message, 'error'); });
    showModal('acUiTplModal');
  }

  function openSlotsToolsModal() {
    var g = function (id) { return document.getElementById(id); };
    var adv = state.advConfig || {};
    rpApiGet('/ai-chat/api/model-slots').then(function (j) {
      var s = (j && j.data) || {};
      if (g('acSlotChat')) g('acSlotChat').value = s.chat_model || '';
      if (g('acSlotSummary')) g('acSlotSummary').value = s.summary_model || '';
      if (g('acSlotWorkshop')) g('acSlotWorkshop').value = s.workshop_model || '';
      if (g('acSlotUiTemplate')) g('acSlotUiTemplate').value = s.ui_template_model || '';
      if (g('acSlotEmbModel')) g('acSlotEmbModel').value = s.embedding_model || '';
      if (g('acSlotTavilyKey')) g('acSlotTavilyKey').value = '';
      if (g('acSlotTavilyStatus')) g('acSlotTavilyStatus').textContent = s.has_tavily_key ? 'Tavily 个人密钥已加密配置' : '未配置个人 Tavily 密钥（若平台已开启将回退平台密钥）';
    }).catch(function () { /* ignore */ });
    if (g('acToolsMode')) g('acToolsMode').value = adv.tools_mode || 'off';
    var enTools = Array.isArray(adv.enabled_tools) ? adv.enabled_tools : ['search_chat_history', 'random_draw', 'web_search', 'read_webpage'];
    document.querySelectorAll('.ac-tool-chk').forEach(function (chk) {
      chk.checked = enTools.indexOf(chk.value) !== -1;
    });
    if (g('acReplyToolCompat')) g('acReplyToolCompat').checked = !!adv.reply_tool_compat;
    if (g('acObfuscateInput')) g('acObfuscateInput').checked = !!adv.obfuscate_input;
    showModal('acSlotsToolsModal');
  }

  function openCardInspectModal() {
    var bodyEl = document.getElementById('acCardInspectBody');
    if (!bodyEl) return;
    if (!state.currentConv || !state.currentConv.role_id) {
      bodyEl.textContent = '当前会话未绑定角色卡。';
      showModal('acCardInspectModal');
      return;
    }
    var ext = state.roleMediaExt || {};
    var rxs = Array.isArray(ext.card_regex_scripts) ? ext.card_regex_scripts : [];
    var tpls = Array.isArray(ext.card_ui_templates) ? ext.card_ui_templates : [];
    var html = '<h4>卡内正则脚本（' + rxs.length + ' 条）</h4><div class="ac-list-box" style="margin-bottom:12px;">';
    html += rxs.length ? rxs.map(function (r) {
      return '<div class="ac-list-row"><span><b>' + escapeHtml(r.name) + '</b></span><span class="ac-badge-sm">' + escapeHtml(r.placement || 'display') + ' · ' + (r.enabled ? '启用' : '停用') + '</span></div>';
    }).join('') : '<div style="opacity:.7;">无卡内正则脚本</div>';
    html += '</div><h4>卡内 UI 模板（' + tpls.length + ' 套）</h4><div class="ac-list-box">';
    html += tpls.length ? tpls.map(function (t) {
      return '<div class="ac-list-row"><span><b>' + escapeHtml(t.name) + '</b> <span style="font-size:11px;opacity:.7;">(' + escapeHtml(t.template_key) + ')</span></span><span class="ac-badge-sm">' + Math.round((t.html_template || '').length / 1024) + ' KB · ' + (t.enabled === 0 ? '停用' : '启用') + '</span></div>';
    }).join('') : '<div style="opacity:.7;">无卡内 UI 模板</div>';
    html += '</div>';
    bodyEl.innerHTML = html;
    showModal('acCardInspectModal');
  }

  function bindRpParityEvents() {
    var g = function (id) { return document.getElementById(id); };
    installVirtualHostBridge();

    // 1. UI 状态卡与双模式变量分析保存
    if (g('acUiTplSaveBtn')) {
      g('acUiTplSaveBtn').addEventListener('click', function () {
        if (!state.currentConv) return;
        var ids = Array.from(document.querySelectorAll('.ac-uitpl-chk:checked')).map(function (c) { return c.value; });
        var patch = {
          ui_template_enabled: g('acUiTplEnabled') && g('acUiTplEnabled').checked ? 1 : 0,
          ui_inject_context: g('acUiInjectContext') && g('acUiInjectContext').checked ? 1 : 0,
          ui_analysis_mode: g('acUiAnalysisMode') ? g('acUiAnalysisMode').value : 'main',
          ui_analysis_depth: g('acUiAnalysisDepth') ? parseInt(g('acUiAnalysisDepth').value, 10) || 4 : 4,
          ui_analysis_model_key: g('acUiAnalysisModelKey') ? g('acUiAnalysisModelKey').value.trim() : '',
          ui_template_ids: ids
        };
        api('/ai-chat/api/conversations/' + state.currentConv.id + '/advanced-config', patch)
          .then(function (j) {
            state.advConfig = (j && j.data) || Object.assign({}, state.advConfig, patch);
            showToast('UI 状态卡与变量分析配置已保存', 'success');
            renderActiveUiStateCards();
          })
          .catch(function (err) { showToast(err.message, 'error'); });
      });
    }
    if (g('acUiTplAnalyzeNowBtn')) g('acUiTplAnalyzeNowBtn').addEventListener('click', triggerReanalyzeLatestMessage);
    if (g('acUiTplRefreshLogsBtn')) {
      g('acUiTplRefreshLogsBtn').addEventListener('click', function () {
        if (!state.currentConv) return;
        rpApiGet('/ai-chat/api/conversations/' + state.currentConv.id + '/ui-snapshots').then(function (j) {
          var logs = (j && j.data && j.data.logs) || [];
          var elLogs = g('acUiTplLogs');
          if (!elLogs) return;
          elLogs.hidden = false;
          elLogs.innerHTML = logs.length ? logs.map(function (l) {
            return '<div class="ac-list-row"><span>[' + escapeHtml(l.mode) + '] ' + escapeHtml(l.template_key) + ' · ' + escapeHtml(l.status) + '</span><span style="font-size:11px;opacity:.72;">' + escapeHtml(l.summary || l.error_reason || '') + '</span></div>';
          }).join('') : '暂无变更日志';
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
    }

    // 2. 变量 JSON 编辑器
    if (g('acVarEditSaveBtn')) {
      g('acVarEditSaveBtn').addEventListener('click', function () {
        if (!state.currentConv || !currentVarEditKey) return;
        var parsed;
        try { parsed = JSON.parse(g('acVarEditTextarea').value || '{}'); }
        catch (e) { showToast('JSON 格式有误：' + e.message, 'error'); return; }
        csrfFetch('/ai-chat/api/conversations/' + state.currentConv.id + '/ui-state', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ template_key: currentVarEditKey, vars: parsed })
        }).then(function (j) {
          if (!j || !j.success) throw new Error((j && j.error) || '保存失败');
          state.uiStates = j.data.uiStates;
          renderActiveUiStateCards();
          hideModal('acVarEditModal');
          showToast('状态变量已更新', 'success');
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
    }
    if (g('acVarEditResetBtn')) {
      g('acVarEditResetBtn').addEventListener('click', function () {
        if (!state.currentConv || !currentVarEditKey) return;
        csrfFetch('/ai-chat/api/conversations/' + state.currentConv.id + '/ui-state', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ template_key: currentVarEditKey, reset: true })
        }).then(function (j) {
          if (!j || !j.success) throw new Error((j && j.error) || '重置失败');
          state.uiStates = j.data.uiStates;
          renderActiveUiStateCards();
          hideModal('acVarEditModal');
          showToast('已恢复默认状态', 'success');
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
    }

    // 3. 五槽位模型 + 主动工具 + 抗截断保存
    if (g('acSlotsToolsSaveBtn')) {
      g('acSlotsToolsSaveBtn').addEventListener('click', function () {
        var slotsPayload = {
          chat_model: g('acSlotChat') ? g('acSlotChat').value.trim() : '',
          summary_model: g('acSlotSummary') ? g('acSlotSummary').value.trim() : '',
          workshop_model: g('acSlotWorkshop') ? g('acSlotWorkshop').value.trim() : '',
          ui_template_model: g('acSlotUiTemplate') ? g('acSlotUiTemplate').value.trim() : '',
          embedding_model: g('acSlotEmbModel') ? g('acSlotEmbModel').value.trim() : ''
        };
        if (g('acSlotTavilyKey') && g('acSlotTavilyKey').value.trim()) {
          slotsPayload.tavily_api_key = g('acSlotTavilyKey').value.trim();
        }
        var p1 = api('/ai-chat/api/model-slots', slotsPayload);
        var p2 = Promise.resolve();
        if (state.currentConv) {
          var toolsPatch = {
            tools_mode: g('acToolsMode') ? g('acToolsMode').value : 'off',
            enabled_tools: Array.from(document.querySelectorAll('.ac-tool-chk:checked')).map(function (c) { return c.value; }),
            reply_tool_compat: g('acReplyToolCompat') && g('acReplyToolCompat').checked ? 1 : 0,
            obfuscate_input: g('acObfuscateInput') && g('acObfuscateInput').checked ? 1 : 0
          };
          p2 = api('/ai-chat/api/conversations/' + state.currentConv.id + '/advanced-config', toolsPatch)
            .then(function (j) { state.advConfig = (j && j.data) || state.advConfig; });
        }
        Promise.all([p1, p2]).then(function () {
          showToast('模型槽位、主动工具与抗截断设置已保存', 'success');
          hideModal('acSlotsToolsModal');
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
    }
    if (g('acOpenMyModelsFromSlotsBtn')) {
      g('acOpenMyModelsFromSlotsBtn').addEventListener('click', function () {
        hideModal('acSlotsToolsModal');
        showModal('acMyModelsModal');
      });
    }

    // 4. 文风检测开关 & 自定义禁用词
    var saveStyleFilter = function () {
      if (!state.currentConv) return;
      var patch = {
        style_filter_enabled: g('acStyleFilterToggle') && g('acStyleFilterToggle').checked ? 1 : 0,
        style_filter_custom_words: g('acStyleFilterCustom') ? g('acStyleFilterCustom').value.trim() : ''
      };
      api('/ai-chat/api/conversations/' + state.currentConv.id + '/advanced-config', patch)
        .then(function (j) { state.advConfig = (j && j.data) || Object.assign({}, state.advConfig, patch); renderMessages(); })
        .catch(function (err) { showToast(err.message, 'error'); });
    };
    if (g('acStyleFilterToggle')) g('acStyleFilterToggle').addEventListener('change', saveStyleFilter);
    if (g('acStyleFilterCustom')) g('acStyleFilterCustom').addEventListener('change', saveStyleFilter);

    // 5. 角色封面沉浸背景模式
    if (g('acImmersiveBgToggle')) {
      var savedImm = false;
      try { savedImm = localStorage.getItem('ac_immersive_bg') === '1'; } catch (e) { /* ignore */ }
      g('acImmersiveBgToggle').checked = savedImm;
      document.body.classList.toggle('ac-immersive-bg', savedImm);
      if (savedImm && state.visualPrefs) { state.visualPrefs.bg_mode = 'role'; applyChatBackground(); }
      g('acImmersiveBgToggle').addEventListener('change', function () {
        var on = g('acImmersiveBgToggle').checked;
        try { localStorage.setItem('ac_immersive_bg', on ? '1' : '0'); } catch (e) { /* ignore */ }
        document.body.classList.toggle('ac-immersive-bg', on);
        if (!state.visualPrefs) state.visualPrefs = {};
        state.visualPrefs.bg_mode = on ? 'role' : 'none';
        applyChatBackground();
      });
    }

    // 6. 配置批量导入/导出中心 & 角色卡多格式导出
    if (g('acBatchExportBtn')) {
      g('acBatchExportBtn').addEventListener('click', function () {
        var type = g('acBatchIoType') ? g('acBatchIoType').value : 'presets';
        var body = { type: type };
        if (type === 'worldbook') {
          if (!state.currentConv) { showToast('导出世界书请先打开会话', 'warning'); return; }
          body.conversation_id = state.currentConv.id;
        }
        fetch('/ai-chat/api/batch-export', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': getCsrfToken(),
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: JSON.stringify(body)
        }).then(function (r) {
          if (!r.ok) return r.json().then(function (d) { throw new Error(d.error || '导出失败'); });
          return r.blob();
        }).then(function (blob) {
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url;
          a.download = 'ai-' + type + '-pack.json';
          a.click();
          setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
          showToast('导出成功', 'success');
        }).catch(function (err) { showToast(err.message, 'error'); });
      });
    }
    if (g('acBatchImportBtn') && g('acBatchImportFile')) {
      g('acBatchImportBtn').addEventListener('click', function () { g('acBatchImportFile').click(); });
      g('acBatchImportFile').addEventListener('change', function () {
        var f = g('acBatchImportFile').files && g('acBatchImportFile').files[0];
        if (!f) return;
        var reader = new FileReader();
        reader.onload = function () {
          try {
            var json = JSON.parse(String(reader.result || '{}'));
            var type = json.type || (g('acBatchIoType') ? g('acBatchIoType').value : 'presets');
            var items = Array.isArray(json.items) ? json.items : (Array.isArray(json) ? json : []);
            var body = { type: type, items: items };
            if (type === 'worldbook' && state.currentConv) body.conversation_id = state.currentConv.id;
            api('/ai-chat/api/batch-import', body).then(function (j) {
              showToast('成功导入 ' + ((j && j.imported) || 0) + ' 项配置', 'success');
              g('acBatchImportFile').value = '';
            }).catch(function (err) { showToast(err.message, 'error'); });
          } catch (e) {
            showToast('JSON 解析失败：' + e.message, 'error');
          }
        };
        reader.readAsText(f);
      });
    }
    document.querySelectorAll('[data-card-export-fmt]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var rid = state.currentConv && state.currentConv.role_id;
        if (!rid) { showToast('请先选择角色开启会话', 'warning'); return; }
        var fmt = btn.getAttribute('data-card-export-fmt') || 'png';
        window.location.href = '/ai-chat/api/roles/export?id=' + encodeURIComponent(rid) + '&format=' + encodeURIComponent(fmt);
      });
    });
  }

  loadBootstrap().catch(function (err) {
    showToast(err.message, 'error');
  }).then(function () {
    // 深链：/ai-chat?newrole=1 → 自动打开「创建角色卡」表单（角色卡广场「＋ 创建」入口）
    // 深链：/ai-chat?help=1 → 打开指南；?help=plaza → 直接定位「角色卡广场」分类（广场页脚入口）
    try {
      var params = new URLSearchParams(location.search);
      var wantRole = params.get('newrole') === '1';
      var wantHelp = params.get('help');
      var wantPrompt = params.get('prompt');
      if (wantRole) {
        openRoleModal();
        showModal('acRoleCreateModal');
      }
      if (wantHelp) {
        openHelp(wantHelp === '1' ? '' : wantHelp);
      }
      if (wantPrompt && els.input) {
        els.input.value = wantPrompt;
        els.input.dispatchEvent(new Event('input', { bubbles: true }));
        els.input.focus();
        showToast('已从 AI 提示词库带入提示词', 'success');
      }
      if ((wantRole || wantHelp || wantPrompt) && window.history && history.replaceState) {
        history.replaceState(null, '', location.pathname);
      }
    } catch (e) { /* 深链失败不影响正常使用 */ }
  });
})();
