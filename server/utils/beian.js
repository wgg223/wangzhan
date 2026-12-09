/**
 * 备案信息合规校验与解析工具
 * 对齐工信部 ICP 备案与公安部全国互联网安全管理服务平台公示规范：
 *   - ICP 备案：如「京ICP备12345678号」或「京ICP备12345678号-1」；默认跳转 https://beian.miit.gov.cn/
 *   - 公安联网备案：如「京公网安备 11010502000001号」，自动提取 14 位备案编号并拼接
 *     https://beian.mps.gov.cn/#/query/webSearch?code=<14位数字>
 */

const PROVINCES = [
  '京', '津', '沪', '渝', '冀', '豫', '云', '辽', '黑', '湘', '皖',
  '鲁', '新', '苏', '浙', '赣', '鄂', '桂', '甘', '晋', '蒙', '陕',
  '吉', '闽', '贵', '粤', '青', '藏', '川', '宁', '琼'
];

const PROVINCE_PATTERN = PROVINCES.join('');
const DEFAULT_ICP_LINK = 'https://beian.miit.gov.cn/';
const DEFAULT_POLICE_HOME = 'https://beian.mps.gov.cn/';
const MPS_QUERY_PREFIX = 'https://beian.mps.gov.cn/#/query/webSearch?code=';

const ICP_REGEX = new RegExp(`^[${PROVINCE_PATTERN}](?:ICP备\\d{8,10}号(?:-\\d{1,3})?|ICP证\\d{6,10}号|B2-\\d{8})$`);
const POLICE_REGEX = new RegExp(`^[${PROVINCE_PATTERN}]公网安备\\s*(\\d{14})号$`);

/**
 * 仅允许 http/https 协议的外链，防止 javascript: 等注入
 */
function sanitizeHttpUrl(url, fallback) {
  const raw = String(url || '').trim();
  if (!raw) return fallback || '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch (e) {
    // 非法 URL 回退默认值
  }
  return fallback || '';
}

/**
 * 从公安备案号或编码中提取 14 位数字备案编号
 */
function extractPoliceCode(text) {
  const raw = String(text || '').trim();
  if (!raw) return '';
  const match = raw.match(/\d{14}/);
  return match ? match[0] : '';
}

/**
 * 规范化公安备案号展示文本（省简称 + 公网安备 + 空格 + 14位数字 + 号）
 */
function normalizePoliceBeian(text) {
  const raw = String(text || '').trim().replace(/\s+/g, ' ');
  if (!raw) return '';
  const match = raw.match(POLICE_REGEX);
  if (match) {
    const prov = raw.charAt(0);
    return `${prov}公网安备 ${match[1]}号`;
  }
  return raw;
}

/**
 * 校验 ICP 备案号是否符合工信部规范
 */
function validateIcpBeian(text) {
  const normalized = String(text || '').trim();
  if (!normalized) {
    return { valid: true, empty: true, normalized: '', message: '未填写（选填）' };
  }
  if (ICP_REGEX.test(normalized)) {
    return { valid: true, empty: false, normalized, message: '符合工信部 ICP 备案格式规范' };
  }
  return {
    valid: false,
    empty: false,
    normalized,
    message: '格式参考：省简称 + ICP备 + 8-10位数字 + 号（如：京ICP备12345678号-1）'
  };
}

/**
 * 校验公安联网备案号是否符合公安部规范，并自动生成查询跳转链接
 */
function validatePoliceBeian(text) {
  const normalized = normalizePoliceBeian(text);
  if (!normalized) {
    return { valid: true, empty: true, normalized: '', code: '', autoLink: '', message: '未填写（选填）' };
  }
  const match = normalized.match(POLICE_REGEX);
  if (match) {
    const code = match[1];
    return {
      valid: true,
      empty: false,
      normalized,
      code,
      autoLink: MPS_QUERY_PREFIX + code,
      message: '符合公安联网备案格式规范（已提取 14 位备案编号）'
    };
  }
  const fallbackCode = extractPoliceCode(normalized);
  return {
    valid: false,
    empty: false,
    normalized,
    code: fallbackCode,
    autoLink: fallbackCode ? MPS_QUERY_PREFIX + fallbackCode : '',
    message: '格式参考：省简称 + 公网安备 + 空格 + 14位数字 + 号（如：京公网安备 11010502000001号）'
  };
}

/**
 * 统一解析全站备案展示与跳转信息（支持主设置 + 兜底设置）
 * @param {Object} primary - 首选设置对象（如站点 settings 或图片站 config）
 * @param {Object} [fallback] - 兜底设置对象（图片站未单独填写时回退主站）
 */
function resolveBeianInfo(primary, fallback) {
  const s = primary || {};
  const fb = fallback || {};

  const icpNumber = String(s.icp_beian || s.icp_number || fb.icp_beian || fb.icp_number || '').trim();
  const icpLink = sanitizeHttpUrl(s.icp_link || fb.icp_link, DEFAULT_ICP_LINK);

  const rawPolice = String(s.police_beian || fb.police_beian || '').trim();
  const policeNumber = normalizePoliceBeian(rawPolice);
  const explicitCode = extractPoliceCode(s.police_beian_code || fb.police_beian_code || '');
  const policeCode = explicitCode || extractPoliceCode(policeNumber);

  const defaultPoliceLink = policeCode ? (MPS_QUERY_PREFIX + policeCode) : DEFAULT_POLICE_HOME;
  const policeLink = sanitizeHttpUrl(s.police_beian_link || fb.police_beian_link, defaultPoliceLink);

  const iconFlag = s.police_beian_icon !== undefined ? s.police_beian_icon : fb.police_beian_icon;
  const showPoliceIcon = iconFlag !== '0';

  return {
    icpNumber,
    icpLink,
    policeNumber,
    policeCode,
    policeLink,
    showPoliceIcon,
    hasAny: Boolean(icpNumber || policeNumber)
  };
}

module.exports = {
  PROVINCES,
  DEFAULT_ICP_LINK,
  DEFAULT_POLICE_HOME,
  MPS_QUERY_PREFIX,
  sanitizeHttpUrl,
  extractPoliceCode,
  normalizePoliceBeian,
  validateIcpBeian,
  validatePoliceBeian,
  resolveBeianInfo
};
