/**
 * 前后端 AI 聊天设置与控制项补齐验收测试：
 *  1. ai_conv_sampler_ext 读写与 extractGenParams(conv, db) 合并
 *  2. views/frontend/ai-chat.ejs 包含全部新增设置控件、按钮与弹窗 ID
 *  3. views/admin/ai-chat.ejs 包含模型上下文画像、新全局设置、预设扩展采样、global_note 与模板上下文覆写
 *  4. SLASH_COMMANDS 中的所有 action 全部在 ai-chat.js / ai-chat-enhance.js 中有对应处理器（0 死指令）
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { clearStmtCache, setUseNativeSql } = require('../server/core/db/db-helpers');

const root = path.resolve(__dirname, '..');

function createTestDb() {
  clearStmtCache();
  setUseNativeSql(true);
  const raw = new Database(':memory:');
  const wrapper = {
    run(sql, params = []) { return raw.prepare(sql).run(...params); },
    exec(sql) { return raw.exec(sql); },
    prepare(sql) { return raw.prepare(sql); },
    close() { raw.close(); }
  };
  return wrapper;
}

describe('ai-chat settings & controls completeness', () => {
  it('saves/loads ai_conv_sampler_ext and merges into extractGenParams(conv, db)', () => {
    const db = createTestDb();
    try {
      db.exec(`
        CREATE TABLE ai_conversations (id INTEGER PRIMARY KEY);
        CREATE TABLE ai_presets (id INTEGER PRIMARY KEY);
        INSERT INTO ai_conversations (id) VALUES (42);
      `);
      const stPreset = require('../server/features/ai-chat/services/st-preset');
      const saved = stPreset.saveConvSamplerExt(db, 42, {
        min_p: 0.08,
        top_a: 0.15,
        repetition_penalty: 1.15,
        seed: 2026,
        stop: '###, User:, </s>'
      });
      assert.equal(saved.min_p, 0.08);
      assert.equal(saved.top_a, 0.15);
      assert.equal(saved.repetition_penalty, 1.15);
      assert.equal(saved.seed, 2026);
      assert.deepEqual(saved.stop, ['###', 'User:', '</s>']);

      const aiChatSvc = require('../server/features/ai-chat/services/index');
      const gp = aiChatSvc.extractGenParams({ id: 42, gen_temperature: 0.8 }, db);
      assert.equal(gp.temperature, 0.8);
      assert.equal(gp.min_p, 0.08);
      assert.equal(gp.top_a, 0.15);
      assert.equal(gp.repetition_penalty, 1.15);
      assert.equal(gp.seed, 2026);
      assert.deepEqual(gp.stop, ['###', 'User:', '</s>']);
    } finally {
      db.close();
      clearStmtCache();
    }
  });

  it('includes all new frontend settings buttons, extended samplers, and modals', () => {
    const ejs = fs.readFileSync(path.join(root, 'views/frontend/ai-chat.ejs'), 'utf8');
    const requiredIds = [
      // Character & Gallery
      'acOpenExpressionsBtn', 'acOpenGalleryBtn', 'acExportCharxBtn',
      // Generation & Extended Samplers
      'acOpenCtxProfileFromGen', 'acOpenStPresetBtn',
      'acGenMinP', 'acGenTopA', 'acGenRepPen', 'acGenSeed', 'acGenStop',
      // Worldbook
      'acOpenWbSimFromPanel', 'acWbVectorizeBtn',
      // Server TTS & Translate
      'acServerTtsProvider', 'acServerTtsEndpoint', 'acServerTtsApiKey', 'acServerTtsVoice',
      'acServerTtsSpeed', 'acServerTtsEnabled', 'acServerTtsSave', 'acServerTtsTest',
      'acTranslateLang', 'acTranslateMode', 'acTranslateLastBtn',
      // Advanced toolbox
      'acOpenVarsBtn', 'acOpenBookmarksBtn', 'acOpenQrBtn', 'acToggleBatchBtn', 'acOpenDataMgrBtn',
      'acOpenUsageAuditFromPanel', 'acOpenUiTplFromPanel', 'acOpenAutoIllustFromPanel', 'acOpenSlotsFromPanel',
      // Quick Replies & Batch Bar
      'acQuickRepliesBar', 'acBatchBar',
      // My Models profile fields
      'acmContextWindow', 'acmMaxOutput', 'acmReasoningEffort', 'acmSupportsReasoning', 'acmSupportsSystemInChat',
      // New Modals
      'acModelProfileModal', 'acVarsModal', 'acBookmarksModal', 'acQrModal',
      'acStPresetModal', 'acExpressionsModal', 'acGalleryModal', 'acDataMgrModal'
    ];
    const missing = requiredIds.filter(id => !ejs.includes('id="' + id + '"'));
    assert.deepEqual(missing, [], 'Missing frontend IDs: ' + missing.join(', '));
  });

  it('includes all new admin AI chat settings fields and global_note position', () => {
    const ejs = fs.readFileSync(path.join(root, 'views/admin/ai-chat.ejs'), 'utf8');
    const requiredIds = [
      'm_context_window', 'm_max_output_tokens', 'm_default_reasoning_effort',
      'm_supports_reasoning', 'm_supports_system_in_chat',
      's_ai_world_max_depth', 's_ai_tts_enabled', 's_ai_translate_enabled',
      'p_min_p', 'p_top_a', 'p_repetition_penalty', 'p_seed', 'p_stop',
      't_budget_mode', 't_context_size', 't_world_budget_percent', 't_max_output_tokens', 't_reasoning_effort'
    ];
    const missing = requiredIds.filter(id => !ejs.includes('id="' + id + '"'));
    assert.deepEqual(missing, [], 'Missing admin IDs: ' + missing.join(', '));
    assert.match(ejs, /value="global_note"/);
  });

  it('wires every SLASH_COMMANDS action with zero dead commands', () => {
    const enh = fs.readFileSync(path.join(root, 'public/js/ai-chat-enhance.js'), 'utf8');
    const main = fs.readFileSync(path.join(root, 'public/js/ai-chat.js'), 'utf8');
    const match = enh.match(/var SLASH_COMMANDS = \[([\s\S]*?)\];/);
    assert.ok(match, 'SLASH_COMMANDS array not found');
    const actions = Array.from(new Set(Array.from(match[1].matchAll(/action:\s*'([^']+)'/g), m => m[1])));
    assert.ok(actions.length >= 40, 'Expected >=40 distinct slash actions, got ' + actions.length);
    const dead = actions.filter(a => !main.includes("action === '" + a + "'") && !enh.includes("action === '" + a + "'"));
    assert.deepEqual(dead, [], 'Unwired slash actions: ' + dead.join(', '));
  });

  it('matches every frontend /ai-chat/api and /characters/api URL against registered backend routes', () => {
    const aiRouter = require('../server/features/ai-chat/ai-chat.routes.js');
    const charRouter = require('../server/features/ai-chat/characters.routes.js');
    const routes = [];
    const collectRoutes = (router) => {
      if (!router || !Array.isArray(router.stack)) return;
      for (const layer of router.stack) {
        if (layer.route) routes.push(layer.route.path);
        else if (layer.name === 'router' && layer.handle && Array.isArray(layer.handle.stack)) {
          collectRoutes(layer.handle);
        }
      }
    };
    for (const router of [aiRouter, charRouter]) collectRoutes(router);
    const matchRoute = (urlPath) => {
      const clean = urlPath.replace(/\?.*$/, '');
      return routes.some(p => {
        const pat = '^' + p.replace(/:[^/]+(\([^)]+\))?/g, '[^/]+') + '$';
        return new RegExp(pat).test(clean);
      });
    };
    const files = ['public/js/ai-chat.js', 'public/js/ai-chat-workshop.js', 'public/js/characters.js'];
    const misses = [];
    for (const f of files) {
      const src = fs.readFileSync(path.join(root, f), 'utf8');
      const re = /['"`](\/(?:ai-chat\/api|characters\/api)\/[a-zA-Z0-9_\-/]+)['"`]/g;
      let m;
      while ((m = re.exec(src))) {
        const raw = m[1];
        const after = src.slice(m.index + m[0].length, m.index + m[0].length + 60);
        let sample = raw;
        if (raw.endsWith('/')) {
          const m2 = after.match(/^\s*\+[^+;]+\+\s*['"`]([^'"`?]+)['"`]/);
          if (m2) sample = raw + '123' + m2[1];
          else continue; // e.g., trailing prefix inside comment/expression handled by adjacent match
          if (sample.endsWith('/')) sample += 'foo';
        }
        if (!matchRoute(sample)) misses.push(`${f}: ${raw} -> ${sample}`);
      }
    }
    assert.deepEqual(misses, [], 'Unregistered frontend API URLs:\n' + misses.join('\n'));
  });

  it('importCardFilesToDb keeps 300+ worldbook entries, media_ext, expressions, and cloneRoleMediaAndExpressions copies all', () => {
    const db = createTestDb();
    try {
      const { createTables } = require('../server/core/db/db-schema');
      createTables(db);
      db.run("INSERT INTO users (id, username, email, password, role) VALUES (1, 'u1', 'u1@test.local', 'x', 'user')");
      db.run("INSERT INTO users (id, username, email, password, role) VALUES (2, 'u2', 'u2@test.local', 'x', 'user')");
      const cardImport = require('../server/features/ai-chat/services/card-import');
      const roleMedia = require('../server/features/ai-chat/services/role-media');
      const characterCards = require('../server/features/ai-chat/services/characters');

      const wbEntries = [];
      for (let i = 0; i < 320; i++) {
        wbEntries.push({
          uid: i + 1,
          keys: ['关键词' + i],
          comment: '条目 ' + i,
          content: '这是第 ' + i + ' 条世界书正文',
          enabled: true,
          constant: i < 2
        });
      }
      const cardObj = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
          name: '统一导入大卡测试',
          description: '包含 320 条世界书与扩展正则',
          first_mes: '你好，旅人。',
          character_book: { name: '测试世界书', entries: wbEntries },
          extensions: {
            regex_scripts: [{ name: '测试正则', find_regex: 'foo', replace_string: 'bar', enabled: true, placement: 'display' }]
          }
        }
      };
      const file = {
        originalname: 'big-card.json',
        buffer: Buffer.from(JSON.stringify(cardObj), 'utf8')
      };
      const res = cardImport.importCardFilesToDb(db, [file], { isOfficial: false, userId: 1, sourceType: 'external' });
      assert.equal(res.imported, 1);
      assert.equal(res.totalBookEntries, 320);
      assert.equal(res.created[0].bookEntries, 320);
      assert.equal(res.created[0].hasMediaExt, true);

      const srcId = res.created[0].id;
      roleMedia.saveRoleExpression(db, srcId, { emotion_key: 'happy', label: '开心', image_url: '/uploads/avatars/happy.png' });

      const raw = db.prepare('SELECT * FROM ai_roles WHERE id = ?').get(srcId);
      assert.equal(characterCards.parseWorldBook(raw).entries.length, 320);
      assert.equal(roleMedia.getRoleMediaExt(db, srcId).card_regex_scripts.length, 1);

      db.run("INSERT INTO ai_roles (name, system_prompt, is_official, user_id, source_type) VALUES ('克隆目标', '目标设定', 0, 2, 'hub')");
      const dstId = db.prepare('SELECT id FROM ai_roles WHERE rowid = last_insert_rowid()').get().id;
      const cloned = roleMedia.cloneRoleMediaAndExpressions(db, srcId, dstId);
      assert.equal(cloned.mediaCloned, true);
      assert.equal(cloned.expressionsCloned, 1);
      assert.equal(roleMedia.getRoleMediaExt(db, dstId).card_regex_scripts.length, 1);
      assert.equal(roleMedia.listRoleExpressions(db, dstId).length, 1);
    } finally {
      db.close();
      clearStmtCache();
    }
  });

  it('handles HTTP 413 with Chinese messages and compacts bloated context payloads', () => {
    const chatUtils = require('../server/features/ai-chat/services/utils');
    const imgUtils = require('../server/features/ai-image/services/utils');
    const provider = require('../server/features/ai-chat/services/provider');

    const err413 = { message: 'Request failed with status code 413', response: { status: 413, data: {} } };
    const chatMsg = chatUtils.normalizeError(err413);
    assert.ok(chatMsg.includes('HTTP 413'));
    assert.ok(!chatMsg.includes('Request failed with status code 413'));
    assert.equal(provider.isHttp413Error(err413), true);

    const imgMsg = imgUtils.normalizeError(err413);
    assert.ok(imgMsg.includes('HTTP 413'));

    const bigHtml = '<style>' + 'body{color:red}'.repeat(5000) + '</style><script>' + 'console.log(1);'.repeat(5000) + '</script><p>核心设定内容</p>';
    const bloated = [
      { role: 'system', content: '系统角色设定：你是温和的守护者。' + bigHtml },
      {
        role: 'user',
        content: [
          { type: 'text', text: '旧消息带图' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'A'.repeat(60000) } }
        ]
      },
      { role: 'assistant', content: '好的，我看到了。' + '长回复'.repeat(1000) },
      { role: 'user', content: '最新问题：请继续推进剧情' }
    ];
    const compacted = provider.compactMessagesFor413(bloated, 16000);
    const totalLen = JSON.stringify(compacted).length;
    assert.ok(totalLen <= 16500, 'Expected compacted payload <= 16500 chars, got ' + totalLen);
    assert.ok(compacted[0].content.includes('系统角色设定'));
    assert.ok(!compacted[0].content.includes('<style'));
    assert.ok(compacted[compacted.length - 1].content.includes('最新问题'));
  });

  it('supports expandable worldbook accordion, full-width search/filters, and safe collapsed layout rules', () => {
    const ejs = fs.readFileSync(path.join(root, 'views/frontend/ai-chat.ejs'), 'utf8');
    const js = fs.readFileSync(path.join(root, 'public/js/ai-chat.js'), 'utf8');
    const layoutJs = fs.readFileSync(path.join(root, 'public/js/ai-chat-layout.js'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'public/css/ai-chat.css'), 'utf8');

    assert.ok(ejs.includes('id="acWorldSearchClear"'));
    assert.ok(ejs.includes('id="acWorldFilterEnabled"'));
    assert.ok(ejs.includes('id="acWorldFilterConst"'));
    assert.ok(js.includes('ac-world-detail-body'));
    assert.ok(js.includes('wbExpandedIds'));
    assert.ok(js.includes('复制到会话编辑'));

    ['acConvTokens', 'acQuickContextBtn', 'acQuickBranchBtn', 'acMoreToolsBtn', 'acQuickRepliesBar'].forEach(id => {
      assert.ok(layoutJs.includes("id: '" + id + "'"), 'Missing SUB_CONTROLS id: ' + id);
    });
    assert.match(css, /\.ac-panel\.collapsed\s*\{[^}]*width:\s*0\s*!important/);
    assert.match(css, /\.ac-sidebar\.collapsed\s*\{[^}]*width:\s*0\s*!important/);
    assert.ok(layoutJs.includes("dblclick"), 'Missing modal double-click reset handler');
  });
});
