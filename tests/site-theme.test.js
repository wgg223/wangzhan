const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_SITE_THEME,
  MAX_SITE_CSS_LEN,
  normalizeSiteTheme,
  normalizeUserThemePatch,
  normalizePresets,
  normalizeAdminNav,
  sanitizeCustomCss,
  sanitizeBgValue,
  serializeForScript,
  getUserThemePrefs,
  saveUserThemePrefs,
  resetUserThemePrefs
} = require('../server/core/utils/site-theme');

describe('site-theme utility', () => {
  it('normalizes site defaults and rejects invalid enums/HEX/URLs', () => {
    const clean = normalizeSiteTheme({
      preset: 'unknown-style',
      defaultMode: 'neon',
      accent: 'red',
      radius: 'huge',
      density: 'ultra',
      fontScale: '999',
      contentWidth: '500',
      navStyle: 'floating',
      bgType: 'image',
      bgValue: 'javascript' + ':alert(1)',
      bgOpacity: 150,
      bgBlur: -5,
      motion: 'turbo',
      adminSidebar: 'pink',
      allowUserCustomize: '0',
      allowUserCustomCss: 'false'
    });

    assert.equal(clean.preset, DEFAULT_SITE_THEME.preset);
    assert.equal(clean.defaultMode, DEFAULT_SITE_THEME.defaultMode);
    assert.equal(clean.accent, DEFAULT_SITE_THEME.accent);
    assert.equal(clean.radius, DEFAULT_SITE_THEME.radius);
    assert.equal(clean.density, DEFAULT_SITE_THEME.density);
    assert.equal(clean.fontScale, DEFAULT_SITE_THEME.fontScale);
    assert.equal(clean.contentWidth, DEFAULT_SITE_THEME.contentWidth);
    assert.equal(clean.navStyle, DEFAULT_SITE_THEME.navStyle);
    assert.equal(clean.bgType, 'image');
    assert.equal(clean.bgValue, '');
    assert.equal(clean.bgOpacity, 85);
    assert.equal(clean.bgBlur, 0);
    assert.equal(clean.motion, DEFAULT_SITE_THEME.motion);
    assert.equal(clean.adminSidebar, DEFAULT_SITE_THEME.adminSidebar);
    assert.equal(clean.allowUserCustomize, false);
    assert.equal(clean.allowUserCustomCss, false);

    assert.equal(sanitizeBgValue('image', '/uploads/bg/hero.png'), '/uploads/bg/hero.png');
    assert.equal(sanitizeBgValue('image', 'https://cdn.example.com/a.webp'), 'https://cdn.example.com/a.webp');
    assert.equal(sanitizeBgValue('image', 'https://x.com/a.png") } body{'), '');
    assert.equal(sanitizeBgValue('gradient', 'aurora'), 'aurora');
    assert.equal(sanitizeBgValue('gradient', 'bad-key'), 'slate');
  });

  it('normalizes user theme patches without leaking unknown fields', () => {
    const patch = normalizeUserThemePatch({
      mode: 'dark',
      preset: 'anime',
      accent: '#EC4899',
      radius: 'rounded',
      hacker: 'nope',
      bgOpacity: 40
    });
    assert.deepEqual(patch, {
      preset: 'anime',
      mode: 'dark',
      accent: '#ec4899',
      radius: 'rounded',
      bgOpacity: 40
    });
  });

  it('sanitizes dangerous custom CSS while keeping valid styles', () => {
    const input = `
      @import url("https://evil.test/x.css");
      /* keep me */
      .card { border-radius: 10px; color: var(--primary); }
      </style><script>alert(1)</script>
      .bad1 { width: expression(alert(1)); }
      .bad2 { background: url(javascript:alert(1)); }
      .bad3 { background: url(data:text/html;base64,PHNjcmlwdD4=); }
      .bad4 { behavior: url(xss.htc); -moz-binding: url(x); }
    `;
    const clean = sanitizeCustomCss(input);
    assert.doesNotMatch(clean, /@import/i);
    assert.doesNotMatch(clean, /<\/style/i);
    assert.doesNotMatch(clean, /<script/i);
    assert.doesNotMatch(clean, /expression\s*\(/i);
    assert.doesNotMatch(clean, /javascript\s*:/i);
    assert.doesNotMatch(clean, /data\s*:\s*text\/html/i);
    assert.doesNotMatch(clean, /behavior\s*:/i);
    assert.doesNotMatch(clean, /-moz-binding\s*:/i);
    assert.match(clean, /\.card\s*\{\s*border-radius:\s*10px;\s*color:\s*var\(--primary\);\s*\}/);

    const huge = '.a{color:red}'.repeat(4000);
    assert.equal(sanitizeCustomCss(huge).length <= MAX_SITE_CSS_LEN, true);
  });

  it('caps presets, filters adminNav pinned paths, and escapes script JSON', () => {
    const rawPresets = Array.from({ length: 12 }, (_, i) => ({
      id: `id_${i}`,
      name: `Scheme ${i}`,
      config: { accent: '#059669', bogus: 1 }
    }));
    const presets = normalizePresets(rawPresets);
    assert.equal(presets.length, 8);
    assert.deepEqual(presets[0].config, { accent: '#059669' });

    const nav = normalizeAdminNav({
      collapsed: 1,
      collapsedGroups: ['overview', 'overview', 'system'],
      pinned: ['/admin/users', '/evil', 'javascript' + ':void(0)', '/permissions/apply', '/admin/users']
    });
    assert.equal(nav.collapsed, true);
    assert.deepEqual(nav.collapsedGroups, ['overview', 'system']);
    assert.deepEqual(nav.pinned, ['/admin/users', '/permissions/apply']);

    const escaped = serializeForScript({ html: '</script><x>&' });
    assert.doesNotMatch(escaped, /<\/script>/);
    assert.match(escaped, /\\u003c\/script\\u003e/);
  });

  it('round-trips user_theme_prefs via better-sqlite3 in-memory DB', () => {
    const Database = require('better-sqlite3');
    const mem = new Database(':memory:');
    mem.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL);
      INSERT INTO users (username) VALUES ('tester');
      CREATE TABLE user_theme_prefs (
        user_id INTEGER PRIMARY KEY,
        theme_json TEXT DEFAULT '{}',
        custom_css TEXT DEFAULT '',
        presets_json TEXT DEFAULT '[]',
        admin_nav_json TEXT DEFAULT '{}',
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
    `);
    // 适配 database.js 的 better-sqlite3 接口（prepare + run + exec）
    const dbAdapter = {
      prepare: (sql) => mem.prepare(sql),
      exec: (sql, params = []) => {
        const stmt = mem.prepare(sql);
        const rows = stmt.all(...params);
        if (!rows.length) return [];
        return [{ columns: Object.keys(rows[0]), values: rows.map(r => Object.values(r)) }];
      },
      run: (sql, params = []) => mem.prepare(sql).run(...params)
    };

    const initial = getUserThemePrefs(dbAdapter, 1);
    assert.deepEqual(initial.theme, {});

    const saved = saveUserThemePrefs(dbAdapter, 1, {
      theme: { mode: 'dark', accent: '#4f46e5', preset: 'editorial' },
      customCss: '.x{color:blue}</style>',
      presets: [{ id: 'p1', name: '夜读', config: { mode: 'dark' } }],
      adminNav: { collapsed: true, pinned: ['/admin/users'], collapsedGroups: ['system'] }
    });
    assert.equal(saved.theme.accent, '#4f46e5');
    assert.doesNotMatch(saved.customCss, /<\/style/i);
    assert.equal(saved.presets.length, 1);
    assert.equal(saved.adminNav.collapsed, true);

    const reset = resetUserThemePrefs(dbAdapter, 1);
    assert.deepEqual(reset.theme, {});
    assert.equal(reset.customCss, '');
    assert.deepEqual(reset.adminNav.pinned, ['/admin/users']);

    mem.close();
  });
});
