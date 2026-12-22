/**
 * AI 聊天使用指南与故障排查模块（window.AiChatHelp）
 * - 覆盖全部新版大厂极简工作台能力：Token 省流 / 多模态与 Artifact / 效率与快捷键 / 故障排查（失败 QA）
 * - 支持分类计数、多词检索、安全关键词高亮、NEW/排障标签、全部展开/收起、深链别名跳转
 */
(function (global) {
  'use strict';

  var HELP_ITEMS = [
    // ============ 工坊、工具与进阶升级 ============
    {
      cat: '工坊与进阶',
      q: '什么是 [M12] 记忆溯源胶囊与四槽位模型绑定？',
      a: '在增强记忆模式下，系统为召回的逐轮记忆分配 [M轮次] 编号；当 AI 回复中引用历史事件并附带 [M12] 胶囊时，点击即可弹出原轮摘要并一键跳转到该楼层。\n在「模型」配置中可分别指定 主对话 / 记忆总结 / 工坊创作 / 向量 Embedding 四个独立槽位，未指定时自动回退默认模型。',
      tags: '记忆 溯源 M# 槽位 向量',
      isNew: true
    },
    {
      cat: '工坊与进阶',
      q: '段间自动剧情插图与内嵌动态 UI 状态卡怎么使用？',
      a: '• 段间插图：在会话设置中开启后，AI 会在关键剧情段落间插入 [illust: ...] 锚点并异步生图；若平台配额用尽，自动降级为可点击重试/配自有 Key 的占位卡，不中断对话。\n• 动态 UI 状态卡：内置 RPG 背包、羁绊日程、调查线索板与通用仪表盘 4 套模板，也支持自定义沙盒 HTML+JSON 模板；点击卡片上的行动按钮可直接回填输入框。',
      tags: '插图 状态卡 UI 沙盒 剧情',
      isNew: true
    },
    {
      cat: '工坊与进阶',
      q: '如何使用 AI 角色卡工坊、小说书评团与 16 位提取码迁移包？',
      a: '点击聊天页顶部的「🛠️ 角色卡工坊」「📖 小说工坊」「☁️ 迁移快照」标签即可无刷新切换：\n• 角色卡工坊：支持一句话生成完整 V2/V3 卡，以及对自建卡做 AI 局部改卡（左右 Diff 逐字段勾选确认）。\n• 小说工坊：将对话分支提炼润色为小说章节，内置大众/老书虫/作者三视角书评团，持有 novels.create 权限可一键发布到 /novels。\n• 迁移快照：自动过滤广场导入卡，生成 15 天有效（≤50MB）的 16 位提取码，跨端恢复时按 SHA-256 自动去重合并。',
      tags: '工坊 Diff 小说 书评团 提取码 迁移',
      isNew: true
    },
    // ============ 入门 ============
    {
      cat: '入门',
      q: '如何开始第一次对话？',
      a: '点击左侧边栏「＋ 新对话」，在顶栏胶囊选择模型与角色（可选），在底部胶囊输入框发消息即可。\n空对话页还提供 4 张快捷引导卡（构建交互网页 / 绘制架构流程图 / 推导公式 / 深度规划）与官方推荐角色芯片，点击即可直接开聊。',
      tags: '新手 开始 新对话 引导卡'
    },
    {
      cat: '入门',
      q: '顶栏的模型胶囊和角色胶囊怎么用？',
      a: '左上角第一个胶囊用于切换当前会话使用的 AI 模型（每个会话独立记录）；\n第二个胶囊用于选择或切换角色卡（群聊会话点击则打开成员管理）；\n若想配置自己的 API Key，请点左下角「模型」打开「我的 API 模型配置」弹窗。',
      tags: '模型 角色 切换 顶栏 胶囊'
    },
    {
      cat: '入门',
      q: '新对话标题怎么修改？为什么会自动改名？',
      a: '首轮对话完成后，系统会后台静默为你生成一个精简中文标题（不扣除站内配额，失败自动回退为首句截断）。\n如需手动修改：直接点击顶栏居中的会话标题即可就地编辑，或在左侧会话列表悬停条目点击「编辑」图标内联重命名（Enter 保存，Esc 取消）。',
      tags: '标题 重命名 自动命名',
      isNew: true
    },
    {
      cat: '入门',
      q: '这个使用指南怎么再次打开？',
      a: '点击左侧边栏底部「指南」按钮即可随时打开；首次进入聊天页时会自动弹出一次，之后不再打扰。\n你也可以直接输入网址参数快捷定位分类：?help=token（Token 与省流）、?help=troubleshoot（故障排查）、?help=plaza（角色卡广场）。',
      tags: '帮助 指南 深链'
    },

    // ============ Token 与省流 ============
    {
      cat: 'Token 与省流',
      q: '顶栏的 ↑输入 ↓输出 和 ⚡缓存 是什么意思？',
      a: '↑ 表示本会话累计发送给模型的输入 Token，↓ 表示累计生成的输出 Token，⚡ 表示上游服务商命中的 Prompt 缓存 Token（命中缓存通常大幅降低计费与延迟）。\n数字会自动缩写（如 1.2k），鼠标悬停可看精确数值；点击顶栏 Token 胶囊可打开「Token 用量与省流设置」弹窗查看明细与预算进度条。',
      tags: 'token 统计 用量 缓存 顶栏',
      isNew: true
    },
    {
      cat: 'Token 与省流',
      q: '三档省流模式（省流 / 均衡 / 完整）有什么区别？',
      a: '点击输入框右下角的模式胶囊即可一键循环切换（也可在 Token 弹窗中点选，自动记住偏好）：\n• 省流（economy）：上下文预算 0.6×、历史窗口 ≤1500、单条历史上限 260 tokens、世界书预算减半、输出上限 1024，并自动关闭抗截断续写与自动预测建议；\n• 均衡（balanced）：默认推荐档位，正常预算并自动剥离历史思考块；\n• 完整（full）：1.5× 历史窗口与更高单条保留上限（900 tokens），适合长篇剧情与复杂代码调试。',
      tags: '省流 均衡 完整 economy balanced full 省钱 降耗',
      isNew: true
    },
    {
      cat: 'Token 与省流',
      q: '深度思考模型（如 DeepSeek-R1）多轮聊天会重复扣思考过程的 Token 吗？',
      a: '不会。系统在组装后续轮次的提示词上下文时，会自动剥离历史 AI 消息中的 <think>...</think> 推理块（仅影响发送内容，不会改动数据库里保存的思考原文）。\n长对话通常可节省 40%–70% 的无效输入 Token 消耗。',
      tags: 'think 思考 推理 节省 deepseek r1',
      isNew: true
    },
    {
      cat: 'Token 与省流',
      q: '什么是双维度配额（次数 + Token）？自有 API 会消耗吗？',
      a: '系统现在将「次数配额（ai_quota）」与「Token 配额（ai_token_quota）」完全独立统计，互不混淆：\n• 次数限额控制每日/累计对话条数；\n• Token 限额控制每日/累计 Token 消耗（后台设 0 表示不限制）。\n管理员账户以及使用「自有 API 模型」的会话不受站内配额限制，也不会扣除次数或 Token。',
      tags: '配额 次数 token 限额 自有api',
      isNew: true
    },
    {
      cat: 'Token 与省流',
      q: '上下文预算进度条变橙/变红（超过 75% / 90%）怎么办？',
      a: '点击顶栏 Token 胶囊打开明细弹窗：\n1) 点「压缩对话历史」把较早轮次总结成精简记忆；\n2) 将模式切换为「省流」，立刻收紧历史窗口与世界书预算；\n3) 点「上下文明细」查看是哪个注入块（世界书/角色卡/历史消息）占用了最多 Token。',
      tags: '上下文 预算 进度条 压缩',
      isNew: true
    },
    {
      cat: 'Token 与省流',
      q: '上传图片和代码文件会消耗多少 Token？',
      a: '每张图片在前端预估与上下文裁剪时约按 256 tokens 计算（实际扣费以上游视觉模型返回 usage 为准）；\n代码/文本附件按实际字数/代码长度计算（单文件 ≤60KB）。输入框右下角会实时汇总「正文 + 附件」的预估 Token，方便发送前把关。',
      tags: '附件 图片 代码 token 预估',
      isNew: true
    },
    {
      cat: 'Token 与省流',
      q: '什么是后台「轻量辅助模型」？',
      a: '管理员可在后台「AI 聊天 → 系统设置」指定一个低价/高速的轻量辅助模型（如 gpt-4o-mini / deepseek-chat）。\n配置后，首轮自动命名、逐轮记忆总结与预测建议回复会优先使用该轻量模型，而你的主对话回复仍使用所选模型。\n如果你当前会话使用的是自己的 API Key，则辅助任务也会保持使用你的自有模型，绝不偷偷切换站内 Key。',
      tags: '辅助模型 总结 命名 预测 省钱',
      isNew: true
    },

    // ============ 多模态与预览 ============
    {
      cat: '多模态与预览',
      q: '如何上传图片或代码/文本文件？支持哪些格式？',
      a: '有三种方式：\n1) 点击输入框左下角「附件」选择文件；\n2) 截图后在输入框直接按 Ctrl+V 粘贴；\n3) 将文件直接拖拽到聊天窗口任意位置。\n支持 PNG / JPG / GIF / WEBP 图片（≤5MB、单条最多 4 张，服务端会做真实魔数校验并私有隔离存储）以及常见代码/文本文件（txt / md / json / csv / js / ts / py / html / css / sql / yaml 等，单文件 ≤60KB、最多 3 个）。',
      tags: '多模态 上传 图片 截图 粘贴 拖拽 代码 附件',
      isNew: true
    },
    {
      cat: '多模态与预览',
      q: '什么是 Artifact 实时沙盒预览？',
      a: '当 AI 回复中包含 HTML、SVG 或 Mermaid 代码块时，代码块右上角会自动出现「▶ 预览」按钮。\n点击后将在右侧滑出预览抽屉：HTML/SVG 在隔离沙盒 iframe 中实时运行（无 Cookie 访问），Mermaid 自动渲染流程图/时序图；抽屉内支持切换「预览 / 源码」、一键复制、下载文件与全宽展开。',
      tags: 'artifact html svg mermaid 预览 沙盒 抽屉 流程图',
      isNew: true
    },
    {
      cat: '多模态与预览',
      q: '数学公式（KaTeX）和超长代码块怎么显示？',
      a: '系统支持 $$...$$、\\[...\\] 块级公式与 $...$ 行内公式，检测到公式时按需懒加载 KaTeX 渲染（离线自动降级为安全源码）。\n代码块头部会显示规范语言名与行数，超过 28 行自动折叠以保持版面清爽，右上角提供「展开全部」与带成功反馈的「复制」按钮。',
      tags: 'katex 数学 公式 代码块 折叠 高亮',
      isNew: true
    },
    {
      cat: '多模态与预览',
      q: '如何生成场景图片？',
      a: '拥有生图权限的用户可在底部输入框点击「生图」，或输入斜杠指令 /image，根据当前剧情快速生成场景插图。\n点击消息中的图片（或你上传的图片附件）均可打开全屏灯箱放大查看。',
      tags: '生图 场景图片 灯箱'
    },

    // ============ 效率与快捷键 ============
    {
      cat: '效率与快捷键',
      q: '有哪些常用全局快捷键？',
      a: '• Ctrl+K（Mac: ⌘K）：打开全局命令面板，秒搜会话、角色与快捷动作；\n• Ctrl+Shift+O：新建对话；\n• Ctrl+B：折叠 / 展开左侧边栏；\n• Ctrl+F：在当前对话内高亮搜索消息（焦点不在文本框时）；\n• Enter 发送消息，Shift+Enter 换行；\n• Esc：关闭命令面板、灯箱、收藏弹窗或右侧预览抽屉。',
      tags: '快捷键 ctrl+k ctrl+b ctrl+f esc 命令面板',
      isNew: true
    },
    {
      cat: '效率与快捷键',
      q: '输入框的 / 斜杠快捷指令怎么用？',
      a: '在输入框开头输入 / 会自动弹出快捷指令菜单，支持方向键选择 + Enter/Tab 执行：\n/new 新建对话 · /model 切换模型 · /role 切换角色 · /image 生成图片 · /prompt 提示词库 · /compress 压缩历史 · /export 导出对话 · /clear 清空输入与附件。',
      tags: '斜杠 指令 slash /new /model /compress',
      isNew: true
    },
    {
      cat: '效率与快捷键',
      q: '会话置顶、时间分组、消息引用和收藏怎么用？',
      a: '• 侧边栏自动将所有会话分为「置顶会话 / 今天 / 昨天 / 最近 7 天 / 更早」，悬停会话点图钉即可置顶；\n• 悬停任意消息底部操作栏，点「引用」可将其设为本轮追问背景（发出后点击消息上的引用条可平滑跳回并高亮原消息）；\n• 点「收藏」可标记重要回答，随时通过顶栏图钉按钮快速定位跳转。',
      tags: '置顶 分组 引用 收藏 跳转 定位',
      isNew: true
    },
    {
      cat: '效率与快捷键',
      q: '如何搜索当前对话里的历史内容？',
      a: '点击顶栏放大镜图标（或在非输入状态下按 Ctrl+F）打开会话内搜索浮动条，支持高亮匹配消息并使用 ↑ / ↓ 在多条命中结果间快速跳转。',
      tags: '搜索 会话内 查找 ctrl+f'
    },
    {
      cat: '效率与快捷键',
      q: '语音输入怎么用？',
      a: '输入框左下角会探测浏览器语音识别能力（Web Speech API）。在支持的浏览器中点击麦克风图标即可听写中文并自动填入输入框；不支持的浏览器会自动隐藏该按钮。',
      tags: '语音 麦克风 听写 speech'
    },

    // ============ 模型与配额 ============
    {
      cat: '模型与配额',
      q: '什么是自有 API？为什么不占站内配额？',
      a: '点击左下角「模型」打开「我的 API 模型配置」弹窗，填写你自己的服务商端点与 API Key（密钥全程 AES-256-GCM 加密存储）。\n使用自有模型时请求直接走你的服务商额度，不受站内每日次数与 Token 上限限制。',
      tags: '自有api 密钥 加密 配额'
    },
    {
      cat: '模型与配额',
      q: '支持哪些服务商？如何自动获取模型列表？',
      a: '支持任意 OpenAI 兼容接口（OpenAI、DeepSeek、硅基流动、OneAPI、本机 Ollama 等）以及内置提供商。\n在「我的 API」选择提供商会自动带出默认端点与 Key 申请链接；填写端点与 Key 后点「⟳ 获取模型」即可自动拉取可用模型清单并一键选用。',
      tags: '服务商 deepseek openai ollama pollinations 获取模型'
    },
    {
      cat: '模型与配额',
      q: '配额用完了怎么办？',
      a: '左下角配额徽章会实时提示剩余次数（鼠标悬停可看剩余 Token）。\n解决方式：① 等待服务器本地零点跨天重置；② 切换「省流」模式降低消耗；③ 在「我的 API」配置自有 Key 或切换免费 Pollinations 兜底；④ 联系管理员调整你的次数/Token 限额。',
      tags: '配额 用完 重置'
    },

    // ============ 对话操作 ============
    {
      cat: '对话操作',
      q: '如何停止、继续生成或「模仿用户」？',
      a: '生成过程中点右下角黑色方块「停止」按钮会保留已生成的半截内容（主动停止不扣配额）。\n回复结束后，可点击输入框左下「…」更多菜单使用：\n• 「继续生成」：接续最后一条 AI 回复往下写（Token 按增量累加）；\n• 「模仿用户」：让 AI 以你的身份生成下一条用户消息，适合推进剧情；\n• 「压缩对话历史」与「启用朗读按钮」。',
      tags: '停止 继续 模仿 更多 菜单'
    },
    {
      cat: '对话操作',
      q: '如何重新生成与滑动切换候选回复（Swipe）？',
      a: '每条消息下方操作栏提供「重生成」与「滑动」。多次重生成或滑动生成的回复会保留为候选版本（alternate），可在同一楼层左右切换比较并挑选最满意的一条继续对话。',
      tags: '重生成 滑动 swipe 候选'
    },
    {
      cat: '对话操作',
      q: '剧情分支（分叉）怎么用？',
      a: '在任意 AI 消息底部点击「分叉」，即可从该处创建一条独立新分支，原有剧情完全保留、互不干扰。\n在右侧高级面板「角色」标签或分支弹窗中可随时查看与切换不同分支。',
      tags: '分支 分叉 剧情'
    },
    {
      cat: '对话操作',
      q: '能编辑或删除已发送的消息吗？',
      a: '可以。用户消息底部支持「编辑」（编辑后可重新生成），任意消息支持「删除」；操作仅作用于当前所在分支。',
      tags: '编辑 删除 消息'
    },
    {
      cat: '对话操作',
      q: '消息底部的 tok/s 和秒数是什么？',
      a: '每条 AI 回复完成时会自动记录本次生成的吞吐速率（tok/s）与总耗时（秒），显示在消息操作栏右侧，方便你直观对比不同模型或服务商的响应速度。',
      tags: '速度 耗时 tok/s 性能',
      isNew: true
    },

    // ============ 角色与世界书 ============
    {
      cat: '角色与世界书',
      q: '如何创建自己的角色？',
      a: '点击顶栏角色胶囊 →「＋ 创建角色」，填写名称、设定、开场白、性格、场景、示例与备选开场白，可上传头像或填入 character_book 世界书 JSON。\n支持导入角色卡（.json / .png）与 URL 抓取；也可在「广场」点「＋ 创建」直达表单。',
      tags: '创建 角色卡 sillytavern v2 v3'
    },
    {
      cat: '角色与世界书',
      q: '世界书是什么？',
      a: '世界书是按需注入的背景设定条目。设置触发词后，仅当对话命中关键词时才把对应设定插入上下文，既能维持超长世界观一致性，又能大幅节省 Token。',
      tags: '世界书 lorebook 关键词'
    },
    {
      cat: '角色与世界书',
      q: '世界书有哪些触发方式？',
      a: '常驻（constant）、主触发词、二级触发词、选择性（selective）、概率触发；\n未勾选「选择性」时：主触发词或二级触发词任一命中即注入（二级键作为补充词）；\n勾选「选择性」后：主键命中且二级键也命中才注入（AND 逻辑）；\n位置支持：系统前 / 角色前 / 角色后 / 用户消息前 / AI 前 / 按深度插入（in_chat）。',
      tags: '触发 选择性 常驻 深度 概率'
    },
    {
      cat: '角色与世界书',
      q: '设定写了却没注入怎么办？',
      a: '多半是触发词太窄或写成了「世界观 / 设定」这类日常对话不会出现的标签词。\n系统默认开启「自动识别」：① 从条目内容自动抽取专名/术语补为二级触发词；② 触发词为空、全是全局标签或自称全局设定的条目自动按常驻注入。\n自动识别仅在扫描期叠加，不会改写你的原始字段；列表会显示「自动常驻 / 自动二级键」徽标。',
      tags: '未注入 自动识别 自动常驻 二级键'
    },
    {
      cat: '角色与世界书',
      q: '怎么确认某句话能触发哪些世界书条目？',
      a: '打开右侧高级面板「高级」→「预览上下文」（或从 Token 弹窗点「上下文明细」），在顶部输入框填一句话点「试算」并展开「世界书命中诊断」，即可逐条看到：是否注入、命中词、未命中原因（触发词未命中 / 概率未通过 / 预算不足）、自动增强标注与递归层数。',
      tags: '诊断 试算 命中 预览'
    },
    {
      cat: '角色与世界书',
      q: '默认世界书模板是什么？',
      a: '管理员维护的全局模板：新建会话时自动将「启用中」条目复制为会话副本（可在会话内独立编辑）；也可在世界书弹窗手动「从默认模板添加」。\n后台支持勾选后批量启用/停用、设为常驻、改注入位置、删除与批量导入。',
      tags: '模板 默认 批量'
    },

    // ============ 角色卡广场 ============
    {
      cat: '角色卡广场',
      q: '角色卡广场在哪里？',
      a: '聊天页顶部「广场」一键直达 /characters。\n游客可只读浏览与预览，登录并拥有 AI 聊天权限后可导入、上传、创建与分享。',
      tags: '广场 characters 入口'
    },
    {
      cat: '角色卡广场',
      q: '怎么把广场的卡用到我的对话？',
      a: '打开卡片详情点「导入到我」，会复制成你自己的私有卡，然后在聊天页角色选择器中选用。\n从广场导入的卡（hub）仅限站内使用：不可导出，也不可再次分享到广场，防止内容外溢。',
      tags: '导入 hub 私有卡'
    },
    {
      cat: '角色卡广场',
      q: '我能上传自己的角色卡吗？',
      a: '可以。在广场右上点「⬆ 上传」，支持 .json / .png（PNG 需内含 chara 角色数据），单文件 ≤10MB。\n普通用户单次最多 10 个文件、账户总量上限 200 张；上传后默认私有，需在详情开启「分享到广场」才公开。',
      tags: '上传 json png chara'
    },
    {
      cat: '角色卡广场',
      q: '「＋ 创建」和「⬆ 上传」有什么区别？',
      a: '「＋ 创建」跳到聊天页在线填写人设表单；「⬆ 上传」直接导入现成的角色卡文件（支持多选和拖拽）。\n两者均需 AI 聊天权限，成功的卡会出现在「我的」标签下。',
      tags: '创建 上传 区别'
    },
    {
      cat: '角色卡广场',
      q: '管理员批量上传有什么不同？',
      a: '拥有角色卡管理权限（aichat.manage）或超管：单次最多 50 个文件，上传后直接成为官方卡对全站可见。\n同名卡自动跳过，结果弹窗会逐个列出成功、跳过与失败原因。',
      tags: '管理员 批量 官方卡'
    },
    {
      cat: '角色卡广场',
      q: '角色卡上传失败常见原因有哪些？',
      a: '仅支持 .json / .png；PNG 必须包含 chara 文本块；JSON 需能解析出名称及设定/开场白。\nJSON 支持单卡、卡片数组，或 { roles: [...] } / { characters: [...] } 包装；同名卡会自动跳过而非覆盖。',
      tags: '失败 原因 同名 chara'
    },
    {
      cat: '角色卡广场',
      q: '分享后怎么下架？',
      a: '在卡片详情关闭「分享到广场」，分享链接会立即失效；已经被其他用户导入的私有副本不受影响。',
      tags: '分享 下架 链接'
    },
    {
      cat: '角色卡广场',
      q: '屏蔽、下架、删除有什么区别？',
      a: '• 屏蔽：仅上传者本人可见，分享链接失效且不再出现在角色选择器；\n• 下架：仅取消公开分享或官方标记，作者仍可重新分享；\n• 删除：彻底移除并解除会话引用，不可恢复。\n管理员可批量执行并写入审计日志。',
      tags: '屏蔽 下架 删除 区别'
    },
    {
      cat: '角色卡广场',
      q: '我的卡被屏蔽了怎么办？',
      a: '卡片会带「⛔ 已屏蔽」标记，仅你自己可见。可修改内容后联系管理员解除屏蔽；解除后旧分享链接仍失效，需重新开启分享。',
      tags: '已屏蔽 申诉'
    },
    {
      cat: '角色卡广场',
      q: '为什么广场里的卡不能导出？',
      a: '为防止内容外溢，广场视图不下发导出能力，且从广场导入的卡（hub）在服务层被禁止导出与二次分享。\n自建（self）、自行上传（external）与官方（official）卡可在聊天页凭导出权限导出。',
      tags: '导出 限制 权限'
    },

    // ============ 记忆与上下文 ============
    {
      cat: '记忆与上下文',
      q: 'AI 会记住之前的长对话剧情吗？',
      a: '会。开启记忆后系统会逐轮生成简明摘要（优先使用后台配置的轻量辅助模型并限制输出 Token）；增强模式（向量记忆）还会基于相似度召回早期关键记忆，让长对话始终保持连贯。',
      tags: '记忆 摘要 向量 召回'
    },
    {
      cat: '记忆与上下文',
      q: '自动压缩与手动压缩是什么？',
      a: '对话过长时按设定保留最近 N 楼原文、把较早内容压缩为摘要，既防超窗又省 Token。\n可在右侧面板「记忆」标签调整开关和保留条数，也可从底部「…」菜单或 Token 弹窗一键「压缩对话历史」。',
      tags: '压缩 摘要 记忆'
    },
    {
      cat: '记忆与上下文',
      q: '如何查看实际发给模型的内容？',
      a: '右侧面板「高级」→「预览上下文」（或 Token 弹窗「上下文明细」），按来源标注（系统提示 / 世界书 / 记忆 / 角色卡 / 历史 / 用户消息）并展示当前模式下的 Token 预算与逐条估算，所见即所送。',
      tags: '上下文 预览 调试'
    },
    {
      cat: '记忆与上下文',
      q: '作者注释（Author\'s Note）有什么用？',
      a: '在指定消息深度动态插入一条临时指令（如文风、节奏、禁词要求），无需修改角色卡，适合实时调控剧情走向。',
      tags: '作者注释 depth 深度'
    },

    // ============ 高级功能与外观 ============
    {
      cat: '高级功能与外观',
      q: '正则后处理脚本能做什么？',
      a: '右侧面板「管理正则脚本」支持配置 prompt（发送前替换上下文）与 display（渲染前美化正文）两类脚本，含标志位、深度范围与实时测试。',
      tags: '正则 regex prompt display'
    },
    {
      cat: '高级功能与外观',
      q: '提示词模板与生成预设有什么区别？',
      a: '模板决定角色卡字段如何拼装（支持 {{char}} / {{user}} / {{scenario}} / {{personality}} 占位符）；\n预设用于保存一套常用生成参数（Temperature / Top P / Top K / 惩罚项 / Max Tokens）方便一键切换。',
      tags: '模板 预设 占位符'
    },
    {
      cat: '高级功能与外观',
      q: '群聊模式怎么玩？',
      a: '点击左侧边栏「新建群聊」，添加 2–16 名角色，可选「轮流发言」（每轮所有成员依次回复）或「手动指定」（点击顶部成员头像触发单人回复）。',
      tags: '群聊 多角色 轮流 手动'
    },
    {
      cat: '高级功能与外观',
      q: '预测建议回复与朗读（TTS）怎么开？',
      a: '• 点击输入框左下「预测」可开关 AI 预测下一句回复（切换「省流」模式时会自动跳过自动预测以节省 Token）；\n• 点击「…」→「启用朗读按钮」并在右侧面板调节音色、语速与音调。',
      tags: '预测 建议 tts 朗读'
    },
    {
      cat: '高级功能与外观',
      q: '外观风格、气泡与夜间模式怎么自定义？',
      a: '点击左侧边栏底部「外观」按钮，可在「大厂极简（editorial，默认）/ 玻璃 / 柔和 / 扁平 / 锐利 / 微信」等气泡样式、主题色、字体、字号、行距、密度及宽屏模式间自由切换（按账户云端保存）。\n顶栏提供深浅色与全屏快捷按钮，右侧高级面板与左侧栏折叠状态也会自动记忆。',
      tags: '外观 气泡 大厂极简 主题 深色 夜间 全屏',
      isNew: true
    },
    {
      cat: '高级功能与外观',
      q: '如何导入、导出和分享对话？',
      a: '右侧面板「高级」支持导出/导入会话 JSON 与角色卡；顶栏分享图标可生成免登录只读分享链接（Markdown 富文本与思考折叠完整保留，随时可停用）。',
      tags: '导出 导入 分享 链接'
    },

    // ============ 角色扮演（RP）进阶 ============
    {
      cat: '角色扮演进阶',
      q: '什么是玩家人设（Personas）？如何按会话切换？',
      a: '点击顶栏「我的人设」胶囊即可创建多套玩家身份（名称、头像 URL、背景描述，最多 30 套），支持设为全局默认或在任意会话单独绑定。\n所选人设会自动替换全路径宏 {{user}} 与 {{persona}}，并注入对话上下文。',
      tags: 'persona 人设 玩家 {{user}} {{persona}}',
      isNew: true
    },
    {
      cat: '角色扮演进阶',
      q: '支持哪些全局宏变量（Macros）？',
      a: '在角色卡、开场白、世界书、作者注释、系统提示与引导前缀中均支持自动替换：\n{{char}} 当前角色名 · {{user}} 玩家人设名 · {{persona}} 玩家人设描述 · {{date}} 日期 · {{time}} 时间 · {{weekday}} 星期 · {{random:A,B,C}} 随机抽取 · {{roll:2d6}} 安全掷骰子（1–20 颗，2–1000 面）。',
      tags: '宏 macro {{char}} {{user}} {{roll}} {{random}} 骰子',
      isNew: true
    },
    {
      cat: '角色扮演进阶',
      q: '怎么编辑 AI 回复、「隐藏」消息或区分「删除 / 回溯」？',
      a: '• 任意消息（含 AI 回复）底部均支持「编辑」，可随时修正 OOC 或口癖并重算 Token；\n• 「隐藏 / 已隐藏」将单条消息标记为对 AI 不可见（画面保留但不再进入后续 prompt，适合夹带场外备注）；\n• 「删除」仅删这一条，保留后续内容；「回溯」会删除该条及其后所有同分支消息，回到当时的剧情节点。',
      tags: '编辑 ai 隐藏 ooc 删除 回溯 rewind',
      isNew: true
    },
    {
      cat: '角色扮演进阶',
      q: '怎么直接左右滑动切换回复或开场白（Swipe）？',
      a: '最新一条 AI 回复（以及带多个备选开场白的首条角色消息）底部会自带 ‹ 2 / 4 › 和 ＋ 按钮，点击即可切换候选或新生成一版；\n当焦点不在输入框或弹窗内时，也可直接按键盘 ← / → 键快速滑动。',
      tags: 'swipe 滑动 候选 开场白 快捷键',
      isNew: true
    },
    {
      cat: '角色扮演进阶',
      q: '群聊「自然点名模式」和成员静音怎么用？',
      a: '新建或管理群聊时选择「自然点名（natural）」模式：\n发送 @角色名 可精准点名最多 2 位角色回应；正文直接提到角色名则自动由该角色接话；无人提及时随机挑 1 位（尽量避开上一轮发言者），既像真人聊天又比全员轮流大幅省 Token。\n顶部群成员芯片旁的喇叭按钮可一键静音/恢复某位成员。',
      tags: '群聊 自然点名 natural @提及 静音',
      isNew: true
    },
    {
      cat: '角色扮演进阶',
      q: '什么是剧情状态栏（HUD）与回复引导前缀（Prefill）？',
      a: '在右侧高级面板「生成 → 角色扮演（RP）控制」中：\n• 开启「剧情状态栏 HUD」后，系统会引导 AI 在回复末尾附带 <status> 块，前端自动隐藏原标签并在顶栏下方渲染时间/地点/心情/好感度进度条卡片；\n• 填写「回复引导前缀（Prefill）」（如「她轻叹一声，」），可锁死回复开头语气或格式，减少拒答与跑偏。',
      tags: 'hud 状态栏 好感度 prefill 引导前缀',
      isNew: true
    },
    {
      cat: '角色扮演进阶',
      q: 'RP 排版高亮、VN 视觉小说模式与专属音色怎么开？',
      a: '• RP 排版高亮：自动突出对话引号并柔化斜体/括号动作描写（跳过代码块与公式）；\n• VN 沉浸模式：在「生成 → RP 控制」勾选后，以当前角色头像作为柔光毛玻璃氛围背景；\n• 专属音色与自动朗读：在「记忆 → TTS 语音」可将当前选中的音色/语速/音调绑定给当前角色，并可开启回复完成自动朗读。',
      tags: 'vn 视觉小说 排版 高亮 tts 专属音色 自动朗读',
      isNew: true
    },
    {
      cat: '角色扮演进阶',
      q: '世界书 Sticky / Cooldown / Delay 时序控制怎么用？',
      a: '编辑世界书条目时可配置：\n• Sticky 持续轮：命中后接下来 N 轮无需再命中关键词仍强制保持注入；\n• Cooldown 冷却轮：触发后 N 轮内暂不重复注入（避免刷屏）；\n• Delay 延迟轮：对话进行到第 N 轮之后才允许触发；\n• 禁止被递归触发：防止该条目被其他条目内容连锁带出。',
      tags: '世界书 sticky cooldown delay 持续 冷却 延迟 递归',
      isNew: true
    },
    {
      cat: '角色扮演进阶',
      q: '长对话怎么分页加载？支持导出 Markdown / TXT 剧本吗？',
      a: '打开长对话默认加载最新 40 条消息（提升渲染流畅度），顶部点击「加载更早消息」即可按页向前补全并保持阅读位置不跳动。\n在右侧高级面板「高级 → 导入与导出」中，除 JSON 外还新增「导出 MD 剧本」与「导出 TXT」按钮，自动用你的玩家人设名与角色名排版剧本。',
      tags: '分页 长对话 导出 markdown txt 剧本',
      isNew: true
    },

    // ============ 故障排查（失败与报错） ============
    {
      cat: '故障排查',
      q: '发送后提示「模型未返回内容」或「流式响应意外结束」怎么办？',
      a: '常见原因：\n1) 上游服务商临时限流、过载或连接中断；\n2) 内容触发了服务商安全审核（返回空正文）；\n3) 思考型模型把所有输出预算（max_tokens）都花在了思考块上，正文为空。\n排查建议：点「重生成」重试；检查或调高 max_tokens；在右侧面板临时换一个模型对比；如使用自有 API 请确认账户余额与网络连通性。',
      tags: '失败 报错 空回复 模型未返回内容 流式响应意外结束',
      isError: true
    },
    {
      cat: '故障排查',
      q: '上传图片后提示「当前模型不支持图片输入」或报错 400 怎么办？',
      a: '说明你当前选用的模型是纯文本模型，不接受 OpenAI Vision 的 image_url 多模态消息数组。\n解决方法：点击顶栏模型胶囊，切换为支持视觉理解的模型（如 GPT-4o / Claude 3.5+ / Gemini / Qwen-VL 等），或者先移除消息附件栏里的图片后再发送。',
      tags: '失败 报错 400 图片 image_url vision 多模态 不支持',
      isError: true
    },
    {
      cat: '故障排查',
      q: '图片或代码文件附件上传失败怎么办？',
      a: '请逐项核对以下限制：\n• 图片仅支持真实 PNG / JPG / GIF / WEBP（服务端校验文件头魔数，改后缀名伪造的文件会被拦截）；\n• 单张图片不得超过 5MB，单条消息最多 4 张图片；\n• 代码/文本附件支持常见文本后缀，单文件 ≤60KB、单条最多 3 个；\n• 若提示「附件仍在上传中，请稍候」，等缩略图加载转圈结束后再点发送。',
      tags: '失败 报错 上传 附件 5mb 魔数 格式不支持',
      isError: true
    },
    {
      cat: '故障排查',
      q: '报错「API Key 无效或已过期 (401)」或「服务商拒绝请求 (403)」怎么办？',
      a: '• 401：检查左下角「模型」中的 API Key 是否复制完整、有无多余空格或换行，以及是否已在服务商后台撤销/过期；\n• 403：确认该 Key 拥有对应模型的调用权限、地区未受限，或账户未欠费封禁。\n修改后记得点「保存」再测试对话。',
      tags: '失败 报错 401 403 api key 无效 过期 拒绝',
      isError: true
    },
    {
      cat: '故障排查',
      q: '报错「余额不足或请求过于频繁 (402 / 429)」或弹出安全验证怎么办？',
      a: '• 若来自上游服务商：402/insufficient_quota 表示 API 账户欠费或额度耗尽；429 表示并发/速率超限，等待 10–30 秒再重试或换备用模型。\n• 若弹出本站安全验证码：说明短时间请求触发了防刷限流，按提示完成图形验证即可继续使用，无需刷新页面。',
      tags: '失败 报错 402 429 余额不足 限流 频繁 验证码',
      isError: true
    },
    {
      cat: '故障排查',
      q: '提示「今日对话次数已用完」或「今日 / 累计 Token 消耗已达上限」怎么办？',
      a: '本站对普通用户的站内模型实行双维度配额管理：\n1) 查看左下角徽章与顶栏 Token 弹窗，确认是「次数」还是「Token」触顶；\n2) 等待本地时间零点自动重置今日配额；\n3) 临时在左下角「模型」添加你自己的 API Key（自有模型不占站内配额）；\n4) 平时开启「省流」模式可大幅延长可用额度，或联系管理员提高限额。',
      tags: '失败 报错 配额 用完 上限 token 次数',
      isError: true
    },
    {
      cat: '故障排查',
      q: '「获取模型」失败、请求超时（ETIMEDOUT）或提示网络异常怎么办？',
      a: '请检查：\n1) API 端点格式是否正确（通常应以 /v1 结尾，不要多拼 /chat/completions）；\n2) 目标接口是否兼容 OpenAI 标准 GET /models（部分代理关闭了模型列表接口，此时可手动填写模型标识直接保存使用）；\n3) 目标服务商是否存在防火墙/代理超时或域名解析失败。',
      tags: '失败 报错 超时 etimedout 网络异常 获取模型 端点',
      isError: true
    },
    {
      cat: '故障排查',
      q: '部分第三方端点流式请求报错 400（不支持 stream_options）怎么办？',
      a: '部分兼容代理或老版本模型不识别 stream_options.include_usage 参数。\n系统已内置自动降级：首次遇到此类 400 错误时会自动剥离该参数并无感重试，同时将该端点缓存 30 分钟以避免重复报错。\n如果重试后仍返回 400，请在「模型」里核对模型名拼写与端点路径是否正确，或在后台暂时关闭流式输出测试。',
      tags: '失败 报错 400 stream_options include_usage 流式 兼容',
      isError: true
    },
    {
      cat: '故障排查',
      q: 'AI 回复写到一半突然停住或被截断怎么办？',
      a: '排查顺序：\n1) 检查是否开启了「省流」模式——省流模式为控费会将最大输出限制在 1024 并关闭自动续写，切回「均衡」或「完整」即可；\n2) 查看消息模型标签悬停提示的 finish_reason，若为 length 说明触及 max_tokens 上限，点底部「…」→「继续生成」即可续写；\n3) 若为网络波动导致的 stopped，可点「重生成」或「继续生成」。',
      tags: '失败 截断 停住 半截 stopped length 继续',
      isError: true
    },
    {
      cat: '故障排查',
      q: '预测建议回复不显示或提示获取失败怎么办？',
      a: '请检查三点：\n1) 是否处于「省流」模式——省流模式会自动跳过每次回复后的预测请求以节省 Token，切回「均衡/完整」即可恢复；\n2) 管理员是否在后台关闭了全站预测功能；\n3) 预测会消耗少量 Token（虽不计对话次数但受余额/Token 配额校验），配额耗尽或模型返回非 JSON 时会提示失败。',
      tags: '失败 预测 建议 不显示',
      isError: true
    },
    {
      cat: '故障排查',
      q: '为什么看不到语音输入按钮，或点击提示「语音识别失败」？',
      a: '语音听写依赖浏览器原生 Web Speech API：\n• 火狐（Firefox）及部分内嵌浏览器不支持该 API，因此按钮会自动隐藏；请使用新版 Chrome / Edge / Safari；\n• 非 localhost 环境下通常要求 HTTPS 协议才会开放麦克风；\n• 提示「语音识别失败」时请检查浏览器地址栏麦克风权限是否被拒绝，以及系统输入设备是否正常。',
      tags: '失败 语音 麦克风 隐藏 权限',
      isError: true
    },
    {
      cat: '故障排查',
      q: 'Mermaid 图表 / KaTeX 公式只显示源码，或 HTML 预览里外部图片/脚本加载失败怎么办？',
      a: '• 公式与流程图引擎按需从 CDN（cdnjs.cloudflare.com）懒加载：如果当前处于离线/内网环境或 CDN 被拦截，系统会自动安全降级为源码展示，不影响正常阅读；\n• HTML 实时预览运行在隔离沙盒 iframe（sandbox="allow-scripts"）中，出于安全考虑不共享登录 Cookie 且阻止敏感外链引用。建议让 AI 生成内联 CSS/JS/SVG 的自包含单页代码。',
      tags: '失败 mermaid katex 公式 图表 预览 空白 沙盒 离线 cdn',
      isError: true
    },
    {
      cat: '故障排查',
      q: '角色卡 URL 抓取失败，或记忆补录提示「未配置向量模型」怎么办？',
      a: '• 角色卡 URL 抓取失败：目标站点可能启用了防盗链/防爬拦截或返回非标准角色卡格式，建议手动下载 .json/.png 文件后在广场「⬆ 上传」；\n• 记忆补录「向量坐标」提示未配置向量模型：需管理员先在后台「AI 聊天 → 系统设置」填写嵌入 API 端点、嵌入模型与 API Key；仅做「逐轮总结」和「二次压缩」则无需向量模型。',
      tags: '失败 角色卡 url 抓取 记忆 补录 向量 embedding',
      isError: true
    },
    {
      cat: '故障排查',
      q: '消息收藏或引用提示「该消息尚未落库」或「未在当前分支中找到」怎么办？',
      a: '• 「尚未落库」：流式生成刚完成或正在写入时，消息还持有临时前端 ID，等待 1 秒刷新完成再点收藏即可；\n• 「未在当前分支中找到」：你引用/收藏的原消息可能位于另一条剧情分支，或已被编辑/删除，切换回对应分支即可正常定位。',
      tags: '失败 收藏 引用 落库 分支 定位',
      isError: true
    },
    {
      cat: '故障排查',
      q: '更新版本后页面样式错乱或新功能按钮没出现怎么办？',
      a: '通常是浏览器缓存了旧版 CSS/JS 文件。\n请按 Ctrl+F5（Mac: ⌘+Shift+R）强制刷新页面；如果管理员刚刚更新了服务端代码，也请重启 Node 服务以刷新服务端模板缓存。',
      tags: '失败 缓存 样式 错乱 按钮 不显示 刷新',
      isError: true
    },

    // ============ 外观与自由布局 ============
    {
      cat: '外观与自由布局',
      q: '如何开启或关闭自由布局编辑？按钮在哪里？',
      a: '自由布局编辑已收纳进「外观」菜单中（保持顶栏清爽）：\n1) 点击左下角「外观」或右下角调色盘悬浮按钮；\n2) 在面板底部「页面布局」点「开启自由布局编辑」，外观菜单会自动收起，所有控件出现拖拽手柄；\n3) 调整完毕后，再次打开「外观」点「关闭布局编辑（并保存）」，或直接按 Alt+L / Esc / 工具条「完成」即可保存退出。',
      tags: '外观 布局 编辑 拖拽 菜单 alt+l esc',
      isNew: true
    },
    {
      cat: '外观与自由布局',
      q: '自由布局支持哪些自定义操作？会保存跨设备同步吗？',
      a: '支持 9 大主控件（侧栏 / 顶栏 / 消息区 / 输入栏 / 右侧面板 / 状态栏等）自由浮动、8 向缩放、隐藏/显示与叠放顺序调整，以及 17 个顶栏与输入栏子控件的显隐和排序；\n同时提供 12px 网格磁吸、智能对齐参考线、4 套内置预设（默认大厂 / 沉浸视觉小说 / 专注极简 / 全自由浮动）、自定义命名槽位与 JSON 导入导出。登录用户的所有布局改动会自动写入服务端伴生表，跨设备同步。',
      tags: '布局 缩放 预设 槽位 导入 导出 跨设备',
      isNew: true
    },
    {
      cat: '外观与自由布局',
      q: '调节控件透明度会把头像、角色立绘和聊天图片一起变淡吗？',
      a: '不会。最新版的控件透明度仅调整控件背景底色的半透明毛玻璃强度（--ac-widget-alpha），头像、角色立绘、用户上传图片与 AI 生图始终保持 100% 清晰不透明，既能透出背景图又不影响观感。',
      tags: '透明度 毛玻璃 头像 图片 背景 模糊',
      isNew: true
    },
    {
      cat: '外观与自由布局',
      q: '如何设置自己的头像、角色卡头像和自定义对话背景图？',
      a: '打开右侧面板（或外观/角色设置）即可配置：\n• 个人头像：支持上传自定义图片，聊天时自动代入你的消息头像；\n• 角色头像：默认使用上传角色卡自带的立绘图片；\n• 对话背景：可选择「默认纯色」「跟随当前角色卡图片」或「指定角色卡/自定义图片」，并独立调节透明度（5%–85%）与模糊度（0–24px）。此外在 AI 生图页任意结果图上点「设聊天背景」也能一键同步过来。',
      tags: '头像 背景 角色卡 自定义 透明度 模糊度',
      isNew: true
    },
    {
      cat: '外观与自由布局',
      q: '聊天页和角色卡广场的外观主题设置互通吗？',
      a: '互通。主题（深色/浅色/跟随系统）、主色/强调色、字体、字号、行高、气泡样式、头像形状与间距密度均由同一套外观配置管理，登录后自动落库同步。',
      tags: '主题 字体 气泡 同步 角色卡广场',
      isNew: true
    },

    // ============ AI 生图与创作画布 ============
    {
      cat: 'AI 生图与创作画布',
      q: '聊天内的「生图」API 设置在哪里？和 AI 生图页互通吗？',
      a: '点击聊天输入框生图设置按钮（或右侧面板的生图配置入口）即可打开「聊天生图 API 设置」弹窗。\n它与独立页面 /ai-image 100% 共享同一套服务商列表与加密 API Key：在任意一处保存、修改或删除 Key，两边立即互通生效。',
      tags: '生图 api key 设置 聊天 互通',
      isNew: true
    },
    {
      cat: 'AI 生图与创作画布',
      q: '第一次进入 AI 生图为什么会弹出两个页面选择？之后怎么改？',
      a: '本站提供两个独立的生图工作区：\n• 标准生图工作台（/ai-image）：左控右显双栏，适合快速文生图、图生图、并发队列出图与视觉画廊管理；\n• AI 创作画布（/ai-canvas）：无限节点画布，适合多参考图串联、工作流编排与团队协作。\n首次进入可勾选「记住我的选择，下次自动直达」。后续随时可点击两页顶栏的切换胶囊（自动带 ?stay=1 防循环）切换，或点「默认入口」重新修改默认页面。',
      tags: 'ai生图 双页面 首次引导 默认入口 切换 画布',
      isNew: true
    },
    {
      cat: 'AI 生图与创作画布',
      q: '标准工作台（/ai-image）有哪些高效率功能？',
      a: '• 提示词增强：积木标签词条、随机灵感、通用防畸变负向词预设、自动草稿保存（刷新不丢）与 AI 优化「撤回原词」；\n• 参考图与出图：支持拖拽/Ctrl+V 粘贴参考图、可视化比例×清晰度（1K/2K/4K）、Seed 锁定/随机、Ctrl+Enter 快捷提交、最多 3 任务并发队列；\n• 作品管理：网格 / 原比例瀑布流 / 列表三视图（横竖图不裁切）、关键词/状态/服务商/收藏筛选、单条或批量删除与批量下载、配方模板收藏、一键复制图片到剪贴板。',
      tags: '标准工作台 瀑布流 并发队列 配方 变体 复制图片',
      isNew: true
    },
    {
      cat: 'AI 生图与创作画布',
      q: '「做同款」「变体」「设为参考图」「发画布」分别有什么用？',
      a: '在结果卡片、画廊卡片或灯箱中：\n• 做同款：一键把该图的提示词、服务商、模型、尺寸、风格和 Seed 回填到左侧表单，方便微调；\n• 变体（Vary）：保留全部参数但自动换新随机 Seed，立即加入并发队列重新抽卡；\n• 设为参考图：直接切到图生图并载入该图作为参考图（无需下载再上传）；\n• 发画布：跳转 /ai-canvas?stay=1&import=ID，自动在画布创建图片节点；反之画布节点也可右键回流到标准工作台做同款。',
      tags: '做同款 变体 vary 参考图 画布 互通',
      isNew: true
    },
    {
      cat: 'AI 生图与创作画布',
      q: 'AI 创作画布（/ai-canvas）有哪些进阶工具和快捷键？',
      a: '• 模板库：顶栏「模板库」内置 5 套主流工作流（文生图基础 / 多参考图融合 / 角色多视角延展 / 电商海报视觉探索 / 灵感协作评审看板），一键追加节点与连线；\n• Group 分组框与 Note 便签：分组框置底支持改名、换色、缩放，拖动框体自动联动框内全部节点（按 Alt 仅移框本身）；便签支持 5 色切换记录评审要点；\n• Ctrl+K 命令面板：模糊搜索并平滑定位任意节点，或快速执行常用命令；\n• 对比与矩阵：框选 2 张图可点「双图对比」左右滑块对比；右键成图可一键「生成 2 个变体」或「4 风格对比矩阵」。',
      tags: '创作画布 模板 group 分组 note 便签 ctrl+k 对比 矩阵',
      isNew: true
    },
    {
      cat: 'AI 生图与创作画布',
      q: '标准工作台的灯箱支持哪些快捷操作？',
      a: '支持滚轮缩放、拖拽平移、双击放大/复位、键盘 ←/→ 切换上下张作品、Esc 关闭；\n提供一键复制完整生成配方、复制图片进剪贴板、做同款、变体、设为参考图、发送到画布、一键设为 AI 聊天背景；图生图作品还可开启「前后对比」左右滑块对比参考原图与成图。',
      tags: '灯箱 缩放 前后对比 键盘 切图 配方',
      isNew: true
    },

    // ============ 补充故障排查（失败 QA） ============
    {
      cat: '故障排查',
      q: '设置了自定义对话背景图，但几乎看不见或边缘发白怎么办？',
      a: '请检查两点：\n1) 打开右侧面板「对话背景图片」，适当调高「背景透明度」（现已支持最高 85%），若觉得太朦胧可将「背景模糊度」调低到 0–6px；\n2) 若使用旧版缓存，按 Ctrl+F5 强制刷新页面，确保新版全屏背景层与透明消息区样式已生效。',
      tags: '失败 背景图 看不清 太淡 发白 透明度 模糊',
      isError: true
    },
    {
      cat: '故障排查',
      q: '自由布局里把某个控件拖出屏幕，或不小心隐藏了怎么找回？',
      a: '打开「外观」菜单点击「开启自由布局编辑」（或按 Alt+L）：\n1) 在悬浮工具条中点击「控件列表」抽屉，找到被隐藏的控件点击「显示」；\n2) 若位置跑偏，可点该控件「复位」按钮，或直接在预设下拉框切回「默认大厂」一键恢复全部默认布局。',
      tags: '失败 布局 控件 消失 隐藏 拖出 复位',
      isError: true
    },
    {
      cat: '故障排查',
      q: '聊天或生图页点击「生成图片」提示未配置 API Key 怎么办？',
      a: '站长未给该服务商配置全局 Key 且你的账户也未填写个人 Key 时会出现此提示。\n解决方案：在聊天内点「生图设置」弹窗，或到 /ai-image 顶栏点「API 密钥」（带搜索和「仅看已配置」筛选），填入并保存对应服务商的 Key；保存后自动验证并同步模型列表，两处即时互通。',
      tags: '失败 生图 api key 未配置 报错 密钥',
      isError: true
    },
    {
      cat: '故障排查',
      q: '点击导航栏「AI 生图」总是自动跳到我不想要的那个页面怎么办？',
      a: '这是因为你之前勾选了「记住我的选择，下次自动直达」。\n点击页面顶栏的「标准工作台 | 创作画布」切换胶囊即可临时切换（自动带 ?stay=1 不会跳回），然后点旁边的「默认入口」按钮重新选择默认页或取消勾选自动直达即可。',
      tags: '失败 ai生图 自动跳转 循环 默认入口 stay',
      isError: true
    }
  ];

  var ALIAS_MAP = {
    plaza: '角色卡广场',
    token: 'Token 与省流',
    troubleshoot: '故障排查',
    error: '故障排查',
    fail: '故障排查',
    faq: '',
    new: '多模态与预览',
    shortcuts: '效率与快捷键',
    layout: '外观与自由布局',
    appearance: '外观与自由布局',
    bg: '外观与自由布局',
    image: 'AI 生图与创作画布',
    canvas: 'AI 生图与创作画布'
  };

  var state = {
    els: {},
    activeCat: '',
    searchTerm: '',
    expandAll: false,
    onOpen: null
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function highlightHtml(text, terms) {
    var safe = esc(text);
    if (!terms.length) return safe;
    var pattern = terms.map(escapeRegex).join('|');
    if (!pattern) return safe;
    try {
      return safe.replace(new RegExp('(' + pattern + ')', 'gi'), '<mark class="ac-help-hl">$1</mark>');
    } catch (e) {
      return safe;
    }
  }

  function getCategories() {
    var seen = {};
    var cats = [];
    HELP_ITEMS.forEach(function (item) {
      if (!seen[item.cat]) {
        seen[item.cat] = 0;
        cats.push(item.cat);
      }
      seen[item.cat]++;
    });
    return { list: cats, counts: seen };
  }

  function setCategory(catOrAlias) {
    var raw = String(catOrAlias || '').trim();
    var lower = raw.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(ALIAS_MAP, lower)) {
      state.activeCat = ALIAS_MAP[lower];
    } else {
      state.activeCat = raw;
    }
  }

  function renderCats() {
    var container = state.els.acHelpCats;
    if (!container) return;
    container.innerHTML = '';
    var info = getCategories();
    var allCats = [''].concat(info.list);
    allCats.forEach(function (cat) {
      var btn = document.createElement('button');
      btn.type = 'button';
      var cls = 'ac-help-cat';
      if (state.activeCat === cat) cls += ' active';
      if (cat === '故障排查') cls += ' is-error';
      btn.className = cls;
      var cnt = cat ? (info.counts[cat] || 0) : HELP_ITEMS.length;
      btn.innerHTML = esc(cat || '全部') + ' <span class="ac-help-cat-cnt">' + cnt + '</span>';
      btn.addEventListener('click', function () {
        state.activeCat = cat;
        state.expandAll = false;
        syncExpandBtn();
        renderCats();
        renderList();
      });
      container.appendChild(btn);
    });
  }

  function syncExpandBtn() {
    var btn = state.els.acHelpExpandAll;
    if (!btn) return;
    btn.textContent = state.expandAll ? '全部收起' : '展开全部';
  }

  function renderList() {
    var listEl = state.els.acHelpList;
    if (!listEl) return;
    var rawTerm = state.searchTerm.trim();
    var terms = rawTerm ? rawTerm.toLowerCase().split(/\s+/).filter(Boolean) : [];
    var clearBtn = state.els.acHelpSearchClear;
    if (clearBtn) clearBtn.hidden = !rawTerm;

    var items = HELP_ITEMS.filter(function (item) {
      if (state.activeCat && item.cat !== state.activeCat) return false;
      if (terms.length) {
        var hay = (item.q + ' ' + item.a + ' ' + item.cat + ' ' + (item.tags || '')).toLowerCase();
        for (var i = 0; i < terms.length; i++) {
          if (hay.indexOf(terms[i]) === -1) return false;
        }
      }
      return true;
    });

    if (state.els.acHelpCount) {
      if (terms.length || state.activeCat) {
        state.els.acHelpCount.textContent = '匹配 ' + items.length + ' 条' + (state.activeCat ? ('（' + state.activeCat + '）') : '');
      } else {
        var errCount = HELP_ITEMS.filter(function (it) { return it.isError; }).length;
        state.els.acHelpCount.textContent = '共 ' + items.length + ' 条常见问题 · 含 ' + errCount + ' 条故障排查';
      }
    }

    listEl.innerHTML = '';
    if (!items.length) {
      listEl.innerHTML = '<div class="ac-help-empty">没有匹配的问题，试试搜「400」「省流」「附件」「缓存」或清空关键词。</div>';
      return;
    }

    items.forEach(function (item, idx) {
      var wrap = document.createElement('div');
      var shouldOpen = state.expandAll || (terms.length > 0 && idx < 2);
      wrap.className = 'ac-help-item' + (shouldOpen ? ' open' : '') + (item.isError ? ' is-error' : '');

      var qBtn = document.createElement('button');
      qBtn.type = 'button';
      qBtn.className = 'ac-help-q';
      var badges = '';
      if (item.isNew) badges += '<span class="ac-help-badge-new">NEW</span>';
      if (item.isError) badges += '<span class="ac-help-badge-err">排障</span>';
      qBtn.innerHTML =
        '<span class="ac-help-q-cat">' + esc(item.cat) + '</span>' +
        '<span class="ac-help-q-text">' + highlightHtml(item.q, terms) + '</span>' +
        badges +
        '<span class="ac-help-q-arrow">▶</span>';

      var aDiv = document.createElement('div');
      aDiv.className = 'ac-help-a';
      aDiv.innerHTML = highlightHtml(item.a, terms);

      qBtn.addEventListener('click', function () {
        wrap.classList.toggle('open');
      });

      wrap.appendChild(qBtn);
      wrap.appendChild(aDiv);
      listEl.appendChild(wrap);
    });
  }

  function render() {
    renderCats();
    syncExpandBtn();
    renderList();
  }

  function open(catOrAlias) {
    if (catOrAlias !== undefined) setCategory(catOrAlias);
    render();
    var modal = state.els.acHelpModal || (typeof document !== 'undefined' && document.getElementById('acHelpModal'));
    if (modal) modal.hidden = false;
    if (typeof state.onOpen === 'function') state.onOpen();
  }

  function init(config) {
    var cfg = config || {};
    state.els = cfg.els || {};
    state.onOpen = cfg.onOpen || null;
    if (!state.els.acHelpExpandAll && typeof document !== 'undefined') {
      state.els.acHelpExpandAll = document.getElementById('acHelpExpandAll');
    }
    if (!state.els.acHelpSearchClear && typeof document !== 'undefined') {
      state.els.acHelpSearchClear = document.getElementById('acHelpSearchClear');
    }

    if (state.els.acHelpBtn) {
      state.els.acHelpBtn.addEventListener('click', function () { open(); });
    }
    if (state.els.acHelpOk) {
      state.els.acHelpOk.addEventListener('click', function () {
        var modal = state.els.acHelpModal;
        if (modal) modal.hidden = true;
      });
    }
    if (state.els.acHelpSearch) {
      state.els.acHelpSearch.addEventListener('input', function () {
        state.searchTerm = (state.els.acHelpSearch.value || '').trim();
        renderList();
      });
    }
    if (state.els.acHelpSearchClear) {
      state.els.acHelpSearchClear.addEventListener('click', function () {
        state.searchTerm = '';
        if (state.els.acHelpSearch) {
          state.els.acHelpSearch.value = '';
          state.els.acHelpSearch.focus();
        }
        renderList();
      });
    }
    if (state.els.acHelpExpandAll) {
      state.els.acHelpExpandAll.addEventListener('click', function () {
        state.expandAll = !state.expandAll;
        syncExpandBtn();
        renderList();
      });
    }
  }

  global.AiChatHelp = {
    ITEMS: HELP_ITEMS,
    init: init,
    open: open,
    setCategory: setCategory,
    render: render,
    getCategories: getCategories
  };
})(window);
