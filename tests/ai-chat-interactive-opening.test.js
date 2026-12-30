'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const initSqlJs = require('sql.js');
const { isUsingNativeSql, setUseNativeSql } = require('../server/core/db/db-helpers');

const ROOT = path.resolve(__dirname, '..');
const roleMedia = require('../server/features/ai-chat/services/role-media');
const characters = require('../server/features/ai-chat/services/characters');
const cardImport = require('../server/features/ai-chat/services/card-import');
const regexService = require('../server/features/ai-chat/services/regex');

async function createTestDb() {
  let db;
  if (isUsingNativeSql && typeof isUsingNativeSql === 'function' && isUsingNativeSql()) {
    const Database = require('better-sqlite3');
    const raw = new Database(':memory:');
    db = Object.assign(raw, { run: (sql, params) => raw.prepare(sql).run(params || []) });
  } else {
    try {
      const Database = require('better-sqlite3');
      const raw = new Database(':memory:');
      setUseNativeSql(true);
      db = Object.assign(raw, { run: (sql, params) => raw.prepare(sql).run(params || []) });
    } catch (e) {
      const SQL = await initSqlJs();
      setUseNativeSql(false);
      db = new SQL.Database();
    }
  }
  db.run('CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT)');
  db.run("INSERT INTO users (username) VALUES ('tester')");
  db.run(`CREATE TABLE ai_roles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    personality TEXT DEFAULT '',
    scenario TEXT DEFAULT '',
    greeting TEXT DEFAULT '',
    system_prompt TEXT DEFAULT '',
    post_history_instructions TEXT DEFAULT '',
    examples TEXT DEFAULT '',
    creator_notes TEXT DEFAULT '',
    creator TEXT DEFAULT '',
    character_version TEXT DEFAULT '',
    category TEXT DEFAULT 'default',
    avatar TEXT DEFAULT '',
    alternate_greetings TEXT DEFAULT '[]',
    tags TEXT DEFAULT '[]',
    world_book TEXT DEFAULT '',
    extensions TEXT DEFAULT '{}',
    is_official INTEGER DEFAULT 0,
    user_id INTEGER,
    sort_order INTEGER DEFAULT 0,
    source_type TEXT DEFAULT 'self',
    source_url TEXT DEFAULT '',
    license TEXT DEFAULT ''
  )`);
  db.run(`CREATE TABLE ai_conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    role_id INTEGER,
    title TEXT DEFAULT ''
  )`);
  db.run(`CREATE TABLE ai_regex_scripts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    name TEXT,
    find_regex TEXT,
    replace_string TEXT,
    flags TEXT DEFAULT 'g',
    placement TEXT DEFAULT 'display',
    enabled INTEGER DEFAULT 1,
    sort_order INTEGER DEFAULT 0,
    min_depth INTEGER,
    max_depth INTEGER
  )`);
  return db;
}

test('视频魔数与媒体 URL 安全校验', () => {
  const mp4Buf = Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  const webmBuf = Buffer.from([0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81, 0x01, 0x00, 0x00, 0x00]);
  const pngBuf = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x00]);
  const htmlBuf = Buffer.from('<!doctype html><html></html>', 'utf8');

  assert.equal(roleMedia.detectVideoExtByMagic(mp4Buf), 'mp4');
  assert.equal(roleMedia.detectVideoExtByMagic(webmBuf), 'webm');
  assert.equal(roleMedia.detectVideoExtByMagic(pngBuf), null);
  assert.equal(roleMedia.detectVideoExtByMagic(htmlBuf), null);

  assert.equal(roleMedia.validateMediaUrl('/uploads/ai-videos/demo.mp4'), '/uploads/ai-videos/demo.mp4');
  assert.equal(roleMedia.validateMediaUrl('https://cdn.example.com/intro.webm'), 'https://cdn.example.com/intro.webm');
  assert.equal(roleMedia.validateMediaUrl('/uploads/ai-videos/../../secret.mp4'), '');
  assert.equal(roleMedia.validateMediaUrl('javascript' + ':alert(1)'), '');
  assert.equal(roleMedia.validateMediaUrl('http://insecure.example.com/a.mp4'), '');
});

test('PNG tEXt(ccv3) 与 iTXt 解析及长 HTML 开场白无截断', () => {
  const longHtml = '<!doctype html><html><body>' + '<div>星海测试节点</div>'.repeat(800) + '</body></html>';
  assert.ok(longHtml.length > 10000);
  const cardJson = JSON.stringify({
    spec: 'chara_card_v3',
    data: {
      name: '长开场互动卡',
      description: '完整人设'.repeat(300),
      first_mes: longHtml,
      alternate_greetings: ['<html><body>Alt 1</body></html>', '<html><body>Alt 2</body></html>'],
      extensions: {
        regex_scripts: [{
          scriptName: '测试正则',
          findRegex: '/foo/gi',
          replaceString: 'bar',
          markdownOnly: true,
          disabled: false
        }],
        ui_templates: [{
          id: 'tpl_1',
          name: '状态面板',
          htmlTemplate: '<div>{{vars.hp}}</div>'
        }]
      }
    }
  });

  // 构造带 iTXt(ccv3) 的 PNG
  const iTxtPayload = Buffer.concat([
    Buffer.from('ccv3\0', 'latin1'),
    Buffer.from([0, 0]), // compressionFlag=0, method=0
    Buffer.from('\0', 'latin1'), // language tag
    Buffer.from('\0', 'latin1'), // translated keyword
    Buffer.from(Buffer.from(cardJson, 'utf8').toString('base64'), 'latin1')
  ]);
  const pngWithItxt = Buffer.concat([
    cardImport.PNG_SIG,
    cardImport.pngChunk('IHDR', Buffer.alloc(13)),
    cardImport.pngChunk('iTXt', iTxtPayload),
    cardImport.pngChunk('IEND', Buffer.alloc(0))
  ]);

  const extracted = cardImport.extractPngChara(pngWithItxt);
  assert.ok(extracted);
  const norm = characters.normalizeCard(JSON.parse(extracted), 'test.png');
  assert.equal(norm.name, '长开场互动卡');
  assert.equal(norm.greeting.length, longHtml.length);
  assert.equal(norm.alternate_greetings.length, 2);
  assert.equal(norm.card_regex_scripts.length, 1);
  assert.equal(norm.card_regex_scripts[0].find_regex, 'foo');
  assert.equal(norm.card_regex_scripts[0].flags, 'gi');
  assert.equal(norm.card_ui_templates.length, 1);

  // 往返导出保留 extensions
  const exported = characters.roleToCard(
    Object.assign({}, characters.cardToColumns(norm), { is_official: 0 }),
    {
      card_regex_scripts: norm.card_regex_scripts,
      card_ui_templates: norm.card_ui_templates,
      intro_video_url: 'https://cdn.example.com/a.mp4',
      intro_video_poster: '',
      intro_video_autoplay: 1,
      intro_video_skippable: 1
    }
  );
  assert.equal(exported.data.extensions.regex_scripts.length, 1);
  assert.equal(exported.data.extensions.ui_templates.length, 1);
  assert.equal(exported.data.extensions.intro_video.url, 'https://cdn.example.com/a.mp4');
});

test('伴生表、互动示范卡幂等播种、模块化 RP 规则与角色级正则合并', async () => {
  const db = await createTestDb();
  const id1 = roleMedia.seedDemoInteractiveRole(db);
  const id2 = roleMedia.seedDemoInteractiveRole(db);
  assert.ok(id1 > 0);
  assert.ok(id2 === null || id2 === id1);
  const cntRow = db.prepare('SELECT COUNT(*) AS cnt FROM ai_roles WHERE name = ?').get([roleMedia.DEMO_ROLE_NAME]);
  assert.equal(cntRow.cnt, 1);

  const ext = roleMedia.getRoleMediaExt(db, id1);
  assert.ok(ext.opening_config && ext.opening_config.enabled);
  assert.ok(ext.opening_config.cards.length >= 6);

  // 写入角色级正则并验证与全局正则合并
  roleMedia.saveRoleMediaExt(db, id1, {
    card_regex_scripts: [{ name: '卡内高亮', find_regex: '观测', replace_string: '星表观测', placement: 'both', enabled: 1 }]
  });
  db.run("INSERT INTO ai_regex_scripts (user_id, name, find_regex, replace_string, placement, enabled) VALUES (1, '全局', 'a', 'b', 'display', 1)");
  const merged = regexService.getEffectiveRegexScripts(db, 1, id1);
  assert.equal(merged.length, 2);
  assert.equal(merged[1].scope, 'character');

  // RP 规则持久化与提示词组装
  db.run("INSERT INTO ai_conversations (id, user_id, role_id, title) VALUES (1, 1, ?, '测试')", [id1]);
  roleMedia.saveConvRpRules(db, 1, {
    anti_robbery: true,
    anti_deification: true,
    anti_repeat: true,
    story_panels: true,
    person_mode: 'second'
  });
  const prompt = roleMedia.buildRpRulesPrompt(roleMedia.getConvRpRules(db, 1), '观测员');
  assert.match(prompt, /边界规则/);
  assert.match(prompt, /因果约束/);
  assert.match(prompt, /节奏约束/);
  assert.match(prompt, /data-slash/);
  assert.match(prompt, /第二人称/);
});

test('安全红线静态校验：沙盒 iframe 严禁 allow-same-origin 且 schema 零 ALTER TABLE', () => {
  const htmlCardSrc = fs.readFileSync(path.join(ROOT, 'public/js/ai-chat-html-card.js'), 'utf8');
  const uiCardsSrc = fs.readFileSync(path.join(ROOT, 'public/js/ai-chat-ui-cards.js'), 'utf8');
  assert.ok(htmlCardSrc.includes("sandbox', 'allow-scripts allow-forms allow-popups allow-modals'"));
  assert.ok(!/setAttribute\(['"]sandbox['"],[^)]*allow-same-origin/.test(htmlCardSrc));
  assert.ok(!/setAttribute\(['"]sandbox['"],[^)]*allow-same-origin/.test(uiCardsSrc));

  const schemaSrc = fs.readFileSync(path.join(ROOT, 'server/core/db/db-schema.js'), 'utf8');
  const schemaNoComments = schemaSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  assert.equal(/ALTER\s+TABLE/i.test(schemaNoComments), false);
});

test('大型角色卡支持 350+ 条世界书完整导入、存储与导出（不再截断在 50 条）', () => {
  const entries = [];
  for (let i = 0; i < 350; i++) {
    entries.push({
      keys: ['关键词_' + i, '别名_' + i],
      comment: '设定条目 ' + i,
      content: '这是大型世界书的第 ' + i + ' 条详细设定内容。',
      position: i % 3 === 0 ? 'at_depth' : 'before_char',
      depth: 4,
      order: i,
      enabled: true
    });
  }
  const bigCard = {
    spec: 'chara_card_v2',
    data: {
      name: '超大型世界书测试卡',
      description: '包含 350 条世界书条目的大型角色卡。',
      first_mes: '欢迎降临。',
      character_book: {
        name: '创世全书',
        entries
      }
    }
  };
  const norm = characters.normalizeCard(bigCard, 'big.json');
  assert.ok(norm.world_book);
  assert.equal(norm.world_book.entries.length, 350);

  const cols = characters.cardToColumns(norm);
  const injectEntries = characters.bookEntriesForInjection(cols);
  assert.equal(injectEntries.length, 350);

  const exported = characters.roleToCard(Object.assign({}, cols, { is_official: 0 }));
  assert.equal(exported.data.character_book.entries.length, 350);
});

test('大型 HTML 正则与 UI 模板零截断，且纯文本 variableSchema 完整保留', () => {
  const bigReplace = '<div data-genesis="1">' + 'a'.repeat(45000) + '$1</div></div>';
  const bigHtmlTpl = '<!doctype html><html><body>' + '<div>节点</div>'.repeat(6000) + '</body></html>';
  const textSchema = '中文变量说明：world.era 表示当前纪元，需随剧情推进更新。';

  const rxs = roleMedia.normalizeCardRegexScripts([{
    scriptName: '星舆正文',
    findRegex: '^(?![\\s\\S]*data-genesis)([\\s\\S]*)$',
    replaceString: bigReplace,
    markdownOnly: true,
    disabled: false
  }, {
    scriptName: '第一日序章',
    findRegex: '^<div data-genesis="1">[\\s\\S]*?</div></div>\\s*$',
    replaceString: '<!doctype html><html><body><h1>开场动画</h1></body></html>',
    markdownOnly: true,
    disabled: false
  }]);
  assert.equal(rxs.length, 2);
  assert.equal(rxs[0].replace_string.length, bigReplace.length);

  const tpls = roleMedia.normalizeCardUiTemplates([{
    id: 'genesis_atlas_v1',
    name: '星舆',
    htmlTemplate: bigHtmlTpl,
    variableSchema: textSchema
  }]);
  assert.equal(tpls.length, 1);
  assert.equal(tpls[0].html_template.length, bigHtmlTpl.length);
  assert.equal(tpls[0].schema_json, textSchema);

  // 剥离 <ui_template_updates> 后两段链式正则应完整命中并输出 <!doctype html>
  const rawGreeting = '初潮纪 · 第一日\n无名星球\n<ui_template_updates>{}</ui_template_updates>';
  const stripped = rawGreeting.replace(/<ui_template_updates\b[^>]*>[\s\S]*?(?:<\/ui_template_updates>|$)/gi, '').trimEnd();
  const out = regexService.applyDisplayRegex(stripped, rxs);
  assert.ok(out.startsWith('<!doctype html>'));
});

test('沙盒高度测量无 scrollHeight 反馈循环、含 __acSafeParentDoc 桩且 TTS 浮条正确响应 hidden', () => {
  const htmlCardSrc = fs.readFileSync(path.join(ROOT, 'public/js/ai-chat-html-card.js'), 'utf8');
  assert.ok(htmlCardSrc.includes('__acSafeParentDoc'));
  assert.ok(htmlCardSrc.includes('measureContentHeight'));
  assert.equal(/d\.scrollHeight/.test(htmlCardSrc), false);
  assert.ok(!/setAttribute\(['"]sandbox['"],[^)]*allow-same-origin/.test(htmlCardSrc));

  const cssSrc = fs.readFileSync(path.join(ROOT, 'public/css/ai-chat.css'), 'utf8');
  assert.ok(/\.ac-tts-player-bar\[hidden\][\s\S]*?display:\s*none\s*!important/.test(cssSrc));
});
