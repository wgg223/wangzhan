# AGENTS.md

## Project Overview

Node.js + Express + EJS website with admin panel. SQLite database (better-sqlite3 preferred, sql.js fallback).

## Commands

```bash
npm run dev                  # Development (Node with --expose-gc --max-old-space-size=768)
npm start                    # Same as dev
node --test tests/*.test.js  # Full automated test suite (alias: npm test, 170 tests across 30 files)
npm run new:feature <name>   # Scaffold a new feature module under server/features/<name>
npm run lint                 # ESLint (server + scripts + frontend)
npm run lint:fix             # Auto-fix lint issues
npm run lint:server          # Lint server/ and scripts/ only
npm run lint:frontend        # Lint public/js/ only
npm run security:audit       # npm audit
npm run pm2                  # Production via PM2 (this-web + this-web-ai)
```

## Architecture (3-Layer Decoupled Framework)

- **Entry point**: `server/app.js` (compat shim) → `server/peripheral/bootstrap/app.js` (Express app, middleware stack, `FeatureRegistry` auto-loading).
- **Core layer (`server/core/`, zero business logic — `CORE -> UPPER` must stay 0)**:
  - `server/core/framework/feature-registry.js`: `defineFeature()` + `FeatureRegistry` auto-discovery, route mounting, layout resolution, `onStart`/`onStop` hooks.
  - `server/core/http/app-shell.js`: shared security headers (`Permissions-Policy`, Stage-1 CSP removing `data:` globally and limiting `'unsafe-eval'` strictly to Office editor routes `/office`, `/spreadsheet`, `/admin/spreadsheets` — `/share` is excluded), tiered body parsers (2MB default / 50MB mutating-method allowlist including `/api/v1/articles`), `createSharedSessionStore` (fail-closed in production), `jsJson`, `avatarOf`, `createSiteBaseUrlMiddleware`.
  - `server/core/http/request-primitives.js`: `parsePagination`, `parseBool`, `parseIntSafe`, `parseFloatSafe`, `validateIdList`, `sanitizeStringArray`.
  - `server/core/db/database.js`: SQLite (`better-sqlite3` required in production; silent `sql.js` fallback disabled in production unless `ALLOW_SQLJS_FALLBACK_IN_PROD=1` for single-process emergency). Schema in `server/core/db/db-schema.js` (152 `CREATE TABLE IF NOT EXISTS` declarations including 16 `pm_*` tables, 21 AI chat extension tables, and `totp_used_steps`): **CREATE TABLE only, zero `ALTER TABLE` migrations**. Unique indexes live in `server/core/db/db-indexes.js`. `db-seed.js` uses `registerSeedHook`.
  - `server/core/infra/`: `cache.js`, `monitor.js`, `constants.js` (`DEPENDENT_TABLES`, `PROJECT_DEFINITIONS`), `crypto-secure.js` (AES-256-GCM, `decryptStrict`), `notify.js`, `mailer.js`, `libreoffice.js`, `app-root.js`.
  - `server/core/security/`: `auth.js` (`verifySessionUser`, `SUPER_ADMIN_ONLY_PERMS` / `isSuperAdminOnlyPerm` locking `settings.manage`, `data.manage`, `projects.deploy` to `super_admin`), `security.js` (`doubleSubmitCookie`, `validateOrigin`, `generateToken`), `rate-limiter.js`, `upload-protect.js` (Fail-Closed + `/uploads/novels/` + 3-tier article lookup & `urlMetaCache`), `captcha-challenge.js`.
  - `server/core/utils/`: `async-handler.js`, `fs-safe.js` (`safeUnlinkUnder`), `file-validator.js` (full RIFF WebP/WAV offset 8–11 + PDF + audio magic bytes), `html-sanitizer.js`, `safe-fetch.js` (`getSafeAxiosOptions`), `sanitize-avatar.js`, `zip-safe.js` (Zip-Bomb/Zip-Slip pre-check), `logger.js`.
- **Feature layer (`server/features/`, 10 auto-discovered domains via `feature.js`)**:
  - `auth`, `permissions`, `admin`, `image-share`, `ai-image`, `ai-chat`, `projects`, `content`, `office`, `community`.
  - **Split sub-routers**: `admin/routes/settings-{backup,oauth}.js`; `image-share/routes/{shared,user.routes,api.routes}.js`; `office/routes/{shared,io.routes,collab.routes,admin-ai.routes}.js`; `ai-chat/routes/{shared,media-prefs,worldbook-memory,roles-models,image-presets,workshop-transfer,scale-extensions}.routes.js`.
  - **`projects` domain (`server/features/projects/`)**: dual-mode PM workspace (`/projects`, `/projects/:id`), 16 `pm_*` tables, project-level RBAC + site RBAC (`projects.access`/`create`/`manage`/`deploy`), `pm.service.js`, `automation.service.js`, `ai-assistant.service.js`, `devops.service.js`, `managed-runtime.core.js` (unified `runIsolatedCommandAsync` for git/npm/build/sys-runtime, reserved env blocking `isReservedEnvKey`, verifiable OS isolation gate `isOsIsolationConfigured` rejecting self UID and unverified container flags, `PROJECT_RUNTIME_ISOLATED`, `PROJECT_RUNTIME_UID`/`GID`, `PROJECT_RUNTIME_MAX_MEMORY_MB`, `PROJECT_RUNTIME_MAX_PROCS`; unconfigured isolation restricts execution to `super_admin`), `runtime.service.js` (ports `4100-4999`, `/projects/app/:key/` reverse-proxy/static preview), `pm_` public share pages, and `/admin/projects` dual-tab governance + module snapshots (`data/project-snapshots/`).
  - **`ai-image` domain (`server/features/ai-image/`)**: 20 providers use `safeAxios` (cloud: permanent `safeLookup` + `maxRedirects: 0`, ignores `ALLOW_PRIVATE_AI_ENDPOINTS`) or `localSafeAxios` (`comfyui.js` only, gated by `ALLOWED_LOCAL_AI_HOSTS`).
  - **`auth` domain (`server/features/auth/`)**: encrypted `totp_secret`, `timingSafeEqual`, and atomic `INSERT OR IGNORE` replay protection in `totp_used_steps` (fail-closed on persistence failure).
- **Peripheral layer (`server/peripheral/`)**:
  - `bootstrap/app.js` (Express shell, populates `req.rawBody` for `/projects/webhook/`).
  - `api-v1/` (REST JSON API under `/api/v1`).
  - `adapters/` (`ai-service.js` standalone AI gateway, `oauth.routes.js`, `ai-sso.routes.js`, `theme-prefs.routes.js`). `server/ai-service.js` is a thin compat shim.
- **Templates**: `views/` — EJS with `express-ejs-layouts`. Layout selection is declared in each `feature.js` (`/ai-chat`, `/ai-canvas`, `/characters`, `/share/*` render standalone with `layout = false`; `/admin/*` uses `admin/layout`; `/projects` uses `frontend/layout`).
- **AI chat services**: `server/features/ai-chat/services/` — `characters.js`, `card-import.js`, `context.js`, `world-book.js`, `ui-prefs.js`, `regex.js`, `index.js`.
- **Official seed cards**: `server/features/ai-chat/seed-characters/*.json` (~100 SFW cards), loaded by `characters.loadSeedCards()` and registered via `db-seed.js:registerSeedHook` from `ai-chat/feature.js`.
- **Cache**: `server/core/infra/cache.js` — in-memory LRU cache (settings 60s, queries 15s, pages 60s).

## Key Conventions

- **JSON into inline `<script>` MUST use `<%- jsJson(value) %>`** (`app.locals.jsJson` in `server/app.js`). The escaped tag `<%= JSON.stringify(x) %>` turns quotes into `&quot;`, and browsers parse script bodies as raw JS without decoding entities → `Uncaught SyntaxError: Unexpected token '&'` kills the whole block (this broke the logged-in DM popup in v8.23.1). `jsJson` also escapes `<` `>` to `\u003c`/`\u003e` and U+2028/U+2029 to `\u2028`/`\u2029`. Escaped output IS correct inside HTML **attributes** (`data-*`, `onclick="fn(<%= JSON.stringify(x) %>)"`) because entities are decoded before JS parsing. Never write a literal `<%` inside an EJS file's comments — EJS parses it as a real tag and compilation fails
- Database uses `better-sqlite3` when available (native), falls back to `sql.js` (WASM). All DB calls go through `queryAll()` / `queryOne()` / `getDb()` from `server/core/db/database.js`
- Schema changes are made by editing `CREATE TABLE` in `server/core/db/db-schema.js` (unique indexes live in `server/core/db/db-indexes.js`). There are no startup migrations or dedup/repair scripts: existing databases are NOT altered in place, so upgrading structure requires companion tables or re-initializing the DB / restoring a backup
- **Admin modals & reset UX**: avoid `.modal-overlay { opacity: 0 }` traps, static `disabled` traps on submit buttons (browser autofill may not trigger `input`), and blocking `window.confirm()` inside already-confirmed modals; hoist modals to `document.body` and show inline status feedback. Always keep `DEPENDENT_TABLES` in `server/core/infra/constants.js` updated when adding child tables.
- **Character cards live in the `ai_roles` table** (full Character Card V1/V2/V3 fields + `world_book` JSON + sharing/provenance/stats columns). `source_type` has four values with distinct rights (`server/features/ai-chat/services/characters.js`: `SOURCE_TYPES`/`NO_EXPORT_SOURCE`/`canExportCard`/`canShareCard`): `self` (site form) and `external` (file/URL import) can be shared and exported; `hub` (imported from the `/characters` plaza) is **use-only — cannot be re-shared or exported** (anti-leak); `official` (seed cards and admin batch uploads from the plaza) is site-wide, admin-governed, not shareable. The plaza list/detail view (`publicCardView`) hard-codes `can_export:false`; real export only happens on the AI chat page behind the `aichat.export` permission
- **Official seed cards**: `server/features/ai-chat/seed-characters/*.json` (~100 SFW cards, each with `source`/`license`/`source_url` provenance) are loaded by `characters.loadSeedCards()` and seeded idempotently (dedup by lowercase name) via `registerSeedHook` on first install
- **World-book scan + auto-enhance** (`context.js:scanWorldBook` / `prepareWorldBook` / `inspectWorldBook`, `world-book.js`): trigger words in `ai_world_book.key` / `secondary_keys` are split on comma-family + newline only (Latin multi-word keys stay whole; CJK segments also split on whitespace); scan buffer = current input + last `ai_world_scan_depth` messages, lowercased, substring match. `constant` bypasses keys; empty `key` is treated as constant. **Non-selective** entries activate on primary **OR** secondary key; **selective** entries keep SillyTavern AND semantics (primary hit + secondary hit). Auto-enhance is a **scan-time overlay only** — it never writes back to `ai_world_book`: (a) non-selective entries with empty `secondary_keys` get up to 8 keywords extracted from content (quoted names > definition values > definition heads > Latin proper nouns > frequent CJK n-grams, substrings of longer candidates dropped) appended as supplementary triggers; (b) entries with no keys, only global-label keys (`世界观/设定/背景/lore…`) or names/content that declare themselves global are treated as constant. Gated by `ai_world_auto_enhance` / `ai_world_auto_secondary` / `ai_world_auto_constant` (stored in the `settings` table via `upsertSettings`, read with `?? '1'` so old DBs default to ON; a successful generate/enable must not silently disable recall). Diagnostics are surfaced by `GET /ai-chat/api/world-book` (`auto_constant/auto_reason/auto_secondary_keys`) and `GET /ai-chat/api/conversations/:id/context-preview?msg=…` (`data.worldBook.details`)
- **Appearance customization** (`public/js/ai-appearance.js` + `[data-ac-*]` CSS layer in `ai-chat.css`) applies only to `/ai-chat` and `/characters`; prefs are whitelist-sanitized (`ui-prefs.js`), persisted to `users.ai_ui_settings` for logged-in users and `localStorage` for guests
- **Plaza uploads** (`POST /characters/api/cards/upload`, multipart `files`): needs login + `aichat.use` + CSRF. Managers (`aichat.manage` or super admin) may send up to 50 files and the cards land as **official** (`is_official=1, user_id=NULL, source_type='official'`, instantly site-wide); ordinary users up to 10 files, landing as their own **private** `external` cards (`is_shared=0`) which they must explicitly share. Per-file limit 50MB, `.json`/`.png`/`.webp`/`.charx`/`.byaf`, dedup by lowercase name (against official names for admins, own names for users), user cap 200 cards. Parsing is shared with the admin importer via `server/features/ai-chat/services/card-import.js` (`parseCardFiles()` / `importCardFilesToDb()`).
- **Card blocking lives in its own table `ai_role_blocks`** (`role_id` UNIQUE, `reason`, `blocked_by`, `blocked_at`) rather than a new `ai_roles` column, because the no-ALTER rule means only new *tables* appear automatically on existing databases. A blocked card is visible **only to its uploader** in the plaza (`characters.js:canViewCard`/`blockedFilterSql`); official cards have no owner so they disappear for everyone. Blocking also clears `is_shared`/`share_token` (old links die) and the card is filtered out of the AI-chat role picker/detail (`frontend.js:ROLE_VISIBLE_WHERE`). Already-created conversations and imported copies keep working. Governance entry points: plaza detail buttons (manager) and `/admin/ai-chat/roles/all*` (super admin, `?blocked=1|0` filter + `batch-block`). Every delete path also removes the `ai_role_blocks` row explicitly (don't rely on FK cascade)
- **Takedown vs block vs delete**: takedown (`/characters/api/cards/takedown`, `/admin/ai-chat/roles/all/unshare`) only removes public exposure — official cards are demoted to `self`, shared user cards lose `is_shared`/`share_token` — and the author can re-share; block hides the card from everyone but its uploader; delete removes the row and nulls `ai_conversations.role_id`. All three accept batch `ids` (array or comma string) and write one `logActivity` entry **per card** with `target_id`
- **Super-admin card governance**: `/admin/ai-chat/roles/all*` routes (`requireSuperAdminJson`) query/govern every user's cards; ordinary users see only their own unless shared. Batch endpoints exist for both the official-card list (`roles/batch-category`, `roles/batch-official`, `aichat.manage`) and site-wide governance (`roles/all/batch-unshare|batch-promote|batch-delete|batch-block`, super admin). Default world-book templates also support batch operations (`world-book-defaults/batch-delete|batch-enabled|batch-constant|batch-position`, `aichat.manage`)
- **In-app Q&A**: `HELP_QA` in `public/js/ai-chat.js` is the single source for the ❓ 指南 modal; categories are derived from the `cat` field, so adding entries needs no UI change. Deep links: `/ai-chat?newrole=1` (open the create-card form), `/ai-chat?help=1` (open the guide), `/ai-chat?help=plaza` (open the guide on the 角色卡广场 category — linked from the plaza footer)
- Production requires `SESSION_SECRET` env var — app exits without it
- PM2 process names: `this-web` (main site, port `3000`) and `this-web-ai` (AI gateway, port `3100`). Session secret persisted to `.session_secret` file
- Security middleware applied globally to all routes except `/setup`, `/health`, static assets, and XHR
- Activity logging middleware (`server/core/http/activity-logger.js`) records user actions globally
- ESLint overrides: `scripts/` allows `no-process-exit` and `no-sync`.

## File Patterns

- `.gitignore` uses whitelist mode (`scripts/`, `tests/`, and `.github/` are tracked; Python deploy scripts like `deploy.py` are ignored by default)
- CI workflow: `.github/workflows/ci.yml` runs `npm ci`, `npm test` (170 tests across 30 files), ESLint, strict server `no-unused-vars`/`no-undef`, and `npm audit --omit=dev` on Ubuntu + Node.js 22
- Sensitive files excluded: `*.key`, `*.pem`, `config.json`, `security-config.json`, `.env`, `.env.*`, `.session_secret`, `.dev_encryption_key`
- Database file: `database.sqlite` (excluded from git)
- Upload directory: `public/uploads/` (excluded except `dynamics/.gitkeep`)
- Runtime persistent directories (never overwrite on deploy): `data/office-docs/`, `data/project-snapshots/`, `deploy/projects/`
- Official character-card seed corpus: `server/features/ai-chat/seed-characters/*.json` (committed; loaded only on first-install seeding)
