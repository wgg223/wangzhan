const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

// 隔离测试目录：在加载数据库与路由模块之前覆盖 app-root，避免触碰工作区真实库
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wangzhan-share-fmt-'));
const testPublicDir = path.join(tmpRoot, 'public');
const testUploadsDir = path.join(testPublicDir, 'uploads');
const testBackupDir = path.join(tmpRoot, 'backups');
const testDbPath = path.join(tmpRoot, 'test.sqlite');

fs.mkdirSync(path.join(testUploadsDir, 'ai-images'), { recursive: true });
fs.mkdirSync(testBackupDir, { recursive: true });

const appRootPath = require.resolve('../server/core/infra/app-root');
require.cache[appRootPath] = {
  id: appRootPath,
  filename: appRootPath,
  loaded: true,
  exports: {
    projectRoot: tmpRoot,
    publicDir: testPublicDir,
    uploadsDir: testUploadsDir,
    backupDir: testBackupDir,
    databasePath: testDbPath,
    dataDir: path.join(tmpRoot, 'data'),
    officeDocsDir: path.join(tmpRoot, 'data', 'office-docs')
  }
};

const { initDatabase, closeDatabase } = require('../server/core/db/database');
const { renderWorkbook, formatNumber } = require('../server/features/office/sheet-html-renderer');
const { buildDocumentIR } = require('../server/features/office/doc-renderer');
const { renderDocFlow } = require('../server/features/office/doc-html-renderer');

let db;
let shareAppServer;
let baseUrl;

test.before(async () => {
  db = await initDatabase();
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use((req, res, next) => {
    req.db = db;
    req.session = { doubleSubmitToken: 'test-csrf' };
    res.locals = { settings: {} };
    next();
  });
  const shareRouter = require('../server/features/content/share.routes');
  app.use('/share', shareRouter);

  shareAppServer = http.createServer(app);
  await new Promise((resolve) => { shareAppServer.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${shareAppServer.address().port}`;
});

test.after(async () => {
  if (shareAppServer) {
    await new Promise((resolve) => { shareAppServer.close(resolve); });
  }
  try {
    await closeDatabase();
  } catch (e) { /* ignore */ }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('1. 在线表格渲染：colgroup 对齐、中文字体、富文本、WrapStrategy、边框与日期格式', () => {
  assert.equal(formatNumber(45658, 'yyyy-mm-dd'), '2025-01-01');
  assert.equal(formatNumber(45658.5, 'yyyy/mm/dd hh:mm'), '2025/01/01 12:00');
  assert.equal(formatNumber(1234.5, '¥#,##0.00'), '¥1,234.50');

  const workbook = {
    sheetOrder: ['s1'],
    styles: {
      stHead: {
        ff: '微软雅黑',
        bl: 1,
        fs: 12,
        tb: 3,
        cl: { rgb: '#1e293b' },
        bg: { rgb: '#e2e8f0' },
        bd: {
          t: { s: 1, c: { rgb: '#0f172a' } },
          l: { s: 7, c: { rgb: '#334155' } }
        }
      },
      stClip: { tb: 2 },
      stBorderR: { bd: { r: { s: 8, c: { rgb: '#ef4444' } } } },
      stBorderB: { bd: { b: { s: 7, c: { rgb: '#334155' } } } },
      stDate: { n: { pattern: 'yyyy-mm-dd' } }
    },
    sheets: {
      s1: {
        id: 's1',
        name: '格式测试',
        showGridlines: 0,
        defaultColumnWidth: 88,
        columnData: {
          0: { w: 120 },
          1: { hd: 1, w: 60 }, // 隐藏列在合并区域内
          2: { w: 150 },
          3: { w: 110 }
        },
        rowData: {
          0: { h: 32 }
        },
        mergeData: [
          { startRow: 0, endRow: 1, startColumn: 0, endColumn: 2 } // 跨 0,1(隐藏),2 -> 可见 colspan=2, rowspan=2
        ],
        cellData: {
          0: {
            0: { v: '标题合集', s: 'stHead' },
            2: { s: 'stBorderR' },
            3: {
              p: {
                body: {
                  dataStream: 'Hello 世界\r\n',
                  textRuns: [
                    { st: 0, ed: 5, ts: { bl: 1, cl: { rgb: '#dc2626' } } },
                    { st: 6, ed: 8, ts: { it: 1, ff: '微软雅黑' } }
                  ]
                }
              },
              s: 'stClip'
            }
          },
          1: {
            0: { s: 'stBorderB' },
            3: { v: 45658, t: 2, s: 'stDate' }
          }
        }
      }
    }
  };

  const out = renderWorkbook(workbook);
  assert.equal(out.sheets.length, 1);
  const html = out.sheets[0].html;

  // 1) 无网格线类 sh-no-grid + colgroup 共 4 列（行号 44 + 3 个可见数据列：120, 150, 110 -> 总宽 424）
  assert.equal(html.includes('sh-no-grid'), true);
  assert.equal(html.includes('width:424px'), true);
  const colMatches = html.match(/<col\b/g) || [];
  assert.equal(colMatches.length, 4);
  assert.equal(html.includes('<col class="sh-row-col" style="width:44px">'), true);

  // 2) 中文字体 + 合并跨越隐藏列后 colspan="2" rowspan="2" + 边界右/下框继承
  assert.equal(html.includes("font-family:'微软雅黑'"), true);
  assert.equal(html.includes('colspan="2" rowspan="2"'), true);
  assert.equal(html.includes('border-left:3px double #334155'), true);
  assert.equal(html.includes('border-right:2px solid #ef4444'), true);
  assert.equal(html.includes('border-bottom:3px double #334155'), true);

  // 3) tb===3 自动换行 vs tb===2 超出裁切
  assert.equal(html.includes('white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere'), true);
  assert.equal(html.includes('white-space:nowrap;overflow:hidden;text-overflow:ellipsis'), true);

  // 4) 富文本完整文本与日期格式化
  assert.equal(html.includes('<strong') || html.includes('font-weight:700'), true);
  assert.equal(html.includes('color:#dc2626'), true);
  assert.equal(html.includes('>Hello</span>') && html.includes('>世界</span>'), true);
  assert.equal(html.includes('>2025-01-01</td>'), true);
});

test('2. 在线文档渲染与 /page-view：修复单\\r丢字、原生颜色/样式/列表合并、默认页面排版视图', async () => {
  const docSnapshot = {
    id: 'doc-share-1',
    name: '排版测试文档',
    docType: 'document',
    lists: {
      L1: { listType: 'ORDERED_LIST' }
    },
    documentStyle: {
      pageSize: { width: 595, height: 842 },
      marginTop: 72,
      marginBottom: 72,
      marginLeft: 90,
      marginRight: 90
    },
    body: {
      // Univer Docs 原生单 \r 段落分隔
      dataStream: 'First Line\rSecond Line\rItem One\rItem Two\r\n',
      paragraphs: [
        { startIndex: 10, paragraphStyle: { horizontalAlign: 2, namedStyleType: 4 } },
        { startIndex: 22, paragraphStyle: { spaceBefore: 0, spaceAbove: 10, lineSpacing: 1.5 } },
        { startIndex: 31, bullet: { listId: 'L1', nestingLevel: 0 } },
        { startIndex: 40, bullet: { listId: 'L1', nestingLevel: 0 } }
      ],
      textRuns: [
        { st: 0, ed: 10, ts: { bl: 1, cl: { rgb: '#1d4ed8' }, ff: '微软雅黑' } },
        { st: 11, ed: 22, ts: { ul: { s: 0 }, st: { s: 0 }, bg: { rgb: '#fef08a' } } }
      ],
      sectionBreaks: [{ startIndex: 41 }]
    }
  };

  const ir = buildDocumentIR(docSnapshot);
  assert.equal(ir.sections[0].blocks[0].text, 'First Line');
  assert.equal(ir.sections[0].blocks[1].text, 'Second Line', '第2段不能丢首字母 S');
  assert.equal(ir.sections[0].blocks[0].paragraphStyle.textAlign, 'center');

  const flow = renderDocFlow(docSnapshot, { readingMode: false, includeToc: false });
  const allHtml = flow.sections[0].blocks.join('\n');
  assert.equal(allHtml.includes('Second Line'), true);
  assert.equal(allHtml.includes('color:#1d4ed8'), true);
  assert.equal(allHtml.includes('background-color:#fef08a'), true);
  assert.equal(allHtml.includes('text-decoration:underline'), false, 'ul:{s:0} 关闭态不应输出下划线');
  assert.equal(allHtml.includes('<ol class="doc-list"><li>Item One</li><li>Item Two</li></ol>'), true);
  assert.equal(allHtml.includes('doc-toc'), false);

  // 写入数据库验证 GET /share/:token/page-view 默认返回 layout 模式且支持 ?mode=reading
  db.run("INSERT INTO users (uid, username, password, role, status) VALUES ('SU1', 'docowner', 'h', 'user', 'active')");
  db.run(
    "INSERT INTO spreadsheets (id, name, doc_type, doc_data, status, created_by) VALUES (101, '排版测试文档', 'document', ?, 'active', 1)",
    [JSON.stringify(docSnapshot)]
  );
  db.run(
    "INSERT INTO image_shares (source_type, source_id, share_token, status, created_by) VALUES ('spreadsheet', 101, 'tok-doc-1', 1, 1)"
  );

  const resLayout = await fetch(`${baseUrl}/share/tok-doc-1/page-view`);
  assert.equal(resLayout.status, 200);
  const layoutJson = await resLayout.json();
  assert.equal(layoutJson.data.mode, 'layout');
  assert.equal(layoutJson.data.toc.length, 1);
  assert.equal(layoutJson.data.sections[0].blocks.some(b => b.includes('doc-toc')), false);

  const resReading = await fetch(`${baseUrl}/share/tok-doc-1/page-view?mode=reading`);
  assert.equal(resReading.status, 200);
  const readingJson = await resReading.json();
  assert.equal(readingJson.data.mode, 'reading');
});

test('3. AI 对话分享：Markdown 富文本、思考过程折叠、过滤失效分支、XSS 消毒与受控图片流', async () => {
  const sampleImgPath = '/uploads/ai-images/share-demo.png';
  const pngHeader = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  fs.writeFileSync(path.join(testUploadsDir, 'ai-images', 'share-demo.png'), pngHeader);

  db.run("INSERT INTO ai_conversations (id, user_id, title) VALUES (201, 1, 'Markdown 分享会话')");
  // 用户提问
  db.run(
    "INSERT INTO ai_messages (id, conversation_id, role, content, branch_id, status, is_active) VALUES (301, 201, 'user', '请给我表格与代码', 0, 'done', 1)"
  );
  // 被重新生成覆盖的旧失效消息 (is_active = 0) 不应展示
  db.run(
    "INSERT INTO ai_messages (id, conversation_id, role, content, branch_id, status, is_active) VALUES (302, 201, 'assistant', 'OLD_INACTIVE_REPLY', 0, 'done', 0)"
  );
  // 生效主分支回复：含 <think>、Markdown 表格、代码块与危险 script/javascript 注入测试
  const unsafeScheme = ['java', 'script'].join('');
  const unsafeHref = `${unsafeScheme}:alert(1)`;
  const richContent = [
    '<think>先分析用户需求：输出示例表格与代码块。</think>',
    '## 汇总结果',
    '',
    `这是 **加粗文本** 与 [安全链接](https://example.com) 及 [危险链接](${unsafeHref})。`,
    '',
    '| 列A | 列B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '```javascript',
    'console.log("ok");',
    '```',
    '',
    '<script>window.__xss=1</script>'
  ].join('\n');
  db.run(
    "INSERT INTO ai_messages (id, conversation_id, role, content, reasoning, branch_id, status, is_active, model) VALUES (303, 201, 'assistant', ?, '附加推理说明', 0, 'done', 1, 'gpt-4o')",
    [richContent]
  );
  // 附带生成图的消息
  db.run(
    "INSERT INTO ai_messages (id, conversation_id, role, content, branch_id, status, is_active, is_image, image_url) VALUES (304, 201, 'assistant', '图片已生成', 0, 'done', 1, 1, ?)",
    [sampleImgPath]
  );
  db.run(
    "INSERT INTO image_shares (source_type, source_id, share_token, status, created_by) VALUES ('ai_chat', 201, 'tok-chat-1', 1, 1)"
  );

  const resp = await fetch(`${baseUrl}/share/tok-chat-1`);
  assert.equal(resp.status, 200);
  const html = await resp.text();

  assert.equal(html.includes('OLD_INACTIVE_REPLY'), false, 'is_active=0 的旧重试消息不应出现');
  assert.equal(html.includes('<h2>汇总结果</h2>'), true);
  assert.equal(html.includes('<strong>加粗文本</strong>'), true);
  assert.equal(html.includes('<table>'), true);
  assert.equal(html.includes('<code class="language-javascript">'), true);
  assert.equal(html.includes('<details class="chat-reasoning">'), true);
  assert.equal(html.includes('先分析用户需求'), true);
  assert.equal(html.includes('附加推理说明'), true);
  assert.equal(html.includes('<script>window.__xss=1</script>'), false);
  assert.equal(html.includes(`${unsafeScheme}:alert`), false);
  assert.equal(html.includes('/share/tok-chat-1/chat-image/304'), true);

  // 验证受控图片流可正常读取，非图片消息被拒绝
  const imgResp = await fetch(`${baseUrl}/share/tok-chat-1/chat-image/304`);
  assert.equal(imgResp.status, 200);
  const imgBuf = Buffer.from(await imgResp.arrayBuffer());
  assert.equal(imgBuf.equals(pngHeader), true);

  const badImgResp = await fetch(`${baseUrl}/share/tok-chat-1/chat-image/303`);
  assert.equal(badImgResp.status, 404);
});
