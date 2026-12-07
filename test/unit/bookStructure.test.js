const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

/**
 * 书籍结构服务测试。
 *
 * 跳转功能依赖三件事：总行数、按折行宽度算出的显示行总数、章节所在行。
 * 这里用一本构造出来的小书验证：
 * 1. 章节页码与「按页码跳转」用同一套显示行口径，不会出现章节页和页码不一致；
 * 2. positionAtRow 能把显示行精确映射回「源行 + 行内段序号」，长行中间也能定位；
 * 3. epub 还没有缓存正文时返回 needsParse，不抛异常。
 */

const vscodeStub = {
  StatusBarAlignment: { Left: 1, Right: 2 },
  ProgressLocation: { Notification: 15 },
  ThemeColor: class ThemeColor {
    constructor(id) {
      this.id = id;
    }
  },
  Position: class Position {
    constructor(line, character) {
      this.line = line;
      this.character = character;
    }
  },
  Range: class Range {
    constructor(start, end) {
      this.start = start;
      this.end = end;
    }
  },
  Uri: { file: (filePath) => ({ fsPath: filePath }) },
  window: {
    activeTextEditor: null,
    createTextEditorDecorationType: () => ({ dispose: () => {} }),
    createStatusBarItem: () => ({ text: '', tooltip: '', show: () => {}, hide: () => {}, dispose: () => {} }),
    onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
    showInformationMessage: () => Promise.resolve(),
    showErrorMessage: () => {},
    showWarningMessage: () => Promise.resolve(),
    withProgress: async (_options, task) => task(),
  },
  workspace: {
    getConfiguration: () => ({ get: () => undefined, update: async () => {} }),
    onDidChangeConfiguration: () => ({ dispose: () => {} }),
  },
};

const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'vscode') return vscodeStub;
  return originalLoad.apply(this, arguments);
};

const { getBookStructure, positionForRow } = require('../../src/services/bookStructure');
const { splitBookContent } = require('../../src/utils/bookText');
const { wrapText } = require('../../src/utils/textWrap');

const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workchill-jump-'));

// 宽度 20（半角）= 10 个汉字一行
const WIDTH = 20;
// 每页 2 个显示行
const PER_PAGE = 2;

// 第 2 行是 23 个汉字的长行，按宽度 20 会折成 3 段
const longLine = '零一二三四五六七八九十甲乙丙丁戊己庚辛壬癸天地人';
const bookLines = [
  '第一章 风起', // 0
  '', // 1（空行占一个显示行）
  longLine, // 2 → 3 个显示行
  '第二章 落雨', // 3
  '短句一', // 4
  '第三章 终章', // 5
  '尾', // 6
];

const bookPath = path.join(workspaceRoot, '结构测试.txt');
fs.writeFileSync(bookPath, `${bookLines.join('\n')}\n`, 'utf-8');

test('统计总行数与显示行数', () => {
  const structure = getBookStructure(bookPath, { width: WIDTH, perPage: PER_PAGE });

  assert.equal(structure.needsParse, false);
  assert.equal(structure.totalLines, bookLines.length);
  // 7 个源行：5 个普通行 + 1 个空行 + 长行的 3 段 = 9 个显示行
  assert.equal(structure.totalRows, 9);
  assert.equal(structure.totalPages, 5);
  assert.equal(structure.perPage, PER_PAGE);
  assert.equal(structure.lineWidth, WIDTH);
});

test('章节列表带出标题、源行号与所在页码', () => {
  const structure = getBookStructure(bookPath, { width: WIDTH, perPage: PER_PAGE });
  const chapters = structure.chapters.map((item) => ({
    title: item.title,
    line: item.line,
    page: item.page,
  }));

  assert.deepEqual(chapters, [
    { title: '第一章 风起', line: 0, page: 1 },
    // 第 2 章之前已占 5 个显示行，第 5 个显示行属于第 3 页
    { title: '第二章 落雨', line: 3, page: 3 },
    // 第 3 章之前已占 7 个显示行
    { title: '第三章 终章', line: 5, page: 4 },
  ]);
});

test('显示行能精确映射到源行与行内段序号', () => {
  const structure = getBookStructure(bookPath, { width: WIDTH, perPage: PER_PAGE });

  // 第 0 个显示行就是第 0 行的第 1 段
  assert.deepEqual(structure.positionAtRow(0), { line: 0, segment: 0 });
  // 第 1 个显示行是空行
  assert.deepEqual(structure.positionAtRow(1), { line: 1, segment: 0 });
  // 第 3、4 个显示行落在长行的第 2、3 段
  assert.deepEqual(structure.positionAtRow(3), { line: 2, segment: 1 });
  assert.deepEqual(structure.positionAtRow(4), { line: 2, segment: 2 });
  // 超出总显示行数时夹到最后一个显示行
  assert.deepEqual(structure.positionAtRow(999), { line: 6, segment: 0 });
});

test('每个显示行都能反解出真实存在的分段，不漏也不重', () => {
  const structure = getBookStructure(bookPath, { width: WIDTH, perPage: PER_PAGE });

  const rows = [];
  for (let row = 0; row < structure.totalRows; row += 1) {
    const position = structure.positionAtRow(row);
    const segments = wrapText(bookLines[position.line], WIDTH);
    // 段序号必须落在该行实际折出来的范围内
    assert.ok(position.segment >= 0 && position.segment < segments.length);
    rows.push(segments[position.segment]);
  }

  // 把所有显示行按顺序拼起来，应等于原文去掉换行后的内容
  const expected = bookLines.join('');
  assert.equal(rows.join(''), expected);
});

test('positionForRow 与 structure.positionAtRow 结果一致', () => {
  const structure = getBookStructure(bookPath, { width: WIDTH, perPage: PER_PAGE });
  const lines = splitBookContent(fs.readFileSync(bookPath, 'utf-8'));

  for (let row = 0; row < structure.totalRows; row += 1) {
    const viaIndex = positionForRow({ lines }, { cumulative: buildCumulative(lines), totalRows: structure.totalRows }, row);
    assert.deepEqual(viaIndex, structure.positionAtRow(row));
  }
});

/**
 * 测试内部用：按同一宽度重建显示行累计表。
 * @param {string[]} lines 源行数组
 * @returns {Uint32Array} 累计显示行数
 */
function buildCumulative(lines) {
  const cumulative = new Uint32Array(lines.length);
  let sum = 0;
  for (let i = 0; i < lines.length; i += 1) {
    sum += wrapText(lines[i], WIDTH).length;
    cumulative[i] = sum;
  }
  return cumulative;
}

test('epub 还没有缓存正文时返回 needsParse，而不是抛异常', () => {
  const epubPath = path.join(workspaceRoot, '还没解析.epub');
  fs.writeFileSync(epubPath, 'fake', 'utf-8');

  const structure = getBookStructure(epubPath, { width: WIDTH, perPage: PER_PAGE });

  assert.equal(structure.needsParse, true);
  assert.equal(structure.totalPages, 1);
  assert.deepEqual(structure.chapters, []);
});

test('书籍路径不存在时返回 null', () => {
  assert.equal(getBookStructure(path.join(workspaceRoot, '不存在.txt')), null);
});
