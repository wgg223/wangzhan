/**
 * AI 聊天全局宏替换引擎 & RPG 状态栏 <status> 解析器
 * 支持宏（大小写不敏感）：
 *   {{char}} / {{user}} / {{persona}} / {{date}} / {{time}} / {{weekday}}
 *   {{random:A,B,C}} / {{roll:NdM}}（安全有界：1<=N<=20, 2<=M<=1000）
 */
const { applyVarMacros } = require('./variables');
const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function rollDice(expr) {
  const m = String(expr || '').trim().match(/^(\d{1,2})\s*[dD]\s*(\d{1,4})$/);
  if (!m) return '0';
  const count = Math.min(Math.max(parseInt(m[1], 10) || 1, 1), 20);
  const sides = Math.min(Math.max(parseInt(m[2], 10) || 6, 2), 1000);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    sum += 1 + Math.floor(Math.random() * sides);
  }
  return String(sum);
}

function expandMacros(text, ctx = {}) {
  const src = String(text == null ? '' : text);
  if (src.indexOf('{{') === -1) return src;
  const now = ctx.now instanceof Date ? ctx.now : new Date();
  const dateStr = now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
  const timeStr = pad2(now.getHours()) + ':' + pad2(now.getMinutes());
  const weekdayStr = WEEKDAYS[now.getDay()] || '';
  const charName = String(ctx.char || '');
  const userName = String(ctx.user || '用户');
  const personaDesc = String(ctx.persona || '');

  let out = src
    .replace(/\{\{char\}\}/gi, charName)
    .replace(/\{\{user\}\}/gi, userName)
    .replace(/\{\{persona\}\}/gi, personaDesc)
    .replace(/\{\{date\}\}/gi, dateStr)
    .replace(/\{\{time\}\}/gi, timeStr)
    .replace(/\{\{weekday\}\}/gi, weekdayStr)
    .replace(/\{\{random:([^{}]+)\}\}/gi, (_, listRaw) => {
      const items = String(listRaw || '')
        .split(/[,，|]/)
        .map(s => s.trim())
        .filter(Boolean);
      if (!items.length) return '';
      return items[Math.floor(Math.random() * items.length)];
    })
    .replace(/\{\{roll:([^{}]+)\}\}/gi, (_, diceExpr) => rollDice(diceExpr));
  if (ctx.vars || /var::/i.test(out)) {
    out = applyVarMacros(out, ctx.vars || {}, ctx.onVarMutate);
  }
  return out;
}

/**
 * 解析回复中的 <status>...</status> 剧情状态块，返回结构化字段列表与清理后正文
 */
function extractStatusBlock(text) {
  const src = String(text == null ? '' : text);
  if (src.toLowerCase().indexOf('<status>') === -1) {
    return { status: [], cleanText: src };
  }
  let latestInner = '';
  const cleanText = src
    .replace(/<status>([\s\S]*?)<\/status>/gi, (_, inner) => {
      if (String(inner || '').trim()) latestInner = String(inner).trim();
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!latestInner) return { status: [], cleanText };

  const status = [];
  latestInner.split(/\r?\n/).forEach(line => {
    const cleaned = line.replace(/^[-*•\s]+/, '').trim();
    if (!cleaned) return;
    const m = cleaned.match(/^([^:：=]{1,20})[:：=]\s*(.+)$/);
    if (!m) return;
    const key = m[1].trim();
    const value = m[2].trim();
    if (!key || !value) return;
    const item = { key, value };
    const ratio = value.match(/^(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
    if (ratio) {
      item.current = Number(ratio[1]);
      item.max = Number(ratio[2]);
    }
    status.push(item);
  });

  return { status: status.slice(0, 12), cleanText };
}

module.exports = { expandMacros, rollDice, extractStatusBlock };
