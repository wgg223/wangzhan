/**
 * AI 聊天模块共享限流器、CSRF 中间件、常量与权限辅助
 */
const { queryOne } = require('../../../core/db/database');
const { hasPermKey } = require('../../../core/security/auth');
const { doubleSubmitCookie: csrfCheck } = require('../../../core/security/security');
const { createRateLimiter } = require('../../../core/security/rate-limiter');

// AI 聊天接口限流
const aiChatSendLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 6, keyGenerator: r => `aichat:send:${r.session.user.id}`, message: '发送过于频繁，请稍后再试' });
const aiChatOpLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 30, keyGenerator: r => `aichat:op:${r.session.user.id}`, message: '操作过于频繁，请稍后再试' });
const aiChatRoleLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 30, keyGenerator: r => `aichat:role:${r.session.user.id}`, message: '操作过于频繁，请稍后再试' });
const aiChatModelLimiter = createRateLimiter({ windowMs: 60 * 1000, max: 10, keyGenerator: r => `aichat:model:${r.session.user.id}`, message: '操作过于频繁，请稍后再试' });

// CSRF 校验已统一复用 core/security/security.js:doubleSubmitCookie（时序安全比对）

const WORLD_BOOK_POSITIONS = ['system_top', 'global_note', 'before_char', 'after_char', 'user_top', 'assistant_top', 'in_chat'];

// 角色卡导出权限（高危权限 aichat.export，超管直通）；从广场导入的卡另在服务层拒绝导出
function canExportRoleCards(req, res) {
  const user = req.session.user;
  if (!user) return false;
  return user.role === 'super_admin' || hasPermKey(res.locals.userPermissions || [], 'aichat.export');
}

// 角色卡可见性：本人卡或官方卡；被管理员屏蔽（ai_role_blocks）的卡仅上传者本人可见，
// 官方卡没有归属，屏蔽后对所有人隐藏。已建会话不受影响（与「下架不影响已导入副本」一致）。
const ROLE_VISIBLE_WHERE = '(is_official = 1 OR user_id = ?) AND ' +
  '(user_id = ? OR NOT EXISTS (SELECT 1 FROM ai_role_blocks blk WHERE blk.role_id = ai_roles.id))';

function visibleRole(db, id, userId) {
  return queryOne(db, `SELECT * FROM ai_roles WHERE id = ? AND ${ROLE_VISIBLE_WHERE}`, [id, userId, userId]);
}

// 角色卡世界书已升级为「角色作用域实时自动生效」，不再强制阻塞弹窗要求复制 800+ 行入库
function pendingBookFor() {
  return null;
}


module.exports = {
  aiChatSendLimiter,
  aiChatOpLimiter,
  aiChatRoleLimiter,
  aiChatModelLimiter,
  csrfCheck,
  WORLD_BOOK_POSITIONS,
  canExportRoleCards,
  ROLE_VISIBLE_WHERE,
  visibleRole,
  pendingBookFor
};
