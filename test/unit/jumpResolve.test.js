const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

/**
 * 跳转目标解析测试（输入 → 校验 → 阅读器定位）。
 *
 * 面板只负责把用户输入原样发给扩展，真正决定「跳到哪一行哪一段」的是 resolveJumpTarget。
 * 这里直接调用它，验证三种跳转方式都能落到正确的定位，且非法输入只返回提示、不产生定位。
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

const { resolveJumpTarget } = require('../../src/webview/handler');
const { getBookStructure } = require('../../src/services/bookStructure');

const WIDTH = 20;
const PER_PAGE = 2;

// 每行 10 个汉字（正好一个显示行）的短行，便于按页码推算显示行
const bookLines = [
  '第一章 风起',
  '短句一',
  '短句二',
  '第二章 落雨',
  '短句三',
  '短句四',
  '第三章 终章',
  '短句五',
];

const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workchill-jumpresolve-'));
const bookPath = path.join(workspaceRoot, '跳转测试.txt');
fs.writeFileSync(bookPath, `${bookLines.join('\n')}\n`, 'utf-8');

/**
 * 取一份结构快照，避免每个用例重复算。
 * @returns {Object} 书籍结构
 */
function structure() {
  return getBookStructure(bookPath, { width: WIDTH, perPage: PER_PAGE });
}

test('按页数跳转：第 N 页对应第 (N-1)*每页行数 个显示行', () => {
  const info = structure();

  assert.deepEqual(resolveJumpTarget(info, 'page', 1).position, { line: 0, segment: 0 });
  // 第 3 页从第 5 个显示行开始，也就是第 4 个源行（第一章、短句一、短句二之后）
  assert.deepEqual(resolveJumpTarget(info, 'page', 3).position, { line: 4, segment: 0 });

  const last = resolveJumpTarget(info, 'page', info.totalPages);
  assert.equal(last.page, info.totalPages);
  // 最后一页从该页首行开始，不一定是全书最后一个显示行，所以百分比不会正好 100%
  assert.equal(last.position.line, bookLines.length - 2);
  assert.ok(last.percent < 100 && last.percent > 50);
});

test('按百分比跳转：0% 落在开头，100% 落在末尾', () => {
  const info = structure();

  assert.deepEqual(resolveJumpTarget(info, 'percent', 0).position, { line: 0, segment: 0 });

  const end = resolveJumpTarget(info, 'percent', 100);
  assert.deepEqual(end.position, { line: bookLines.length - 1, segment: 0 });
  assert.equal(end.percent, 100);

  const middle = resolveJumpTarget(info, 'percent', 50);
  assert.ok(middle.position.line > 0 && middle.position.line < bookLines.length - 1);
});

test('按章节跳转：定位到章节标题所在行的开头', () => {
  const info = structure();
  const chapter = info.chapters[1];

  const target = resolveJumpTarget(info, 'chapter', chapter.line);

  assert.deepEqual(target.position, { line: chapter.line, segment: 0 });
  assert.equal(target.page, chapter.page);
});

test('非法输入只返回提示，不产生定位', () => {
  const info = structure();

  const empty = resolveJumpTarget(info, 'page', '');
  assert.match(empty.error, /请输入/);
  assert.equal(empty.position, undefined);

  const outOfRange = resolveJumpTarget(info, 'page', info.totalPages + 1);
  assert.match(outOfRange.error, /超出范围/);
  assert.equal(outOfRange.position, undefined);

  const badPercent = resolveJumpTarget(info, 'percent', 120);
  assert.match(badPercent.error, /不能大于 100%/);

  const badChapter = resolveJumpTarget(info, 'chapter', 9999);
  assert.match(badChapter.error, /有效的章节/);

  const badMode = resolveJumpTarget(info, 'unknown', 1);
  assert.match(badMode.error, /不支持的跳转方式/);
});

test('epub 未解析时给出「先打开一次」的提示', () => {
  const needsParse = {
    needsParse: true,
    totalLines: 0,
    totalRows: 0,
    totalPages: 1,
    chapters: [],
  };

  const target = resolveJumpTarget(needsParse, 'page', 1);

  assert.match(target.error, /还没解析/);
  assert.equal(target.position, undefined);
});
