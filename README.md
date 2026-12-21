# this web

基于 **Node.js + Express + EJS + SQLite** 的一体化全栈网站与内容协作平台，集成前台内容展示、管理后台、AI 能力套件（多模型聊天 / 角色卡 / 生图 / 创作画布 / 提示词库）、在线 Office（文档 / 表格 / 演示文稿三合一协同编辑）、细粒度 RBAC 权限审批以及 `/api/v1` 客户端接口，单文件数据库开箱即用。

> 当前版本：**v2026.12.21-6** ｜ 许可证：[AGPL-3.0](./LICENSE) ｜ 版权声明：[NOTICE](./NOTICE) ｜ 部署详解：[部署指南.md](./部署指南.md)

---

## 核心功能一览

### 前台内容与社交

- **文章、小说与全文搜索**：支持 Markdown 富文本文章阅读、40+ 格式分片附件下载（单文件上限 200MB、断点续传）、小说章节目录阅读及全站搜索。
- **权限隔离与游客体验**：未登录游客与新注册用户默认仅开放主页与文章直查（`homepage.access` / `articles.access` / `articles.detail.access`）；社区动态及其子功能在无对应权限时严格隔离，不泄露正文或图片预览。
- **图片分享站（`/image-share`）**：独立图床与画廊体验，支持分类筛选、上传审核、收藏/评论及上传目录授权保护（`upload-protect`）。
- **社区动态与实时私信**：关注/粉丝流、站内通知与实时私信。
- **个人中心与合规页脚**：支持第三方 OAuth 绑定（GitHub / 微信 / QQ / 微博 / Google）、账号二次确认永久注销、合规 ICP 备案及公安联网备案警徽展示与自动跳转链接。

### 在线 Office（`/office` 三合一协同）

- **在线文档（Univer Docs）**：富文本编辑、页面排版视图与连续阅读视图切换、实时大纲导航、段落样式、自动生成与更新实测目录、页眉页脚（`{PAGE}`）、`40%–250%` 缩放与厘米标尺、导出 `.docx` / PDF。
- **在线表格（Univer Sheets）**：多 Sheet、公式函数、筛选、条件格式、数据验证、查找替换、超链接、ECharts 7 类可视化看板、批注/@提及/任务指派、AI 助手（公式/生成/清洗/分析/图表推荐）、`.xlsx` / `.csv` 导入导出。
- **演示文稿（自研幻灯片引擎）**：文本 / 形状 / 图片 / 表格四类元素、6 种版式、框选多选、层级对齐分布、撤销重做、备注栏、全功能全屏/演讲者视图放映、导出 `.pptx` / HTML / PDF。
- **统一底层与协同机制**：三大编辑器共用 [public/js/office-common.js](public/js/office-common.js) 公共底座（Toast / Modal / CSRF Fetch / 在线协作头像栏 / 页签切后台自动暂停轮询），3 秒防抖自动保存 + 乐观锁版本控制、历史版本快照恢复、大于 10MB 文档自动落盘（`data/office-docs/`，最大支持 500MB）、多格式 Office 文件导入与只读水印/防复制保护。
- **无登录只读分享（`/share/:token`）**：完整还原表格列宽/富文本/边框/合并格、文档纸张边距与分页、幻灯片交互放映，不支持下载。

### AI 能力套件

- **AI 生图（`/ai-image`）与独立创作画布（`/ai-canvas`）**：统一适配 20 家服务商及自定义平台实例，支持异步生图/任务取消、提示词增强、节点画布多图参考与服务端协作，支持一键分享至全站分享页或图片广场。
- **AI 聊天（`/ai-chat`）**：多模型热切换、RAG 知识库开关、长对话自动摘要与分支管理、流式输出、对话只读分享（含 `<think>` 折叠块与受控图片流）、外观主题云端持久化；完整角色扮演套件（用户人设 Persona、全链路宏引擎与安全掷骰、AI 回复编辑/单删 vs 回溯/对 AI 隐藏、内联 Swipe 与多开场白切换、RP 对话动作着色与 VN 沉浸模式、RPG 状态栏 HUD、自然群聊与静音控制、Assistant Prefill、长对话分页加载、MD/TXT/JSON 剧本导出、分角色 TTS 与世界书时序控制）；会话文件夹分组与跨会话全文搜索、模型能力徽标与测速、可视化世界书条目编辑与宏预览、分句队列 TTS 浮动播放条；以及角色卡默认头像、自定义/人设头像上传更换、角色卡与自定义对话背景（透明度/模糊度云端持久化）。
- **角色卡与世界书（`/characters` 角色卡广场）**：完整兼容 SillyTavern Character Card V1/V2/V3 与内嵌 `character_book`，支持游客只读浏览与登录后站内导入自用，内置官方种子卡与同名去重。
- **AI 提示词库（`/ai-prompts`）**：三级目录结构、思维导图视图、搜索高亮与一键复制。

### 权限风控、管理后台与服务器运维

- **69 项细粒度 RBAC 权限体系**：七大分组、模块通配符与层级映射（`X.manage` / `*.all`）、分级/三级审批流（对应管理员 → 上级管理员 → 超管终审）、行级子树数据隔离、晋升管理员仅默认授予 `permissions.approve`。
- **多元化安全验证与无感限流放行**：触发全局/登录/API 限流时不再直接拒访报错，自动推送图形安全验证（支持扭曲字符、滑块拼图、顺序点选、旋转角度、图形计数 5 类纯 SVG 验证 + 行为轨迹/轻量 PoW），校验通过签发 HMAC-SHA256 通行证继续访问原请求。
- **批量运维与数据库去重**：超管用户 CSV/Excel 批量导入（UTF-8/GBK 识别）与批量操作；全链路 20 表数据库重复数据安全扫描 + 自动备份后单事务合并去重，补建防重唯一索引。
- **后台 AI 管理与仪表盘**：`/admin/ai-chat` 提供脱敏模型回填编辑、一键启停/排序/批量测速、RP 默认策略、默认世界书时序透传、14 天本地时区 Token 趋势图、用户 Top 10、配额搜索与重置同步、以及非阻塞 Toast；后台仪表盘集成今日 AI 调用/Token 卡片、当前系统版本卡片与分类表重复数据体检直达入口。
- **服务器管理**：异步非阻塞运行日志查看与路径安全校验、全量/库/配置 ZIP 备份恢复与异步备份扫描、维护模式与 GitHub Releases 在线更新（支持 `-N` 修订号版本比较、优先下载 Release ZIP 附件并自动回退 zipball、6 阶段可视进度条与下载速度估算、运行态与敏感文件严格跳过、本地备份快照列表与一键回滚、持久化操作历史、重启后 `/health` 自动探测重连）。

---

## 性能与工程架构亮点

- **全站流式压缩与双向背压保护**：[server/middlewares/compression.js](server/middlewares/compression.js) 提供零依赖 Brotli / Gzip 流式压缩，支持大文件双向 `drain`/`pause`/`resume` 背压控制并保留下游 `express-session` `on-headers` 的 `Set-Cookie` 包装链。
- **公开静态资源快路径**：针对 `/css/`、`/js/`、`/fonts/`、`/vendor/`、`/pwa/`、`/assets/` 与根站点静态文件前置直出，跳过 Cookie/Session/CSRF/DB 查询开销（同时严格保留 `/uploads/` 的授权校验保护）。
- **SQLite 深度调优与内存有界化**：启用 `mmap_size = 128MB`、`STMT_CACHE_MAX = 1000` 预编译语句缓存、`SqliteSessionStore` 5s 读缓存 + 5m `touch` 写节流、RBAC 权限内存缓存（写库自动失效），并通过 `boundedSet` 防止模块级 `Map` 无限增长。
- **请求路径全面异步化**：运行日志检索、文件大小统计与备份列表扫描均采用 `fs.promises` 并发异步 I/O 与统一 `asyncHandler` 错误转发，避免阻塞主事件循环。
- **本地 HTTP 自适应 CSP**：仅在 HTTPS 请求或 `SITE_URL` 为 `https://` 时启用 `upgrade-insecure-requests`，兼顾生产反代安全与本地 HTTP 调试兼容。
- **数据库零迁移约定**：[server/config/db-schema.js](server/config/db-schema.js) 是全部表结构的唯一事实来源（`CREATE TABLE` 直接定义所有列，无 `ALTER TABLE` 增量迁移）；支持 `better-sqlite3`（原生优先）与 `sql.js`（WASM 自动回退）。

---

## 技术栈

- **运行时 / 框架**：Node.js（推荐 >= 18 / 兼容 Node 24+ 与 26）+ Express 4
- **视图 / 前端**：EJS + `express-ejs-layouts`、原生 JavaScript、CSS 变量主题体系、Univer（在线文档/表格）、ECharts、Quill、PWA
- **数据库与会话**：`better-sqlite3`（自动回退 `sql.js`）+ `SqliteSessionStore`
- **安全与校验**：`bcryptjs`、AES-256-GCM 密钥存储、SVG 多模态验证码、TOTP 双因素认证、双提交 CSRF Token、限流验证挑战、`npm run lint`（ESLint）

---

## 项目结构

```text
wangzhan/
├── server/
│   ├── app.js                         # 主站入口（压缩、静态快路径、Session、安全头、路由挂载）
│   ├── ai-service.js                  # 独立 AI 微服务入口
│   ├── config/                        # 数据库、缓存、会话存储、加解密、验证码、监控、Token
│   ├── middlewares/
│   │   ├── compression.js             # Brotli/Gzip 响应压缩（背压 + Set-Cookie 安全）
│   │   ├── auth.js                    # RBAC 鉴权与自动失效权限缓存
│   │   ├── rate-limiter.js            # 限流器（触发推送安全验证放行）
│   │   ├── security.js                # CSRF 双提交与 Origin 校验
│   │   ├── upload-protect.js          # /uploads/ 访问控制
│   │   └── ...
│   ├── routes/
│   │   ├── auth.js                    # 统一登录/注册/改密/注销认证
│   │   ├── security-challenge.js      # 限流验证签发与通行证核验
│   │   ├── share.js                   # Office / AI 对话 / 图片无登录分享
│   │   ├── spreadsheet.js             # 在线 Office（/office 与多类型分发 + 协同 API）
│   │   ├── admin/                     # 管理后台（用户、权限、系统更新、异步日志与备份）
│   │   └── api/                       # 客户端 JSON API（/api/v1）
│   ├── services/                      # AI 聊天/生图适配器、双因素认证、数据库去重等
│   └── utils/                         # 公共工具、asyncHandler、文档/表格 HTML 渲染、备案等
├── public/
│   ├── css/                           # 全站/后台/丝滑控件/Office 编辑器样式
│   ├── js/
│   │   ├── office-common.js           # 文档/表格/演示编辑器共享前端底座
│   │   ├── document-editor.js         # 在线文档前端
│   │   ├── spreadsheet-editor.js      # 在线表格前端
│   │   ├── presentation-editor.js     # 在线演示文稿前端
│   │   ├── captcha-widget.js          # 5 类纯 SVG 安全验证组件
│   │   ├── security-challenge.js      # Fetch/XHR 限流无感挑战拦截器
│   │   └── ...
│   ├── assets/                        # 站点静态图标（含公安备案警徽）与资源
│   ├── pwa/                           # PWA Manifest 与 Service Worker
│   └── vendor/                        # 本地打包第三方库（Univer / Quill / ECharts 等）
├── views/
│   ├── admin/                         # 管理后台 EJS 模板
│   ├── auth/                          # 统一认证页模板
│   ├── frontend/                      # 前台与 Office 编辑器模板
│   ├── share/                         # 分享详情模板
│   ├── partials/                      # 页脚备案、分享失效卡片、分享复制脚本等公共片段
│   └── setup/                         # 首次安装向导模板
├── data/office-docs/                  # >10MB 在线 Office 大文件存储目录
├── cdn-config.js                      # CDN 分流与版本化缓存配置
├── ecosystem.config.js                # PM2 进程守护配置
├── package.json                       # 依赖与脚本清单
├── 部署指南.md                        # 生产环境与 Nginx 反向代理完整部署说明
└── README.md                          # 项目说明文档（本文件）
```

---

## 快速开始

### 1. 安装依赖

```bash
npm install
```

### 2. 开发启动

```bash
npm run dev
# 或 npm start
# 首次运行后访问 http://localhost:3000/setup 完成初始化安装向导
```

### 3. 生产部署（PM2 + Nginx）

完整步骤与 Nginx 反代大文件/上传安全配置请查阅 [部署指南.md](./部署指南.md)。

```bash
npm run pm2              # 生产模式启动（PM2）
npm run pm2:restart      # 重启服务
npm run pm2:logs         # 查看运行日志
npm run health           # 本地健康检查（http://localhost:3000/health）
```

### 常用访问地址

| 模块 | 地址 |
| --- | --- |
| 前台首页 | `http://localhost:3000` |
| 用户登录 / 注册 | `http://localhost:3000/auth/frontend/login` ｜ `/auth/frontend/register` |
| 在线 Office | `http://localhost:3000/office` |
| 管理后台 | `http://localhost:3000/admin` |
| 社区动态 | `http://localhost:3000/community` |
| 图片分享 | `http://localhost:3000/image-share` |
| 角色卡广场 | `http://localhost:3000/characters` |
| AI 聊天 / 画布 / 生图 / 提示词 | `/ai-chat` ｜ `/ai-canvas` ｜ `/ai-image` ｜ `/ai-prompts` |
| 客户端 API | `http://localhost:3000/api/v1` |
| 初始化安装向导 | `http://localhost:3000/setup` |

---

## 环境变量说明

生产环境建议通过 `.env` 配置以下核心参数（完整部署示例见 [部署指南.md](./部署指南.md)）：

| 变量名 | 必填 | 说明 |
| --- | --- | --- |
| `NODE_ENV` | 生产是 | `development` 或 `production` |
| `PORT` | 否 | 服务监听端口，默认 `3000` |
| `SESSION_SECRET` | 生产必填 | 至少 32 位随机密钥，用于签名会话 Cookie |
| `DATA_ENCRYPTION_KEY` | 否 | 敏感配置（SMTP/AI Key/OAuth）AES-256-GCM 加密密钥，缺省回退 `SESSION_SECRET` |
| `SITE_URL` | 否 | 对外站点根 URL（推荐反代 HTTPS 场景配置 `https://...`） |
| `TRUST_PROXY` | 否 | 位于 Nginx/Cloudflare 后设为 `1`，直连设为 `0` |
| `CDN_ENABLED` / `CDN_BASE_URL` | 否 | 开启静态资源 CDN 分流 |

---

## 客户端 API（`/api/v1`）

`server/routes/api/` 为移动端、桌面端及第三方接入提供统一 JSON 接口，与网页端共用同一数据库与权限矩阵：

- `POST /api/v1/auth/login` 获取 30 天有效 Bearer Token（SHA-256 哈希存于 `api_tokens` 表，改密自动失效）。
- 用户端覆盖文章、评论、点赞、图片分享、小说章节、社区动态、站内私信与全文搜索。
- 管理端同步受管理员角色、细粒度权限及独立审计中间件约束。

---

## 开发与校验命令

```bash
npm run lint              # 全站 ESLint 检查
npm run lint:server       # 仅检查服务端代码
npm run lint:frontend     # 仅检查前端 public/js
node --test tests/phase1-hardening.test.js      # 核心压缩/快路径/缓存/会话/背压回归测试
node --test tests/phase2-4-refactor.test.js     # 认证/异步日志备份/OfficeCommon 回归测试
node --test tests/permissions-and-dedup.test.js # 全站权限与数据库去重测试
node --test tests/share-format.test.js          # 在线表格/文档/AI 分享格式测试
```

---

## 版本历史

### v2026.12.21-6 (2026-12-21)

**AI 聊天控件统一透明度、浮动可用性修复与防遮挡引擎**

- **统一全局控件透明度**：[ai-chat-layout.js](public/js/ai-chat-layout.js) 新增 `globalOpacity`（默认 `88%`，范围 `40%–100%`）并同步写入 `:root` 变量 `--ac-global-widget-alpha`，布局编辑条与 [ai-appearance.js](public/js/ai-appearance.js) 外观面板均提供滑块与「统一全部」按钮；[ai-chat.css](public/css/ai-chat.css) 消除输入栏外层包裹器与内层胶囊的双层背景叠加、移除 `.ac-panel-tabs` 不透明实色条，确保内部头像与图片 100% 清晰不透明。
- **浮动控件可用性修复**：抬高全部 9 个控件安全最小宽高；按控件类型配置独立 `overflow` 与 flex 布局（顶栏/输入栏下拉菜单不裁剪，消息/侧栏/面板内部独立滚动，浮动输入栏自适应撑满）；右侧面板浮动时自动取消 `collapsed`；顶栏隐藏时显示应急恢复胶囊 `#acLayoutRecoveryBtn`；`.ac-layout-handle` 改为 `position: absolute` 不再推挤按钮；修复宽屏顶栏标题与工具栏碰撞。
- **防遮挡与安全层级引擎**：浮动层 `z-index` 严格限制于 `30..69`（正常模式点击自动置前，打开输入栏菜单时临时抬升至 `85`）；新增 `resolveRectOverlap` 碰撞避让、「自动整理」一键零重叠排布、停靠态消息区安全留白（`--ac-dock-safe-top` / `--ac-dock-safe-bottom`）；`vn` 与 `floating` 预设改为视口动态计算（`1280×720` / `1440×900` / `1920×1080` 零重叠），刷新静态资源版本至 `v=20261221f`。

### v2026.12.21-5 (2026-12-21)

**全站 CSS 大厂极简重构、双层云端主题自定义引擎与管理后台全面升级**

- **大厂极简设计系统（Vercel / Linear 风格）**：重构 [variables.css](public/css/variables.css)（高对比 Slate 灰阶 + 科技蓝 `#2563eb` / 暗色 `#3b82f6` + 1px 细线边框 + 克制微影），完整覆盖暗色模式及圆角/密度/页宽/动效/背景/`editorial`/`glass` 等修饰符；原粉紫星光与糖果渐变完整收敛至 [anime-theme.css](public/css/anime-theme.css) 的 `:root[data-style-preset="anime"]` 下，可随时一键切回；精简前台顶栏（字体选择器收纳进外观抽屉）。
- **双层云端主题自定义引擎（零 `ALTER TABLE`）**：新增伴生表 `user_theme_prefs`、[site-theme.js](server/utils/site-theme.js)（配置规范化与自定义 CSS XSS 安全清洗）及 [theme-prefs.js](server/routes/theme-prefs.js)（`GET/PUT/DELETE /api/theme-prefs`）；新增 [theme-head.ejs](views/partials/theme-head.ejs) 覆盖 12 个公共/独立模板实现零闪烁首屏注入（Zero-FOUC）；[site-settings.js](public/js/site-settings.js) 升级为右侧滑出外观工坊抽屉（明暗/4 套预设/8 色板+HEX/圆角/密度/页宽/导航/字体与缩放/纯色·渐变·图片背景/动效/多方案槽位与 JSON 导入导出/个人自定义 CSS/云端防抖同步/跨标签页联动）。
- **管理后台全面升级与统一系统设置**：新增 [_settings-tabs.ejs](views/admin/_settings-tabs.ejs) 将 7 个设置子页收拢为顶部统一 Tab 栏（旧 URL 100% 兼容）；新增独立左右分栏实时预览「外观与主题工坊」（[settings-appearance.ejs](views/admin/settings-appearance.ejs)）；重构 [admin/layout.ejs](views/admin/layout.ejs)、[admin.js](public/js/admin.js) 与 [admin.css](public/css/admin.css)（可折叠侧边栏与分组、☆/★ 常用收藏云端同步、56px Sticky 顶栏面包屑 + `Ctrl+K` 权限感知全局模糊跳转、全后台暗色模式与 Quill 编辑器适配）；重构 [dashboard.ejs](views/admin/dashboard.ejs) KPI 卡片，清理 9 个后台页残留硬编码白底/粉紫背景，并将 `utils.js` 提前至 `<head>` 修复 `/admin/ai-chat` 的 `csrfFetch` 时序报错。

### v2026.12.21-4 (2026-12-21)

**AI 提示词库全面升级与第三方登录（OAuth / QQ）全链路修复**

- **AI 提示词库精选包与体验升级**：新增 [prompt-pack.js](server/services/prompt-pack.js)（6 大版块 × 12 分类 × 36 条 2026 精选高质量提示词，幂等自动导入并支持后台一键导入）；零 `ALTER TABLE` 新增伴生表 `ai_prompt_favorites`；前台支持浅色/暗色主题、收藏/最近筛选、`{{变量}}` 实时填空、多词全文检索（`Ctrl+K` / `/`）、`?prompt=<id>` 深链、一键发送到 AI 聊天（`/ai-chat?prompt=...`）与 AI 生图（`/ai-image?stay=1&prompt=...`），并修复评论提交 `X-CSRF-Token` 与静态资源缓存版本号（`v=20261221e`）。
- **第三方登录（OAuth / QQ）全链路修复**：[oauth.js](server/routes/oauth.js) 新增 `unwrapOAuthSecret` 拦截解密失败后透传的原始 `ENC:` 密文（根治 QQ 登录 `登录失败，请重试`）、`parseOAuthPayload` 兼容 JSON / QQ JSONP / QueryString 响应、统一 `params` / `URLSearchParams` 参数编码、补充 `15s` 请求超时、规范 `encodeURIComponent` 错误/取消跳转提示。

### v2026.12.21-3 (2026-12-21)

**修复系统更新 / 回滚 / 重启无法自动重启问题**

- **PM2 托管可靠重启**：按 `pm_id` 精准执行 `pm2 restart <pm_id>`（Windows 使用 `pm2.cmd`，带 `cwd`），并增加 2 秒主动退出兜底交由 PM2 `autorestart` 拉起，彻底解决因进程改名或 `PATH` 缺失导致的重启死锁。
- **裸 Node 消除 `EADDRINUSE`**：新增 `buildStandaloneRespawnScript`，通过 `detached` 延迟引导子进程等待旧 PID 完全退出并预留 300ms 释放端口后再拉起新进程；同步兼容 `systemd`（`INVOCATION_ID`）自动拉起。
- **前端重连轮询修复**：移除 `waitForServerReconnect` 中过早刷新旧进程的 `attempts >= 5` 误判，确保真正检测到新进程 `startedAt` 变化或断连恢复后再刷新页面。

### v2026.12.21-2 (2026-12-21)

**布局编辑收编入外观菜单 & Q&A 使用指南扩充至 93 条**

- **外观菜单集成自由布局开关**：将原顶栏 `#acLayoutEditBtn` 移入「外观」菜单底部「页面布局」行（仅 `/ai-chat` 显示）；点击开启自由布局编辑并收起外观面板，再次点击关闭编辑并保存，`ac-layout-editing-change` 实时同步文案与高亮状态；刷新静态缓存版本至 `v=20261221d`。
- **Q&A 使用指南扩充**：新增 15 条实战场景与排障 Q&A（累计 **93 条 / 14 分类 / 19 条故障排查**），覆盖外观与自由布局、头像与对话背景、AI 生图双工作区与创作画布以及常见排障，新增 `layout` / `appearance` / `bg` / `image` / `canvas` 深链别名。

### v2026.12.21-1 (2026-12-21)

**修复 AI 聊天自定义布局套件与自定义图片/背景图展示冲突**

- **全屏背景与透明防遮挡**：将自定义背景图升级为 `body.ac-has-chat-bg::before`（`fixed; inset: -18px`），清空 `.ac-shell` / `.ac-main` / `.ac-messages-wrap` / `[data-ac-bg] .ac-messages` 实色底，确保浮动布局下背景图完整铺满、边缘不露白边。
- **非破坏性控件透明度**：[ai-chat-layout.js](public/js/ai-chat-layout.js) 改走 CSS 变量 `--ac-widget-alpha` + `.ac-widget-translucent` 半透明毛玻璃底色，不再连带淡化头像、角色立绘、上传图片与 AI 生图。
- **灯箱层级与透明度范围**：`.ac-lightbox` `z-index` 提升至 `1300`（高于布局编辑栏 `1200`）；`bg_opacity` 上限放宽至 `85%` 并刷新资源缓存版本号（`v=20261221c`）。

### v2026.12.21 (2026-12-21)

**`this web` 品牌焕新、AGPL-3.0 规范化、AI 生图双工作区与创作画布全面对标主流升级**

- **品牌更名与开源协议**：项目整体更名为 **`this web`**（包名 / PM2 进程名 `this-web`、`this-web-ai`）；[LICENSE](./LICENSE) 升级为 FSF 官方纯净版 **AGPL-3.0 (`AGPL-3.0-or-later`)**，新增 [NOTICE](./NOTICE) 集中声明版权与 18 个核心第三方依赖协议。
- **AI 聊天自由布局与生图设置互通**：新增 [ai-chat-layout.js](public/js/ai-chat-layout.js)（9 控件自由拖拽/缩放/显隐、17 子控件显隐排序、12px 网格对齐线、4 套预设/自定义槽位/JSON 导入导出）；聊天生图 API 设置弹窗与 `/ai-image` 100% 共享服务商与加密 Key。
- **AI 生图双入口引导与标准工作台 (`/ai-image`)**：首次进入双卡片引导与默认页自动直达（`?stay=1` 防循环）、21 家 API Key 收纳弹窗、可视化比例×清晰度、提示词积木/草稿/AI 优化撤回、拖拽与 `Ctrl+V` 参考图、3 任务并发队列、配方模板、原比例瀑布流/方形网格/列表三视图画廊、一键做同款/变体/设参考图/发画布/设聊天背景、复制图片与批量下载、增强灯箱（`←/→` 切图与 i2i 前后滑块对比）。
- **AI 创作画布 (`/ai-canvas`) 对标主流**：新增 [ai-canvas-pro.js](public/js/ai-canvas-pro.js)（5 套工作流模板库、`Ctrl+K` 命令与节点定位面板、双图滑动对比、一键「生成变体」与「4 风格对比矩阵」）；引擎新增 `group` 分组框（联动拖动与缩放）与 `note` 5 色评审便签、精简独立顶栏视野、画布 ⇄ 标准工作台双向互通。
- **零 `ALTER TABLE` 持久化**：新增伴生表 `ai_user_layout_prefs`、`ai_user_image_prefs`、`ai_user_image_ui_prefs`、`ai_image_record_flags`、`ai_user_image_presets`。

### v2026.12.20-1 (2026-12-20)

**Token 消耗优化、双维度配额与 Q&A 使用指南全面升级**

- **双维度配额与历史 Bug 修复**：零 `ALTER TABLE` 新增伴随表 `ai_token_quota`（[db-schema.js](server/config/db-schema.js)、[quota.js](server/services/ai-chat/quota.js)），彻底分离「次数配额」与「Token 配额」；修复此前将 Token 误写入 `ai_quota.total_used` 的单位 Bug，并在旧库首次读取时自动迁移自愈脏数据；支持配置每日/累计 Token 限额（`0` 表示不限）。
- **省流降耗引擎与精准 Usage 统计**：
  - [context.js](server/services/ai-chat/context.js)：历史消息组装时自动剥离旧轮 `<think>...</think>` 思考块（不改动数据库原文），上线三档省流模式（`省流 economy` / `均衡 balanced` / `完整 full`）；
  - [provider.js](server/services/ai-chat/provider.js)：统一归一化 `cached_tokens` / `reasoning_tokens`；对不支持 `stream_options.include_usage` 的端点自动缓存 30 分钟并透明降级重试；新增 `resolveUtilityModel`（后台可配置 `ai_utility_model` 让命名/总结/预测走低价轻量模型，自有 API 会话保持使用用户自有模型）；
  - [memory.js](server/services/ai-chat/memory.js) & [index.js](server/services/ai-chat/index.js)：跨自动续写 pass 累加真实 usage 并回退估算 `reasoning`；收紧预测建议与记忆摘要 token 上限；
  - [routes/ai-chat.js](server/routes/ai-chat.js)：修复 `continue` / `impersonate` / `swipe-regenerate` 的 Token 统计与累加，`context-preview` 支持 `?mode=`，新增 `GET /ai-chat/api/token-stats`。
- **前后台 Token 可视化**：前台顶栏 `#acConvTokens` 升级为可点击胶囊打开 `#acTokenModal`（上下文预算进度条、输入/输出/缓存/总计卡片、三档模式切换与一键压缩），修复流式完成后 `input_tokens`/`output_tokens` 不即时刷新 Bug 并计入附件预估；后台 [routes/admin/ai-chat.js](server/routes/admin/ai-chat.js) 与 [admin/ai-chat.ejs](views/admin/ai-chat.ejs) 新增全站 Token KPI 概览、按模型消耗排行与双维度配额编辑表。
- **Q&A 使用指南全面重构**：抽离独立模块 [public/js/ai-chat-help.js](public/js/ai-chat-help.js)（`window.AiChatHelp`），扩充至 **69 条不重复 Q&A（11 个分类）**，新增 `Token 与省流`、`多模态与预览`、`效率与快捷键` 及 **15 条 `故障排查`（失败与报错）** 专题；支持分类计数、多词检索、安全 `<mark>` 关键词高亮、搜索自动展开前 2 条、`NEW`/`排障` 徽标、全部展开/收起与深链别名跳转（`?help=plaza|token|troubleshoot|new|shortcuts`）。

### v2026.12.20 (2026-12-20)

**AI 对话工作台大厂极简风重构与多模态/交互效率全面升级**

- **大厂极简（editorial）默认风格重构**：[ui-prefs.js](server/services/ai-chat/ui-prefs.js) 与 [ai-appearance.js](public/js/ai-appearance.js) 新增 `editorial` 气泡选项并设为默认（保留 `glass` / `wechat` 等旧预设兼容）；重塑 [ai-chat.ejs](views/frontend/ai-chat.ejs) 与 [ai-chat.css](public/css/ai-chat.css)，提供可折叠左侧边栏、52px 极简顶栏、默认收起的右侧高级面板、居中悬浮胶囊输入栏、欢迎页动态问候与 4 张快捷引导卡片，并将「我的 API 模型配置」收纳至独立弹窗 `#acMyModelsModal`。
- **零 `ALTER TABLE` 数据库迁移**：复用既有 `ai_conversations.status` 与 `ai_messages.{is_pinned, quoted_message_id, reasoning, gen_info}`，完整保留 SillyTavern/RP-Hub 角色卡、世界书、群聊、分支、滑动、记忆/RAG、正则与 TTS 能力。
- **多模态附件与安全隔离**：新增 `POST /ai-chat/api/attachments` 与 `GET /ai-chat/api/attachments/:filename`（魔数校验 PNG/JPG/GIF/WEBP、≤5MB、私有目录所有者隔离、`nosniff`），支持图片/代码文本文件上传、`Ctrl+V` 粘贴截图、全窗拖拽与灯箱预览；[context.js](server/services/ai-chat/context.js) 构建 OpenAI Vision `content[]` 数组并精确计入图片 token，[regex.js](server/services/ai-chat/regex.js) 保护多模态分片。
- **高阶渲染与 Artifact 实时沙盒**：新增 [public/js/ai-chat-artifacts.js](public/js/ai-chat-artifacts.js)（`window.AiChatRenderer`），支持流式增量 Markdown（自动闭合未完成代码块围栏）、`<think>...</think>` 折叠计时、KaTeX 数学公式与 Mermaid 图表按需懒加载、超长代码块折叠与复制反馈，以及 HTML/SVG/Mermaid 右侧沙盒 iframe 实时预览抽屉。
- **对话管理与效率套件**：新增 [public/js/ai-chat-enhance.js](public/js/ai-chat-enhance.js)（`window.AiChatEnhance`），上线会话时间分组（置顶 / 今天 / 昨天 / 最近 7 天 / 更早）、会话置顶（`POST /ai-chat/api/conversations/pin`）、首轮静默自动命名（`POST /ai-chat/api/conversations/auto-title`，不扣配额）、内联重命名、消息引用回复与定位高亮、消息收藏（`POST /ai-chat/api/messages/pin`）、`Ctrl+F` 会话内搜索、`Ctrl+K` 全局命令面板、`/` 斜杠快捷指令、Web Speech 语音输入与生成速度（`tok/s`）展示。
- **关键修复**：调整 [utils.js](server/services/ai-chat/utils.js) 中 HTTP 400 多模态错误提示顺序，避免被 `/model/i` 规则误报为「模型不存在」；修复 `#acSend` 圆形发送按钮 SVG 箭头被旧 `padding` 挤压不可见、桌面端误显移动端 `#acMenuBtn` 以及 `#acMyModelsModal` 弹窗内 9 列网格挤压输入框问题。

### v2026.12.14 (2026-12-14)

**全面性能优化、深度去重重构与核心稳定性修复**

- **Phase 1 — 性能底座与并发保护**：新增零依赖 Brotli/Gzip 流式压缩中间件（[compression.js](server/middlewares/compression.js)）、公开静态资源免 Session 快路径、SQLite `mmap_size = 128MB` + 1000 条语句缓存、`SqliteSessionStore` 读缓存与 5 分钟 `touch` 节流、RBAC 写库自动缓存失效、消除权限与角色统计 N+1 查询，全站定时器 `.unref()` 与模块缓存有界化（`boundedSet`），清理死代码（`content-security.js`）并收敛 18 个后端文件的公共辅助函数至 [common.js](server/utils/common.js)。
- **Phase 2 — 后端去重与异步 I/O 改造**：收拢重构 [auth.js](server/routes/auth.js) 认证与注销路由，减少千余行重复分支；将 [server-logs.js](server/routes/admin/server-logs.js) 与 [backup.js](server/routes/admin/backup.js) 热路径的文件/目录扫描全部改造为 `fs.promises` + `asyncHandler` 异步非阻塞实现，统一分页解析 `parsePagination`。
- **Phase 3 — 在线 Office 前端共享底座**：抽离 [public/js/office-common.js](public/js/office-common.js) 统一承载在线文档、在线表格与演示文稿三套编辑器的公共工具、弹窗、Toast、协作栏与轮询控制（含后台页签自动休眠轮询）。
- **Phase 4 — 分享视图公共组件抽离**：新增 [share-office-gone.ejs](views/partials/share-office-gone.ejs) 与 [share-copy-script.ejs](views/partials/share-copy-script.ejs) 供三大分享页复用。
- **关键运行期 Bug 修复（浏览器端到端实测发现并根治）**：
  - 修复压缩中间件大文件（>16KB 静态资源）未转发 `drain` 事件引起的流式背压死锁；
  - 修复压缩中间件还原 `res.writeHead` 覆盖 `express-session` `on-headers` 包装链导致登录成功丢 `Set-Cookie` 的问题；
  - 修复本地纯 HTTP 环境无条件发送 CSP `upgrade-insecure-requests` 导致同源请求报 `net::ERR_SSL_PROTOCOL_ERROR` 的问题。
- **文档与发版**：全面重写 [README.md](README.md)，版本号统一更新为 `v2026.12.14` 并打包上传 GitHub Release。

### v8.38.1 (2026-12-09)

- 修复在线表格分享 `<colgroup>` 列宽对齐/富文本/换行策略/合并格边框与 Excel 日期格式化、在线文档原生 `\r` 分段与排版视图默认显示、AI 对话分享 Markdown/代码块/折叠思考与受控图片流。

### v8.38.0 (2026-12-09)

- 完成全站 69 项 RBAC 权限名对齐与最小默认权限收口（游客仅开放主页/文章直查，晋升管理员默认仅授 `permissions.approve`），严格隔离无权用户的社区/预览与上传直链，上线 20 表自动备份单事务数据库去重与唯约束补建。

### v8.37.0 – v8.37.1 (2026-12-09)

- 限流触发无感图形验证码放行与 5 类纯 SVG 安全验证、`beian-police.png` 合规 ICP/公安联网备案自动跳转及全站控件丝滑优化。

### v8.36.2 – v8.36.3 (2026-12-02)

- 全站 XSS/CSRF/SSRF/越权与备份恢复完整性加固，修复 AI 独立域名分享并上线 AI 创作画布分享能力。

---

## 开源协议

本项目采用 **[GNU Affero General Public License v3.0 (AGPL-3.0-or-later)](./LICENSE)** 开源协议，版权与第三方依赖声明详见 **[NOTICE](./NOTICE)**。

- **自由使用、学习与修改**：你可以自由复制、修改和分发本项目代码，前提是衍生作品同样以 AGPL-3.0 协议开源。
- **网络服务开源义务（第 13 条）**：如果你修改本项目并将其部署为对外提供访问的在线服务，必须向所有交互用户提供获取对应修改后完整源代码的方式。
