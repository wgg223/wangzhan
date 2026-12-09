/**
 * 前端共享工具函数
 * 在所有页面中通过 <script src="/js/utils.js"> 引入
 */

/**
 * HTML 转义，防止 XSS
 */
function escapeHtml(text) {
  if (text === null || text === undefined) return '';
  // 注意：必须转义引号 —— 结果常被拼进 HTML 属性（如 <img src="...">），
  // textContent 法不转义引号，会导致属性注入 XSS
  return String(text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * 获取 CSRF Token
 */
function getCsrfToken() {
  var meta = document.querySelector('meta[name="csrf-token"]');
  return meta ? meta.getAttribute('content') : '';
}

/**
 * 显示 Toast 提示
 * @param {string} message
 * @param {string} type - success, error, warning, info
 * @param {number} duration - 毫秒，默认3000
 */
function showToast(message, type, duration) {
  if (!message) return;
  duration = duration || Math.max(3000, Math.min(8000, message.length * 80));

  var existing = document.querySelector('.toast-message, .admin-toast, .ds-toast');
  if (existing) {
    existing.classList.add('hiding', 'ds-toast--hiding');
    setTimeout(function() { existing.remove(); }, 300);
  }

  var toast = document.createElement('div');
  toast.className = 'toast-message admin-toast';
  if (type) toast.classList.add('toast-' + type);
  toast.textContent = message;
  document.body.appendChild(toast);

  setTimeout(function() {
    toast.classList.add('hiding');
    setTimeout(function() { toast.remove(); }, 300);
  }, duration);
}

/**
 * 复制文本到剪贴板（带回退）
 * @param {string} text
 * @param {string} successMsg
 */
function copyToClipboard(text, successMsg) {
  successMsg = successMsg || '已复制到剪贴板';
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function() {
      showToast(successMsg, 'success');
    }).catch(function() {
      fallbackCopy(text, successMsg);
    });
  } else {
    fallbackCopy(text, successMsg);
  }
}

function fallbackCopy(text, successMsg) {
  var textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    document.execCommand('copy');
    showToast(successMsg || '已复制到剪贴板', 'success');
  } catch (err) {
    showToast('复制失败，请手动复制', 'error');
  }
  document.body.removeChild(textarea);
}

/**
 * 带 CSRF Token 的 fetch 封装（含超时控制）
 * @param {string} url
 * @param {Object} options - fetch 选项，自动注入 CSRF token
 * @param {number} timeoutMs - 超时毫秒数，默认15秒
 * @returns {Promise}
 */
function csrfFetch(url, options, timeoutMs) {
  timeoutMs = timeoutMs || 15000;
  options = options || {};
  options.headers = options.headers || {};
  // 纯字段 FormData 转 urlencoded（服务端常规路由不解析 multipart）；含文件时保留 multipart 并由浏览器生成 boundary
  if (typeof FormData !== 'undefined' && options.body instanceof FormData) {
    var hasFile = false;
    options.body.forEach(function (v) { if (typeof v !== 'string') hasFile = true; });
    if (hasFile) {
      delete options.headers['Content-Type'];
    } else {
      var params = new URLSearchParams();
      options.body.forEach(function (v, k) { params.append(k, v); });
      options.body = params;
    }
  } else {
    options.headers['Content-Type'] = options.headers['Content-Type'] || 'application/json';
  }
  options.headers['X-CSRF-Token'] = getCsrfToken();
  // AJAX 标识：服务端依赖 X-Requested-With 区分 JSON 响应与页面重定向
  options.headers['X-Requested-With'] = 'XMLHttpRequest';

  var controller = null;
  var timer = null;
  if (typeof AbortController !== 'undefined') {
    controller = new AbortController();
    options.signal = controller.signal;
    timer = setTimeout(function() { controller.abort(); }, timeoutMs);
  }

  return fetch(url, options).then(function(response) {
    if (timer) clearTimeout(timer);
    return response.json();
  }).catch(function(err) {
    if (timer) clearTimeout(timer);
    if (err.name === 'AbortError') {
      showToast('请求超时，请检查网络后重试', 'error');
    }
    throw err;
  });
}

/**
 * 按钮加载状态封装
 * @param {HTMLElement} btn
 * @param {string} loadingText
 * @param {Function} asyncFn - 返回 Promise 的异步函数
 */
function withButtonLoading(btn, loadingText, asyncFn) {
  var originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = loadingText || '处理中...';
  return asyncFn().finally(function() {
    btn.disabled = false;
    btn.textContent = originalText;
  });
}

/**
 * 打开模态框（支持平滑渐入过渡）
 */
function openModal(id) {
  var modal = document.getElementById(id);
  if (!modal) return;
  modal.style.opacity = '0';
  modal.style.display = 'block';
  window.requestAnimationFrame(function() {
    modal.classList.add('is-open');
    modal.style.opacity = '1';
  });
}

/**
 * 关闭模态框
 */
function closeModal(id) {
  var modal = document.getElementById(id);
  if (!modal) return;
  modal.classList.remove('is-open');
  modal.style.opacity = '0';
  setTimeout(function() {
    modal.style.display = 'none';
    modal.style.opacity = '';
  }, 180);
}

/**
 * 估算 token 消耗（CJK 约 1 字 ≈ 1 token，其他约 4 字符 ≈ 1 token）
 * @param {string} text
 * @returns {number}
 */
function estimateTokens(text) {
  if (!text) return 0;
  var str = String(text);
  var cjk = (str.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  var rest = str.length - cjk;
  return Math.ceil(cjk + rest / 4);
}

function formatTime(timestamp) {
  var date = new Date(timestamp);
  var now = new Date();
  var diff = (now - date) / 1000;

  if (diff < 60) return '刚刚';
  if (diff < 3600) return Math.floor(diff / 60) + '分钟前';
  if (diff < 86400) return Math.floor(diff / 3600) + '小时前';
  if (diff < 604800) return Math.floor(diff / 86400) + '天前';

  var month = (date.getMonth() + 1).toString().padStart(2, '0');
  var day = date.getDate().toString().padStart(2, '0');
  return month + '/' + day;
}
