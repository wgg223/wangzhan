const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ejs = require('ejs');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-prompts-test-'));
const testPublicDir = path.join(tmpDir, 'public');
const testUploadsDir = path.join(testPublicDir, 'uploads');
const testBackupDir = path.join(tmpDir, 'backups');
const testDataDir = path.join(tmpDir, 'data');
const testDbPath = path.join(tmpDir, 'test.sqlite');

fs.mkdirSync(testUploadsDir, { recursive: true });
fs.mkdirSync(testBackupDir, { recursive: true });
fs.mkdirSync(testDataDir, { recursive: true });

const appRootPath = require.resolve('../server/core/infra/app-root');
require.cache[appRootPath] = {
  id: appRootPath,
  filename: appRootPath,
  loaded: true,
  exports: {
    projectRoot: tmpDir,
    publicDir: testPublicDir,
    uploadsDir: testUploadsDir,
    backupDir: testBackupDir,
    databasePath: testDbPath,
    dataDir: testDataDir,
    officeDocsDir: path.join(testDataDir, 'office-docs')
  }
};

const { initDatabase, closeDatabase, queryOne, queryAll } = require('../server/core/db/database');
const { CURATED_PROMPT_PACK, importCuratedPromptPack } = require('../server/features/ai-image/prompt-pack.service');

let db;
test.before(async () => {
  db = await initDatabase();
});
test.after(() => {
  closeDatabase();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('importCuratedPromptPack seeds 6 sections, 12 categories, 36 prompts idempotently', () => {
  assert.equal(CURATED_PROMPT_PACK.length, 6);
  const first = importCuratedPromptPack(db);
  assert.equal(first.sectionsAdded, 6);
  assert.equal(first.categoriesAdded, 12);
  assert.equal(first.promptsAdded, 36);

  const second = importCuratedPromptPack(db);
  assert.equal(second.sectionsAdded, 0);
  assert.equal(second.categoriesAdded, 0);
  assert.equal(second.promptsAdded, 0);

  assert.equal(queryOne(db, 'SELECT COUNT(*) AS c FROM prompt_sections').c, 6);
  assert.equal(queryOne(db, 'SELECT COUNT(*) AS c FROM prompt_categories').c, 12);
  assert.equal(queryOne(db, 'SELECT COUNT(*) AS c FROM prompts').c, 36);
});

test('ai_prompt_favorites companion table supports add/delete cleanly', () => {
  db.run("INSERT INTO users (username, password, role, email) VALUES ('puser', 'hash', 'user', 'p@test.local')");
  const uid = queryOne(db, "SELECT id FROM users WHERE username = 'puser'").id;
  const pid = queryOne(db, 'SELECT id FROM prompts ORDER BY id LIMIT 1').id;

  db.run('INSERT OR IGNORE INTO ai_prompt_favorites (user_id, prompt_id) VALUES (?, ?)', [uid, pid]);
  assert.equal(queryAll(db, 'SELECT * FROM ai_prompt_favorites WHERE user_id = ?', [uid]).length, 1);

  db.run('DELETE FROM ai_prompt_favorites WHERE user_id = ? AND prompt_id = ?', [uid, pid]);
  assert.equal(queryAll(db, 'SELECT * FROM ai_prompt_favorites WHERE user_id = ?', [uid]).length, 0);
});

test('views/frontend/ai-prompts.ejs renders all upgraded interactive IDs', async () => {
  const tpl = fs.readFileSync(path.join(__dirname, '../views/frontend/ai-prompts.ejs'), 'utf8');
  const html = await ejs.render(tpl, {
    settings: { site_name: 'this web' },
    user: { id: 1, username: 'admin', role: 'admin' },
    tree: [],
    stats: { sections: 6, categories: 12, prompts: 36 },
    favoriteIds: [],
    canChat: true,
    canImage: true,
    csrfToken: 'tok'
  });
  for (const id of [
    'apFavFilterBtn', 'apRecentFilterBtn', 'apThemeBtn', 'apVarsBox',
    'apModalFavBtn', 'apModalShareBtn', 'apModalChatBtn', 'apModalImageBtn'
  ]) {
    assert.ok(html.includes(`id="${id}"`), `missing DOM id: ${id}`);
  }
});
