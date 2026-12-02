# Website with Admin（网站管理系统）

一个基于 Node.js + Express + EJS 的网站管理系统，集成前台展示、管理后台、AI 能力（生图/聊天/提示词）与客户端 API 接口层，SQLite 单文件数据库，部署简单、开箱即用。

> 当前版本：v8.36.3 ｜ 许可证：[GPL v3](./LICENSE)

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
- **权限管理**：67 个细粒度权限点、七类分组（前端访问 / 内容管理 / 社区与消息 / 图片分享 / AI 应用 / 在线表格 / 系统管理）+ 高危标记（🔴 27 项：账号 / 权限 / 设置 / 数据 / 批量删除类）；匹配规则支持模块全权（X.manage 覆盖模块内全部子权限）、通配符与 `.all` 层级、权限过期自动失效；**分级授予 / 撤销**——基础权限持 `permissions.manage` 即可操作，高危权限（🔴）仅超级管理员可授 / 撤，perm_key 防伪造校验，全程审计（高危操作标注）；**超高危权限（☣ 9 项核心治理类：账号 / 权限 / 设置 / 数据）申请走三级审批链**：对应管理员 → 上级管理员 → 超级管理员终审，仅超管可授 / 撤；**新用户默认权限 = 主页 / 文章 / 图片分享 3 项基础访问**，站点统计（`site_stats.view`）仅管理员及以上持有，其余权限按需申请 / 授予；**行级数据权限**——非超管管理员仅能查询 / 管理自己及下级（直接 / 再下级）树内用户，无法查看同级、上级或其他分支用户（用户列表、权限矩阵、审批记录同范围），超管全量；**自动创建 / 晋升管理员按最小权限集授予**（基础访问 + 用户管理 + 站点统计，其余权限需自行申请）；操作日志（多维度筛选）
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
- **服务器维护**：维护模式一键开关、清除缓存、清理临时文件、优化数据库（VACUUM）、按时间范围清理活动日志、系统信息面板（服务器状态/数据库大小/存储/缓存命中率）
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
| Node `express.json` / `MAX_DOC_SIZE` | 50MB | 协同保存走 JSON body，为 2GB 小内存机刻意保留的上限 |
| 附件分片合成 | 200MB（单片 3MB） | 走分片接口，不受上面两项限制；未完成分片由运维脚本定时清理 |
| Office 文档落盘 | 500MB | >10MB 自动写入 `data/office-docs/`，SQLite 仅存路径 |

`/uploads/` 需反代到 Node（由 `upload-protect` 中间件鉴权），不要让 Nginx `alias` 直读磁盘，否则私有附件与 Office 文件可被直链下载。

## 已清理组件（2026-09）

以下组件已从项目中移除，运行时无需依赖：

| 组件 | 说明 |
| --- | --- |
| `app/`（Flutter 客户端源码） | 服务端零引用，客户端本地构建、不上服务器，已移除 |
| `scripts/`（开发期测试/模拟脚本） | smoke / mock / check 等一次性脚本，已移除 |
| `deploy.py` / `full_check.py` | Python 部署/检查工具，已移除；部署改用上方 PM2 流程 |
| CDN 部署配套（deploy-cdn.*、monitor-cdn.js、nginx-cdn.conf.example） | 部署期工具，已移除；运行时 CDN 能力保留（`cdn-config.js`） |

## 许可证

本项目采用 [GPL v3](./LICENSE)。

## 版本历史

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

### v8.36.1 (2026-12-01)

**修复：RBAC/IDOR 越权收口 ｜ 图片访问统一可见性与发布状态校验 ｜ 前端通用基础层优化**

- **用户管理层级越权**（App `server/routes/api/admin.js`）：用户列表按下级子树 `getVisibleUserIds` 行级过滤，对齐 Web 端 `/admin/users`；改资料/删除用户在 `canOperateUser` 之外再做下级树范围校验，越权拦截并写 deny 审计
- **私信已读 IDOR**（`server/routes/private-message.js`）：标记已读前先校验会话成员，与详情/发送接口口径一致
- **图片评论越权**（`server/routes/api/images.js`）：评论列表/发表前复用图片可见性校验，拦截受限/不存在图片的评论读写；评论免审由 `role==='admin'` 改为细粒度权限 `image-share.comments.manage`
- **图片访问统一收口**：抽出 `ensureImageAccessible`，详情、评论列表、评论发表、收藏、点赞五个接口共用同一套策略——不存在 404；非已发布仅上传者本人或持审核权限者可见，其余 403；已发布再按公开/本人/指定用户授权列表判断；收藏/点赞要求已发布且当前可见
- **角色直通收口**：AI 提示词选择与分享入口、内容标签/版本历史、表格全局管理、后台提示词查看/管理、设置收敛、前台删评论/导入文档/发布动态等旧式 `role==='admin'` 直通，统一改为 super_admin 全权 + `getUserPermKeys/hasPermKey` 有效权限匹配（自动过滤过期权限），复用精确/通配/manage/`.all` 层级匹配
- **前端通用基础层**：补表面层级/细线边框/焦点环/触控高度/节距/字号字距/控件内边距 token（亮暗两套）；全局 `:focus-visible` 焦点轮廓与 `prefers-reduced-motion` 兜底；修复移动端菜单初始化 ID；主题色 meta 与站点主色对齐；去重脚本与助手函数；轮询接入 `visibilitychange`；表单判空；放开视口缩放；硬编码色值收口变量
- **验证**：本地依赖安装加载通过；服务引导与 `/health` 健康检查通过；匿名态 9 个受保护 API 无 Token 返回 401、受保护 Web 页 302 到向导；不存在图片对象 404；相关路由 `node --check` 通过。待补：已登录双账号对象级越权对照（图片可见性/私信成员/用户层级）尚未在本地空库动态验证；依赖漏洞扫描受镜像端点限制未执行

### v8.36.0 (2026-11-29)

**新增：AI 功能微服务化 ｜ 独立域名与跨域 SSO ｜ 域名隔离**

- **AI 微服务**：`/ai-chat`、`/ai-image`、`/ai-canvas`、`/characters` 拆分到独立进程 `server/ai-service.js`（PM2 `website-ai`，默认端口 3100），拥有独立监听地址/端口与可选独立域名；共用主站 `database.sqlite`、`users` 表、`SESSION_SECRET` 和 SQLite 会话，账号、权限、配额体系不变。主站保留同路径兼容，AI 服务故障时可单独重启，不影响主站页面与管理后台
- **独立站点配置**：部署脚本支持为 AI 站单独配置域名或纯 IP 与 HTTPS（生成 `.env.ai`、独立 Nginx server 块、申请/续期证书，写入 `AI_SERVICE_URL`、`MAIN_SITE_URL`、`SESSION_COOKIE_DOMAIN`、`TRUST_PROXY`），部署与在线更新时自动同步；AI 域名根路径直接进入 `/ai-chat`
- **跨域登录**：新增 60 秒单次 SSO 票据表 `ai_sso_tokens`（只存 SHA-256 摘要，核销即作废）。主站 `/auth/ai-handoff` 签发、AI 站 `/auth/ai-login` 核销并重建会话；子域部署共享父域 Cookie，修复历史 `connect.sid` 同名覆盖导致的「登录后一直提示登录」，登录成功回到原页面
- **域名隔离**：AI 独立域名只承载 AI 功能、登录/OAuth、静态资源与前台布局轮询接口；`/home`、`/articles`、`/community`、`/admin`、`/messages`、`/account` 等主站页面 302 回主站。主站域名访问 AI 页面自动跳转 AI 域名；`/login` 旧链接兼容并在登录后回到对应站点
- **更新与回滚**：系统更新备份/回滚包含 `ecosystem.config.js`，重启改为 `pm2 restart ecosystem.config.js`，同时拉起或重启 `website-admin` 与 `website-ai`
- **验证**：主站、`ai-service`、`ai-chat`、`ai-sso`、`frontend`、鉴权与系统更新模块 `node --check` 通过；域名隔离放行/拦截样例逻辑检查通过；未进行线上部署实测

### v8.35.0 (2026-11-27)

**新增：维护页互动改版 ｜ 维护期间普通账号登录受限**

- **维护页改版**：独立渲染，不再套用前台 layout，修复站点导航混入、卡片错位与重复页脚；深色玻璃质感布局，保留站点名称、维护标题/说明、刷新按钮与备案信息，桌面和移动端自适应
- **互动维修工**：内联 SVG 小人，点击扣工资——今日工资 ¥500、每次 -¥50，工资条与进度实时变化，气泡逐级吐槽并显示扣款飘字；扣光后切换沮丧表情，可一键「重新给他发工资」重置；支持键盘、`aria-live` 与减少动态效果
- **登录限制**：维护开启后，普通账号即使密码正确也统一提示「系统维护中，辛苦等待」；超级管理员可正常登录处理维护事务。第三方登录同样拦截普通账号，维护期间不允许通过第三方直接创建新账号
- **登录页提示**：维护期间登录页直接展示维护提示，不出现管理员相关字眼
- **验证**：隔离临时数据库实测普通账号拦截、超级管理员登录、关闭维护后恢复；维护页返回 503 且独立渲染，桌面与 390px 移动端截图正常，10 次点击工资清零与重置流程通过；`node --check`、EJS 编译与 ESLint 0 error

### v8.34.0 (2026-11-26)

**新增：SMTP 支持纯 IP ｜ 可选跳过 TLS 证书校验**

- **主机地址**：SMTP 服务器地址支持域名、IPv4、纯 IPv6（IPv6 可带 `[]` 包裹），并自动清理误填的协议前缀、路径和首尾空白（如 `smtp://192.168.1.10/` → `192.168.1.10`）
- **证书校验**：新增「跳过 TLS 证书校验」开关，默认关闭，仅对 SMTP 连接生效；用于纯 IP、自签证书或证书域名不匹配的自建邮件服务器，避免 `self-signed certificate`、`Hostname/IP does not match certificate's altnames` 等错误
- **测试提示**：测试连接遇到证书类错误时，直接提示开启该开关后重试
- **配置入口**：系统设置页与 SMTP 专用配置页均支持，测试连接同步携带该开关
- **验证**：主机规范化与 TLS 选项单元检查 13/13；本机 SMTPS 端到端测试通过（默认严格校验拒绝自签证书，开启开关后纯 IP 发信与连接测试成功）；ESLint 0 error，EJS 编译通过

### v8.33.0 (2026-11-26)

**新增：通知点击跳转 ｜ 安全/重启自动告警 ｜ 邮件通知与未绑定邮箱提醒 ｜ 登录页优化与协议记忆**

- **通知跳转**：前台通知下拉与后台新增通知铃铛，点击自动标记已读并跳转目标页面；修正图片通知（改为 `/image-share/image?id=`）与评论点赞通知（跳所属文章而非评论 ID）；站内信新增可选站内跳转链接（新表 `internal_message_links`，旧库启动自动创建），前台消息列表与弹窗显示「前往相关页面」
- **自动告警**：限流 429、CSRF/Origin 校验失败、登录异常、生产/PM2 重启自动通知全部管理员（站内 + 绑定邮箱邮件），同类事件 10 分钟内只告警一次
- **维护广播**：维护模式由关转开时，自动向全部活跃用户发送站内维护通知（重复保存不会重复发送）
- **管理员待办邮件**：权限审批（提交提醒与结果通知）、注册待审核、文章/提示词/图片评论待审、图片上传待审、在线 Office 权限申请等自动发送至绑定邮箱；未绑定邮箱或未配置 SMTP 自动跳过，不阻塞主流程
- **未绑定邮箱提醒**：每次登录后的首个可渲染页面弹出绑定提示（直达 `/account#bind-email`），后台顶部同步显示绑定横幅
- **登录页优化**：新增大写锁定提示、登录中按钮状态、安全提示文案；协议勾选记忆，曾勾选过用户协议与隐私政策的用户后续登录自动勾选（含 OAuth 登录协议）
- **验证**：ESLint 0 error、107 个 EJS 模板编译通过、通知服务内存数据库 16/16 检查通过；未进行真实 SMTP 投递测试

### v8.32.2 (2026-11-26)

**修复：后台保存小说/上传章节 403 ｜ 小说阅读页标题与导航 ｜ MomoAPI Gemini 生图 500**

- **后台 403**：admin 路由级 CSRF 在 multer 之前执行，multipart 原生表单的 `_csrf` 隐藏域读不到，浏览器表单也不会带 `X-CSRF-Token` 头 → 恒 403；4 个小说上传路径改为在 multer 解析完成后补做 `doubleSubmitCookie`，保存/单章上传/批量上传/重新上传全部恢复
- **章节文件路径**：`server/routes/admin/novels.js` 7 处 `__dirname` 修正为 `../../../public`，章节文件的读取与删除指向真实的 `public/uploads/novels`
- **小说阅读页**：新增 `chapterLabel()`，标题已含「第 X 章 / Chapter N」时不再重复拼编号；独立阅读页头部改用全站导航结构，修复顶部大片空白与导航竖排
- **MomoAPI Gemini**：nano-banana / gemini-*-image 生图改走 `/v1/chat/completions`，支持 dataURL 结果解析、图生图 `image_url` 参考图与 Imagen-only 自动切换，修复 500 `not supported model for image generation`
- **验证**：CSRF 复现/修复矩阵通过，MomoAPI mock 6/6 + 真实请求通过，阅读页桌面/移动截图正常，`node --check` 与 ESLint 0 error

### v8.32.1 (2026-11-26)

**修复：Node 24 安全下载 DNS 回调签名错误导致生图结果下载失败（`Invalid IP address: undefined`）**

- **根因**：`safeFetchBuffer` 的自定义 `lookup` 始终按旧签名返回单个地址；Node 20.13+/24 的 `autoSelectFamily` 会传 `all: true` 并期望 `[{ address, family }]`，地址字符串被当作数组解析后抛出 `ERR_INVALID_IP_ADDRESS: Invalid IP address: undefined`
- **影响**：豆包、MomoAPI、Seedance 等返回结果 URL 的生图任务在生成成功后下载结果时失败；带代理的本地环境会跳过自定义 lookup，因此此前难以复现
- **修复**：`safeLookup` 同时兼容 `all: true` 与单地址回调；过滤内网/保留地址后保留公网地址族；IP 直写字面量增加请求前拦截，避免 Node 跳过 lookup 绕过 SSRF 校验
- **验证**：关闭环境代理后复现原异常；修复后公网抓取、`downloadImageSafely` 与 `resolveImageItem(url)` 正常，`127.0.0.1`、`[::1]`、`localhost` 均被拦截；ESLint 0 error

### v8.32.0 (2026-11-26)

**新增：文章导入多格式文件与在线文档 ｜ 修复：20 家生图服务商接口路径与协议**

- **文章导入**：编辑器新增「导入文件」（md/txt/html/docx/xlsx/xls/csv/json，最大 20MB）与「从在线文档导入」；服务端统一解析、白名单净化后追加正文，文件名自动填标题
- **导入接口**：新增 `/articles/import/file`、`/articles/import/documents`、`/articles/import/document`，全部要求登录并校验在线文档归属
- **生图地址拼接**：统一 Base URL 规范化，完整接口地址、尾斜杠和完整 `apiPath` 不再重复拼出错误路径
- **生图协议**：OpenAI GPT Image / DALL·E 参数分流；通用兼容适配器图生图改用 `/images/edits`；通义万相图生图改为官方 `image2image` + `wanx2.1-imageedit`；RunningHub 修正辅助接口根路径与 `retainSeconds`
- **失败安全**：异步任务失败保留 `task_id` 与请求 ID，轮询失败不再换模型重复提交；结果图安全下载且不携带 API Key
- **验证**：文章导入离线转换 11/11、隔离实例端到端通过；生图 15 组无付费 mock 回归、全部语法检查、ESLint 与 diff 检查通过

### v8.31.6 (2026-11-25)

**AI 生图多服务商与创作画布集中发布 ｜ 修复：Seedance 2K 固定比例尺寸协议**

- **AI 创作画布**：独立 `/ai-canvas` 通道，支持节点画布、多参考图、自定义分辨率、服务端项目与协作、只读分享链接
- **服务商扩展**：20 家生图服务商统一适配，支持自定义平台实例、模型同步、余额查询、多节点与用户自填 Key
- **MomoAPI / Seedance**：按实际网关协议处理异步任务、模型白名单、参考图上传和尺寸参数；已提交任务不因失败重复提交
- **Seedance 2K 修复**：`resolution` 与 `width/height` 改为互斥，固定比例只传精确宽高；真实 2K 文生图返回 2048×1152 PNG，任务成功且未再出现 `Invalid IP address: undefined`
- **验证**：Seedance 136 项、MomoAPI 61 项、HTTP 集成 8 项、安全下载 10 项回归通过，并完成一次真实 Seedance 生成验证

### v8.25.0 (2026-11-25)

**新增：AI 生图节点画布 + 4K/100MB 参考图 + ComfyUI/MomoAPI/Seedance 多服务商治理 ｜ 修复：MomoAPI 模型无渠道与图生图 Invalid IP**

- **AI 生图节点画布**（新增 `public/js/ai-image-canvas.js`）：Text / 参考图 / Image 节点、锚点连线、平移缩放、小地图、框选多选、整组拖动、对齐/等距/网格整理、网格吸附与对齐参考线、撤销重做、复制粘贴、方向键微调、节点锁定、项目 JSON 导入导出、整块画布 PNG 导出、自动布局、快捷键帮助、自动保存状态
- **4K 尺寸与向下兼容**（新增 `server/services/image-gen/sizes.js`）：新增 4K（3840×2160 / 2160×3840 / 2880×2880）与 2K 档位，旧尺寸全部保留；请求前按服务商上限降级，运行时遇到尺寸/显存错误按 `4K → 2K → 1K` 重试；OpenAI 离散尺寸映射；ComfyUI 尺寸上限 2048→4096；结果记录实际生成尺寸并提示降级
- **参考图 5MB → 100MB**：multer、简洁表单、画布上传与页面提示同步；大图预览改用 Blob URL，避免 100MB 图片转 base64；画布超过 20MB 的参考图不常驻 JS 内存，生成时从 IndexedDB 按需读取
- **ComfyUI 原生工作流**：后台支持粘贴 API 工作流 JSON、自动/手动节点映射（positive/negative/size/seed/image/model）、连接配置验证、内置默认工作流兜底
- **MomoAPI / Seedance**：MomoAPI 以认证模型列表同步白名单，模型无渠道或 `Invalid IP address` 图生图错误自动换模型；multipart 显式 Content-Length；Seedance 支持文生图/图生图与 1k/2k/4k
- **模型与默认服务商治理**：后台可指定默认生图服务商；保存 Key/获取模型后按服务商能力同步模型与默认模型；新增连接验证；免 Key 服务商不再出现在用户 Key 配置中
- **AI 聊天场景生图**：独立 `imagegen.use` 权限与额度校验；新增任务状态/取消接口；保存图片消息校验任务归属；轮询上限约 12 分钟以适配 ComfyUI
- **安全与稳定性**：服务商结果图片统一走 `safeFetchBuffer`（SSRF/私网 IP/重定向/体积/取消）；AI 聊天内联 JSON 使用 `jsJson`；Key 保存、模型同步、默认服务商切换补服务端校验
- **验证**：`node --check` 全部通过；ESLint 0 error；Mock 覆盖模型无渠道/Invalid IP/Imagen/鉴权/模型列表失败/multipart Content-Length/4K 降级；无头浏览器画布交互（多选、组拖动、对齐、框选、自动布局）全部 PASS；EJS 模板渲染通过

### v8.24.1 (2026-11-20)

**安全审查修复 + Bug 修复 + 美观优化**

- 安全：头像上传 MIME/魔数校验、OAuth 头像路径注入防护、`safe-fetch` SSRF 防护、TOTP 重放保护、community/content/private-message/spreadsheet/image-share CSRF 双提交校验、登出改 POST、API 5xx 生产环境隐藏内部错误
- Bug：sql.js `run()` 返回值/语句泄漏、RAG 开关表错误、群聊/再生计数、AI 聊天流式竞态、角色卡导入上限 200
- 美观：AI 聊天/角色卡广场品牌桥接与暗色令牌、`--text-muted` 对比度、主导航角色卡广场入口、7 个页面主题令牌修复

### v8.24.0 (2026-11-12)

**新增：世界书自动识别（自动补二级触发词 + 自动常驻）｜ 修复：前台 CSRF 令牌为空导致写操作 403**

- **问题**：角色卡或手写世界里写了设定，但触发词太窄、或者写成「世界观 / 设定 / 背景」这类**永远不会出现在对话里**的标签词，扫描时命中不了 → 设定漏注入 → 角色扮演人设崩、体验下降。参考 RP-Hub（`data-services.js:resolveWorldInfoEntries`）与 SillyTavern（`world-info.js:checkWorldInfo`）取证后确认：两者都**不会**自动生成触发词/二级键/常驻，只能靠用户写对；RP-Hub 的「自动生图」条目正是靠 `keys=[] + constant:true` 才保证必然注入
- **自动二级键**（新增 `server/services/ai-chat/world-book.js`）：仅对**非选择性且未填写二级键**的条目，从内容里按可信度抽词补进 `secondary_keys`——引号专名（`「白樱」`）> 定义值（`名称：艾莉丝` / `武器：长剑`）> 定义行左侧专名（`罗亚城：……`）> 英文专名（`Iron Kingdom`）> 高频中文 2–6 字 n-gram；过滤停用词、中文功能字边界，并去掉被更长候选词包含的碎片（`艾莉`/`莉丝` 会被 `艾莉丝` 吸收），最多 8 个、总长 ≤300
- **自动常驻**：以下情况按常驻注入——无触发词；触发词全部是 `世界/世界观/设定/背景/规则/lore/world…` 等全局标签；条目名命中「常驻/全局/世界观设定/基础设定…」；内容开头自称「世界观/通用规则/无论发生什么都…」且条目较短或触发词 ≤1（避免把局部设定误判为全局）
- **触发语义修正**（`context.js:scanWorldBook`）：「未勾选选择性」时主键**或**二级键任一命中即注入（二级键是补充触发词，自动补键只扩大召回）；「勾选选择性」仍保持 SillyTavern 的 **AND** 语义（主键命中且二级键命中），且**只给非选择性条目自动补键**，避免在 AND 语义下凭空补键反而收窄触发
- **切词对齐**：触发词只按逗号家族 + 换行切分，英文多词键（`Iron Kingdom`）保持整体；含中文的片段才额外按空白切（与 RP-Hub `core-utils.js:590`、SillyTavern `matchKeys` 的子串语义一致）
- **扫描期叠加，不落库**：自动识别只在组装上下文时叠加到内存副本，**不改写**用户填写的触发词/二级键/常驻勾选；原始数据保持原样，后台可随时关闭
- **后台开关**：`ai_world_auto_enhance`（总开关）/ `ai_world_auto_secondary` / `ai_world_auto_constant`，默认开启；旧库没有这几行设置时按开启处理，保存时只有显式 `0` 才关闭（避免旧页面缓存静默关掉召回增强）
- **可观测性**：
  - 世界书列表（`GET /ai-chat/api/world-book`）返回 `auto_constant` / `auto_reason` / `auto_secondary_keys`，前台列表显示「自动常驻」「自动二级键 N」徽标，编辑弹窗顶部提示具体补了哪些词
  - 「🔍 预览上下文」新增试算输入框（`?msg=…`）与「世界书命中诊断」：逐条显示是否注入、命中哪些词、未命中原因（触发词未命中 / 概率未通过 / 世界书预算不足）、第几层递归激活，以及自动常驻/自动补键标记；`inspectWorldBook` 与真实生成走同一套准备+扫描逻辑
- **修复：前台 CSRF 令牌为空**（`server/app.js`）。`res.locals.csrfToken` 原先是 `''` 占位，只有 `/admin` 与少数 POST 路由会执行 `doubleSubmitCookie` 去填充，导致登录态前台页面的 `meta[name="csrf-token"]` 恒为空——个人主页「裁剪头像 → 确认上传」等写操作一律 403「CSRF 验证失败」。现改为在全局 locals 中间件里按会话生成/复用 `req.session.doubleSubmitToken`，与 `doubleSubmitCookie` 共用同一令牌，校验逻辑不变
- **验证**：纯函数断言 38/38（切词、抽词质量、常驻判定、不改入参、OR/AND 语义、概率、预算、递归）；**隔离临时数据目录 E2E 26/26**（真实 `database.sqlite` 未被触碰）——主键 `白樱` 在「艾莉丝，晚上好」下靠自动二级键注入、`世界观` 条目自动常驻注入、选择性条目仍需双键、**后台关闭自动识别后同一句话 0 命中且正文不再出现该设定、重新开启后恢复**；106 个 EJS 模板全部编译通过；`eslint` 0 error。期间测试还揪出一个真 bug：原判空正则 `\W` 会把中文当非单词字符，导致中文关键词全被丢弃

### v8.23.2 (2026-11-11)

**修复：登录态页面内联脚本 `Uncaught SyntaxError: Unexpected token '&'`（私信弹窗与私信页整体失效）**
- **根因**：内联 `<script>` 里用 EJS 的**转义输出标签**注入 `JSON.stringify(...)`。转义输出会把 JSON 的双引号写成 `&quot;`，而浏览器是先把 `<script>` 内容当纯 JS 解析、**不做 HTML 实体解码**，于是在 `&` 处直接抛 `SyntaxError`，整段脚本一行都不执行。线上表现为登录后控制台报 `Unexpected token '&' (at ...:1321:42)`，私信弹窗打不开、私信页消息不加载；游客页不渲染这段脚本所以看起来正常
- **影响范围**：`views/frontend/layout.ejs` 私信弹窗（登录态每个前台页面都注入）、`views/frontend/chat.ejs` 私信页的 `loadMessages` 与 `appendMessage`。HTML **属性**里的 `data-*` / `onclick` 用转义输出是正确的（浏览器会先解码实体再交给 JS），本次未改动
- **统一修法**：新增全局模板助手 `app.locals.jsJson`（`server/app.js`），模板内联脚本一律 `<%- jsJson(value) %>`。它用原始输出避免实体转义，并额外把 `<` `>` 转成 `\u003c` `\u003e`（防 `</script>` 提前截断）、把 U+2028/U+2029 转成 `\u2028` `\u2029`（防 JS 行分隔符断行），`undefined` 归一为 `null`
- **落点**：`layout.ejs` 提出 `chatSelfId` / `chatSelfAvatar` 两个变量替换 3 处内联注入；`chat.ejs` 提出 `currentUserAvatar` 替换 2 处，`otherUser.avatar` 也改走 `jsJson`
- **顺带修掉一个模板陷阱**：EJS 注释/JS 注释里若出现字面的 `<%-`、`<%=`，会被当成真实标签解析，导致 `Could not find matching close tag` 编译失败；注释文案已改为不含标签字符的表述
- 验证：全部 **106 个 EJS 模板编译通过**；静态扫描确认内联脚本中已无转义输出 JSON（其余 `<%= %>` 均为整数/布尔/枚举/CSRF 十六进制串，不受影响）；**隔离临时根目录建库 + 真实 HTTP 渲染**（安装→登录→把头像换成含 `" ' </script> <img onerror> U+2028` 的恶意串→首页与 `/chat/:id`），逐段内联脚本用 `vm.Script` 语法检查全部通过、页面无 `&quot;`、`</script>` 正确转义；`/chat`、`/ai-chat`、`/characters`、`/admin`、`/admin/ai-chat` 均 200；`eslint server/app.js` 0 error；真实 `database.sqlite` 全程未被触碰

### v8.23.1 (2026-11-11)

**修复：在线更新后重启失效（版本号变了但功能没变 / PM2 无限重启）**
- **PM2 判定未就绪即杀进程**：`ecosystem.config.js` 的 `wait_ready: true` + `listen_timeout: 10000`，而应用要等数据库建表、播种、建索引全部完成后才在 `listen` 回调里 `process.send('ready')`；2 核 1.6G 机器初始化常超 10 秒，PM2 等不到就直接杀掉子进程（`uptime 0 / mem 0b / exit_code 1`）→ 5 秒后重启 → 335 次无限循环。现放宽到 **30 秒**
- **日志从未落盘**：`pre_start` / `combine_logs` 都不是 PM2 支持的配置项，会被静默忽略，`logs` 目录不存在时 PM2 打不开 `error_file`/`out_file`，`pm2-error.log` 永远不生成、排障无线索。现改为**加载配置时就 `mkdir logs`** + `error_file`/`out_file` 用绝对路径，并删掉两个无效键
- **重启命令本身跑不通**：`system-update.js` 原先用 `spawn('npm.cmd', ['run','start'], { shell: true })` 兜底重启；实测该写法在 Windows 下退出码为 1，带不带 shell 的裸 `npm.cmd` 更会抛 `spawn EINVAL`（Node 18+ 不再直接执行 `.cmd`）。现改为解析 `package.json` 的 `start` 脚本参数，用 `process.execPath` 直接拉起，并加 try/catch 与 `error` 事件：拉不起来时**保留当前进程继续服务**而不是当场退出
- **PM2 模式下不再裸 spawn**：旧逻辑在 `pm2 restart` 三连失败后会 `spawn` 一个脱离 PM2 的裸进程，它占住端口后 PM2 每次重启都撞 `EADDRINUSE`、又失败又裸 spawn，形成「孤儿进程 + 无限重启」，而对外服务的孤儿跑的是旧内存代码 —— 这就是「版本号更新了功能没变化」。现改为只记录 `failTask` 并提示手动 `pm2 restart`，**绝不再造孤儿**
- **端口重叠可自愈**：`app.js` 遇 `EADDRINUSE` 原先是立刻 `process.exit(1)`，现在改为每秒重试、最多 10 次；实测新进程在旧进程仍占端口时打印「第 1/2/3 次仍被占用」，旧进程退出后**第 4 次成功接管**。超时参数收敛到 `applyServerTuning()`，每次重试都重新应用
- 验证：`node --check` 三个文件全部通过；端口重叠实测 `/health` 返回 200；隔离端口（3101）实测新 spawn 逻辑可正常拉起并对外响应；线上恢复后 `db: ok`、`errorCount: 0`

### v8.23.0 (2026-11-11)

**新增：角色卡广场上传 + 卡片屏蔽治理 + 后台批量操作 ｜ 修复：智能预测全面重做**
- **广场上传**（`POST /characters/api/cards/upload`，multipart `files`）：登录 + `aichat.use` + CSRF 才能调用；管理员/超管一次最多 50 个文件、直接入库为官方卡（`is_official=1, user_id=NULL, source_type='official'`），普通用户最多 10 个、落为自己的私有 `external` 卡（`is_shared=0`）需显式分享；单文件 ≤10MB，仅 `.json` / `.png`，按小写名去重，单账户上限 200 张；解析复用 `services/ai-chat/card-import.js`
- **卡片屏蔽治理**：新增独立表 `ai_role_blocks`（`role_id` UNIQUE + 原因/操作人/时间），遵守「只 CREATE TABLE、不做 ALTER」约定，存量库下次启动自动建表；被屏蔽的卡在广场对所有人隐藏、仅上传者本人可见（官方卡无归属，屏蔽后对全员消失），屏蔽同时清空 `is_shared`/`share_token` 让旧链接失效，并从 AI 聊天角色选择器与详情中过滤（`frontend.js:ROLE_VISIBLE_WHERE`）；已有会话与已导入副本不受影响
- **下架 / 屏蔽 / 删除三档语义**：下架只收回公开曝光（官方卡降级为 `self`、用户卡失去 `is_shared`/`share_token`）且作者可重新分享；屏蔽对所有人隐藏但上传者可见；删除移除记录并把 `ai_conversations.role_id` 置空。三者均支持批量 `ids`，且每张卡单独写一条活动日志
- **后台批量操作**：官方卡列表支持批量改分类、批量设/取消官方；超管支持全站批量下架、提升、删除、屏蔽（`?blocked=1|0` 过滤）；默认世界书模板支持批量删除 / 启用 / 常驻 / 位置
- **智能预测贴合当前楼层**：历史窗口 12→16 条；新增【本轮重点】（用户上一句 300 字 + AI 最新回复 500 字）单列；系统提示词改为 5 条硬约束（紧扣本轮、严禁复用用户说过的话、口语化第一人称 ≤30 字、N 条意图互不相同、不 OOC）；`temperature` 0.75；多要 2 条候选（`min(count+2, 6)`）以便过滤后仍够数
- **预测去重**：新增 `normReplyText` + `isSimilarText`（完全相同 / 互相包含 / 字符重合率 ≥0.8 / 二元组重合 ≥0.7），对最近 6 条用户发言做 blocklist，能拦住「换个语序讲同一句话」（如 `我丢了那条鱼` vs `我把鱼丢了`）
- **修复：预测全程不出结果**（根因两层）：① `provider.js` 无条件发送 `stream_options`，预测是非流式请求，被服务商直接拒绝（`stream_options should be set along with stream = true`），改为仅 `stream: true` 时下发——同时修复记忆摘要等处共 3 个非流式调用；② 前端 `fetchPredictions()` 原本嵌在 `loadBootstrap().then()` 里、外层 `catch` 为空，任何刷新异常都会静默跳过预测，改为 `finalizeMessage` 内直接调用，bootstrap 只负责刷新列表且失败留 `console.warn`
- **修复：模型 JSON 被截断后当成建议**：`max_tokens` 320→480；兜底解析改为只捞成对的引号片段，半截 JSON 一律丢弃（实测同一截断输入由 1 条脏字符串变为 1 条干净建议）
- **修复：`card-import.js:18` 相对路径少一层**（`../config/app-root` → `../../config/app-root`）。该错误因旧进程在改动前启动而潜伏，一旦重启即 `MODULE_NOT_FOUND` 启动失败
- **群聊场景注入**：群聊其他成员的卡片摘要此前只拼 `system_prompt/personality/description`，`scenario` 从未进入上下文；现先为场景预留额度（`reserve = min(300, 场景长度)`）再截断主体，避免长卡把人设挤掉场景
- **思考过程默认折叠**：流式建盒即带 `collapsed`，正文到达不再展开；用户手动展开后以 `data-user-toggled` 标记，自动折叠逻辑不再抢回
- **修复 `r.json is not a function`**：`utils.js:csrfFetch` 已返回解析后的对象，三处调用又重复 `.json()`（角色卡导入、分享/取消分享、外观自动保存——后者原本 `.catch` 静默失败，等于设置从未落库）
- 验证：预测解析与相似度离线用例 6 组 ALL PASS（含截断 JSON 兜底）；`node --check` 全部改动文件通过；`/health` 返回 `db: ok`、`errorCount: 0`

### v8.22.0 (2026-11-10)

**新增：角色卡广场 + SillyTavern/RP-Hub 全兼容 + 世界书随卡部署 + 外观自定义 + 超管治理**
- **角色卡完全兼容 Character Card V1/V2/V3**：`services/ai-chat/characters.js` 统一归一化 `char_name/char_persona/char_greeting/world_scenario/example_dialogue`（V1）与 `chara_card_v2` 的 `first_mes/mes_example/alternate_greetings/post_history_instructions/creator_notes/character_book/extensions`（V2/V3），落库到 `ai_roles` 的全字段列；导入时自动抽取内嵌世界书 `character_book`（含 V3 的 `extensions.world` 变体）归一化为 `{name, description, entries[]}` 随卡保存
- **修复人设丢失**：V2/V3 卡常把完整人设写在 `description` 而 `personality/scenario/system_prompt` 留空，`context.js` 组装角色块时此前未注入 `description`，导致这类卡得到空人设；现按「世界书包裹角色定义」语义注入 `description/personality/scenario/examples`，对齐 SillyTavern 的 before/after char defs
- **世界书随卡部署**：用某张带 `world_book` 的角色卡新建会话时，前端弹窗预览全部条目、默认全选、可取消勾选后写入会话级 `ai_world_book`（`book_imported` 标记防重复弹窗）
- **角色卡广场**（`/characters` 独立页面，`routes/characters.js`）：游客只读浏览公开卡与官方卡（列表/详情/分类/标签/排序/搜索/分页），登录后一键导入到自己名下（`source_type='hub'`，单账户上限 500）；用户可分享自建卡（`POST /api/cards/share` 生成 `share_token`、深链 `?card=token`）与下架（`/api/cards/relink`）；**广场导入的卡仅限站内自用——`publicCardView` 硬置 `can_export:false`，`hub` 来源既不可再次分享也不可导出，杜绝内容外溢**（导出仅在 AI 聊天页按 `aichat.export` 权限开放）
- **官方种子卡约 100 张**：`server/config/seed-characters/*.json`，联网抓取并人工筛选，全部 SFW（`sfw!==false`），逐卡标注来源 URL / 作者 / 版权许可（MIT 47、Apache-2.0 12、AGPL-3.0 5、Unlicense 5、CC BY-SA 4.0 5、MPL-2.0 4、CC0-1.0 3、未声明 19），47 张含内嵌世界书；`db-seed.js` 的 `seedOfficialCharacterCards` 首次安装按小写名去重幂等播种（`is_official=1, user_id=NULL, source_type='official'`）
- **RP-Hub 式外观自定义**（`public/js/ai-appearance.js` + `ai-chat.css` 的 `[data-ac-*]` 层）：主题/主题色（9 套命名调色板 + 自定义十六进制）/强调色/UI 字体/正文字体/字号/行高/气泡样式/头像形状/密度/背景纹理/宽屏/动效，**仅作用于 AI 聊天页与角色卡广场**；登录账户经 `POST /ai-chat/api/ui-settings` 云端持久化到 `users.ai_ui_settings`，游客落 `localStorage`，页面加载即应用（早于聊天脚本）
- **超级管理员角色卡治理**（`/admin/ai-chat/roles/all*`，`requireSuperAdminJson`）：全量查询所有用户的角色卡（按 `source_type`/官方/已分享筛选 + 分页），统计聚合（总数/官方/已分享/各来源分布/含世界书数/导入与浏览总量/Top 卡），查看详情、强制下架分享、提升/取消官方、强制删除，均写活动日志；普通用户仅能查询自己的卡，未分享则他人不可见
- 验证：ESLint 0 error；服务层集成测试 27 项通过；隔离启动端到端 9 项通过（服务启动、广场列表、广场永不暴露导出、列表项含 id/token 键、官方卡按 id 打开详情、游客详情受 `need_login` 门禁、游客详情省略 `system_prompt`、游客不可导入、带世界书卡详情）；全程针对临时库，未触碰真实 `database.sqlite`

### v8.21.0 (2026-11-10)

**重构：删除全部数据库迁移脚本，表结构以 CREATE TABLE 为单一事实来源**
- 95 个 `ALTER TABLE` 增量迁移列全部折回所属表的 `CREATE TABLE`（涉及 `users`、`permission_applications`、`images`、`ai_conversations`、`ai_messages`、`ai_world_book`、`ai_memories`、`spreadsheets`、`image_shares` 等），`db-schema.js` 由 1373 行精简到 1227 行，77 张表、零 `ALTER TABLE`
- 删除 `server/config/db-dedup.js` 及启动时的去重 / 唯一约束修复调用，同时移除存量 admin 补权、`uid` 回填、`spreadsheets` / `image_shares` 的 PRAGMA 兜底等一次性数据修复逻辑；后台「数据去重」接口 `POST /settings/dedup` 一并下线
- 去重脚本原先创建的 4 个唯一索引（`settings.setting_key`、`image_configs.config_key`、`oauth_providers.provider`、`user_oauth_bindings(provider, open_id)`）迁入 `db-indexes.js`，索引集合与重构前完全一致
- `database.js` 初始化流程收口为「建表 → 安装状态检查 → 默认数据播种 → 索引/唯一约束 → 首次保存」，不再包含任何针对存量库的补丁式修复
- ⚠️ **不再支持旧库原地升级**：字段变更请直接修改 `db-schema.js` 后重新初始化数据库或恢复备份；本地已从 0 部署（删除旧库与 `.setup_completed` 标记 → 全新安装向导）
- 验证：以删除前生产库的 `sqlite_master` 为基线，全新初始化的库逐表比对列定义、逐名比对索引（含唯一约束），结果 **零差异（77 表 / 118 索引）**；安装向导、前台与后台共 9 个页面、AI 聊天 bootstrap 全部正常，启动日志无报错

### v8.20.0 (2026-11-10)

**新增：AI 聊天体验四项增强（对齐 RP-Hub / SillyTavern）+ 账户级使用指南**
- 流式空闲超时：重写 SSE 流式解析，每个数据 chunk 重置空闲计时器（默认 120s 无数据即中断并报「模型响应超时」），与外部停止信号联动，避免上游卡死时前端无限等待
- 平滑节流渲染：流式正文按 60ms 批量渲染（`scheduleRender`/`flushRender`），正文到达时自动折叠流式推理盒，结束/出错时停定时器并落定，降低高频 DOM 写入
- 正则后处理脚本（SillyTavern Regex 式，全栈）：新增 `ai_regex_scripts` 表与 `regex.js` 服务、CRUD/实时测试路由、管理弹窗（列表/编辑/启停/删除/测试）；发送侧（prompt）统一在 `buildContext` 这一所有生成路径必经点应用（发送/继续/模仿/群聊/预测/预览全覆盖），渲染侧（display）在前端 `renderMarkdown` 应用，改脚本即时重渲染；标志白名单、编译/替换 try/catch、单脚本输入长度上限抑制 ReDoS，支持深度范围与捕获组
- 上下文/Prompt 查看器增强：预览弹窗逐条标注来源（系统提示/世界书/记忆/角色卡/群聊框架/知识库/历史…）与 token 估算；因正则已在 `buildContext` 应用，预览即「所见即所送」
- AI 聊天使用指南（Q&A）：28 条常见问题、7 大分类，支持关键词搜索 + 分类筛选 + 手风琴展开；每个账户首次进入聊天页自动弹出一次（`users.ai_chat_help_seen` 服务端标记，跨设备生效），之后可从顶部「❓ 指南」随时手动打开

### v8.19.1 (2026-11-10)

**修复：压缩对话返回 500**
- 压缩时对送入模型的历史加上下文预算（单条截断 600 字、总量上限 12000 字，从最近的旧消息往前取），避免长对话超出模型上下文导致上游报错
- 修正 `max_tokens` 传参位置（改用 `genParams`），此前顶层传参被忽略
- 压缩改为分支感知：按 `current_branch_id` 过滤消息，摘要消息带 `branch_id` 与 `status='done'` 写入
- 数据库删除/写入包进 try/catch，异常返回干净 JSON 而非未捕获错误；新增服务端错误日志
- 前端 `api()` 支持透传超时参数，压缩请求的 60s 超时不再被丢弃（此前固定 20s 中断）

### v8.19.0 (2026-11-10)

**改进：自有 API 不受站内配额限制**
- 非站长用户仅在走站内 API（平台内置/全局模型、Pollinations 免费兜底）时受每日条数与累计配额限制；使用自己填写的 API 模型时完全不限制、不计数、不消耗 token 配额
- 模型解析新增 `is_own` 标记（`ai_models.user_id` 非空即自有），配额检查/消费在自有 API 时像管理员一样豁免
- 覆盖全部生成路径：单聊发送、群聊轮询/手动顶帖、重新生成、智能预测建议
- 前端镜像放行：发送与预测拦截在自有 API 会话不再因配额耗尽而阻止；配额徽章显示「自有 API · 不限量」，切换会话/模型实时刷新
- bootstrap 暴露 `defaultModelIsOwn`，会话未显式选模型时按后端默认解析结果判定

### v8.18.0 (2026-11-10)

**新增：AI 聊天 UI 重写 + 世界书增强 + 流式体验 + 预测建议 + 前后端设置对齐**
- AI 聊天页 UI 整体重写为 RP-Hub / SillyTavern 风格：鸢尾蓝主色 + 瓷白中性色 + 玻璃拟态 + 环境光背景 + 弹性动效，Inter/Lora/JetBrains Mono 字体分层，缺角玻璃气泡、悬浮操作药丸、岛式输入框、深色主题 token 切换（保留全部选择器，JS/EJS 钩子零改动）
- 世界书增强（SillyTavern 式）：二级键（selective/AND）、概率触发、@Depth 按深度插入、递归扫描/token 预算/扫描深度后台可配；角色卡 V2/V3 导入位置映射
- 流式体验升级：思维链（reasoning）折叠展示、截断自动续写提示、代码块 highlight.js 高亮、生成参数快照（finish_reason/continued/temperature）
- 智能预测建议：AI 回复后站在用户角度推荐 3 条可能发送的消息，点击填入输入框；用户可开关（localStorage 持久化，默认关闭），管理员可控制全站总开关与建议条数
- 前后端设置双向完整对齐：上下文预算/历史窗口/思维链/自动续写等 9 项后台可配并真实下发到前端与生成链路

### v8.17.0 (2026-11-09)

**新增：对话压缩 + 聊天中生图 + 后台提供商下拉 + TTS 设置**
- 对话压缩功能：工具栏 📦 按钮一键压缩历史消息为摘要，节省 token；右侧面板支持自动压缩开关和保留条数设置
- 聊天中生成图片：工具栏 🎨 按钮根据对话场景自动生成图片，调用 LLM 生成描述 + Pollinations 免费接口
- 后台模型管理添加内置服务商下拉（与前端一致），选择提供商自动填入 API 端点、显示获取密钥链接
- 修复后台"获取模型"按钮调用错误路由导致 400 的问题
- 新增 sta1n.ai 内置服务商

### v8.16.2 (2026-11-09)

**优化：聊天体验升级 + 上下文压缩 + 后台与前端一致 + sta1n.ai 支持**
- 微信式左右气泡：用户消息靠右、AI 回复靠左，`width: fit-content` 自适应宽度；每条消息显示 token 统计，顶栏显示会话总 token 估算
- 上下文压缩节省 token：长消息（>500 tokens）自动截断并标注；世界书条目按 key+内容前100字去重，超长条目（>2000字）截断
- 后台模型管理添加内置服务商下拉（与前端一致）：选择提供商自动填入 API 端点、显示获取密钥链接，编辑已有模型自动匹配
- 新增 sta1n.ai 内置服务商（`api.sta1n.ai/v1`）

### v8.16.1 (2026-11-09)

**修复：独立页面被误套主站布局（导航栏残留根因）**
- 根因：`express-ejs-layouts@2.5.1` 的 `options.layout || res.locals.layout || defaultLayout` 会跳过 falsy 的 `res.locals.layout=false`，导致中间件设置的独立布局从未生效，页面被套进带导航栏的主站布局
- AI 聊天页 `/ai-chat`：render 选项显式 `layout:false`，彻底去除主站导航栏（修复多版本反馈"布局仍未改"）
- 小说阅读器 `/novels/:id`、`/novels/:id/chapter/:id`：两处 render 加 `layout:false`，独立整页渲染
- 图片分享站 `/image-share/*`：路由器级中间件统一默认 `layout:false`（全站页面自带完整 HTML），保留显式 layout 覆盖与回调渲染语义
- IM 私信页 `/chat/:id` 保持套主站布局（其视图为 body 片段、依赖布局提供 HTML/CSS）

### v8.16.0 (2026-11-09)

**新增 + 修复：群聊扩容至 16 人 + 后台世界书导入 + 线上报障修复**
- 群聊成员上限 8 → 16，成员卡上下文注入按人数均分总预算（封顶 10500 字，≤8 人行为不变），避免大群撑爆上下文
- 后台默认世界书文件导入：SillyTavern lorebook JSON / Markdown，多文件批量，按 key 去重
- 修复后台内联 JSON 未转义 `</script>` 截断引发的 SyntaxError；修复角色创建/导入失败推入 undefined 致群聊弹窗崩溃
- 角色操作限流 10/分 → 30/分；修复聊天页静态资源双版本号畸形拼接（兼容线上旧版 cdn-config）

### v8.15.0 (2026-11-09)

**新增：SillyTavern 群聊 + 聊天页体验升级 + 导出权限管控**
- 群聊（Group Chats）：2–8 角色建群，轮流发言 / 手动指定两种回复模式，成员头像芯片点击触发回复
- ST 式群聊上下文：扮演当前说话人、注入其他成员角色卡、他人发言带名字前缀；消息按说话人显示名字头像
- 聊天页全屏平铺，侧栏仅显示登录用户头像与昵称；会话支持重命名（✎ 按钮 / 双击）
- 世界书文件导入（.md / .json，兼容 SillyTavern lorebook）；聊天记录导入兼容 ST .jsonl
- 导出独立高危权限 aichat.export：普通用户默认无导出权限，前后台导出同步受控
- 后台角色卡管理：PNG / JSON 导入导出、批量删除 / 复制 / 排序移动

### v8.14.1 (2026-11-08)

**修复：AI 聊天页全屏显示与会话列表选择**
- 聊天页全屏布局：去除外边距与圆角边框，铺满整个视口，不展示顶部导航栏
- 修复浏览器自动填充用户名进入会话搜索框、导致列表被过滤为「暂无会话」无法选择的 bug
- 搜索框禁用自动填充，API Key 输入框改用 new-password 阻止凭据自动填充
- 移动端同步全屏布局

### v8.14.0 (2026-11-08)

**重写：AI 聊天 SillyTavern 风格全面升级**
- 右侧设置面板（角色/生成/世界书/记忆/高级 5 标签页）
- 生成参数滑块 + 预设系统（用户私有 + 全局）
- 提示词模板（{{char}}/{{user}} 等变量替换）
- 作者注释（Author's Note）+ 上下文预览
- 消息滑动（备选回复切换）、继续生成、模仿用户
- 后台新增预设/模板管理标签页

### v8.13.5 (2026-11-08)

**新增：输入区实时 Token 估算**
- 输入消息时实时显示预计消耗 token 数（CJK ≈ 1 token/字，其他 ≈ 4 字符/token）
- 超 2000 tokens 橙色警告，超 4000 红色提示
- 发送后自动清零
- AI 聊天页完全独立化（不依赖主站布局），CSS 变量自包含

### v8.13.4 (2026-11-08)

**修复：角色卡导入中文乱码**
- PNG 角色卡改用 TextDecoder UTF-8 解码（atob 返回 Latin-1）
- JSON/聊天记录导入显式指定 UTF-8 编码
- URL 抓取支持 Content-Type/meta charset 编码检测，iconv-lite 解码 GBK

### v8.13.3 (2026-11-08)

**AI 聊天全面优化：SillyTavern 风格功能增强**
- 全屏聊天模式：一键切换，ESC 退出，localStorage 持久化
- TTS 语音朗读：Web Speech API，音色/语速/音调可调，中文语音优先，每条消息独立控制
- 角色卡导入/导出：PNG（SillyTavern tEXt chunk）+ JSON（V2 格式），导出兼容 SillyTavern
- 角色卡头像：创建/导入/导出均支持，角色列表显示头像
- 角色卡分类筛选 + 收藏：搜索框、分类标签、localStorage 持久化
- 聊天记录导出/导入：JSON 格式，导入时新建会话并批量恢复消息
- 从外部 URL 抓取角色卡：Next.js / 嵌入 JSON / meta 标签多策略解析
- 世界书优化：搜索、批量启用/禁用/删除、条目计数
- 新增官方角色「昔涟/Cyrene」（崩坏：星穹铁道），完整 ~8000 字设定
- 角色卡去重：种子数据显式名称去重，清理存量重复官方角色
- 后端字段限制放宽：system_prompt 32K、greeting 2K、description 500 等

### v8.12.0 (2026-11-04)

**在线Office 入口、权限审批与分享链路收口**
- 分享彻底只读：文档分享不再加载 Univer Docs 编辑器，改走服务端 `renderDocFlow` 排版 + 阅读视图；表格分享不再加载约 14MB 的 Univer Sheets 引擎，改由新增 `sheet-html-renderer.js` 在服务端渲染静态表格
- 新增公开接口 `GET /share/:token/page-view`、`GET /share/:token/sheet-view`，只返回渲染结果；不再向访客下发可编辑快照与内部文档 id
- 分享页控件收口：文档仅保留字号 / 页宽 / 大纲，表格仅保留工作表切换，演示文稿仅保留放映 / 翻页；三类分享页统一「🔒 只读」徽标与能力说明，公开分享一律不可下载
- 权限审批闭环：新增 `GET /api/office/permission/pending`（管理员全站 / 普通用户自己创建的文档），入口页顶部可直接通过或拒绝；无权限页按类型改写文案，申请可选 查看 / 评论 / 编辑
- 入口页重构：导航「表格」→「在线Office」；页头能力条 + 三类快速新建 + 导入；带计数的类型分页 + 权限筛选 + 排序；卡片按类型着色、权限徽标、相对时间与「⏳ 审批中」标记
- 修复：新建 / 导入入口此前只对全局管理权限用户可见，拥有 `spreadsheet.access` 的普通用户看不到任何创建入口

### v8.11.1 (2026-11-04)

**修复：打开导入/新建的在线文档时 Univer 抛「n.find is not a function」**
- 根因：Univer 的 `ResourceManagerService.loadResources` 会对 `snapshot.resources` 直接调 `.find`，而空文档模板与 .docx 导入器把该字段写成了字符串 `'[]'`；用真实 Univer 包在浏览器里对照验证——字符串必崩，数组或缺省正常
- 修复：两处模板与导入器改为输出数组，并在文档读写链路（`loadDoc` / `insertDoc` / `PUT /doc`）统一归一化，可解析的旧值还原为数组、非法值兜底为空数组；线上已入库的旧快照无需数据迁移即可打开，再次保存后自然纠正
- 自研演示文稿格式里的同名字段含义不同，不参与归一化
- 附带：CSP 增加 `upgrade-insecure-requests`，HTTPS 页面中 `http://` 的第三方头像（如 `thirdqq.qlogo.cn`）不再报混合内容

### v8.11.0 (2026-11-03)

**Word 文档全量支持 Office：共享渲染层 + 导入导出增强 + 页面视图 / 阅读视图 / 大纲 / 目录**
- 新增 `doc-renderer` 文档中间表示（IR）：把 Univer Docs 快照统一解析为「章节 / 段落 / 带样式文本片段 / 表格块 / 图片块 / 超链接区间 / 脚注」，.docx 导出、HTML 导出、打印预览、阅读视图共用同一份结构
- 新增 `doc-html-renderer` HTML 渲染器：富文本样式（粗体/斜体/下划线/删除线/颜色/字号/字体）、表格（合并单元格与边框）、超链接、页眉页脚与页码、自动目录、脚注、有序/无序列表、分栏布局；本地图片内联为 data URI，导出的单文件 HTML 可离线打开；内置 `@media print` 规则与阅读模式两套样式
- .docx 导入增强：表格解析为文档内表格块（保留行列与合并单元格）、图片经 mammoth `convertImage` 提取并落盘到站内媒体目录（超限自动回退 base64）、`<a>` 链接转为超链接区间、颜色/字号样式保留
- .docx 导出增强：插图写入 `word/media` 并建立图片关系，表格输出 OOXML `<w:tbl>`（含 `<w:gridSpan>`/`<w:vMerge>`），超链接输出 `<w:hyperlink>` 与外部关系、配套 Hyperlink 字符样式，自动生成页眉页脚部件与 `TOC \o "1-3" \h \z \u` 目录域（Word/WPS 打开后可右键更新）
- HTML / Markdown 导出改走共享渲染层，与 .docx 保持同一份文档结构；新增 `format=reading` 阅读版导出
- 新增 `WORD-OFFICE-PARITY.md` 记录已实现能力与剩余限制
- 页面布局视图：编辑器新增「📐 页面视图」，按页面设置真实分页——`renderDocFlow` 下发分节几何与 CSS，`doc-layout` 在同源 iframe 内实测内容高度、按行边界把段落拆到跨页，加粗/颜色/超链接等内联样式拆分后不丢；支持 40%–250% 缩放、适应宽度、cm 标尺（涂出页边距禁区）
- 页面设置：纸张（A4/A5/B5/Letter/自定义）、纵横方向、四边边距、1–4 分栏、起始页码，新增 `GET/PUT /api/spreadsheet/:id/page-setup`，改动写版本快照并广播 `docReload`；页眉页脚在布局视图内点击即编辑，支持 `{PAGE}` `{NUMPAGES}` `{SECTION}` 占位符
- 未保存预览：`POST /api/spreadsheet/:id/page-view` 接收编辑器当前快照，改动不必先落库即可查看分页；`?mode=layout|reading` 为阅读视图预留入口
- 打印 / 存为 PDF：布局视图自带 `@media print`，隐藏标尺与页码提示、每页 `break-after: page`，走浏览器打印管线
- 修复：Univer 回传快照不含页面设置字段，编辑器保存一次即清空刚配置的纸张/边距/分栏——落库前用 `preservePageSetup` 从原快照补回
- 修复：页眉页脚只读取分节符上的 `headerFooterConfig`，写在文档级页面设置里的页眉页脚始终不渲染
- 打印对话框：页面视图「🖨️ 打印 / PDF」可选页码范围（全部 / 从 X 到 Y）与是否带页眉页脚，范围外的页打印时整页移除，打印结束自动还原；`{PAGE}` `{NUMPAGES}` 按物理页逐页解析
- 服务端导出 PDF：`POST /api/spreadsheet/:id/export-pdf`，打印页内联同一份 `doc-layout.js` 交给无头浏览器实测分页，`@page` 按页面设置的磅值换算毫米，PDF 页面盒子与屏幕分页等大（A4 实测 MediaBox 594.96×841.92 pt），内嵌中文字体子集与 `ToUnicode`，文字可选中搜索
- Chromium 不随包分发（2 核 2G 服务器装不下），沿用 LibreOffice 的探测模式：`CHROMIUM_PATH` 或 PATH 里的 `chromium` / `chromium-browser` / `google-chrome` / `microsoft-edge`；未安装返回 501 中文提示并自动改走浏览器打印另存 PDF；`deploy.py` 新增 `DEPLOY_INSTALL_CHROMIUM=1` 可选安装
- 小服务器保护：同一时刻只跑一个浏览器实例（并发请求返回「服务器正在生成其他 PDF，请稍后重试」），独立 profile、`--disable-dev-shm-usage`、临时目录用完即删，仅 root 运行时才加 `--no-sandbox`
- 修复：图片宽高与目录层级未校验数值区间，字符串值可撑破 `style` / `class` 属性
- 阅读视图：编辑器新增「📖 阅读」，连续排版不分页，沿用服务端 readingMode 样式与同一份 `page-view` 数据；字号 14–24px、页宽（窄栏 / 标准 / 宽栏 / 自适应）即时调整，可直接打印
- 大纲窗格（🧭 大纲）：视图左侧按标题层级列出全部标题并缩进对齐，点击滚动定位并闪动高亮目标段落，滚动时自动跟随当前章节；编辑态大纲直接读本地快照，不必先保存
- 段落样式面板（🎨 样式）：左列段落清单（标号 + 预览 + 当前样式），右列「正文 / 标题 1–5 / 大标题 / 副标题」，点选即应用命名样式；设为标题的段落立刻进入大纲与目录数据源，设为正文即取消标题
- 目录自动生成（📑 生成目录）：离屏挂载一次页面视图（`?mode=layout&toc=0`，排除目录自身占位）实测每个标题落在第几页，在文档开头插入「目录 + 条目」，条目按级别缩进并用制表符点线前导把页码推到右边界；再次点击先删旧块再插入，等价 Word「更新域」
- 渲染层：段落里的制表符统一渲染为弹性间隔 + `.doc-tab` 点线前导，页面视图 / 阅读视图 / 打印 / PDF / HTML 导出共用同一结果；按制表符切分文本片段套样式，避免加粗等标签被 tab 劈开
- 修复：Univer 1.3.1 的 `FDocument` 没有 `getSnapshot`，编辑器取快照返回 null，导致页面视图与目录静默无数据——改走 `save()` 并逐级回退
- 修复：导入文档的段落不带 id，facade 的 `getText / getInfo / getRange / setStyle / remove` 全部抛「Multiple document paragraphs with id undefined found」——样式与目录改写「快照偏移量 + `doc.command.set-paragraph-named-style` + `deleteRange`」路径，不依赖段落 id

### v8.10.0 (2026-11-03)

**演示文稿全量支持 Office：放映引擎 + 编辑能力 + 导入导出**
- 新增 `PPTScene` 共享渲染层：编辑器、放映、分享页、嵌入页、打印与导出统一按 960×540 逻辑坐标渲染，同一文档各入口版式一致
- 新增 `PPTShow` 放映引擎：全屏（被拒时页内铺满）、切页动画、键盘/单击/右键翻页、跳页面板、黑屏白屏、画笔/荧光笔/激光笔标注与撤销擦除、总计时与排练计时（写回 `slide.timings`）、自动放映（可优先用排练时长）/循环/放映范围、演讲者视图独立窗口（当前页 + 下一页 + 备注 + 计时 + 页列表 + 标注同步）、隐藏页跳过、超链接点击
- 编辑器补齐四类元素（文本/形状/图片/表格）、6 种版式、旋转/透明度/层级/对齐分布、框选多选、复制粘贴、撤销重做、备注栏、右键菜单、F5 与 Shift+F5
- .pptx 导入增强：图片、表格、形状（带文字的形状按形状导入，普通文本框仍按文本导入）、备注、超链接、切页动画、隐藏页与背景图
- 导出：.pptx（手写 OOXML，含媒体/备注页/超链接关系）、放映版 .html（单文件离线翻页、图片内联 data URI、打印样式）、打印 / 存为 PDF
- 分享页支持全屏放映，新增 `/share/:token/embed` 无界面嵌入视图（带访问者 IP 水印）
- 修复：放映面板 `display` 覆盖 `[hidden]` 导致跳页面板长期遮挡画面；排练计时丢失末页时长、按 R 结束时时长记到上一页；新建演示文稿默认模板版式；编辑器保存状态卡在「加载中…」

### v8.9.3 (2026-11-02)

**文档/演示文稿分享修复 + 全格式 Office 导入**
- 分享：`/share/:token` 按 `doc_type` 分流，新增 Univer Docs 只读分享页与演示文稿放映分享页，文档/PPT 分享不再打开空白；编辑器分享弹窗按统一响应结构解析，链接复制恢复正常
- 导入：`/office` 与后台「📥 导入文件」支持 `.xlsx / .xls / .csv / .docx / .pptx / .doc / .ppt`，按扩展名分派创建表格 / 文档 / 演示文稿并直接打开
- `.docx`：中文样式名（标题 1–6）映射为 Univer `namedStyleType`，保留加粗/斜体/删除线/颜色/字号、项目符号与段落层级；表格降级为逐段文本并给出提示
- `.pptx`：EMU 坐标按幻灯片实际尺寸等比换算到 960×540 画布，保留字号（磅）、粗体、对齐、文字颜色与页面背景；图片元素跳过并提示
- `.doc / .ppt`：服务器装有 LibreOffice 时自动先转 `.docx/.pptx` 再导入，否则返回可操作的中文提示（`deploy.py` 提供 `DEPLOY_INSTALL_LIBREOFFICE=1` 可选安装）
- 上传上限：导入体积由 `OFFICE_IMPORT_MAX_MB`（默认 50）统一驱动后端 multer 与前端校验文案；>10MB 文档导入即落 `data/office-docs/` 文件存储
- 内存保护：解析需整包 Buffer，导入改为同一时刻单任务，并发请求返回「服务器正在导入其他文件，请稍后重试」
- 中文文件名乱码修复：busboy 以 latin1 解码 multipart 文件名，落库前统一转回 UTF-8（含批量导入的表名与描述）
- 导入失败提示由 `alert()` 改为弹窗内红色提示条，413 附带 Nginx `client_max_body_size` 排查指引

### v8.9.2 (2026-11-02)

**修复 vendor 资源被边缘缓存钉死导致新版编辑器送不到用户手上**
- 现象：`univer.min.js` 已重新构建并部署到源站，线上仍持续报 `Identifier "..." already exists` / `Plugin version mismatch`
- 根因：`/vendor/univer/univer.min.js` 的 URL 没有版本指纹，而 Nginx 静态 location 对所有 `.js/.css` 下发 `expires 30d + Cache-Control: public, immutable`，Cloudflare 边缘照此缓存（实测 `Age` 递增、返回旧文件的 `Last-Modified`/`ETag`），源站文件已更新但边缘仍吐旧包；`immutable` 又让浏览器跳过 revalidate，老访客 30 天内拿不到修复
- vendor 引用改用项目既有的 `cdn.getUrl()` 指纹机制（其他 vendor 资源早就这么写，Univer 这几行漏了）：输出 `?v=<应用版本>`，随每次发版自动变化 → 缓存键自动失效，无需手动刷新 CDN；启用 CDN 域名时同样自动切换
- Nginx 静态策略分档：`/vendor/*`（指纹引用）长缓存 365d + immutable；图片/字体维持长缓存；普通 `.js/.css` 不再由 Nginx 直出，交给 Node 的 `no-cache` + ETag 协商（未变更返回 304），与 `server/app.js` 既有注释意图对齐
- 验证：4 个受影响模板 EJS 编译通过，实测 CDN 关闭/启用/未注入三种场景的输出，生成的 Nginx 配置不再包含 `css|js` 直出项

### v8.9.1 (2026-11-02)

**修复在线Office文档编辑器启动崩溃、头像混合内容**
- 修复：在线文档打开即白屏报错（`[redi]: Cannot find "..." registered by any injector` / `Expect 1 dependency item(s) for id "..." but get 0`，伴随上百条 `Identifier "..." already exists`）。根因是 `@univerjs/preset-sheets-*` 用 `^1.0.0`、`@univerjs/preset-docs-*` 用 `1.3.1`，npm 装出两套核心版本并被同一 IIFE 打包两次，DI 标识符重复注册、`PluginService` 检测到 core 1.0.0 与 plugin 1.3.1 版本不匹配
- 修复：9 个 Univer preset 全部锁定精确版本 `1.3.1`（去掉 `^`，防止 `npm install` 再次解析出多份核心），`node_modules` 无嵌套 @univerjs 副本，构建产物由 42.8MB 降到 13.3MB
- 验证：浏览器实跑 docs / sheets 两种预设初始化，控制台 0 error / 0 warn，表格编辑器无回归
- 修复：第三方登录（QQ / 微博 / 微信等）头像以 `http://` 绝对地址入库，HTTPS 页面触发浏览器 Mixed Content 拦截。现在写入前统一升级为 `https://`，存量数据启动时一次性改写（`users.avatar` 与 `user_oauth_bindings.avatar`）

### v8.9.0 (2026-11-02)

**在线表格升级为在线Office（文档 + 表格 + 演示文稿）**
- 新增 Univer Docs 在线文档编辑器：富文本编辑、多人协同（在线协作者头像 + 增量轮询）、3 秒防抖自动保存（乐观锁）、历史版本快照与恢复、批注评论、分享链接、文档级权限、AI 助手（润色 / 续写 / 翻译 / 总结）
- 新增演示文稿编辑器：幻灯片缩略图导航、文本元素就地编辑、新增幻灯片、自动保存、协同轮询、版本历史、分享与权限
- 统一入口 `/office`：列表页按类型（📄 文档 / 📊 表格 / 📽️ 演示文稿）+ 权限双重筛选，新建对话框选择类型；编辑器路由按 `doc_type` 自动分发
- 向后兼容：`/spreadsheet` 与 `/spreadsheet/:id` 自动重定向到新入口，存量表格零迁移
- 大文件支持：新增文件级存储层（`server/utils/office-doc-store.js`），文档 JSON >10MB 自动落文件系统 `data/office-docs/`（原子写入：临时文件 + rename），SQLite 仅存路径，支持最大 500MB
- 数据库扩展：`spreadsheets` 表新增 `doc_type` / `doc_file` / `doc_template` / `slide_count` / `word_count` 列（启动幂等迁移，默认值兜底）
- 文档校验按类型分流：spreadsheet 校验 sheets/sheetOrder/cellData，document 校验 body/dataStream，presentation 校验 slides
- Univer 构建包（`scripts/build-univer.mjs`）加入 `@univerjs/preset-docs-core` 与 `preset-docs-drawing` 及中文语言包；新增依赖 reveal.js（演示渲染）、mammoth（docx 导入）
- 后台同步：「在线表格管理」更名「在线Office管理」，列表增加类型列，创建表单支持三种文档类型

### v8.8.2 (2026-11-01)

**全面性能与安全优化（20 项）**
- 性能：CSP nonce 与 session secret 的 crypto  require 提升到文件顶部；静态资源请求跳过 settings/navPages 注入；活动日志路由匹配预排序；上传路径判断去 split/join
- 安全：CSRF 双提交 Token 改 `crypto.timingSafeEqual` 恒时比较（防时序侧信道）；multipart 请求不再整体绕过 CSRF，改由 X-CSRF-Token 头校验
- 数据库：better-sqlite3 预编译语句缓存（LRU，上限 500）；设置批量 upsert 改 INSERT OR REPLACE + 事务；会话存储 5 条语句预编译；默认权限授予包进事务；补 ai_image_records.reference_image 索引
- 内存：限流器每实例独立 Map + 1 分钟清理 + 条目上限 5 万；LRU 缓存利用 Map 插入序实现 O(1) 逐出；监控面板 CPU 型号/核数缓存 + 差分 CPU 占用；决策缓存 1 万条 FIFO 上限
- 架构：frontend.js 拆分出 `routes/ai-image.js`（9 条路由，1852→1478 行）；auth.js 拆分出 `routes/two-factor.js`（4 条路由）；活动日志写入改队列批量落库（50 条 / 2 秒事务 flush，失败重入队）
- 监控：请求计数 / 错误计数 60 秒周期重置；新增 stop() 清理定时器

### v8.8.1 (2026-10-23)

**依赖安全加固（高危漏洞清零）**
- 全量依赖安全审计（npm audit，官方 registry）：12 个受影响依赖（1 危急 / 6 高危 / 4 中危 / 1 低危）全部修复，仅剩 quill 1 条低危（CVE-2025-15056，官方无修复版本，属已接受风险）
- 自动修复：express 4.22.2→4.22.3、body-parser 1.20.6→1.20.9、qs 6.15.3→6.16.1、proxy-addr 2.0.7→2.0.8（危急，IPv4-mapped IPv6 信任子网 IP 欺骗）、adm-zip 0.6.0→0.6.1、sanitize-html 2.17.7→2.18.1、follow-redirects 1.16.0→1.16.1、source-map-js 1.2.1→1.2.2 等
- 手动升级（major）：multer 1.4.5-lts.2→2.5.0（修复 CVE-2026-5079 嵌套字段名 DoS、CVE-2026-3304 畸形请求 DoS 等高危）、nodemailer 9.1.1→10.2.1（修复 addressparser 回溯 DoS 等 6 条，需 Node≥20）、xlsx 0.18.5→0.20.3（SheetJS 官方 CDN，修复原型污染 + ReDoS）
- 回归验证：npm audit 复检（12→1）、multer 真实上传 / xlsx 读写回环 / nodemailer 发信管线 / better-sqlite3 原生模块冒烟测试全通过，server 全部路由模块语法检查 0 错误

### v8.8.0 (2026-10-16)

**全站动漫风格主题统一改造**
- 全站动漫风格主题统一改造（樱花粉 × 薰衣草紫，明暗双模式）

### v8.7.0 (2026-10-04)

**权限体系重建与收紧（P0 治理）**
- 权限点重建：67 个细粒度权限点、七类分组（basic 前端访问 / content 内容管理 / community 社区与消息 / image 图片分享 / ai AI 应用 / spreadsheet 在线表格 / system 系统管理），新增 category / high_risk / sort_order 元数据（启动幂等迁移，存量权限点自动补全分类与高危标记）
- 匹配规则升级：模块全权 `X.manage` 自动包含模块内全部子权限、`*.edit.all` 覆盖 own、通配符（模块前缀 .*）、权限过期（expires_at）自动失效；统一 `hasPermKey` 判定，避免"同名不同权"误判
- 高危权限表驱动判定（27 项）：用户 / 权限 / 设置 / 数据管理、批量删除类权限统一按高危管控
- 分级授权：grant / revoke 校验 perm_key 真实存在（防伪造权限键）；基础权限持 `permissions.manage` 即可授予 / 撤销，高危权限仅超级管理员可授予 / 撤销；沿用 canOperateUser 防线（不能操作自己 / 非超管不能动超管 / 同级不可互操作）；授权 / 撤销全程审计并标注（高危权限）
- 前端权限页重做：按七类分组展示、高危 🔴 标记、授予 / 撤销弹窗（已拥有置灰、高危项非超管禁用）、矩阵对超管行显示"所有权限"
- 默认权限收紧：注册 / 后台创建 / 批量导入 / OAuth 登录的新用户统一仅授 3 项基础访问（主页 / 文章 / 图片分享）；站点统计权限（`site_stats.view`）回收——普通用户一律移除，仅管理员及以上持有；存量用户一次性迁移补齐 / 收窄默认集（幂等标记键防重，不动手动授予权限）

**批量管理（账户后台优化）**
- 用户管理页新增勾选批量操作：批量批准启用 / 禁用 / 删除 / 改角色 / 指定上级，单次 ≤200 人
- 批量逻辑收敛到 `server/services/batch-user-ops.js` 单一实现，与单用户路由共用同一套越权保护（self 保护 / 角色层级 / 注销账号锁定 / 至少保留一名活跃超管）
- 性能与 502 治理：每处理 20 人 setImmediate 让出事件循环（批量期间健康检查与其余请求不被饿死）；删除的关联数据清理按每用户独立事务，单用户失败只回滚该用户；失败明细上限 200 条防响应体膨胀

**502 治理（稳定性）**
- bcrypt 哈希改异步模式（bcryptjs 异步在轮次间让出事件循环），批量导入 / 创建不再以同步哈希卡死进程（Nginx 侧表现为 502 / 504）
- 服务端超时重配：`server.timeout = 0`（长任务 socket 不再被 Node 掐断）、`requestTimeout = 120s` 单请求整体上限、`headersTimeout 60s < keepAliveTimeout 65s`，超时兜底交由 Nginx `proxy_read_timeout`（300s）
- 启动命令带 `--expose-gc --max-old-space-size=768`（见 package.json scripts），大文件 / 大批量场景堆内存可控
- 修复：`ensureSetupStatus` 纠正存量库 `setup_completed=false` 导致默认数据（权限种子 / 回收迁移）被整体跳过的隐患
### v8.7.1 (2026-10-04)

**后台设置页收紧为仅超管**
- 「服务器设置」分组（CDN设置 / 系统更新 / 备份管理 / 服务器维护 / 服务器日志 / 项目管理 / 重置服务器）与「网站设置」分组（基础设置 / SMTP配置 / 第三方登录 / 协议设置 / 弹窗设置）侧边栏入口与全部路由改为仅超级管理员可见可操作
- 路由守卫：`/settings/basic`、`/settings/smtp`、`/settings/agreement`、`/settings/popup` 挂载由 `hasPermission('settings.manage')` 收紧为 `isSuperAdmin`；`/settings/oauth`（第三方登录配置，含 client_secret 掩码回显）同步收紧
- API 端：`/api/v1/admin/settings`（GET / PUT）由 `settings.manage` 权限收紧为仅超管 Token
- 验证：后台侧边栏渲染 26/26 通过（admin 两设置分组均不可见，超管均可见），启动冒烟正常
### v8.7.9 (2026-10-06)

**点击通知自动跳转到对应页面**
- 通知接口（GET /api/notifications）为每条通知注入跳转链接 link，点击铃铛通知即自动跳转到对应页面
- 跳转映射：文章 /articles/:id、图片 /image-share/image/:id、动态 /community/post/:id、用户主页 /user/:id、私信 /chat/:id、改密页
- 权限申请通知按角色分流：管理员收到审批通知 → 我的审批页（带申请 id 深链高亮）；普通用户收到结果通知 → 申请记录页
- 新增 community_post 通知类型跳转（点赞/评论动态）
- 我的审批页支持 ?id= 深链：自动滚动并高亮对应申请行
- 验证：12 类通知跳转链接 12/12 通过；启动冒烟正常

### v8.7.8 (2026-10-05)


**审批链异常自动流转 + 审批进度/时间戳可视化**
- 异常自动流转：审批链解析（stage1/stage2）沿上级链自动跳过异常账户——用户被禁用 / 删除 / 降级为普通用户时，申请自动流转到下一个有效管理员或超级管理员；全链失效或链路信息不可恢复时由超管兜底
- 审批进度实时查询：权限管理页、我的审批页、用户申请记录页均新增进度列，实时显示当前阶段待审批人（如「一级审批中 · 待：张三」/「三级终审中 · 待：超级管理员」）
- 审批时间戳：三处页面新增时间线展示——提交时间、一级通过时间、二级通过时间、终审/驳回时间
- 视图行尾治理：修复 permission-apply.ejs 的 CRCRLF 行尾污染
- 验证：正常链、禁用流转、全链失效兜底、删除兜底、审批时间戳写入、三页面渲染 15/15 通过；启动冒烟正常

### v8.7.7 (2026-10-05)


**修复最小权限集管理员审批 403**
- 根因：审批路由（approve / reject）此前要求 `permissions.manage`（超高危权限）。v8.7.5 起新晋升管理员仅持最小权限集（不含该权限），在「我的审批」页点击批准 / 拒绝即被权限门禁拦截返回 403
- 审批本质是审批链职责：`canApproveApplication` 已按上级链做细粒度校验（越权者即使持权限也 403；链缺失由超管兜底）。现审批门禁改为角色校验（admin / super_admin），不再依赖 `permissions.manage`
- 授予 / 撤销 / 权限管理页仍保持 `permissions.manage` 门禁不变（权限管理 ≠ 审批职责）
- 验证：最小集管理员（无 permissions.manage）审批高危 200 → stage2、拒绝 200、普通用户审批 403、超管不越级 403、grant 门禁保留 6/6 通过；启动冒烟正常

### v8.7.6 (2026-10-05)


**修复我的审批页 500（v8.7.4 行级权限回归）**
- 修复 /admin/my-approvals 500 Internal Server Error：v8.7.4 引入行级数据权限时，`scopeSql` 过滤条件被同时注入用户列表查询与我的审批页查询，但我的审批页路由内未定义该变量，访问即抛 ReferenceError → 500
- 我的审批页现与用户管理同数据范围：非超管仅加载自己及下级树用户的待审批申请（再叠加审批链判定），超管不受限（链缺失申请由超管兜底可见）
- 回归验证：权限管理页用户矩阵、待审批 / 全部申请记录数据范围不受影响
- 验证：adm1 / adm3 仅见各自子树申请、超管 200 且链缺失兜底可见、权限矩阵 / 申请过滤回归 7/7 通过；启动冒烟正常

### v8.7.5 (2026-10-05)


**管理员最小权限集 + 改角色二次确认修复**
- 自动创建 / 晋升管理员（单用户改角色、批量改角色、CSV 导入 role=admin）不再自动授予全部权限，改为仅授予管理员最小权限集：基础访问（主页 / 文章 / 图片分享）+ 用户管理（users.manage）+ 站点统计（site_stats.view）；其余权限（含高危 / 超高危）由管理员本人走权限申请流程（高危二级 / 超高危三级审批）
- 存量已授权权限在晋升时保留（不回收），仅不再自动追加全量
- 修复改角色二次确认断裂：后端要求改角色输入操作者登录密码（防账号被盗后单点提权），前端用户管理页（单用户下拉、批量改角色）此前未实现密码输入导致操作必然报 400；已补统一高危二次确认弹窗（目标与目标角色展示、密码输入、错误提示），密码错误 403 并留审计
- 行尾卫生：修复脚本统一换行引入的 CRCRLF 污染（users.js / users.ejs / permissions.ejs / README）
- 验证：二次确认三态（无密码 400 / 密码错误 403 / 正确 302）、单用户与批量晋升仅最小集 5 项、存量权限保留（5+1）、批量无密码 400、EJS 渲染 11/11 通过；启动冒烟正常

### v8.7.4 (2026-10-05)


**用户数据范围（行级权限）**
- 用户管理 / 权限管理页新增行级数据权限：管理员（含拥有 `users.manage` / `permissions.manage` 的非超管）仅能查询 **自己 + 直接下级 + 递归再下级**（其审批队列子树）的用户
- 无法查询同级管理员、上级、其他分支与孤立用户；超级管理员保持全量；普通用户即使被授予用户查看权限也仅见自己
- 覆盖范围：用户列表（含关键词搜索、角色 / 状态过滤、分页计数）、权限管理页用户矩阵、待审批申请与全部申请记录（同一数据范围）；原单用户操作防线（不可操作同级 / 上级 / 超管）保持不变
- 前端提示同步更新：只读模式说明与权限管理说明标注数据范围
- 验证：多级树场景（超管 → adm1 → adm2 → userB / adm1 同级 adm3 → userC / 孤立用户 / 普通用户）列表可见性、搜索、分页、矩阵、申请记录 13/13 通过；启动冒烟正常

### v8.7.3 (2026-10-04)

**超高危权限三级审批**
- 权限体系新增超高危标记（ultra_high_risk）：从 27 项高危中划出 9 项核心治理权限（账号类 users.manage / users.role.manage / users.delete / users.create；权限类 permissions.manage / permissions.grant / permissions.revoke；系统类 settings.manage / data.manage），启动幂等迁移自动打标（表驱动 + 兜底清单双保险）
- 审批链升级为三级：超高危权限申请 = 对应管理员 → 上级管理员 → 超级管理员终审；二级通过后转交任意超管终审，普通管理员不可审批超高危终审；高危（非超高危）保持原二级链不变
- 前端全面标注：权限管理页 / 权限申请页 / 我的审批页新增「☣ 超高危」标签与三级审批提示（☣ 超高危 vs 🔴 高危 vs 🟢 基础）；授予 / 撤销沿用高危分级（仅超管）
- 修复存量 bug：db-seed 默认项目 INSERT 占位符数量与表列不匹配（projects 表 6 列 7 值），全新安装路径会中断初始化，已修正
- 验证：迁移 + 种子、三级审批全链路（申请 → 一级 → 二级 → 三级 → 生效、越级 / 无关管理员拦截、高危对照）、三视图渲染 18/18 通过；启动冒烟正常

### v8.7.2 (2026-10-04)

**批量导入支持权限列**
- 导入模板 / 解析新增 permissions（权限）列：CSV 与 Excel 均可填写，逗号或分号分隔权限键（如 `articles.view, image-share.upload`）；CSV 模板对含逗号的权限值自动引号转义（解析器支持引号字段）
- 逐行校验：权限键必须真实存在（一次性加载权限表校验，防逐行查询），不存在的权限导致该行导入失败且不创建用户；非管理员角色在默认 3 项基础权限之上追加授予导入权限；管理员角色仍按全量权限晋升（不受权限列收窄影响）
- 导入仅超管可执行，权限授予沿用分级授权同源校验（含高危权限合规）；审计日志在导入明细中记录「授予权限 N 项」

### v8.6.0 (2026-10-04)

**用户批量导入（超管）**
- 新增：后台「用户管理」📥 批量导入——CSV（UTF-8/GBK 自动识别）/ Excel（xlsx、xls）上传，中英文表头五列（用户名/密码/邮箱/角色/上级管理员），单次 ≤1000 行、≤10MB
- 逐行校验容错（用户名≥3字符、密码≥8位、查重），两段式写入支持同文件内互指上级；导入结果即时反馈成功/失败数与逐行失败原因（行号 + 用户名 + 原因）
- 新增 `user_import_logs` 导入历史表（启动自动迁移），后台可追溯每次导入的文件名/总数/成功失败数/操作人/失败明细（≤200 条）
- CSV / Excel 模板下载接口（CSV 带 BOM 防 Excel 乱码）；非超管调用导入接口一律拒绝

**权限二级审批流**
- 新增：审批流引擎 `permission-flow.js`——基础权限 = 对应管理员审批 → 系统自动确认生效；高危权限（用户/权限/设置/数据管理类，或管理员申请任意 `.manage` 权限）= 对应管理员审批 → 其上级终审后生效
- `users` 表新增 `superior_id` 列（对应上级管理员），超管可在用户管理页为每个用户指定/清除；校验存在性、角色（admin/super_admin）、防自指、防循环审批链
- 未指定对应管理员时由超级管理员兜底审批；已指定后超管不可越级审批（链式身份校验）
- `permission_applications` 表迁移新增审批流字段（approval_stage / high_risk / approved_by_admin / approved_by_superior / system_confirmed_at 等）
- 新增「我的审批」页（/admin/my-approvals，侧边栏入口）：集中处理自己作为指定审批人的待办申请；待审表显示类型（基础/高危）与当前阶段，申请历史展示完整审批链（一级审批人 → 二级审批人 → 系统确认生效）
- 前台「权限申请」页显示对应管理员姓名与审批阶段（一级审批中 / 二级审批中）；申请、各级审批、拒绝全程站内通知 + 审计日志

**后台管理界面优化**
- 用户管理页重构：关键词/角色/状态筛选 + 分页（50/页，条件跨页保留）、上级管理员列（超管 ⚙️ 弹窗设置）、非超管只读模式保留
- 联动查询：用户管理 ↔ 权限管理双向跳转，跳转后自动高亮滚动定位目标用户行
- 性能：权限页用户权限矩阵改 GROUP_CONCAT 消除 N+1 查询、申请列表限 200 条、用户列表查询分页
- 修复：后台侧边栏当前页高亮从未生效（`req.path` 在挂载于 /admin 的子路由内是相对路径，改为 `baseUrl + path` 拼接）

**文档**
- 新增《账户功能使用手册》（[docs/账户功能使用手册.md](./docs/账户功能使用手册.md)）：导入表头格式、审批流程图解、界面操作说明与常见失败原因排查

### v8.5.0 (2026-09-25)

**表格自动识别链接与安全跳转**
- 新增：整格 `http://` / `https://` / `ftp://` 纯文本 URL 自动转为可点击超链接（Univer 原生蓝色下划线样式）；打开文档全量扫描存量文本，数据动态更新（本地编辑 / AI 写入 / 程序化赋值 / 撤销重做 / 远端同步）后自动重扫
- 防误触：严格整格匹配 + `new URL()` 双重校验（无空白、协议合法、域名存在），「请访问 https://x.com」等混合文本不误转
- 跳转：站内链接（域名一致）免确认直接新窗口打开；站外链接弹出安全确认框（⚠ 图标 + 「这是外部链接，可能存在安全风险，是否继续访问？」+ 目标域名/完整地址 + 取消/确定），确认后 `noopener,noreferrer` 打开
- `ftp://` 协议：包装 Univer 链接解析服务实例，绕过其内置 http/https/mailto 白名单拦截；锁定（只读）模式下识别与跳转照常（仅本地展示不回写）

**修复既有静默失效（程序化写入路径）**
- 修复：此 Univer 版本 `sheet.command.set-range-values` 依赖当前选区、忽略 `cellValue` 参数——链接转换 / AI 公式写入 / 远端同步三处改走 `sheet.mutation.set-range-values` mutation
- 修复：FWorkbook 门面无 `syncExecuteCommand` 方法，远端单元格同步此前一直静默异常并回退「整页重载」兜底；评论定位跳转所用选区命令不存在，改用 `sheet.operation.set-selections`

### v8.4.0 (2026-09-25)

**表格公开只读（全员可查看开关）**
- 新增：spreadsheets 表 `is_public_read` 列（启动自动迁移），开启后所有登录用户至少拥有只读查看权限（等级 1），无需逐个授权
- 公开只读访客同样受内容保护与水印约束：不可编辑、不可导出、防复制与用户名/IP 溯源水印照常生效
- 前台权限面板新增「🌐 公开只读」开关（管理者可用），顶栏与列表卡片显示 🌐 徽标；开关切换记录审计 `perm_public` 并实时广播在线编辑端

**后台表格权限管理**
- 新增：后台表格列表每行「权限」操作，弹窗支持公开只读开关、下拉选择用户直接授权、已授权列表一键撤销（单项权限粒度）
- 新增：批量管理操作 `public-read` / `public-read-off`，可批量开启/关闭公开只读（沿用 200 上限、逐项容错、审计与广播）
- 授予/撤销/公开开关均记录审计日志（`perm_grant` / `perm_revoke` / `perm_public`）并发送站内通知；授予自动通过同类待审批申请

**授权体验优化**
- 授权用户选择框从手动输入改为下拉选择，展示全部 active 用户（用户名 + 昵称），后台下拉自动排除文档创建者
- 授权 API 支持按 `user_id` 精确授予（保留用户名/邮箱手动输入兼容）

### v8.3.0 (2026-09-25)

**文档水印系统与访客 IP 溯源**
- 新增：动态水印全链路——编辑器页显示「昵称 #用户ID · IP」、公开分享页显示「只读分享 · IP」，SVG 平铺全屏、12% 透明度，不影响原文可读性
- 修复：水印 IP 此前取到的是反向代理 IP；新增 `server/utils/client-ip.js` 统一从 `X-Forwarded-For` 首段解析真实访客 IP（仅展示用途；限流/审计仍走 `req.ip` + `TRUST_PROXY`），Nginx 反代下无需额外配置即可显示访客 IP
- 修复：评论面板无法打开（开合逻辑误写为「读取再写回」的无操作 toggle，改为标准状态翻转）

**只读内容保护加固**
- 新增：permLevel=1 用户防复制内容保护（禁复制/剪切/右键/选择/拖拽，拦截 Ctrl+C/X/A/P/S/U 与 F12，PrintScreen 清空剪贴板，失焦遮罩，打印替换），输入框按 `data-ss-copy-ok` 白名单豁免
- 服务端：导出 API 对 permLevel<2 用户返回 403，编辑器隐藏导出按钮
- 缓存：`/js` `/css` 静态资源改为 `no-cache` 协商缓存（URL 无版本指纹，避免逻辑修复因 immutable 30 天缓存无法触达老访客）

**权限管理增强**
- 新增：管理员/创建者可绕过申请流程直接授予用户权限（权限面板「添加授权」：用户名/邮箱 + 五种权限类型），自动通过同类待审批申请，审计 action `perm_grant` + 站内通知
- 修复：`users.status` 为字符串 `'active'` 而代码按整数比较——用户列表 API 永远返回空、直接授权误拒所有真实注册用户，两处已修正

**批注 @ 提及用户选择**
- 新增：批注输入区（主输入框/回复框）输入 `@` 即激活用户选择下拉：头像（图片/首字母彩色圆标）+ 用户名 + 昵称，支持关键词过滤（用户名/昵称）
- 交互：↑↓ 键盘导航、Enter/Tab/鼠标点击插入 `@用户名 ` 到光标处、ESC/点击空白关闭；键盘拦截在捕获阶段处理，选中后 Enter 正常发送
- 性能：用户列表按需刷新（5 秒缓存复用），新注册用户即时出现；≤640px 窄屏响应式适配

### v8.2.0 (2026-09-25)

**在线表格整体重构：Luckysheet → Univer**
- 重构：移除 Luckysheet 前端编辑器与本地托管 vendor（约 40 个文件），改用 Univer 开源 preset（Sheets Core / Filter / DataValidation / FindReplace / ConditionalFormatting / HyperLink），本地打包 `public/vendor/univer/univer.min.js`（内含 ECharts），无外部 CDN 依赖
- 新增：批注与评论系统（单元格定位、@提及站内通知、`/task` 任务指派与状态流转、回复、解决标记）
- 新增：历史版本（保存自动快照 + 手动快照、版本查看、一键恢复；恢复与整档保存均带乐观锁 409 冲突保护）
- 新增：图表看板（ECharts 柱/折/饼/散点/面积/雷达/组合，选区创建 + 保存 + 重命名 + 删除，AI 智能图表推荐并直接保存）
- 新增：AI 助手五合一（公式生成并写入当前单元格、整表生成插入新工作表、数据清洗覆盖写回（写前自动快照可回滚）、分析报告（Markdown 渲染）、智能图表推荐）
- 新增：分享链接与 iframe 嵌入（公开只读 Univer 视图、下载统计、停止分享立即失效），并入既有分享系统与后台分享管理
- 新增：文档级权限体系扩展（查看/评论/编辑/下载/创建副本五级；权限申请 → 审批 → 站内通知闭环；文档锁定防误编辑）
- 重构：实时协同双通道（单元格增量 4 秒轮询同步，服务端写缓存持久化；结构性变更 3 秒防抖整档保存，baseVersion 乐观锁），在线协作者头像实时显示
- 数据库：spreadsheets 表迁移（doc_data / doc_version / is_locked 等新列），Luckysheet 旧数据惰性迁移 + 后台强制迁移接口，批注从 Luckysheet 数据无损迁入

**文件级只读权限系统与内容保护**
- 新增：私有权限模型——所有表格默认仅创建者/管理员可见，其他用户需申请「只读查看」权限，经创建者/管理员审批后访问（申请/审批/撤销/访问拒绝全量审计日志 + 站内通知）
- 新增：无权限引导页（表名/创建者信息、待审批状态展示、只读权限申请表单）；列表页无权限卡片显示 🔒 标记与「申请访问」入口，支持按权限等级筛选
- 新增：只读内容保护（`ss-content-protect.js`）——禁止文本选择/复制/剪切/右键/拖拽，拦截 Ctrl+C/X/A/P/S/U、F12 与开发者工具快捷键，PrintScreen 按键清空剪贴板，窗口失焦自动遮罩，打印输出替换为版权提示，隐藏 Univer 右键菜单；叠加「用户名 #ID」平铺斜向水印溯源（分享页为「只读分享」水印），评论框/嵌入代码框白名单豁免
- 安全：分享页（含 iframe 嵌入）移除下载入口，表格类型下载接口返回 403，仅在线只读查看；编辑器页导出接口对只读用户（permLevel<2）返回 403

**后台批量管理与稳定性修复**
- 新增：后台表格批量管理（批量软删/彻底删除/恢复/锁定/解锁，单次上限 200，逐项独立容错 + 操作日志 + 文档缓存失效 + 在线编辑端广播）
- 修复：权限申请 SQL INSERT 占位符与参数数量不匹配导致 500（Too few parameter values were provided）
- 修复：大文件导入使用 multer memoryStorage 缓冲导致堆内存溢出崩溃（748MB/768MB 上限）；导入限制前后端统一为 10MB；docCache 增加按 128MB 字节预算的 LRU 逐出（空闲超 2 分钟才可逐出）
- 修复：超大文档保存触发 413 英文报错且用户难懂；全局错误处理新增 `entity.too.large` 分支返回中文提示，前端保存前预检 50MB 超限直接提示、不再白白上传
- 修复：编辑器页 4 个权限 API 路径未定义（apply / applications / approve / revoke）导致权限面板整体不可用；现统一由 myPerm 派生
- 清理：前端 JS 与服务端表格相关文件 lint 0 错误 0 警告；权限系统端到端冒烟 19 项通过（无权门控/申请审批流/内容保护/导出拦截/审计日志）

### v8.1.0 (2026-09-23)

**在线表格优化与实时协同加固**
- 修复：表格数据加载失败时回退空表，下次保存会覆盖真实数据；现在加载失败直接报错，不再静默回退
- 修复：其他用户在非活跃 Sheet 的变更被错误写入当前 Sheet 同坐标单元格；新增跨 Sheet 变更缓存，切回对应 Sheet 时再应用
- 修复：单元格编辑接口收到 undefined 值时 JSON 深拷贝抛异常返回 500，现安全转为 null（清空单元格）
- 修复：只读用户看不到他人实时编辑光标；协同轮询现支持只读用户
- 修复：滚动时高频触发在线状态拉取造成请求风暴；加 150ms 节流并优先使用本地缓存
- 修复：关闭页面未通知服务端结束编辑状态导致角标残留；pagehide 时通过 sendBeacon 上报
- 安全：4 个实时协同 API（cell-active / cell-presence / cell-edit / cell-changes）补充前台权限校验
- 安全：权限审批校验 perm_type 合法性，非法值返回 400
- 优化：表格删除后变更队列内存滞留；定时清理 5 分钟过期条目
- 清理：编辑器页 escapeHtml 重复定义（ESLint no-redeclare），保留含单引号转义的完整版
- 验证：lint 0 errors；31 项冒烟测试全部通过（实时协同链路、增量游标、审批流、锁定、页面渲染）

### v8.0.0 (2026-09-23)

**AI 功能全链路优化（对话 / 生图 / RAG / 提示词 / 流式体验）**
- 修复：模型调用忽略调用方 timeout 选项，长对话自动摘要的 60 秒超时真正生效
- 修复：每日配额重置改用服务器本地时区，东八区不再早上 8 点才重置
- 修复：AI 生图超限错误提示与实际 100MB 限制一致（原提示 15MB）
- 修复：提示词优化结果自动清理代码围栏与首尾引号，输出可直接使用
- 性能：RAG 知识库向量检索引入内存缓存（计数校验 + 写入失效 + 删除文档同步失效），消除每次全表扫描与逐行 JSON.parse
- 性能：AI 聊天服务层抽取 `runCompletion` / `embedUserMessage` 共用逻辑，消除发送与重新生成的重复代码；重新生成现也执行向量记忆与 RAG 检索，与发送行为一致
- 体验：流式输出智能贴底滚动（距底 80px 内才跟随），上滑阅读历史消息不再被强制拉回底部
- 体验：非 JSON 错误响应（如网关 502 页面）兜底显示 HTTP 状态码；中止生成不再写入记忆库

### v7.10.1 (2026-09-23)

**后台管理安全加固与 API 性能优化**
- 修复：管理后台文章/页面编辑器视图 `<script>` 标签未闭合，导致视图后半段脚本整体失效
- 安全：文章/页面/前台三个编辑器的媒体库列表渲染改用 DOM API + `addEventListener`，消除 onclick 属性字符串拼接的存储型 XSS
- 安全：API 创建用户校验用户名危险字符（`isUnsafeUserText`，防存储型 XSS）
- 安全：API 重置密码递增 `token_version`，该用户既有会话与 API Token 立即失效
- 安全：API 删除图片前路径归一化并限制在 `public` 目录内，防止 url 字段被 `../` 污染时越权删除任意文件
- 修复：API 保存设置后清缓存键名错误（`settings` → `settings:all`），新值现在立即生效；保存收敛到统一 `upsertSettings`
- 优化：API 仪表盘 10 次独立 COUNT 合并为 1 条标量子查询并走 15 秒缓存，减轻小服务器查询压力
- 优化：API 用户/文章/图片修改先完成全部校验再单次写入（消除"半写入"）；创建用户与授权、删除分类与归零图片引用分别放入同一事务；404 语义补齐
- 优化：API 列表接口统一 `getPagination` 分页解析；读取设置走统一缓存（缓存命中 0 查询）
- 优化：`admin.js` 移除与编辑器视图内联实现冲突的媒体选择器函数及零引用的通用函数；重置密码/创建用户按钮统一走 `withButtonLoading`，非 JSON 响应（网关错误页）不再抛未捕获异常

### v7.10.0 (2026-09-23)

**主题三态跟随系统与多语言切换**
- 主题支持 浅色 / 深色 / 跟随系统 三态，独立设置按钮持久化
- 中英语言切换，界面文案多语言适配

### v7.9.0 (2026-09-23)

**字体切换扩展与第三方登录直接登录**
- 站点字体切换扩展至 13 种
- 第三方登录支持未绑定账号直接登录

### v7.8.1 (2026-09-20)

**在线表格协同同步与字体优化**
- 修复：实时协同改用 seq 序号增量拉取，消除前后端时钟偏差导致的"编辑内容不同步"
- 修复：自动保存前先同步远端变更再写整表，不再覆盖其他用户的编辑
- 修复：远端同步的变更不再触发本地重复保存
- 优化：表格自定义字体子集化瘦身（宝灿手写体 21MB→8.9MB、二次元字体 2.75MB→1.3MB），并页面预加载，切换字体即时生效

### v7.7.1 (2026-09-20)

**在线表格稳定性修复**
- 修复：本地托管补充 jQuery 依赖，sparkline 迷你图等插件不再报 `$ is not defined`
- 修复：表格自定义字体改用英文 font-family（FontFace 无法解析中文名），解决初始化解析失败
- 修复：创建表格页脚本转义错误（& 语法错误），聊天头像路径转义损坏一并修复

### v7.7.0 (2026-09-20)

**站点自定义字体 + 在线表格字体**
- 新增两款 Web 字体（woff2）：子燕是动漫二次元（2.6MB）、宝灿谋会停手写体2.0（20MB），`@font-face` 预加载
- 全局字体切换：导航栏字体下拉，选择持久化到 localStorage，通过 CSS 变量 `--font-sans` 全站即时生效
- 在线表格字体：单元格工具栏字体下拉可选自定义字体（Luckysheet `fontList` + Web Font 自动加载），界面字体跟随站点切换（浮动栏下拉）

**Luckysheet 本地托管**
- 编辑器静态资源从 CDN 改为本地优先（完整 dist 入库：字体/图标/图表插件齐全），jsdelivr → npmmirror → unpkg 兜底回退
- 消除浏览器 Tracking Prevention 第三方存储拦截警告，离线/弱网环境仍可加载编辑器

### v7.6.0 (2026-09-20)

**在线表格：实时协同编辑 + 图片保存修复**
- 修复：表格内浮动图片无法保存 / 其他账户查询不到（Luckysheet 图片数据位于 `sheet.images` 字段，补全保存与加载链路，多账户实时共享）
- 实时协同编辑：单元格修改 2 秒内增量同步到其他在线用户（自动应用远端变更，避免整表覆盖冲突）
- 编辑者角标：正在编辑的单元格实时显示编辑者用户名（进入编辑上报 + 8 秒心跳，超时自动消失）
- 单元格编辑历史：新增 `spreadsheet_cell_edits` 表记录每次编辑的用户 / 旧值 / 新值 / 时间，编辑页「编辑历史」按钮一键查询最近编辑单元格的完整修改记录
- 权限对齐：单格实时编辑沿用文档级编辑权限；历史查询仅需表格访问权限


### v7.5.0 (2026-09-20)

**在线表格模块（全新）**
- 前台在线表格：Luckysheet 编辑器（多 Sheet / 公式 / 图表 / 条件格式，功能接近 Excel），实时在线用户、锁定控制、自动保存 / Ctrl+S / 离开前未保存提醒
- CSV / Excel 导入：自动识别中文编码（GBK / UTF-8）与分隔符（逗号 / 分号 / Tab），自动检测表头行、表头匹配自动建列，追加 / 覆盖两种模式
- 文档级权限：查看 / 编辑 / 下载 / 创建副本，权限申请与审批（站内通知），文档锁定开关
- 后台在线表格管理：创建 / 编辑 / 删除，Excel 多 Sheet 批量导入自动建表
- 数据接口优化：无搜索 / 排序时走 SQL 分页快路径（11 万行表格分页毫秒级），搜索改为 SQL LIKE 粗筛 + 精确过滤
- 安全加固：添加列字段标识服务端校验、权限弹窗文本转义防 XSS、富文本颜色白名单、批量导入错误不再泄露堆栈
- Luckysheet 多 CDN 回退加载（jsdelivr → npmmirror → unpkg），CSP 白名单同步

**CDN 静态资源分流优化**
- 版本号自动跟随应用版本：发版即自动失效静态缓存，无需手动刷新
- 幂等追加（防双版本号）、外链 / 动态路径自动跳过；CDN 未启用时同样追加版本号做缓存破坏
- 启用自定义 CDN 域名时自动注入 CSP 白名单；上传文件（/uploads/*）改为 no-cache
- 后台新增「一键刷新缓存版本」（时间戳版本号）；`test-cdn` 诊断增强

### v6.1.0 (2026-09-07)

**诗词游戏模块移除**
- **前台**：删除诗词游戏页面与路由（`/poem-game`）、诗词题库（`public/js/poems_data.js` 14MB）
- **API**：删除诗词接口（`/api/v1/poems/random`、`/api/v1/poem-leaderboard`）
- **后台**：删除排行榜管理（`/admin/leaderboard`）及仪表盘诗词游戏统计
- **数据与权限**：删除 `poem_leaderboard` 表、`poem` 项目定义、`poem-game.access` / `leaderboard.manage` 权限及用户授权、相关活动日志

### v6.0.0 (2026-09-07)

**账号注销 + 分享管理 + AI 聊天增强 + Node 24 兼容**
- **注销账号（前台）**：个人中心「安全设置」新增危险操作区，提供注销入口；注销需输入密码、勾选注销协议并输入确认文字，双重确认后账号被永久禁用、无法登录；已绑定邮箱且 SMTP 可用时增加邮箱验证码第二步校验
- **注销安全**：注销流程接入双提交 Cookie CSRF 防护（表单 `_csrf` 令牌 + 服务端会话校验）；超级管理员在注销页以红字明确禁止自行注销
- **后台用户管理**：已自行注销的账号标记「已注销」，管理员无法再启用或禁用，仅可删除（含清理全部关联数据）；注销后登录被拦截
- **Node 24 兼容修复**：SQLite 会话存储 `SqliteSessionStore` 继承 `express-session.Store`（EventEmitter），修复 Node 24 下 `store.on is not a function` 导致的服务无法启动问题
- **分享管理**：前台新增「我的分享」列表（图片/AI 生图/AI 对话分享链接分页管理），支持停用/启用/取消分享；后台新增分享管理（`shares.manage` 权限），可查询、停用、启用、取消全部用户分享链接；取消分享后链接立即失效
- **AI 聊天增强**：世界书支持从默认模板一键导入当前条目（按 key 去重）、会话级知识库（RAG）开关、角色卡创建同名去重（官方/本人角色）

### v5.11.0 (2026-09-07)

**AI 聊天全面优化 + 图片灯箱 + Node 24 兼容修复**
- **模型选择**：新增「填写 API 端点 + Key 后自动获取模型列表」（OpenAI 兼容 `/models`），用户侧与后台均支持一键拉取并选用，编辑已有模型可复用已加密存储的 Key
- **角色卡**：`ai_roles` 新增开场白/性格/场景/示例对话字段；选择角色开新会话（或空会话切换角色）自动注入开场白为第一条 AI 消息；角色上下文组装升级（system_prompt + 性格 + 场景 + 示例对话）
- **世界书**：新增「常驻」开关（忽略触发词始终注入）；触发词支持多关键词（逗号/顿号/分号/空格分隔）与大小写不敏感匹配；扫描范围扩展为最近 6 条消息；列表支持快速启用/停用
- **聊天体验**：助手消息显示模型名标签（SSE 实时回传）、代码块一键复制、流式生成光标、输入框自适应高度、消息入场/弹窗动效、自定义滚动条与焦点可达性优化
- **图片分享**：生成结果支持点击灯箱预览（大图 + 提示词 + 元信息 + 操作按钮）
- **环境修复**：better-sqlite3 升级至 13.0.3，修复 Node 24 下访问登录/注册页面触发原生模块断言崩溃的问题
- 后台角色删除接口修复（补充缺失的 id 参数）

### v5.10.0 (2026-09-06)

**仓库瘦身与工程化整理（2026-09 清理）**
- 移除服务端零引用的 Flutter 客户端源码（`app/`）、开发期脚本（`scripts/`）与 Python 部署工具（`deploy.py` / `full_check.py`）
- 移除 CDN 部署配套（`deploy-cdn.*`、`monitor-cdn.js`、`nginx-cdn.conf.example`），运行时 CDN 静态资源分流能力保留（`cdn-config.js`）
- `.gitignore` 改为白名单模式：默认忽略一切新增文件（运行产物/密钥/临时文件不再可能误上传），`server/` `views/` `public/` 三个源码目录整体放行
- 服务端源码与 EJS 模板全面注释规范化（模块职责总览、路由/中间件说明），README 与部署指南同步重写

### v5.9.3 (2026-08-30)

**AI 聊天：会话级模型切换（端到端）**
- 前台顶栏新增 ⚙️ 模型选择器：每个会话可独立指定模型，弹窗列出「自动选择 / 我的模型 / 站长全局模型」，未配置 Key 的自建模型置灰不可选
- 服务端 `resolveModel` 尊重会话 `model` 字段：按 `model_key` 优先命中用户自建、其次全局模型，未命中或空值回退原有优先级（默认/免费兜底）
- 会话切换模型接口 `/ai-chat/api/conversations/model` 增加模型存在性与启用校验，防止写入无效值
- 发送与重新生成均按会话当前模型执行，切换后立即生效

### v5.9.1 (2026-08-30)

**AI 聊天 Bug 修复**
- 修复流式回复与用户消息内容融合：AI 增量误写入用户消息气泡，改为独立 AI 占位气泡接收流式增量
- 修复连点发送/快速 Enter 导致同一内容重复发送（`state.streaming` 同步置位）
- 修复流式结束后占位气泡残留导致的重复渲染
- ai-chat 页面 JS/CSS 接入 `cdn.getUrl()` 版本号缓存破坏

### v5.9.0 (2026-08-30)

**AI 聊天模块（全新）**
- 前台 AI 聊天页：多模型切换（OpenAI 兼容服务商）、角色扮演（系统提示词预设）、流式输出、会话管理（新建/重命名/删除）
- 对话增强：消息编辑与重新生成、对话分支、世界书（长上下文设定）、长对话自动摘要与记忆、RAG 知识库问答
- 个人配额：每日使用限额、用量统计；后台可配置模型、角色、知识库、世界书与限额
- 分享：AI 聊天会话可生成分享链接，他人无需登录即可查看

**内容分享链接**
- 图片、AI 生图、AI 聊天会话一键生成分享链接（token 制），链接有效性与源内容状态联动，支持停用/删除

**权限与安全专项加固（审计驱动）**
- **CSRF 防护落地**：后台全路由启用双提交 Cookie 校验，admin 所有写操作强制校验 `X-CSRF-Token`/`_csrf`，关键操作（数据重置等）叠加 Nonce
- **API 细粒度权限**：`/api/v1/admin/*` 从角色粗粒度改为逐接口 `apiRequirePermission` 校验，日志删除/权限修改/维护模式切换收紧为仅超级管理员
- **API 管理端审计**：新增 `apiAdminAudit` 中间件，修复 API 管理操作零日志的审计盲区
- **内容版本接口鉴权**：文章/页面版本历史全部增加登录与归属校验，修复匿名可枚举历史全文漏洞
- **附件下载越权修复**：`/admin/attachments/download/:id` 增加归属校验
- **OAuth 密钥加密**：client_secret 改为 AES-256-GCM 加密存储；Google 登录绑定增加 `verified_email` 校验
- **备份安全**：完整备份不再包含 `.env`；备份还原、上传还原增加管理员密码二次确认；配置备份导出剔除敏感字段
- **弱口令策略**：新增 `validatePassword`（长度≥10 + 至少 3 类字符 + Top20 弱口令黑名单）
- **登录限流收紧**：登录尝试阈值由 100 次/分钟下调至 20 次/分钟
- **设置子路由权限对齐**：基础设置/SMTP/协议/弹窗改为 `hasPermission('settings.manage')`
- **其他**：用户主页 API 不再返回角色字段；图片分享批量操作去重；上传目录访问保护中间件

**依赖升级**
- adm-zip 0.5 → 0.6、nodemailer 8 → 9

### v5.8.0 (2026-08-29)

**登录功能全面优化**
- **修复无法绑定第三方账号的 bug**：OAuth 回调新增「绑定」意图识别——已登录用户绑定微信/QQ/微博等账号不再被踢去注册页；已绑他账号时明确提示且不切换账号
- **修复登录表单 AJAX 提交失效**：改用 `URLSearchParams` urlencoded 提交（原 `FormData` multipart 服务端无法解析）
- **OAuth 细节修复**：回调地址优先使用后台配置的 `redirect_uri`（反代/CDN 场景不再因 host 不一致失败）；解绑接口增加 CSRF 校验；删除死路由
- **AJAX 无刷新登录**：字段级内联错误提示 + 按钮加载态；无 JS 环境自动回退传统表单提交
- **登录失败验证码**：同 IP 一小时失败 3 次后动态出现图形验证码
- **修复「记住登录」安全缺陷**：移除 localStorage 明文存密码，改为服务端会话保持（勾选 30 天 / 默认 24 小时）
- **登录后跳回来源页**：`?returnTo=` 参数安全跳转（仅限站内路径）
- **认证页重新设计**：桌面端分屏布局，移动端单栏；主站绿色系 / 图片分享紫色系双主题，支持暗色模式

### v5.7.3 (2026-08-29)

**项目管理更新**
- 新增 **AI 提示词库**（板块/分类/提示词/评论）与 **AI 生图**（生成记录/用户自填 Key）两个模块，后台可见数据统计并支持按项目重置
- AI 生图重置会清理生成记录、用户自填 Key 与生成图片；服务商 API Key 配置不随重置清除
- 全局重置/恢复出厂设置同步覆盖新模块的表；删除顺序按外键依赖子表优先

### v5.7.2 (2026-08-29)

**AI 生图体验优化**
- 提示词库选择弹窗移除 50 条显示上限，支持浏览全部提示词（每页 100 条，「加载更多」分页）
- 弹窗显示「共 X 条 · 已显示 Y 条」计数

### v5.7.1 (2026-08-29)

**Bug 修复**
- 修复发版后浏览器/Cloudflare 缓存旧版 JS 导致 AI 生图报错：静态资源统一追加应用版本号做缓存破坏（`/js/ai-image.js?v=5.7.1`），CDN 未启用时同样生效

### v5.7.0 (2026-08-29)

**AI 生图异步生成与任务取消**
- 生成改为异步任务：立即返回任务 ID，前端轮询状态（解决 Cloudflare 100 秒响应上限问题）
- 生成最长等待 10 分钟，进度条实时显示；60 秒后弹窗询问「继续等待 / 取消任务」
- 取消任务尽力调用服务商取消接口（fal.ai DELETE、Replicate POST cancel）；同步型服务商中断在途请求（AbortSignal）
- 新增接口：`/ai-image/api/status`（状态轮询）、`/ai-image/api/cancel`（取消）；`/ai-image/api/generate` 改为异步返回 `taskId`

### v5.6.2 (2026-08-29)

**Bug 修复**
- 修复 Linux 服务器「系统更新」目录复制失效：`copyDirCrossPlatform` 改用 `cp -r "src/." "dest/"` 内容复制语义；复制失败中止安装并自动回滚；安装后检测嵌套目录（`server/server`）判定失败并回滚

### v5.6.1 (2026-08-29)

**Bug 修复**
- 修复系统更新后服务器未自动重启：PM2 重启命令依次尝试 `pm2 restart website-admin` → `pm2 restart all` → `npx --no-install pm2 restart website-admin`，全部失败退回直接拉起新进程；修复 Windows 下 `spawn('npm')` 找不到 npm.cmd 的问题

### v5.6.0 (2026-08-29)

**AI 提示词模块**
- 前台新增独立深色玻璃拟态页面 `/ai-prompts`：板块→分类→提示词三级结构、思维导图总览、分类卡片、标题搜索高亮、一键复制、Markdown 弹窗查看
- 提示词支持评论（审核制）；后台新增 `/admin/prompts` 图形化 CRUD + CSV 批量导入/导出
- 新增权限：`prompts.view`（前台查看）、`prompts.manage`（后台管理）

**AI 图片生成模块**
- 前台新增 AI 生图页面 `/ai-image`：15 家主流 API 统一适配器（OpenAI DALL·E 3、Stability AI、硅基流动、智谱 CogView、通义万相、文心一格、Pollinations 免 Key、RunningHub、腾讯混元、阶跃星辰、MiniMax、Replicate、火山引擎豆包、fal.ai、AIHubMix）
- 高级选项：seed 种子、图生图参考图、风格预设、提示词优化（LLM 增强 + 本地规则兜底）
- 生成图片本地保存，历史记录分页、下载、一键分享到图片分享（复用审核流程）
- 失败自动换服务商重试；每用户每日限额（默认 20 次，管理员不限）
- 个人中心「AI生图密钥」：用户自填 Key 优先于后台全局 Key（加密存储）
- 后台 `/admin/ai-image`：服务商配置（Key 加密存储、自动获取模型列表）、每日限额与容灾、生成记录管理
- 新增权限：`imagegen.use`（前台使用）、`imagegen.manage`（后台管理）

**其他**
- csrfFetch 统一携带 `X-Requested-With` 标识；豆包默认模型迁移至 seedream-4.0

### v5.5.0 (2026-08-13)

**社区板块优化**
- 社区主页重构：展示全部最新内容（文章、小说、图片、动态），Tab 筛选切换
- 发布动态：登录用户短文本动态，最多 9 张图片上传；动态详情页支持评论、点赞
- 新增 6 个权限（社区访问、动态详情访问、详情访问、发布动态、社区通知管理）；所有活跃用户默认授予详情访问权限
- 修复新建文章页面 JS（~560 行）因 `</script>` 提前关闭而溢出为可见文字的 bug

### v5.4.3 (2026-08-11)

**第三方登录优化**
- 第三方登录新用户改为走注册流程，不再自动创建账号；注册页显示 OAuth 来源提示，预填昵称和邮箱
- OAuth 注册时密码为选填项；注册完成后自动绑定 OAuth 账号

### v5.4.2 (2026-08-07)

**协议功能增强**
- 用户协议和隐私政策拆分为独立勾选框；弹窗 5 秒阅读倒计时；协议版本管理（启动时自动检测更新）

### v5.4.1 (2026-08-07)

**登录协议功能**
- 登录页添加用户协议和隐私政策勾选（仅主站点）；更新协议/隐私政策内容

### v5.4.0 (2026-08-07)

**安全漏洞修复（高危）**
- 附件模块路径穿越修复：移除可执行扩展名白名单，新增路径校验函数，修复 `/upload/cancel` 任意目录递归删除、客户端 file_path 注入、任意文件删除、无鉴权公开下载
- 头像上传存储型 XSS 修复：扩展名白名单限制图片格式，非法扩展名降级 .jpg
- API 用户资料接口任意文件删除修复；EJS onclick 注入 XSS 修复（4 处）
- OAuth GitHub 邮箱未验证自动绑定修复：改用 `/user/emails` API 获取已验证邮箱

**安全漏洞修复（中危）**
- API 登录接口添加图形验证码校验，统一错误消息防用户枚举；密码策略升级至 8 位
- HTML sanitizer 配置加固；私信内容写入净化；评论长度限制 2000 字；邮箱验证码发送限流

**可用性修复**
- ecosystem.config.js Windows 兼容；端口冲突检测与友好提示；请求超时 30 秒保护
- cdn-config.js 移除硬编码域名，默认值改为空；Node.js 引擎要求升级至 >=16.0.0
- 数据库 performSave 改为异步写入；.env.example 补全所有可配置变量；错误页面美化

### v5.3.0 (2026-08-04)

**App 访问数据库日志**
- 新增 `api_access_logs` 表与 `/api/v1` 访问日志中间件；写操作全量记录，GET 按用户+路径 60 秒节流，表超 2 万条自动清理

**服务器运行日志展示**
- `logger.js` 日志落盘 `logs/runtime-YYYYMMDD.log`（按天轮转，5MB 滚动）
- 新增后台页面 `/admin/server-logs`：运行日志筛选/清空、App 访问日志分页、系统信息

**第三方登录优化**
- 修复微信登录 openid 获取错误；同邮箱自动绑定仅限 GitHub/Google（邮箱已验证）；登录后重建 session 防会话固定攻击

**其他**
- better-sqlite3 升级至 13.x（支持 Node 24，恢复原生驱动）；客户端新增主题设置页（注：原 Flutter 客户端已随 2026-09 清理移除）

### v5.2.0 (2026-08-04)

**全站安全审计修复**
- 存储型 XSS（文章正文/站内信接入 HTML 净化）、越权（API 角色修改仅限超管、内容版本回滚仅限作者/管理员）、路径遍历（备份删除/下载白名单）、上传漏洞（扩展名白名单 + mimetype 安全后缀）
- 必崩 Bug 修复 5 处：数据库 PRAGMA 参数缺失、维护模式 SQL 语法错误、数据库恢复顺序错误、邮件发送缺 return、安装向导步骤跳转未定义
- 逻辑修复：限流器状态码判定时机、权限层级匹配过度放权、活动日志「今日」统计窗口、仪表盘媒体统计查错表、查询缓存失效键格式

**重置服务器功能优化**
- 全局重置补全遗漏业务表；恢复出厂设置补全媒体/附件/项目目录文件清理；选择性重置计数修正

**其他**
- 登录页「记住密码」改为「记住用户名」（移除明文密码 localStorage 存储）；删除 62KB 无引用死代码 chat.js；新增 sanitize-html 依赖

### v5.0.0 (2026-08-03)

**客户端 API 接口层**
- 新增 `/api/v1` JSON 接口层（`server/routes/api/`）：Token 鉴权（`api_tokens` 表）、用户端（认证/文章/图片/诗词/小说/社区/私信/搜索）和管理端（仪表盘/用户/文章/评论/图片/分类/小说/设置/日志/权限/媒体/备份/维护）全部接口
- 与网页端共用同一 SQLite 数据库，数据实时互通；原有网页功能不受影响
- 注：同期新增的 Flutter 客户端（`app/`）与接口验证脚本（`scripts/api-test.js`、`scripts/web-smoke-test.js`）已随 2026-09 清理移除，API 接口层保留

### 更早版本（v4.1.0 及以前）

- **v4.1.0** (2026-06-21)：文章附件上传（40+ 格式、200MB、2MB 分片断点续传，屏蔽危险脚本格式）
- **v4.0.1** (2026-06-19)：图片上传 multer 错误处理、友好提示
- **v4.0.0** (2026-06-19)：安全策略放宽、SMTP 配置优化（注：同期 deploy.py/full_check.py 部署工具已随 2026-09 清理移除）
- **v3.7.0** (2026-06-19)：站点统计页面、权限系统优化
- **v3.3.1** (2026-06-19)：系统更新禁止降级安装、更新后自动 npm install 并重启
- **v3.3.0** (2026-06-19)：系统更新日志展示、强制更新、移除 RP-Hub
- **v3.0.0** (2026-06-19)：CSS 变量系统全面重构（暗色模式）、移除 RP-Hub
- **v2.5.0** (2026-06-19)：系统更新分离主项目与 RP-Hub 更新链接
- **v2.4.0** (2026-06-19)：选择性重置（按类型重置数据）、添加 GPL v3 许可证
- **v2.3.0** (2026-06-19)：启动时自动检查 GitHub 更新、后台弹窗提示一键更新
- **v2.2.0** (2026-06-19)：定时备份（Cron）、备份成功邮件通知、集成服务器更新
- **v2.1.0** (2026-06-19)：系统工具集（清缓存/清临时文件/优化数据库/清理日志）、系统信息面板
- **v2.0.0** (2026-06-19)：CSRF Double-Submit 验证漏洞修复、会话/错误处理加固、数据库模块拆分（database.js 拆为 5 文件）
- **v1.0.0**：初始版本发布
