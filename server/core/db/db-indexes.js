/**
 * 数据库索引创建
 * 作用：应用启动时批量创建各业务表的常用查询索引（CREATE INDEX IF NOT EXISTS，
 *       重复执行安全）。索引按业务模块分组：
 *   - 文章/页面/评论：状态、作者、时间、slug 等高频筛选字段；
 *   - 小说/章节：连载状态与章节顺序；
 *   - 权限/媒体/活动日志：外键与时间线查询；
 *   - 图片分享：分类、用户、状态、url 反查（上传保护中间件依赖）；
 *   - AI 聊天：会话、消息、角色、模型、世界书/记忆/分支；
 *   - OAuth、用户、通知、私信：外键与状态查询；
 *   - 唯一约束索引（settings / image_configs / oauth_providers / user_oauth_bindings）：
 *     原先由启动去重脚本创建，v8.21.0 起并入本模块，建库即生效。
 * 全部索引用 IF NOT EXISTS 包裹，重复执行安全。
 */

function createUniqueIndexSafe(db, sql, label) {
  try {
    db.run(sql);
  } catch (err) {
    console.warn(`[数据库索引] ${label || sql} 未立即生效（存量库可能存在重复数据，请前往后台「服务器维护 → 数据库去重」清理）:`, err.message);
  }
}

function createIndexes(db) {
  if (!db) return;

  try {
    // ===== 文章表：状态筛选、作者、时间线、位置 =====
    db.run('CREATE INDEX IF NOT EXISTS idx_articles_status ON articles(status)');
    db.run('CREATE INDEX IF NOT EXISTS idx_articles_author ON articles(author_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_articles_created ON articles(created_at)');
    db.run('CREATE INDEX IF NOT EXISTS idx_articles_location ON articles(location)');

    // ===== 页面表：slug 路由、发布状态、父子层级、排序 =====
    db.run('CREATE INDEX IF NOT EXISTS idx_pages_slug ON pages(slug)');
    db.run('CREATE INDEX IF NOT EXISTS idx_pages_status ON pages(status)');
    db.run('CREATE INDEX IF NOT EXISTS idx_pages_parent ON pages(parent_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_pages_sort ON pages(sort_order)');

    // ===== 评论表：按文章/用户/状态/时间查询 =====
    db.run('CREATE INDEX IF NOT EXISTS idx_comments_article ON comments(article_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_comments_user ON comments(user_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_comments_status ON comments(status)');
    db.run('CREATE INDEX IF NOT EXISTS idx_comments_created ON comments(created_at)');

    // ===== 小说/章节：连载状态、章节归属与顺序 =====
    db.run('CREATE INDEX IF NOT EXISTS idx_novels_status ON novels(status)');
    db.run('CREATE INDEX IF NOT EXISTS idx_chapters_novel ON novel_chapters(novel_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_chapters_number ON novel_chapters(novel_id, chapter_number)');

    // ===== 用户权限：查用户权限 + 唯一约束 =====
    db.run('CREATE INDEX IF NOT EXISTS idx_user_perms ON user_permissions(user_id)');
    db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_user_permissions_unique ON user_permissions(user_id, perm_key)');

    // ===== 媒体库：类型与时间 =====
    db.run('CREATE INDEX IF NOT EXISTS idx_media_type ON media(file_type)');
    db.run('CREATE INDEX IF NOT EXISTS idx_media_created ON media(created_at)');

    // ===== 活动日志：用户/时间/IP/动作多维查询 =====
    db.run('CREATE INDEX IF NOT EXISTS idx_activity_user ON activity_logs(user_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(created_at DESC)');
    db.run('CREATE INDEX IF NOT EXISTS idx_activity_ip_action ON activity_logs(ip, action, created_at)');
    db.run('CREATE INDEX IF NOT EXISTS idx_activity_user_action ON activity_logs(username, action, created_at)');

    // ===== 设置表：按 key 查询 + key 唯一约束 =====
    db.run('CREATE INDEX IF NOT EXISTS idx_settings_key ON settings(setting_key)');
    db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_settings_unique_key ON settings(setting_key)');
    db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_image_configs_unique_key ON image_configs(config_key)');

    // ===== 图片分享：分类/用户/状态/时间 =====
    db.run('CREATE INDEX IF NOT EXISTS idx_images_cate ON images(cate_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_images_user ON images(user_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_images_status ON images(status)');
    db.run('CREATE INDEX IF NOT EXISTS idx_images_created ON images(created_at)');
    db.run('CREATE INDEX IF NOT EXISTS idx_image_categories_status ON image_categories(status)');
    db.run('CREATE INDEX IF NOT EXISTS idx_image_logs_admin ON image_logs(admin_id)');

    // 上传保护中间件按 url 反查记录（图片直链鉴权必须）
    db.run('CREATE INDEX IF NOT EXISTS idx_images_url ON images(url)');
    db.run('CREATE INDEX IF NOT EXISTS idx_aiimg_records_path ON ai_image_records(image_path)');
    db.run('CREATE INDEX IF NOT EXISTS idx_aiimg_records_ref ON ai_image_records(reference_image)');
    db.run('CREATE INDEX IF NOT EXISTS idx_novels_cover ON novels(cover_image)');
    db.run('CREATE INDEX IF NOT EXISTS idx_articles_cover ON articles(cover_image)');
    db.run('CREATE INDEX IF NOT EXISTS idx_users_avatar ON users(avatar)');
    db.run('CREATE INDEX IF NOT EXISTS idx_novel_chapters_path ON novel_chapters(file_path)');
    try { db.run('CREATE INDEX IF NOT EXISTS idx_article_attachments_path ON article_attachments(file_path)'); } catch (e) { /* 精简库可能无附件表 */ }

    // ===== 图片评论 =====
    db.run('CREATE INDEX IF NOT EXISTS idx_image_comments_image ON image_comments(image_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_image_comments_status ON image_comments(status)');
    db.run('CREATE INDEX IF NOT EXISTS idx_image_comments_user ON image_comments(user_id)');

    // ===== AI 聊天：会话按用户、消息按会话、角色/模型 =====
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_conversations_user ON ai_conversations(user_id, updated_at DESC)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_messages_conv ON ai_messages(conversation_id, created_at ASC)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_roles_category ON ai_roles(category, sort_order)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_roles_user ON ai_roles(user_id)');
    // 角色卡广场：已分享/官方卡的列表查询与热度排序；share_token 唯一（仅对非空 token 生效）
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_roles_hub ON ai_roles(is_shared, is_official, import_count DESC)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_roles_official ON ai_roles(is_official, sort_order, id)');
    db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_roles_share_token ON ai_roles(share_token) WHERE share_token <> ''");
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_models_user ON ai_models(user_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_models_default ON ai_models(is_default, is_enabled)');

    // AI 聊天：世界书 / 记忆 / 分支 / 消息分支索引
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_world_book_conv ON ai_world_book(conversation_id, enabled)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_conv_wb_overrides_conv ON ai_conv_wb_overrides(conversation_id, role_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_memories_conv ON ai_memories(conversation_id, type)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_memory_branches_branch ON ai_memory_branches(branch_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_msg_ui_snapshots_conv ON ai_message_ui_snapshots(conversation_id, branch_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_ui_tpl_logs_conv ON ai_ui_template_logs(conversation_id, id DESC)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_usage_logs_user ON ai_usage_logs(user_id, created_at DESC)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_conv_vars_conv ON ai_conv_vars(conversation_id, branch_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_st_presets_user ON ai_st_presets(user_id, is_global)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_quick_replies_user ON ai_quick_replies(user_id, scope, role_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_bookmarks_conv ON ai_message_bookmarks(conversation_id, branch_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_role_expr_role ON ai_role_expressions(role_id, sort_order)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_transfer_chunks_user ON ai_transfer_chunks(user_id, expires_at)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_branches_conv ON ai_branches(conversation_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_ai_messages_branch ON ai_messages(conversation_id, branch_id, id)');

    // OAuth相关索引 + 唯一约束
    db.run('CREATE INDEX IF NOT EXISTS idx_oauth_providers_enabled ON oauth_providers(is_enabled)');
    db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_oauth_providers_unique ON oauth_providers(provider)');
    db.run('CREATE INDEX IF NOT EXISTS idx_user_oauth_bindings_user ON user_oauth_bindings(user_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_user_oauth_bindings_provider ON user_oauth_bindings(provider, open_id)');
    db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_user_oauth_bindings_unique ON user_oauth_bindings(provider, open_id)');

    // 用户表索引
    db.run('CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)');
    db.run('CREATE INDEX IF NOT EXISTS idx_users_status ON users(status)');
    db.run('CREATE INDEX IF NOT EXISTS idx_users_role ON users(role)');
    db.run('CREATE INDEX IF NOT EXISTS idx_users_uid ON users(uid)');

    // 通知表索引
    db.run('CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, is_read)');

    // 私信相关索引
    db.run('CREATE INDEX IF NOT EXISTS idx_conversations_users ON conversations(user1_id, user2_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_private_messages_read ON private_messages(conversation_id, is_read)');

    // 防重唯一索引（安全创建：存量库如有重复仅告警不阻断启动，由后台「数据库去重」工具清理并重建）
    createUniqueIndexSafe(db, 'CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_settings_key_unique ON ai_settings(setting_key)', 'ai_settings(setting_key)');
    createUniqueIndexSafe(db, 'CREATE UNIQUE INDEX IF NOT EXISTS idx_article_drafts_user_article_unique ON article_drafts(user_id, article_id) WHERE article_id IS NOT NULL', 'article_drafts(user_id, article_id)');
    createUniqueIndexSafe(db, 'CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_pair_unique ON conversations((CASE WHEN user1_id < user2_id THEN user1_id ELSE user2_id END), (CASE WHEN user1_id < user2_id THEN user2_id ELSE user1_id END))', 'conversations(无序用户对)');
    createUniqueIndexSafe(db, 'CREATE UNIQUE INDEX IF NOT EXISTS idx_music_tracks_src_unique ON music_tracks(src)', 'music_tracks(src)');
    createUniqueIndexSafe(db, 'CREATE UNIQUE INDEX IF NOT EXISTS idx_image_categories_name_unique ON image_categories(LOWER(TRIM(name)))', 'image_categories(name)');

  } catch (err) {
    console.error('创建索引失败:', err.message);   // 失败不阻断启动（仅影响查询性能）
  }
}

module.exports = { createIndexes, createUniqueIndexSafe };
