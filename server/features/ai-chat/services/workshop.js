/**
 * AI 双工坊服务：
 *   1. AI 角色卡工坊：概念生卡（V2/V3 完整结构 + 世界书 + 正则）& 局部改卡左右 Diff
 *   2. 对话转小说 & 三视角 AI 书评团工坊 + 联动本站 /novels 小说库发布
 */
const fs = require('fs');
const path = require('path');
const appRoot = require('../../../core/infra/app-root');
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');
const { resolveSlotModel } = require('./provider');
const { callChatCompletion } = require('./provider');
const characterCards = require('./characters');

function extractJsonObject(rawText) {
  const s = String(rawText || '').trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : s;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('模型未返回有效 JSON 结构');
  return JSON.parse(candidate.slice(start, end + 1));
}

const CARD_FIELD_LABELS = {
  name: '角色名称',
  description: '角色简介',
  personality: '性格特征',
  scenario: '所处场景',
  system_prompt: '核心系统设定',
  greeting: '主开场白',
  alternate_greetings: '备选开场白',
  examples: '示例对话',
  post_history_instructions: '后置指令',
  tags: '标签',
  world_book_entries: '配套世界书条目'
};

function computeCardDiff(originalCard, updatedCard) {
  const orig = originalCard || {};
  const next = updatedCard || {};
  const diffs = [];
  Object.keys(CARD_FIELD_LABELS).forEach(field => {
    const beforeVal = orig[field] !== undefined ? orig[field] : (Array.isArray(orig[field]) ? [] : '');
    const afterVal = next[field] !== undefined ? next[field] : beforeVal;
    const beforeStr = typeof beforeVal === 'string' ? beforeVal : JSON.stringify(beforeVal, null, 2);
    const afterStr = typeof afterVal === 'string' ? afterVal : JSON.stringify(afterVal, null, 2);
    if (beforeStr.trim() !== afterStr.trim()) {
      diffs.push({
        field,
        label: CARD_FIELD_LABELS[field],
        before: beforeVal,
        after: afterVal,
        beforePreview: beforeStr,
        afterPreview: afterStr
      });
    }
  });
  return diffs;
}

/**
 * 概念一句话生成完整角色卡草稿
 */
async function generateCharacterDraft(db, user, opts = {}) {
  const concept = String(opts.concept || '').trim().slice(0, 1500);
  if (!concept) throw Object.assign(new Error('请输入角色卡创意概念或大纲'), { status: 400 });
  const includeWorldBook = opts.includeWorldBook !== false;
  const includeAltGreetings = opts.includeAltGreetings !== false;
  const includeRegex = Boolean(opts.includeRegex);

  const modelInfo = resolveSlotModel(db, user.id, 'workshop', opts.model);
  const sysPrompt =
    '你是一位资深的中文互动角色卡架构师。请根据用户的创意概念，设计一张高完成度、可直接用于沉浸式角色扮演的角色卡 JSON。\n' +
    '严格只输出一个 JSON 对象（不要输出任何 Markdown 之外的解释），字段如下：\n' +
    '{\n' +
    '  "name": "角色名（<=20字）",\n' +
    '  "description": "角色一句话定位与外貌/背景概括（<=220字）",\n' +
    '  "personality": "性格关键词、行为准则、口癖与弱点",\n' +
    '  "scenario": "当前初始舞台与双方关系设定",\n' +
    '  "system_prompt": "给 AI 扮演该角色的核心人设指令（含称呼、禁区、文风）",\n' +
    '  "greeting": "富有画面感与对话钩子的开场白（可用 {{user}} 指代玩家）",\n' +
    (includeAltGreetings ? '  "alternate_greetings": ["备选开场白1", "备选开场白2"],\n' : '') +
    '  "examples": "<START>\\n{{user}}: ...\\n{{char}}: ...",\n' +
    '  "tags": ["标签1", "标签2", "标签3"],\n' +
    '  "image_prompt": "用于 AI 生图的纯英文角色立绘提示词（外貌、服饰、光影、构图）"' +
    (includeWorldBook ? ',\n  "world_book_entries": [{"key": "触发词1,触发词2", "content": "世界观设定", "position": "before_char", "constant": false}]' : '') +
    (includeRegex ? ',\n  "regex_scripts": [{"name": "美化动作", "find_regex": "\\\\*([^\\\\*]+)\\\\*", "replace_string": "（$1）", "flags": "g", "placement": "display"}]' : '') +
    '\n}';

  let res;
  try {
    res = await callChatCompletion(modelInfo, [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: `创意概念：\n${concept}` }
    ], { stream: false, timeout: 90000, genParams: { temperature: 0.75, max_tokens: 3200 } });
  } catch (err) {
    if (!opts.replyToolCompat) {
      res = await callChatCompletion(modelInfo, [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: `创意概念：\n${concept}` }
      ], { stream: false, timeout: 90000, replyToolCompat: true, genParams: { temperature: 0.75, max_tokens: 3200 } });
    } else {
      throw err;
    }
  }

  const raw = extractJsonObject(res.content);
  const norm = characterCards.normalizeCard(raw);
  return {
    card: Object.assign({}, norm, {
      image_prompt: String(raw.image_prompt || '').slice(0, 400),
      world_book_entries: Array.isArray(raw.world_book_entries) ? raw.world_book_entries.slice(0, 12) : [],
      regex_scripts: Array.isArray(raw.regex_scripts) ? raw.regex_scripts.slice(0, 5) : []
    }),
    usage: res.usage || null,
    model: modelInfo.model_key
  };
}

/**
 * AI 局部改卡：返回字段级 Diff 集合供前端左右对照勾选
 */
async function generateCharacterDiff(db, user, currentCard, instruction, modelKey) {
  const inst = String(instruction || '').trim().slice(0, 1200);
  if (!inst) throw Object.assign(new Error('请输入修改要求'), { status: 400 });
  const modelInfo = resolveSlotModel(db, user.id, 'workshop', modelKey);

  const compactOrig = {
    name: currentCard.name || '',
    description: currentCard.description || '',
    personality: currentCard.personality || '',
    scenario: currentCard.scenario || '',
    system_prompt: currentCard.system_prompt || '',
    greeting: currentCard.greeting || '',
    alternate_greetings: Array.isArray(currentCard.alternate_greetings) ? currentCard.alternate_greetings : [],
    examples: currentCard.examples || '',
    post_history_instructions: currentCard.post_history_instructions || '',
    tags: Array.isArray(currentCard.tags) ? currentCard.tags : [],
    world_book_entries: Array.isArray(currentCard.world_book_entries) ? currentCard.world_book_entries : []
  };

  const sysPrompt =
    '你是一位角色卡精修编辑。用户会提供现有角色卡 JSON 与修改指令。\n' +
    '请仅修改需要调整的字段，未要求修改的字段保持原值不变。\n' +
    '严格只输出修改后的完整 JSON 对象（字段名与输入一致，不要输出多余说明）。';

  let res;
  try {
    res = await callChatCompletion(modelInfo, [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: `现有角色卡：\n${JSON.stringify(compactOrig)}\n\n修改要求：\n${inst}` }
    ], { stream: false, timeout: 90000, genParams: { temperature: 0.6, max_tokens: 3200 } });
  } catch (err) {
    res = await callChatCompletion(modelInfo, [
      { role: 'system', content: sysPrompt },
      { role: 'user', content: `现有角色卡：\n${JSON.stringify(compactOrig)}\n\n修改要求：\n${inst}` }
    ], { stream: false, timeout: 90000, replyToolCompat: true, genParams: { temperature: 0.6, max_tokens: 3200 } });
  }

  const updated = extractJsonObject(res.content);
  const diffs = computeCardDiff(compactOrig, updated);
  return { diffs, updated, usage: res.usage || null, model: modelInfo.model_key };
}

// ============ 对话转小说 & 三视角书评团工坊 ============

function ensureNovelWorkshopTables(db) {
  if (!db) return;
  db.run(`CREATE TABLE IF NOT EXISTS ai_novel_projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    conversation_id INTEGER,
    title TEXT NOT NULL,
    summary TEXT DEFAULT '',
    style_prompt TEXT DEFAULT '',
    published_novel_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS ai_novel_draft_chapters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    chapter_number INTEGER DEFAULT 1,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    word_count INTEGER DEFAULT 0,
    reviews_json TEXT DEFAULT '{}',
    published_chapter_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (project_id) REFERENCES ai_novel_projects(id) ON DELETE CASCADE
  )`);
}

function listNovelProjects(db, userId) {
  ensureNovelWorkshopTables(db);
  const projects = queryAll(db, 'SELECT * FROM ai_novel_projects WHERE user_id = ? ORDER BY updated_at DESC, id DESC', [userId]);
  return projects.map(p => {
    const chapters = queryAll(db, 'SELECT * FROM ai_novel_draft_chapters WHERE project_id = ? ORDER BY chapter_number ASC, id ASC', [p.id]);
    return Object.assign({}, p, { chapters });
  });
}

function createNovelProject(db, userId, payload = {}) {
  ensureNovelWorkshopTables(db);
  const title = String(payload.title || '未命名小说项目').trim().slice(0, 100);
  const summary = String(payload.summary || '').trim().slice(0, 1000);
  const stylePrompt = String(payload.style_prompt || '').trim().slice(0, 500);
  const convId = parseInt(payload.conversation_id, 10) || null;
  db.run('INSERT INTO ai_novel_projects (user_id, conversation_id, title, summary, style_prompt) VALUES (?, ?, ?, ?, ?)',
    [userId, convId, title, summary, stylePrompt]);
  saveDatabase();
  const row = queryOne(db, 'SELECT * FROM ai_novel_projects WHERE id = last_insert_rowid()');
  return Object.assign({}, row, { chapters: [] });
}

async function extractChapterFromConversation(db, user, project, conv, opts = {}) {
  ensureNovelWorkshopTables(db);
  const branchId = conv.current_branch_id || 0;
  const msgs = queryAll(db,
    "SELECT id, role, content FROM ai_messages WHERE conversation_id = ? AND branch_id = ? AND role IN ('user','assistant') AND (is_active = 1 OR is_active IS NULL) ORDER BY id ASC",
    [conv.id, branchId]
  );
  if (!msgs.length) throw Object.assign(new Error('该会话当前分支暂无消息可提炼'), { status: 400 });

  const fromFloor = Math.max(parseInt(opts.fromFloor, 10) || 1, 1);
  const toFloor = Math.min(parseInt(opts.toFloor, 10) || msgs.length, msgs.length);
  const slice = msgs.slice(fromFloor - 1, Math.max(fromFloor, toFloor));
  const rawTranscript = slice.map((m, i) => {
    const clean = String(m.content || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/<status>[\s\S]*?<\/status>/gi, '')
      .replace(/<ui_state[\s\S]*?<\/ui_state>/gi, '')
      .replace(/\[illust:[^\]]+\]/gi, '')
      .trim();
    return `[${m.role === 'user' ? '玩家' : '角色'} #${fromFloor + i}] ${clean}`;
  }).join('\n\n').slice(0, 14000);

  const pov = opts.pov === 'first' ? '第一人称（我）' : '第三人称';
  const styleNote = String(opts.stylePrompt || project.style_prompt || '细腻流畅的中文小说文风，补充动作神态与环境氛围').slice(0, 400);
  const modelInfo = resolveSlotModel(db, user.id, 'workshop', opts.model);

  const res = await callChatCompletion(modelInfo, [
    {
      role: 'system',
      content:
        `你是一位专业小说改编作家。请把以下角色扮演对话记录润色改编为一章完整连贯的小说正文。\n` +
        `要求：1) 采用${pov}视角；2) 风格要求：${styleNote}；3) 去除所有系统提示、状态栏与元话语，保留剧情与对白张力；\n` +
        `4) 第一行以 \`# 章节标题\` 开头，空一行后输出正文。`
    },
    { role: 'user', content: rawTranscript }
  ], { stream: false, timeout: 120000, genParams: { temperature: 0.72, max_tokens: 3600 } });

  const fullText = String(res.content || '').trim();
  const lines = fullText.split(/\r?\n/);
  let chapTitle = String(opts.chapterTitle || '').trim();
  let body = fullText;
  if (lines[0] && /^#\s+/.test(lines[0])) {
    if (!chapTitle) chapTitle = lines[0].replace(/^#\s+/, '').trim().slice(0, 80);
    body = lines.slice(1).join('\n').trim();
  }
  if (!chapTitle) chapTitle = '第 1 章';

  const countRow = queryOne(db, 'SELECT COALESCE(MAX(chapter_number), 0) AS m FROM ai_novel_draft_chapters WHERE project_id = ?', [project.id]);
  const nextNum = ((countRow && countRow.m) || 0) + 1;
  const wordCount = body.replace(/\s+/g, '').length;

  db.run('INSERT INTO ai_novel_draft_chapters (project_id, chapter_number, title, content, word_count) VALUES (?, ?, ?, ?, ?)',
    [project.id, nextNum, chapTitle, body, wordCount]);
  db.run('UPDATE ai_novel_projects SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [project.id]);
  saveDatabase();

  return queryOne(db, 'SELECT * FROM ai_novel_draft_chapters WHERE id = last_insert_rowid()');
}

async function generateThreePerspectiveReviews(db, user, chapter, modelKey) {
  ensureNovelWorkshopTables(db);
  const modelInfo = resolveSlotModel(db, user.id, 'workshop', modelKey);
  const excerpt = String(chapter.content || '').slice(0, 8000);
  if (!excerpt) throw Object.assign(new Error('章节正文为空'), { status: 400 });

  const sysPrompt =
    '请以三位不同身份组成的「AI 书评团」点评用户提交的小说章节，严格只输出 JSON：\n' +
    '{\n' +
    '  "public_reader": "🍿 大众读者视角：评价阅读爽点、代入感、情绪波动与追读欲望（150-220字）",\n' +
    '  "veteran_reader": "🧐 资深书虫视角：挑刺设定逻辑、角色动机合理性与节奏拖沓/跳跃处（150-220字）",\n' +
    '  "pro_author": "✒️ 专业作者视角：分析镜头语言、对白张力、信息密度并给出具体可执行的改稿建议（180-260字）"\n' +
    '}';

  const res = await callChatCompletion(modelInfo, [
    { role: 'system', content: sysPrompt },
    { role: 'user', content: `章节标题：${chapter.title}\n\n正文：\n${excerpt}` }
  ], { stream: false, timeout: 90000, genParams: { temperature: 0.65, max_tokens: 1800 } });

  const reviews = extractJsonObject(res.content);
  db.run('UPDATE ai_novel_draft_chapters SET reviews_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [JSON.stringify(reviews), chapter.id]);
  saveDatabase();
  return reviews;
}

/**
 * 将工坊项目与章节发布（或追加）到本站 /novels 小说库（调用前需校验 novels.create/novels.manage）
 */
function publishProjectToNovels(db, user, project, targetNovelId) {
  ensureNovelWorkshopTables(db);
  const chapters = queryAll(db, 'SELECT * FROM ai_novel_draft_chapters WHERE project_id = ? ORDER BY chapter_number ASC, id ASC', [project.id]);
  if (!chapters.length) throw Object.assign(new Error('该项目尚无章节可发布'), { status: 400 });

  let novelId = parseInt(targetNovelId || project.published_novel_id, 10) || 0;
  if (novelId) {
    const existingNovel = queryOne(db, 'SELECT id, uploaded_by FROM novels WHERE id = ?', [novelId]);
    if (!existingNovel) throw Object.assign(new Error('目标小说不存在'), { status: 404 });
  } else {
    db.run('INSERT INTO novels (title, author, description, status, uploaded_by) VALUES (?, ?, ?, ?, ?)',
      [project.title, user.nickname || user.username, project.summary || '由 AI 对话工坊创作发布', 'published', user.id]);
    const created = queryOne(db, 'SELECT id FROM novels WHERE id = last_insert_rowid()');
    novelId = created.id;
    db.run('UPDATE ai_novel_projects SET published_novel_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [novelId, project.id]);
  }

  const novelDir = path.join(appRoot.dataDir, 'novels', String(novelId));
  fs.mkdirSync(novelDir, { recursive: true });

  const maxRow = queryOne(db, 'SELECT COALESCE(MAX(chapter_number), 0) AS m FROM novel_chapters WHERE novel_id = ?', [novelId]);
  let chapNum = (maxRow && maxRow.m) || 0;
  let publishedCount = 0;

  for (const ch of chapters) {
    if (ch.published_chapter_id) continue;
    chapNum++;
    const fileName = `chapter-${chapNum}-${Date.now()}.txt`;
    const absPath = path.join(novelDir, fileName);
    fs.writeFileSync(absPath, ch.content, 'utf8');
    const relPath = path.relative(appRoot.projectRoot, absPath).replace(/\\/g, '/');
    db.run('INSERT INTO novel_chapters (novel_id, title, file_path, content, chapter_number, file_size) VALUES (?, ?, ?, ?, ?, ?)',
      [novelId, ch.title, relPath, ch.content, chapNum, Buffer.byteLength(ch.content, 'utf8')]);
    const insertedChap = queryOne(db, 'SELECT id FROM novel_chapters WHERE id = last_insert_rowid()');
    db.run('UPDATE ai_novel_draft_chapters SET published_chapter_id = ? WHERE id = ?', [insertedChap.id, ch.id]);
    publishedCount++;
  }
  saveDatabase();
  return { novelId, publishedCount };
}

module.exports = {
  computeCardDiff,
  generateCharacterDraft,
  generateCharacterDiff,
  ensureNovelWorkshopTables,
  listNovelProjects,
  createNovelProject,
  extractChapterFromConversation,
  generateThreePerspectiveReviews,
  publishProjectToNovels
};
