/**
 * 段间自动剧情插图服务（[illust: english tags] 锚点解析、画风预设与落库记录）
 */
const { queryAll, queryOne, saveDatabase } = require('../../../core/db/database');

const ILLUST_STYLES = [
  { key: 'anime', name: '日系清透插画', promptPrefix: 'anime style, cel shaded, vibrant lighting, detailed illustration, ' },
  { key: 'cyberpunk', name: '赛博霓虹光影', promptPrefix: 'cyberpunk aesthetic, neon lights, dramatic reflections, cinematic, ' },
  { key: 'fantasy', name: '厚涂奇幻史诗', promptPrefix: 'epic fantasy digital painting, volumetric lighting, rich textures, ' },
  { key: 'watercolor', name: '水彩绘本柔光', promptPrefix: 'soft watercolor illustration, storybook aesthetic, warm pastel palette, ' },
  { key: 'film', name: '复古胶片写实', promptPrefix: '35mm film photography, natural bokeh, atmospheric grain, realistic, ' },
  { key: 'ink', name: '水墨国风意境', promptPrefix: 'traditional Chinese ink wash painting, poetic atmosphere, brushwork, ' }
];

function getStyleByKey(key) {
  return ILLUST_STYLES.find(s => s.key === key) || ILLUST_STYLES[0];
}

function buildAutoIllustInstruction(count, styleKey) {
  const n = Math.min(Math.max(parseInt(count, 10) || 2, 1), 3);
  const style = getStyleByKey(styleKey);
  return (
    `【剧情插图锚点规范】请在本次回复的 ${n} 个关键画面段落之后，各插入 1 个插图锚点，格式严格为：\n` +
    `[illust: concise English visual tags describing scene, character appearance, pose, lighting]\n` +
    `要求：只输出 ${n} 个锚点并分散在不同段落后（不要集中堆在开头或结尾）；当前画风参考为「${style.name}」，标签中请用英文逗号分隔描述词。`
  );
}

function parseIllustAnchors(text, maxCount = 3) {
  const src = String(text || '');
  const anchors = [];
  const re = /\[illust:\s*([^\]]{3,320})\]/gi;
  let m;
  while ((m = re.exec(src)) !== null && anchors.length < maxCount) {
    const tags = String(m[1] || '').trim();
    if (tags) anchors.push({ index: anchors.length, tags });
  }
  return anchors;
}

function ensureIllustTable(db) {
  if (!db) return;
  db.run(`CREATE TABLE IF NOT EXISTS ai_message_illustrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL,
    conversation_id INTEGER NOT NULL,
    anchor_index INTEGER DEFAULT 0,
    prompt_tags TEXT DEFAULT '',
    style_key TEXT DEFAULT '',
    task_id TEXT DEFAULT '',
    image_url TEXT DEFAULT '',
    status TEXT DEFAULT 'pending',
    error TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (message_id) REFERENCES ai_messages(id) ON DELETE CASCADE,
    FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
  )`);
}

function upsertIllustRecord(db, { messageId, conversationId, anchorIndex, promptTags, styleKey, taskId, imageUrl, status, error }) {
  ensureIllustTable(db);
  const exist = queryOne(db, 'SELECT id FROM ai_message_illustrations WHERE message_id = ? AND anchor_index = ?', [messageId, anchorIndex || 0]);
  if (exist) {
    db.run(`UPDATE ai_message_illustrations SET prompt_tags = ?, style_key = ?, task_id = ?, image_url = ?, status = ?, error = ? WHERE id = ?`,
      [promptTags || '', styleKey || '', taskId || '', imageUrl || '', status || 'pending', error || '', exist.id]);
    saveDatabase();
    return queryOne(db, 'SELECT * FROM ai_message_illustrations WHERE id = ?', [exist.id]);
  }
  db.run(`INSERT INTO ai_message_illustrations (message_id, conversation_id, anchor_index, prompt_tags, style_key, task_id, image_url, status, error)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  [messageId, conversationId, anchorIndex || 0, promptTags || '', styleKey || '', taskId || '', imageUrl || '', status || 'pending', error || '']);
  saveDatabase();
  return queryOne(db, 'SELECT * FROM ai_message_illustrations WHERE id = last_insert_rowid()');
}

function getMessageIllustMap(db, messageIds) {
  const map = new Map();
  if (!db || !Array.isArray(messageIds) || !messageIds.length) return map;
  ensureIllustTable(db);
  const ids = Array.from(new Set(messageIds.map(n => parseInt(n, 10)).filter(n => n > 0)));
  if (!ids.length) return map;
  const ph = ids.map(() => '?').join(',');
  const rows = queryAll(db, `SELECT * FROM ai_message_illustrations WHERE message_id IN (${ph}) ORDER BY anchor_index ASC`, ids);
  rows.forEach(r => {
    if (!map.has(r.message_id)) map.set(r.message_id, []);
    map.get(r.message_id).push(r);
  });
  return map;
}

module.exports = {
  ILLUST_STYLES,
  getStyleByKey,
  buildAutoIllustInstruction,
  parseIllustAnchors,
  upsertIllustRecord,
  getMessageIllustMap
};
