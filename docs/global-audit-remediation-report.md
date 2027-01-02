# wangzhan 项目全局审查与修复报告（更新版）

> **审查对象**：`this-web`（`d:\桌面\wangzhan`）  
> **报告日期**：2027-01-02  
> **最新发布**：`v2027.01.02-4`（已完成 RP-Hub 全功能对齐、复杂角色卡零 `allow-same-origin` 虚拟宿主桥、`.jsonl` 多分支剧情 IO 与实机浏览器验证）  
> **覆盖范围**：第一轮全局审查修复（Phase 1–3）+ 第二轮深度复审与安全封堵 + 第三轮上传补盲、热路径性能优化与服务端零 `no-unused-vars` 清理 + 第四轮 Zip-Bomb 防护、2FA 持久化防重放、索引补齐与去重 + 第五轮 20 个 AI 生图 Provider 全量 SSRF 防护与 `settings.js` 子路由拆分 + 第六轮外部复核 P0–P2 全量闭环（运行时门控、SSRF 配置解耦、小说上传限额清理、生产 Session fail-closed、原子 2FA、WebP/WAV 魔数、CSP 与大请求体收紧、三大路由拆分、`tests/` / `scripts/` / `.github/` 纳入 Git 与 GitHub Actions CI）  
> **历史对照**：初版问题清单保留在 `docs/global-audit-report.md`（未覆盖）。

---

## 报告概览与当前质量基线

| 校验维度 | 实测命令 | 当前结果 |
| --- | --- | --- |
| 单元测试与回归测试 | `npm test` | **182 / 182 全部通过**（`TEST_EXIT:0`；含 Role 127 实卡兼容、安全红线与 HTTP 权限回归测试） |
| 全仓 ESLint 错误检查 | `npm run lint -- --quiet` | **0 错误**（`LINT_EXIT:0`，覆盖 `server/`、`scripts/`、`public/js/`、`tests/`） |
| EJS 模板与前端 JS 语法 | 编译 & `node --check` | **108 / 108 EJS 通过，37 / 37 前端 JS 通过** |
| 服务端未使用变量检查 | `npx eslint server/ --ext .js --rule "no-unused-vars: error" --rule "no-undef: error" --quiet` | **0 错误 / 0 未使用变量**（`UNUSED_EXIT:0`） |
| 生产依赖审计与锁文件 | `npm audit --omit=dev` / `npm install --package-lock-only` | **0 漏洞**，`package-lock.json` 与 `package.json` 完全同步（已清除 `jsonwebtoken` 与 `reveal.js`） |
| GitHub Actions CI | Ubuntu + Node.js 22 | **全绿通过**（[run 52691230420](https://github.com/wgg223/wangzhan/actions/runs/52691230420)） |

---

## 一、安全审查与修复清单

### 1.1 第一轮已闭环项

| 领域 | 涉及模块 | 修复要点 |
| --- | --- | --- |
| 托管项目运行时隔离与 RCE 防护 | `server/features/projects/managed-runtime.core.js`、`runtime.service.js`、`sys-runtime.service.js`、`devops.service.js` | 收敛环境变量白名单（屏蔽宿主 `SESSION_SECRET` / `DATA_ENCRYPTION_KEY` 等）；受控命令白名单校验（阻止 `node -e`、`--require`、`npm exec`、非白名单 `npx` 及路径穿越）；静态预览 `realpathSync` 边界校验；反向代理剥离 `Cookie` / `Authorization` / `X-CSRF-Token` 与 `Set-Cookie`，并下发沙盒 CSP 与 `X-Content-Type-Options: nosniff`。 |
| SQL / PRAGMA 注入防护 | `server/core/db/database.js` | 新增 `validatePragmaSettings` 严格枚举与数值钳位，拒绝拼接型注入载荷。 |
| 会话实时吊销与权限边界 | `server/core/security/auth.js` | 新增 `verifySessionUser` 校验账号状态、`token_version` 与角色变更，实时销毁失效会话并同步角色；修正 `hasPermKey` 的 `.all` 通配符边界匹配。 |
| 加密解密严格化 | `server/core/infra/crypto-secure.js` | 新增 `decryptStrict`，对长度异常或认证失败的 `ENC:` 密文返回 `null` 而非回退明文。 |
| ReDoS 防护 | `server/features/ai-chat/services/regex.js` | `isSafeRegexPattern` 拦截嵌套量词与回溯爆炸模式（如 `(a+)+$`、`((ab)+)*`、`(a|aa)+`）。 |
| 基础 SSRF 与端点校验 | `server/core/utils/safe-fetch.js`、`server/features/ai-chat/services/provider.js` | 默认拦截私网/环回/链路本地及云元数据地址（`169.254.169.254`）；`validateProviderEndpoint` 仅在显式 `allowPrivate` 时允许本地 Ollama，且仍拦截元数据地址。 |
| 静态资源保护与响应头 | `server/core/security/upload-protect.js`、`server/core/http/app-shell.js` | 补齐 `/uploads/novels/` 保护且数据库未就绪时 fail-closed 返回 `503`；替换损坏的 `public/assets/images/default-avatar.png` 为有效 PNG；安全响应头补充 `media-src` 与 `Permissions-Policy`。 |
| 模块数据越权与配置修复 | `ai-assistant.service.js`、`admin/routes/users.js`、`admin/routes/backup.js`、`devops.service.js`、`api-v1/messages.js` | AI 助手改用 `api_endpoint` 并限定站点模型 `user_id IS NULL`；用户禁用查询补选 `id`；备份恢复正确映射 `public/uploads` 且 `initDatabase({ skipSeed: true })`；部署日志限定 `project_id`；私信 API 严格校验 `following` / `mutual`。 |

### 1.2 第二/三轮深度复审与修复项

#### P0（高危，已全部封堵）

1. **SSRF 深度封堵（阻断 3xx 重定向、DNS Rebinding 与向量化未校验外呼）**
   - `server/core/utils/safe-fetch.js`：新增非 keep-alive 的 `safeHttpAgent` / `safeHttpsAgent`（绑定 `safeLookup`），导出 `getSafeAxiosOptions({ allowPrivate })` 并强制 `maxRedirects: 0`（防止测试或进程因空闲 keep-alive socket 挂起，并阻断重定向跳往内网/元数据地址）。
   - `server/features/ai-chat/services/provider.js`：`callEmbeddings` 补齐 `validateProviderEndpoint(url)` 校验；全文件全部 `axios` 请求统一接入动态 `safeAxiosOpts()`（运行时读取 `ALLOW_PRIVATE_AI_ENDPOINTS`）。
   - `server/features/ai-chat/services/tts.js`：3 处 TTS `axios.post` 全部接入 `safeAxiosOpts()`。
   - `server/features/ai-image/prompt-enhance.service.js`：外呼前执行 `assertSafeUrl(base)` 并传入安全 `axios` 配置。
   - `server/features/ai-image/services/runninghub-workflow.js`：外呼前执行 `assertSafeUrl(origin)` 并传入安全 `axios` 配置；`resolveWorkflowId` 改为优先 `POST` Body 传参，移除 `GET` URL 查询参数中的 `apiKey`，避免密钥进入代理与访问日志。

2. **上传文件魔数校验闭环与孤儿文件清理**
   - `server/core/utils/file-validator.js`：扩展支持 PDF（`%PDF`）及音频格式头（`ID3`/MP3 帧、`RIFF`/WAV、`OggS`、`fLaC`、ADTS AAC、MP4/M4A `ftyp`），清理未使用的 `VALIDATABLE_FORMATS`，保持布尔返回值向后兼容。
   - `server/features/admin/routes/upload.js`：修复 `verifyUploadedMagicBytes` 传入数组参数与检查 `.valid` 属性的双重 Bug；支持短类型名/MIME 白名单校验，校验失败时自动清理全部已落盘文件。
   - 已全量接线路由：
     - `server/features/admin/routes/settings.js`（`/upload-background`、`/upload-logo`）
     - `server/features/admin/routes/media.js`（`/media/upload`）
     - `server/features/admin/routes/music.js`（`/music/upload`）
     - `server/features/office/spreadsheet.routes.js`（`/api/spreadsheet/:id/media`）
     - `server/peripheral/api-v1/images.js`（`POST /images`，逐张魔数校验并新增 `cleanupUploadedFiles` 清理异常路径文件）
     - `server/features/admin/routes/novels.js`（`POST /novels/save`，在 `doubleSubmitCookie` 后挂载魔数校验，并在 400/403 提前返回时删除封面文件）

3. **AI 迁移包路径防泄露与磁盘/内存 DoS 防护**
   - `server/features/ai-chat/services/transfer-pack.js`：
     - 新增 `isPathInsideDir`（含 `realpathSync` 符号链接逃逸防护），校验 `findPackByCode`、`readPackPayload` 与清理逻辑路径边界。
     - 新增 `MAX_SYNC_PARSE_BYTES = 64MB`，防止大包同步 `JSON.parse` 撑爆 V8 堆内存。
     - 修正过期报错文案（`"50MB"` → `"1GB"`），与 `MAX_PACK_BYTES` 保持一致。
     - 限制单用户最多同时持有 3 个活跃分片上传会话（`MAX_ACTIVE_CHUNKS_PER_USER = 3`）；合并异常时在 `catch` 中关闭句柄并删除残余 `merged-*.json`。
     - `cleanupExpiredTransferPacks` 同步清理过期 `ai_transfer_chunks` 数据库记录与对应临时目录。
   - `server/features/ai-chat/ai-chat.routes.js`：`/ai-chat/api/transfer/preview` 与 `/download` 增加 `aiChatOpLimiter` 及路径边界校验；`/transfer/chunk/complete` HTTP 响应体剥离服务器物理路径 `merged_path`。

#### P1（中高危，已全部加固）

4. **双因素认证（2FA）加密存储、限流与密码复核**
   - `server/features/auth/two-factor-auth.service.js`：`verifyTOTP` 支持透明解密 `ENC:` 密文（向后兼容明文密钥），并使用 `crypto.timingSafeEqual` 进行常量时间比对。
   - `server/features/auth/two-factor.routes.js`：`totp_secret` 改用 `encrypt()` 加密落库；`/2fa/verify` 与 `/2fa/disable` 增加 10 次 / 15 分钟限流器；关闭 2FA 强制校验当前登录密码。

5. **账号安全加固（改密吊销与邮箱验证码防爆破）**
   - `server/features/auth/account.routes.js`：
     - 改密后立即调用 `invalidateUserSessionCache(userId)` 吊销其他设备旧会话，并同步更新当前会话 `token_version` 后 `req.session.save()`，避免本人被误踢下线。
     - `/account/email/verify` 增加独立限流器（10 次 / 15 分钟）、连续错误 5 次自动作废验证码，以及 `crypto.timingSafeEqual` 常量时间比对。
     - 删除个人文章时同步安全清理 `article_attachments` 物理文件与数据库记录，并清空 `pageCache`。

6. **公开分享导出绕过与数据重置隔离**
   - `server/features/content/share.routes.js`：`resolveFilePath` 补充 `realpathSync` 符号链接校验；`/:token/embed` CSP 移除 `'unsafe-eval'` 与 `data:` 脚本源；`/:token/data` 限制仅 `presentation` 允许访问，阻断文档/表格原始 JSON 绕过只读限制（`/:token/page-view` 与 `/:token/sheet-view` 保持正常）。
   - `server/features/admin/routes/reset.js`：新增 `clearAllRuntimeCaches()`（清空 `pageCache`、`settingsCache`、上传决策缓存、权限缓存与会话缓存），并在选择性/全局重置后执行；选择性重置 `users` 补删 `api_tokens` 与 `user_oauth_bindings`，重置 `content` 补删 `article_attachments` 文件与记录。

- **第四轮加固新增项（已闭环）**：
  - **Zip-Bomb / Zip-Slip 统一预检**：新增 `server/core/utils/zip-safe.js`（`assertSafeZipArchive` / `assertSafeZipBuffer`），在解压前检查条目数、路径穿越、单文件/总解压体积及压缩比（阈值 >10MB 且比值 >100）；已接入 `office-import.js`（`.docx`、`.pptx`、`.xlsx`）与 `system-update.js`（系统更新包）。
  - **2FA 防重放持久化**：`server/features/auth/two-factor-auth.service.js` 新增伴生表 `totp_used_steps`（SQLite 持久化），避免进程重启或 PM2 双进程场景下重放同一时间步验证码。
  - **上传保护查询索引补齐**：`server/core/db/db-indexes.js` 新增 `idx_articles_cover`、`idx_article_attachments_path`、`idx_users_avatar`、`idx_novel_chapters_path`。
  - **遗留导出函数 SSRF 封口与 SMTP 去重**：`server/features/ai-image/services/utils.js` 的 `downloadImage` 改为委托 `downloadImageSafely` 并移除 `axios` 依赖；`server/features/admin/routes/settings-smtp.js` 导出 `handleTestSmtp`，由 `settings.js` 的 `/settings/test-smtp` 直接复用。
- **第五轮加固与模块化项（已闭环）**：
  - **20 个 AI 生图 Provider（70 处外呼）全量接入 `safeAxios`**：在 `server/features/ai-image/services/utils.js` 新增 `createSafeAxios`、`safeAxios`、`localSafeAxios`（挂载请求拦截器强制 `maxRedirects: 0` 与 `safeLookup` Agent，保留 `isCancel`）；19 个云端 Provider 切换为 `safeAxios`，自建 `comfyui.js` 切换为 `localSafeAxios`（仍禁重定向）。
  - **`settings.js` 子路由拆分与备份路径脱敏**：将配置备份/恢复/VACUUM 与 OAuth 配置分别拆分至 `server/features/admin/routes/settings-backup.js` 与 `settings-oauth.js`，由 `settings.js` 统一挂载（URL/权限零变化）；同时移除 `GET /admin/settings/backup` 响应体中泄露的服务器物理路径 `filepath`。
- **第六轮外部复核问题闭环（P0–P2 + 测试可信度）**：
  - **P0 托管项目运行时隔离门控与资源配额**：`managed-runtime.core.js` 新增 `isOsIsolationConfigured`、`canExecuteProjectCode`、`buildIsolatedSpawnOptions`（注入 `--max-old-space-size`、POSIX 低权限 `uid`/`gid`）及并发进程上限 `MAX_CONCURRENT_RUNTIMES`；未配置 OS 级隔离（容器或 Linux 低权限 UID）时，`projects.routes.js` 默认仅允许 `super_admin` 触发 `deploy`/`rollback`/`runtime/start`/`runtime/restart` 及 Webhook 自动构建（*注：真正的多租户任意代码执行隔离仍需生产侧部署独立容器/低权限系统用户/防火墙限制*）。
  - **P1 AI 生图 SSRF 全局开关解耦**：`ai-image/services/utils.js` 中云端 `safeAxios` 永久忽略 `ALLOW_PRIVATE_AI_ENDPOINTS` 并强制绑定 `safeLookup`；仅 `localSafeAxios` 允许 `ALLOWED_LOCAL_AI_HOSTS`（默认 `127.0.0.1,localhost,::1`）并始终拦截 `169.254.169.254` 等链路本地/元数据地址。
  - **P1 小说批量上传总量限制与全路径清理**：`upload.js` 收紧为单文件 `10MB`、单批 `50` 个、总体积 `50MB`；`novels.js` 统一在 multer 错误、CSRF 失败、超总体积、缺失/不存在 `novel_id`、读取失败及数据库异常时删除已落盘文件，`reupload-chapter` 改为先读新文件成功并入库后再删旧文件。
  - **P1 生产环境 Session Store fail-closed 统一化**：`core/http/app-shell.js` 抽取共享 `createSharedSessionStore`，主站 `app.js` 与 `ai-service.js` 复用；生产环境 SQLite 会话存储初始化失败直接抛错拒启，禁止静默回退内存存储。
  - **P2 原子化 2FA 防重放**：`two-factor-auth.service.js` 改为 `INSERT OR IGNORE` + `changes()` 原子抢占，持久化失败直接 fail-closed 返回 `false`。
  - **P2 WebP/WAV 子类型魔数校验**：`file-validator.js` 校验 RIFF 偏移 8–11 字节（`WEBP` vs `WAVE`），阻止互换伪装。
  - **P2 请求体分级收紧与 Stage-1 CSP 收紧**：`app-shell.js` 将 `/api/v1` 收紧为 `/api/v1/articles` 并限定写方法（`POST`/`PUT`/`PATCH`）及严格路径边界；全站 `script-src`/`worker-src` 移除 `data:`，且仅在 `/office`/`/spreadsheet`/`/admin/spreadsheets` 保留 `'unsafe-eval'`（`/share` 已在第七轮彻底移除）。
  - **第七轮复查闭环（P0–P2 + 实测 HTTP 回归）**：
    - **统一构建与运行隔离 + 保留环境变量双层阻断**：`managed-runtime.core.js` 新增 `isReservedEnvKey`、`isRunningInContainer`、`getValidatedRuntimeUid`、`runIsolatedCommandAsync`（强制覆写 `NODE_OPTIONS=--max-old-space-size=...`、输出缓冲上限 1MB、超时 `SIGKILL`）；`devops.service.js` 与 `sys-runtime.service.js` 两处构建命令全部收口至 `runIsolatedCommandAsync`，`setEnvVar()` 与 `buildSafeChildEnv()` 双层拦截 `PATH`/`NODE_OPTIONS`/`LD_*`/`DYLD_*`/`GIT_*`/`NPM_CONFIG_*`/`YARN_*`/`PNPM_*` 等保留变量；`isOsIsolationConfigured()` 拒绝等于宿主 UID 的配置与无容器特征的孤立标记。
    - **小说批量上传流式实时总量限制**：`admin/routes/upload.js` 新增 `createBoundedDiskStorage` 在写入流中逐块累加并超限即中断清理（零残余文件），`admin/routes/novels.js` 同步补齐 `Content-Length` 预检与 `413` 响应。
    - **`/share` 移除 `'unsafe-eval'` 与安全默认脚手架**：`app-shell.js` 从 `OFFICE_EVAL_PREFIXES` 移除 `'/share'`；`scripts/new-feature.js` 默认生成挂载 `isAuthenticated`、`hasFrontendPermission`、`doubleSubmitCookie` 的安全路由及未登录拦截测试。
    - **真实 HTTP 回归测试**：新增 `tests/split-routes-auth.test.js`（覆盖拆分后的 `image-share`、`office/spreadsheet`、`ai-chat` 路由的游客/无权限/越权 IDOR/所有者/超管及缺错有效 CSRF 校验）与 `round-7 external-review fixes` 用例。
  - **三大超大路由模块化拆分**：
    - `server/features/image-share/image-share.routes.js`：1,572 行 → 249 行（拆出 `routes/{shared,user.routes,api.routes}.js`）；
    - `server/features/office/spreadsheet.routes.js`：1,793 行 → 283 行（拆出 `routes/{shared,io.routes,collab.routes,admin-ai.routes}.js`）；
    - `server/features/ai-chat/ai-chat.routes.js`：3,668 行 → 1,621 行（拆出 `routes/{shared,media-prefs,worldbook-memory,roles-models,image-presets,workshop-transfer,scale-extensions}.routes.js`）。
  - **测试与 CI 透明度**：`.gitignore` 放行 `!/tests/`、`!/scripts/` 与 `!/.github/`，新增 `.github/workflows/ci.yml`（随 `b3ba2e4` / `2f7eafc` 修复 YAML 块标量与脚手架跟踪）自动执行 `npm ci`、`npm test`、`npm run lint`、严格服务端检查与 `npm audit --omit=dev`；实测 GitHub Actions 全绿（[run 52691230420](https://github.com/wgg223/wangzhan/actions/runs/52691230420)）。

---

## 二、功能缺陷与性能优化汇总

| 项目 | 位置 | 修复与效果 |
| --- | --- | --- |
| 设置图片上传缓存未刷新 & 备份路径纵深防护 | `server/features/admin/routes/settings.js` | `/upload-background` 与 `/upload-logo` 落库后补调 `settingsCache.delete('settings:all')`；备份恢复与删除补充 `realpathSync` 校验防符号链接逃逸。 |
| `upload-protect.js` 热路径 `LIKE` 扫表优化 | `server/core/security/upload-protect.js` | 拆分原 `articles WHERE cover_image = ? OR content LIKE ?`，改为三层优先级查询（① 精确 `cover_image` → ② 精确 `article_attachments.file_path` → ③ 仅未命中时兜底 `content LIKE`）；引入 `urlMetaCache`（TTL 30 秒，容量上限 5000），避免多用户并发重复扫描，并在 `clearUploadDecisionCache()` 与定时任务中同步清理。 |
| `package-lock.json` 失同步 | `package-lock.json` | 执行 `npm install --package-lock-only` 同步依赖树，彻底移除 `jsonwebtoken` 与 `reveal.js`，恢复 `npm ci` 正常构建。 |
| 2FA 关闭接口兼容性提示 | `server/features/auth/two-factor.routes.js` | `/2fa/disable` 已新增 `password` 必填校验。经全仓扫描，当前前端页面尚未直接调用 `/2fa/disable`；后续上线关闭 2FA UI 时需同步提供当前登录密码输入框。 |

---

## 三、重复代码与无效代码清理明细

### 3.1 已删除的 11 个无效/死文件
- `server/utils/sanitize-avatar.js`（已统一迁移至 `server/core/utils/sanitize-avatar.js`）
- `public/js/spreadsheets.js`
- `views/frontend/spreadsheets.ejs`
- `views/auth/login.ejs`
- `views/image-share/login.ejs`
- `views/image-share/register.ejs`
- `views/image-share/admin/categories.ejs`
- `views/image-share/admin/images.ejs`
- `views/image-share/admin/index.ejs`
- `views/image-share/admin/logs.ejs`
- `views/image-share/admin/settings.ejs`

### 3.2 已收敛公共模块与去重
- 新增并复用：`server/core/http/app-shell.js`、`server/core/utils/sanitize-avatar.js`、`server/features/projects/managed-runtime.core.js`。
- `server/features/ai-chat/services/characters.js`：`sanitizeAvatar` 收敛复用 `server/core/utils/sanitize-avatar.js`（保留站内路径与 `data:image/` 限制及体积上限）。
- `server/peripheral/bootstrap/app.js`：移除 `/auth`、`oauth`、`/api/theme-prefs`、`/api/v1` 上冗余重复挂载的 `globalLimiter`。
- `server/features/office/spreadsheet-import.js`：修正指向旧路由结构的过期注释。

### 3.3 ESLint 错误与 `server/` 零未使用变量清零
- 修复 `tests/` 中 3 处 ESLint 错误：`tests/site-browser-fixes.test.js`（`no-loop-func`）、`tests/site-theme.test.js`（2 处 `no-script-url`）。
- 清除 `server/` 全部 22 处 `no-unused-vars` 警告：
  - **删除死代码 / 无用导入**：`admin/routes/image-share.js`（2 处 `deletedFiles`）、`admin/routes/users.js`（`MAX_ERRORS`）、`ai-chat/services/index.js`（`buildContext`）、`auth/auth.routes.js`（`getSiteName`）、`image-share/image-share.routes.js`（无用 `categories` 查询）、`image-share/media-utils.js`（`queryAll`）、`office/docx-export.js`（`fs`、`path` 与零引用的 `inlineHtml` / `blockHtml`）、`core/db/db-seed.js`（`user_id` 解构项）。
  - **保留签名加 `_` 前缀**：`core/infra/mailer.js`（`_success`）、`office/doc-html-renderer.js`（5 处 `_ir`/`_o`/`_warnings`）、`office/docx-export.js`（`_mediaStore`/`_ri`/`_doc`）、`peripheral/adapters/ai-service.js`（Express 4 参错误中间件 `_next`）。

---

## 四、变更文件总览与后续架构演进建议

### 4.1 关键新增/修改文件（按模块分组）
- **核心安全与基础设施**：`server/core/http/app-shell.js`、`server/core/db/database.js`、`server/core/db/db-seed.js`、`server/core/infra/crypto-secure.js`、`server/core/infra/mailer.js`、`server/core/security/auth.js`、`server/core/security/upload-protect.js`、`server/core/utils/file-validator.js`、`server/core/utils/safe-fetch.js`、`server/core/utils/sanitize-avatar.js`、`server/peripheral/bootstrap/app.js`、`server/peripheral/adapters/ai-service.js`
- **认证与账号**：`server/features/auth/account.routes.js`、`server/features/auth/auth.routes.js`、`server/features/auth/two-factor-auth.service.js`、`server/features/auth/two-factor.routes.js`
- **AI 聊天与生图**：`server/features/ai-chat/ai-chat.routes.js`、`server/features/ai-chat/services/characters.js`、`server/features/ai-chat/services/index.js`、`server/features/ai-chat/services/provider.js`、`server/features/ai-chat/services/regex.js`、`server/features/ai-chat/services/transfer-pack.js`、`server/features/ai-chat/services/tts.js`、`server/features/ai-image/prompt-enhance.service.js`、`server/features/ai-image/services/runninghub-workflow.js`
- **内容、办公、图片与 API**：`server/features/content/share.routes.js`、`server/features/image-share/image-share.routes.js`、`server/features/image-share/media-utils.js`、`server/features/office/doc-html-renderer.js`、`server/features/office/docx-export.js`、`server/features/office/spreadsheet-import.js`、`server/features/office/spreadsheet.routes.js`、`server/peripheral/api-v1/images.js`、`server/peripheral/api-v1/messages.js`
- **后台管理与托管项目**：`server/features/admin/routes/image-share.js`、`server/features/admin/routes/media.js`、`server/features/admin/routes/music.js`、`server/features/admin/routes/novels.js`、`server/features/admin/routes/reset.js`、`server/features/admin/routes/settings.js`、`server/features/admin/routes/upload.js`、`server/features/admin/routes/users.js`、`server/features/projects/managed-runtime.core.js`、`server/features/projects/devops.service.js`、`server/features/projects/ai-assistant.service.js`
- **测试、工程与依赖**：`.gitignore`、`.github/workflows/ci.yml`、`scripts/new-feature.js`、`tests/global-audit-fixes.test.js`、`tests/site-browser-fixes.test.js`、`tests/site-theme.test.js`、`package.json`、`package-lock.json`
- **拆分新增子路由**：`server/features/admin/routes/settings-{backup,oauth}.js`、`server/features/image-share/routes/{shared,user.routes,api.routes}.js`、`server/features/office/routes/{shared,io.routes,collab.routes,admin-ai.routes}.js`、`server/features/ai-chat/routes/{shared,media-prefs,worldbook-memory,roles-models,image-presets,workshop-transfer,scale-extensions}.routes.js`

### 4.2 后续中长期架构演进建议（非安全缺陷，未纳入本轮）
1. **后台设置路由渐进归位**：`server/features/admin/routes/settings.js` 与 `settings-{basic,appearance,smtp,agreement,popup}.js` 可按职责逐步拆分合并；重构时需保留 `/admin/settings`（CDN 与高级总览）入口以兼容 `public/js/admin.js` 侧栏导航。
2. **持续拆解剩余主路由与前端依赖图**：三大超大路由（`image-share`、`spreadsheet`、`ai-chat`）已完成第一轮子模块拆分，后续可继续拆解 `ai-chat.routes.js`（1,621 行）剩余的聊天流式主路由，并在完成依赖图梳理后拆分前端大体积 JS/CSS。
3. **限流器共享存储与多租户容器隔离**：如未来从单机扩展为多进程 PM2 集群或分布式部署，可将限流窗口迁移至共享存储（Redis/SQLite；2FA `usedSteps` 防重放已在第四轮完成 SQLite 持久化）；如需向普通项目成员开放不可信代码自动运行，必须在生产侧补齐独立容器/低权限系统用户/出站防火墙隔离。
