/**
 * 项目管理工具函数
 * 作用：支撑后台"项目管理"功能的公共逻辑，包括：
 *   - 项目定义读取（数据库优先，硬编码兜底）
 *   - 项目数据统计（按表统计记录数）
 *   - 项目关联文件清理（防目录穿越）
 *   - 从 GitHub 部署/更新项目代码（git clone / pull）
 * 安全要点：所有动态拼接的表名必须经过 TABLE_WHITELIST 白名单校验，
 *           所有文件目录操作都做了越界防护。
 */
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');   // 无 Shell 同步执行 git log 查询
const { queryOne, queryAll } = require('../../core/db/database');
const { PROJECT_DEFINITIONS } = require('../../core/infra/constants');
const fsSafe = require('../../core/utils/fs-safe');             // 安全文件删除工具

// 表名白名单：只允许对实际存在的业务表做拼接查询/删除，防止表名注入
const TABLE_WHITELIST = new Set([
  'app_setup', 'users', 'pages', 'articles', 'article_drafts', 'tags', 'content_tags',
  'content_versions', 'media', 'settings', 'permissions', 'user_permissions',
  'permission_applications', 'comments', 'novels', 'novel_chapters', 'media_comments',
  'activity_logs', 'image_categories', 'images', 'image_logs',
  'image_configs', 'image_comments', 'image_favorites', 'image_tags', 'image_tag_relations',
  'image_shares', 'internal_messages', 'user_follows', 'notifications', 'content_likes',
  'community_posts', 'community_post_comments', 'conversations', 'private_messages',
  'user_message_settings', 'projects', 'ai_conversations', 'ai_messages', 'ai_world_book',
  'ai_memories', 'ai_branches', 'ai_chat_providers', 'oauth_providers', 'user_oauth_bindings',
  'ai_roles', 'ai_quota', 'ai_models', 'ai_settings', 'ai_knowledge_docs', 'ai_knowledge_chunks',
  'prompt_sections', 'prompt_categories', 'prompts', 'prompt_comments', 'article_attachments',
  'api_tokens', 'api_access_logs', 'ai_image_providers', 'ai_image_records', 'ai_image_user_keys',
  'spreadsheets', 'spreadsheet_versions', 'spreadsheet_permissions', 'spreadsheet_comments',
  'spreadsheet_charts', 'spreadsheet_cell_edits', 'ai_canvas_projects', 'ai_canvas_members',
  'ai_prompt_favorites', 'user_theme_prefs', 'music_tracks', 'ai_novel_projects',
  'ai_novel_draft_chapters', 'pm_projects', 'pm_members', 'pm_columns', 'pm_milestones',
  'pm_sprints', 'pm_tasks', 'pm_task_assignees', 'pm_task_dependencies', 'pm_task_comments',
  'pm_links', 'pm_automation_rules', 'pm_activities', 'pm_env_vars', 'pm_deployments',
  'pm_runtime_configs', 'pm_module_snapshots', 'pm_project_showcases', 'pm_sys_project_configs'
]);

/**
 * 校验表名是否在白名单内
 * @param {string} t - 表名
 * @returns {boolean} true=合法表名
 */
function isAllowedTable(t) {
  return TABLE_WHITELIST.has(t);
}

/**
 * 获取项目信息（优先从数据库读取，后备使用硬编码定义）
 * @param {Object} db - 数据库实例
 * @param {string} projectId - 项目ID（如 blog/novel/image）
 * @returns {Object|null} 项目信息对象（tables/file_dirs 已解析为数组）
 */
function getProjectInfo(db, projectId) {
  // 尝试从 projects 表读取（数据库中的配置优先，可被后台编辑）
  const project = queryOne(db, 'SELECT * FROM projects WHERE id = ?', [projectId]);
  if (project) {
    return {
      ...project,
      tables: parseJsonArray(project.tables),        // JSON 字符串 → 数组
      file_dirs: parseJsonArray(project.file_dirs)
    };
  }
  // 后备：使用硬编码定义（projects 表尚未初始化时）
  return PROJECT_DEFINITIONS[projectId] || null;
}

/**
 * 获取所有已启用项目定义（优先从数据库读取，后备使用硬编码定义）
 * @param {Object} db - 数据库实例
 * @returns {Object[]} 项目定义数组
 */
function getAllProjectDefinitions(db) {
  let projects = [];
  try {
    // 查询所有启用中的项目，按创建时间升序
    const dbProjects = queryAll(db, 'SELECT * FROM projects WHERE is_active = 1 ORDER BY created_at ASC');
    if (dbProjects.length > 0) {
      projects = dbProjects.map(p => ({
        ...p,
        tables: parseJsonArray(p.tables),
        file_dirs: parseJsonArray(p.file_dirs)
      }));
    }
  } catch (e) { /* 表不存在等异常，回退硬编码定义 */ }

  // 数据库无数据或读取失败时，用内置定义兜底
  if (projects.length === 0) {
    projects = Object.values(PROJECT_DEFINITIONS);
  }

  return projects;
}

/**
 * 安全解析 JSON 数组字段，脏数据不抛异常
 * @param {string} json - 形如 '["a","b"]' 的 JSON 字符串
 * @returns {Array} 解析后的数组；解析失败返回空数组
 */
function parseJsonArray(json) {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

/**
 * 获取项目统计数据
 * @param {Object} db - 数据库实例
 * @param {string[]} tables - 表名列表
 * @returns {{ stats: Object, totalRecords: number }} 各表记录数与总记录数
 * 说明：对每张表执行 COUNT(*)，表名必须通过白名单校验；
 *       单表失败（表不存在）记为 0 不中断整体统计。
 */
function getProjectStats(db, tables) {
  const stats = {};
  let totalRecords = 0;
  tables.forEach(table => {
    try {
      if (!isAllowedTable(table)) {
        throw new Error('非法表名: ' + table);      // 防表名注入
      }
      const count = queryOne(db, `SELECT COUNT(*) as count FROM ${table}`);
      stats[table] = count ? count.count : 0;
      totalRecords += stats[table];
    } catch (e) {
      stats[table] = 0;                             // 单表失败不影响其他表
    }
  });
  return { stats, totalRecords };
}

/**
 * 清理项目关联的文件
 * @param {string[]} fileDirs - 文件目录列表（相对 public 的路径）
 * @returns {Promise<number>} 已删除的文件数量
 * 安全逻辑：
 *   1. 目录解析后必须位于 public 目录内（防 ../ 穿越）；
 *   2. 目录不能等于 public 根目录本身；
 *   3. 只删除普通文件，不递归删除子目录。
 */
async function cleanProjectFiles(fileDirs) {
  let deletedFiles = 0;
  const uploadsDir = require('../../core/infra/app-root').publicDir;   // public 目录绝对路径
  for (const dir of fileDirs) {
    // 防止 file_dirs 越界（如 ../ 或空字符串指向 public 根目录），只允许 public 内且非根目录
    const dirPath = path.resolve(uploadsDir, dir);
    if (dirPath === uploadsDir || !dirPath.startsWith(uploadsDir + path.sep)) continue;
    try {
      const stat = await fs.promises.stat(dirPath).catch(() => null);
      if (!stat || !stat.isDirectory()) continue;   // 目录不存在/非目录则跳过
      const files = await fs.promises.readdir(dirPath);
      for (const file of files) {
        const filePath = path.join(dirPath, file);
        try {
          const fileStat = await fs.promises.lstat(filePath);
          if (fileStat.isFile()) {                  // 只删文件，不碰子目录
            if (await fsSafe.safeUnlink(filePath)) {
              deletedFiles++;
            }
          }
        } catch (e) { /* skip */ }
      }
    } catch (e) { /* skip */ }
  }
  return deletedFiles;
}

/**
 * 验证 GitHub 仓库 URL 是否有效
 * @param {string} url - GitHub 仓库 URL
 * @returns {boolean} 是否有效
 * 支持格式: https://github.com/owner/repo 或 https://github.com/owner/repo.git
 */
function isValidGithubUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(\/)?(\.git)?$/.test(url.trim());
}

/**
 * 从 GitHub URL 中提取 owner/repo
 * @param {string} url - GitHub 仓库 URL
 * @returns {{ owner: string, repo: string }|null} 解析失败返回 null
 */
function parseGithubUrl(url) {
  if (!url) return null;
  const match = url.trim().match(/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  if (!match) return null;
  return { owner: match[1], repo: match[2].replace(/\.git$/, '') };
}

/**
 * 检查项目部署状态
 * @param {string} projectId - 项目ID
 * @returns {{ deployed: boolean, path: string|null, lastCommit: string|null }}
 * 说明：目录存在即视为已部署；尝试读取最近一次 commit 信息，失败不报错。
 */
function getDeployStatus(projectId) {
  const safeId = String(projectId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return { deployed: false, path: null, lastCommit: null };
  const projectDir = path.join(__dirname, '../../../deploy/projects', safeId);

  if (!fs.existsSync(projectDir)) {
    return { deployed: false, path: null, lastCommit: null };
  }

  let lastCommit = null;
  try {
    lastCommit = execFileSync('git', ['log', '--oneline', '-1'], {
      cwd: projectDir,
      timeout: 10000,
      encoding: 'utf-8'
    }).trim();
  } catch (e) {
    // 忽略
  }

  return {
    deployed: true,
    path: `deploy/projects/${safeId}`,
    lastCommit: lastCommit
  };
}

module.exports = {
  getProjectInfo,
  getAllProjectDefinitions,
  getProjectStats,
  cleanProjectFiles,
  isValidGithubUrl,
  parseGithubUrl,
  getDeployStatus,
  TABLE_WHITELIST,
  isAllowedTable
};
