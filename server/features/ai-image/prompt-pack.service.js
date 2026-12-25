/**
 * AI 提示词精选内容包（6 大板块 × 12 分类 × 36 条 2026 实战提示词）
 * - 支持 {{变量}} 模板槽，配合前台 /ai-prompts 实时填充器使用；
 * - importCuratedPromptPack(db) 严格幂等：按板块名 / (板块, 分类名) / (分类, 标题) 查重跳过。
 */
const { queryOne, saveDatabase } = require('../../core/db/database');
const { queryCache } = require('../../core/infra/cache');

const CURATED_PROMPT_PACK = [
  {
    name: 'AI 编程与架构',
    icon: '💻',
    description: '覆盖代码审查、重构、排障、架构设计与测试生成的工程师高频指令',
    sort_order: 1,
    categories: [
      {
        name: '代码审查与排障',
        description: '快速定位 Bug 根因、性能瓶颈与安全隐患',
        sort_order: 1,
        prompts: [
          {
            title: '资深架构师代码审查（Code Review）',
            excerpt: '从正确性、安全、性能、可维护性 4 个维度输出分级问题清单与最小修复补丁。',
            content: '请以拥有 10 年经验的资深 {{语言/技术栈}} 架构师视角，对以下代码进行严格审查。\n\n输出要求：\n1. 按「严重（阻塞上线）/ 警告（潜在风险）/ 建议（可读性优化）」分级列出问题与对应行号；\n2. 重点检查边界条件、空值/异常吞没、注入/越权漏洞、N+1 查询或内存泄漏；\n3. 给出最小可落地的修复代码片段，不要无故重写无关逻辑。\n\n待审查代码：\n```\n{{粘贴代码}}\n```'
          },
          {
            title: '线上报错根因定位与修复',
            excerpt: '结合报错栈与上下文代码，先推理 3 个最可能根因，再给精确验证与修复步骤。',
            content: '我的 {{框架/运行环境}} 项目在执行「{{操作场景}}」时出现以下报错：\n\n```\n{{错误日志/堆栈}}\n```\n\n相关代码：\n```\n{{相关代码片段}}\n```\n\n请按以下结构分析：\n1. **最可能的 3 个根因**（按概率排序并说明证据）；\n2. **1 分钟内验证每个假设的命令/日志点**；\n3. **推荐修复方案与防复发建议**（如单测用例或参数校验）。'
          },
          {
            title: 'SQL / 接口性能瓶颈诊断',
            excerpt: '分析慢查询执行计划与接口耗时链路，提供索引与查询改写方案。',
            content: '请帮我优化以下 {{数据库类型}} 查询 / 接口逻辑。\n- 数据量级：{{数据量级}}\n- 当前耗时：{{当前耗时}}\n- 目标耗时：{{目标耗时}}\n\nSQL 或核心代码：\n```\n{{粘贴SQL或代码}}\n```\n\n请输出：\n1. 性能瓶颈定位（全表扫描、回表、锁竞争或重复查询）；\n2. 具体的索引建议（包含字段顺序与原因）；\n3. 改写后的高效版本及预计收益与兼容性风险。'
          }
        ]
      },
      {
        name: '架构设计与测试',
        description: '需求拆解、技术方案评审与自动化测试编写',
        sort_order: 2,
        prompts: [
          {
            title: '需求转技术方案 RFC 模板',
            excerpt: '输入产品需求，生成含架构图、表结构、接口设计与风险评估的完整方案。',
            content: '请基于以下需求编写一份可直接用于团队评审的技术方案（RFC）：\n\n- 功能目标：{{功能描述}}\n- 技术栈：{{技术栈}}\n- 预计 QPS / 并发：{{并发规模}}\n\n必须包含：\n1. 架构与数据流（用 Mermaid flowchart 表示）；\n2. 数据表设计（字段、索引与兼容策略）；\n3. 核心 API 契约（路径、入参、出参、错误码）；\n4. 安全、限流、幂等与降级策略；\n5. 上线步骤与回滚预案。'
          },
          {
            title: '高质量单元测试生成器',
            excerpt: '覆盖正常路径、边界极值、异常失败与权限隔离的完整测试用例。',
            content: '请使用 {{测试框架}} 为以下函数/路由编写高质量自动化测试。\n\n要求：\n- 覆盖：正常路径、空值/极值边界、非法输入、外部依赖失败以及权限越界；\n- 保证测试隔离，不污染真实数据库或线上文件；\n- 断言具体且有意义，每个用例命名清晰（Given/When/Then）。\n\n目标代码：\n```\n{{目标代码}}\n```'
          },
          {
            title: '遗留代码安全重构助手',
            excerpt: '在不改变对外行为的前提下拆解巨型函数、消除重复逻辑并提升可读性。',
            content: '请对以下 {{语言}} 模块执行「保持行为不变」的渐进式重构。\n\n重构目标：{{重构目标，如降低圈复杂度/抽离公共函数}}\n约束：\n- 保留所有现有导出接口与错误处理语义；\n- 避免过度抽象；\n- 说明每一步改动的原因及如何回归验证。\n\n代码：\n```\n{{粘贴代码}}\n```'
          }
        ]
      }
    ]
  },
  {
    name: 'AI 绘画与视觉',
    icon: '🎨',
    description: '适配 Midjourney / Flux / ComfyUI / 本站 AI 生图工作台的高质量提示词',
    sort_order: 2,
    categories: [
      {
        name: '摄影与人像大片',
        description: '电影感光影、商业产品摄影与自然街拍人像',
        sort_order: 1,
        prompts: [
          {
            title: '电影感人像特写（通用中英）',
            excerpt: '85mm 浅景深、黄金时刻逆光、自然皮肤纹理与胶片色调。',
            content: 'Cinematic close-up portrait of {{人物特征，如 a young East Asian woman in a linen coat}}, {{场景，如 standing on a rainy Tokyo street at dusk}}, warm golden rim lighting contrasting with cool neon reflections, shot on 85mm f/1.4 lens, shallow depth of field, natural skin texture, subtle film grain, Kodak Portra 400 color grading, sharp focus on eyes, 8k, photorealistic.'
          },
          {
            title: '极简商业产品棚拍',
            excerpt: '大理石/奶油石材台面、柔和定向光与高级折射质感，适合电商主图。',
            content: 'Minimalist commercial studio product photography of {{产品描述，如 a frosted glass perfume bottle with gold cap}}, placed on {{台面材质，如 travertine stone plinth}}, soft directional morning sunlight casting delicate botanical shadows, subtle water droplets, clean {{背景色，如 warm ivory}} backdrop, ultra sharp focus, luxury editorial aesthetic, octane-grade clarity, no text, no watermark.'
          },
          {
            title: '国风新中式氛围大片',
            excerpt: '融合烟雨山水、暖灯与留白构图的现代东方美学摄影。',
            content: 'Poetic modern Chinese aesthetic photography of {{主体，如 a serene pavilion in misty Jiangnan mountains}}, soft morning fog drifting over dark tiled roofs and calm lotus pond, warm lantern glow reflecting on wet stone path, muted celadon and ink-wash color palette, balanced negative space, Hasselblad medium format look, serene and timeless atmosphere, 8k.'
          }
        ]
      },
      {
        name: '插画、3D 与 UI 视觉',
        description: '二次元厚涂、C4D 渲染与品牌视觉探索',
        sort_order: 2,
        prompts: [
          {
            title: '新海诚风治愈系动漫场景',
            excerpt: '通透云海、斜射阳光与细腻色散的高完成度日系动画背景。',
            content: 'Masterpiece anime background illustration inspired by modern Japanese cinema, {{场景描述，如 a hillside train station overlooking the sparkling ocean in summer}}, towering luminous cumulus clouds in deep azure sky, crisp lens flare, breeze moving tall grass and fluttering curtains, rich atmospheric perspective, vibrant yet soothing colors, ultra-detailed studio quality, 16:9.'
          },
          {
            title: 'Blind Box / 潮玩 3D 渲染',
            excerpt: '磨砂粘土与亚克力质感结合的可爱 Q 版角色 3D 图标/盲盒风格。',
            content: 'Cute stylized 3D blind box figurine of {{角色描述，如 a chubby orange tabby cat wearing a retro astronaut helmet}}, smooth matte vinyl and translucent glass materials, soft studio three-point lighting, pastel gradient background, subtle ambient occlusion, centered composition, Blender Cycles / Octane render, ultra crisp, charming and collectible toy aesthetic.'
          },
          {
            title: '万能去畸变负向提示词',
            excerpt: '一键过滤模糊、多余手指、畸形肢体、文字水印等常见生图瑕疵。',
            content: 'lowres, bad anatomy, bad hands, extra fingers, missing fingers, deformed limbs, blurry, out of focus, overexposed, underexposed, watermark, signature, logo, random text, messy background, harsh noise, jpeg artifacts, duplicate body parts, unnatural proportions, ugly.'
          }
        ]
      }
    ]
  },
  {
    name: '写作与自媒体',
    icon: '✍️',
    description: '爆款选题、结构化长文、短视频脚本与品牌文案润色',
    sort_order: 3,
    categories: [
      {
        name: '新媒体与短视频',
        description: '高完播率脚本、吸睛标题与多平台适配改写',
        sort_order: 1,
        prompts: [
          {
            title: '短视频黄金前 3 秒脚本生成器',
            excerpt: '输出反常识开场钩子、分段镜头口播、字幕重点与互动引导。',
            content: '请为主题「{{视频主题}}」创作一条时长约 {{时长，如 60 秒}} 的 {{平台，如 抖音/B站/小红书}} 短视频脚本。\n\n目标受众：{{目标受众}}\n风格基调：{{风格，如 干货犀利/轻松幽默}}\n\n请用表格输出「时间段 | 画面/景别 | 口播文案 | 屏幕花字」，并额外提供：\n1. 3 个黄金前 3 秒留人钩子；\n2. 结尾自然引导点赞/评论/收藏的话术。'
          },
          {
            title: '高点击率标题矩阵（10 组风格）',
            excerpt: '围绕同一选题一次性生成痛点型、数字型、对比型、悬念型等 10 个标题。',
            content: '请围绕主题「{{内容核心}}」（面向 {{目标人群}}），生成 10 个高点击率且不标题党的中文标题：\n- 2 个数字清单型\n- 2 个痛点共鸣型\n- 2 个反常识/误区型\n- 2 个前后对比/结果型\n- 2 个提问悬念型\n最后标出你最推荐的 Top 2 并简述原因。'
          },
          {
            title: '小红书高互动图文笔记改写',
            excerpt: '将枯燥信息拆解为结构清晰、有呼吸感、易收藏的小红书风格笔记。',
            content: '请把以下素材改写成一篇适合小红书发布的种草/干货笔记：\n\n{{原始素材}}\n\n要求：\n1. 标题 ≤20 字，直击核心价值；\n2. 开头 2 行交代适用人群与结论；\n3. 正文用短句与 emoji 分段，突出「踩坑点 / 实用步骤」；\n4. 结尾附 1 句互动提问 + 6 个精准话题标签 #。'
          }
        ]
      },
      {
        name: '文案润色与长文写作',
        description: '去 AI 味改写、逻辑大纲与专业文章精修',
        sort_order: 2,
        prompts: [
          {
            title: '彻底「去 AI 味」自然语言润色',
            excerpt: '剔除「总而言之 / 赋能 / 抓手」等模板腔，恢复真人叙事节奏。',
            content: '请把以下文字重写得更像一个有经验的真人在和同行聊天，彻底去掉 AI 翻译腔和公文套话：\n\n要求：\n- 删除「总而言之、不可否认、值得注意、赋能、闭环」等高频套词；\n- 长短句交错，用具体画面或数字代替空泛形容词；\n- 保留原意与核心事实，不要擅自编造数据。\n\n原文：\n{{待润色文本}}'
          },
          {
            title: '深度长文结构化大纲',
            excerpt: '按「问题背景 → 认知误区 → 核心框架 → 案例 → 行动清单」搭建骨架。',
            content: '我要撰写一篇关于「{{文章主题}}」的深度文章，目标字数约 {{字数}}，读者为 {{读者画像}}。\n\n请设计一份层次清晰的写作大纲：\n- 核心论点（1 句话说清）；\n- 5–6 个递进章节（每节含小标题、核心观点、建议举例或图表）；\n- 最容易写浅的 2 个地方及深化建议。'
          },
          {
            title: '双语对照地道翻译与润色',
            excerpt: '兼顾信达雅，先给直译确保准确，再给母语者惯用表达版本。',
            content: '请将以下文本从 {{源语言}} 翻译为 {{目标语言}}（场景：{{场景，如 产品界面/商务邮件/技术博客}}）。\n\n输出格式：\n1. **地道自然版**（符合母语习惯与语气）；\n2. **直译核对版**（确保无漏译/曲解）；\n3. **关键术语与语气调整说明**（不超过 3 条）。\n\n原文：\n{{待翻译内容}}'
          }
        ]
      }
    ]
  },
  {
    name: '办公提效与职场',
    icon: '📊',
    description: '周报总结、会议纪要、高情商沟通、数据分析与 Excel 公式',
    sort_order: 4,
    categories: [
      {
        name: '汇报沟通与会议',
        description: '把零散事项提炼成结论先行的结构化表达',
        sort_order: 1,
        prompts: [
          {
            title: '高分工作周报（STAR 量化版）',
            excerpt: '将零散流水账提炼为结论先行、突出业务价值与下周计划的专业周报。',
            content: '请把我本周的零散工作记录整理成一份简洁、有量化成果感的工作周报：\n\n{{粘贴本周工作要点}}\n\n输出结构：\n1. **本周核心结论**（1–2 句总结最重要推进）；\n2. **重点成果**（按「动作 + 量化结果/影响」归纳 3–5 条）；\n3. **风险与需协调事项**（明确卡点、影响范围与期望支持）；\n4. **下周计划**（Top 3 优先项 + 目标节点）。'
          },
          {
            title: '杂乱会议记录转可执行纪要',
            excerpt: '自动提取核心决议、待办 Action Items（负责人 + 截止日）与悬而未决项。',
            content: '请整理以下会议记录/转写稿：\n\n{{粘贴会议记录}}\n\n输出格式：\n1. **会议核心决议**（不超过 5 条）；\n2. **待办任务表**（任务内容 | 负责人 | 截止时间 | 验收标准；缺失字段标注「待确认」）；\n3. **遗留争议与下次议题**。'
          },
          {
            title: '高情商职场邮件/沟通回复',
            excerpt: '在拒绝、催进度、道歉或跨部门协作中保持得体坚定且推进效率。',
            content: '请帮我起草一条发给 {{对象身份，如 甲方/直属领导/协作同事}} 的沟通消息。\n\n- 场景：{{场景，如 委婉延期交付/拒绝不合理加需求/礼貌催款}}\n- 核心事实：{{事实背景}}\n- 我的底线/期望结果：{{期望结果}}\n\n请提供「温和协作版」和「专业坚定版」两个版本，直接可发送。'
          }
        ]
      },
      {
        name: '表格公式与数据分析',
        description: 'Excel/WPS 公式、图表方案与经营洞察解读',
        sort_order: 2,
        prompts: [
          {
            title: 'Excel / WPS 复杂公式生成器',
            excerpt: '用自然语言描述需求，立即给出兼容公式、拆解说明与避坑提醒。',
            content: '我在使用 {{Excel/WPS/Google Sheets}} 处理表格，数据结构如下：\n{{列说明，例如 A列日期、B列部门、C列金额}}\n\n我希望实现：{{具体计算需求}}\n\n请输出：\n1. 可直接复制使用的公式（注明是否需要数组/新版函数）；\n2. 每个函数参数的通俗解释；\n3. 遇到空值、文本型数字或 #N/A 时的容错写法。'
          },
          {
            title: '业务数据异常归因分析',
            excerpt: '输入指标变化表，按维度拆解原因并给出可落地的验证行动项。',
            content: '请作为资深商业数据分析师解读以下数据变化：\n\n{{粘贴关键指标或趋势描述}}\n\n请输出：\n1. **核心发现**（不超过 3 点）；\n2. **可能的归因假设**（区分内部动作 / 外部环境 / 数据口径）；\n3. **下一步应交叉验证的 3 个维度**；\n4. **短期可执行建议**。'
          },
          {
            title: 'PPT 页面逻辑与排版建议',
            excerpt: '将一页密密麻麻的文字压缩成适合高管阅读的视觉页面脚本。',
            content: '请帮我把以下内容设计成 1 页适合向 {{汇报对象}} 展示的 PPT：\n\n{{原始内容}}\n\n请输出：\n- **结论式主标题**（一眼看懂这一页说什么）；\n- **推荐版式**（如 左右对比/三栏卡片/漏斗图/时间轴）；\n- **精简后的页内文字**（总字数控制在 120 字以内）；\n- **配图/高亮数据建议**。'
          }
        ]
      }
    ]
  },
  {
    name: '学习与科研',
    icon: '📚',
    description: '费曼拆解、论文精读、外语私教与备考计划定制',
    sort_order: 5,
    categories: [
      {
        name: '深度学习与外语',
        description: '从零吃透复杂概念、打造个性化练习计划',
        sort_order: 1,
        prompts: [
          {
            title: '费曼学习法：3 层通俗拆解概念',
            excerpt: '用高中生能懂的比喻 → 专业准确定义 → 常见误区与小测验吃透任意概念。',
            content: '请用「费曼学习法」帮我彻底理解「{{概念/主题}}」。\n\n我目前的背景：{{当前基础}}\n请按以下 4 步讲解：\n1. **一句大白话 + 生活类比**（完全不用术语）；\n2. **准确的核心机制/公式**（并指出每部分对应类比里的什么）；\n3. **新手最容易踩的 2 个理解误区**；\n4. **给我 2 道自测题**（先别给答案，等我回答后再点评）。'
          },
          {
            title: '沉浸式外语口语纠错陪练',
            excerpt: '围绕真实场景进行多轮对话，每次回复自然接话并给出更地道替换。',
            content: '请你担任我的 {{语言，如 英语/日语}} 一对一陪练老师，场景设定为「{{场景，如 机场值机/技术面试/咖啡馆闲聊}}」。\n\n规则：\n1. 先由你用自然的一句话开启对话；\n2. 每次我回复后，先点评语法/用词问题并给出更地道的表达（简短中文说明），再用目标语言继续剧情；\n3. 难度保持在 {{水平，如 CEFR B1/四六级}}。现在开始吧！'
          },
          {
            title: '30 天零基础技能学习路线图',
            excerpt: '结合每日可用时间制定可验收的周计划、实战练习与推荐资源类型。',
            content: '我想在 {{周期，如 30 天}} 内掌握「{{目标技能}}」，每天可投入约 {{时长，如 1 小时}}，目前基础是 {{基础情况}}。\n\n请制定一份重实战的学习路线：\n- 按周拆分阶段目标与「可交付里程碑」；\n- 给出每天的时间分配建议（看理论 vs 动手练）；\n- 列出 3 个常见放弃卡点及应对策略。'
          }
        ]
      },
      {
        name: '论文阅读与研究辅助',
        description: '高效提取核心贡献、方法论与局限性',
        sort_order: 2,
        prompts: [
          {
            title: '学术论文 5 分钟精读卡片',
            excerpt: '提取研究问题、核心创新、实验结论、局限性与可复现启发。',
            content: '请帮我把以下论文摘要/正文整理成一张结构化精读卡片：\n\n{{粘贴论文内容}}\n\n请包含：\n1. **它解决了什么具体痛点**；\n2. **核心方法与创新点（对比已有方案）**；\n3. **关键实验数据与结论**；\n4. **局限性或未验证的前提假设**；\n5. **对实际工程/后续研究的 2 点启发**。'
          },
          {
            title: '苏格拉底式思辨教练',
            excerpt: '不直接给结论，通过层层追问帮你理清论点漏洞与盲区。',
            content: '我有一个观点/决策想请你用「苏格拉底式提问」帮我检验：\n\n「{{我的观点或方案}}」\n\n请每次只提 1 个最直击要害的问题（关注隐含假设、反例、长期后果或机会成本），等我回答后再继续追问。进行 4–5 轮后为我总结思考盲区与改进建议。'
          },
          {
            title: '长文本信息抽取与对比总结',
            excerpt: '把多段资料合并成清晰对比表格，快速做选型与决策。',
            content: '请阅读以下多份资料，提取核心事实并整理成对比表：\n\n{{粘贴资料}}\n\n要求：\n- 仅依据所给文本回答，未提及字段标注「未说明」；\n- 用表格对比各方案的优缺点、适用场景与潜在风险；\n- 最后用 3 句话给出面向「{{决策目标}}」的建议。'
          }
        ]
      }
    ]
  },
  {
    name: '角色扮演与创意',
    icon: '🎭',
    description: '适配本站 AI 聊天 / 角色卡 / 世界书的设定模板与叙事引擎',
    sort_order: 6,
    categories: [
      {
        name: '角色卡与世界书模板',
        description: '快速打造性格立体、不 OOC、有记忆钩子的角色设定',
        sort_order: 1,
        prompts: [
          {
            title: '立体角色卡设定生成器（含宏变量）',
            excerpt: '生成含核心性格、口癖、背景、边界与多段示例对话的完整角色卡。',
            content: '请为我设计一张高质量、不易 OOC 的 {{题材，如 奇幻冒险/都市悬疑/校园日常}} 角色卡，主角定位：{{角色定位}}。\n\n输出结构：\n- **姓名 / 身份 / 外貌锚点**（3 个视觉特征）；\n- **核心动机与内在矛盾**（防止人物扁平）；\n- **说话风格与口癖**（明确句子长短、常用词与绝不会说的话）；\n- **与 {{user}} 的初始关系与信任梯度**；\n- **2 段开场白与 3 组示范对话**（使用 {{char}} 与 {{user}} 占位符）。'
          },
          {
            title: '世界书（Lorebook）词条批量编写',
            excerpt: '生成带精准触发关键词、精炼低 Token 消耗的背景设定词条。',
            content: '请围绕世界观「{{世界观简介}}」编写 5 条适用于世界书（World Info）的高效设定词条。\n\n要求：\n- 每条包含：**触发关键词（3–5 个中英文词）** + **精炼正文（80–130 字，高信息密度省 Token）** + **建议触发策略（常驻/关键词/延迟）**；\n- 覆盖：核心地理、力量/科技规则、关键势力、货币/禁忌、主线暗线。'
          },
          {
            title: '剧情 RPG 状态栏（HUD）指令模板',
            excerpt: '在回复末尾输出紧凑 `<status>` 状态栏，自动驱动本站 RPG HUD 展示。',
            content: '请在每次剧情推进回复的末尾，附带一个精简的 `<status>` 状态块（不超过 6 行），格式严格如下：\n\n<status>\n时间：第 {{天数}} 天 · 地点名\n生命：100/100\n好感：50\n背包：关键物品（逗号分隔）\n目标：当前主线任务一句话\n</status>\n\n正文要求：注重感官细节与动作描写，不要替 {{user}} 做重大决定，保持叙事节奏自然有张力。'
          }
        ]
      },
      {
        name: '故事共创与脑洞',
        description: '打破写作卡顿、设计冲突反转与灵感风暴',
        sort_order: 2,
        prompts: [
          {
            title: '悬疑/小说情节大纲与反转设计',
            excerpt: '设计三幕冲突曲线、3 层草蛇灰线伏笔以及令人信服的反转。',
            content: '我正在构思一个 {{类型，如 赛博悬疑/治愈奇幻/职场商战}} 故事，核心设定是「{{核心脑洞}}」。\n\n请帮我设计：\n1. 1 句高概念 Logline；\n2. 完整三幕关键转折点（激励事件 / 中点危机 / 灵魂黑夜 / 高潮抉择）；\n3. 2 个「意料之外又在情理之中」的伏笔与回收方式。'
          },
          {
            title: '互动文字冒险（跑团主持人 DM）',
            excerpt: '开启高自由度、带检定规则与明确选项的沉浸式文字冒险。',
            content: '请你担任 {{题材，如 克苏鲁调查/废土求生/仙侠秘境}} 互动冒险的游戏主持人（DM）。\n\n规则：\n1. 每次描写控制在 200–350 字，画面感强、留有悬念；\n2. 涉及高风险行动时，先要求我进行检定（如 1d100 或 1d20）再公布后果；\n3. 每次结尾提供 3 个不同风险偏好的行动选项，并允许我自由输入行动。\n\n我的角色：{{角色简述}}。请给出开场第一幕！'
          },
          {
            title: '创意头脑风暴（6 顶思考帽）',
            excerpt: '从事实、情感、风险、收益、创意、流程 6 个视角全面评估一个点子。',
            content: '我想评估一个新创意/项目：「{{创意描述}}」。\n\n请用「六顶思考帽」逐一分析（每顶帽 2–3 条精炼要点）：\n- 白帽（客观事实与已知缺口）\n- 红帽（直觉与用户情绪）\n- 黑帽（最致命的 3 个风险）\n- 黄帽（最大亮点与增长潜力）\n- 绿帽（3 个反常规的差异化新点子）\n- 蓝帽（最小成本 MVP 验证下一步）。'
          }
        ]
      }
    ]
  }
];

function makeExcerpt(content) {
  return String(content || '')
    .replace(/[#*`>_~\-()![\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

/**
 * 幂等导入精选提示词包
 * @returns {{ sectionsAdded: number, categoriesAdded: number, promptsAdded: number }}
 */
function importCuratedPromptPack(db) {
  let sectionsAdded = 0;
  let categoriesAdded = 0;
  let promptsAdded = 0;

  CURATED_PROMPT_PACK.forEach((secDef, secIdx) => {
    let sec = queryOne(db, 'SELECT id FROM prompt_sections WHERE name = ?', [secDef.name]);
    if (!sec) {
      db.run(
        'INSERT INTO prompt_sections (name, icon, description, sort_order, is_active) VALUES (?, ?, ?, ?, 1)',
        [secDef.name, secDef.icon || '', secDef.description || '', secDef.sort_order || secIdx + 1]
      );
      sec = queryOne(db, 'SELECT id FROM prompt_sections WHERE name = ?', [secDef.name]);
      sectionsAdded++;
    }
    if (!sec) return;

    (secDef.categories || []).forEach((catDef, catIdx) => {
      let cat = queryOne(db, 'SELECT id FROM prompt_categories WHERE section_id = ? AND name = ?', [sec.id, catDef.name]);
      if (!cat) {
        db.run(
          'INSERT INTO prompt_categories (section_id, name, description, sort_order, is_active) VALUES (?, ?, ?, ?, 1)',
          [sec.id, catDef.name, catDef.description || '', catDef.sort_order || catIdx + 1]
        );
        cat = queryOne(db, 'SELECT id FROM prompt_categories WHERE section_id = ? AND name = ?', [sec.id, catDef.name]);
        categoriesAdded++;
      }
      if (!cat) return;

      (catDef.prompts || []).forEach((pDef, pIdx) => {
        const exists = queryOne(db, 'SELECT id FROM prompts WHERE category_id = ? AND title = ?', [cat.id, pDef.title]);
        if (exists) return;
        const excerpt = pDef.excerpt || makeExcerpt(pDef.content);
        db.run(
          'INSERT INTO prompts (category_id, title, content, excerpt, sort_order, is_active) VALUES (?, ?, ?, ?, ?, 1)',
          [cat.id, pDef.title, pDef.content, excerpt, pIdx + 1]
        );
        promptsAdded++;
      });
    });
  });

  if (sectionsAdded || categoriesAdded || promptsAdded) {
    saveDatabase();
    queryCache.deleteByPrefix('ai_prompts');
  }
  return { sectionsAdded, categoriesAdded, promptsAdded };
}

module.exports = {
  CURATED_PROMPT_PACK,
  importCuratedPromptPack
};
