/**
 * 数据库全链路去重核心服务
 * 职责：
 *   1. 为全站业务表定义可维护、带外键安全重绑定的去重规则（DEDUP_RULES）；
 *   2. 只读扫描重复数据并返回分组统计与脱敏预览样本（scanDuplicates）；
 *   3. 在单事务中安全执行外键重绑定与冗余记录清理（executeDeduplication）；
 *   4. 清理完成后尝试补建唯一索引，从数据库底层防止同类重复再次产生（ensureDedupUniqueIndexes）。
 * 说明：兼容 better-sqlite3 原生驱动与 sql.js（WASM）双引擎；禁止任何 ALTER TABLE。
 */

const { queryAll, queryOne, isUsingNativeSql, saveDatabase } = require('../../core/db/database');

// 与 db-indexes.js 保持一致的防重唯一索引清单（去重完成后可安全补建）
const DEDUP_UNIQUE_INDEXES = [
  {
    name: 'idx_user_permissions_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_user_permissions_unique ON user_permissions(user_id, perm_key)'
  },
  {
    name: 'idx_user_follows_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_user_follows_unique ON user_follows(follower_id, following_id)'
  },
  {
    name: 'idx_content_likes_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_content_likes_unique ON content_likes(user_id, target_type, target_id)'
  },
  {
    name: 'idx_image_favorites_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_image_favorites_unique ON image_favorites(user_id, image_id)'
  },
  {
    name: 'idx_content_tags_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_content_tags_unique ON content_tags(target_type, target_id, tag_id)'
  },
  {
    name: 'idx_image_tag_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_image_tag_unique ON image_tag_relations(image_id, tag_id)'
  },
  {
    name: 'idx_user_oauth_bindings_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_user_oauth_bindings_unique ON user_oauth_bindings(provider, open_id)'
  },
  {
    name: 'idx_ss_perm_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_ss_perm_unique ON spreadsheet_user_permissions(spreadsheet_id, user_id, perm_type)'
  },
  {
    name: 'idx_settings_key_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_settings_key_unique ON settings(setting_key)'
  },
  {
    name: 'idx_ai_settings_key_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_settings_key_unique ON ai_settings(setting_key)'
  },
  {
    name: 'idx_image_configs_key_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_image_configs_key_unique ON image_configs(config_key)'
  },
  {
    name: 'idx_article_drafts_user_article_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_article_drafts_user_article_unique ON article_drafts(user_id, article_id) WHERE article_id IS NOT NULL'
  },
  {
    name: 'idx_conversations_pair_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_pair_unique ON conversations((CASE WHEN user1_id < user2_id THEN user1_id ELSE user2_id END), (CASE WHEN user1_id < user2_id THEN user2_id ELSE user1_id END))'
  },
  {
    name: 'idx_music_tracks_src_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_music_tracks_src_unique ON music_tracks(src)'
  },
  {
    name: 'idx_image_categories_name_unique',
    sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_image_categories_name_unique ON image_categories(LOWER(TRIM(name)))'
  }
];

function tableExists(db, tableName) {
  const row = queryOne(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [tableName]);
  return Boolean(row);
}

function buildPlaceholders(arr) {
  return arr.map(() => '?').join(',');
}

function buildSampleLabel(groupCols, groupRow) {
  return groupCols
    .map(col => `${col.alias}=${String(groupRow[col.alias] ?? '').slice(0, 40)}`)
    .join(', ');
}

// 规则清单：支持关联/配置表与业务内容表，每条均声明分组键、保留排序与关联表迁移逻辑
const DEDUP_RULES = [
  {
    id: 'user_permissions',
    table: 'user_permissions',
    label: '用户权限关联',
    group: 'relation',
    description: '同一用户被重复授予的相同 perm_key 权限记录',
    uniqueDesc: '(user_id, perm_key)',
    defaultKeep: 'newest',
    groupCols: [
      { expr: 'user_id', alias: 'k_user_id' },
      { expr: 'perm_key', alias: 'k_perm_key' }
    ],
    orderNewest: '(CASE WHEN expires_at IS NULL THEN 1 ELSE 0 END) DESC, expires_at DESC, id DESC',
    orderOldest: '(CASE WHEN expires_at IS NULL THEN 1 ELSE 0 END) DESC, id ASC'
  },
  {
    id: 'user_follows',
    table: 'user_follows',
    label: '用户关注关系',
    group: 'relation',
    description: '重复的关注记录',
    uniqueDesc: '(follower_id, following_id)',
    defaultKeep: 'oldest',
    groupCols: [
      { expr: 'follower_id', alias: 'k_follower_id' },
      { expr: 'following_id', alias: 'k_following_id' }
    ],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC'
  },
  {
    id: 'content_likes',
    table: 'content_likes',
    label: '内容点赞记录',
    group: 'relation',
    description: '同一用户对同一目标重复产生的点赞记录',
    uniqueDesc: '(user_id, target_type, target_id)',
    defaultKeep: 'oldest',
    groupCols: [
      { expr: 'user_id', alias: 'k_user_id' },
      { expr: 'target_type', alias: 'k_target_type' },
      { expr: 'target_id', alias: 'k_target_id' }
    ],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC'
  },
  {
    id: 'image_favorites',
    table: 'image_favorites',
    label: '图片收藏记录',
    group: 'relation',
    description: '同一用户重复收藏同一图片',
    uniqueDesc: '(user_id, image_id)',
    defaultKeep: 'oldest',
    groupCols: [
      { expr: 'user_id', alias: 'k_user_id' },
      { expr: 'image_id', alias: 'k_image_id' }
    ],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC'
  },
  {
    id: 'content_tags',
    table: 'content_tags',
    label: '内容标签关联',
    group: 'relation',
    description: '同一内容重复绑定的相同标签',
    uniqueDesc: '(target_type, target_id, tag_id)',
    defaultKeep: 'oldest',
    groupCols: [
      { expr: 'target_type', alias: 'k_target_type' },
      { expr: 'target_id', alias: 'k_target_id' },
      { expr: 'tag_id', alias: 'k_tag_id' }
    ],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC'
  },
  {
    id: 'image_tag_relations',
    table: 'image_tag_relations',
    label: '图片标签关联',
    group: 'relation',
    description: '同一图片重复绑定的相同图片标签',
    uniqueDesc: '(image_id, tag_id)',
    defaultKeep: 'oldest',
    groupCols: [
      { expr: 'image_id', alias: 'k_image_id' },
      { expr: 'tag_id', alias: 'k_tag_id' }
    ],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC'
  },
  {
    id: 'user_oauth_bindings',
    table: 'user_oauth_bindings',
    label: '第三方登录绑定',
    group: 'relation',
    description: '同一第三方平台与 open_id 重复绑定记录',
    uniqueDesc: '(provider, open_id)',
    defaultKeep: 'newest',
    groupCols: [
      { expr: 'provider', alias: 'k_provider' },
      { expr: 'open_id', alias: 'k_open_id' }
    ],
    orderNewest: 'updated_at DESC, id DESC',
    orderOldest: 'id ASC'
  },
  {
    id: 'spreadsheet_user_permissions',
    table: 'spreadsheet_user_permissions',
    label: '在线表格文档权限',
    group: 'relation',
    description: '同一表格向同一用户重复授予的相同权限类型',
    uniqueDesc: '(spreadsheet_id, user_id, perm_type)',
    defaultKeep: 'newest',
    groupCols: [
      { expr: 'spreadsheet_id', alias: 'k_spreadsheet_id' },
      { expr: 'user_id', alias: 'k_user_id' },
      { expr: 'perm_type', alias: 'k_perm_type' }
    ],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC'
  },
  {
    id: 'settings',
    table: 'settings',
    label: '站点配置项',
    group: 'relation',
    description: '重复的 setting_key 站点设置',
    uniqueDesc: 'setting_key',
    defaultKeep: 'newest',
    groupCols: [{ expr: 'setting_key', alias: 'k_setting_key' }],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC'
  },
  {
    id: 'ai_settings',
    table: 'ai_settings',
    label: 'AI 系统配置项',
    group: 'relation',
    description: '重复的 setting_key AI 配置',
    uniqueDesc: 'setting_key',
    defaultKeep: 'newest',
    groupCols: [{ expr: 'setting_key', alias: 'k_setting_key' }],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC'
  },
  {
    id: 'image_configs',
    table: 'image_configs',
    label: '图片分享配置项',
    group: 'relation',
    description: '重复的 config_key 图片配置',
    uniqueDesc: 'config_key',
    defaultKeep: 'newest',
    groupCols: [{ expr: 'config_key', alias: 'k_config_key' }],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC'
  },
  {
    id: 'article_drafts',
    table: 'article_drafts',
    label: '文章自动草稿',
    group: 'relation',
    description: '同一用户对同一篇文章的多份冗余草稿（仅清理 article_id 非空记录，保留最新）',
    uniqueDesc: '(user_id, article_id) [article_id 非空]',
    defaultKeep: 'newest',
    whereClause: 'article_id IS NOT NULL',
    groupCols: [
      { expr: 'user_id', alias: 'k_user_id' },
      { expr: 'article_id', alias: 'k_article_id' }
    ],
    orderNewest: 'saved_at DESC, id DESC',
    orderOldest: 'saved_at ASC, id ASC'
  },
  {
    id: 'conversations',
    table: 'conversations',
    label: '私信会话（合并双向重复）',
    group: 'relation',
    description: 'A→B 与 B→A 重复创建的双向私信会话；先迁移全部聊天记录再合并删除',
    uniqueDesc: '无序对 (min(user1_id, user2_id), max(user1_id, user2_id))',
    defaultKeep: 'oldest',
    groupCols: [
      { expr: 'CASE WHEN user1_id < user2_id THEN user1_id ELSE user2_id END', alias: 'k_u1' },
      { expr: 'CASE WHEN user1_id < user2_id THEN user2_id ELSE user1_id END', alias: 'k_u2' }
    ],
    orderNewest: 'last_message_at DESC, id DESC',
    orderOldest: 'id ASC',
    rebind: (db, keepRow, removeRows) => {
      if (!tableExists(db, 'private_messages')) return 0;
      const removeIds = removeRows.map(r => r.id);
      const ph = buildPlaceholders(removeIds);
      const msgCount = queryOne(db, `SELECT COUNT(*) AS c FROM private_messages WHERE conversation_id IN (${ph})`, removeIds)?.c || 0;
      if (msgCount > 0) {
        db.run(`UPDATE private_messages SET conversation_id = ? WHERE conversation_id IN (${ph})`, [keepRow.id, ...removeIds]);
      }
      // 同步保留主会话的最新消息时间并规范化 user1_id <= user2_id 顺序
      const maxLast = queryOne(db,
        `SELECT MAX(last_message_at) AS max_at FROM conversations WHERE id IN (${buildPlaceholders([keepRow.id, ...removeIds])})`,
        [keepRow.id, ...removeIds]
      )?.max_at || keepRow.last_message_at;
      const minU = Math.min(Number(keepRow.user1_id), Number(keepRow.user2_id));
      const maxU = Math.max(Number(keepRow.user1_id), Number(keepRow.user2_id));
      db.run('UPDATE conversations SET user1_id = ?, user2_id = ?, last_message_at = ? WHERE id = ?',
        [minU, maxU, maxLast, keepRow.id]);
      return msgCount;
    }
  },
  {
    id: 'image_categories',
    table: 'image_categories',
    label: '图片分享分类',
    group: 'content',
    description: '同名重复的图片分类；自动将分类下图片重绑定到保留分类',
    uniqueDesc: 'LOWER(TRIM(name))',
    defaultKeep: 'oldest',
    groupCols: [{ expr: 'LOWER(TRIM(name))', alias: 'k_name' }],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC',
    rebind: (db, keepRow, removeRows) => {
      if (!tableExists(db, 'images')) return 0;
      const removeIds = removeRows.map(r => r.id);
      const ph = buildPlaceholders(removeIds);
      const cnt = queryOne(db, `SELECT COUNT(*) AS c FROM images WHERE cate_id IN (${ph})`, removeIds)?.c || 0;
      if (cnt > 0) {
        db.run(`UPDATE images SET cate_id = ? WHERE cate_id IN (${ph})`, [keepRow.id, ...removeIds]);
      }
      return cnt;
    }
  },
  {
    id: 'media',
    table: 'media',
    label: '媒体库文件记录',
    group: 'content',
    description: '指向同一物理路径 file_path 的重复媒体记录；合并媒体评论外键',
    uniqueDesc: 'TRIM(file_path)',
    defaultKeep: 'newest',
    groupCols: [{ expr: 'TRIM(file_path)', alias: 'k_file_path' }],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC',
    rebind: (db, keepRow, removeRows) => {
      if (!tableExists(db, 'media_comments')) return 0;
      const removeIds = removeRows.map(r => r.id);
      const ph = buildPlaceholders(removeIds);
      const cnt = queryOne(db, `SELECT COUNT(*) AS c FROM media_comments WHERE media_id IN (${ph})`, removeIds)?.c || 0;
      if (cnt > 0) {
        db.run(`UPDATE media_comments SET media_id = ? WHERE media_id IN (${ph})`, [keepRow.id, ...removeIds]);
      }
      return cnt;
    }
  },
  {
    id: 'music_tracks',
    table: 'music_tracks',
    label: '背景音乐曲目',
    group: 'content',
    description: '音频源 src 完全相同的重复曲目',
    uniqueDesc: 'TRIM(src)',
    defaultKeep: 'newest',
    groupCols: [{ expr: 'TRIM(src)', alias: 'k_src' }],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC'
  },
  {
    id: 'community_posts',
    table: 'community_posts',
    label: '社区重复动态',
    group: 'content',
    description: '同一用户发布的文本与配图完全相同的重复动态；自动迁移评论与点赞',
    uniqueDesc: '(user_id, TRIM(content), COALESCE(images, \'[]\'))',
    defaultKeep: 'oldest',
    whereClause: "status != 'deleted'",
    groupCols: [
      { expr: 'user_id', alias: 'k_user_id' },
      { expr: 'TRIM(content)', alias: 'k_content' },
      { expr: "COALESCE(images, '[]')", alias: 'k_images' }
    ],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC',
    rebind: (db, keepRow, removeRows) => {
      const removeIds = removeRows.map(r => r.id);
      const ph = buildPlaceholders(removeIds);
      let migrated = 0;

      if (tableExists(db, 'community_post_comments')) {
        const cCnt = queryOne(db, `SELECT COUNT(*) AS c FROM community_post_comments WHERE post_id IN (${ph})`, removeIds)?.c || 0;
        if (cCnt > 0) {
          db.run(`UPDATE community_post_comments SET post_id = ? WHERE post_id IN (${ph})`, [keepRow.id, ...removeIds]);
          migrated += cCnt;
        }
      }

      if (tableExists(db, 'content_likes')) {
        const lCnt = queryOne(db,
          `SELECT COUNT(*) AS c FROM content_likes WHERE target_type = 'community_post' AND target_id IN (${ph})`,
          removeIds
        )?.c || 0;
        if (lCnt > 0) {
          // INSERT OR IGNORE 合并点赞，再删旧冗余点赞，避免违反 UNIQUE(user_id, target_type, target_id)
          db.run(
            `INSERT OR IGNORE INTO content_likes (user_id, target_type, target_id, like_type, created_at)
             SELECT user_id, 'community_post', ?, like_type, created_at
             FROM content_likes
             WHERE target_type = 'community_post' AND target_id IN (${ph})`,
            [keepRow.id, ...removeIds]
          );
          db.run(`DELETE FROM content_likes WHERE target_type = 'community_post' AND target_id IN (${ph})`, removeIds);
          migrated += lCnt;
        }
      }

      // 重算保留动态的点赞与评论计数
      const likeCount = tableExists(db, 'content_likes')
        ? (queryOne(db, "SELECT COUNT(*) AS c FROM content_likes WHERE target_type = 'community_post' AND target_id = ?", [keepRow.id])?.c || 0)
        : 0;
      const commentCount = tableExists(db, 'community_post_comments')
        ? (queryOne(db, "SELECT COUNT(*) AS c FROM community_post_comments WHERE post_id = ? AND status = 'approved'", [keepRow.id])?.c || 0)
        : 0;
      db.run('UPDATE community_posts SET like_count = ?, comment_count = ? WHERE id = ?', [likeCount, commentCount, keepRow.id]);

      return migrated;
    }
  },
  {
    id: 'notifications',
    table: 'notifications',
    label: '重复站内通知',
    group: 'content',
    description: '同一接收人、类型、来源、对象与内容完全一致的重复通知',
    uniqueDesc: '(user_id, type, from_user_id, target_type, target_id, title, content)',
    defaultKeep: 'newest',
    groupCols: [
      { expr: 'user_id', alias: 'k_user_id' },
      { expr: 'type', alias: 'k_type' },
      { expr: 'COALESCE(from_user_id, 0)', alias: 'k_from' },
      { expr: "COALESCE(target_type, '')", alias: 'k_ttype' },
      { expr: "COALESCE(target_id, '')", alias: 'k_tid' },
      { expr: 'title', alias: 'k_title' },
      { expr: "COALESCE(content, '')", alias: 'k_content' }
    ],
    orderNewest: 'is_read DESC, id DESC',
    orderOldest: 'is_read DESC, id ASC'
  },
  {
    id: 'prompts',
    table: 'prompts',
    label: 'AI 提示词条目',
    group: 'content',
    description: '同一分类下标题与内容完全一致的重复提示词；自动合并评论外键',
    uniqueDesc: '(category_id, TRIM(title), TRIM(content))',
    defaultKeep: 'oldest',
    groupCols: [
      { expr: 'category_id', alias: 'k_cat' },
      { expr: 'TRIM(title)', alias: 'k_title' },
      { expr: 'TRIM(content)', alias: 'k_content' }
    ],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC',
    rebind: (db, keepRow, removeRows) => {
      if (!tableExists(db, 'prompt_comments')) return 0;
      const removeIds = removeRows.map(r => r.id);
      const ph = buildPlaceholders(removeIds);
      const cnt = queryOne(db, `SELECT COUNT(*) AS c FROM prompt_comments WHERE prompt_id IN (${ph})`, removeIds)?.c || 0;
      if (cnt > 0) {
        db.run(`UPDATE prompt_comments SET prompt_id = ? WHERE prompt_id IN (${ph})`, [keepRow.id, ...removeIds]);
      }
      return cnt;
    }
  },
  {
    id: 'ai_roles',
    table: 'ai_roles',
    label: 'AI 角色卡预设',
    group: 'content',
    description: '同属一作者或同为官方的同名角色卡；自动迁移会话关联与屏蔽记录',
    uniqueDesc: '(COALESCE(user_id, 0), is_official, LOWER(TRIM(name)))',
    defaultKeep: 'oldest',
    groupCols: [
      { expr: 'COALESCE(user_id, 0)', alias: 'k_user_id' },
      { expr: 'is_official', alias: 'k_official' },
      { expr: 'LOWER(TRIM(name))', alias: 'k_name' }
    ],
    orderNewest: 'id DESC',
    orderOldest: 'id ASC',
    rebind: (db, keepRow, removeRows) => {
      const removeIds = removeRows.map(r => r.id);
      const ph = buildPlaceholders(removeIds);
      let migrated = 0;

      if (tableExists(db, 'ai_conversations')) {
        const cnt = queryOne(db, `SELECT COUNT(*) AS c FROM ai_conversations WHERE role_id IN (${ph})`, removeIds)?.c || 0;
        if (cnt > 0) {
          db.run(`UPDATE ai_conversations SET role_id = ? WHERE role_id IN (${ph})`, [keepRow.id, ...removeIds]);
          migrated += cnt;
        }
      }

      if (tableExists(db, 'ai_role_blocks')) {
        db.run(
          `INSERT OR IGNORE INTO ai_role_blocks (role_id, reason, blocked_by, blocked_at)
           SELECT ?, reason, blocked_by, blocked_at FROM ai_role_blocks WHERE role_id IN (${ph})`,
          [keepRow.id, ...removeIds]
        );
        db.run(`DELETE FROM ai_role_blocks WHERE role_id IN (${ph})`, removeIds);
      }

      return migrated;
    }
  }
];

function getRuleSelectAndWhere(rule, groupRow) {
  const whereParts = [];
  const params = [];
  if (rule.whereClause) {
    whereParts.push(`(${rule.whereClause})`);
  }
  rule.groupCols.forEach(col => {
    const val = groupRow[col.alias];
    if (val === null || val === undefined) {
      whereParts.push(`(${col.expr}) IS NULL`);
    } else {
      whereParts.push(`(${col.expr}) = ?`);
      params.push(val);
    }
  });
  return { whereSql: whereParts.join(' AND '), params };
}

function getDuplicateGroups(db, rule) {
  const selectExprs = rule.groupCols.map(c => `${c.expr} AS ${c.alias}`).join(', ');
  const groupByExprs = rule.groupCols.map(c => c.expr).join(', ');
  const baseWhere = rule.whereClause ? `WHERE ${rule.whereClause}` : '';

  return queryAll(
    db,
    `SELECT ${selectExprs}, COUNT(*) AS dup_count
     FROM "${rule.table}"
     ${baseWhere}
     GROUP BY ${groupByExprs}
     HAVING dup_count > 1
     ORDER BY dup_count DESC`,
    []
  );
}

function resolveKeepMode(rule, strategy) {
  if (strategy === 'keep_oldest') return 'oldest';
  if (strategy === 'keep_newest') return 'newest';
  return rule.defaultKeep || 'newest';
}

function getGroupOrderedRows(db, rule, groupRow, keepMode) {
  const { whereSql, params } = getRuleSelectAndWhere(rule, groupRow);
  const orderExpr = keepMode === 'oldest' ? rule.orderOldest : rule.orderNewest;
  return queryAll(
    db,
    `SELECT * FROM "${rule.table}" WHERE ${whereSql} ORDER BY ${orderExpr}`,
    params
  );
}

function getDedupRulesMeta() {
  return DEDUP_RULES.map(r => ({
    id: r.id,
    table: r.table,
    label: r.label,
    group: r.group,
    description: r.description,
    uniqueDesc: r.uniqueDesc,
    defaultKeep: r.defaultKeep
  }));
}

/**
 * 只读扫描重复数据
 */
function scanDuplicates(db, options = {}) {
  const targetTables = Array.isArray(options.tables) && options.tables.length > 0
    ? new Set(options.tables)
    : null;
  const strategy = options.strategy || 'default';

  const results = [];
  let affectedTables = 0;
  let totalDuplicateGroups = 0;
  let totalRemovableRows = 0;

  for (const rule of DEDUP_RULES) {
    if (targetTables && !targetTables.has(rule.id)) continue;

    if (!tableExists(db, rule.table)) {
      results.push({
        id: rule.id,
        table: rule.table,
        label: rule.label,
        group: rule.group,
        description: rule.description,
        uniqueDesc: rule.uniqueDesc,
        defaultKeep: rule.defaultKeep,
        exists: false,
        totalRows: 0,
        duplicateGroups: 0,
        removableRows: 0,
        samples: []
      });
      continue;
    }

    const totalRows = queryOne(db, `SELECT COUNT(*) AS c FROM "${rule.table}"`)?.c || 0;
    const groups = getDuplicateGroups(db, rule);
    const keepMode = resolveKeepMode(rule, strategy);
    let removableRows = 0;
    const samples = [];

    for (const grp of groups) {
      removableRows += Math.max(0, Number(grp.dup_count) - 1);
      if (samples.length < 5) {
        const rows = getGroupOrderedRows(db, rule, grp, keepMode);
        if (rows.length > 1) {
          samples.push({
            keySummary: buildSampleLabel(rule.groupCols, grp),
            count: rows.length,
            keepId: rows[0].id,
            removeIds: rows.slice(1).map(r => r.id)
          });
        }
      }
    }

    if (removableRows > 0) {
      affectedTables++;
      totalDuplicateGroups += groups.length;
      totalRemovableRows += removableRows;
    }

    results.push({
      id: rule.id,
      table: rule.table,
      label: rule.label,
      group: rule.group,
      description: rule.description,
      uniqueDesc: rule.uniqueDesc,
      defaultKeep: rule.defaultKeep,
      exists: true,
      totalRows,
      duplicateGroups: groups.length,
      removableRows,
      samples
    });
  }

  return {
    scannedAt: new Date().toISOString(),
    strategy,
    totalTables: results.length,
    affectedTables,
    totalDuplicateGroups,
    totalRemovableRows,
    results
  };
}

/**
 * 去重后安全补建唯一索引，防止同一重复模式再次出现
 */
function ensureDedupUniqueIndexes(db, onlyRuleIds = null) {
  const indexResults = [];
  const tableFilter = Array.isArray(onlyRuleIds) && onlyRuleIds.length > 0
    ? new Set(onlyRuleIds)
    : null;

  for (const idx of DEDUP_UNIQUE_INDEXES) {
    // 提取表名用于按选择列表过滤
    const m = idx.sql.match(/ON\s+([a-zA-Z0-9_]+)/i);
    const tbl = m ? m[1] : '';
    if (tableFilter && !tableFilter.has(tbl)) continue;
    if (!tableExists(db, tbl)) continue;

    try {
      db.run(idx.sql);
      indexResults.push({ name: idx.name, table: tbl, ok: true });
    } catch (err) {
      indexResults.push({ name: idx.name, table: tbl, ok: false, error: err.message });
    }
  }
  return indexResults;
}

/**
 * 事务执行数据库去重（支持 dryRun 演练预览）
 */
function executeDeduplication(db, options = {}) {
  const startedAt = Date.now();
  const targetTables = Array.isArray(options.tables) && options.tables.length > 0
    ? new Set(options.tables)
    : null;
  const strategy = options.strategy || 'default';
  const dryRun = Boolean(options.dryRun);

  const selectedRules = DEDUP_RULES.filter(r => !targetTables || targetTables.has(r.id));
  const tableReports = [];
  let totalGroupsMerged = 0;
  let totalDeletedRows = 0;
  let totalReboundRows = 0;

  const runWork = () => {
    for (const rule of selectedRules) {
      if (!tableExists(db, rule.table)) {
        tableReports.push({
          id: rule.id,
          table: rule.table,
          label: rule.label,
          groupsMerged: 0,
          deletedRows: 0,
          reboundRows: 0,
          skipped: true
        });
        continue;
      }

      const groups = getDuplicateGroups(db, rule);
      const keepMode = resolveKeepMode(rule, strategy);
      let groupsMerged = 0;
      let deletedRows = 0;
      let reboundRows = 0;

      for (const grp of groups) {
        const rows = getGroupOrderedRows(db, rule, grp, keepMode);
        if (rows.length <= 1) continue;

        const keepRow = rows[0];
        const removeRows = rows.slice(1);
        const removeIds = removeRows.map(r => r.id);

        if (!dryRun) {
          if (typeof rule.rebind === 'function') {
            reboundRows += Number(rule.rebind(db, keepRow, removeRows) || 0);
          }
          const ph = buildPlaceholders(removeIds);
          db.run(`DELETE FROM "${rule.table}" WHERE id IN (${ph})`, removeIds);
        }

        groupsMerged++;
        deletedRows += removeIds.length;
      }

      totalGroupsMerged += groupsMerged;
      totalDeletedRows += deletedRows;
      totalReboundRows += reboundRows;

      tableReports.push({
        id: rule.id,
        table: rule.table,
        label: rule.label,
        groupsMerged,
        deletedRows,
        reboundRows,
        skipped: false
      });
    }
  };

  if (dryRun) {
    runWork();
  } else if (isUsingNativeSql() && typeof db.transaction === 'function') {
    const tx = db.transaction(runWork);
    tx();
  } else {
    db.run('BEGIN TRANSACTION');
    try {
      runWork();
      db.run('COMMIT');
    } catch (err) {
      try { db.run('ROLLBACK'); } catch (rbErr) { /* ignore */ }
      throw err;
    }
  }

  let indexResults = [];
  if (!dryRun) {
    indexResults = ensureDedupUniqueIndexes(db, selectedRules.map(r => r.table));
    try {
      saveDatabase();
    } catch (e) { /* standalone test db may skip global saveDatabase */ }
  }

  return {
    executedAt: new Date().toISOString(),
    dryRun,
    strategy,
    durationMs: Date.now() - startedAt,
    totalGroupsMerged,
    totalDeletedRows,
    totalReboundRows,
    tableReports,
    indexResults
  };
}

module.exports = {
  DEDUP_RULES,
  DEDUP_UNIQUE_INDEXES,
  getDedupRulesMeta,
  scanDuplicates,
  executeDeduplication,
  ensureDedupUniqueIndexes
};
