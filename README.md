# this web

[![CI](https://github.com/wgg223/wangzhan/actions/workflows/ci.yml/badge.svg)](https://github.com/wgg223/wangzhan/actions/workflows/ci.yml)

基于 **Node.js + Express + EJS + SQLite** 的一体化全栈网站与内容协作平台，采用 **底层依赖层（Core）— 功能代码层（Features）— 外围接入层（Peripheral）** 三层解耦框架构建，集成前台内容展示、管理后台、AI 能力套件（多模型聊天 / 角色卡 / 生图 / 创作画布 / 提示词库）、在线 Office（文档 / 表格 / 演示文稿三合一协同）、细粒度 RBAC 权限审批、全站手机端适配以及 `/api/v1` 客户端接口，单文件数据库开箱即用。

> 当前版本：**v2027.01.02-4** ｜ 许可证：[AGPL-3.0](./LICENSE) ｜ 版权声明：[NOTICE](./NOTICE) ｜ 部署详解：[部署指南.md](./部署指南.md) ｜ 更新日志：[CHANGELOG.md](./CHANGELOG.md) ｜ 安全审查报告：[global-audit-remediation-report.md](./docs/global-audit-remediation-report.md)

---

## 三层解耦框架架构

项目通过清晰的职责边界实现模块高内聚、低耦合，新增功能无需修改核心启动壳：

1. **底层依赖层（`server/core/`，零业务逻辑）**
   - **`framework/`**：[feature-registry.js](./server/core/framework/feature-registry.js) 提供 `defineFeature()` 与 `FeatureRegistry` 自动发现/装配引擎（统一路由挂载、布局匹配 `resolveLayout`、生命周期钩子 `onStart`/`onStop`）。
   - **`http/`**：[app-shell.js](./server/core/http/app-shell.js) 提供共享安全响应头（Stage-1 CSP 全局移除 `data:`，仅 Office 编辑路由保留 `'unsafe-eval'`，`/share/*` 全部不再豁免）、分级请求体限制（默认 `2MB`，仅白名单写接口 `50MB`）与生产环境 fail-closed 共享会话工厂 `createSharedSessionStore`；[request-primitives.js](./server/core/http/request-primitives.js) 提供全局防呆原语（`parsePagination` 钳位上下限、`parseBool`、`parseIntSafe`/`parseFloatSafe`、`validateIdList`、`sanitizeStringArray`），以及流式 Brotli/Gzip 压缩与维护模式拦截。
   - **`db/` & `infra/`**：SQLite（`better-sqlite3` 生产必备，开发环境可回退 `sql.js`；生产环境默认禁止双进程静默回退 `sql.js`）、`db-schema.js`（零 `ALTER TABLE` 唯一事实来源）、`SqliteSessionStore`（生产环境初始化失败时 fail-closed 拒绝启动）、缓存、监控与 AES-256-GCM 密钥存储。
   - **`security/` & `utils/`**：RBAC 权限树与会话实时吊销、双提交 CSRF、5 模态图形限流挑战、原子化持久化 2FA 防重放（`totp_used_steps`）、`safe-fetch` SSRF 防护与 AI 生图云端/本地解耦（`safeAxios` vs `localSafeAxios`）、[zip-safe.js](./server/core/utils/zip-safe.js) Zip-Bomb/Zip-Slip 预检、[file-validator.js](./server/core/utils/file-validator.js) 全量魔数校验（含完整 RIFF WebP/WAV、PDF、音频）及 `safeUnlinkUnder` 路径前缀校验删文件等。
2. **功能代码层（`server/features/`，10 大独立业务域）**
   - `auth`、`permissions`、`admin`、`image-share`、`ai-image`、`ai-chat`、`projects`、`content`、`office`、`community` 各自通过 `feature.js` 声明挂载点、布局规则与后台生命周期任务，禁止跨功能路由直连。
   - **一键新增功能脚手架**：执行 `npm run new:feature <name>`（[new-feature.js](./scripts/new-feature.js)）即可自动生成标准 `feature.js`、`*.routes.js`、`*.service.js` 与单元测试并被框架自动加载。
3. **外围接入层（`server/peripheral/`、`views/`、`public/`）**
   - `bootstrap/app.js` 承载极简启动壳（`server/app.js` 保留兼容转发入口），`api-v1/` 提供 REST 接口，`adapters/` 封装 OAuth、AI-SSO、主题偏好、SMTP 邮件与 LibreOffice 外部适配。

---

## 核心功能一览

### 前台内容与社交
- **文章、小说与全文搜索**：支持 Markdown 富文本文章阅读、40+ 格式分片附件下载（单文件上限 200MB、断点续传）、小说章节阅读与阅读器工具条及全站搜索。
- **权限隔离与游客体验**：未登录游客与新注册用户默认仅开放主页与文章直查；社区动态及其子功能在无对应权限时严格隔离，不泄露正文或图片预览。
- **图片分享站（`/image-share`）**：独立图床与画廊体验，支持分类筛选、上传审核、收藏/评论及 `/uploads/` 授权直链保护。
- **社区动态、实时私信与个人中心**：关注/粉丝流、站内通知、私信弹窗、OAuth 绑定（GitHub / 微信 / QQ / 微博 / Google）、账号二次确认注销及合规 ICP / 公安联网备案自动跳转页脚。

### 在线 Office（`/office` 三合一协同）
- **在线文档（Univer Docs）**：页面排版与连续阅读切换、实时大纲与自动目录、页眉页脚、缩放标尺、导出 `.docx` / PDF。
- **在线表格（Univer Sheets）**：多 Sheet、公式函数、条件格式、ECharts 7 类看板、批注/@提及、AI 助手、`.xlsx` / `.csv` 导入导出。
- **演示文稿（自研幻灯片引擎）**：文本/形状/图片/表格、6 种版式、演讲者视图放映、导出 `.pptx` / HTML / PDF。
- **统一底座与无登录只读分享（`/share/:token`）**：3 秒防抖自动保存 + 乐观锁版本控制、>10MB 文档落盘（`data/office-docs/`，上限 500MB）、只读水印与防复制保护。

### AI 能力套件
- **AI 聊天（`/ai-chat`）**：全面对齐 RP-Hub 核心能力——多模型热切换与 128K 输出上限（HTTP 400 自动降档重试 + 续写上限 20 轮）、两阶段上下文合并与锚点裁剪、RAG 知识库、长对话分支与自动摘要（单轮记忆失败重试/编辑/删除与二次压缩率）、RP-Hub `.jsonl` (v1 多分支) / SillyTavern `.jsonl` / JSON / MD / TXT 导入导出、双模式变量分析（主模型随文 + 独立副模型 + 手动编辑/日志/快照回放）、`<dw_lore>` 分支级动态世界书权威同步与原生折叠回执、零 `allow-same-origin` 通用 RP-Hub 虚拟宿主桥（完整支持如《我就是神》95KB `genesis_atlas_v1` 3D 地球仪、`生命图鉴`、`本局世界书 · 已连接` 与 `补记本局`）、文风检测（去 AI 味高亮）、五槽位模型（含独立变量分析槽位）与主动工具 UI（含 Tavily Key / `submit_reply` / `read_user_input`）、卡内正则/UI 模板查看器、配置批量 JSON 导入导出及 PNG/JSON/CHARX 导出、角色封面沉浸背景模式。
- **AI 生图（`/ai-image`）与独立创作画布（`/ai-canvas`）**：统一适配 20 家服务商及自定义实例，支持异步生图/任务取消、提示词增强、节点画布多图参考与服务端多人协作。
- **角色卡广场（`/characters`）与 AI 提示词库（`/ai-prompts`）**：兼容 SillyTavern V1/V2/V3 角色卡与内嵌世界书；提示词库内置精选包、思维导图视图与 `{{变量}}` 实时填空。

### 双模项目管理与 DevOps 托管（`/projects` & `/admin/projects`）
- **5 视图协作工作台**：融合既有系统模块与现代协同工作台，支持看板拖拽、列表批量操作、甘特图、里程碑/迭代燃尽图、`Ctrl+K` 命令面板、`C` 快速建任务、Checklist 全完成自动移列、DFS 依赖环检测、`@mention` 站内信、15 分钟到期巡检、`pm_` 只读公开进度页（`/share/:token`）与 JSON/CSV/Markdown 导出。
- **项目独立 AI 助手**：支持选择站点模型或独立 OpenAI 兼容端点（AES-256-GCM 加密 API Key），提供需求拆解、风险分析、排期建议、周报生成及离线规则回退。
- **GitHub 拉取部署与受控运行时托管**：异步 `spawn` clone/fetch/checkout 与白名单构建预设、SSE 实时部署/运行日志（敏感变量自动脱敏）、Commit 回滚、AES-256-GCM 加密环境变量（`dev`/`staging`/`prod`）、HMAC-SHA256 Webhook 验签、自动识别 Node.js / 静态站点及超管受控自定义命令、端口自动分配（`4100-4999`）与 `/projects/app/:key/` 双通道预览；未配置 OS 级隔离（独立容器或 Linux 低权限 `PROJECT_RUNTIME_UID`/`GID`）时，默认仅 `super_admin` 可触发代码部署、回滚与托管运行。
- **后台双 Tab 治理台（`/admin/projects`）**：统一管理协作项目与系统模块快照备份/事务还原，并支持安全重置。

### 全站手机端深度适配
- **全站响应与交互**：防横向溢出、`16px` 输入框防 iOS 缩放、`44px` 触控热区、`100dvh` + `visualViewport` 软键盘自适应、汉堡侧滑抽屉 + 底部 4-Tab 安全区导航栏、底部安全抽屉弹窗。
- **AI 工作区与后台表格适配**：`/ai-image` 工作台、`/ai-canvas` 横滑顶栏与「⋯ 更多」收纳菜单、`/ai-prompts` 底部抽屉、以及管理后台全部数据表格统一手机端卡片化布局（支持异步渲染 `MutationObserver` 自动标注 `data-label`）。

### 权限风控、后台运维与安全防护
- **69 项细粒度 RBAC 与分级审批**：七大分组、模块通配符、多级审批修改授权时长、到期自动撤权与站内信/顶栏/邮件三通道提醒。
- **5 模态 SVG 安全验证与限流无感挑战**：触发限流时自动推送图形验证（扭曲字符、滑块拼图、顺序点选、旋转角度、图形计数）+ 行为/PoW 校验，通过后签发 HMAC-SHA256 通行证继续访问。
- **服务器运维**：20 表数据库安全扫描与单事务去重、异步运行日志查看、ZIP 备份恢复、维护模式与 GitHub Releases 在线更新/回滚。
- **自动化 CI 质量门禁**：[`.github/workflows/ci.yml`](./.github/workflows/ci.yml) 在 Ubuntu + Node.js 22 环境自动执行 `npm ci`、`npm test`（182 用例）、ESLint、严格服务端 `no-unused-vars`/`no-undef` 检查与 `npm audit --omit=dev`。

---

## 技术栈

- **运行时 / 框架**：Node.js（最低 `>= 22.0.0`，适配 `better-sqlite3@13`）+ Express 4
- **视图 / 前端**：EJS + `express-ejs-layouts`、原生 JavaScript、CSS 变量双层主题引擎、Univer、ECharts、Quill、PWA
- **数据库与会话**：`better-sqlite3`（生产必备，开发可回退 `sql.js`）+ `SqliteSessionStore`（生产初始化失败 fail-closed 拒启）
- **安全与校验**：`bcryptjs`、AES-256-GCM 密钥存储、SVG 多模态验证码、TOTP 2FA（`totp_used_steps` 原子防重放）、双提交 CSRF、SSRF 安全抓取与云端/本地解耦、Zip-Bomb/Zip-Slip 预检、ESLint + `node --test` + GitHub Actions CI

---

## 项目结构

```text
wangzhan/
├── .github/workflows/ci.yml           # GitHub Actions CI 质量门禁（测试 / Lint / 依赖审计）
├── server/
│   ├── app.js                         # 兼容入口（转发至 peripheral/bootstrap/app.js）
│   ├── core/                          # 【底层依赖层】零业务逻辑基础设施
│   │   ├── framework/                 # FeatureRegistry 自动装配引擎（defineFeature）
│   │   ├── http/                      # app-shell、请求防呆原语、Brotli/Gzip 压缩、维护模式、日志中间件
│   │   ├── db/                        # SQLite 驱动、Schema（无 ALTER TABLE）、索引、Session 存储
│   │   ├── infra/                     # 缓存、监控、常量、密钥加解密、Token、验证码
│   │   ├── security/                  # RBAC 鉴权、CSRF、限流、上传目录直链保护
│   │   └── utils/                     # asyncHandler、safe-fetch、zip-safe、file-validator、sanitize-avatar、fs-safe 等
│   ├── features/                      # 【功能代码层】按域内聚，通过 feature.js 自动加载
│   │   ├── auth/                      # 登录/注册/2FA（原子防重放）/账号/安全验证/安装向导
│   │   ├── permissions/               # 权限申请/分级审批/到期巡检通知
│   │   ├── admin/                     # 管理后台（含 routes/settings-{backup,oauth}.js 拆分）
│   │   ├── ai-chat/                   # AI 聊天/角色卡/记忆/工作坊/模型路由（含 routes/ 子路由）
│   │   ├── ai-image/                  # AI 生图（20 家 Provider SSRF 隔离）/创作画布/提示词库
│   │   ├── content/                   # 文章/小说/页面/分享
│   │   ├── community/                 # 社区动态/私信/音乐
│   │   ├── office/                    # 在线文档/表格/演示文稿及导入导出引擎（含 routes/ 子路由）
│   │   ├── projects/                  # 双模项目管理/AI 助手/DevOps 部署/受控运行时托管
│   │   └── image-share/               # 图片分享站与媒体工具（含 routes/ 子路由）
│   └── peripheral/                    # 【外围接入层】
│       ├── bootstrap/app.js           # 精简 Express 启动壳
│       ├── api-v1/                    # 客户端统一 JSON API（/api/v1）
│       └── adapters/                  # OAuth、AI-SSO、主题同步、AI 独立网关、Mailer、LibreOffice
├── scripts/
│   └── new-feature.js                 # 一键新增功能模块脚手架（npm run new:feature）
├── docs/
│   ├── global-audit-remediation-report.md  # 全局安全审查与六轮整改报告
│   └── ai-chat-extension-rfc.md       # AI 聊天沙箱扩展机制 RFC
├── public/                            # 静态资源（CSS 主题与移动端适配 / JS / 图标 / PWA / vendor）
├── views/                             # EJS 视图模板（frontend / admin / auth / share / setup / partials）
├── tests/                             # 全站自动化测试套件（30 个测试文件，170 用例，已接入 CI）
├── data/
│   ├── office-docs/                   # >10MB 在线 Office 大文件存储目录
│   └── project-snapshots/             # 系统模块数据快照备份目录
├── deploy/projects/                   # 从 GitHub 拉取并托管运行的应用目录（部署时保留）
├── AGENTS.md                          # 协作开发与架构约定文档
├── CHANGELOG.md                       # 完整版本更新日志
├── cdn-config.js                      # CDN 分流与版本化缓存配置
├── ecosystem.config.js                # PM2 进程守护配置
├── package.json                       # 依赖与脚本清单
└── 部署指南.md                        # 生产环境与 Nginx 反向代理完整部署说明
```

---

## 快速开始

### 1. 安装依赖与开发启动

```bash
npm install
npm run dev
# 或 npm start
# 首次运行访问 http://localhost:3000/setup 完成初始化安装向导
```

### 2. 一键新增功能模块

```bash
npm run new:feature my-module
# 可选参数：--mount=/custom-path  --dry-run
# 自动生成 server/features/my-module/{feature.js,my-module.routes.js,my-module.service.js} 与 tests/my-module.feature.test.js
```

### 3. 生产部署（PM2 + Nginx）

完整步骤与 Nginx 反代配置请查阅 [部署指南.md](./部署指南.md)。

```bash
npm run pm2              # 生产模式启动（PM2）
npm run pm2:restart      # 重启服务
npm run pm2:logs         # 查看运行日志
npm run health           # 本地健康检查（http://localhost:3000/health）
```

---

## 环境变量说明

| 变量名 | 必填 | 说明 |
| --- | --- | --- |
| `NODE_ENV` | 生产是 | `development` 或 `production` |
| `PORT` | 否 | 服务监听端口，默认 `3000` |
| `SESSION_SECRET` | 生产必填 | 至少 32 位随机密钥，用于签名会话 Cookie（`this-web` 与 `this-web-ai` 共用） |
| `DATA_ENCRYPTION_KEY` | 推荐 | 敏感配置（SMTP/AI Key/OAuth/2FA）AES-256-GCM 加密密钥，缺省回退 `SESSION_SECRET` |
| `SITE_URL` | 否 | 对外站点根 URL（反代 HTTPS 场景推荐配置 `https://...`） |
| `TRUST_PROXY` | 否 | 位于 Nginx/Cloudflare 后设为 `1`，直连设为 `0` |
| `CDN_ENABLED` / `CDN_BASE_URL` | 否 | 开启静态资源 CDN 分流 |
| `OFFICE_IMPORT_MAX_MB` | 否 | 在线 Office 文件导入大小上限（MB），默认 `50` |
| `ALLOWED_LOCAL_AI_HOSTS` | 否 | 本地生图服务（ComfyUI `localSafeAxios`）主机白名单，默认 `127.0.0.1,localhost,::1` |
| `ALLOW_PRIVATE_AI_ENDPOINTS` | 否 | 仅对 AI 聊天/Ollama 生效；**不再**放宽云端 AI 生图 `safeAxios` SSRF 防护 |
| `PROJECT_RUNTIME_ISOLATED` | 否 | 声明已部署容器/隔离执行环境（`1` 时放开非超管受控部署运行） |
| `PROJECT_RUNTIME_UID` / `PROJECT_RUNTIME_GID` | 否 | POSIX 下托管项目子进程切换的低权限用户 UID/GID |
| `PROJECT_RUNTIME_MAX_MEMORY_MB` / `PROJECT_RUNTIME_MAX_PROCS` | 否 | 托管项目子进程堆内存上限（默认 `256` MB）与并发进程上限（默认 `5`） |
| `ALLOW_UNTRUSTED_PROJECT_RUNTIME` | 否 | 未配置隔离时仅 `super_admin` 可执行代码；严禁在无隔离宿主机上随意开启 `1` |
| `ALLOW_SQLJS_FALLBACK_IN_PROD` | 否 | 多进程生产环境**禁止开启**，仅限明确单进程应急场景 |

---

## 开发与校验命令

```bash
npm test                      # 运行全部自动化单元测试（30 个测试文件，170 用例）
npm run lint                  # 全站 ESLint 检查
npm run lint:server           # 仅检查服务端与脚手架代码
npm run lint:frontend         # 仅检查前端 public/js
npm run security:audit        # 依赖安全审计（CI 执行 npm audit --omit=dev）
```

> 所有合并到 `main` 分支的提交都会由 GitHub Actions CI（[`.github/workflows/ci.yml`](./.github/workflows/ci.yml)）自动执行上述测试、ESLint、严格服务端 `no-unused-vars`/`no-undef` 检查与生产依赖审计。

---

## 近期版本历史

- **v2027.01.02-3**：全站极简线性 SVG 图标体系升级与交互精修：新增零外部依赖的 Monochrome 内联 `.ui-icon` 基类并恢复后台侧边栏展开/折叠态图标位；前台顶栏与移动端底部导航全部升级为语义化线性 SVG（修正私信误标与底栏重复文字），清理 4 个遗留彩虹/粉紫渐变弹窗；后台侧边栏、顶栏、常用收藏、图钉与 `Ctrl+K` 命令面板完成图标闭环并修复明暗切换按钮空白；批量清理 30 个文件 91 处前导空格 UI 文案，修复 `presentation-editor.js` 属性粘连；`permission-apply.ejs` 搜索框增加 SVG 放大镜并将 11 处 `alert()` 升级为 Toast；108/108 EJS 编译、37/37 JS 语法、170/170 测试通过、ESLint 0 错误。
- **v2027.01.02-2**：全站大厂极简风格重构（选项 2，极致纯文字风格）：升级 `admin.css` / `style.css` / `smooth-controls.css`（清除粉紫与彩虹渐变表头及粗左边框、新增全局极简 Toast 与 `.status-dot`）；清除全部 `views/` 装饰性 Emoji（1,063 → 0，108/108 EJS 编译通过）与 `public/js/` 装饰性 Emoji（361 → 15）；删除权限申请与后台常驻说教式说明横幅，改为仅尝试操作时按需 Toast 反馈；170/170 测试通过、ESLint 0 错误。
- **v2027.01.02-1**：权限管理收口（方案 A，严格超级管理员专属）：将 `settings.manage`、`data.manage`、`projects.deploy` 纳入 `SUPER_ADMIN_ONLY_PERMS`，禁止前台申请与向非超管授予、拦截通配符/上位权限穿透、收口后台「系统与运维」侧边栏与 `projects.routes.js` 部署门控、启动幂等清理非超管存量授权与历史待审申请；新增 `tests/super-admin-only-perms.test.js`，170/170 测试通过、ESLint 0 错误。
- **v2026.12.30-3**：完成第二轮外部复查全部 P0–P2 修复（`devops.service.js` 与 `sys-runtime.service.js` 统一收口 `runIsolatedCommandAsync`、双层阻断 `PATH`/`NODE_OPTIONS`/`LD_*`/`GIT_*` 等保留环境变量、收紧 `isOsIsolationConfigured()` 校验非自身 UID 与真实容器信号；小说批量上传改为 `createBoundedDiskStorage` 流式实时总量限制 + `Content-Length` 预检；从 `OFFICE_EVAL_PREFIXES` 移除 `/share`；`scripts/new-feature.js` 默认生成带登录/权限/CSRF 校验的安全路由；新增 `tests/split-routes-auth.test.js` 真实 HTTP 回归测试），168/168 测试通过、ESLint 0 错误。
- **v2026.12.30-2**：完成外部审查 P0–P2 安全边界全量闭环（托管运行时 OS 隔离门控与资源配额、AI 生图云端/本地 SSRF 解耦、小说批量上传总量上限与全路径清理、生产 `createSharedSessionStore` fail-closed、2FA 原子防重放、RIFF WebP/WAV 魔数校验、请求体 50MB 白名单与 Stage-1 CSP 收紧）；拆分 `image-share`、`spreadsheet`、`ai-chat` 三大超大路由；放行 `tests/`、`scripts/`、`.github/` 并上线全绿 GitHub Actions CI（166/166 测试通过）。
- **v2026.12.30-1**：完成 5 轮全局安全审查与架构治理（运行时白名单、PRAGMA 防注入、会话实时吊销、`decryptStrict`、ReDoS 防护、`/uploads/novels/` 保护与三层查询优化、20 家 AI 生图 Provider 全量 `safeAxios` SSRF 封堵、Zip-Bomb 预检、魔数校验闭环、2FA 加密与持久化防重放、迁移包路径/内存防护、`settings.js` 子路由拆分、清理 11 个死文件与 22 处服务端未使用变量、依赖锁文件同步）。
- **v2026.12.28-1**：修复 `/projects` 下拉菜单 `z-index` 层级遮挡、去重启动壳重复挂载的限流器、修复 `/characters` 分类合并逻辑及 AI 画布/生图界面交互。
- **v2026.12.27-1**：端到端修复 AI 聊天长输出截断问题（上下文画像、Anthropic 驱动、流式链路与前后台配置）。
- **v2026.12.26-6**：修复 AI 聊天世界书面板展开与搜索体验及自由布局自定义交互样式。
- **v2026.12.26-5**：上游 HTTP 413 自动精简上下文重试与全链路中文错误提示。
- **v2026.12.26-4**：在线更新自动重启 AI 微服务 `this-web-ai`、全站角色卡导入统一收口与接口一致性修复。
- **v2026.12.26-3**：AI 聊天全链路 P0–P2 对标升级、动态上下文与实时世界书引擎、前后端设置项全面补齐。
- **v2026.12.26-2**：上线前沿双模项目管理平台（`server/features/projects/`、16 张 `pm_*` 伴生表、5 视图工作台、项目独立 AI 助手、GitHub 拉取部署与受控运行时托管、双通道预览及 `/admin/projects` 双 Tab 治理台）；修复后台重置弹窗透明遮罩卡死、静默禁用与原生弹窗拦截问题，补齐 CSRF 头、系统模块快照 UI 及 `DEPENDENT_TABLES` 遗漏子表；修复并现代化 `deploy.py` 与项目文档。
- **v2026.12.26-1**：完成项目三层架构（`server/core` / `server/features` / `server/peripheral`）物理重构与 FeatureRegistry 自动装配引擎，新增 `npm run new:feature` 一键脚手架；全面修复审计与全站复测问题（DOM XSS、路径穿越删文件、`limit=-1` 绕过分页、SSE 并发竞态、AI 内联生图与 Office 复制 Bug、`cdn-config.js` 旧路径、`new-feature.js` `asyncHandler` 导入、游客 `/characters/api/cards` 误返 401 及 `monitor.js` V8 `heap_size_limit` 误报警）；依赖安全漏洞清零（`0 vulnerabilities`），全量 99/99 单元测试与 51 页 / 20 接口登录态巡检全部通过。
- **v2026.12.22-1**：完成全站手机端适配与第二轮深度打磨（AI 工作区、前台常用业务页及管理后台全量表格统一卡片化）。
- **v2026.12.21-6**：AI 聊天控件统一透明度、浮动可用性修复与防遮挡引擎。
- **v2026.12.21-5**：全站 CSS 大厂极简重构、双层云端主题自定义引擎与管理后台全面升级。

> 更多历史版本详情见 [CHANGELOG.md](./CHANGELOG.md)。
