# 更新日志（Changelog）

> 详细版本历史见 [README.md](./README.md)「近期版本历史」章节。

## v2027.01.02-4 (2027-01-02)

**RP-Hub 全功能对齐、复杂角色卡（如《我就是神》`genesis_atlas_v1`）100% 实机可用、128K 输出上限、`.jsonl` 多分支剧情导入导出与安全加固**

- **角色卡运行时与 `<dw_lore>` 动态世界书权威引擎**：
  - `server/features/ai-chat/services/role-media.js`：`normalizeCardUiTemplates()` 补读 `initialVariableState`、保留纯中文规则 `schema_json` 与完整 95KB+ HTML。
  - `server/features/ai-chat/services/ui-templates.js`：模板 HTML 上限提升至 260,000 字符；合并角色卡内置 `card_ui_templates`；支持 `<ui_state>` 与 `<ui_template_updates>` 双协议解析、深度合并、历史楼层快照、分叉隔离与独立副模型分析 `analyzeUiTemplatesSidecar()`。
  - 新增 `server/features/ai-chat/services/dw-lore.js`（伴生表 `ai_dw_lore_entries`，零 `ALTER TABLE`）：权威解析 `<dw_lore>` 新增 / `update` / `delete` / `aliases` / `ancestor` / `habitat` / `status`，按分支隔离落库并实时注入上下文世界书扫描。
  - `public/js/ai-chat-html-card.js` & `public/js/ai-chat-ui-cards.js`：实现零 `allow-same-origin` 的通用 RP-Hub 虚拟宿主桥（`window.__acVirtualParent`、`RPHubUtils.parseCot` 返回 `{ main, think }`、`vm.$watch`、`triggerSlash`、`ac-card-worldbook-sync`、`frameToken` 校验）；支持 `{{中文变量}}`/`data-list` 插值、单色 SVG 内置状态卡（清零 Emoji）、工具栏（重分析 / 编辑 JSON / 折叠）与角色卡回退信息。
  - `public/js/ai-chat-artifacts.js`：扩展安全 SVG DOMPurify 白名单（禁 `script`/`iframe`/`object`/`embed`/`foreignObject`/`on*`）；剥离 Regex 26 遗留嵌套 `gn-wi-frame` 占位并替换为宿主原生折叠回执 `<details class="ac-dw-receipt">`。
- **双模式变量分析、五槽位模型、主动工具、文风检测与批量导出演示**：
  - `server/features/ai-chat/services/advanced-config.js`（伴生表 `ai_conv_rp_ext_config`）新增 `ui_analysis_mode`、`ui_analysis_model_key`、`ui_analysis_depth`、`ui_inject_context`、`obfuscate_input`、`style_filter_enabled`、`style_filter_custom_words`。
  - `server/features/ai-chat/services/provider.js`（伴生表 `ai_user_rp_slots_ext`）新增第 5 槽位 `ui_template_model`（自动过滤向量模型）与 `obfuscateInput`（`read_user_input` 工具封装），并补齐 128K 输出上限与 HTTP 400 自动降档重试；`workshop.js` 补齐工具兼容重试。
  - 新增 `server/features/ai-chat/routes/rp-parity.routes.js`（保持 `ai-chat.routes.js` 精简）：`ui-analyze`、`ui-state`、`ui-snapshots`、`dw-lore/sync`、单轮记忆 `retry`/`PUT`/`DELETE`、受 `aichat.export` 门控的 `batch-export`/`batch-import`。
  - `server/features/ai-chat/services/memory.js`：新增单轮记忆重试/编辑/删除及二次压缩率统计（修复伴生表 `ai_memory_branches` 过滤）。
  - `server/features/ai-chat/services/story-io.js`：新增 RP-Hub `.jsonl` (v1 多分支) / 单分支 `.jsonl` / SillyTavern `.jsonl` 导入导出并修复私有角色隔离与 `aichat.export` 权限校验。
  - `public/js/ai-chat-rp.js` & `public/js/ai-chat.js` & `views/frontend/ai-chat.ejs` & `public/css/ai-chat.css`：补齐 AI 套话文风检测高亮、5 大弹窗（`acUiTplModal`、`acVarEditModal`、`acSlotsToolsModal`、`acCardInspectModal`、`acBatchIoModal`）、角色封面沉浸背景模式、Markdown CJK 加粗修复与 14 处空白图标修复、`.ac-uicard-dock` 自适应高度防挤压；更新 `acBust` 缓存版本至 `v=20270102e`。
- **实机浏览器验证与质量门禁**：
  - 使用临时超管账户实机验证通过（Role 127 `创世成就 · 第一次繁衍` SVG、`新增世界书 | 1 项 · 点开查看` 原生折叠回执、`生命图鉴 1 档`、`本局世界书 1 条 · 已连接`、`补记本局` 挂起且保留草稿、文风检测命中 4 处、5 大弹窗与零 `allow-same-origin`），临时账户与测试数据已彻底清理。
  - 新增 `tests/rp-full-parity.test.js`、`tests/ai-chat-story-io.test.js`；**`npm test` 182/182 通过、ESLint 0 Errors、EJS 108/108 编译通过、前端 JS 37/37 语法通过**。

## v2027.01.02-3 (2027-01-02)

**界面与交互精修：零外部依赖 Monochrome 线性 SVG 图标体系、遗留渐变弹窗现代化、前导空格 UI 文案清理与权限申请页体验升级**

- **统一线性 SVG 原子基类与侧边栏图标位恢复**：
  - `public/css/smooth-controls.css` 新增 `.ui-icon`（`16×16`、`stroke="currentColor"`、`stroke-width="1.75"`、圆角端点）、`.ui-icon--{xs,sm,md,lg}` 与 `.ui-icon-btn`，自动跟随明暗主题色，零外部字体/CDN 依赖。
  - `public/css/admin.css` 移除 `.sidebar-nav .nav-ico, .sidebar-footer .nav-ico { display: none; }`，恢复展开与折叠态（`data-admin-collapsed="1"`）居中的 `18×18` 图标槽位，并优化 `.nav-pin-btn`、`.admin-cmd-input-wrap` 与 `.admin-cmd-item .cmd-ico` 对齐。
- **前台布局图标升级与遗留渐变弹窗现代化（`views/frontend/layout.ejs`）**：
  - 新增内联 `uiSvg()` 辅助函数，顶栏图标按钮（菜单、外观、通知、私信、站内信）及移动端底部导航 `#mobileTabbar` 全部升级为清晰线性 SVG，修复私信误标为“评论”、底栏文字重复的问题。
  - 清理 `#message-popup`、`#bind-email-prompt`、`#welcome-popup`、`#privacy-popup` 遗留的彩虹/粉紫渐变，统一为中性 `var(--bg-secondary)` 标题栏、`1px solid var(--border-color)` 细线边框与实心 `var(--primary)` 按钮。
- **后台布局与 `public/js/admin.js` 图标闭环**：
  - `views/admin/layout.ejs` 新增内联 `adminSvg()` 辅助函数，补齐全部侧边栏菜单（含此前遗漏图标位的“在线 Office”）、底部 3 个入口、折叠按钮、移动端菜单、命令面板触发器与搜索框、明暗切换、外观设置及通知铃铛 SVG。
  - `public/js/admin.js` 新增硬编码白名单 `ADMIN_SVG_PATHS` / `renderSvgIcon()`，修复 `#adminQuickThemeBtn` 空白并动态切换 `sun`/`moon` 图标，为常用收藏与 `Ctrl+K` 命令面板渲染对应图标，图钉按钮升级为 `pin`/`pin-off` SVG。
- **前导空格文案清理与权限申请页体验升级**：
  - 批量清理去表情遗留的前导空格 UI 字符串 **30 个文件、91 处**（保留数值拼接单位空格），修复 `public/js/presentation-editor.js` 一处缺少空格的 HTML 属性（`class="ss-btn ss-btn-primary" id="btnCreateVersion"`）。
  - `views/frontend/permission-apply.ejs` 搜索框增加左置放大镜 SVG，修复权限组 chip 文本粘连（` · 超高危` / ` · 高危`），并将 11 处阻断式 `alert()` 升级为克制的 `showPermToast()`。
- **质量门禁**：108/108 EJS 模板编译通过（0 错误，0 彩色装饰性 Emoji）、37/37 前端 JS 语法通过、`npm test` 170/170 通过、ESLint 0 Errors、严格服务端/脚手架 `no-unused-vars` & `no-undef` 0 Errors。

## v2027.01.02-2 (2027-01-02)

**界面优化：全站大厂极简风格 CSS 升级、极致纯文字 UI 化、删除常驻冗余说明并改为按需 Toast 反馈**

- **全局 CSS 基座升级（`public/css/`）**：
  - `admin.css` 移除 `.sidebar-header h2` 粉紫渐变、`.section-card.accent-*` 4px 彩色粗左边框、`.section-header.bg-gradient-*` 彩虹渐变表头及强渐变登录背景/进度条；统一为纯色表面 + `1px solid var(--border-color)` 细线边框与扁平徽章；隐藏 `.nav-ico` 适配纯文字侧边栏，新增 `.status-dot` 语义色点。
  - `style.css` 将 `.hero-section h1`、`.avatar-icon`、`.gradient-text` 强渐变收口为纯色主色调。
  - `smooth-controls.css` 新增全局极简 Toast 组件样式（`.ui-toast-stack` / `.ui-toast` / `.ui-toast--{info,success,warning,error}`）。
- **公共布局纯文字化与核心页面去冗余说明**：
  - `views/admin/layout.ejs`、`public/js/admin.js` 与 `views/frontend/layout.ejs` 移除侧边栏、常用收藏、`Ctrl+K` 命令面板、角色头像（改为首字母圆标）与顶栏按钮中的装饰性 Emoji。
  - `views/frontend/permission-apply.ejs` 删除顶部常驻 `.superior-notice`、`.subtitle`、`.section-tip`、`.section-desc` 与 `.perm-flow-hint`；新增 `showPermToast()`，仅在尝试申请超管专属权限或提交校验失败时按需弹出克制 Toast 提示。
  - `views/frontend/no-permission.ejs` 改为主题变量驱动的亮/暗自适应极简 403 卡片并精简冗余段落。
  - `views/admin/{permissions,my-approvals,users,projects,shares}.ejs` 删除常驻 `.alert-info` / `.alert-warning` / `.modal-tip-note` 与 `bg-gradient-*` / `accent-*` 类名。
- **全站装饰性 Emoji 清理**：
  - `views/` 装饰性 Emoji 由 **1,063 → 0**（108 / 108 个 EJS 模板编译通过）；
  - `public/js/` 装饰性 Emoji 由 **361 → 15**（仅保留 `music-player.js` 播放控制符与 `ai-chat-ui-cards.js` 卡片解析符）；
  - 残余 `bg-gradient-*`：**9 → 0**。
- **质量门禁**：`npm test` 170/170 通过（30 个测试文件）、ESLint 0 Errors、严格服务端/脚手架 `no-unused-vars` & `no-undef` 0 Errors。

## v2027.01.02-1 (2027-01-02)

**权限管理优化：系统设置与运维权限（`settings.manage` / `data.manage` / `projects.deploy`）严格收口为仅超级管理员默认拥有，禁止申请与授予非超管**

- **核心安全与种子层**：
  - `server/core/security/auth.js` 新增并导出 `SUPER_ADMIN_ONLY_PERMS`、`isSuperAdminOnlyPerm()`；`hasPermKey()` 阻断 `.*`/`.manage`/`.all` 通配与上位权限穿透；`getUserPermKeys()` 过滤非超管残留记录；`hasPermission` / `hasAnyPermission` / `hasFrontendPermission` / `userCanAccess` 强制仅 `super_admin` 放行；`renderNoPermission()` 透传 `canApply`。
  - `server/core/security/api-auth.js` 在 `apiRequirePermission()` 与 `apiRequireFrontendPermission()` 中强制拦截非超管访问超管专属权限（HTTP `403`）。
  - `server/core/db/db-seed.js` 更新 3 项权限描述并在启动时幂等清理非超管名下残留授权、将历史 `pending` 申请自动置为 `rejected`。
- **前台申请、权限组与无权限页**：
  - `server/features/permissions/permission-groups.js` 从 `projects_devops` 移除 `projects.deploy`，`getBundlesForPerm()` / `analyzeMissingBundlePerms()` 自动忽略超管专属项。
  - `server/features/permissions/permission-applications.routes.js` 与 `views/frontend/permission-apply.ejs` 对非超管隐藏超管专属卡片、`?perm=` 跳转展示不可申请横幅，单个/批量申请接口强制返回 `403`；`views/frontend/no-permission.ejs` 在 `canApply === false` 时隐藏「一键申请此权限」按钮。
- **后台管理、侧边栏、项目管理与 API v1**：
  - `server/features/admin/routes/permissions.js` 与 `views/admin/permissions.ejs` 标记 `👑 仅超管专属 · 禁止申请`，授权弹窗禁用对应复选框，并在 `grant` / `batch-grant` / `update-expiry` / 单个及批量 `approve` 中统一拦截。
  - `views/admin/layout.ejs` 与 `server/features/admin/routes/index.js` 将「系统与运维」分组（系统设置/备份管理）收口为仅超管可见并移除非超管落地页跳转。
  - `server/features/projects/projects.routes.js` 收紧 `canDeployProjects()` 为仅 `super_admin`（阻断 `projects.manage` 隐式穿透部署）。
  - `server/peripheral/api-v1/admin-system.js` 在 `GET /users/:id/permissions` 返回 `super_admin_only`，`PUT /users/:id/permissions` 拒绝为非超管写入超管专属权限（`403`）。
- **测试与质量门禁**：新增 `tests/super-admin-only-perms.test.js`；`npm test` 170/170 通过（30 个测试文件）、ESLint 0 Errors、严格服务端/脚手架 `no-unused-vars` & `no-undef` 0 Errors。

## v2026.12.30-3 (2026-12-30)

**安全加固：第二轮外部复查 P0–P2 全量闭环（统一构建/运行隔离、保留环境变量阻断、流式上传限额、`/share` CSP 收紧、安全默认脚手架）与 HTTP 回归测试**

- **P0 + P1：托管构建/运行统一隔离与保留环境变量双层阻断**：
  - `server/features/projects/managed-runtime.core.js` 新增 `isReservedEnvKey()`（拦截 `PATH`、`PATHEXT`、`NODE_OPTIONS`、`NODE_PATH`、`NODE_EXTRA_CA_CERTS`、`HOME`、`SHELL`、`IFS`、`ENV`、`BASH_ENV`、`LD_*`、`DYLD_*`、`GIT_*`、`NPM_CONFIG_*`、`YARN_*`、`PNPM_*` 等）；`buildSafeChildEnv()` 自动跳过保留键；
  - 新增 `isRunningInContainer()` 与 `getValidatedRuntimeUid()`，收紧 `isOsIsolationConfigured()`（POSIX 拒绝等于主进程 UID 或 `0`；仅设 `PROJECT_RUNTIME_ISOLATED=1` 且无容器特征不再误判已隔离）；
  - `buildIsolatedSpawnOptions()` 强制覆写受控 `NODE_OPTIONS=--max-old-space-size=<memMb>`；新增共享 `runIsolatedCommandAsync()`（超时 `SIGKILL` + `1MB` 输出缓冲上限）；
  - `server/features/projects/devops.service.js` 与 `sys-runtime.service.js` 全部构建命令统一委托 `runIsolatedCommandAsync()`，`setEnvVar()` 拒绝写入保留变量名（HTTP `400`）。
- **P1：小说批量上传流式实时总量限制**：`server/features/admin/routes/upload.js` 新增有界 `createBoundedDiskStorage()`（`stream.Transform` 逐块累加，超 `50MB` 立即中断管道、等待关闭后清理全部已写/半写文件，返回 `413 LIMIT_BATCH_TOTAL_SIZE`）；`admin/routes/novels.js` 同步补齐 `Content-Length` 快速预检与 `req._batchTrackedPaths` 清理。
- **P2：`/share` 移除 `'unsafe-eval'` CSP 豁免**：`server/core/http/app-shell.js` 从 `OFFICE_EVAL_PREFIXES` 移除 `'/share'`（全部分享模板均无 Univer 编辑器依赖）。
- **P2：新功能脚手架安全默认值**：`scripts/new-feature.js` 默认生成挂载 `isAuthenticated`、`hasFrontendPermission` 与 `doubleSubmitCookie` 的路由及未登录拦截测试。
- **P2：实测回归测试补齐**：`tests/global-audit-fixes.test.js` 新增 `round-7 external-review fixes`；新增 `tests/split-routes-auth.test.js` 对拆分后的 `image-share`、`office/spreadsheet`、`ai-chat` 路由进行真实 SQLite + Express HTTP 权限、越权 IDOR 与 CSRF 回归测试。
- **质量门禁**：`npm test` 168/168 通过（29 个测试文件）、ESLint 0 Errors、严格服务端/脚手架 `no-unused-vars` & `no-undef` 0 Errors。

## v2026.12.30-2 (2026-12-30)

**安全加固：外部审查 P0–P2 安全边界全量闭环 ｜ 架构拆分：三大超大路由模块化 ｜ 工程化：测试套件与 GitHub Actions CI 上线**

- **P0–P2 安全边界闭环**：
  - **托管项目运行时 OS 隔离门控与配额**：`server/features/projects/managed-runtime.core.js` 新增 `isOsIsolationConfigured`、`canExecuteProjectCode`、`buildIsolatedSpawnOptions`（注入 `--max-old-space-size` 与 POSIX 低权限 `uid`/`gid`）及并发上限 `MAX_CONCURRENT_RUNTIMES`；未配置 OS 级隔离时，`projects.routes.js` 默认仅允许 `super_admin` 触发部署/回滚/启停与 Webhook 自动构建。
  - **AI 生图云端/本地 SSRF 解耦**：`server/features/ai-image/services/utils.js` 中云端 `safeAxios` 永久绑定 `safeLookup` 且忽略 `ALLOW_PRIVATE_AI_ENDPOINTS`；仅 `localSafeAxios` 允许 `ALLOWED_LOCAL_AI_HOSTS`（默认 `127.0.0.1,localhost,::1`）并持续拦截链路本地/元数据地址。
  - **小说批量上传总量上限与全失败路径清理**：`admin/routes/upload.js` 收紧为单文件 `10MB`、单批 `50` 个、总体积 `50MB`；`admin/routes/novels.js` 覆盖 multer 错误、CSRF 失败、超总体积、缺失/无效 `novel_id`、读取失败与数据库异常的物理文件清理，`reupload-chapter` 改为新文件读取入库成功后再删除旧文件。
  - **生产 Session Store fail-closed 统一化**：`server/core/http/app-shell.js` 抽取共享 `createSharedSessionStore`，主站 `app.js` 与 AI 独立服务 `ai-service.js` 共用；生产环境 SQLite 会话存储初始化失败直接抛错拒启，禁止静默回退内存存储。
  - **原子化 2FA 防重放**：`server/features/auth/two-factor-auth.service.js` 改为 `INSERT OR IGNORE` + `changes()` 原子抢占 `totp_used_steps`，持久化失败直接 fail-closed 返回 `false`。
  - **RIFF 子类型魔数校验**：`server/core/utils/file-validator.js` 校验偏移 8–11 字节（`WEBP` vs `WAVE`），阻止 WebP 与 WAV 互换伪装。
  - **请求体分级与 Stage-1 CSP 收紧**：`server/core/http/app-shell.js` 将 `/api/v1` 大请求体收紧为 `/api/v1/articles` 且限定写方法（`POST`/`PUT`/`PATCH`）与严格路径边界；全站 `script-src`/`worker-src` 移除 `data:`，仅在 `/office`、`/spreadsheet`、`/admin/spreadsheets`、`/share` 保留 `'unsafe-eval'`。
- **三大超大路由子模块拆分**：
  - `server/features/image-share/image-share.routes.js`：1,572 → 249 行，拆出 `routes/{shared,user.routes,api.routes}.js`；
  - `server/features/office/spreadsheet.routes.js`：1,793 → 283 行，拆出 `routes/{shared,io.routes,collab.routes,admin-ai.routes}.js`；
  - `server/features/ai-chat/ai-chat.routes.js`：3,668 → 1,621 行，拆出 `routes/{shared,media-prefs,worldbook-memory,roles-models,image-presets,workshop-transfer,scale-extensions}.routes.js`。
- **测试透明化与自动化 CI**：`.gitignore` 放行 `!/tests/`、`!/scripts/`、`!/.github/`；新增 `.github/workflows/ci.yml`（含后续提交 `b3ba2e4`、`2f7eafc` 修复 YAML 块标量与脚手架跟踪），在 Ubuntu + Node.js 22 上实测全绿（[run 52691230420](https://github.com/wgg223/wangzhan/actions/runs/52691230420)）。
- **质量门禁**：`npm test` 166/166 通过（28 个测试文件）、ESLint 0 Errors、服务端 `no-unused-vars` & `no-undef` 0 Errors、`npm audit --omit=dev` 0 漏洞。

## v2026.12.30-1 (2026-12-30)

**安全与架构治理：完成 5 轮全局安全审查修复、SSRF/上传/Zip-Bomb/2FA 全链路加固与 `settings.js` 模块化拆分**

- **运行时与核心安全加固**：收敛托管项目环境变量与命令白名单、静态预览 `realpathSync` 校验与反向代理敏感头剥离；新增 `validatePragmaSettings` 防 SQL/PRAGMA 注入；新增 `verifySessionUser` 实现会话实时吊销；新增 `decryptStrict` 禁止密文异常回退明文；`isSafeRegexPattern` 拦截 ReDoS 嵌套量词；补齐 `/uploads/novels/` 保护且 DB 未就绪 fail-closed 返回 `503`。
- **SSRF、上传魔数与 Zip-Bomb 闭环**：`server/core/utils/safe-fetch.js` 新增非 keep-alive 安全 Agent 与 `maxRedirects: 0`；20 家 AI 生图 Provider（70 处外呼）全量接入 `safeAxios` / `localSafeAxios`；新增 `server/core/utils/zip-safe.js` 统一预检 Zip-Bomb / Zip-Slip（接入 `office-import.js` 与 `system-update.js`）；扩展 `file-validator.js` 支持 PDF 与音频格式并修复 `verifyUploadedMagicBytes` 接线覆盖全站上传入口。
- **2FA、账号与迁移包防护**：`totp_secret` 加密存储、`timingSafeEqual` 比对与 `totp_used_steps` SQLite 持久化防重放；`/2fa/disable` 强制复核登录密码；改密即时吊销其他设备会话；邮箱验证限流与 5 次自动作废；迁移包限制单用户并发分片、同步解析上限 `64MB` 与物理路径脱敏。
- **性能与工程清理**：`upload-protect.js` 优化为三层查询 + `urlMetaCache`（TTL 30s），补齐 4 个查询索引；`settings.js` 拆出 `settings-backup.js` 与 `settings-oauth.js`，复用 `settings-smtp.js:handleTestSmtp`；收敛 `server/core/utils/sanitize-avatar.js`；删除 11 个无效历史文件并清零服务端 22 处 `no-unused-vars`；同步 `package-lock.json` 并移除 `jsonwebtoken` 与 `reveal.js`。

## v2026.12.28-1 (2026-12-28)

**修复与优化：`/projects` 下拉菜单层级遮挡 ｜ 限流器重复挂载去重 ｜ `/characters` 分类合并 ｜ 画布与生图界面优化**

- 修复 `public/css/projects.css` 及 `views/frontend/{projects,project-workspace}.ejs` 中下拉菜单被后续元素遮挡的 `z-index` 层级问题。
- 在 `server/core/security/rate-limiter.js` 与 `server/peripheral/bootstrap/app.js` 去重重复挂载的限流器。
- 修复 `server/features/ai-chat/characters.routes.js` 中角色卡分类合并与展示逻辑。
- 优化 `public/js/{ai-image-canvas,ai-image}.js` 及对应前端模板交互体验。

## v2026.12.27-1 (2026-12-27)

**修复：端到端解决 AI 聊天长输出截断问题**

- 协同调整 `server/features/ai-chat/services/{context-profile,index,provider}.js`、`drivers/anthropic.js`、`ai-chat.routes.js`、`admin/routes/ai-chat.js` 与前后台模板/脚本（`ai-chat.js`、`ai-chat-html-card.js`、`ai-chat.css`、`ai-chat.ejs`），消除上下文画像封顶与协议层传参导致的回复截断问题。

## v2026.12.26-6 (2026-12-26)

**优化与修复：AI 聊天世界书展开/搜索与自由布局自定义体验**

- 修复 `public/js/ai-chat.js` 与 `views/frontend/ai-chat.ejs` 中世界书面板条目展开与搜索交互。
- 优化 `public/js/ai-chat-layout.js` 与 `public/css/ai-chat.css` 自由布局自定义样式与拖拽/防遮挡行为。

## v2026.12.26-5 (2026-12-26)

**修复：上游 `Request failed with status code 413` 自动精简重试与全链路中文错误提示**

- **413 自动精简上下文重试**：`server/features/ai-chat/services/provider.js` 新增 `isHttp413Error()` 与 `compactMessagesFor413()`，在 OpenAI 兼容路径（流式/非流式）及原生 3 协议（Anthropic / Gemini / Ollama）捕获到 HTTP 413 且尚未输出增量时，自动剥离 `<style>/<script>` 冗余 HTML 与历史 base64 图片并重试 1 次；所有 `axios.post` 放开 `maxBodyLength / maxContentLength`。
- **全链路中文 413 提示**：`ai-chat/services/utils.js`、`ai-image/services/utils.js` 与 `ai-service.js` 均补齐 HTTP 413 中文提示（包括 `entity.too.large` 与 `LIMIT_FILE_SIZE`）。
- **质量门禁**：`npm test` 141/141 通过、ESLint 0 Errors。

## v2026.12.26-4 (2026-12-26)

**修复：在线更新自动重启 AI 微服务 `this-web-ai` ｜ 优化：全站角色卡导入统一与接口一致性修复**

- **修复在线更新后 AI 微服务未重启导致全部新接口报「接口不存在」**：`server/features/admin/routes/system-update.js` 在 PM2 托管下新增 `buildPm2RestartPlan()`，更新/回滚/重启前先重启伴随进程 `this-web-ai`，再重启主站进程 `this-web`；同步统一 `server/peripheral/bootstrap/app.js` 404 JSON 判定（`startsWith('/api/') || includes('/api/')`）。
- **全站角色卡导入收口与完整性修复**：在 `card-import.js` 与 `role-media.js` 抽离统一 5 格式（`.json / .png / .webp / .charx / .byaf`，50MB）上传中间件与 `importCardFilesToDb` / `cloneRoleMediaAndExpressions`；`/ai-chat/api/roles/import`、`/characters/api/cards/upload`、`/characters/api/cards/import`、`/admin/ai-chat/roles/import` 全部统一走单一服务，完整保留 **2000 条**世界书、64KB 开场白、15 条备选开场白、媒体扩展（开局视频/互动开场/卡内正则/UI 模板）与表情差分；修复 `/characters` 世界书预览误导提示与前端格式限制（缓存版本升级 `v=20261226g`）。
- **接口一致性补齐**：新增 `POST /ai-chat/api/messages/insert`（`/sendas`、`/sys`），修正 `/fork` 调用 `POST /ai-chat/api/messages/fork`；新增全量前后端接口交叉校验测试（0 缺失）。
- **质量门禁**：`npm test` 140/140 通过、ESLint 0 Errors、EJS 117/117 OK、三层依赖 `CORE_UPPER=0`。

## v2026.12.26-3 (2026-12-26)

**重大升级：AI 聊天全链路 P0–P2 对标升级、动态上下文与实时世界书引擎、前后端设置项全面补齐**

- **AI 聊天核心与生态升级**：
  - 新增 4 原生协议驱动（OpenAI / Anthropic / Gemini / Ollama）；
  - 上线按模型/预设动态自适应上下文引擎与模型上下文画像（支持思考强度、输出上限与自动安全封顶）；
  - 放宽大型角色卡世界书导入至 2000 条并上线实时合并引擎（支持正则触发、6 项 ST 规则、条目级扫描深度、向量化触发与防误触护栏）；
  - 集成 `gpt-tokenizer` 精确 BPE 计数、会话变量与宏（`setvar/getvar/incvar/addvar`）、ST 预设 JSON 与逐条预算 PromptManager、`.charx/.byaf/WebP` 角色卡导入与 `.charx` 导出；
  - 新增 Quick Replies 快捷回复与 48 条全量斜杠指令、楼层命名书签、消息多选批量编辑、服务端多通道 TTS（Edge-TTS / GPT-SoVITS / ElevenLabs）、角色表情差分立绘、非破坏性消息翻译管线、扩展采样参数（`min_p / top_a / repetition_penalty / seed / stop`）；
  - 新增 SVG 剧情分支图、3D 角色卡展台、Token/世界书占比审计、统一资产图库、全量数据查重清理、1GB 分片迁移包，以及开局视频、互动开场面板与严格隔离沙盒 HTML 卡片渲染修复。
- **前后端设置面板补齐与 Bug 修复**：
  - 补齐前台 `#acPanel` 五个 Tab 全部缺失设置项、7 个功能弹窗（变量/书签/Quick Replies/ST 预设/表情差分/资产图库/数据管理）及 `#acMyModelsModal` 画像配置；
  - 补齐后台 `views/admin/ai-chat.ejs` 模型上下文画像、全局策略（`ai_world_max_depth / ai_tts_enabled / ai_translate_enabled`）、`global_note` 世界书位置、预设扩展采样与模板上下文覆写；
  - 修复 `POST /ai-chat/api/conversations/gen-settings` 字段错配 404 Bug；
  - 修复 AI 生图页「生成分享链接」接口与响应字段不匹配 Bug；
  - 完善协作项目完工审批首页展示及系统模块部署后进入入口；更新 `AGENTS.md`、`README.md` 与 `docs/ai-chat-extension-rfc.md`。
- **质量门禁**：零 `ALTER TABLE`（21 张新增独立伴生表）、三层依赖 `CORE_UPPER=0`、`npm test` 138/138 通过、ESLint 0 Errors、117/117 EJS 模板编译通过。

## v2026.12.26-2 (2026-12-26)

**新增：前沿双模项目管理平台（GitHub 拉取部署与受控运行）｜ 修复：后台重置功能与部署脚本全面优化**

- **双模项目管理平台（`server/features/projects/`）**：零 `ALTER TABLE` 新增 16 张 `pm_*` 伴生表与 `projects_collab`/`projects_devops` 权限组；上线 5 视图协作工作台（看板/列表/甘特图/里程碑燃尽图/联动·设置·DevOps SSE 控制台）、项目独立 AES-256-GCM 加密 AI 助手、异步 `spawn` GitHub 部署与回滚、加密环境变量、HMAC-SHA256 Webhook 验签、自动识别 Node/静态运行时（端口 `4100-4999` + `/projects/app/:key/` 双通道预览）与 `/admin/projects` 双 Tab 治理台。
- **后台重置体验与弹窗修复**：彻底移除 `.modal-overlay` 默认 `opacity: 0` 透明遮罩卡死陷阱；服务端直出初始项目列表并移除重置按钮静态 `disabled` 与冗余阻塞式 `window.confirm()`，改为内联两步确认与实时状态反馈；弹窗统一提升至 `document.body`；补齐 `x-csrf-token` 与系统模块快照备份/还原 UI；补全 `DEPENDENT_TABLES` 遗漏子表并透出重置失败表 `failedTables`。
- **部署脚本与文档对齐**：修复 `deploy.py` 备份路径（写入 `backups/`）、PM2 进程名（`this-web`/`this-web-ai`）、`clear_remote_dir()` 保留 `deploy/projects/`、`/uploads/dynamics/` 鉴权旁路、DevOps SSE `proxy_buffering off` 与 `EXTRA_EXCLUDE_PATTERNS` 过宽匹配；同步更新 `README.md`、`AGENTS.md`、`部署指南.md` 与 `CHANGELOG.md`。

## v2026.12.26-1 (2026-12-26)

**重构与安全加固：三层解耦框架落地、全局审查修复与移动端打磨**

- 完成 `server/core/`（底层依赖层）— `server/features/`（功能代码层）— `server/peripheral/`（外围接入层）三层重构与 `FeatureRegistry` 自动装配引擎，新增 `npm run new:feature` 脚手架。
- 完成全站安全与 Bug 审查修复（DOM XSS、路径穿越、`limit=-1` 绕过分页、SSE 并发竞态、`CORE->UPPER` 归零、依赖漏洞清零 `0 vulnerabilities`）。
- 完成全站手机端适配与第二轮工作台/后台表格卡片化打磨。

## v8.38.1 (2026-12-09)

**修复：在线表格、在线文档与 AI 对话分享无法按原始格式显示的问题**

- **在线表格分享格式还原**（`server/utils/sheet-html-renderer.js`、`views/share/share-spreadsheet.ejs`）：在 `<colgroup>` 首位补齐行号列并与可见列宽汇总输出表格总宽，消除列宽左移错位；扩展 `safeFont` 支持中文字体加引号输出与四层样式继承（`defaultStyle → columnData → rowData → cell`）；新增 `renderRichTextHtml` 解析 Univer `dataStream + textRuns` 还原段内颜色/字形/上下标；修正 `tb` 换行策略枚举（`3` 自动换行、`2` 超出裁切）；补全点线/虚线/双线/粗线边框映射、合并格隐藏行列扣减及边界边框继承、`showGridlines === 0` 隐藏网格线样式 `sh-no-grid` 与 Excel 日期/时间序列号格式化
- **在线文档原始版式分享还原**（`server/utils/doc-renderer.js`、`server/utils/doc-html-renderer.js`、`server/routes/share.js`、`views/share/share-document.ejs`）：修复段落 `\r` 与 `\r\n` 动态步进消除第 2 段起丢字/错位；`colorHex` 与 `normalizeTextStyle` 兼容原生 `{ rgb }`、字符串字体、背景 `ts.bg`、上下标与 `{ s: 0 }` 关闭态，补全 `horizontalAlign` / 间距 / 缩进与 `para.bullet` 列表解析并合并连续有序/无序列表；`/share/:token/page-view` 默认返回 `mode: 'layout'` 还原原纸张尺寸/页边距/分栏/页眉页脚与分页，并支持在页内切换阅读视图与自适应宽度缩放
- **AI 对话分享富文本与媒体展示**（`server/routes/share.js`、`views/share/share-chat.ejs`）：过滤 `is_active = 0` 的旧重试消息，查询 `reasoning`/`is_image`/`image_url`/`model`；服务端采用 `marked` + `sanitize-html` 渲染标题/列表/引用/表格/代码块（带语言标签与一键复制按钮），抽取 `<think>` 与 `reasoning` 至折叠思考块，并新增受控公开图片端点 `GET /share/:token/chat-image/:msgId` 修复生成图分享裂图
- **验证**：`node --test --test-force-exit tests/share-format.test.js`（3/3 通过）、`node --test --test-force-exit tests/permissions-and-dedup.test.js`（6/6 通过）、3 个修改分享 EJS 模板 `ejs.compile()` 校验通过与 `npm run lint`（0 error）全部通过

## v8.38.0 (2026-12-09)

**增强与优化：全站 RBAC 权限一致性改造 ｜ 未登录仅开放主页/文章直查 ｜ 管理员晋升最小默认权限 ｜ 社区及子功能预览与直链严格隔离 ｜ 权限列表与申请通道优化 ｜ 全链路数据库去重**

- **未登录公开集收口与管理员晋升最小默认权限**：`server/middlewares/auth.js` 定义 `GUEST_PUBLIC_PERMS`（仅包含 `homepage.access`、`articles.access`、`articles.detail.access`）；`db-helpers.js`、`db-seed.js`、`admin/users.js`、`api/admin.js` 将新用户默认权限收口为主页与文章基础访问，将用户创建/晋升为管理员的默认权限收口为仅授予 `permissions.approve`（权限审批权）与公开基础访问（`users.manage`、`site_stats.view` 等其他权限需自行申请）
- **权限名与前后台实际鉴权全局对齐**：`auth.js` 补全跨前缀模块映射（`images` → `image-share`）与过期权限过滤；修复 `views/admin/dashboard.ejs` 的 `image_share.manage` 拼写错误；统一前后台侧边栏/导航及全部后台路由（`admin/{index,permissions,users,novels,articles,comments,attachments,image-share,backup,settings}.js`）至种子表细粒度权限键
- **社区、子功能预览与静态上传直链严格隔离**：`routes/frontend.js`、`views/frontend/{community,user-profile}.ejs` 按用户权限动态拼接社区聚合分支并修复图片可见性越权；`routes/community.js`、`routes/image-share.js`、`middlewares/api-auth.js` 及 `routes/api/{articles,novels,images,community}.js` 补齐细粒度鉴权与动态 60 秒防重；`middlewares/upload-protect.js` 拦截 `/uploads/dynamics/*`、`/uploads/canvas/*`、`/uploads/images/*` 越权直链并支持权限变更后 `clearUploadDecisionCache` 即时失效缓存
- **权限列表与申请/审批通道优化**：`routes/permission-applications.js`、`views/frontend/{no-permission,permission-apply}.ejs`、`views/admin/permissions.ejs` 新增无权限页携带 `permKey` 一键直达定位、搜索/分类/风险/状态筛选、父权限覆盖提示、批量申请（`POST /permissions/apply/batch`）与后台批量授权/收回
- **全链路数据库去重与防重唯一索引**：新增 `server/services/db-dedup.js` 覆盖 20 张关联/配置/内容表的只读重复扫描、单事务外键安全重绑定清理（兼容 `better-sqlite3` 与 `sql.js` 双引擎）与防重索引补建；`db-indexes.js` 与 `api/messages.js` 补齐防重唯一索引与会话对称规范化；`admin/maintenance.js` 与 `views/admin/maintenance.ejs` 上线后台「数据库扫描与去重」面板（默认清理前自动备份）
- **验证**：`node --test --test-force-exit tests/permissions-and-dedup.test.js`（6/6 通过，覆盖原生 `better-sqlite3` 与 `sql.js` WASM 双引擎）、9 个修改 EJS 模板 `ejs.compile()` 通过、69 条种子权限审计对齐及 `npm run lint`（0 error）全部通过

## v8.37.1 (2026-12-09)

**优化：公安联网备案图标替换为官方警徽图片并适配全站页脚与后台预览**

- 新增官方公安备案警徽图片 `public/assets/images/beian-police.png`
- 更新全站统一备案局部模板 `views/partials/beian-footer.ejs`、后台基础设置页脚实时预览 `views/admin/settings-basic.ejs` 及 `public/css/smooth-controls.css`（16×16 等比展示与对齐），兼容 CDN 地址分发
- **验证**：`views/partials/beian-footer.ejs` 与 `views/admin/settings-basic.ejs` `ejs.compile()` 编译校验通过

## v8.37.0 (2026-12-09)

**增强与优化：限流无感图形验证码放行 ｜ 5 类多元化安全验证与多层风控 ｜ 合规 ICP/公安备案与自动跳转 ｜ 全站控件丝滑优化 ｜ 移除 2G2核 优化词条**

- **限流无感图形验证码放行**：改造 `server/middlewares/rate-limiter.js`、新增 `server/routes/security-challenge.js` 与 `views/security/rate-limit-challenge.ejs`，全站/登录/API/异常登录与权限申请触发限流时不再直接拒绝报错，页面导航渲染全屏安全验证页（通过后自动跳转回原页面），AJAX/Fetch/XHR 返回 `429 + X-RateLimit-Challenge: 1`，前端 `public/js/security-challenge.js` 合并并发队列仅弹 1 个验证弹窗，通过后签发 HMAC-SHA256 `rl_pass` 通行证并自动重放原请求（主站 `server/app.js` 与 AI 微服务 `server/ai-service.js` 互通）
- **多元化图形验证码与多层安全验证**：升级 `server/config/captcha.js` 与 `public/js/captcha-widget.js`，提供 5 种纯服务端 SVG 验证码（扭曲字符、滑块拼图缺口、文字顺序点选、矢量角度旋转、路径算术/图形计数）并支持自由切换；新增 `server/services/captcha-challenge.js` 集成客户端指纹绑定、单次消费即焚、3 次试错销毁、人机行为轨迹分析、高风险自适应轻量 SHA-256 PoW（含非 HTTPS 纯 JS 兜底）、登录/注册/找回密码隐形蜜罐与提交耗时防刷，并真正落实后台 `comment_captcha_enabled` 评论验证码校验
- **后台页面设置优化 & 合规备案自动跳转**：新增 `server/utils/beian.js` 与全局局部模板 `views/partials/beian-footer.ejs`，对齐工信部 ICP 备案与公安联网备案规范，支持 31 省简称校验、14 位公安备案编码自动提取并生成 `https://beian.mps.gov.cn/#/query/webSearch?code=...` 官方点击跳转链接及警徽 SVG 图标；重构 `views/admin/settings-basic.ejs`（含快捷拼装器、实时合规徽标、页脚预览与安全验证配置）、修复 `server/routes/admin/settings.js` 保存总设置时清空 `police_beian` 的缺陷，并统一接入前台/认证/维护页/小说阅读与图片分享页脚
- **全站控件丝滑与渲染性能优化**：更新 `public/css/variables.css` 根治 `transition: all`，新增 `public/css/smooth-controls.css` 补齐 `touch-action: manipulation`、GPU 弹层/下拉进出场动画、弹性开关与长列表 `content-visibility` 隔离；移除 `anime-theme.css` 每帧重绘动画与 `layout.ejs` 的 `background-attachment: fixed`，收敛 `ai-prompts.css` / `ai-chat.css` 重复模糊开销，并将 `main.js` 滚动与 `music-player.js` 悬浮球拖拽优化为 `requestAnimationFrame` + `translate3d` 合帧
- **移除「2G2核服务器」优化词条**：清理非历史日志区域 10 个文件共 12 处 2G2核 / 2GB 小内存机优化词条
- **验证**：25 个 JS 文件 `node --check`、20 个 EJS 模板 `ejs.compile()`、`npm run lint`（0 error）、全仓 2G2核 词条扫描（0 残留）及自动化脚本 `verify_all.js`（5 类验证码、行为/PoW/指纹/蜜罐/`rl_pass`、备案解析、实启 `app.js` 限流挑战与验证通过 200 放行）全部通过

## v8.36.3 (2026-12-02)

**修复与增强：AI 独立域名分享链接 404 修复 ｜ AI 创作画布新增图片分享链接与广场分享**

- **修复 AI 独立域名创建分享链接 404**：将 `'/share'` 加入 `server/app.js` 的 `AI_HOST_ALLOWED_PREFIXES` 白名单，修复在 AI 独立域名下调用 `/share/api/create` 被拦截返回 `404 页面不存在` 的问题；同时在 `server/ai-service.js` 放行 `/share` 与 `/share/*` 公开访问并挂载 `shareRoutes`
- **画布后端分享接口**：`server/routes/ai-canvas.js` 引导配置补齐 `canShare` / `canShareLink` 权限标记，`/api/history` 返回 `shared` 状态；新增 `POST /ai-canvas/api/share-link` 与 `POST /ai-canvas/api/share`（均挂载 `doubleSubmitCookie` 与细粒度权限校验），通过 `resolveCanvasImageRecord` 兼容 `record_id`、`/uploads/ai-images/*` 与 `/uploads/canvas/*`（带路径边界校验）
- **画布前端全入口分享**：`public/js/ai-canvas-boot.js` 与 `public/js/ai-image-canvas.js` 新增分享链接弹窗（支持复制、新窗口预览与一键分享到图片广场），在生成历史卡片、画布图片节点操作栏、节点「⋯」菜单及查看大图灯箱底部统一补齐分享链接与分享到广场入口，本地 `blob:` / `data:image/` 节点自动先上传再分享
- **验证**：5 个修改 JS 文件 `node --check` 与 `npm run lint`（0 error）通过；浏览器端到端实测 `/ai-image` 分享链接、`/ai-canvas` 生成历史/上传参考图节点/灯箱分享链接与广场分享，以及 `/share/<token>` 详情页和图片访问均返回 HTTP 200 且无控制台错误

## v8.36.2 (2026-12-02)

**安全与稳定性修复：XSS/CSRF/SSRF/越权全面收口 ｜ 运行日志防穿越与 OOM ｜ 备份恢复完整性 ｜ AI 配额并发占位**

- **存储型 XSS 与字段校验**：后台 AI 配额面板 `loadQuota()` 对用户名/角色/错误信息转义（`escapeHtml`）；个人中心、`image-share`、API v1 注册/改资料接入 `isUnsafeUserText()` 与 30 字符上限；OAuth 登录补齐昵称清洗（`sanitizeOAuthNickname`）、头像 URL 校验（`normalizeAvatarUrl`）与 `source` 白名单（`frontend` / `image-share`）
- **路径穿越与日志防 OOM**：运行日志接口 `/admin/server-logs/api/runtime` 校验文件名正则与 `LOG_DIR + path.sep` 边界，修复 `tail` 误传文件名参数，单次最多读取文件尾部 2MB；统一为多处文件删除/下载接口补加 `+ path.sep` 边界并修复前台附件下载 `require('../config/app-root')` 路径错误
- **前后端 CSRF 防护补齐**：前台个人中心与权限申请页补齐 `_csrf` 隐藏域与 `X-CSRF-Token` 请求头；`account`、`two-factor`、`permission-applications`、`ai-image`、`ai-canvas`、`frontend`、`auth` 写路由挂载 `doubleSubmitCookie` 及 `crypto.timingSafeEqual` 比对
- **越权、SSRF 与 2FA 加固**：补齐前台文章新建/保存/导入与小说章节阅读权限校验、附件上传状态/取消归属校验及空 `keep_ids` SQL 修复；扩展 `safe-fetch` 对十六进制 IPv4-mapped/IPv4-compatible/NAT64 IPv6 探测，新增 AI 端点云元数据/链路本地拦截（`validateProviderEndpoint`），PDF 打印页转义 `</style` 并收紧 `img-src data: blob:;` CSP；API v1 2FA 挑战连续输错 5 次自动销毁并返回 429
- **备份恢复完整性与防 OOM**：修复后台手动创建备份未复制 `database.sqlite` 的缺陷；备份前执行 WAL checkpoint、恢复前写活动日志并在关库后清理 `-wal`/`-shm` 伴随文件，定时备份移除 `.env` 且转义通知邮件 HTML；ZIP 下载改为临时文件流式传输释放堆内存；`SqliteSessionStore` 在数据库实例切换后自动重置缓存语句
- **功能、上传与并发配额**：管理员重置密码改为生成 12 位强随机临时密码并一次性返回 `tempPassword`；`file-validator` 移除 `image/svg+xml` 免校验并补充落盘文件魔数校验（头像/社区动态）；修复 API v1 设置缓存键 `settings:all`、`config.json` 判存、注册默认权限/落盘及音乐管理 `logActivity` 签名；AI 聊天配额新增在途并发占位（`acquireQuotaSlot`）
- **验证**：30 个修改 JS 文件 `node --check` 全部通过；3 个修改 EJS 模板编译通过；ESLint 0 error（1200 个既有 warnings）；`safe-fetch`、`file-validator`、`session-store`、`provider`、`quota`、`doc-pdf` 定向断言及 21 个修改路由加载全部通过

## v8.36.1 (2026-12-01)

**修复：RBAC/IDOR 越权收口 ｜ 图片访问统一可见性与发布状态校验 ｜ 前端通用基础层优化**

- **用户管理层级越权**（App `server/routes/api/admin.js`）：用户列表按下级子树 `getVisibleUserIds` 行级过滤，对齐 Web 端 `/admin/users`；改资料/删除用户在 `canOperateUser` 之外再做下级树范围校验，越权拦截并写 deny 审计
- **私信已读 IDOR**（`server/routes/private-message.js`）：标记已读前先校验会话成员，与详情/发送接口口径一致
- **图片评论越权**（`server/routes/api/images.js`）：评论列表/发表前复用图片可见性校验，拦截受限/不存在图片的评论读写；评论免审由 `role==='admin'` 改为细粒度权限 `image-share.comments.manage`
- **图片访问统一收口**：抽出 `ensureImageAccessible`，详情、评论列表、评论发表、收藏、点赞五个接口共用同一套策略——不存在 404；非已发布仅上传者本人或持审核权限者可见，其余 403；已发布再按公开/本人/指定用户授权列表判断；收藏/点赞要求已发布且当前可见
- **角色直通收口**：AI 提示词选择与分享入口、内容标签/版本历史、表格全局管理、后台提示词查看/管理、设置收敛、前台删评论/导入文档/发布动态等旧式 `role==='admin'` 直通，统一改为 super_admin 全权 + `getUserPermKeys/hasPermKey` 有效权限匹配（自动过滤过期权限），复用精确/通配/manage/`.all` 层级匹配
- **前端通用基础层**：补表面层级/细线边框/焦点环/触控高度/节距/字号字距/控件内边距 token（亮暗两套）；全局 `:focus-visible` 焦点轮廓与 `prefers-reduced-motion` 兜底；修复移动端菜单初始化 ID；主题色 meta 与站点主色对齐；去重脚本与助手函数；轮询接入 `visibilitychange`；表单判空；放开视口缩放；硬编码色值收口变量
- **验证**：本地依赖安装加载通过；服务引导与 `/health` 健康检查通过；匿名态 9 个受保护 API 无 Token 返回 401、受保护 Web 页 302 到向导；不存在图片对象 404；相关路由 `node --check` 通过。待补：已登录双账号对象级越权对照（图片可见性/私信成员/用户层级）尚未在本地空库动态验证；依赖漏洞扫描受镜像端点限制未执行

## v8.32.2 (2026-11-26)

**修复：后台保存小说/上传章节 403 ｜ 小说阅读页章节标题重复与导航错乱 ｜ MomoAPI Gemini 生图 500**

- **403 根因**：`/admin` 路由级 CSRF（双提交 Cookie）在 multer 之前执行，multipart 原生表单的 `_csrf` 隐藏域此时还不在 `req.body`，浏览器表单也不会携带 `X-CSRF-Token` 头，「保存小说」「上传章节」因此恒返回 403；走 fetch 的上传因后台全局拦截器自动补头而未暴露
- **CSRF 修复**：`admin/index.js` 对 4 个小说 multipart 路径放行路由级校验；`admin/novels.js` 新增 `csrfAfterUpload()`，在 multer 解析完成后补做 `doubleSubmitCookie`，覆盖保存小说、单章上传、批量上传、重新上传四个入口
- **章节文件路径**：`admin/novels.js` 中 7 处 `__dirname` 由 `../../public` 修正为 `../../../public`，指向项目真实的 `public/uploads/novels`（原路径指向不存在的 `server/public`），章节文件的读取与删除恢复正常
- **小说阅读页**：新增 `chapterLabel()`，标题已含「第 X 章 / Chapter N」时不再重复拼接编号（修复「第 2 章 · 第二章 练气六层」）；独立阅读页头部改用全站 `.nav-container/.nav-main/.user-menu` 导航结构，修复顶部大片空白与导航竖排
- **MomoAPI Gemini**：nano-banana / gemini-*-image 模型改走 `/v1/chat/completions`（New API 的 `/v1/images/generations` 转换器只支持 Imagen，会报 500 "only imagen models are supported"）；支持 dataURL 响应解析、图生图 `image_url` 参考图、比例/画质提示词与 180s 超时；遇到 Imagen-only 错误自动优先切换 Gemini 对话通道
- **验证**：CSRF 本地复现矩阵（修复前 multipart + `_csrf` 403；修复后 200，无令牌/错误令牌 403，其他写路由行为不变）；MomoAPI mock 6/6 + 真实请求通过；阅读页渲染与桌面/移动截图正常；`node --check` 与 ESLint 0 error

## v8.32.1 (2026-11-26)

**修复：Node 24 安全下载 DNS 回调签名错误导致生图结果下载失败（`Invalid IP address: undefined`）**

- 根因：`server/utils/safe-fetch.js` 的自定义 `lookup` 始终按旧签名回调单地址；Node 20.13+/24 的 `autoSelectFamily` 会传 `all: true`，期望回调 `[{ address, family }]`，地址字符串被当成数组解析后抛出 `ERR_INVALID_IP_ADDRESS: Invalid IP address: undefined`
- 影响：豆包、MomoAPI、Seedance 等返回结果 URL 的生图任务在生成成功后下载结果时失败；带代理的本地环境因跳过自定义 lookup 而不易复现
- 修复：`safeLookup` 同时兼容 `all: true` 与单地址回调；过滤内网/保留地址后保留公网地址族；IP 直写字面量增加请求前拦截，避免 Node 跳过 lookup 绕过 SSRF 校验
- 验证：关闭环境代理后复现原异常；修复后公网抓取、`downloadImageSafely` 与 `resolveImageItem(url)` 正常，`127.0.0.1`、`[::1]`、`localhost` 均被拦截；ESLint 0 error


## v8.32.0 (2026-11-26)

**文章支持导入更多文件格式，并可复用已有在线文档内容 ｜ 修复：20 家生图服务商接口路径与协议问题**

- 编辑器新增「导入内容」工具条：
  - **导入文件**：`.md / .markdown / .txt / .log / .html / .htm / .docx / .xlsx / .xls / .csv / .json`，最大 20MB；服务端解析后自动净化并追加到正文，文件名自动填标题
  - **从在线文档导入**：弹窗列出当前用户创建的「文档」类型在线文档（`/office`），一键把正文转成文章 HTML（标题、段落、加粗、列表、表格、图片）
- 新增工具 `server/utils/article-import.js`：
  - Markdown 用 marked 渲染；纯文本自动识别 UTF-8/GBK 并按空行分段；HTML 白名单净化；DOCX 用 mammoth；表格用 xlsx（CSV 先按文本解码避免中文乱码）；JSON 格式化进代码块
  - 在线文档走 `doc-renderer.buildDocumentIR` 转 IR 再拼 HTML，避免直接依赖 Univer 前端
- 新增接口（均需登录）：
  - `POST /articles/import/file`（multipart，字段 file）
  - `GET /articles/import/documents`（本人文档列表）
  - `POST /articles/import/document`（`{id}`；非本人需管理员）
- 安全：导入内容统一过 `sanitize` 白名单；在线文档做归属校验；不支持格式给明确中文提示
- 验证：离线转换 11/11 PASS；隔离实例端到端——页面渲染导入条、MD 导入、XLSX 导入（中文正常）、文档列表、在线文档导入（含表格）、未登录 302 全部通过；`node --check` 通过；ESLint 0 error

**AI 生图：20 家服务商路径拼接与协议修复**

- 统一 Base URL 规范化与端点拼接：完整接口地址、尾斜杠、完整 `apiPath` 不再重复拼出 `/images/generations/images/generations` 等错误路径
- OpenAI：GPT Image 与 DALL·E 参数分流，GPT Image 不再发送 `response_format` 或 DALL·E 专属 `quality`；通用 OpenAI 兼容适配器的图生图改用 `/images/edits`
- 通义万相：图生图改为官方 `image2image/image-synthesis`、`wanx2.1-imageedit`、Data URL 参考图与异步任务轮询
- RunningHub：辅助接口修正到站点根路径，`retainSeconds` 修复为合法值 10，移除未定义的 `randomSeed`
- 稳定性：异步适配器失败保留 `task_id` 与请求 ID，轮询失败禁止换模型重复提交；结果图统一安全下载且不携带 API Key
- 验证：审查全部 20 个适配器，15 组无付费 mock 回归、`node --check`、ESLint 与 diff 检查通过


## v8.31.6 (2026-11-25)

**修复：Seedance 2K 固定比例尺寸协议，真实生成验证通过**

- 根因：请求同时发送 `metadata.resolution` 与 `width/height`；Seedance 会优先使用 `resolution` 并忽略宽高，既无法保证固定比例，也可能触发上游网关异常
- 修复：固定比例仅发送精确宽高，`auto` 比例才发送画质档位；2K 图生图 `auto` 保持模型自适应；所有请求携带明确 `User-Agent`
- 防重复计费：已提交任务的失败保留 task_id 与原始 `fail_reason`，不再按尺寸错误自动重提；`Invalid IP address: undefined` 增加上游网关排查提示
- 验证：Seedance 模拟回归 136 项、MomoAPI 61 项、HTTP 集成 8 项、安全下载 10 项全部通过；真实 Seedance 任务 `task_5jAgP4Ca6R63d8bM6yOdv5nDyNdeoV1W` 返回 SUCCESS，实际 PNG 为 2048×1152，最终实扣 ¥0.1157

## v8.31.5 (2026-11-25)

**回退 gpt-image 模型名改写：直接使用 Key 的 /v1/models 原始模型名**

- 现象：把 `gpt-image-2` 改写成 `gpt-image-2-ratio_4k` 后，网关报 `only imagen models are supported`（模型不存在，回落到同步端点只列 imagen）
- 根因：Momo 网关只认 Key 的 `/v1/models` 里返回的 id，`-2k/-4k/ratio_*` 只是插件目录里的选择值，不是 API 模型名；擅自改名会被判不支持
- 修复：`resolveApiModel` 改为原样返回用户选择的模型名，画质完全由 `size` + `quality` 控制（与插件实际 apiModel 行为一致）
- 验证：模型映射 6/6 PASS——gpt-image-2 的 1K/2K/4K、图生图、banana、seedream 均保持原始模型名；Seedream JSON 7/7、Momo 协议 5/5 回归通过；ESLint 0 error

## v8.31.4 (2026-11-25)

**Momo「扣款但没图」：任务创建后不再重复提交同步接口，失败信息带 task_id**

- 现象：Momo 控制台出现扣款记录，但站点没拿到图
- 根因：异步任务提交后如果轮询返回失败/空结果，旧逻辑会**再发一次同步请求**——同一张图可能被提交两次（多扣一次），而且已经创建成功的异步任务被直接丢弃
- 修复：对齐插件行为——**任务一旦创建（拿到 task_id）就只轮询、不再回退同步**；只有提交阶段失败（404/405/不支持/未返回任务）才回退同步
- 失败信息现在带 `task_id`（如 `MomoAPI 异步任务失败：empty task data（task_id: task_xxx）`），生成记录里可直接拿去和 Momo 控制台/客服核对退款
- 验证：mock 网关 5/5 PASS——异步任务失败时错误含 task_id、**不再触发第二次同步提交**、4K 模型映射保持；模型映射 7/7 回归通过；ESLint 0 error

## v8.31.3 (2026-11-25)

**Momo 失败信息保留两段原因（异步退款 / 同步拒绝），便于区分网关限制与代码问题**

- 现象：`seedream-5.5 2048x1152` 报 `Invalid IP address: undefined`，而同时段 gpt 记录报 `only imagen models are supported`——两者其实分别是「异步任务空结果退款后回退同步」与「同步端点模型白名单限制」
- 修复：`submitWithAsyncFallback` 在同步接口也失败时，把异步阶段的失败原因拼进最终错误（`（异步阶段：…）`），生成记录里能同时看到两段
- 说明：Momo 侧当前对非 imagen 模型的限制/异步通道故障，属于服务商状态，客户端无法绕过；换 Key/分组或改用其他服务商即可
- 验证：Momo 协议 8/8 回归通过；`node --check` 通过；ESLint 0 error

## v8.31.2 (2026-11-25)

**修复 Momo gpt-image 全部失败：按插件目录的「画质即模型」规则映射 model id**

- 根因：Momo 的 gpt-image-2 按画质拆成**不同模型**（插件静态目录）：
  `gpt-image-2-ratio_1k` / `gpt-image-2-ratio_2k` / `gpt-image-2-ratio_4k`。
  我们一直发基础名 `gpt-image-2` + 4K 尺寸，上游拿不到可用通道 → 异步任务空结果、Momo 自动退款（`empty task data`）
- 修复：Momo 适配器新增 `resolveApiModel()`，按请求尺寸（长边 1K/2K/4K）自动换 model id：
  - `gpt-image-2` → 1K 保持基础名（已验证可用），2K/4K 换 `gpt-image-2-ratio_2k` / `gpt-image-2-ratio_4k`（已是 ratio 后缀的按尺寸重算）
  - `[官流]gpt-image-2`、`gpt-image-2.5/2.6-*` 保持原 model
  - gemini / nano-banana 的 `-2k/-4k` 选择值会还原成基名（插件 apiModel 规则）
  - seedream 保持原 model，继续走 generations JSON
- 验证：mock 网关 6/6 PASS——4K gpt-image-2 → `gpt-image-2-ratio_4k`（t2i 与 i2i 都是）、2K → `ratio_2k`、banana 4K → 基名、banana 后缀选择值 → 基名、seedream 不变；Seedream 7/7 回归通过；ESLint 0 error

## v8.31.1 (2026-11-25)

**修复 Momo Seedream「异步任务 empty task data 退款」：按插件改用 generations JSON + image dataURL**

- 现象：Momo 控制台 `seedream-5.5` 异步任务提交 3 秒后即「异步任务退款」，失败原因 `empty task data`，站点拿不到图
- 根因：Seedream 在 Momo 上不是 multipart `/v1/images/edits`，而是 **`/v1/images/generations`（JSON）**，参考图以 **dataURL 字符串**放在 `image` 字段（插件 `buildMomoSeedreamRequest` 同款）。适配器之前对所有模型都用 edits multipart，Seedream 的上游解析不到图，任务结果为空
- 修复：Momo 适配器新增 Seedream 专用请求体
  `{ model, prompt, n:1, response_format:'url', output_format:'png', background:'auto', size, image: dataURL|dataURL[] }`
  走 `/v1/images/generations?async=true`，失败/空结果仍自动回退同步接口；gpt-image 系列保持 multipart edits
- 验证：mock 网关 7/7 PASS——Seedream 图生图走 generations JSON、模型名保留、`response_format=url`、`output_format=png`、`image` 为 dataURL、无 multipart 字段、任务轮询出图；模型切换 4/4、Momo 协议 8/8 回归通过；ESLint 0 error

## v8.31.0 (2026-11-25)

**后台 AI 生图服务商支持批量启用/停用**

- 服务商网格上方新增批量操作条：**全选 / 已选 N 个 / 批量启用 / 批量停用**；每张站点卡片头部新增勾选框（全选支持半选态）
- 后端新增 `POST /admin/ai-image/providers/batch-enabled`：接收 `provider_keys[]` + `enabled`，一次更新多个站点，返回更新数量并写操作日志（批量启用/停用站点）
- 批量执行后即时同步各卡片的「启用」勾选与顶部「已启用」统计，无需整页刷新；未勾选时给出提示
- 验证：隔离实例 8/8 PASS——批量条与勾选框渲染、CSRF 校验通过、批量停用 2 个站点、批量启用 2 个站点、空选择 400；`node --check` 通过；ESLint 0 error

## v8.30.4 (2026-11-25)

**修复后台「AI 聊天管理」把整段 JS 当文本显示（脚本被注释里的 </scr+ipt> 截断）**

- 根因：`views/admin/ai-chat.ejs` 内联 script 的注释里写了字面量 `</script>`，HTML 解析器不理会 JS 注释，到此就结束脚本，后面的 `截断） var adminProviders = [...]` 全部作为页面文本输出
- 修复：改写注释措辞，不再出现脚本闭合标签；并全量扫描 `views/**/*.ejs` 确认没有同类问题（其余都是正常的 `<script src=...></script>`）
- 验证：隔离实例渲染 `/admin/ai-chat`，`var adminProviders = [...]` 回到脚本内、页面无原始 JS 文本泄漏

## v8.30.3 (2026-11-25)

**修复「改过默认模型又被改回 gpt-image-2」：同步模型时保留后台设置的默认模型**

- 根因：Momo 适配器的 `selectDefaultModel` 在每次「保存 Key / 验证连接 / 同步模型」时都会重新挑默认模型，且**优先 Imagen、其次 gpt-image-2**，完全忽略后台已配置的 `default_model` → 用户改成 seedream 后一保存就被改回 gpt-image-2，画布/基础页自然又用 gpt
- 修复：
  1. `selectDefaultModel` 改为**优先保留 currentModel**（只要它仍在模型列表里），Imagen/gpt 排序只作为没有配置时的兜底
  2. 基础生图页 `renderModels` 保留用户当前已选模型（仍在校验列表内时不再重置为默认模型）
  3. 画布 `renderModels` 原本已保留上一次选择，行为一致
- 验证：`selectDefaultModel([seedream-5.5, gpt-image-2], 'seedream-5.5') → seedream-5.5`；`'gpt-image-2' → gpt-image-2`；空/失效值才回退 gpt-image-2；ESLint 0 error

## v8.30.2 (2026-11-25)

**Momo 异步任务被退款（任务失败/空结果）时自动改走同步接口**

- 现象：Momo 控制台出现「消费 → 同秒退款 / 异步任务退款」的记录，异步任务在服务端直接失败，客户端拿不到图
- 处理：`submitWithAsyncFallback` 不再只在 404/405/empty task data 时回退——异步任务返回 `PROVIDER_FAILED / EMPTY_RESPONSE / BAD_RESPONSE`（含退款场景）也会**改发同步接口再试一次**；同步仍失败才向上抛错，并继续走「4K→2K→1K」尺寸降级
- 验证：mock 网关 5/5 + 模型切换 4/4 全部通过；ESLint 0 error

## v8.30.1 (2026-11-25)

**修复「切换模型后仍然用 gpt-image-2」：去掉跨请求的模型偏好记忆，尊重显式选择**

- 根因：
  1. Momo 适配器有跨请求的「模型偏好记忆」——某次 seedream 失败自动换到 gpt-image-2 后，会把 gpt 记住 10 分钟，之后即使再选 seedream 也继续打 gpt
  2. `resolveProviderModel` 对不在模型列表里的显式选择会静默回退到 `default_model`（gpt-image-2）
- 修复：
  1. 删除模型偏好记忆（`preferredModel / rememberPreferredModel / modelPreferences`），**每次请求都以用户选中的模型为第一次尝试**；换模型只发生在「本次请求内部」的重试
  2. `resolveProviderModel` 改为尊重用户显式选择的模型：不在列表里也不再静默替换，只打一条警告并照常提交（列表过期/自定义模型场景）
- 验证：mock 网关 4/4 PASS——首次 seedream 503 会自动换 gpt 成功；**第二次请求 seedream 时确实重新打 seedream**；Momo 协议 8/8 保持；ESLint 0 error

## v8.30.0 (2026-11-25)

**RunningHub 工作流自动获取并复用（对齐 TTAI 插件）**

- 新增 `server/services/image-gen/runninghub-workflow.js`，把插件里两个「自动获取」逻辑搬过来：
  1. **appId → workflowId**：只填应用 ID 时，依次尝试 `GET /api/webapp/apiCallDemo?apiKey&webappId|webAppId|appId` 与 `POST /api/webapp/apiCallDemo`，递归扫描响应任意层级里的 `workflowId/workflowids`（6 位以上数字，兼容 JSON 塞在字符串字段里的情况）
  2. **workflowId → 工作流 JSON**：`POST /api/openapi/getJsonApiFormat`（兼容 `/openapi/getJsonApiFormat` 与 `workflow_id` 参数写法）拉取 API 格式图结构
  3. **自动识别 prompt 节点**：优先 `CLIPTextEncode/TextEncode/Prompt` 且 `inputs.text` 的节点，其次任意带 `inputs.text/prompt` 的节点
- `runninghub` 适配器集成：`api_path` 可写 `/run/workflow/<appId>`（自动反查真实 workflowId）；`模型` 字段可留空由工作流 JSON 自动识别，仍支持手填 `6:text` 覆盖；解析结果缓存 10 分钟
- **验证**：mock RunningHub 4/4 PASS——appId 反查成功并提交到 workflowId、拉取 getJsonApiFormat、自动识别 node 6/text 且 nodeInfoList 带 prompt、提交体正确
- 说明：插件本地 ComfyUI 工作流存于 localStorage `nb_comfyui_workflow`（映射文件路径），本机未配置；本站 ComfyUI 适配器读取工作流文件，如需从插件目录批量导入，可再补一个扫描脚本

## v8.29.2 (2026-11-25)

**修复 Momo 异步任务返回 empty task data 时直接失败：轮询路径 + 同步回退**

- 现象：Momo 控制台显示 `gpt-image-2` 异步任务已计费后退款，失败原因 `empty task data`（任务 ID `task_4Z1YkY...`），站点侧拿不到图
- 反混淆核对：插件轮询的是 `GET /v1/images/{generations|edits}/{taskId}`（不是 `/v1/images/tasks/{id}`），且 `isMomoAsyncUnsupportedError` 明确把 **empty task data / 404 / 405** 视为「异步不可用」，随即回退**同步接口**重发
- 修复：
  1. 轮询路径改为优先 `/v1/images/{generations|edits}/{id}`，`/v1/images/tasks` 仅作最后候选
  2. 异步提交与轮询统一走 `submitWithAsyncFallback()`：遇到 empty task data / 404 / 405 / 无图完成，自动改发同步接口（`/v1/images/generations`、`/v1/images/edits`）再解析
  3. 图生图 multipart 去掉 `n` 字段（与插件字段完全一致：model/prompt/size/quality/image）
- 验证：mock 网关 5/5 PASS——异步文生图轮询 `/v1/images/generations/{id}` 出图、异步图生图返回 empty task data 后自动回退 `edits` 同步并出图、quality 透传、4K 尺寸保持

## v8.29.1 (2026-11-25)

**按插件协议对齐其余模型 API：WaveSpeed 改用画质关键词 + 比例，画质/比例全平台透传**

- **WaveSpeed**：按插件 `buildOfficialCloudImageRequest` 重写请求体——`{ prompt, resolution:'1k|1.5k|2k', aspect_ratio, output_format:'png', background:'auto', images:[dataURL] }`，不再发像素 `size`；参考图以 data URL 数组传入（插件同款）；服务商上限从 4K 收紧到 2K（官方只有 1K/1.5K/2K 三档）
- **统一画质/比例**：`sizes.js` 新增 `qualityKeyword()` 与 `aspectRatioOf()`，生图主流程把 `quality`/`aspectRatio` 透传给所有适配器（WaveSpeed/MiniMax/Seedream/Momo 都能按各自协议取用）
- **已核对无需改动的平台**（与插件行为一致）：Seedance/新贞贞（metadata：resolution + width/height）、豆包（OpenAI 兼容 size）、MiniMax（aspect_ratio + response_format）、硅基流动/智谱/通义/文心/混元/阶跃/AIHubMix/GrsAI/T8Star（标准 OpenAI 兼容）、RunningHub（workflowId 工作流已实现）
- **未实现的平台**（插件有、本站没有对应入口）：即梦 Jimeng（依赖启动器桥）、柏拉图 Plato、BizyAir、Midjourney 任务流
- **验证**：WaveSpeed mock 5/5 PASS——请求体含 `resolution=2k`、`aspect_ratio=16:9`、无像素 size、images 为 data URL；Momo 协议 8/8 PASS 保持；`node --check` 通过；ESLint 0 error

## v8.29.0 (2026-11-25)

**按 TTAI 插件反混淆结果重写 MomoAPI 调用协议：异步任务 + 质量档位 + 逐模型分辨率表**

- **反混淆**：用 webcrack 还原插件 26MB 主包（→3.4MB 可读），拿到 Momo 的真实协议
  - 站点获取：`MOMO_BASE_URL_MAP = { main: api.momoapi.icu, backup1: api1.momoapi.icu, backup2: api2.momoapi.icu }`，按主站→备用1→备用2 自动探测
  - 调用方式：文生图 `POST /v1/images/generations?async=true`（JSON），图生图 `POST /v1/images/edits?async=true`（multipart），字段 `model / prompt / n / size / quality`（部分模型加 `background`）
  - 工作流（异步队列）：提交拿 `task_id` → 轮询 `GET /v1/images/tasks/{id}`，网关不支持 async 时回退同步接口
  - 分辨率：`getGptImage2OfficialRatioSize` 的 13 种比例 × 1K/2K/4K 表（16:9 4K=3840×2160、1:1 4K=2880×2880、4:3 4K=3264×2448…）；seedream 仅 1K/1.5K/2K；wavespeed 1K/1.5K/2K
- **我方修复**：Momo 适配器改为 `?async=true` + `/v1/images/tasks/{id}` 轮询（原来只轮询 generations/edits，且不带 async，正是「调用成功但拿不到图」的原因）；请求补 `quality=auto`；失败自动回退同步
- **分辨率表**：`sizes.js` 增加 Momo gpt-image-2 的比例×画质表（4K 恢复可用，不再被压到 1536）；seedream 在 Momo 上限 2K；OpenAI/兼容站的 gpt-image 仍限制 1024/1536
- **验证**：mock 网关 8/8 PASS——异步文生图轮询出图、异步图生图轮询出图、async 不支持时回退同步、请求带 quality、gpt-image 4K 横/竖不降级、4:3 4K 按插件表映射 3264×2448、dall-e 仍限制 1792×1024

## v8.28.3 (2026-11-25)

**修复 MomoAPI「API 调用成功但没有图」：异步图片任务轮询 + 响应结构兼容**

- 诊断：Momo 控制台日志显示 seedream-5.5 走的是**异步接口**（提交即计费成功），而适配器只处理同步图片返回，拿不到图就报「未返回图片数据」；gpt-image-2 也有部分返回结构与旧解析不匹配
- 新增异步任务支持：提交后若返回体无图片且有 `task_id`/`id`，自动轮询 `GET /v1/images/generations/{id}`（不可用则回退 `/v1/images/edits/{id}` 并记住可用路径），3 秒一次、最长约 8 分钟，支持取消；识别 SUBMITTED/IN_PROGRESS/SUCCESS/FAILED 等状态
- 响应解析兼容多种结构：`data[]`、`data.data[]`、`images[]`、`output[]`、`result[]`、单对象 `url/b64_json`；仍解析不到时错误信息带上响应形状（`keys=… data=… itemKeys=…`），下次失败可直接在生成记录里看到返回结构
- 验证：本地 mock 网关 4/4 PASS——同步模型直接出图、异步模型轮询 2 次后出图、异步图生图走 `/v1/images/edits/{id}` 出图、缺 task id 时错误信息包含响应形状；`node --check` 通过；ESLint 0 error

## v8.28.2 (2026-11-25)

**修复 MomoAPI 4K 图生图仍失败：把 Invalid IP 纳入尺寸降级并跳过无意义的换模型重试**

- 诊断：换用 `[yu]gemini-nano-banana-2.1` 后 4K 仍报 Invalid IP，说明不是 gpt-image 独有，而是 Momo 的 4K 图生图通道本身会以该错误拒绝；此前该错误走的是「换模型重试」，换几个模型都还是 4K，必然连续失败
- 修复：Momo 适配器遇到 Invalid IP 时给错误打 `sizeFallback` 标记并**直接上抛**，由 `generateImage` 的既有降级阶梯自动重试 **4K → 2K → 1K**；`isSizeFallbackError` 识别该标记
- 效果：4K 请求不再直接失败，会自动用 2048×1152（或 1024×576）出图，并在完成提示里注明「已按模型/服务商能力生成 …」
- 验证：mock 网关（>2048 返回 Invalid IP，≤2048 正常）5/5 PASS——4K 被拒且错误带标记、`isSizeFallbackError=true`、2K 正常出图、降级阶梯为 `3840x2160 → 2048x1152 → 1024x576`
- 说明：Momo 若要真 4K，建议改用其 `seedream-5.5`（支持 4K）或火山豆包 seedream 4.0

## v8.28.1 (2026-11-25)

**修复 MomoAPI gpt-image 系列 4K 图生图失败：模型级尺寸上限**

- 诊断：同一 Key + 同一上传路径下，1024×1024 图生图成功、3840×2160 连续失败并返回误导性的「Invalid IP address: undefined」——说明不是上传/网络问题，而是 gpt-image 系列模型不接受 4K 尺寸，网关把上游的尺寸错误包装成了 IP 错误
- 新增**模型级尺寸上限**（`sizes.js` 的 `MODEL_LIMITS`）：命中模型规则时优先于服务商上限
  - `gpt-image-*` → 仅 1024×1024 / 1536×1024 / 1024×1536（按横竖方向就近映射）
  - `dall-e-*` → 1024×1024 / 1792×1024 / 1024×1792
  - `imagen*` → 最长边 2048
  - `seedream` 等不受影响，4K 照常
- 预设映射改为「同方向 + 比例最接近」的通用算法（原来写死 1792/1024 候选，换成新预设表后会误退成方形）
- 生成结果提示改为「已按模型/服务商能力生成 1536×1024」，让降级不再静默；MomoAPI 的 Invalid IP 文案补充尺寸/模型提示
- 验证：`resolveSizeForProvider` 断言——momoapi+gpt-image-2+3840×2160 → **1536×1024**（adjusted）、2160×3840 → 1024×1536、momoapi+seedream-5.5+3840×2160 → 3840×2160、imagen → 2048×1152、dall-e-3 → 1792×1024/1024×1792；`node --check` 通过；ESLint 0 error

## v8.28.0 (2026-11-25)

**画布新增「生成历史」面板：历史结果可一键插回画布**

- 画布顶部条新增「生成历史」按钮，弹窗分页展示（9 条/页）当前账号的生成记录：缩略图、提示词、服务商 · 模型 · 尺寸、成功/失败状态；点击缩略图可看大图
- 每条记录支持 **插入画布**：由画布引擎新增的 `addImageNode()` 在视口中心插入 Image 节点，并带上 prompt / provider / model / size 元数据，可直接作为下一轮参考图或右键「按此参数重新生成」
- 支持 **复制提示词**（navigator.clipboard，降级 execCommand）与分页（上一页 / 下一页 / 共 N 条）
- 数据复用 `/ai-canvas/api/history`，与基础生图页共用 `ai_image_records` 表，无需新表；失败记录显示「生成失败」且插入按钮禁用
- 验证：隔离实例 `/ai-canvas/api/history` 返回 19 条真实记录、字段齐全；页面渲染出「生成历史」按钮；`node --check` 通过；ESLint 0 error；EJS 编译渲染通过

## v8.27.3 (2026-11-25)

**修复 MomoAPI 图生图失败：Invalid IP address: undefined（chunked multipart 被网关拒绝）**

- 根因：图生图用 `form-data` + 文件流上传，axios 会发 `Transfer-Encoding: chunked`；手工加的 `content-length` 与 chunked 同时出现时，New API 网关解析失败并返回“Invalid IP address: undefined”
- 修复：改为**先读入 Buffer、自建 multipart**（与 TTAI 插件固定长度上传的做法一致），显式设置 `Content-Length`，并用 `transformRequest: (d) => d` 禁止 axios 二次转换，彻底不再走 chunked
- 顺带：参考图 MIME 以魔数为准（PNG/JPG/WebP/GIF/BMP/AVIF/TIFF），参考图空/超限给出明确错误；Invalid IP 的错误文案改为可操作提示（模型通道不支持图生图时换 imagen / gpt-image-2）
- 验证：本地 mock New API 网关（对 chunked 请求返回同样的 Invalid IP 错误）8/8 PASS——不再出现 chunked、Content-Length 与 body 长度一致、multipart 含 model/prompt/image 字段且 MIME 正确、返回图片解析成功
- 说明：模型轮询与 `Invalid IP` 的模型回退逻辑保持不变；若换固定长度上传后仍报该错误，说明该模型渠道未开放图生图，需换模型

## v8.27.2 (2026-11-25)

**生图尺寸改为「比例 + 画质」模型（对齐 TTAI 插件的 pkRatio / pkQuality）**

- 尺寸不再只是一串固定像素：新增比例（自适应 / 1:1 / 16:9 / 9:16 / 4:3 / 3:4 / 3:2 / 2:3 / 5:4 / 4:5 / 21:9）与画质档位（1K=1024 / 2K=2048 / 4K=3840 长边），由比例×画质推导具体像素，短边自动取 16 的倍数
- 画布底栏改为「比例 + 画质」两个下拉，画质选「自定义宽 × 高」时出现 64–4096 的宽高输入；旧像素下拉保留为隐藏兼容值，历史节点/偏好仍能恢复
- 基础生图页尺寸下拉升级为 1K/2K/4K/兼容 四组，选项带比例与像素（如「16:9 · 1024 × 576（1K 横屏）」），原有全部尺寸继续可用
- 服务端 `/ai-canvas/api/generate` 与 `/ai-image/api/generate` 支持 `ratio`/`quality` 参数，优先级：自定义宽高 > 比例×画质 > 直接 size；最终仍按服务商上限降级并回报 `effectiveSize` / `sizeAdjusted`
- 服务商尺寸上限继续生效：同一 16:9 4K 请求，Pollinations 会降为 2048×1152，Momo/Seedance 保持 3840×2160
- 验证：隔离实例实测 16:9 1K → 1024×576、16:9 4K → 请求 3840×2160 / 实际 2048×1152（sizeAdjusted=true）、21:9 2K → 2048×880；bootstrap 下发 11 种比例、3 档画质、完整矩阵；两个页面均渲染新选项；`node --check` 通过；ESLint 0 error

## v8.27.1 (2026-11-25)

**画布内新增「API 密钥 / 余额」面板**

- 画布顶部条新增「API 密钥」按钮，弹窗按服务商列出：Key 配置状态（我的 Key / 后台全局 Key / 未配置）、保存、查余额、清除
- 保存 Key 走 `/ai-canvas/api/keys/save`：自动验证 Key、同步模型列表（并调用画布 `syncProviders` 即时生效）、顺带回显余额；查不到余额只提示，不影响保存
- 新增 `/ai-canvas/api/keys/balance`：用当前用户 Key（缺省回退后台全局 Key）查询余额，按适配器能力返回；未配置 Key / 服务商未开放计费接口时给出明确文案
- `/ai-canvas/api/bootstrap` 的 provider 增加 `has_user_key` / `has_global_key` / `supports_balance` / `supports_models`（只暴露布尔值与来源，**绝不回显 Key 明文**）
- 验证：隔离实例实测——无 Key 查询余额返回「请先配置 API Key」、空 Key 保存 400、伪 Key 保存成功且余额接口返回网关鉴权文案、查询/清除接口正常；`node --check` 通过；ESLint 0 error

## v8.27.0 (2026-11-25)

**画布独立通道：/ai-canvas 页面与 API 从基础生图页拆分 ｜ 服务端项目 + 协作 + 自定义分辨率 + 多参考图 + 更多格式**

- **独立通道**：新增 `server/routes/ai-canvas.js` 与 `views/frontend/ai-canvas.ejs`，页面 `/ai-canvas`、接口 `/ai-canvas/api/*` 自成一套；基础页 `/ai-image` 移除内嵌画布，改为「进入创作画布 →」入口，两套生成逻辑不再互相牵连
- **能力对齐**：画布 API 覆盖基础页全部能力——生成 / 状态轮询 / 取消 / 历史 / 我的 API Key（含验证、模型同步、余额）/ 提示词优化；服务商、模型、尺寸、数量、种子、风格、负向提示词完全一致
- **服务端项目**：新增 `ai_canvas_projects`（state/thumbnail/version/updated_by）、`ai_canvas_members`、`ai_canvas_presence` 三张表；画布改动 1.2s 防抖保存到服务端，带乐观锁（版本不一致返回 409 + 最新状态），页面重开/换设备不丢
- **协作**：创建者可邀请成员（可编辑 / 只读），可开启只读分享链接（`/ai-canvas?share=TOKEN` 自动加入）；2.5s 轮询版本同步他人改动，实时显示他人光标与在线状态
- **自定义分辨率**：尺寸下拉新增「自定义宽 × 高」，64–4096、自动取 8 的倍数，最终按服务商上限降级并回报实际尺寸
- **多参考图**：单次最多 4 张参考图；Seedance（images 数组）与豆包（image 数组）声明支持多图，其余服务商只取第一张并在结果里用 `referenceLimited` 提示，避免误以为全部生效
- **更多文件格式**：上传支持 JPG/PNG/WebP/GIF/BMP/AVIF；GIF/BMP/AVIF 在前端转 PNG 后再上传/生成；服务端魔数校验补 TIFF/HEIC/AVIF 识别；参考图上传接口 `/ai-canvas/api/uploads` 供协作项目共享素材
- **验证**：隔离副本 + 伪造管理员会话实测——页面 200 且注入 `AI_CANVAS_CONFIG`、项目创建/读取/保存/409 冲突/版本、在线状态读写、上传接口、自定义 1280×720 生成任务真实出图（Pollinations）、多参考图与非图生图服务商校验、非法尺寸拒绝；`node --check` 11 文件通过；ESLint 0 error；两个 EJS 模板编译渲染通过
- **修复画布显示异常**：① `/ai-canvas` 被主站布局包裹（顶部出现站点导航）→ 渲染时显式 `layout:false` + 布局中间件改用 `startsWith('/ai-canvas')` 双保险；② 引擎 `.aic` 自带 `height:100%` 叠加在 `top:48px` 上，画布整体多出 48px、底部工具条被挤出可视区 → 页面用 id 覆盖为 `height:auto/min-height:0` 并锁定 body 不滚动；③ `.aic-btn{display:inline-flex}` 覆盖了 `hidden` 属性，导致「简洁表单」等本应隐藏的按钮仍显示 → 注入 `.aic [hidden]{display:none!important}`

## v8.26.1 (2026-11-25)

**优化：MomoAPI 节点余额（New API 计费接口）+ 保存 Key 即显示余额 ｜ 前台/后台余额联动**

- **momo 余额按真实计费协议查询**（`providers/momoapi.js`）：`GET /v1/dashboard/billing/subscription`（hard_limit_usd）+`GET /v1/dashboard/billing/usage`（total_usage 单位“分”），剩余 = 总额度 − 已用；结果 60 秒缓存，401/403 明确报鉴权失败，计费接口缺失时回退 OpenAI 兼容探测，都没有则返回 null 且不影响生图
- **统一余额入口**（`services/image-gen/index.js`）：新增 `fetchProviderBalance(db, providerKey, userId, timeoutMs)`，支持用户自填 Key / 全局 Key、带超时、永不抛错，并对外导出
- **后台**：保存新 Key 时与模型同步**并行**查询余额，卡片提示「余额：$x / $y」；「💰 查余额」按钮改用统一封装；余额写入 `settings`（`ai_image_balance_<provider>`），页面重开直接显示「上次余额：…（时间）」，不必每次请求网关
- **前台**：用户保存自己的 Key 后，Key 状态行显示「✓ 已配置 · 余额 $x / $y」，悬停显示失败原因；余额失败不影响 Key 保存结果
- **模板**：MomoAPI 模板补充「保存即查余额」「国内/国际节点用不同域名建实例（momoapi__intl）」说明
- **验证**：本地 mock New API 网关单测 9/9 PASS（总额度+已用、缓存命中、仅 subscription、计费接口全缺失、无 Key）；`node --check` 6 个文件通过；ESLint 0 error；后台 EJS 渲染通过

## v8.26.0 (2026-11-25)

**新增：AI 生图「平台实例」体系（任意 OpenAI 兼容站点 / 多账号 / 国际节点 / 余额查询） ｜ 修复：后台「验证连接」按钮因变量遮蔽永不显示**

- **平台实例**（新增 `server/services/image-gen/templates.js`）：适配器表改为按 key 动态解析——内置平台（`seedance`）、模板实例（`seedance__hk`）、任意站点（`custom__my`）统一走 `resolveAdapterKey`；数据库里的 provider 行就是可增删的平台实例，前台服务商下拉自动出现，新增平台不再需要改代码
- **后台「＋ 新增平台」**：新增 `POST /admin/ai-image/providers/create|delete`，选协议模板 → 填名称/域名/Key → 生成 `模板__后缀` 记录；内置平台不可删除（只能停用），删除实例会清理用户自填 Key 并在必要时重置默认服务商
- **通用 OpenAI 兼容适配器**（新增 `providers/openai_compat.js`）：`/images/generations` + `/images/edits`（手写 multipart，不新增 form-data 依赖）、`/models` 拉模型与验 Key、b64/url 双解析、可选 `/dashboard/billing/*` 余额探测；负向提示词/多图/图生图能力由后台开关透传，避免把不支持的参数发给站点
- **新增平台**：GrsAI、贞贞/T8Star（OpenAI 兼容模板）、WaveSpeed AI（`/api/v3` 异步提交 + 轮询，标注需联调）；新装/升级后默认不启用，填 Key 再启用
- **余额查询**：适配器可选实现 `fetchBalance`，后台卡片出现「💰 查余额」（OpenAI 兼容站点、硅基流动 `/user/info`、MomoAPI 探测）；查不到给出明确提示，不影响生图
- **多节点**：`sizes.js` 与免 Key 判断改为按 `模板__后缀` 前缀解析，`seedance__hk`、`minimax__intl` 等实例自动继承协议默认上限
- **修复**：`server/routes/admin/ai-image.js` 页面数据数组与导入的适配器表同名遮蔽，`providers[key]` 恒为 undefined，导致「✓ 验证连接与配置」按钮从不渲染；改用 `providerRows`，并补 `is_instance / adapter_key / supports_balance`
- **验证**：`node --check` 覆盖 9 个改动文件；ESLint 0 error；`require` 冒烟验证 `seedance__hk→seedance`、`custom__mine→openai_compat`、`grsai→openai_compat`、未知前缀→null；后台 EJS 模板编译渲染通过

## v8.25.0 (2026-11-25)

**新增：AI 生图节点画布 + 4K/100MB 参考图 + ComfyUI/MomoAPI/Seedance 多服务商治理 ｜ 修复：MomoAPI 模型无渠道与图生图 Invalid IP**

- **AI 生图节点画布**（新增 `public/js/ai-image-canvas.js`）：Text / 参考图 / Image 三种节点、输出→输入锚点连线、画布平移缩放、小地图、框选与多选、整组拖动、对齐/等距/网格整理、8px 网格吸附与节点参考线、撤销重做、复制粘贴、方向键微调、节点锁定、项目 JSON 导入导出、整块画布 PNG 导出、自动布局、快捷键帮助与自动保存状态
- **4K 尺寸与向下兼容**（新增 `server/services/image-gen/sizes.js`）：新增 4K（3840×2160 / 2160×3840 / 2880×2880）与 2K 档位，原有全部尺寸保留；按服务商上限请求前降级，运行时遇到尺寸/显存错误按 `4K → 2K → 1K` 自动重试；OpenAI 离散尺寸映射；ComfyUI 尺寸上限由 2048 提升到 4096；生成结果记录并展示实际尺寸
- **参考图上限 5MB → 100MB**：服务端 multer、简洁表单、画布上传与页面提示同步；大图预览改用 Blob URL，避免 100MB 图片转 base64；画布超过 20MB 的参考图不常驻 JS 内存，生成时按需从 IndexedDB 读取并处理写入时序
- **ComfyUI 原生工作流**：支持后台粘贴 API 工作流 JSON、自动识别/手动配置节点映射（positive/negative/size/seed/image/model）、连接与配置验证、内置默认工作流兜底
- **MomoAPI**：认证模型列表为准同步模型；Imagen/模型通道不可用时自动换模型并记忆可用替身；`Invalid IP address: undefined` 图生图错误识别与模型回退；multipart 显式 Content-Length，兼容对 chunked 解析不稳定的网关
- **Seedance**：新增文生图/图生图适配器，支持 1k/2k/4k 分辨率档位与参考图上传
- **模型与默认服务商治理**：后台可指定默认生图服务商；保存 Key/获取模型后按服务商能力同步白名单与默认模型；新增连接验证；免 Key 服务商（ComfyUI/Pollinations）不再出现在用户 Key 配置中
- **AI 聊天场景生图**：独立 `imagegen.use` 权限与额度校验；新增任务状态/取消接口；保存图片消息时校验图片属于当前用户的成功任务；轮询上限放宽到约 12 分钟以适配 ComfyUI 工作流
- **安全与稳定性**：服务商返回图片 URL 统一走 `safeFetchBuffer`（SSRF/私网 IP/重定向/体积/取消信号）；AI 聊天内联 JSON 改用 `jsJson`；用户与管理员 Key 保存、模型同步、默认服务商切换均补服务端校验
- **验证**：`node --check` 全部通过；ESLint 0 error；本地 Mock 覆盖模型无渠道、Invalid IP、Imagen、鉴权、模型列表失败、multipart Content-Length、4K/2K/旧尺寸降级；无头浏览器验证画布多选、组拖动、对齐、框选、自动布局全部 PASS；EJS 模板渲染通过

## v8.24.1 (2026-11-20)

**安全审查修复 + Bug 修复 + 美观优化**

- 安全：头像上传 MIME 映射扩展名 + 魔数校验；OAuth/API 头像路径注入防护（`sanitize-avatar`）；`safe-fetch` SSRF 防护（私网 IP 拦截 + DNS 重绑定防护 + 重定向/体积上限）；TOTP 重放保护；补齐 community/content/private-message/spreadsheet/image-share 的 CSRF 双提交校验，登出改 POST；`escapeHtml` 统一为转义引号的正则版；模型列表拉取加体积/重定向上限；API 5xx 生产环境不再泄露内部错误详情
- Bug：sql.js 分支 `run()` 返回 `lastInsertRowid`/`changes`、语句泄漏修复；RAG 开关读取错误表修复；群聊/再生消息计数修正；AI 聊天流式生成中禁止切换/删除会话等竞态防护；角色卡导入上限对齐 200
- 美观：AI 聊天/角色卡广场品牌桥接（粉紫渐变 + 返回主站入口 + 字体栈对齐）；站内信/欢迎/隐私弹窗、站内信列表、错误页、图片分享提示页硬编码色令牌化；`--text-muted` 对比度达 WCAG AA；主导航补角色卡广场入口（含 i18n）；7 个页面补齐 `variables.css` 修复主题层令牌失效

## v8.24.0 (2026-11-12)

**新增：世界书自动识别（自动补二级触发词 + 自动常驻）+ 命中诊断 ｜ 修复：前台 CSRF 令牌为空导致写操作 403**

- 新增纯函数模块 `services/ai-chat/world-book.js`（扫描期叠加，不写库、不改用户条目）：
  - 自动二级键：内容按「引号专名 > `名称：`/`武器：` 定义值 > 定义行左侧专名 > 英文专名 > 高频中文 2–6 字词」抽词，去停用词/功能字边界/更长词碎片，最多 8 个补进 `secondary_keys`
  - 自动常驻：无触发词 / 触发词全是 `世界观、设定、背景、lore…` 全局标签 / 条目名或内容自称全局设定 → 按常驻注入
- 触发语义修正（`context.js:scanWorldBook`）：「未勾选选择性」= 主键**或**二级键任一命中（补充触发词只扩大召回）；「勾选选择性」保持 SillyTavern 的 **AND** 语义，且只给非选择性条目自动补键，避免凭空补键反而收窄触发
- 触发词切分与 RP-Hub / SillyTavern 对齐：只按逗号家族 + 换行切分，英文多词键保持整体，含中文的片段才额外按空白切
- 后台开关 `ai_world_auto_enhance` / `ai_world_auto_secondary` / `ai_world_auto_constant`（默认开启，旧库缺行也按开启处理，只有显式 `0` 才关闭）
- 可观测：世界书列表返回 `auto_constant` / `auto_reason` / `auto_secondary_keys` 并显示「自动常驻 / 自动二级键 N」徽标；编辑弹窗提示自动补键内容；「🔍 预览上下文」新增试算输入 + 逐条命中诊断（是否注入 / 命中词 / 未命中原因 / 第几层递归）
- **修复：前台 CSRF 令牌为空**（`server/app.js`）。`res.locals.csrfToken` 原先是 `''` 占位，只有 `/admin` 等少数路由会跑 `doubleSubmitCookie` 填充，导致登录态前台页面 `meta[name="csrf-token"]` 恒为空，个人主页「裁剪头像 → 确认上传」等写操作全部 403「CSRF 验证失败」。现改为在全局 locals 中间件里按会话生成/复用 `req.session.doubleSubmitToken`，与校验逻辑共用同一令牌
- 验证：纯函数断言 38/38；隔离临时数据目录 E2E 26/26（真实 `database.sqlite` 未触碰），覆盖「主键不命中但自动二级键命中 → 注入」「全局标签条目自动常驻」「选择性条目仍需双键」「后台关闭自动识别后同句 0 命中、重开恢复」；106 个 EJS 模板编译通过；`eslint` 0 error

## v8.23.2 (2026-11-11)

**修复：登录态页面内联脚本 `Uncaught SyntaxError: Unexpected token '&'`（私信功能整体失效）**
- 根因：内联 `<script>` 里用 EJS 转义输出标签注入 `JSON.stringify(...)`，双引号被写成 `&quot;`，浏览器解析脚本即在 `&` 处报错，整段脚本（私信弹窗 / 私信页）全部不执行
- 新增全局模板助手 `app.locals.jsJson`：原始输出 JSON，并把 `< >` 与 U+2028/U+2029 转成 JS 转义序列，防 `</script>` 截断与行分隔符断行
- `layout.ejs` 私信弹窗改用 `chatSelfId` / `chatSelfAvatar`，`chat.ejs` 新增 `currentUserAvatar`，共 5 处内联注入统一走 `jsJson`
- 验证：106 个 EJS 模板全部编译通过、内联脚本已无转义输出 JSON；隔离建库真实 HTTP 渲染（含恶意头像 payload）逐段脚本语法检查全部通过

## v8.23.1 (2026-11-11)

**修复：在线更新后重启失效（版本号变了但功能没变 / PM2 无限重启）**
- `ecosystem.config.js`：`listen_timeout` 10 秒 → 30 秒（初始化超时被 PM2 判「未就绪」直接杀进程，导致 335 次重启循环）；`logs` 目录加载时自动创建，`error_file`/`out_file` 改绝对路径，删除 PM2 不支持的 `pre_start`、`combine_logs`
- `system-update.js`：重启不再走 npm（Windows 下 `npm.cmd` + shell 退出码 1、裸 `.cmd` 抛 `spawn EINVAL`），改为按 start 脚本参数用 `process.execPath` 直接拉起；PM2 模式下重启失败不再裸 spawn，杜绝孤儿进程占端口
- `app.js`：`EADDRINUSE` 由「立即退出」改为每秒重试最多 10 次，重启期间端口重叠可自愈

## v8.23.0 (2026-11-11)

**新增：角色卡广场上传 + 卡片屏蔽治理 + 后台批量操作**
- 广场上传端点 `POST /characters/api/cards/upload`：管理员批量导入即官方卡（≤50 文件），普通用户私有导入（≤10 文件，需自行分享）；仅 `.json`/`.png`、单文件 ≤10MB、按名去重、单人上限 200 张
- 新增 `ai_role_blocks` 表承载卡片屏蔽：被屏蔽卡对全员隐藏，仅上传者可继续使用；屏蔽即失效分享链接；广场与 AI 聊天角色列表/详情统一走 `ROLE_VISIBLE_WHERE`
- 下架 / 屏蔽 / 删除三档语义落地，均支持批量 `ids` 且逐卡记活动日志；后台新增官方卡与默认世界书的批量操作，超管新增全站批量下架/提升/删除/屏蔽

**修复 + 优化：AI 聊天智能预测**
- 预测贴合当前楼层：历史窗口 16 条、【本轮重点】（用户上一句 + AI 最新回复）、5 条硬约束提示词、意图互斥、多要 2 条候选
- 预测去重：`isSimilarText` 覆盖语序改写，blocklist 取最近 6 条用户发言
- 修复预测全程不出：`stream_options` 只在 `stream: true` 时发送（同时修好 3 处非流式调用）；预测调用从 `loadBootstrap` 链中拆出，每轮回复后必拉
- 修复截断 JSON 被当建议：`max_tokens` 480 + 只捞成对引号片段
- 修复 `card-import.js` 相对路径少一层导致重启即启动失败
- 群聊成员摘要补注入 `【所在场景】`；思考块流式默认折叠；修复 `csrfFetch` 二次 `.json()` 报错

## v8.17.0 (2026-11-09)

**新增：对话压缩 + 聊天中生图 + 后台提供商下拉 + TTS 设置**

- 对话压缩功能：工具栏 📦 按钮一键压缩历史消息为摘要，节省 token；右侧面板支持自动压缩开关和保留条数设置（4-50条）
- 聊天中生成图片：工具栏 🎨 按钮根据对话场景自动生成图片，先用 LLM 生成英文描述，再调用 Pollinations 免费接口生成
- 后台模型管理添加内置服务商下拉（与前端一致），选择提供商自动填入 API 端点、显示获取密钥链接，编辑已有模型自动匹配
- 修复后台"获取模型"按钮调用错误路由（/ai-chat/api/models/fetch 需前台权限）导致 400 的问题，新增后台专属端点 /admin/ai-chat/api/models/fetch
- 新增 sta1n.ai 内置服务商（api.sta1n.ai/v1）
- TTS 设置整合到右侧面板「记忆」标签页，支持语音选择、语速、音调调节

## v8.16.2 (2026-11-09)

**优化：聊天体验升级 + 上下文压缩 + 后台与前端一致 + sta1n.ai 支持**

- 微信式左右气泡：用户消息靠右、AI 回复靠左，`width: fit-content` 自适应宽度；每条消息显示 token 统计，顶栏显示会话总 token 估算
- 上下文压缩节省 token：长消息（>500 tokens）自动截断并标注；世界书条目按 key+内容前100字去重，超长条目（>2000字）截断
- 后台模型管理添加内置服务商下拉（与前端一致）：选择提供商自动填入 API 端点、显示获取密钥链接，编辑已有模型自动匹配
- 新增 sta1n.ai 内置服务商（`api.sta1n.ai/v1`）

## v8.16.1 (2026-11-09)

**修复：独立页面被误套主站布局（导航栏残留根因）**

- 根因：`express-ejs-layouts@2.5.1` 仅认 render 选项里的 `layout:false`；`res.locals.layout=false` 因 falsy 被 `||` 跳过，中间件的独立布局设置从未生效
- AI 聊天页 `/ai-chat`：render 选项显式 `layout:false`，去除主站导航栏（修复多版本"布局仍未改"反馈）
- 小说阅读器 `/novels/:id` 与章节页：两处 render 加 `layout:false`
- 图片分享站 `/image-share/*`：路由器级中间件统一默认 `layout:false`，保留显式覆盖与回调语义
- IM 私信页 `/chat/:id` 维持套布局（body 片段视图依赖布局提供 HTML/CSS）

## v8.16.0 (2026-11-09)

**新增 + 修复：群聊扩容至 16 人 + 后台世界书导入 + 线上报障修复**

- 群聊成员上限 8 → 16：成员卡上下文注入改为按人数均分总预算（总量封顶 10500 字），8 人及以下行为不变，避免大群撑爆上下文窗口
- 后台默认世界书支持文件导入：兼容 SillyTavern lorebook JSON（entries 对象/数组、位置映射、触发词数组、常驻/禁用）与 Markdown（按标题拆条目），多文件批量上传，按 key 去重
- 修复后台 AI 聊天页内联 JSON 未转义 `<`，预设/模板内容含 `</script>` 时截断脚本引发 `SyntaxError: Unexpected token '&'`
- 修复角色创建/导入遇 429 或错误响应时向角色列表推入 undefined，导致群聊弹窗崩溃（`Cannot read properties of undefined (reading 'id')`）；三处入口加成功守卫
- 角色操作限流 10/分 → 30/分，减少正常操作误触 429
- 修复聊天页静态资源双版本号畸形拼接（`?v=a?v=b`）：改用分隔符感知的缓存破坏，兼容线上旧版 cdn-config

## v8.15.0 (2026-11-09)

**新增：SillyTavern 群聊 + 聊天页体验升级 + 导出权限管控**

- 群聊（Group Chats）：创建 2–8 角色群聊，轮流发言（每轮全员依次回复）/ 手动指定（点击成员头像触发）两种模式
- 群成员条：头像芯片 + 模式标签；消息按说话人显示名字与头像，SSE 上报 speaker 事件
- ST 式群聊上下文：system 声明当前扮演角色、注入其他成员角色卡、其他成员历史发言归入 user 侧带名字前缀
- 聊天页全屏平铺布局，侧栏品牌区改为仅显示登录用户头像与昵称
- 会话重命名：侧栏 ✎ 按钮或双击会话名；服务端标题统一 trim
- 世界书文件导入：支持 .md / .json，兼容 SillyTavern lorebook 格式（触发词数组 / 位置映射 / 常驻 / 禁用 / 排序），按 key 去重
- 聊天记录导入兼容 SillyTavern .jsonl 导出格式（mes / is_user / is_system / character_name）
- 导出独立高危权限 aichat.export：普通用户默认不授予，前端导出按钮按权限隐藏，后台角色卡导出路由同权限受控（走既有高危审批流）
- 后台角色卡管理增强：PNG（SillyTavern 角色卡）/ JSON 导入导出、批量删除、复制、排序移动、头像上传

## v8.14.1 (2026-11-08)

**修复：AI 聊天页全屏显示与会话列表选择**

- 聊天页改为全屏布局：去除外边距与圆角边框，铺满整个视口（不展示顶部导航栏）
- 修复浏览器自动填充用户名进入会话搜索框，导致会话列表被过滤为「暂无会话」、无法选择对话的 bug
- 搜索框改为 type=search 并禁用自动填充；API Key 输入框使用 new-password 阻止凭据自动填充
- 自动填充防护：非聚焦输入事件、加载后残留值自动清空并恢复列表
- 移动端同步全屏布局

## v8.14.0 (2026-11-08)

**重写：AI 聊天 SillyTavern 风格全面升级**

- 右侧设置面板（5 标签页）：角色 / 生成参数 / 世界书 / 记忆 / 高级
- 生成参数滑块：Temperature、Top P、Top K、Frequency/Presence Penalty、Max Tokens，per-conversation 保存
- 生成预设系统：用户私有 + 管理员全局预设，保存/加载/删除
- 提示词模板：支持 {{char}}/{{user}}/{{scenario}}/{{personality}} 变量替换，管理员全局 + 用户私有
- 作者注释（Author's Note）：可配置插入深度，注入上下文指定位置
- 消息滑动（Swipe）：备选回复切换、生成新备选
- 继续生成 / 模仿用户：一键续写 AI 回复或生成用户消息
- 上下文预览：查看实际发送给模型的完整 messages 数组
- 后台新增「生成预设」「提示词模板」管理标签页
- 世界书/记忆/分支/TTS 设置整合进右侧面板，顶栏精简
- 修复聊天记录导入调用未定义函数的 bug

## v8.13.5 (2026-11-08)

**新增：输入区实时 Token 估算**

- 输入消息时实时显示预计消耗 token 数（CJK ≈ 1 token/字，其他 ≈ 4 字符/token）
- 超 2000 tokens 橙色警告，超 4000 红色提示
- 发送后自动清零
- AI 聊天页完全独立化（不依赖主站布局），CSS 变量自包含

## v8.13.4 (2026-11-08)

**修复：角色卡导入中文乱码**

- PNG 角色卡：`extractPngChara` 改用 `TextDecoder('utf-8')` 解码（`atob` 返回 Latin-1 字符串，中文会乱码）
- JSON 角色卡：`readAsText` 显式指定 UTF-8 编码
- URL 抓取：收集 Buffer 后按 Content-Type / HTML meta charset 检测编码，用 iconv-lite 解码 GBK/Latin-1
- 聊天记录导入：`readAsText` 显式指定 UTF-8

## v8.13.3 (2026-11-08)

**AI 聊天全面优化：SillyTavern 风格功能增强**

- 全屏聊天模式：一键切换全屏，ESC 退出，状态持久化到 localStorage
- TTS 语音朗读：基于 Web Speech API，支持音色选择、语速/音调调节、中文语音优先，每条消息独立控制
- 角色卡导入/导出：支持 PNG（SillyTavern tEXt chunk 解析）和 JSON（V2 格式）导入，导出兼容 SillyTavern
- 角色卡头像：创建/导入/导出均支持 avatar 字段，角色列表显示头像
- 角色卡分类筛选 + 收藏：搜索框、分类标签（全部/通用/RP/星铁/写作/我的/收藏），localStorage 持久化收藏
- 聊天记录导出/导入：导出为 JSON 文件，支持导入恢复（新建会话 + 批量插入消息）
- 从外部 URL 抓取角色卡：多策略解析（Next.js __NEXT_DATA__、嵌入 JSON、meta 标签、HTML 提取）
- 世界书优化：搜索过滤、批量启用/禁用/删除、条目计数
- 新增官方角色「昔涟/Cyrene」（崩坏：星穹铁道），完整 ~8000 字角色设定
- 角色卡去重：种子数据改为显式名称去重，清理存量重复官方角色
- 后端字段限制放宽：system_prompt 32000、greeting 2000、description 500、personality/scenario 4000、examples 8000

## v8.12.0 (2026-11-04)

**在线Office 入口、权限审批与分享链路收口**

- 分享页彻底只读化：文档分享不再加载 Univer Docs 编辑器，改用服务端 `renderDocFlow` 排版 + `DocLayout.mountReading` 阅读视图；表格分享不再加载约 14MB 的 Univer Sheets 引擎，改由新增的 `server/utils/sheet-html-renderer.js` 在服务端把快照渲染成静态表格
- 新增公开接口 `GET /share/:token/page-view`（文档）与 `GET /share/:token/sheet-view`（表格），只返回渲染结果，不再下发可编辑快照；`/share/:token/data` 同时移除内部文档 id
- 分享页控件按「仅读」收口：文档只剩字号 / 页宽 / 大纲跳转，表格只剩工作表切换，演示文稿只剩放映 / 翻页；三类分享页统一加上「🔒 只读」徽标与能力说明；保留防复制与访客 IP 水印，公开分享一律不可下载
- 表格渲染安全：单元格文本、合并、列宽行高、隐藏行列表、富文本、数字格式（百分比 / 千分位 / 小数位 / 货币前缀）全部服务端转义；颜色与字体经白名单校验，异常值直接丢弃，避免样式注入
- 权限审批闭环：新增 `GET /api/office/permission/pending`，管理员返回全站待审批申请、普通用户返回自己创建文档的申请；入口页顶部提供待审批面板，可直接通过 / 拒绝（复用 `POST /api/spreadsheet/:id/permission/approve`），提交期间按钮互锁防重复审批
- 无权限页按文档类型改写文案（在线表格 / 在线文档 / 演示文稿），申请权限从只能申请「只读」扩展为可选 查看 / 评论 / 编辑，并回显已提交申请的类型与理由
- 站内通知与审计文案不再统一称「表格」，改按实际类型描述；卡片对已提交申请的文档标注「⏳ 审批中」
- 入口页重构：导航项「表格」改为「在线Office」；页头改为能力条（协同 / 自动保存 / 版本历史 / AI 助手 / 导入导出 / 只读分享 / 权限申请）+ 三类快速新建 + 导入；列表筛选改为带计数的类型分页 + 权限筛选 + 排序（最近编辑 / 创建时间 / 名称）
- 卡片信息架构：按文档类型着色左侧色条与图标底色，权限改为右上角徽标，新增相对时间、类型标签、「（我）」创建者标记
- 修复：新建 / 导入入口此前仅对全局管理权限用户可见，导致拥有 `spreadsheet.access` 的普通登录用户看不到任何创建入口；现按「能进本页即可建自己的文档」展示，后台管理仍只对管理权限可见

## v8.11.1 (2026-11-04)

**线上修复：文档打开即抛「n.find is not a function」**

- 根因：Univer 的 `ResourceManagerService.loadResources` 会对 `snapshot.resources` 直接调 `.find`，而空文档模板 `createEmptyDocument` 与 .docx 导入器把它写成了字符串 `'[]'`；浏览器实测同一份快照：字符串必崩、数组或缺省正常
- 修复：模板与导入器改为输出数组；新增 `normalizeDocResources`，在 `loadDoc` / `insertDoc` / `PUT /api/spreadsheet/:id/doc` 三处统一收敛，旧值若能 JSON 解析则还原内容、否则置为空数组——已入库的旧快照无需数据迁移即可打开，下次保存自然纠正
- 范围：只处理走 Univer 的文档与表格快照；自研演示文稿格式的同名字段含义不同，不参与归一化
- 附带：CSP 增加 `upgrade-insecure-requests`，HTTPS 页面里 `http://` 的第三方头像（如 `thirdqq.qlogo.cn`）不再产生混合内容告警
