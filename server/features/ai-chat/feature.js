const { defineFeature } = require('../../core/framework/feature-registry');
const { queryAll } = require('../../core/db/db-helpers');
const { registerSeedHook } = require('../../core/db/db-seed');
const characterCards = require('./services/characters');
const { cleanupExpiredTransferPacks } = require('./services/transfer-pack');

let packSweepTimer = null;

/**
 * 官方角色卡语料播种（幂等：按官方卡名称大小写不敏感去重）
 */
function seedOfficialCharacterCards(db) {
  let cards = [];
  try {
    cards = characterCards.loadSeedCards();
  } catch (err) {
    console.warn('[ai-chat] 官方角色卡语料加载失败：' + err.message);
    return 0;
  }
  if (!cards.length) return 0;

  const existing = new Set(
    queryAll(db, 'SELECT name FROM ai_roles WHERE is_official = 1').map(r => String(r.name || '').toLowerCase())
  );
  const countRow = queryAll(db, 'SELECT COUNT(*) AS c FROM ai_roles WHERE is_official = 1');
  let sortOrder = countRow.length ? (countRow[0].c || 0) : 0;
  let inserted = 0;
  let skipped = 0;

  cards.forEach(card => {
    const key = String(card.name || '').toLowerCase();
    if (!key) { skipped++; return; }
    if (existing.has(key)) { skipped++; return; }
    existing.add(key);
    const cols = characterCards.cardToColumns(card);
    cols.avatar = characterCards.sanitizeAvatar(cols.avatar);
    db.run(`INSERT INTO ai_roles (
        name, description, personality, scenario, greeting, system_prompt, post_history_instructions,
        examples, creator_notes, creator, character_version, category, avatar, alternate_greetings,
        tags, world_book, extensions, is_official, user_id, sort_order, source_type, source_url, license)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, 'official', ?, ?)`,
    [cols.name, cols.description, cols.personality, cols.scenario, cols.greeting, cols.system_prompt,
      cols.post_history_instructions, cols.examples, cols.creator_notes, cols.creator, cols.character_version,
      cols.category, cols.avatar, cols.alternate_greetings, cols.tags, cols.world_book, cols.extensions,
      sortOrder++, card.source_url || '', card.license || '']);
    inserted++;
  });

  if (inserted) {
    console.log('[ai-chat] 已导入官方角色卡 ' + inserted + ' 张（语料 ' + cards.length + ' 张，跳过重复 ' + skipped + '）');
  }
  return inserted;
}

// 注册到 core/db/db-seed 钩子，保持 core 零业务依赖
registerSeedHook('ai-chat-official-cards', seedOfficialCharacterCards);

module.exports = defineFeature({
  name: 'ai-chat',
  order: 60,
  maintenanceProtected: true,
  mounts: [
    { path: '/', router: require('./characters.routes') },
    { path: '/', router: require('./ai-chat.routes') }
  ],
  matchLayout(reqPath) {
    if (reqPath === '/ai-chat' || reqPath === '/characters') return false;
    return undefined;
  },
  onStart({ getDb }) {
    const db = getDb();
    if (!db) return;
    seedOfficialCharacterCards(db);
    cleanupExpiredTransferPacks(db);
    packSweepTimer = setInterval(() => {
      try {
        const currentDb = getDb();
        if (currentDb) cleanupExpiredTransferPacks(currentDb);
      } catch (err) {
        console.error('[ai-chat] Transfer pack cleanup failed:', err.message);
      }
    }, 60 * 60 * 1000);
    if (packSweepTimer.unref) packSweepTimer.unref();
  },
  onStop() {
    if (packSweepTimer) {
      clearInterval(packSweepTimer);
      packSweepTimer = null;
    }
  }
});

module.exports.seedOfficialCharacterCards = seedOfficialCharacterCards;
