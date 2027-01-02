const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function loadAiChatLayout() {
  const code = fs.readFileSync(path.join(root, 'public', 'js', 'ai-chat-layout.js'), 'utf8');
  const noop = () => {};
  const ctx = {
    console,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Date,
    parseInt,
    isNaN,
    isFinite,
    setTimeout,
    clearTimeout,
    CustomEvent: function CustomEvent(name, opts) { this.type = name; this.detail = opts && opts.detail; },
    localStorage: { getItem: () => null, setItem: noop },
    document: {
      documentElement: { style: { setProperty: noop, removeProperty: noop } },
      body: { classList: { toggle: noop, contains: () => false }, appendChild: noop },
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      createElement: () => ({ style: {}, classList: { add: noop, remove: noop, toggle: noop }, appendChild: noop, addEventListener: noop, setAttribute: noop }),
      addEventListener: noop
    },
    window: {
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener: noop,
      dispatchEvent: noop
    },
    fetch: async () => ({})
  };
  ctx.window.document = ctx.document;
  vm.runInNewContext(code, ctx, { filename: 'ai-chat-layout.js' });
  return ctx.window.AiChatLayout;
}

describe('ai-chat layout unified opacity & anti-overlap', () => {
  const layout = loadAiChatLayout();
  const { normalizeState, buildPresetLayout, resolveRectOverlap, rectsOverlap } = layout._test;

  it('normalizes globalOpacity (default 88, clamped 40..100), antiOverlap, and z bounds', () => {
    const def = normalizeState({});
    assert.equal(def.globalOpacity, 88);
    assert.equal(def.antiOverlap, true);

    const low = normalizeState({ globalOpacity: 10, antiOverlap: false, widgets: { sidebar: { mode: 'float', z: 5, opacity: 20 } } });
    assert.equal(low.globalOpacity, 40);
    assert.equal(low.antiOverlap, false);
    assert.equal(low.widgets.sidebar.z, 30);
    assert.equal(low.widgets.sidebar.opacity, 40);

    const high = normalizeState({ globalOpacity: 150, widgets: { panel: { mode: 'float', z: 999, opacity: 120 } } });
    assert.equal(high.globalOpacity, 100);
    assert.equal(high.widgets.panel.z, 69);
    assert.equal(high.widgets.panel.opacity, 100);
  });

  it('generates zero-overlap viewport-fit presets at 1280x720, 1440x900, and 1920x1080', () => {
    const viewports = [[1280, 720], [1440, 900], [1920, 1080]];
    for (const [vw, vh] of viewports) {
      for (const preset of ['vn', 'floating']) {
        const cfg = buildPresetLayout(preset, vw, vh);
        const rects = Object.entries(cfg.widgets)
          .filter(([, w]) => w.mode === 'float' && !w.hidden)
          .map(([id, w]) => ({ id, x: w.x, y: w.y, w: w.w, h: w.h }));

        for (const r of rects) {
          assert.ok(r.x >= 0 && r.y >= 0, `${preset} ${r.id} negative origin at ${vw}x${vh}`);
          assert.ok(r.x + r.w <= vw && r.y + r.h <= vh, `${preset} ${r.id} overflows viewport at ${vw}x${vh}: ${JSON.stringify(r)}`);
        }

        for (let i = 0; i < rects.length; i++) {
          for (let j = i + 1; j < rects.length; j++) {
            assert.equal(
              rectsOverlap(rects[i], rects[j], 0),
              false,
              `${preset} overlap between ${rects[i].id} and ${rects[j].id} at ${vw}x${vh}`
            );
          }
        }
      }
    }
  });

  it('resolveRectOverlap pushes colliding widget to a clean non-overlapping spot inside viewport', () => {
    const others = [{ x: 200, y: 100, w: 320, h: 240 }];
    const moved = { x: 260, y: 120, w: 300, h: 180 };
    assert.equal(rectsOverlap(moved, others[0], 12), true);

    const resolved = resolveRectOverlap(moved, others, 1440, 900, 12);
    assert.equal(rectsOverlap(resolved, others[0], 12), false);
    assert.ok(resolved.x >= 8 && resolved.y >= 8);
    assert.ok(resolved.x + resolved.w <= 1432 && resolved.y + resolved.h <= 892);
  });

  it('wires unified opacity, transparent composer wrapper, popover elevation, and bumped cache version', () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'ai-chat.css'), 'utf8');
    const ejs = fs.readFileSync(path.join(root, 'views', 'frontend', 'ai-chat.ejs'), 'utf8');
    const ap = fs.readFileSync(path.join(root, 'public', 'js', 'ai-appearance.js'), 'utf8');

    assert.match(css, /--ac-global-widget-alpha:\s*88%/);
    assert.match(css, /\.ac-composer-wrap\.ac-widget-translucent\s*\{[^}]*background:\s*transparent\s*!important/);
    assert.match(css, /\.ac-composer-wrap\.ac-layout-floating:has\(#acSlashMenu:not\(\[hidden\]\)/);
    assert.match(css, /\.ac-layout-recovery-btn/);
    assert.match(css, /--ac-dock-safe-top/);
    assert.match(ejs, /v=20270102e/);
    assert.match(ap, /acuiGlobalOpacityRange/);
  });

  it('includes hidden studio bar guard, editing handle padding, adaptive toolbox, full-row empty hints, and composer heights', () => {
    const css = fs.readFileSync(path.join(root, 'public', 'css', 'ai-chat.css'), 'utf8');
    const js = fs.readFileSync(path.join(root, 'public', 'js', 'ai-chat-layout.js'), 'utf8');

    assert.match(css, /\.ac-layout-studio-bar\[hidden\][\s\S]*?display:\s*none\s*!important/);
    assert.match(css, /\.ac-layout-drawer\[hidden\]/);
    assert.match(css, /body\.ac-layout-editing #acPanel/);
    assert.match(css, /\.ac-expr-grid > \.ac-modal-hint[\s\S]*?grid-column:\s*1\s*\/\s*-1/);
    assert.match(css, /\.ac-adv-toolbox\s*\{[^}]*auto-fit/);
    assert.match(css, /\.ac-panel \.ac-field select/);

    const vn = buildPresetLayout('vn', 1440, 900);
    const fl = buildPresetLayout('floating', 1440, 900);
    assert.ok(vn.widgets.composer.h >= 168, `vn composer.h should be >= 168, got ${vn.widgets.composer.h}`);
    assert.ok(fl.widgets.composer.h >= 168, `floating composer.h should be >= 168, got ${fl.widgets.composer.h}`);
    assert.match(js, /function resolveCollisions\(activeId, dragOrigin\)/);
  });
});
