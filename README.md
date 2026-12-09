# Website with Admin（网站管理系统）

一个基于 Node.js + Express + EJS 的网站管理系统，集成前台展示、管理后台、AI 能力（生图/聊天/提示词）与客户端 API 接口层，SQLite 单文件数据库，部署简单、开箱即用。

> 当前版本：v8.38.1 ｜ 许可证：[GPL v3](./LICENSE)

## 功能特性

### 前台功能

- 文章展示与阅读（Markdown 支持），文章附件下载（zip/rar/7z/exe/apk 等 40+ 格式，单文件最大 200MB，分片断点续传）
- 图片分享（上传/浏览/分类/评论/收藏，审核制）
- 小说阅读（章节管理）
- 用户注册与登录（AJAX 无刷新、失败图形验证码、30 天会话保持、登录后跳回来源页）
- 个人中心（第三方账号绑定：GitHub/微信/QQ/微博/Google）、站内信、实时私信
- 社区动态（关注/粉丝/动态流/内容聚合浏览）
- AI 提示词库（板块/分类/提示词三级结构、思维导图、搜索高亮、一键复制、评论）
- AI 生图（20 家服务商统一适配 + 可自定义平台实例、图生图、风格预设、提示词优化、异步生成与任务取消、历史记录、一键分享）
- AI 创作画布（独立通道 `/ai-canvas`：节点画布、自定义分辨率、多参考图、服务端项目与协作、只读分享链接）
- AI 聊天（多模型切换、**填写 API Key 自动获取模型列表**、角色扮演、**角色卡（完整兼容 SillyTavern / RP-Hub 的 Character Card V1/V2/V3：description/personality/scenario/first_mes/mes_example/alternate_greetings/post_history_instructions/creator_notes 全字段，导入时自动抽取并部署内嵌世界书 `character_book`，创建同名去重）**、知识库 RAG（会话级开关）、长对话记忆与自动摘要、流式输出、会话编辑与重新生成、对话分支、**世界书（常驻注入/多关键词触发/近条扫描/默认模板一键导入；角色卡内嵌世界书随卡保存，用卡新建会话时弹窗预览、默认全选、可取消勾选后注入）**、**外观自定义（主题色/强调色/字体/字号/行高/气泡样式/头像形状/密度/背景/宽屏/动效，仅作用于 AI 聊天页与角色卡广场，登录账户云端持久化、游客本地记忆）**、个人配额）
- **角色卡广场**（`/characters` 独立页面）：游客可只读浏览全部公开卡与官方卡的列表/详情，登录后一键导入到自己名下使用；用户可分享自建卡到广场（生成 `share_token` 与深链 `?card=token`）、随时下架；**从广场导入他人分享的卡仅限站内自用，不可再次分享、不可导出（防内容外溢）**；内置约 100 张官方种子卡（联网抓取并人工筛选，全部 SFW，标注来源 URL / 作者 / 版权许可，首次安装幂等播种）
- 内容分享链接（图片 / AI 生图 / AI 聊天会话一键生成，无需登录即可查看；「我的分享」分页管理，支持停用 / 启用 / 取消，取消后链接立即失效）
- **在线Office**（`/office` 统一入口，三大编辑器基于 Univer / 自研幻灯片引擎）
  - **在线文档**（Univer Docs）：富文本文档编辑、实时协同（在线协作者头像 + 增量轮询）、自动保存（3 秒防抖 + 乐观锁整档保存）、历史版本快照与恢复、批注评论、分享链接、文档级权限、AI 助手（润色 / 续写 / 翻译 / 总结）；页面视图按页面设置真实分页（纸张/方向/边距/分栏/起始页码、页眉页脚 `{PAGE}` 占位符、40%–250% 缩放与 cm 标尺）；阅读视图连续排版可调字号与页宽；大纲窗格按标题层级导航并跟随滚动；段落样式面板一键设为标题；一键生成目录并实测每条页码（再次点击即更新）；打印 / 服务端导出 PDF 与页面视图同一套分页结果；.docx 导入保留表格、图片、超链接、页眉页脚，导出保留样式、表格、图片、超链接与目录域
  - **在线表格**（基于 Univer 全新重构：多 Sheet、公式与函数、筛选、数据验证、查找替换、条件格式、超链接；实时协同编辑（4 秒增量同步 + 乐观锁整档保存、在线协作者头像与编辑状态）；批注 / @提及 / 任务指派、历史版本快照与恢复；图表看板（ECharts 柱 / 折 / 饼 / 散点 / 面积 / 雷达 / 组合）；AI 助手（公式生成 / 表格生成 / 数据清洗 / 分析报告 / 智能图表推荐）；CSV / Excel 导入，自动识别中文编码与分隔符；xlsx / csv 导出；分享链接与 iframe 嵌入（只读）；文档级权限：查看 / 评论 / 编辑 / 下载 / 创建副本，权限申请与审批、站内通知、文档锁定）
  - **演示文稿**（自研幻灯片引擎）：文本 / 形状 / 图片 / 表格四类元素、6 种版式、旋转与透明度、层级对齐分布、框选多选、复制粘贴、撤销重做、备注栏；幻灯片缩略图导航、自动保存与协同轮询、历史版本、分享与权限；全功能放映（全屏、切页动画、跳页面板、黑屏白屏、画笔 / 荧光笔 / 激光笔标注、总计时与排练计时、自动放映与循环、演讲者视图、隐藏页、超链接跳转）；导出 .pptx / 放映版 .html / 打印存为 PDF
  - **大文件支持**：>10MB 文档自动落文件系统（`data/office-docs/`），SQLite 仅存路径，支持最大 500MB
  - **全格式导入**：`.xlsx / .xls / .csv` → 表格，`.docx / .doc` → 文档，`.pptx / .ppt` → 演示文稿；docx 保留标题层级（含中文样式名）与加粗/斜体/颜色/字号/列表，pptx 按幻灯片尺寸等比换算坐标，保留字号、对齐、颜色、背景、图片、表格、形状（含带文字的形状）、备注、超链接、切页动画与隐藏页；旧版 `.doc / .ppt` 在装有 LibreOffice 的服务器上自动转换后导入；导入体积由 `OFFICE_IMPORT_MAX_MB` 控制（默认 50MB），同一时刻单任务解析
  - **类型管理**：`doc_type` 列区分三种类型，列表页按类型筛选，旧链接 `/spreadsheet` 自动重定向兼容
- 用户个人主页、权限申请系统、全文搜索、账号注销（密码 + 协议勾选 + 确认文字双重确认，绑定邮箱且 SMTP 可用时二次邮箱验证码；注销后账号永久禁用不可恢复；超级管理员禁止自行注销）

### 管理后台

- 仪表盘数据统计、用户管理（角色/权限/禁用；**已自行注销账号仅可删除，不可重新启用**；关键词/角色/状态筛选 + 分页；超管可指定每个用户的对应上级管理员）
- **用户批量导入**（超管）：CSV / Excel（xlsx、xls）上传，自动识别 UTF-8/GBK 编码，支持用户名/密码/邮箱/角色/上级管理员/权限六列（中英文表头均可）；权限列用逗号或分号分隔权限键（如 articles.view, image-share.upload），逐行校验权限键真实存在，不存在的权限使该行导入失败；逐行校验（用户名≥3字符、密码≥8位、查重），同文件内可互相指定上级；导入结果即时反馈成功/失败数与逐行失败原因，全部导入记录可追溯（导入历史含失败明细）
- **用户批量管理**（超管）：用户列表勾选批量操作（批准启用 / 禁用 / 删除 / 改角色 / 指定上级），单次 ≤200 人、逐项独立容错与审计；与单用户路由共用同一套越权保护（self 保护 / 角色层级 / 注销账号锁定 / 至少保留一名活跃超管），批量删除每用户独立事务，单用户失败不拖垮整批
- 文章管理（Quill 富文本 + 附件上传）、评论管理（审核/删除）
- 图片分享管理（批量审核/删除/分类/可信用户/评论）
- 分享链接管理（`shares.manage` 权限：查询全部用户分享，停用 / 启用 / 取消，取消后链接立即失效）
- AI 提示词管理（三级 CRUD + CSV 批量导入导出）
- AI 生图管理（服务商配置、密钥加密存储、每日限额、生成记录）
- AI 聊天管理（模型/角色/知识库/世界书/配额配置；**超级管理员角色卡治理**：`/admin/ai-chat/roles/all` 全量查询所有用户的角色卡（按来源类型/官方/已分享筛选 + 统计聚合），可查看详情、强制下架分享、提升/取消官方卡、强制删除，全部操作写活动日志）
- 小说管理、项目管理、媒体管理、页面管理、站内信管理
- **权限管理**：69 个细粒度权限点、七类分组（前端访问 / 内容管理 / 社区与消息 / 图片分享 / AI 应用 / 在线表格 / 系统管理）+ 高危标记（🔴 27 项：账号 / 权限 / 设置 / 数据 / 批量删除类）；匹配规则支持模块全权（X.manage 覆盖模块内全部子权限）、通配符与 `.all` 层级、权限过期自动失效；**分级授予 / 撤销**——基础权限持 `permissions.manage` 即可操作，高危权限（🔴）仅超级管理员可授 / 撤，perm_key 防伪造校验，全程审计（高危操作标注）；**超高危权限（☣ 9 项核心治理类：账号 / 权限 / 设置 / 数据）申请走三级审批链**：对应管理员 → 上级管理员 → 超级管理员终审，仅超管可授 / 撤；**未登录与新用户默认权限 = 仅开放主页与文章公开查询（`homepage.access` / `articles.access` / `articles.detail.access`）**，社区及其他子功能无对应权限时禁止查看与预览，其余权限按需申请 / 授予；**行级数据权限**——非超管管理员仅能查询 / 管理自己及下级（直接 / 再下级）树内用户，无法查看同级、上级或其他分支用户（用户列表、权限矩阵、审批记录同范围），超管全量；**自动创建 / 晋升管理员按最小权限集授予**（仅默认授予权限审批权 `permissions.approve` 与公开基础访问，其余权限均需自行申请）；操作日志（多维度筛选）
- **权限二级审批流**：基础权限 = 对应管理员审批 → 系统自动确认生效；高危权限（用户/权限/设置/数据管理类，或管理员申请任意 .manage 权限）= 对应管理员审批 → 其上级终审后生效；未指定对应管理员时由超级管理员兜底审批，已指定后超管不可越级；审批状态全程跟踪（待审批/一级通过/二级待审/已批准/已拒绝 + 审批链展示），站内通知实时提醒审批人与申请人
- **我的审批**（管理员/超管）：集中处理自己作为指定审批人的待办申请
- 后台侧边栏按当前路径正确高亮，用户管理 ↔ 权限管理两页支持用户联动查询（一键跳转定位高亮）
- **在线Office管理**（原「在线表格管理」：列表新增类型列 📄/📊/📽️，创建表单支持选择文档 / 表格 / 演示文稿三种类型；重命名 / 删除、全格式 Office 单文件导入（xlsx/xls/csv/docx/doc/pptx/ppt）、Excel 多 Sheet 批量导入自动建表、旧 Luckysheet 数据一键迁移 Univer、权限审批与授权管理、分享统计）
  - 文件级权限模型：所有表格默认私有（仅创建者与管理员可见），其他用户需在列表页或表格内申请「只读查看」，由创建者/管理员审批（申请、审批、撤销全量审计日志）
  - 只读用户（permLevel=1）启用内容保护：禁止文本选择 / 复制快捷键 / 右键 / 打印 / 拖拽，失焦自动遮罩，PrintScreen 按键清剪贴板，叠加用户名水印溯源；导出接口对只读用户返回 403
  - 公开分享页仅在线只读（禁下载），同样启用防复制保护与「只读分享」水印
- 系统设置（基础/SMTP/协议/弹窗）

### 服务器管理

- **备份管理**：完整备份 / 数据库备份 / 配置备份，支持恢复与下载（ZIP）
- **服务器维护**：维护模式一键开关、清除缓存、清理临时文件、优化数据库（VACUUM）、**全链路数据库重复数据扫描与自动备份后单事务安全去重**、按时间范围清理活动日志、系统信息面板（服务器状态/数据库大小/存储/缓存命中率）
- **系统更新**：从 GitHub 检查更新、自动下载部署、安装前自动备份可回滚、跨平台支持（Windows/Linux）

## 技术栈

- **后端**：Node.js + Express
- **模板引擎**：EJS + express-ejs-layouts（按路径自动切换布局）
- **数据库**：SQLite（优先 better-sqlite3 原生驱动 13.0.3，回退 sql.js WASM；会话数据持久化存储，Node 24 兼容）
- **前端**：原生 JavaScript、CSS（变量系统 + 暗色模式）、Quill 富文本编辑器、PWA
- **进程管理**：PM2（生产模式）
- **安全**：bcryptjs、AES-256-GCM 加密、SVG 验证码、TOTP 双因素认证、CSRF 双提交 Cookie、密码强度策略、操作审计
- **AI 能力**：AI 生图（20 家服务商 + 自定义平台实例）、AI 聊天（OpenAI 兼容多模型 + RAG 知识库）、AI 提示词优化
- **客户端 API**：`/api/v1` JSON 接口层（Token 鉴权 + 细粒度权限，与网页端共用数据库）

## 项目结构

```
wangzhan-注释版/
├── server/                          # Express 后端
│   ├── app.js                       # 应用入口（中间件栈 + 路由挂载）
│   ├── config/                      # 配置模块
│   │   ├── activity.js              # 操作活动日志
│   │   ├── app-root.js              # 应用路径解析
│   │   ├── cache.js                 # 内存 LRU 缓存
│   │   ├── captcha.js               # SVG 图形验证码
│   │   ├── constants.js             # 项目常量
│   │   ├── crypto-secure.js         # AES-256-GCM 加解密
│   │   ├── database.js              # SQLite 连接管理与编排
│   │   ├── db-helpers.js            # 查询辅助函数
│   │   ├── db-indexes.js            # 索引与唯一约束创建
│   │   ├── db-schema.js             # 表结构定义（CREATE TABLE 单一事实来源）
│   │   ├── db-seed.js               # 默认数据播种
│   │   ├── mailer.js                # SMTP 邮件发送
│   │   ├── monitor.js               # 系统资源监控
│   │   └── tokens.js                # API Token 管理
│   ├── middlewares/                 # 中间件
│   │   ├── activity-logger.js       # 全局操作日志
│   │   ├── api-access-logger.js     # /api/v1 访问日志
│   │   ├── api-auth.js              # API Token 鉴权 + 细粒度权限
│   │   ├── auth.js                  # 认证授权
│   │   ├── maintenance.js           # 维护模式
│   │   ├── rate-limiter.js          # 内存限流器
│   │   ├── security.js              # 安全中间件（CSRF/Origin/Nonce）
│   │   └── upload-protect.js        # 上传目录访问保护
│   ├── routes/                      # 路由
│   │   ├── account.js               # 账号管理
│   │   ├── ai-image.js              # AI 生图路由（自 frontend.js 拆分）
│   │   ├── auth.js                  # 认证（含 OAuth）
│   │   ├── community.js             # 社区互动（关注/通知/动态）
│   │   ├── content.js               # 内容增强
│   │   ├── frontend.js              # 前台页面路由
│   │   ├── image-share.js           # 图片分享
│   │   ├── oauth.js                 # 第三方登录
│   │   ├── permission-applications.js # 权限申请
│   │   ├── private-message.js       # 私信
│   │   ├── setup.js                 # 安装向导
│   │   ├── share.js                 # 内容分享链接
│   │   ├── spreadsheet.js           # 在线Office路由（/office 列表 + 按 doc_type 分发编辑器 + 文档 CRUD/协同/权限 API）
│   │   ├── two-factor.js            # TOTP 双因素路由（自 auth.js 拆分）
│   │   ├── admin/                   # 管理后台路由（30+ 模块）
│   │   └── api/                     # 客户端 API（/api/v1）
│   ├── services/                    # 服务层
│   │   ├── content-security.js      # 内容安全扫描
│   │   ├── prompt-enhance.js        # 提示词优化（LLM + 本地规则兜底）
│   │   ├── two-factor-auth.js       # TOTP 双因素认证
│   │   ├── ai-chat/                 # AI 聊天（provider/记忆/RAG/配额/上下文）
│   │   └── image-gen/               # AI 生图（20 家服务商适配器 + 平台实例模板）
│   └── utils/                       # 工具函数（CSV/文件/日志/设置等）
│       ├── office-doc-store.js      # 大文档文件存储（>10MB 落文件系统，原子写入）
│       └── spreadsheet-doc-store.js # Office 文档共享存储（内存缓存/协同广播/版本快照/多类型模板）
├── data/                            # 可写数据目录（pkg 打包后位于 exe 同目录）
│   └── office-docs/                 # 大文档文件存储（{docId}.json）
├── views/                           # EJS 模板
│   ├── admin/                       # 管理后台模板
│   ├── frontend/                    # 前台页面模板
│   ├── auth/                        # 认证模板
│   ├── image-share/                 # 图片分享模板
│   ├── setup/                       # 安装向导模板
│   ├── share/                       # 分享链接模板
│   └── maintenance.ejs              # 维护模式页面
├── public/                          # 静态资源
│   ├── css/                         # 样式（CSS 变量系统，支持暗色模式）
│   ├── js/                          # 前端脚本
│   ├── assets/                      # 图片资源
│   ├── pwa/                         # PWA（manifest / Service Worker / 图标）
│   ├── uploads/                     # 用户上传文件（含 ai-images / attachments / dynamics）
│   └── vendor/                      # 第三方前端库（Quill）
├── cdn-config.js                    # CDN 静态资源分流配置（运行时被引用）
├── ecosystem.config.js              # PM2 进程配置
├── package.json                     # 项目配置与依赖
├── .env.example                     # 环境变量配置示例
├── .eslintrc.json                   # ESLint 配置
├── AGENTS.md                        # AI 助手指令
├── 部署指南.md                       # 部署指南
└── README.md                        # 本文件
```

## 快速开始

### 环境要求

- Node.js >= 16.0.0
- npm

### 安装

```bash
npm install
```

### 首次运行

```bash
npm run dev
# 浏览器访问 http://localhost:3000/setup 完成安装向导
```

> 生产环境请使用 `npm run pm2`（PM2 自动设置 NODE_ENV=production 并持久化会话密钥）；`npm start` 仅用于开发。

### 启动命令

```bash
npm run dev              # 开发模式
npm start                # 同 dev
npm run pm2              # 生产模式（PM2）
npm run pm2:restart      # PM2 重启
npm run pm2:stop         # PM2 停止
npm run pm2:logs         # PM2 日志
npm run health           # 健康检查
```

### 访问地址

| 页面 | 地址 |
| --- | --- |
| 前端首页 | `http://localhost:3000` |
| 管理后台 | `http://localhost:3000/admin` |
| 图片分享 | `http://localhost:3000/image-share` |
| AI 提示词 | `http://localhost:3000/ai-prompts` |
| AI 生图（基础表单） | `http://localhost:3000/ai-image` |
| AI 创作画布（独立通道） | `http://localhost:3000/ai-canvas` |
| AI 聊天 | `http://localhost:3000/ai-chat` |
| 在线表格 | `http://localhost:3000/spreadsheet` |
| 安装向导 | `http://localhost:3000/setup` |
| 客户端 API | `http://localhost:3000/api/v1` |

## 环境变量

复制 `.env.example` 为 `.env` 并填写实际值（生产环境必填项以 ★ 标注）：

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `NODE_ENV` | 是 | `development` / `production` |
| `PORT` | 否 | 服务端口，默认 3000 |
| `SESSION_SECRET` ★ | 生产必填 | 会话密钥，至少 32 位随机字符串；`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` 生成 |
| `DATA_ENCRYPTION_KEY` | 否 | 敏感数据加密密钥（SMTP 密码、AI 密钥等），不设置则使用 SESSION_SECRET |
| `SITE_URL` | 否 | 站点 URL（OAuth 回调、邮件链接用） |
| `CDN_ENABLED` / `CDN_BASE_URL` / `ORIGIN_URL` / `CDN_VERSION` | 否 | CDN 静态资源分流（可选）；版本号不设置时自动跟随应用版本，发版自动失效缓存 |
| `TRUST_PROXY` | 否 | Nginx 反向代理设为 1，直接暴露设为 0 |

OAuth 第三方登录（GitHub/Google）的 `CLIENT_ID` / `CLIENT_SECRET` 也可在后台「系统设置」中配置。

## 客户端 API（/api/v1）

`server/routes/api/` 提供 JSON 接口层，供客户端应用 / 第三方集成使用，与网页端共用同一数据库、数据实时互通：

- **鉴权**：Token 机制。`POST /api/v1/auth/login` 返回 30 天有效的 Token，后续请求携带 `Authorization: Bearer <token>`；Token 哈希存于 `api_tokens` 表（启动时自动建表），改密后旧 Token 失效。
- **用户端**：注册/登录/资料/改密、文章（列表/详情/评论/点赞）、图片分享（分类/浏览/上传/收藏/评论）、小说（列表/目录/章节）、社区（动态流/关注/点赞/通知）、私信（会话/消息/未读数）、搜索。
- **管理端**（需管理员权限）：仪表盘、用户、文章、评论、图片审核、分类、小说、设置、日志、权限、媒体、备份、维护模式。

## 开发工具

```bash
npm run lint              # ESLint 全量检查
npm run lint:fix          # ESLint 自动修复
npm run lint:server       # 仅检查 server/
npm run lint:frontend     # 仅检查 public/js/
npm run security:audit    # npm 依赖安全审计
npm run security:check    # 安全配置验证
```

## 安全设计

- **认证与会话**：bcrypt(cost 10) 密码哈希（兼容旧 SHA-256 自动升级）、HTTP-only + SameSite=Lax 会话 Cookie、SESSION_SECRET 持久化、登录失败图形验证码（同 IP 失败 3 次触发）、登录限流、TOTP 双因素认证（可选）
- **权限体系**：三级角色（user/admin/super_admin）+ `user_permissions` 细粒度权限（支持通配符 `articles.*` 与层级 `*.edit.all`）；后台路由逐接口校验；API 管理端与网页端共用同一套权限；统一防越权（不能操作自己/同级/更高级）
- **CSRF 防护**：后台全路由双提交 Cookie 校验（`X-CSRF-Token`/`_csrf`）+ 关键操作 Nonce
- **上传安全**：上传目录访问保护（未授权直链拦截、附件禁静态直链走鉴权下载）、文件类型/大小/路径白名单、分片上传防路径穿越
- **敏感数据加密**：SMTP 密码、AI 服务商密钥、OAuth client_secret 等 AES-256-GCM 加密存储，页面回显掩码
- **高危操作二次确认**：数据重置、备份还原、上传还原均要求重新输入管理员密码
- **审计日志**：全局操作日志中间件 + API 管理端独立审计中间件；备份下载、配置导出等高危操作可追溯
- **接口防护**：`/api/v1` Token 鉴权（SHA-256 哈希存储、30 天 TTL、改密失效）、内容归属校验、`trust proxy` 显式配置防 X-Forwarded-For 伪造
- **系统更新**：仅允许 GitHub 固定仓库来源，更新包完整性校验，安装前自动备份可回滚

## 关键架构说明

- **数据库双驱动**：优先 `better-sqlite3`（原生），回退 `sql.js`（WASM）；启动时自动建表 + 播种默认数据。`server/config/db-schema.js` 是表结构的唯一事实来源，全部列直接写在 `CREATE TABLE` 中，**不再有针对存量库的 `ALTER TABLE` 增量迁移**（v8.21.0 起移除）；字段变更请改此处并重新初始化数据库或恢复备份，旧库不支持原地升级
- **SESSION_SECRET 持久化**：首次启动生成密钥存入 `.session_secret`
- **布局自动切换**：根据路径自动选择前台 / 后台 layout
- **维护模式**：中间件层面实现，开启后前台显示维护页面，后台仍可访问
- **CDN 分流**：`cdn-config.js` 统一处理静态资源域名与版本号：版本号自动跟随应用版本（发版即失效缓存），支持幂等追加（防双版本号）、外链/动态路径自动跳过；CDN 未启用时同样追加应用版本号做缓存破坏；启用自定义 CDN 域名时自动注入 CSP 白名单；后台可一键刷新缓存版本
- **客户端 Token 鉴权**：`/api/v1` 接口使用 Token（SHA-256 哈希存 `api_tokens` 表），与网页端共用同一套权限体系

## 部署

> 完整部署步骤、验证清单与回滚说明见 [部署指南.md](./部署指南.md)。

以 PM2 生产部署为例：

```bash
# 1. 将项目代码上传到服务器（git 拉取 / rsync / scp / 面板上传均可）

# 2. 安装依赖并配置环境
npm install
cp .env.example .env        # 填写 SESSION_SECRET 等必要变量（生产必填）

# 3. 启动（PM2 自动设置 NODE_ENV=production 并持久化会话密钥）
npm run pm2

# 4. 常用运维
npm run pm2:restart         # 重启
npm run pm2:logs            # 查看日志
npm run health              # 健康检查（默认 localhost:3000/health）
```

建议在 Nginx 等反向代理后运行（`TRUST_PROXY=1`），并配置 HTTPS。

### 大文件上传（在线 Office / 附件）

上传能力由三层上限共同决定，任一层低于预期都会在中间截断（完整 Nginx 片段见 [部署指南.md](./部署指南.md) 第四节）：

| 层 | 当前值 | 说明 |
| --- | --- | --- |
| Nginx `client_max_body_size` | 512m | 默认仅 1m，超限由 Nginx 直接返回 413，请求不会到达 Node；同时需配 `client_body_timeout`、`proxy_send/read_timeout` |
| Node `express.json` / `MAX_DOC_SIZE` | 50MB | 协同保存走 JSON body，单次提交上限 |
| 附件分片合成 | 200MB（单片 3MB） | 走分片接口，不受上面两项限制；未完成分片由运维脚本定时清理 |
| Office 文档落盘 | 500MB | >10MB 自动写入 `data/office-docs/`，SQLite 仅存路径 |

`/uploads/` 需反代到 Node（由 `upload-protect` 中间件鉴权），不要让 Nginx `alias` 直读磁盘，否则私有附件与 Office 文件可被直链下载。


## 许可证

本项目采用 [GPL v3](./LICENSE)。

## 版本历史

### v8.38.1 (2026-12-09)

**修复：在线表格、在线文档与 AI 对话分享无法按原始格式显示的问题**

- **在线表格分享**：修复 `<colgroup>` 漏行号列导致列宽错位、中文字体过滤、`cell.p.body` 富文本、换行策略 `tb`、多层样式继承、合并格隐藏列扣减与边框继承及 Excel 日期序列号格式化
- **在线文档分享**：修复 Univer 原生单 `\r` 分段丢字、`{ rgb }` 颜色/关闭态下划线/`para.bullet` 列表合并，默认恢复原页面排版视图（纸张/边距/分栏/页眉页脚/分页）并支持切换阅读视图
- **AI 对话分享**：过滤非生效分支消息，服务端 `marked` + `sanitize-html` 渲染 Markdown/表格/代码块，支持 `<think>`/`reasoning` 折叠展示与受控分享图片流
- **验证**：`tests/share-format.test.js`（3/3 通过）、`tests/permissions-and-dedup.test.js`（6/6 通过）、3 个分享 EJS 编译校验与 `npm run lint`（0 error）均已验证通过

### v8.38.0 (2026-12-09)

**增强与优化：全站 RBAC 权限一致性改造 ｜ 未登录仅开放主页/文章直查 ｜ 管理员晋升最小默认权限 ｜ 社区及子功能预览与直链严格隔离 ｜ 权限列表与申请通道优化 ｜ 全链路数据库去重**

- **未登录公开集与管理员默认权限收口**：未登录游客与新用户默认仅开放主页与文章查询（`homepage.access` / `articles.access` / `articles.detail.access`）；用户创建或晋升为管理员时仅默认授予 `permissions.approve` 与公开基础访问，`users.manage`、`site_stats.view` 等需自行申请
- **权限名与全站鉴权一致**：修正 `auth.js` 跨前缀模块映射、`dashboard.ejs` 拼写与过期过滤，对齐前后台菜单、页面及全部后台路由权限键
- **社区与上传资源严格隔离**：无对应子功能权限的用户不可在社区流、个人主页、API v1 及 `/uploads/dynamics/*`、`/uploads/canvas/*`、`/uploads/images/*` 预览或直链访问相关动态与图片，权限变更即时失效缓存
- **权限列表与申请通道优化**：支持无权限页携带权限键直达申请、搜索筛选、父权限覆盖提示、批量申请与后台批量授撤权
- **全链路数据库去重**：新增 `server/services/db-dedup.js`（20 表只读扫描、单事务外键重绑定清理、防重唯一索引补建，兼容 `better-sqlite3` 与 `sql.js`），并在后台维护页上线自动备份去重入口
- **验证**：`tests/permissions-and-dedup.test.js`（6/6 通过）、9 个修改 EJS 编译通过、69 条种子权限审计对齐与 `npm run lint`（0 error）均已验证通过

### v8.37.1 (2026-12-09)

**优化：公安联网备案图标替换为官方警徽图片并适配全站页脚与后台预览**

- 新增官方公安备案警徽图片 `public/assets/images/beian-police.png`，并更新 `views/partials/beian-footer.ejs`、后台基础设置实时预览 `views/admin/settings-basic.ejs` 及 `public/css/smooth-controls.css`
- **验证**：2 个修改 EJS 模板 `ejs.compile()` 编译校验通过

### v8.37.0 (2026-12-09)

**增强与优化：限流无感图形验证码放行 ｜ 5 类多元化安全验证与多层风控 ｜ 合规 ICP/公安备案与自动跳转 ｜ 全站控件丝滑优化 ｜ 移除 2G2核 优化词条**

- **限流无感图形验证码放行**：改造 `server/middlewares/rate-limiter.js`、新增 `server/routes/security-challenge.js` 与 `views/security/rate-limit-challenge.ejs`，全站/登录/API/异常登录与权限申请触发限流时不再直接拒绝报错，页面导航渲染全屏验证页，AJAX/Fetch/XHR 由 `public/js/security-challenge.js` 弹出验证窗并在通过后签发 HMAC-SHA256 `rl_pass` 通行证自动重放原请求（主站与 AI 微服务互通）
- **多元化图形验证码与多层安全验证**：升级 `server/config/captcha.js` 与 `public/js/captcha-widget.js`，提供扭曲字符、滑块拼图、文字顺序点选、矢量角度旋转与路径算术/图形计数 5 种纯 SVG 验证码；`server/services/captcha-challenge.js` 集成客户端指纹绑定、行为轨迹分析、高风险自适应轻量 PoW、表单隐形蜜罐与耗时校验，并落实后台评论验证码校验
- **后台页面设置优化 & 合规备案自动跳转**：新增 `server/utils/beian.js` 与 `views/partials/beian-footer.ejs`，对齐工信部 ICP 与公安联网备案规范（自动提取 14 位编号生成公安部官方查询链接并展示警徽图标）；优化 `views/admin/settings-basic.ejs`（快捷拼装、实时合规提示、页脚预览与安全验证配置）并修复总设置页保存清空公安备案号问题
- **全站控件丝滑优化**：新增 `public/css/smooth-controls.css`、优化 `variables.css` 消除 `transition: all`，去除每帧重绘动画、`background-attachment: fixed` 与重复 `backdrop-filter`，优化 `main.js` 滚动及 `music-player.js` 悬浮球 `translate3d` + `rAF` 拖拽
- **移除「2G2核服务器」优化词条**：清理项目文档、配置与注释中 12 处 2G2核 / 2GB 小内存机优化词条
- **验证**：25 个 JS `node --check`、20 个 EJS 编译、`npm run lint`（0 error）、2G2核 词条 0 残留及 `verify_all.js` 单元与实启联调测试全部通过

### v8.36.3 (2026-12-02)

**修复与增强：AI 独立域名分享链接 404 修复 ｜ AI 创作画布新增图片分享链接与广场分享**

- **修复 AI 独立域名创建分享链接 404**：将 `'/share'` 加入 `server/app.js` 的 `AI_HOST_ALLOWED_PREFIXES` 白名单，修复在 AI 独立域名下调用 `/share/api/create` 被拦截返回 `404 页面不存在` 的问题；同时在 `server/ai-service.js` 放行 `/share` 与 `/share/*` 公开访问并挂载 `shareRoutes`
- **画布后端分享接口**：`server/routes/ai-canvas.js` 引导配置补齐 `canShare` / `canShareLink` 权限标记，`/api/history` 返回 `shared` 状态；新增 `POST /ai-canvas/api/share-link` 与 `POST /ai-canvas/api/share`（均挂载 `doubleSubmitCookie` 与细粒度权限校验），通过 `resolveCanvasImageRecord` 兼容 `record_id`、`/uploads/ai-images/*` 与 `/uploads/canvas/*`（带路径边界校验）
- **画布前端全入口分享**：`public/js/ai-canvas-boot.js` 与 `public/js/ai-image-canvas.js` 新增分享链接弹窗（支持复制、新窗口预览与一键分享到图片广场），在生成历史卡片、画布图片节点操作栏、节点「⋯」菜单及查看大图灯箱底部统一补齐分享链接与分享到广场入口，本地 `blob:` / `data:image/` 节点自动先上传再分享
- **验证**：5 个修改 JS 文件 `node --check` 与 `npm run lint`（0 error）通过；浏览器端到端实测 `/ai-image` 分享链接、`/ai-canvas` 生成历史/上传参考图节点/灯箱分享链接与广场分享，以及 `/share/<token>` 详情页和图片访问均返回 HTTP 200 且无控制台错误

### v8.36.2 (2026-12-02)

**安全与稳定性修复：XSS/CSRF/SSRF/越权全面收口 ｜ 运行日志防穿越与 OOM ｜ 备份恢复完整性 ｜ AI 配额并发占位**

- **存储型 XSS 与字段校验**：后台 AI 配额面板输出转义；个人中心、`image-share`、API v1 与 OAuth 统一执行昵称危险字符校验/清洗、头像 URL 规范化及 `source` 白名单校验
- **路径穿越与日志防 OOM**：运行日志读取接口补齐文件名正则与 `LOG_DIR + path.sep` 校验、修复 `tail` 传参并限制尾部最多读取 2MB；补齐多处文件操作 `+ path.sep` 边界并修复前台附件下载模块引用路径错误
- **前后端 CSRF 补齐**：个人中心与权限申请页补齐 `_csrf` / `X-CSRF-Token`；补挂 `account`、`two-factor`、`permission-applications`、`ai-image`、`ai-canvas`、`frontend`、`auth` 写路由 `doubleSubmitCookie` 与时序安全比较
- **越权、SSRF 与 2FA 加固**：补齐前台文章新建/保存/导入与小说章节权限校验、附件上传会话归属及空 `keep_ids` 修复；扩展 `safe-fetch` IPv6 映射/NAT64 拦截、新增 AI 模型端点云元数据/链路本地校验、收紧 PDF 打印页 CSP 与 `</style` 转义；API v1 2FA 挑战限错 5 次防爆破
- **备份恢复与防 OOM**：修复手动备份未复制 `database.sqlite` 缺陷；备份前执行 WAL checkpoint、恢复前记录日志并清理 `-wal`/`-shm`、定时备份排除 `.env` 且转义通知邮件；ZIP 下载改为临时文件流式下载；`SqliteSessionStore` 自动跟随数据库重开重置缓存语句
- **功能、上传与并发配额**：管理员重置密码返回一次性 12 位强临时密码；`file-validator` 取消 SVG 免校验并在头像/动态上传强制魔数校验；修复 API v1 缓存失效键、注册默认权限/落盘及音乐管理日志签名；AI 对话配额增加在途请求并发占位
- **验证**：30 个修改 JS 文件 `node --check`、3 个 EJS 编译、ESLint（0 error）及 `safe-fetch` / `file-validator` / `session-store` / `provider` / `quota` / `doc-pdf` / 21 个路由模块加载验证全部通过

### v8.36.1 及以前
不在展示之前版本的更新日志