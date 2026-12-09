/**
 * 在线表格只读 HTML 渲染层（分享页 / 后台预览用，不依赖 Univer）
 *
 * 覆盖范围（只读预览需要的部分）：
 *   值 / 富文本段落（dataStream + textRuns）/ 合并单元格（含隐藏行列扣减与边框继承）/
 *   隐藏行列 / 列宽行高（与行号列 1:1 对齐）/ 字体（中英文字体、粗细下划删除线、字号、颜色、背景）/
 *   样式继承（defaultStyle → columnData → rowData → cell）/ 水平垂直对齐 / 换行策略 /
 *   边框线型与粗细 / 网格线开关 / 数字与日期时间格式。
 */

const MAX_RENDER_ROWS = 3000;
const MAX_RENDER_COLS = 200;
const DEFAULT_COL_WIDTH = 88;
const DEFAULT_ROW_HEIGHT = 24;
const DEFAULT_ROW_HEADER_WIDTH = 44;

// Univer 对齐枚举
const H_ALIGN = { 1: 'left', 2: 'center', 3: 'right', 4: 'justify' };
const V_ALIGN = { 1: 'top', 2: 'middle', 3: 'bottom' };

// Univer BorderStyleTypes 映射（线宽 + 线型）
const BORDER_STYLE_MAP = {
  1: '1px solid',
  2: '1px solid',
  3: '1px dotted',
  4: '1px dashed',
  5: '1px dashed',
  6: '1px dashed',
  7: '3px double',
  8: '2px solid',
  9: '2px dashed',
  10: '2px dashed',
  11: '2px dashed',
  12: '2px solid',
  13: '3px solid'
};

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 颜色安全闸：只放行十六进制 / rgb(a) / 纯色名，避免把内容里的字符串当 CSS 值拼进 style */
function safeColor(value) {
  const v = String(value || '').trim();
  if (/^#[0-9a-f]{3,8}$/i.test(v)) return v;
  if (/^rgba?\(\s*[\d.]+\s*(?:,\s*[\d.]+\s*){2,3}\s*\)$/i.test(v)) return v;
  if (/^[a-z]{3,20}$/i.test(v)) return v;
  return '';
}

/** 字体名安全闸：允许中文、英文、数字、空格与连字符；纯数字（Univer 的字体枚举 id）不当作字体名 */
function safeFont(value) {
  const v = String(value == null ? '' : value).trim();
  if (!/[A-Za-z\u4e00-\u9fa5]/.test(v)) return '';
  if (!/^[A-Za-z0-9\u4e00-\u9fa5 _-]{1,60}$/.test(v)) return '';
  return v.replace(/\s+/g, ' ');
}

function formatFontFamilyCss(fontName) {
  if (!fontName) return '';
  if (/[\s\u4e00-\u9fa5]/.test(fontName)) return `'${fontName}'`;
  return fontName;
}

/** 颜色：Univer 用 { rgb: '#RRGGBB' } 或 { rawCol: '1,2,3' } 包装 */
function colorOf(c) {
  if (!c) return '';
  if (typeof c === 'string') return safeColor(c);
  if (typeof c.rgb === 'string') return safeColor(c.rgb);
  if (typeof c.rawCol !== 'undefined') {
    const raw = String(c.rawCol);
    // rawCol 可能是 "1,2,3" 形式的十进制色值
    if (/^\d{1,3}(,\s*\d{1,3}){2}$/.test(raw)) return safeColor('rgb(' + raw + ')');
    return safeColor(raw);
  }
  return '';
}

function isDecoActive(v) {
  if (!v) return false;
  if (v === true || v === 1) return true;
  if (typeof v === 'object') {
    if (v.s !== undefined) return Boolean(v.s === 1 || v.s === true);
    if (v.tr !== undefined) return Boolean(v.tr === 1 || v.tr === true);
    return true;
  }
  return false;
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

/** 判断 number format pattern 是否为 Excel 日期/时间格式 */
function stripFormatLiterals(pattern) {
  return String(pattern || '')
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '');
}

function formatExcelDate(serial, cleanPattern) {
  // Excel 1900 纪元基准：Date.UTC(1899, 11, 30) 与 Excel 序列号严格对齐
  const utcMs = Date.UTC(1899, 11, 30) + Math.round(serial * 86400000);
  const d = new Date(utcMs);
  if (isNaN(d.getTime())) return String(serial);
  const Y = d.getUTCFullYear();
  const M = d.getUTCMonth() + 1;
  const D = d.getUTCDate();
  const H = d.getUTCHours();
  const Min = d.getUTCMinutes();
  const S = d.getUTCSeconds();

  const p = cleanPattern.split(';')[0];
  let out = p;
  let hasHour = /h/i.test(p);
  // 替换时间/日期标记，区分分钟 m 与月份 m
  out = out.replace(/yyyy/gi, String(Y))
    .replace(/yy/gi, pad2(Y % 100))
    .replace(/dd/gi, pad2(D))
    .replace(/(?<![a-z])d(?![a-z])/gi, String(D))
    .replace(/hh/gi, pad2(H))
    .replace(/(?<![a-z])h(?![a-z])/gi, String(H))
    .replace(/ss/gi, pad2(S))
    .replace(/(?<![a-z])s(?![a-z])/gi, String(S));

  // 判断 m 紧跟在 h:/h 后面还是日期部分
  out = out.replace(/(:\s*)(m{1,2})/gi, (_, colon, mm) => colon + (mm.length === 2 ? pad2(Min) : String(Min)));
  out = out.replace(/(m{1,2})(\s*:)/gi, (_, mm, colon) => (mm.length === 2 ? pad2(Min) : String(Min)) + colon);
  out = out.replace(/mm/gi, pad2(M)).replace(/(?<![a-z])m(?![a-z])/gi, String(M));
  if (!hasHour && !/[YMD]/i.test(out)) {
    return `${Y}-${pad2(M)}-${pad2(D)}`;
  }
  return out;
}

/**
 * 数字格式：Univer/xlsx 常见 pattern 的等价显示，识别不了就原样输出值
 * 支持：0 / 0.00 / #,##0(.00) / 百分比 / ¥$€£ 前缀 / 日期时间序列号
 */
function formatNumber(value, pattern) {
  if (value === '' || value === null || typeof value === 'undefined') return '';
  const num = Number(value);
  if (!isFinite(num)) return String(value);
  if (!pattern || pattern === 'General') return String(value);
  const p = String(pattern);
  const clean = stripFormatLiterals(p);
  if (/(?:yyyy|yy|dd|hh|ss|m\/d|d-m|m-d)/i.test(clean) && !/[%#0]/.test(clean.replace(/h+|m+|s+|d+|y+/gi, ''))) {
    return formatExcelDate(num, clean);
  }
  const percent = p.includes('%');
  const prefixMatch = p.match(/^(?:_\("([^"]+)"\)|([¥$€£]))/);
  const prefix = prefixMatch ? (prefixMatch[1] || prefixMatch[2] || '') : '';
  const decimalMatch = p.match(/\.(0+)/);
  const digits = decimalMatch ? decimalMatch[1].length : (percent ? 2 : 0);
  const grouped = /#,##0/.test(p);
  const base = percent ? num * 100 : num;
  let out = base.toFixed(digits);
  if (grouped) {
    const parts = out.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    out = parts.join('.');
  }
  if (percent) out += '%';
  return prefix ? prefix + out : out;
}

/** 单个样式对象解析（支持 styleId 字符串或内联对象） */
function lookupStyleObj(s, styles) {
  if (!s) return null;
  if (typeof s === 'string') return (styles && styles[s]) || null;
  if (typeof s === 'object') {
    const keys = Object.keys(s);
    if (keys.length === 1 && styles && styles[keys[0]]) return styles[keys[0]];
    return s;
  }
  return null;
}

/** 按层级合并样式：默认样式 < 列样式 < 行样式 < 单元格样式 */
function mergeStyles(...list) {
  let out = null;
  list.forEach((src) => {
    if (!src || typeof src !== 'object') return;
    if (!out) out = {};
    Object.keys(src).forEach((k) => {
      if (k === 'bd' && src.bd && typeof src.bd === 'object') {
        out.bd = Object.assign({}, out.bd || {}, src.bd);
      } else if (src[k] !== undefined) {
        out[k] = src[k];
      }
    });
  });
  return out;
}

/** 解析单元格样式（支持字符串 id、内联对象及行列默认样式继承） */
function resolveStyle(cell, styles, extraLayers) {
  const layers = [];
  if (Array.isArray(extraLayers)) {
    extraLayers.forEach((item) => {
      const obj = lookupStyleObj(item, styles);
      if (obj) layers.push(obj);
    });
  }
  const cellObj = lookupStyleObj(cell && cell.s, styles);
  if (cellObj) layers.push(cellObj);
  return mergeStyles(...layers);
}

/** 富文本片段行内样式（不含单元格外框属性） */
function textRunStyleToCss(ts) {
  if (!ts || typeof ts !== 'object') return '';
  const css = [];
  if (ts.bl === 1 || ts.bl === true) css.push('font-weight:700');
  if (ts.it === 1 || ts.it === true) css.push('font-style:italic');
  const deco = [];
  if (isDecoActive(ts.ul)) deco.push('underline');
  if (isDecoActive(ts.st)) deco.push('line-through');
  if (deco.length) css.push('text-decoration:' + deco.join(' '));
  if (ts.fs) {
    const fs = Number(ts.fs);
    if (isFinite(fs) && fs > 4 && fs <= 120) css.push('font-size:' + Math.round(fs * 1.34) + 'px');
  }
  const ff = safeFont(ts.ff && ts.ff.value ? ts.ff.value : ts.ff);
  if (ff) css.push('font-family:' + formatFontFamilyCss(ff));
  const cl = colorOf(ts.cl);
  if (cl) css.push('color:' + cl);
  const bg = colorOf(ts.bg);
  if (bg) css.push('background-color:' + bg);
  return css.join(';');
}

function escapeWithLineBreaks(text) {
  return esc(text).replace(/\r\n|\r|\n/g, '<br>');
}

/** Univer 富文本段落 p.body → 安全 HTML（支持 dataStream + textRuns 与旧式 r.text 回退） */
function renderRichTextHtml(body, styles) {
  if (!body || typeof body !== 'object') return '';
  const rawStream = typeof body.dataStream === 'string' ? body.dataStream.replace(/[\r\n]+$/, '') : '';
  const runs = Array.isArray(body.textRuns) ? body.textRuns : [];

  if (rawStream) {
    if (!runs.length) return escapeWithLineBreaks(rawStream);
    const sorted = runs.slice().sort((a, b) => Number(a.st ?? a.startIndex ?? 0) - Number(b.st ?? b.startIndex ?? 0));
    let html = '';
    let cursor = 0;
    sorted.forEach((tr) => {
      const st = Math.max(0, Number(tr.st ?? tr.startIndex ?? 0));
      const ed = Math.min(rawStream.length, Number(tr.ed ?? tr.en ?? tr.endIndex ?? 0));
      if (ed <= st) return;
      if (st > cursor) {
        html += escapeWithLineBreaks(rawStream.slice(cursor, st));
      }
      const sliceText = rawStream.slice(st, ed);
      const ts = tr.ts || (tr.tsId && styles && styles[tr.tsId]) || null;
      const css = textRunStyleToCss(ts);
      const inner = escapeWithLineBreaks(sliceText);
      if (ts && ts.va === 2) {
        html += `<sup${css ? ' style="' + css.replace(/"/g, '&quot;') + '"' : ''}>${inner}</sup>`;
      } else if (ts && ts.va === 1) {
        html += `<sub${css ? ' style="' + css.replace(/"/g, '&quot;') + '"' : ''}>${inner}</sub>`;
      } else {
        html += css ? `<span style="${css.replace(/"/g, '&quot;')}">${inner}</span>` : inner;
      }
      cursor = ed;
    });
    if (cursor < rawStream.length) {
      html += escapeWithLineBreaks(rawStream.slice(cursor));
    }
    return html;
  }

  // 回退兼容简写结构 { textRuns: [{ text, ts }] }
  if (runs.length) {
    return runs.map((r) => {
      const txt = r && r.text ? String(r.text) : '';
      if (!txt) return '';
      const css = textRunStyleToCss(r.ts || r.textStyle);
      const inner = escapeWithLineBreaks(txt);
      return css ? `<span style="${css.replace(/"/g, '&quot;')}">${inner}</span>` : inner;
    }).join('');
  }
  return '';
}

/** 单元格纯文本值（供判定换行等与向后兼容） */
function cellPlainValue(cell, style) {
  if (!cell) return '';
  if (cell.p && cell.p.body) {
    if (typeof cell.p.body.dataStream === 'string') {
      return cell.p.body.dataStream.replace(/[\r\n]+$/, '');
    }
    const runs = cell.p.body.textRuns || [];
    const rt = runs.map(r => String(r && r.text ? r.text : '')).join('');
    if (rt) return rt;
  }
  if (cell.v === undefined || cell.v === null) return '';
  if (cell.t === 3 || typeof cell.v === 'boolean') {
    return cell.v ? 'TRUE' : 'FALSE';
  }
  const pattern = style && style.n ? style.n.pattern : '';
  return formatNumber(cell.v, pattern);
}

/** 单元格 HTML 输出 */
function renderCellHtml(cell, style, styles) {
  if (!cell) return '';
  if (cell.p && cell.p.body) {
    const rich = renderRichTextHtml(cell.p.body, styles);
    if (rich) return rich;
  }
  return escapeWithLineBreaks(cellPlainValue(cell, style));
}

/** 样式对象 → 内联 CSS */
function styleToCss(style, cell, plainText) {
  const s = style || {};
  const css = [];
  if (s.bl === 1 || s.bl === true) css.push('font-weight:700');
  if (s.it === 1 || s.it === true) css.push('font-style:italic');
  const deco = [];
  if (isDecoActive(s.ul)) deco.push('underline');
  if (isDecoActive(s.st)) deco.push('line-through');
  if (deco.length) css.push('text-decoration:' + deco.join(' '));
  if (s.fs) {
    const fs = Number(s.fs);
    if (isFinite(fs) && fs > 4 && fs <= 120) css.push('font-size:' + Math.round(fs * 1.34) + 'px');
  }
  const ff = safeFont(s.ff && s.ff.value ? s.ff.value : s.ff);
  if (ff) css.push('font-family:' + formatFontFamilyCss(ff));
  const cl = colorOf(s.cl);
  if (cl) css.push('color:' + cl);
  const bg = colorOf(s.bg);
  if (bg) css.push('background-color:' + bg);

  let ht = H_ALIGN[s.ht];
  if (!ht && cell) {
    if (cell.t === 2) ht = 'right';
    else if (cell.t === 3) ht = 'center';
  }
  if (ht) css.push('text-align:' + ht);

  const vt = V_ALIGN[s.vt];
  if (vt) css.push('vertical-align:' + vt);

  // Univer WrapStrategy: 1=OVERFLOW, 2=CLIP, 3=WRAP
  if (s.tb === 3) {
    css.push('white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere');
  } else if (s.tb === 2) {
    css.push('white-space:nowrap;overflow:hidden;text-overflow:ellipsis');
  } else if (plainText && /\r|\n/.test(plainText)) {
    css.push('white-space:pre-wrap');
  } else if (s.tb === 1) {
    css.push('white-space:nowrap');
  }

  const bd = s.bd || {};
  [['t', 'top'], ['b', 'bottom'], ['l', 'left'], ['r', 'right']].forEach((pair) => {
    const edge = bd[pair[0]];
    if (!edge || !edge.s) return;
    const lineSpec = BORDER_STYLE_MAP[edge.s] || '1px solid';
    const color = colorOf(edge.c) || '#334155';
    css.push(`border-${pair[1]}:${lineSpec} ${color}`);
  });
  return css.join(';');
}

/** 从合并区域的边界单元格补齐左上角单元格缺失的右/下/外框 */
function mergeBoundsBorders(anchorStyle, mergeOrig, cellData, styles) {
  if (!mergeOrig) return anchorStyle;
  const r1 = mergeOrig.startRow;
  const r2 = mergeOrig.endRow;
  const c1 = mergeOrig.startColumn;
  const c2 = mergeOrig.endColumn;
  const base = anchorStyle ? Object.assign({}, anchorStyle, { bd: Object.assign({}, anchorStyle.bd || {}) }) : { bd: {} };
  const getCellStyle = (r, c) => {
    const target = cellData[r] && cellData[r][c];
    return target ? lookupStyleObj(target.s, styles) : null;
  };
  if (!base.bd.t) {
    const s = getCellStyle(r1, c2) || getCellStyle(r1, c1);
    if (s && s.bd && s.bd.t) base.bd.t = s.bd.t;
  }
  if (!base.bd.l) {
    const s = getCellStyle(r2, c1) || getCellStyle(r1, c1);
    if (s && s.bd && s.bd.l) base.bd.l = s.bd.l;
  }
  if (!base.bd.r) {
    const s = getCellStyle(r1, c2) || getCellStyle(r2, c2);
    if (s && s.bd && s.bd.r) base.bd.r = s.bd.r;
  }
  if (!base.bd.b) {
    const s = getCellStyle(r2, c1) || getCellStyle(r2, c2);
    if (s && s.bd && s.bd.b) base.bd.b = s.bd.b;
  }
  return Object.keys(base.bd).length ? base : anchorStyle;
}

/**
 * 渲染一个工作表
 * @param {object} sheet Univer worksheet
 * @param {object} styles doc.styles
 */
function renderSheet(sheet, styles) {
  const cellData = sheet.cellData || {};
  const columnData = sheet.columnData || {};
  const rowData = sheet.rowData || {};
  const mergeList = Array.isArray(sheet.mergeData) ? sheet.mergeData : [];
  const rowKeys = Object.keys(cellData).map(Number).filter(n => isFinite(n));
  const colKeys = [];
  Object.keys(cellData).forEach((rk) => {
    Object.keys(cellData[rk] || {}).forEach((ck) => {
      const c = Number(ck);
      if (isFinite(c) && colKeys.indexOf(c) === -1) colKeys.push(c);
    });
  });

  let maxRow = rowKeys.length ? Math.max.apply(null, rowKeys) : -1;
  let maxCol = colKeys.length ? Math.max.apply(null, colKeys) : -1;
  // 显式设置过宽/高的列与合并区域尾行/尾列也要纳入渲染范围
  Object.keys(columnData).forEach((k) => { const c = Number(k); if (isFinite(c) && c > maxCol) maxCol = c; });
  mergeList.forEach((m) => {
    if (!m) return;
    if (isFinite(m.endRow) && m.endRow > maxRow) maxRow = m.endRow;
    if (isFinite(m.endColumn) && m.endColumn > maxCol) maxCol = m.endColumn;
  });

  const warnings = [];
  let truncated = '';
  if (maxRow + 1 > MAX_RENDER_ROWS) { maxRow = MAX_RENDER_ROWS - 1; truncated = '行'; }
  if (maxCol + 1 > MAX_RENDER_COLS) { maxCol = MAX_RENDER_COLS - 1; truncated += (truncated ? '和' : '') + '列'; }
  if (truncated) warnings.push(`内容较多，仅显示前 ${truncated}`);

  const isRowHidden = r => (rowData[r] || rowData[String(r)] || {}).hd === 1;
  const isColHidden = c => (columnData[c] || columnData[String(c)] || {}).hd === 1;

  // 合并：按可见行列计算跨越数，避免中间隐藏行列导致错列
  const mergeStart = {};
  const mergeSkip = {};
  mergeList.forEach((m) => {
    if (!m) return;
    let firstVisR = -1;
    let visRowSpan = 0;
    for (let r = m.startRow; r <= m.endRow; r++) {
      if (!isRowHidden(r)) {
        if (firstVisR === -1) firstVisR = r;
        visRowSpan++;
      }
    }
    let firstVisC = -1;
    let visColSpan = 0;
    for (let c = m.startColumn; c <= m.endColumn; c++) {
      if (!isColHidden(c)) {
        if (firstVisC === -1) firstVisC = c;
        visColSpan++;
      }
    }
    if (visRowSpan <= 0 || visColSpan <= 0) return;

    mergeStart[firstVisR + ':' + firstVisC] = {
      rowSpan: visRowSpan,
      colSpan: visColSpan,
      orig: m
    };
    for (let r = m.startRow; r <= m.endRow; r++) {
      for (let c = m.startColumn; c <= m.endColumn; c++) {
        if (r === firstVisR && c === firstVisC) continue;
        mergeSkip[r + ':' + c] = 1;
      }
    }
  });

  const colWidth = (c) => {
    const entry = columnData[c] || columnData[String(c)] || {};
    if (entry.hd === 1) return 0;
    return Number(entry.w) || Number(sheet.defaultColumnWidth) || DEFAULT_COL_WIDTH;
  };

  const rowHeaderWidth = Math.max(
    32,
    Math.min(80, Math.round(Number(sheet.rowHeader && sheet.rowHeader.width) || DEFAULT_ROW_HEADER_WIDTH))
  );
  let totalWidth = rowHeaderWidth;
  let colgroupCols = `<col class="sh-row-col" style="width:${rowHeaderWidth}px">`;
  for (let c = 0; c <= maxCol; c++) {
    const w = Math.round(colWidth(c));
    if (!w) continue;
    totalWidth += w;
    colgroupCols += `<col style="width:${w}px">`;
  }

  const noGridClass = sheet.showGridlines === 0 ? ' sh-no-grid' : '';
  let html = `<table class="sh-sheet${noGridClass}" style="width:${totalWidth}px"><colgroup>${colgroupCols}</colgroup>`;
  html += '<thead><tr><th class="sh-corner"></th>';
  for (let c = 0; c <= maxCol; c++) {
    if (isColHidden(c)) continue;
    html += `<th class="sh-col">${esc(colName(c))}</th>`;
  }
  html += '</tr></thead><tbody>';

  const sheetDefaultStyle = sheet.defaultStyle || null;
  let visibleRows = 0;
  for (let r = 0; r <= maxRow; r++) {
    const rowEntry = rowData[r] || rowData[String(r)] || {};
    if (rowEntry.hd === 1) continue;
    const h = Number(rowEntry.h) || Number(sheet.defaultRowHeight) || DEFAULT_ROW_HEIGHT;
    html += `<tr style="height:${Math.round(h)}px"><th class="sh-row">${esc(String(r + 1))}</th>`;
    for (let c = 0; c <= maxCol; c++) {
      if (isColHidden(c)) continue;
      const key = r + ':' + c;
      if (mergeSkip[key]) continue;
      const colEntry = columnData[c] || columnData[String(c)] || {};
      const span = mergeStart[key];
      const cell = (cellData[r] && cellData[r][c]) || (span ? (cellData[span.orig.startRow] && cellData[span.orig.startRow][span.orig.startColumn]) : null) || null;
      let style = resolveStyle(cell, styles, [sheetDefaultStyle, colEntry.s, rowEntry.s]);
      if (span) {
        style = mergeBoundsBorders(style, span.orig, cellData, styles);
      }
      const attrs = [];
      if (span && span.colSpan > 1) attrs.push('colspan="' + span.colSpan + '"');
      if (span && span.rowSpan > 1) attrs.push('rowspan="' + span.rowSpan + '"');
      const plainText = cellPlainValue(cell, style);
      const css = styleToCss(style, cell, plainText);
      if (css) attrs.push('style="' + css.replace(/"/g, '&quot;') + '"');
      const cellHtml = renderCellHtml(cell, style, styles);
      html += `<td${attrs.length ? ' ' + attrs.join(' ') : ''}>${cellHtml}</td>`;
    }
    html += '</tr>';
    visibleRows++;
  }
  html += '</tbody></table>';

  if (!visibleRows) {
    return { html: '<p class="sh-empty">这个工作表是空的。</p>', warnings };
  }
  return { html, warnings };
}

/** 0 基列号 → A / B / … / AA */
function colName(index) {
  let n = index + 1;
  let name = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/**
 * 渲染整个工作簿（只读）
 * @param {object} doc Univer IWorkbookData
 * @param {object} [options] { sheetId }
 * @returns {{ sheets: Array<{id: string, name: string, html: string}>, warnings: string[] }}
 */
function renderWorkbook(doc, options) {
  const o = options || {};
  if (!doc || !doc.sheets || !Array.isArray(doc.sheetOrder) || !doc.sheetOrder.length) {
    throw new Error('表格数据无效');
  }
  const styles = doc.styles || {};
  const warnings = [];
  const sheets = [];
  doc.sheetOrder.forEach((id) => {
    const sheet = doc.sheets[id] || doc.sheets[String(id)];
    if (!sheet) return;
    if (sheet.hidden === 1) return; // 隐藏表不进分享页
    if (o.sheetId && String(id) !== String(o.sheetId)) return;
    const one = renderSheet(sheet, styles);
    (one.warnings || []).forEach((w) => { if (warnings.indexOf(w) === -1) warnings.push(w); });
    sheets.push({ id: String(id), name: String(sheet.name || '未命名工作表'), html: one.html });
  });
  if (!sheets.length) throw new Error('没有可显示的工作表');
  return { sheets, warnings };
}

module.exports = { renderWorkbook, colName, formatNumber, styleToCss, renderRichTextHtml };
