/**
 * Express 4 异步路由异常包装器
 * 作用：捕获 async 路由处理器中抛出的同步异常或未捕获的 Promise rejection，
 *       统一转发给 next(err) 由全局错误处理中间件兜底，避免进程出现 unhandledRejection。
 */
'use strict';

function asyncHandler(fn) {
  return function wrappedAsyncHandler(req, res, next) {
    return Promise.resolve(fn(req, res, next)).catch(next);
  };
}

module.exports = { asyncHandler };
