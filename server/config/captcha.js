/**
 * 图形验证码模块
 * 使用纯服务端 SVG + crypto 安全随机生成多元化图形验证码：
 *   1. text        — 增强扭曲字符（向后兼容 generateCaptcha / generateTextCaptcha）
 *   2. slider      — 滑块拼图缺口（场景底图 + 独立拼图块）
 *   3. click_order — 图形顺序点选（随机位置/角度汉字按序点击）
 *   4. rotate      — 图形角度旋转校准（矢量图形正向朝上）
 *   5. visual_math — 视觉图形计数/路径运算（无明文文本节点，抗正则解析）
 */
const crypto = require('crypto');
const svgCaptcha = require('svg-captcha');

const CAPTCHA_TYPES = ['text', 'slider', 'click_order', 'rotate', 'visual_math'];

const CLICK_CHAR_POOL = [
  '樱', '星', '月', '云', '风', '羽', '光', '梦',
  '花', '雪', '海', '岚', '晴', '影', '铃', '汐',
  '晨', '霜', '萤', '墨', '歌', '韵', '泉', '锦'
];

const TEXT_PALETTES = [
  ['#fdf2f8', '#f3e8ff', '#ec4899', '#8b5cf6'],
  ['#eff6ff', '#f5f3ff', '#3b82f6', '#7c3aed'],
  ['#fff1f2', '#fdf4ff', '#f43f5e', '#a855f7'],
  ['#f0f9ff', '#fdf2f8', '#0284c7', '#db2777']
];

const CLICK_COLORS = ['#db2777', '#7c3aed', '#2563eb', '#059669', '#d97706', '#e11d48'];

function randInt(min, max) {
  return crypto.randomInt(min, max + 1);
}

function pickRandom(arr) {
  return arr[crypto.randomInt(0, arr.length)];
}

function shuffleArray(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

/**
 * 生成 SVG 图形验证码（向后兼容入口）
 * @returns {{ data: string, text: string }}
 */
function generateCaptcha(options) {
  return generateTextCaptcha(options);
}

/**
 * 生成增强扭曲字符 SVG 验证码
 * @param {Object} [options]
 * @param {number} [options.size] - 字符长度，默认 4（支持 4-5）
 * @returns {{ data: string, text: string }}
 */
function generateTextCaptcha(options) {
  const opts = options || {};
  const size = opts.size ? Math.min(6, Math.max(4, Number(opts.size) || 4)) : 4;
  const palette = pickRandom(TEXT_PALETTES);
  const captcha = svgCaptcha.create({
    size,
    width: 140,
    height: 46,
    fontSize: 40,
    charPreset: 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789',
    color: true,
    noise: 3,
    background: palette[0]
  });

  // 注入柔和渐变底纹与额外贝塞尔干扰线，提升抗 OCR 能力
  const uid = crypto.randomBytes(4).toString('hex');
  const cx1 = randInt(15, 55);
  const cy1 = randInt(8, 38);
  const cx2 = randInt(85, 125);
  const cy2 = randInt(8, 38);
  const extraLayer =
    `<defs><linearGradient id="tg_${uid}" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0%" stop-color="${palette[0]}"/>` +
    `<stop offset="100%" stop-color="${palette[1]}"/>` +
    `</linearGradient></defs>` +
    `<rect width="140" height="46" fill="url(#tg_${uid})" rx="6"/>` +
    `<path d="M 4 ${randInt(10, 36)} Q ${cx1} ${cy1} 70 ${randInt(10, 36)} T 136 ${randInt(10, 36)}" fill="none" stroke="${palette[2]}" stroke-opacity="0.28" stroke-width="1.5"/>` +
    `<path d="M 4 ${randInt(10, 36)} Q ${cx2} ${cy2} 136 ${randInt(10, 36)}" fill="none" stroke="${palette[3]}" stroke-opacity="0.24" stroke-width="1.2"/>`;

  const enhancedData = String(captcha.data || '').replace(
    /(<svg[^>]*>)/i,
    '$1' + extraLayer
  );

  return {
    data: enhancedData,
    text: captcha.text
  };
}

/**
 * 构造拼图轮廓路径（相对于 (ox, oy) 坐标，主体尺寸 size x size，凸耳半径 tab）
 */
function buildPuzzlePath(ox, oy, size) {
  const tab = 7;
  const third = Math.round(size / 3);
  const mid = Math.round(size / 2);
  const right = ox + size;
  const bottom = oy + size;
  // 顶边向右、右边凸耳向外、底边凹槽向内、左边封闭
  return [
    `M ${ox} ${oy}`,
    `L ${right} ${oy}`,
    `L ${right} ${oy + third}`,
    `C ${right + tab} ${oy + third - 3}, ${right + tab} ${oy + size - third + 3}, ${right} ${oy + size - third}`,
    `L ${right} ${bottom}`,
    `L ${ox + size - third} ${bottom}`,
    `C ${ox + size - third + 3} ${bottom - tab}, ${ox + third - 3} ${bottom - tab}, ${ox + third} ${bottom}`,
    `L ${ox} ${bottom}`,
    `L ${ox} ${oy + mid + 6}`,
    `C ${ox + tab} ${oy + mid + 4}, ${ox + tab} ${oy + mid - 4}, ${ox} ${oy + mid - 6}`,
    'Z'
  ].join(' ');
}

/**
 * 生成滑块拼图验证码（纯服务端 SVG 场景 + 独立拼图块）
 */
function generateSliderCaptcha() {
  const width = 300;
  const height = 150;
  const pieceSize = 44;
  const pad = 10; // 凸耳预留空间
  const targetX = randInt(96, 232);
  const targetY = randInt(24, 86);
  const uid = crypto.randomBytes(4).toString('hex');
  const palette = pickRandom(TEXT_PALETTES);

  // 生成随机几何风景背景层（主图与拼图块共用，保证纹理严丝合缝对齐）
  const sunX = randInt(40, 260);
  const sunY = randInt(25, 65);
  const waveY1 = randInt(82, 108);
  const waveY2 = randInt(106, 128);
  const decoShapes = [];
  for (let i = 0; i < 7; i++) {
    const sx = randInt(18, width - 18);
    const sy = randInt(16, height - 16);
    const sr = randInt(6, 22);
    const sc = i % 2 === 0 ? palette[2] : palette[3];
    const op = (0.14 + (i % 3) * 0.07).toFixed(2);
    decoShapes.push(`<circle cx="${sx}" cy="${sy}" r="${sr}" fill="${sc}" fill-opacity="${op}"/>`);
  }
  const sceneBody =
    `<rect width="${width}" height="${height}" fill="url(#sbg_${uid})"/>` +
    `<circle cx="${sunX}" cy="${sunY}" r="24" fill="#fde68a" fill-opacity="0.72"/>` +
    `<path d="M0 ${waveY1} Q 75 ${waveY1 - 26} 150 ${waveY1} T 300 ${waveY1} L 300 ${height} L 0 ${height} Z" fill="${palette[3]}" fill-opacity="0.22"/>` +
    `<path d="M0 ${waveY2} Q 90 ${waveY2 - 20} 180 ${waveY2} T 300 ${waveY2} L 300 ${height} L 0 ${height} Z" fill="${palette[2]}" fill-opacity="0.26"/>` +
    decoShapes.join('') +
    `<path d="M 12 ${randInt(20, 60)} Q 150 ${randInt(70, 130)} 288 ${randInt(20, 70)}" fill="none" stroke="#ffffff" stroke-opacity="0.4" stroke-width="1.5" stroke-dasharray="5 4"/>`;

  const holePath = buildPuzzlePath(targetX, targetY, pieceSize);
  const bgSvg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
    `<defs><linearGradient id="sbg_${uid}" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0%" stop-color="${palette[0]}"/><stop offset="55%" stop-color="${palette[1]}"/><stop offset="100%" stop-color="#e0e7ff"/>` +
    `</linearGradient></defs>` +
    sceneBody +
    `<path d="${holePath}" fill="rgba(15, 23, 42, 0.42)" stroke="rgba(255, 255, 255, 0.85)" stroke-width="1.6"/>` +
    `</svg>`;

  const pieceBox = pieceSize + pad * 2;
  const piecePathLocal = buildPuzzlePath(pad, pad, pieceSize);
  const shiftX = pad - targetX;
  const shiftY = pad - targetY;
  const pieceSvg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${pieceBox} ${pieceBox}" width="${pieceBox}" height="${pieceBox}">` +
    `<defs>` +
    `<linearGradient id="sbg_${uid}" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0%" stop-color="${palette[0]}"/><stop offset="55%" stop-color="${palette[1]}"/><stop offset="100%" stop-color="#e0e7ff"/>` +
    `</linearGradient>` +
    `<clipPath id="pclip_${uid}"><path d="${piecePathLocal}"/></clipPath>` +
    `</defs>` +
    `<g clip-path="url(#pclip_${uid})"><g transform="translate(${shiftX}, ${shiftY})">${sceneBody}</g></g>` +
    `<path d="${piecePathLocal}" fill="none" stroke="#ffffff" stroke-width="2"/>` +
    `<path d="${piecePathLocal}" fill="none" stroke="rgba(15, 23, 42, 0.25)" stroke-width="0.8"/>` +
    `</svg>`;

  return {
    type: 'slider',
    prompt: '向右拖动滑块填充拼图缺口',
    width,
    height,
    pieceSize,
    pad,
    y: targetY - pad,
    bgSvg,
    pieceSvg,
    secret: {
      targetX: targetX - pad,
      tolerance: 8
    }
  };
}

/**
 * 生成图形顺序点选验证码
 */
function generateClickOrderCaptcha() {
  const width = 300;
  const height = 160;
  const uid = crypto.randomBytes(4).toString('hex');
  const palette = pickRandom(TEXT_PALETTES);
  const chars = shuffleArray(CLICK_CHAR_POOL).slice(0, 6);

  // 防重叠放置 6 个汉字
  const placed = [];
  for (let i = 0; i < chars.length; i++) {
    let px = 40;
    let py = 45;
    for (let attempt = 0; attempt < 40; attempt++) {
      const cx = randInt(34, width - 34);
      const cy = randInt(36, height - 30);
      const tooClose = placed.some((p) => {
        const dx = p.x - cx;
        const dy = p.y - cy;
        return dx * dx + dy * dy < 52 * 52;
      });
      if (!tooClose || attempt === 39) {
        px = cx;
        py = cy;
        break;
      }
    }
    placed.push({
      char: chars[i],
      x: px,
      y: py,
      angle: randInt(-28, 28),
      size: randInt(23, 27),
      color: CLICK_COLORS[i % CLICK_COLORS.length]
    });
  }

  const targetItems = shuffleArray(placed).slice(0, 3);
  const targets = targetItems.map((item) => item.char);

  const noise = [];
  for (let i = 0; i < 6; i++) {
    noise.push(
      `<line x1="${randInt(5, width - 5)}" y1="${randInt(5, height - 5)}" ` +
      `x2="${randInt(5, width - 5)}" y2="${randInt(5, height - 5)}" ` +
      `stroke="${palette[i % 2 === 0 ? 2 : 3]}" stroke-opacity="0.22" stroke-width="1.3"/>`
    );
  }
  for (let i = 0; i < 12; i++) {
    noise.push(
      `<circle cx="${randInt(10, width - 10)}" cy="${randInt(10, height - 10)}" r="${randInt(2, 4)}" ` +
      `fill="${palette[i % 2 === 0 ? 2 : 3]}" fill-opacity="0.18"/>`
    );
  }

  const glyphs = placed.map((item) => {
    return `<g transform="translate(${item.x}, ${item.y}) rotate(${item.angle})">` +
      `<text x="0" y="0" text-anchor="middle" dominant-baseline="central" ` +
      `font-size="${item.size}" font-weight="700" font-family="PingFang SC, Microsoft YaHei, sans-serif" ` +
      `fill="${item.color}" stroke="#ffffff" stroke-width="0.6" paint-order="stroke">${item.char}</text>` +
      `</g>`;
  }).join('');

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
    `<defs><linearGradient id="ck_${uid}" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0%" stop-color="${palette[0]}"/><stop offset="100%" stop-color="${palette[1]}"/>` +
    `</linearGradient></defs>` +
    `<rect width="${width}" height="${height}" fill="url(#ck_${uid})" rx="10"/>` +
    noise.join('') +
    glyphs +
    `</svg>`;

  return {
    type: 'click_order',
    prompt: `请依次点击：${targets.join(' → ')}`,
    width,
    height,
    svg,
    targets,
    secret: {
      points: targetItems.map((item) => ({
        char: item.char,
        x: item.x,
        y: item.y,
        r: 26
      }))
    }
  };
}

/**
 * 生成图形旋转校准验证码（纯矢量方向图标，正向朝上即为目标）
 */
function generateRotateCaptcha() {
  const size = 156;
  const uid = crypto.randomBytes(4).toString('hex');
  const initialAngle = randInt(55, 305);

  // 4 种方向特征极为清晰的矢量图标（正向均严格朝正上方 12 点钟方向）
  const emblems = [
    {
      name: '火箭',
      body:
        '<path d="M78 24 C92 42 96 68 92 94 L64 94 C60 68 64 42 78 24 Z" fill="#ec4899"/>' +
        '<path d="M78 24 C84 36 86 50 86 64 L70 64 C70 50 72 36 78 24 Z" fill="#fbcfe8"/>' +
        '<circle cx="78" cy="58" r="8" fill="#ffffff" stroke="#8b5cf6" stroke-width="3"/>' +
        '<path d="M64 78 L48 98 L65 94 Z" fill="#8b5cf6"/>' +
        '<path d="M92 78 L108 98 L91 94 Z" fill="#8b5cf6"/>' +
        '<path d="M70 96 L78 122 L86 96 Z" fill="#f59e0b"/>'
    },
    {
      name: '指南针箭头',
      body:
        '<polygon points="78,22 98,86 78,74 58,86" fill="#ec4899"/>' +
        '<polygon points="78,134 94,90 78,98 62,90" fill="#cbd5e1"/>' +
        '<circle cx="78" cy="78" r="8" fill="#8b5cf6" stroke="#ffffff" stroke-width="2.5"/>'
    },
    {
      name: '小树',
      body:
        '<rect x="71" y="96" width="14" height="30" rx="4" fill="#92400e"/>' +
        '<polygon points="78,24 106,66 50,66" fill="#34d399"/>' +
        '<polygon points="78,44 114,98 42,98" fill="#10b981"/>' +
        '<circle cx="78" cy="24" r="5" fill="#fbbf24"/>'
    },
    {
      name: '帆船',
      body:
        '<path d="M76 26 L76 96 L44 96 Z" fill="#f472b6"/>' +
        '<path d="M80 34 L112 96 L80 96 Z" fill="#8b5cf6"/>' +
        '<path d="M36 102 L120 102 L106 122 L50 122 Z" fill="#475569"/>'
    }
  ];

  const chosen = pickRandom(emblems);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">` +
    `<defs><radialGradient id="rt_${uid}" cx="50%" cy="45%" r="55%">` +
    `<stop offset="0%" stop-color="#fdf2f8"/><stop offset="100%" stop-color="#ede9fe"/>` +
    `</radialGradient></defs>` +
    `<circle cx="78" cy="78" r="74" fill="url(#rt_${uid})" stroke="#f9a8d4" stroke-width="2"/>` +
    `<circle cx="78" cy="78" r="62" fill="none" stroke="#c4b5fd" stroke-width="1" stroke-dasharray="4 4"/>` +
    chosen.body +
    `</svg>`;

  return {
    type: 'rotate',
    prompt: `拖动滑块将${chosen.name}旋转至正向朝上`,
    size,
    svg,
    initialAngle,
    secret: {
      initialAngle,
      tolerance: 15
    }
  };
}

/**
 * 用纯矢量折线路径绘制数字与运算符（0-9, +, -, =, ?），完全无 <text> 节点，杜绝正则提取
 */
const VECTOR_GLYPHS = {
  '0': 'M2,2 L14,2 L14,26 L2,26 Z',
  '1': 'M9,2 L9,26 M5,6 L9,2',
  '2': 'M2,2 L14,2 L14,14 L2,14 L2,26 L14,26',
  '3': 'M2,2 L14,2 L14,26 L2,26 M4,14 L14,14',
  '4': 'M2,2 L2,14 L14,14 M14,2 L14,26',
  '5': 'M14,2 L2,2 L2,14 L14,14 L14,26 L2,26',
  '6': 'M14,2 L2,2 L2,26 L14,26 L14,14 L2,14',
  '7': 'M2,2 L14,2 L8,26',
  '8': 'M2,2 L14,2 L14,26 L2,26 Z M2,14 L14,14',
  '9': 'M14,26 L14,2 L2,2 L2,14 L14,14',
  '+': 'M8,6 L8,22 M1,14 L15,14',
  '-': 'M2,14 L14,14',
  '=': 'M2,10 L14,10 M2,18 L14,18',
  '?': 'M3,6 C3,1 13,1 13,7 C13,11 8,12 8,16 M8,22 L8,25'
};

/**
 * 生成矢量路径算术题（无明文文本节点）
 */
function generatePathArithmeticCaptcha(width, height, uid) {
  const a = randInt(2, 18);
  const b = randInt(1, 14);
  const isAdd = crypto.randomInt(0, 2) === 0;
  const left = isAdd ? a : Math.max(a, b);
  const right = isAdd ? b : Math.min(a, b);
  const answer = isAdd ? left + right : left - right;
  const expr = `${left}${isAdd ? '+' : '-'}${right}=?`;

  const chars = expr.split('');
  const stepX = Math.floor((width - 28) / chars.length);
  const glyphPaths = chars.map((ch, idx) => {
    const d = VECTOR_GLYPHS[ch] || '';
    const gx = 16 + idx * stepX + randInt(-2, 2);
    const gy = randInt(28, 36);
    const rot = randInt(-10, 10);
    const color = CLICK_COLORS[idx % CLICK_COLORS.length];
    return `<g transform="translate(${gx}, ${gy}) rotate(${rot}) scale(1.05)">` +
      `<path d="${d}" fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>` +
      `</g>`;
  }).join('');

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
    `<defs><linearGradient id="va_${uid}" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0%" stop-color="#fdf2f8"/><stop offset="100%" stop-color="#ede9fe"/>` +
    `</linearGradient></defs>` +
    `<rect width="${width}" height="${height}" fill="url(#va_${uid})" rx="8"/>` +
    `<path d="M 8 ${randInt(14, 78)} Q 130 ${randInt(10, 86)} ${width - 8} ${randInt(14, 78)}" fill="none" stroke="#ec4899" stroke-opacity="0.22" stroke-width="1.6"/>` +
    `<path d="M 10 ${randInt(18, 76)} Q 130 ${randInt(12, 84)} ${width - 10} ${randInt(18, 76)}" fill="none" stroke="#8b5cf6" stroke-opacity="0.2" stroke-width="1.4"/>` +
    glyphPaths +
    `</svg>`;

  return {
    type: 'visual_math',
    prompt: '请计算图中算式的结果（输入数字）',
    width,
    height,
    svg,
    secret: {
      answer: String(answer)
    }
  };
}

/**
 * 生成视觉图形计数/路径运算验证码（无明文表达式文本，防脚本正则解析）
 */
function generateVisualMathCaptcha() {
  const width = 260;
  const height = 96;
  const uid = crypto.randomBytes(4).toString('hex');

  if (crypto.randomInt(0, 2) === 0) {
    return generatePathArithmeticCaptcha(width, height, uid);
  }
  return generateShapeCountCaptcha(width, height, uid);
}

/**
 * 视觉图形计数题：在干扰画布中绘制多种颜色/形状图标，要求数出目标图标数量
 */
function generateShapeCountCaptcha(width, height, uid) {
  const specs = [
    { key: 'star', label: '粉色五角星', color: '#ec4899' },
    { key: 'diamond', label: '紫色菱形', color: '#8b5cf6' },
    { key: 'circle', label: '蓝色圆点', color: '#3b82f6' }
  ];
  const targetSpec = pickRandom(specs);
  const targetCount = randInt(2, 5);
  const items = [];
  for (let i = 0; i < targetCount; i++) items.push(targetSpec);
  const totalCount = targetCount + randInt(3, 5);
  while (items.length < totalCount) {
    const other = pickRandom(specs.filter((s) => s.key !== targetSpec.key));
    items.push(other);
  }

  const placed = [];
  const shuffled = shuffleArray(items);
  for (let i = 0; i < shuffled.length; i++) {
    let px = 30;
    let py = 30;
    for (let attempt = 0; attempt < 30; attempt++) {
      const cx = randInt(24, width - 24);
      const cy = randInt(22, height - 22);
      const clash = placed.some((p) => (p.x - cx) ** 2 + (p.y - cy) ** 2 < 30 * 30);
      if (!clash || attempt === 29) {
        px = cx;
        py = cy;
        break;
      }
    }
    placed.push({ spec: shuffled[i], x: px, y: py, rot: randInt(-25, 25) });
  }

  const shapesSvg = placed.map(({ spec, x, y, rot }) => {
    if (spec.key === 'star') {
      return `<g transform="translate(${x}, ${y}) rotate(${rot})">` +
        `<polygon points="0,-11 3,-3 11,-3 5,2 7,10 0,5 -7,10 -5,2 -11,-3 -3,-3" fill="${spec.color}" stroke="#fff" stroke-width="1"/>` +
        `</g>`;
    }
    if (spec.key === 'diamond') {
      return `<g transform="translate(${x}, ${y}) rotate(${rot})">` +
        `<polygon points="0,-11 10,0 0,11 -10,0" fill="${spec.color}" stroke="#fff" stroke-width="1"/>` +
        `</g>`;
    }
    return `<circle cx="${x}" cy="${y}" r="9" fill="${spec.color}" stroke="#fff" stroke-width="1.2"/>`;
  }).join('');

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` +
    `<defs><linearGradient id="vm_${uid}" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0%" stop-color="#fdf2f8"/><stop offset="100%" stop-color="#ede9fe"/>` +
    `</linearGradient></defs>` +
    `<rect width="${width}" height="${height}" fill="url(#vm_${uid})" rx="8"/>` +
    `<line x1="8" y1="${randInt(15, 80)}" x2="${width - 8}" y2="${randInt(15, 80)}" stroke="#f472b6" stroke-opacity="0.22" stroke-width="1.5"/>` +
    `<line x1="12" y1="${randInt(15, 80)}" x2="${width - 12}" y2="${randInt(15, 80)}" stroke="#8b5cf6" stroke-opacity="0.2" stroke-width="1.2"/>` +
    shapesSvg +
    `</svg>`;

  return {
    type: 'visual_math',
    prompt: `请数出图中有几个「${targetSpec.label}」（输入数字）`,
    width,
    height,
    svg,
    secret: {
      answer: String(targetCount)
    }
  };
}

/**
 * 按类型生成完整安全验证挑战
 * @param {string} type
 */
function generateChallengeByType(type) {
  switch (type) {
    case 'slider':
      return generateSliderCaptcha();
    case 'click_order':
      return generateClickOrderCaptcha();
    case 'rotate':
      return generateRotateCaptcha();
    case 'visual_math':
      return generateVisualMathCaptcha();
    case 'text':
    default: {
      const textCap = generateTextCaptcha({ size: randInt(4, 5) });
      return {
        type: 'text',
        prompt: '请输入图中的字符（不区分大小写）',
        width: 140,
        height: 46,
        svg: textCap.data,
        secret: {
          answer: textCap.text
        }
      };
    }
  }
}

/**
 * 验证用户输入的文本验证码是否正确（不区分大小写）
 * @param {string} userInput
 * @param {string} captchaText
 * @returns {boolean}
 */
function verifyCaptcha(userInput, captchaText) {
  if (!userInput || !captchaText) return false;
  return String(userInput).trim().toUpperCase() === String(captchaText).trim().toUpperCase();
}

module.exports = {
  CAPTCHA_TYPES,
  generateCaptcha,
  generateTextCaptcha,
  generateSliderCaptcha,
  generateClickOrderCaptcha,
  generateRotateCaptcha,
  generateVisualMathCaptcha,
  generateChallengeByType,
  verifyCaptcha
};
