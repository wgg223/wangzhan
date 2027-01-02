/**
 * 角色卡媒体扩展（开局视频 / 可视化互动开场网格 / 卡内正则 / 卡内 UI 模板）
 * 与会话级模块化 RP 规则服务
 *
 * 设计约束：
 *  - 零 ALTER TABLE：全部数据落入伴生表 ai_role_media_ext / ai_conv_rp_rules；
 *  - 净室实现：不复制外部 CC BY-NC 代码或文案；
 *  - 安全边界：视频只允许 MP4/WebM magic bytes 落盘或 HTTPS URL；互动开场仅存纯数据字段。
 */
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');

const seededDbs = new WeakSet();
const ensuredDbs = new WeakSet();

const ALLOWED_LOCAL_MEDIA_PREFIXES = ['/uploads/ai-videos/', '/uploads/ai-avatars/', '/uploads/avatars/', '/assets/'];
const ALLOWED_PERSON_MODES = ['auto', 'second', 'third'];

const DEFAULT_RP_RULES = Object.freeze({
  anti_robbery: false,
  anti_deification: false,
  anti_repeat: false,
  de_user_centric: false,
  story_panels: false,
  person_mode: 'auto'
});

function ensureRoleMediaTables(db) {
  if (!db || ensuredDbs.has(db)) return;
  db.run(`CREATE TABLE IF NOT EXISTS ai_role_media_ext (
    role_id INTEGER PRIMARY KEY,
    intro_video_url TEXT DEFAULT '',
    intro_video_poster TEXT DEFAULT '',
    intro_video_autoplay INTEGER DEFAULT 1,
    intro_video_skippable INTEGER DEFAULT 1,
    opening_config_json TEXT DEFAULT '',
    card_regex_json TEXT DEFAULT '[]',
    card_ui_templates_json TEXT DEFAULT '[]',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (role_id) REFERENCES ai_roles(id) ON DELETE CASCADE
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS ai_conv_rp_rules (
    conversation_id INTEGER PRIMARY KEY,
    rules_json TEXT DEFAULT '{}',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
  )`);
  ensuredDbs.add(db);
}

function txt(v, max) {
  if (v == null) return '';
  let s = typeof v === 'string' ? v : String(v);
  s = s.replace(/\r\n/g, '\n').trim();
  return max ? s.slice(0, max) : s;
}

/**
 * 校验媒体 URL（视频/封面/卡片配图）：
 * 允许空串、站内白名单路径、https:// URL；拒绝 javascript:/data:/http:// 等不安全协议
 * （特殊：开场卡自带的离线纯矢量 SVG 渐变背景由前端渲染或通过 allowInlineSvgData 参数放行）
 */
function validateMediaUrl(raw, opts = {}) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (s.length > 2000) return '';
  if (/[\r\n"'<>]/.test(s)) return '';
  if (opts.allowDataSvg && /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(s) && s.length <= 16000) {
    return s;
  }
  if (s.startsWith('https://')) return s;
  if (ALLOWED_LOCAL_MEDIA_PREFIXES.some(p => s.startsWith(p))) {
    if (s.includes('..')) return '';
    return s;
  }
  return '';
}

/**
 * 通过文件头魔数校验视频二进制：
 * - MP4：偏移 4..8 为 "ftyp"
 * - WebM：前 4 字节为 EBML 头 1A 45 DF A3
 */
function detectVideoExtByMagic(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') return 'mp4';
  if (buf[0] === 0x1A && buf[1] === 0x45 && buf[2] === 0xDF && buf[3] === 0xA3) return 'webm';
  return null;
}

function parseJsonSafe(raw, fallback) {
  if (raw && typeof raw === 'object') return raw;
  try {
    const v = JSON.parse(String(raw || ''));
    return v != null ? v : fallback;
  } catch (e) {
    return fallback;
  }
}

/**
 * 归一化可视化互动开场配置（类似图文落点选择器 + 挂起命令 + 可折叠开场白）
 */
function normalizeOpeningConfig(raw) {
  const src = parseJsonSafe(raw, null);
  if (!src || typeof src !== 'object' || Array.isArray(src)) return null;
  const rawCards = Array.isArray(src.cards) ? src.cards : [];
  const cards = [];
  rawCards.slice(0, 12).forEach((c, idx) => {
    if (!c || typeof c !== 'object') return;
    const title = txt(c.title, 40);
    if (!title) return;
    cards.push({
      id: txt(c.id || ('opt_' + (idx + 1)), 40).replace(/[^a-zA-Z0-9_-]/g, '_') || ('opt_' + (idx + 1)),
      title,
      image: validateMediaUrl(c.image, { allowDataSvg: true }),
      accent: /^#[0-9a-fA-F]{3,8}$/.test(String(c.accent || '').trim()) ? String(c.accent).trim() : '',
      desc: txt(c.desc, 200),
      command: txt(c.command, 1000) || (`我选择从「${title}」开始这段旅程。`)
    });
  });
  return {
    enabled: Boolean(src.enabled),
    badge: txt(src.badge, 60),
    title: txt(src.title, 80),
    subtitle: txt(src.subtitle, 120),
    notice: txt(src.notice, 200),
    banner_image: validateMediaUrl(src.banner_image, { allowDataSvg: true }),
    section_title: txt(src.section_title, 80),
    footer_hint: txt(src.footer_hint, 160),
    confirm_placeholder: txt(src.confirm_placeholder, 60) || '请先选择起点',
    confirm_prefix: txt(src.confirm_prefix, 40) || '确认选择：',
    confirm_hint: txt(src.confirm_hint, 120) || '确认后命令将挂起，点聊天栏发送才会生效。',
    monologue_label: txt(src.monologue_label, 40) || '阅读开场白',
    monologue_text: txt(src.monologue_text, 16000),
    cards
  };
}

function sanitizeFlags(flags) {
  const allowed = new Set(['g', 'i', 'm', 's', 'u', 'y']);
  const out = [];
  String(flags || 'g').split('').forEach(f => {
    if (allowed.has(f) && !out.includes(f)) out.push(f);
  });
  return out.join('') || 'g';
}

/**
 * 归一化角色卡自带的正则脚本数组（兼容 SillyTavern / RP-Hub 字段）
 */
function normalizeCardRegexScripts(raw) {
  const arr = Array.isArray(raw) ? raw : parseJsonSafe(raw, []);
  if (!Array.isArray(arr)) return [];
  const out = [];
  arr.slice(0, 200).forEach((s, idx) => {
    if (!s || typeof s !== 'object') return;
    let findRegex = txt(s.find_regex != null ? s.find_regex : (s.regex != null ? s.regex : s.findRegex), 32000);
    let flags = txt(s.flags || s.regexFlags, 16) || 'g';
    if (!findRegex) return;
    // 自动剥离 /pattern/flags 写法
    if (findRegex.startsWith('/') && findRegex.lastIndexOf('/') > 0) {
      const lastSlash = findRegex.lastIndexOf('/');
      const maybeFlags = findRegex.slice(lastSlash + 1);
      if (/^[gimsuy]*$/.test(maybeFlags)) {
        flags = maybeFlags || flags;
        findRegex = findRegex.slice(1, lastSlash);
      }
    }
    const replaceString = typeof s.replace_string === 'string'
      ? s.replace_string.slice(0, 500000)
      : (typeof s.replacement === 'string'
        ? s.replacement.slice(0, 500000)
        : (typeof s.replaceString === 'string' ? s.replaceString.slice(0, 500000) : ''));
    let placement = 'display';
    if (typeof s.placement === 'string' && ['display', 'prompt', 'both'].includes(s.placement)) {
      placement = s.placement;
    } else if (s.markdownOnly === true && !s.promptOnly) {
      placement = 'display';
    } else if (s.promptOnly === true && !s.markdownOnly) {
      placement = 'prompt';
    } else if (Array.isArray(s.placement)) {
      placement = s.markdownOnly ? 'display' : (s.promptOnly ? 'prompt' : 'both');
    }
    const enabled = s.disabled !== undefined ? !s.disabled : (s.enabled !== undefined ? Boolean(s.enabled) : true);
    const minDepth = s.min_depth != null ? parseInt(s.min_depth, 10) : (s.minDepth != null ? parseInt(s.minDepth, 10) : null);
    const maxDepth = s.max_depth != null ? parseInt(s.max_depth, 10) : (s.maxDepth != null ? parseInt(s.maxDepth, 10) : null);
    out.push({
      id: txt(s.id || ('card_rx_' + (idx + 1)), 60),
      name: txt(s.name || s.scriptName || ('卡内正则 ' + (idx + 1)), 100),
      find_regex: findRegex,
      replace_string: replaceString,
      flags: sanitizeFlags(flags),
      placement,
      enabled: enabled ? 1 : 0,
      sort_order: Number.isFinite(Number(s.sort_order)) ? parseInt(s.sort_order, 10) : idx,
      min_depth: Number.isFinite(minDepth) ? Math.max(0, minDepth) : null,
      max_depth: Number.isFinite(maxDepth) ? Math.max(0, maxDepth) : null,
      scope: 'character'
    });
  });
  return out;
}

/**
 * 归一化角色卡自带的 UI 模板数组
 */
function normalizeCardUiTemplates(raw) {
  const arr = Array.isArray(raw) ? raw : parseJsonSafe(raw, []);
  if (!Array.isArray(arr)) return [];
  const out = [];
  arr.slice(0, 30).forEach((t, idx) => {
    if (!t || typeof t !== 'object') return;
    const htmlTemplate = String(t.html_template != null ? t.html_template : (t.htmlTemplate || '')).slice(0, 500000);
    const name = txt(t.name || ('卡内面板 ' + (idx + 1)), 80);
    if (!name && !htmlTemplate) return;
    const rawKey = txt(t.template_key || t.id || ('card_ui_' + (idx + 1)), 48).replace(/[^a-zA-Z0-9_-]/g, '_');
    const rawSchema = t.schema_json != null ? t.schema_json : (t.variableSchema != null ? t.variableSchema : (t.schema != null ? t.schema : (t.rules != null ? t.rules : t.prompt)));
    const schemaStr = typeof rawSchema === 'string'
      ? rawSchema.slice(0, 64000)
      : JSON.stringify(rawSchema || {}).slice(0, 64000);
    const defaultVars = t.default_vars_json != null
      ? t.default_vars_json
      : (t.initialVariableState != null
        ? t.initialVariableState
        : (t.variableState != null ? t.variableState : t.initialVariables));
    const defaultVarsStr = typeof defaultVars === 'string'
      ? defaultVars.slice(0, 500000)
      : JSON.stringify(defaultVars || {}).slice(0, 500000);
    out.push({
      template_key: rawKey || ('card_ui_' + (idx + 1)),
      name,
      description: txt(t.description || '', 200),
      placement: t.placement === 'top' ? 'top' : 'bottom',
      schema_json: schemaStr,
      default_vars_json: defaultVarsStr,
      html_template: htmlTemplate,
      enabled: t.enabled === false || t.enabled === 0 ? 0 : 1,
      scope: 'character'
    });
  });
  return out;
}

function rowToMediaExt(row, roleId) {
  if (!row) {
    return {
      role_id: roleId || 0,
      intro_video_url: '',
      intro_video_poster: '',
      intro_video_autoplay: 1,
      intro_video_skippable: 1,
      opening_config: null,
      card_regex_scripts: [],
      card_ui_templates: []
    };
  }
  return {
    role_id: row.role_id,
    intro_video_url: row.intro_video_url || '',
    intro_video_poster: row.intro_video_poster || '',
    intro_video_autoplay: row.intro_video_autoplay === 0 ? 0 : 1,
    intro_video_skippable: row.intro_video_skippable === 0 ? 0 : 1,
    opening_config: row.opening_config_json ? normalizeOpeningConfig(row.opening_config_json) : null,
    card_regex_scripts: normalizeCardRegexScripts(row.card_regex_json),
    card_ui_templates: normalizeCardUiTemplates(row.card_ui_templates_json)
  };
}

function getRoleMediaExt(db, roleId) {
  const id = parseInt(roleId, 10) || 0;
  if (!db || !id) return rowToMediaExt(null, id);
  ensureRoleMediaTables(db);
  const row = queryOne(db, 'SELECT * FROM ai_role_media_ext WHERE role_id = ?', [id]);
  return rowToMediaExt(row, id);
}

function getRoleMediaExtMap(db, roleIds) {
  const map = new Map();
  if (!db || !Array.isArray(roleIds) || !roleIds.length) return map;
  ensureRoleMediaTables(db);
  const ids = [...new Set(roleIds.map(x => parseInt(x, 10)).filter(x => x > 0))];
  if (!ids.length) return map;
  const placeholders = ids.map(() => '?').join(',');
  const rows = queryAll(db, `SELECT * FROM ai_role_media_ext WHERE role_id IN (${placeholders})`, ids);
  rows.forEach(r => map.set(r.role_id, rowToMediaExt(r, r.role_id)));
  return map;
}

function saveRoleMediaExt(db, roleId, patch = {}) {
  const id = parseInt(roleId, 10) || 0;
  if (!db || !id) throw Object.assign(new Error('无效的角色 ID'), { status: 400 });
  ensureRoleMediaTables(db);
  const cur = getRoleMediaExt(db, id);
  const next = {
    intro_video_url: patch.intro_video_url !== undefined ? validateMediaUrl(patch.intro_video_url) : cur.intro_video_url,
    intro_video_poster: patch.intro_video_poster !== undefined ? validateMediaUrl(patch.intro_video_poster) : cur.intro_video_poster,
    intro_video_autoplay: patch.intro_video_autoplay !== undefined ? (patch.intro_video_autoplay ? 1 : 0) : cur.intro_video_autoplay,
    intro_video_skippable: patch.intro_video_skippable !== undefined ? (patch.intro_video_skippable ? 1 : 0) : cur.intro_video_skippable,
    opening_config: patch.opening_config !== undefined ? normalizeOpeningConfig(patch.opening_config) : cur.opening_config,
    card_regex_scripts: patch.card_regex_scripts !== undefined ? normalizeCardRegexScripts(patch.card_regex_scripts) : cur.card_regex_scripts,
    card_ui_templates: patch.card_ui_templates !== undefined ? normalizeCardUiTemplates(patch.card_ui_templates) : cur.card_ui_templates
  };
  const openingJson = next.opening_config ? JSON.stringify(next.opening_config) : '';
  const regexJson = JSON.stringify(next.card_regex_scripts || []);
  const tplJson = JSON.stringify(next.card_ui_templates || []);
  const exist = queryOne(db, 'SELECT role_id FROM ai_role_media_ext WHERE role_id = ?', [id]);
  if (exist) {
    db.run(`UPDATE ai_role_media_ext
      SET intro_video_url = ?, intro_video_poster = ?, intro_video_autoplay = ?, intro_video_skippable = ?,
          opening_config_json = ?, card_regex_json = ?, card_ui_templates_json = ?, updated_at = CURRENT_TIMESTAMP
      WHERE role_id = ?`,
    [next.intro_video_url, next.intro_video_poster, next.intro_video_autoplay, next.intro_video_skippable,
      openingJson, regexJson, tplJson, id]);
  } else {
    db.run(`INSERT INTO ai_role_media_ext
      (role_id, intro_video_url, intro_video_poster, intro_video_autoplay, intro_video_skippable,
       opening_config_json, card_regex_json, card_ui_templates_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, next.intro_video_url, next.intro_video_poster, next.intro_video_autoplay, next.intro_video_skippable,
      openingJson, regexJson, tplJson]);
  }
  saveDatabase();
  return getRoleMediaExt(db, id);
}

// ============ 会话级模块化 RP 规则 ============

function normalizeRpRules(raw) {
  const src = parseJsonSafe(raw, {});
  const obj = src && typeof src === 'object' ? src : {};
  const pm = String(obj.person_mode || 'auto');
  return {
    anti_robbery: Boolean(obj.anti_robbery),
    anti_deification: Boolean(obj.anti_deification),
    anti_repeat: Boolean(obj.anti_repeat),
    de_user_centric: Boolean(obj.de_user_centric),
    story_panels: Boolean(obj.story_panels),
    person_mode: ALLOWED_PERSON_MODES.includes(pm) ? pm : 'auto'
  };
}

function getConvRpRules(db, convId) {
  const id = parseInt(convId, 10) || 0;
  if (!db || !id) return Object.assign({}, DEFAULT_RP_RULES);
  ensureRoleMediaTables(db);
  const row = queryOne(db, 'SELECT rules_json FROM ai_conv_rp_rules WHERE conversation_id = ?', [id]);
  if (!row) return Object.assign({}, DEFAULT_RP_RULES);
  return normalizeRpRules(row.rules_json);
}

function saveConvRpRules(db, convId, patch = {}) {
  const id = parseInt(convId, 10) || 0;
  if (!db || !id) throw Object.assign(new Error('无效的会话 ID'), { status: 400 });
  ensureRoleMediaTables(db);
  const cur = getConvRpRules(db, id);
  const next = normalizeRpRules(Object.assign({}, cur, patch || {}));
  const json = JSON.stringify(next);
  const exist = queryOne(db, 'SELECT conversation_id FROM ai_conv_rp_rules WHERE conversation_id = ?', [id]);
  if (exist) {
    db.run('UPDATE ai_conv_rp_rules SET rules_json = ?, updated_at = CURRENT_TIMESTAMP WHERE conversation_id = ?', [json, id]);
  } else {
    db.run('INSERT INTO ai_conv_rp_rules (conversation_id, rules_json) VALUES (?, ?)', [id, json]);
  }
  saveDatabase();
  return next;
}

/**
 * 组装模块化 RP 规则系统提示词（净室编写）
 */
function buildRpRulesPrompt(rules, userName) {
  const r = normalizeRpRules(rules);
  const uName = txt(userName, 40) || '用户';
  const blocks = [];
  if (r.anti_robbery) {
    blocks.push(`【边界规则】承接「${uName}」已明确给出的言行及其客观结果，不得擅自替「${uName}」新增未表达的台词、决定、动作或心理活动；需要回应时自然停在可交互的位置。`);
  }
  if (r.anti_deification) {
    blocks.push('【因果约束】所有角色均受限于自身认知范围、能力边界与环境代价；不得读心、预知或让他人无理由盲目崇拜与服从。关系变化必须源于真实互动积累。');
  }
  if (r.anti_repeat) {
    blocks.push('【节奏约束】推进剧情时避免复述上一轮已完整写过的台词、动作与场景描写，直接切入新的反馈、冲突或状态变化，避免套路化句式循环。');
  }
  if (r.de_user_centric) {
    blocks.push('【群像视角】世界并非围绕单一观察者运转；其他角色各自持有目标、日程与立场，依据剧情因果自然行动与互动。');
  }
  if (r.story_panels) {
    blocks.push('【互动面板】当剧情出现关键分支、地点信息或状态清单时，可在回复末尾附带结构紧凑的 HTML 互动卡片（使用 `data-slash="指令"` 属性标注可点击选项按钮），风格贴合当前氛围。');
  }
  if (r.person_mode === 'second') {
    blocks.push(`【叙事人称】除角色自身对白外，叙述中请统一使用第二人称「你」来指代「${uName}」。`);
  } else if (r.person_mode === 'third') {
    blocks.push(`【叙事人称】除角色自身对白外，叙述中请统一使用第三人称并直接称呼「${uName}」。`);
  }
  return blocks.join('\n');
}

// ============ 原创官方互动开场示范卡播种 ============

function makeSvgCover(c1, c2, c3, motif) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 280"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="55%" stop-color="${c2}"/><stop offset="100%" stop-color="${c3}"/></linearGradient></defs><rect width="480" height="280" fill="url(#g)"/>${motif}</svg>`;
  return 'data:image/svg+xml;base64,' + Buffer.from(svg, 'utf8').toString('base64');
}

const DEMO_ROLE_NAME = '星海纪元 · 起源观测站';

function buildDemoOpeningConfig() {
  return {
    enabled: true,
    badge: '✦ 纪元零年 · 第一昼 ✦',
    title: '星海纪元 · 起源',
    subtitle: '破晓观测',
    notice: '✦ 星域态势板已启用，选定降落生态带并发送指令后正式开启第一回合。',
    banner_image: makeSvgCover('#091326', '#162a4a', '#243b55',
      '<circle cx="360" cy="70" r="140" fill="#38bdf8" fill-opacity="0.16"/><circle cx="110" cy="240" r="180" fill="#f59e0b" fill-opacity="0.12"/><path d="M0 220 Q160 150 320 205 T480 185 L480 280 L0 280Z" fill="#0b1220" fill-opacity="0.65"/>'),
    section_title: '选择你的初始生态落点',
    footer_hint: '择一处落点，见证第一支观测火种如何在未知星表生根。',
    confirm_placeholder: '请先选择落点',
    confirm_prefix: '确认降落：',
    confirm_hint: '确认后命令将挂起，点聊天栏发送才会生效。',
    monologue_label: '阅读开场白',
    monologue_text: '天际线尚未彻底亮透，轨道舱的冷凝玻璃上滑落最后一滴灰白色的霜露。\n\n主控台发出一声低沉的嗡鸣，六处可着陆的生态信标在星表上依次亮起微光。你只有一次免损耗空投的机会——决定好之后，第一页观测日志便从那里写下。',
    cards: [
      {
        id: 'abyss_vent',
        title: '深渊热泉塔',
        image: makeSvgCover('#04101e', '#0c2740', '#7c2d12',
          '<path d="M180 280 L215 110 L245 140 L265 95 L300 280Z" fill="#0f172a"/><circle cx="240" cy="110" r="64" fill="#fb923c" fill-opacity="0.28"/><circle cx="230" cy="60" r="18" fill="#fdba74" fill-opacity="0.3"/>'),
        accent: '#f97316',
        desc: '高压幽暗的海底裂谷，硫化物热羽流在黑石塔顶翻涌，孕育着不依赖阳光的原始化学群落。',
        command: '空投指令：选择「深渊热泉塔」作为初始落点。启动耐压探测舱，开始海底热液生态观测。'
      },
      {
        id: 'coral_ring',
        title: '浅海珊瑚环',
        image: makeSvgCover('#062c43', '#0e7490', '#2dd4bf',
          '<circle cx="250" cy="40" r="120" fill="#a5f3fc" fill-opacity="0.25"/><path d="M0 190 Q120 165 240 195 T480 175 L480 280 L0 280Z" fill="#083344" fill-opacity="0.65"/>'),
        accent: '#22d3ee',
        desc: '阳光透过清澈潮汐洒入浅海，悬浮微光藻与层叠礁体构成温柔而富饶的初始温床。',
        command: '空投指令：选择「浅海珊瑚环」作为初始落点。展开两栖浮标，记录浅海光带里的初代生命迹象。'
      },
      {
        id: 'aurora_glacier',
        title: '极光冰裂谷',
        image: makeSvgCover('#091930', '#134e4a', '#1e3a8a',
          '<path d="M0 110 Q140 40 280 100 T480 70" stroke="#34d399" stroke-width="26" stroke-opacity="0.28" fill="none"/><path d="M0 230 L90 140 L180 215 L290 120 L390 210 L480 160 L480 280 L0 280Z" fill="#cbd5e1" fill-opacity="0.2"/>'),
        accent: '#34d399',
        desc: '翡翠色极光常年在万年冰穹上舞动，冰缝深处藏着封存数千万年的液态暗河与古老星尘。',
        command: '空投指令：选择「极光冰裂谷」作为初始落点。架设热能锚点，沿冰层裂隙探测地下液态暗河。'
      },
      {
        id: 'crimson_canyon',
        title: '赤岩裂隙带',
        image: makeSvgCover('#3b120e', '#9a3412', '#f59e0b',
          '<circle cx="380" cy="65" r="56" fill="#fef3c7" fill-opacity="0.4"/><path d="M0 180 L130 130 L210 210 L350 115 L480 190 L480 280 L0 280Z" fill="#451a03" fill-opacity="0.65"/>'),
        accent: '#fbbf24',
        desc: '铁矿红岩被季风雕琢出百米深峡，干涸河道在黄昏折射金光，地层中残留着未知金属脉络。',
        command: '空投指令：选择「赤岩裂隙带」作为初始落点。释放巡航测绘无人机，顺着赤岩河谷搜寻水源与矿脉。'
      },
      {
        id: 'cloud_reef',
        title: '云海浮空礁',
        image: makeSvgCover('#1e1b4b', '#3730a3', '#818cf8',
          '<ellipse cx="140" cy="210" rx="130" ry="38" fill="#e0e7ff" fill-opacity="0.22"/><ellipse cx="340" cy="185" rx="140" ry="42" fill="#c7d2fe" fill-opacity="0.2"/><path d="M180 180 Q240 120 300 180 L255 235 L220 235Z" fill="#1e293b" fill-opacity="0.72"/>'),
        accent: '#a78bfa',
        desc: '受行星磁异常托起的悬空岩礁漂浮在平流层云海之上，风速湍急却能俯瞰整片星陆变迁。',
        command: '空投指令：选择「云海浮空礁」作为初始落点。启动磁锚稳定器，在云海浮礁上建立高空前哨站。'
      },
      {
        id: 'meteor_lake',
        title: '星陨陨石湖',
        image: makeSvgCover('#0f172a', '#1e293b', '#475569',
          '<circle cx="240" cy="70" r="46" fill="#e2e8f0" fill-opacity="0.8"/><ellipse cx="240" cy="215" rx="150" ry="36" fill="#38bdf8" fill-opacity="0.22"/><path d="M0 190 Q100 165 150 215 Q240 250 330 215 Q380 165 480 190 L480 280 L0 280Z" fill="#020617" fill-opacity="0.75"/>'),
        accent: '#93c5fd',
        desc: '巨型天外陨石撞击形成的环形镜湖，夜空双月倒映水面，湖底偶有周期性高频脉冲传出。',
        command: '空投指令：选择「星陨陨石湖」作为初始落点。沿环形湖岸布设声呐阵，追踪湖底神秘脉冲源头。'
      }
    ]
  };
}

function seedDemoInteractiveRole(db) {
  if (!db || seededDbs.has(db)) return null;
  ensureRoleMediaTables(db);
  try {
    let exist = queryOne(db, 'SELECT id FROM ai_roles WHERE name = ? AND is_official = 1', [DEMO_ROLE_NAME]);
    if (!exist) {
      db.run(`INSERT INTO ai_roles (name, description, personality, scenario, system_prompt, greeting, category, avatar, is_official, source_type, creator)
        VALUES (?, ?, ?, ?, ?, ?, 'rp', ?, 1, 'official', 'this web 官方示范')`,
      [
        DEMO_ROLE_NAME,
        '原创科幻星表探索互动角色卡示范：体验「开局落点选择 → 命令挂起 → 点发送生效 → 折叠阅读开场白」。',
        '冷静克制、富有画面感的星海观测记录者与世界叙事主持（GM）。',
        '未知类地行星「星海纪元」轨道空投前夕，六处生态带同时亮起着陆信标。',
        '你是「星海纪元 · 起源观测站」的叙事主持与生态演化模拟系统。根据观测员选定的初始落点，以细腻、具象、富有科幻纪录片质感的方式展开场景描写。每轮末尾提供 2-3 个简洁的后续探索选项，可以使用 <details> 或 HTML 互动按钮（带 data-slash="指令" 属性）呈现可点击选择。始终遵守用户边界，不替观测员做未声明的决定。',
        '轨道舱的冷凝玻璃滑落最后一滴霜露，六处着陆信标已在星表上亮起。请选择你的初始生态落点，点击「确认降落」并在聊天栏发送指令后正式启程。',
        makeSvgCover('#0f172a', '#1d4ed8', '#38bdf8', '<circle cx="240" cy="140" r="82" fill="#e0f2fe" fill-opacity="0.22"/><circle cx="240" cy="140" r="46" fill="#0ea5e9" fill-opacity="0.55"/>')
      ]);
      exist = queryOne(db, 'SELECT id FROM ai_roles WHERE name = ? AND is_official = 1', [DEMO_ROLE_NAME]);
    }
    if (exist && exist.id) {
      const extRow = queryOne(db, 'SELECT role_id, opening_config_json FROM ai_role_media_ext WHERE role_id = ?', [exist.id]);
      if (!extRow || !extRow.opening_config_json) {
        saveRoleMediaExt(db, exist.id, { opening_config: buildDemoOpeningConfig() });
      }
      seededDbs.add(db);
      return exist.id;
    }
  } catch (e) {
    // 播种失败不阻塞正常请求
  }
  seededDbs.add(db);
  return null;
}

// ============ 角色表情差分立绘（Sprites，伴随表 ai_role_expressions） ============

const ensuredExpr = new WeakSet();
function ensureExpressionsTable(db) {
  if (!db || ensuredExpr.has(db)) return;
  try {
    db.run(`CREATE TABLE IF NOT EXISTS ai_role_expressions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      role_id INTEGER NOT NULL,
      emotion_key TEXT NOT NULL,
      label TEXT DEFAULT '',
      image_url TEXT NOT NULL,
      sort_order INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(role_id, emotion_key),
      FOREIGN KEY (role_id) REFERENCES ai_roles(id) ON DELETE CASCADE
    )`);
  } catch (e) { /* ignore */ }
  ensuredExpr.add(db);
}

function listRoleExpressions(db, roleId) {
  const id = parseInt(roleId, 10) || 0;
  if (!db || !id) return [];
  ensureExpressionsTable(db);
  return queryAll(db, 'SELECT * FROM ai_role_expressions WHERE role_id = ? ORDER BY sort_order ASC, id ASC', [id]);
}

function saveRoleExpression(db, roleId, payload = {}) {
  const id = parseInt(roleId, 10) || 0;
  if (!db || !id) throw Object.assign(new Error('无效的角色 ID'), { status: 400 });
  ensureExpressionsTable(db);
  const emotionKey = String(payload.emotion_key || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 40);
  const imageUrl = validateMediaUrl(payload.image_url);
  if (!emotionKey || !imageUrl) throw Object.assign(new Error('情绪键与安全图片地址不能为空'), { status: 400 });
  const label = txt(payload.label || emotionKey, 40);
  const sortOrder = parseInt(payload.sort_order, 10) || 0;
  db.run(`INSERT OR REPLACE INTO ai_role_expressions (role_id, emotion_key, label, image_url, sort_order)
    VALUES (?, ?, ?, ?, ?)`, [id, emotionKey, label, imageUrl, sortOrder]);
  saveDatabase();
  return listRoleExpressions(db, id);
}

function deleteRoleExpression(db, roleId, emotionKey) {
  ensureExpressionsTable(db);
  db.run('DELETE FROM ai_role_expressions WHERE role_id = ? AND emotion_key = ?', [parseInt(roleId, 10) || 0, String(emotionKey || '')]);
  saveDatabase();
  return true;
}

const EMOTION_KEYWORDS = [
  ['happy', /开心|高兴|微笑|笑起来|喜悦|smile|happy|laugh|joy/i],
  ['shy', /害羞|脸红|不好意思|羞涩|blush|shy|embarrass/i],
  ['angry', /生气|愤怒|恼火|皱眉|angry|mad|furious|frown/i],
  ['sad', /难过|伤心|哭泣|落泪|忧伤|sad|cry|tears|sorrow/i],
  ['surprised', /惊讶|震惊|瞪大|意外|surprise|shock|gasp/i],
  ['neutral', /平静|冷静|淡然|neutral|calm/i]
];

function detectMessageEmotion(text) {
  const s = String(text || '');
  const tag = s.match(/\[(?:mood|emotion|sprite):\s*([a-z0-9_-]{1,32})\]/i);
  if (tag) return tag[1].toLowerCase();
  for (const [emo, re] of EMOTION_KEYWORDS) {
    if (re.test(s)) return emo;
  }
  return 'neutral';
}

function cloneRoleMediaAndExpressions(db, srcRoleId, dstRoleId) {
  const srcId = parseInt(srcRoleId, 10) || 0;
  const dstId = parseInt(dstRoleId, 10) || 0;
  if (!db || !srcId || !dstId || srcId === dstId) return { mediaCloned: false, expressionsCloned: 0 };
  ensureRoleMediaTables(db);
  ensureExpressionsTable(db);
  let mediaCloned = false;
  let expressionsCloned = 0;
  try {
    const ext = queryOne(db, 'SELECT * FROM ai_role_media_ext WHERE role_id = ?', [srcId]);
    if (ext) {
      db.run(`INSERT OR REPLACE INTO ai_role_media_ext
        (role_id, intro_video_url, intro_video_poster, intro_video_autoplay, intro_video_skippable,
         opening_config_json, card_regex_json, card_ui_templates_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      [dstId, ext.intro_video_url || '', ext.intro_video_poster || '',
        ext.intro_video_autoplay ? 1 : 0, ext.intro_video_skippable === 0 ? 0 : 1,
        ext.opening_config_json || '', ext.card_regex_json || '[]', ext.card_ui_templates_json || '[]']);
      mediaCloned = true;
    }
  } catch (e) { /* ignore missing table */ }
  try {
    const exprs = queryAll(db, 'SELECT emotion_key, label, image_url, sort_order FROM ai_role_expressions WHERE role_id = ? ORDER BY sort_order ASC, id ASC', [srcId]);
    exprs.forEach(ex => {
      db.run(`INSERT OR REPLACE INTO ai_role_expressions (role_id, emotion_key, label, image_url, sort_order)
        VALUES (?, ?, ?, ?, ?)`,
      [dstId, ex.emotion_key, ex.label || ex.emotion_key, ex.image_url, ex.sort_order || 0]);
      expressionsCloned++;
    });
  } catch (e) { /* ignore missing table */ }
  return { mediaCloned, expressionsCloned };
}

module.exports = {
  DEFAULT_RP_RULES,
  ensureRoleMediaTables,
  ensureExpressionsTable,
  listRoleExpressions,
  saveRoleExpression,
  deleteRoleExpression,
  cloneRoleMediaAndExpressions,
  detectMessageEmotion,
  validateMediaUrl,
  detectVideoExtByMagic,
  normalizeOpeningConfig,
  normalizeCardRegexScripts,
  normalizeCardUiTemplates,
  getRoleMediaExt,
  getRoleMediaExtMap,
  saveRoleMediaExt,
  normalizeRpRules,
  getConvRpRules,
  saveConvRpRules,
  buildRpRulesPrompt,
  seedDemoInteractiveRole,
  DEMO_ROLE_NAME
};
