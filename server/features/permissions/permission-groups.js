/**
 * 权限功能组与时长工具模块（前后端共享口径）
 * 能力：
 *   - DURATION_PRESETS / MIN_DURATION_HOURS / MAX_DURATION_HOURS：高危/临时权限申请与审批时长预设
 *   - PERMISSION_BUNDLES：15 组推荐功能权限组（含关联说明与缺少权限提醒文案）
 *   - getBundleByKey / getBundlesForPerm / analyzeMissingBundlePerms：单选缺失提醒与一键补齐分析
 *   - parseDurationHours / formatDurationHours / computeExpiresAtUtc / formatUtcToLocal：时长解析、格式化与 UTC 计算
 */

const { isSuperAdminOnlyPerm } = require('../../core/security/auth');

const MIN_DURATION_HOURS = 1;
const MAX_DURATION_HOURS = 8760; // 365 天

const DURATION_PRESETS = [
  { hours: 2, label: '2 小时', short: '2h' },
  { hours: 24, label: '1 天', short: '1天' },
  { hours: 72, label: '3 天', short: '3天' },
  { hours: 168, label: '7 天', short: '7天' },
  { hours: 336, label: '14 天', short: '14天' },
  { hours: 720, label: '30 天', short: '30天' },
  { hours: 2160, label: '90 天', short: '90天' }
];

const PERMISSION_BUNDLES = [
  // ---- 前台功能组 ----
  {
    key: 'novel_reader',
    name: '小说阅读套件',
    category: 'basic',
    icon: 'fa-book-open',
    description: '完整浏览小说列表、阅读小说详情与章节正文内容。',
    warningTip: '单独申请时可能无法打开小说详情页或看到列表却无法阅读章节，推荐整组一起申请。',
    perms: ['novels.access', 'novels.detail.access']
  },
  {
    key: 'image_viewer',
    name: '图片浏览套件',
    category: 'basic',
    icon: 'fa-images',
    description: '访问图片分享模块、分类检索、社区图片预览并查看原图与评论。',
    warningTip: '仅拥有列表或详情单项时无法正常完成图片浏览流程，推荐整组一起申请。',
    perms: ['image-share.access', 'images.detail.access']
  },
  {
    key: 'image_creator',
    name: '图片分享创作组',
    category: 'image',
    icon: 'fa-cloud-upload-alt',
    description: '浏览、查看详情、上传图片、管理本人图片并生成外部分享链接。',
    warningTip: '缺少访问或详情权限可能导致上传后无法预览与分享，推荐整组一起申请。',
    perms: [
      'image-share.access',
      'images.detail.access',
      'image-share.upload',
      'image-share.edit.own',
      'image-share.delete.own',
      'image-share.share'
    ]
  },
  {
    key: 'community_full',
    name: '社区互动套件',
    category: 'basic',
    icon: 'fa-comments',
    description: '完整体验社区动态浏览、动态详情互动与发布文字/图片动态。',
    warningTip: '只申请单项可能无法进入动态详情或发帖后无法查看自己发布的内容，推荐整组一起申请。',
    perms: ['community.access', 'community.detail.access', 'community.posts.create']
  },
  {
    key: 'ai_suite_user',
    name: 'AI 创作体验套件',
    category: 'basic',
    icon: 'fa-robot',
    description: '同时使用 AI 提示词库、AI 生图工作台/画布与 AI 对话角色卡功能。',
    warningTip: 'AI 提示词、生图与聊天联动体验更佳，单独申请时部分跳转或参考流程会受限。',
    perms: ['prompts.view', 'imagegen.use', 'aichat.use']
  },

  // ---- 内容创作与编辑组 ----
  {
    key: 'article_author',
    name: '文章创作组',
    category: 'content',
    icon: 'fa-pen-nib',
    description: '在后台查看、创建、编辑并删除本人创作的文章。',
    warningTip: '缺少查看或编辑/删除权限会导致新建文章后无法完整维护本人稿件，推荐整组一起申请。',
    perms: ['articles.view', 'articles.create', 'articles.edit.own', 'articles.delete.own']
  },
  {
    key: 'article_editor',
    name: '文章编辑审核组',
    category: 'content',
    icon: 'fa-newspaper',
    description: '负责文章发布上线、分类维护、评论审核及全部文章编辑。',
    warningTip: '缺少配套查看、分类或发布权限时无法完成完整的文章审校上线流程，推荐整组一起申请。',
    perms: ['articles.view', 'articles.edit.all', 'articles.publish', 'articles.category', 'articles.comment.moderate']
  },
  {
    key: 'novel_author',
    name: '小说创作组',
    category: 'content',
    icon: 'fa-feather-alt',
    description: '查看并创作本人小说、维护章节内容（需前台同步阅读可配合小说阅读套件）。',
    warningTip: '缺少章节或编辑权限将无法正常连载更新小说内容，推荐整组一起申请。',
    perms: ['novels.view', 'novels.create', 'novels.edit.own', 'novels.delete.own', 'novels.chapters.manage']
  },
  {
    key: 'novel_editor',
    name: '小说编辑审核组',
    category: 'content',
    icon: 'fa-book',
    description: '审校全站小说并维护章节（含高危章节管理权限，需填写申请时长）。',
    warningTip: '缺少查看或全部编辑权限时难以完成小说审核与章节修正，推荐整组一起申请。',
    perms: ['novels.view', 'novels.edit.all', 'novels.chapters.manage']
  },

  // ---- 社区 / 图片 / AI 治理组 ----
  {
    key: 'community_moderator',
    name: '社区内容审核组',
    category: 'community',
    icon: 'fa-shield-alt',
    description: '管理文章评论、社区通知与站内信沟通。',
    warningTip: '评论治理与通知/站内信触达通常配合使用，单独申请可能无法完整闭环处理违规内容。',
    perms: ['comments.manage', 'community.notifications.manage', 'messages.manage']
  },
  {
    key: 'image_moderator',
    name: '图片内容审核组',
    category: 'image',
    icon: 'fa-photo-video',
    description: '审核待审图片、维护图片分类、管理图片评论并编辑/清理违规图片。',
    warningTip: '缺少审核或编辑/评论管理权限时无法完整处理图片审核工单，推荐整组一起申请。',
    perms: ['image-share.access', 'images.detail.access', 'image-share.review', 'image-share.edit.all', 'image-share.categories.manage', 'image-share.comments.manage']
  },
  {
    key: 'ai_operator',
    name: 'AI 运维配置组',
    category: 'ai',
    icon: 'fa-microchip',
    description: '管理 AI 提示词、AI 生图服务配置与 AI 聊天模型配额。',
    warningTip: '提示词与生图/聊天后台通常协同配置，推荐整组按需申请临时时长。',
    perms: ['prompts.manage', 'imagegen.manage', 'aichat.manage']
  },
  {
    key: 'projects_collab',
    name: '项目协作使用组',
    category: 'basic',
    icon: 'fa-project-diagram',
    description: '访问前台项目管理工作台、创建项目并邀请成员协作。',
    warningTip: '仅申请访问权限无法新建项目，推荐整组一起申请。',
    perms: ['projects.access', 'projects.create']
  },
  {
    key: 'projects_devops',
    name: '协作项目全局治理组',
    category: 'system',
    icon: 'fa-rocket',
    description: '管理全站协作项目、成员与分享配置；服务器构建部署与运行时托管仅限超级管理员。',
    warningTip: '此组包含全站协作项目管理高危权限，请按需申请临时时长；项目部署运维不支持申请。',
    perms: ['projects.access', 'projects.manage']
  },

  // ---- 系统管理组 ----
  {
    key: 'user_operator',
    name: '用户运营管理组',
    category: 'system',
    icon: 'fa-users-cog',
    description: '查看用户列表、编辑资料及启停审核用户账号（含高危权限，需填写时长）。',
    warningTip: '缺少查看权限将无法进入用户列表执行编辑或启停操作，推荐整组一起申请。',
    perms: ['users.view', 'users.edit', 'users.disable']
  },
  {
    key: 'perm_operator',
    name: '权限协作管理组',
    category: 'system',
    icon: 'fa-user-lock',
    description: '查看权限矩阵并审批下级权限申请（含基础协作权限）。',
    warningTip: '审批申请时常需查看权限矩阵对照，缺少查看权限会影响核验效率，推荐一起申请。',
    perms: ['permissions.view', 'permissions.approve']
  },
  {
    key: 'site_ops',
    name: '站点运营巡检组',
    category: 'system',
    icon: 'fa-chart-line',
    description: '查看站点统计数据并巡检管理全站分享链接。',
    warningTip: '站点统计与分享巡检通常搭配用于日常运营监控，推荐一起申请。',
    perms: ['site_stats.view', 'shares.manage']
  }
];

const BUNDLE_MAP = new Map(PERMISSION_BUNDLES.map(b => [b.key, b]));

function getBundleByKey(bundleKey) {
  if (!bundleKey) return null;
  return BUNDLE_MAP.get(String(bundleKey).trim()) || null;
}

function getBundlesForPerm(permKey) {
  if (!permKey || isSuperAdminOnlyPerm(permKey)) return [];
  const key = String(permKey).trim();
  return PERMISSION_BUNDLES.filter(b => b.perms.includes(key));
}

/**
 * 分析当前已选权限是否在某个功能组内存在缺失的同组权限（未拥有且未待审核且未选中）
 * @param {string[]} selectedKeys 当前选择申请的权限键数组
 * @param {string[]|Set<string>} ownedKeys 已拥有（有效未过期）权限键集合
 * @param {string[]|Set<string>} pendingKeys 已有待审核申请的权限键集合
 * @returns {Array<{key, name, category, icon, description, warningTip, perms, missingPerms, selectedInBundle}>}
 */
function analyzeMissingBundlePerms(selectedKeys, ownedKeys, pendingKeys) {
  const selected = new Set((selectedKeys || []).map(k => String(k).trim()).filter(Boolean));
  const owned = ownedKeys instanceof Set ? ownedKeys : new Set(ownedKeys || []);
  const pending = pendingKeys instanceof Set ? pendingKeys : new Set(pendingKeys || []);
  if (selected.size === 0) return [];

  const recommendations = [];
  for (const bundle of PERMISSION_BUNDLES) {
    const selectedInBundle = bundle.perms.filter(pk => selected.has(pk));
    if (selectedInBundle.length === 0) continue;
    const missingPerms = bundle.perms.filter(pk => !isSuperAdminOnlyPerm(pk) && !selected.has(pk) && !owned.has(pk) && !pending.has(pk));
    if (missingPerms.length === 0) continue;
    recommendations.push({
      key: bundle.key,
      name: bundle.name,
      category: bundle.category,
      icon: bundle.icon,
      description: bundle.description,
      warningTip: bundle.warningTip,
      perms: bundle.perms.slice(),
      selectedInBundle,
      missingPerms
    });
  }

  // 优先展示已选占比高、缺失项少的组
  recommendations.sort((a, b) => {
    const ratioA = a.selectedInBundle.length / a.perms.length;
    const ratioB = b.selectedInBundle.length / b.perms.length;
    if (ratioB !== ratioA) return ratioB - ratioA;
    return a.missingPerms.length - b.missingPerms.length;
  });

  return recommendations;
}

/**
 * 解析并校验申请/授予时长（小时）
 * @param {*} raw 原始值（数字或数字字符串；空/null/undefined 表示未填或永久）
 * @param {{required?: boolean, allowPermanent?: boolean}} opts
 * @returns {{ok: boolean, hours: number|null, error?: string}}
 */
function parseDurationHours(raw, opts) {
  const options = opts || {};
  const required = Boolean(options.required);
  const allowPermanent = options.allowPermanent !== false;

  if (raw === undefined || raw === null || String(raw).trim() === '' || String(raw).trim() === 'permanent') {
    if (required || !allowPermanent) {
      return { ok: false, hours: null, error: '请填写有效的申请时长（1小时至365天）' };
    }
    return { ok: true, hours: null };
  }

  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    return { ok: false, hours: null, error: '时长必须为正整数小时数' };
  }
  const n = parseInt(str, 10);
  if (!Number.isFinite(n) || n < MIN_DURATION_HOURS || n > MAX_DURATION_HOURS) {
    return {
      ok: false,
      hours: null,
      error: `时长须在 ${MIN_DURATION_HOURS} 小时至 ${MAX_DURATION_HOURS} 小时（365 天）之间`
    };
  }
  return { ok: true, hours: n };
}

/**
 * 将小时数格式化为易读中文标签
 * @param {number|null|undefined} hours
 * @returns {string}
 */
function formatDurationHours(hours) {
  if (hours === null || hours === undefined || hours === '') return '永久有效';
  const n = Number(hours);
  if (!Number.isFinite(n) || n <= 0) return '永久有效';
  if (n % 24 === 0) {
    const days = n / 24;
    return `${days} 天`;
  }
  if (n > 24) {
    const days = Math.floor(n / 24);
    const rem = n % 24;
    return `${days} 天 ${rem} 小时`;
  }
  return `${n} 小时`;
}

/**
 * 根据小时数计算 SQLite UTC 时间字符串（'YYYY-MM-DD HH:MM:SS'）
 * @param {number|null|undefined} hours null/undefined 返回 null（永久）
 * @param {Date} [baseDate] 基准时间，默认当前时间
 * @returns {string|null}
 */
function computeExpiresAtUtc(hours, baseDate) {
  if (hours === null || hours === undefined || hours === '') return null;
  const n = Number(hours);
  if (!Number.isFinite(n) || n <= 0) return null;
  const base = baseDate instanceof Date ? baseDate.getTime() : Date.now();
  const target = new Date(base + n * 60 * 60 * 1000);
  const pad = v => String(v).padStart(2, '0');
  return `${target.getUTCFullYear()}-${pad(target.getUTCMonth() + 1)}-${pad(target.getUTCDate())} ${pad(target.getUTCHours())}:${pad(target.getUTCMinutes())}:${pad(target.getUTCSeconds())}`;
}

/**
 * 将 SQLite UTC DATETIME 字符串转为本地显示（YYYY-MM-DD HH:mm）
 * @param {string|null|undefined} utcStr
 * @returns {string}
 */
function formatUtcToLocal(utcStr) {
  if (!utcStr) return '';
  const normalized = String(utcStr).trim().replace(' ', 'T');
  const iso = /[zZ]|[+-]\d{2}:\d{2}$/.test(normalized) ? normalized : `${normalized}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(utcStr);
  const pad = v => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

module.exports = {
  MIN_DURATION_HOURS,
  MAX_DURATION_HOURS,
  DURATION_PRESETS,
  PERMISSION_BUNDLES,
  getBundleByKey,
  getBundlesForPerm,
  analyzeMissingBundlePerms,
  parseDurationHours,
  formatDurationHours,
  computeExpiresAtUtc,
  formatUtcToLocal
};
