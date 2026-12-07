const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

/**
 * 阅读器跳转行为测试。
 *
 * 跳转有两个容易出问题的地方，这里分别锁住：
 * 1. 焦点在设置面板上时窗口没有「活动编辑器」，跳转仍必须写回进度，
 *    否则用户跳转后重开面板会看到旧位置；
 * 2. 跳转会清空翻页历史，按上一页应该回到目标位置的上一页，而不是跳转前的位置。
 */

const infoMessages = [];
let lastDecorations = null;
let lastStatusText = '';

const configValues = {
  bookFolder: '',
  linesPerPage: 1,
  fontSize: 14,
  fontColor: '',
  // 宽度 20 = 10 个汉字一段，便于断言
  maxLineWidth: 20,
};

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
    createStatusBarItem: () => {
      const item = { tooltip: '', show: () => {}, hide: () => {}, dispose: () => {} };
      Object.defineProperty(item, 'text', {
        get: () => lastStatusText,
        set: (value) => {
          lastStatusText = value;
        },
      });
      return item;
    },
    onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
    showInformationMessage: (message) => {
      infoMessages.push(message);
      return Promise.resolve();
    },
    showErrorMessage: (message) => {
      infoMessages.push(message);
    },
    showWarningMessage: (message) => {
      infoMessages.push(message);
      return Promise.resolve();
    },
    withProgress: async (_options, task) => task(),
  },
  workspace: {
    getConfiguration: () => ({
      get: (key) => configValues[key],
      update: async () => {},
    }),
    onDidChangeConfiguration: () => ({ dispose: () => {} }),
  },
};

const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'vscode') return vscodeStub;
  return originalLoad.apply(this, arguments);
};

const { setExtensionContext } = require('../../src/utils/extensionState');
const { initializeConfig } = require('../../src/config');
const bookReader = require('../../src/services/bookReader');
const { getBookProgress, flushProgress } = require('../../src/services/progress');

const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workchill-jumpreader-'));
const storageDir = path.join(workspaceRoot, 'global-storage');

const context = {
  extensionPath: workspaceRoot,
  globalStorageUri: { fsPath: storageDir },
  subscriptions: [],
};
setExtensionContext(context);
initializeConfig(context);

// 5 行短句，每行一个显示行
const bookPath = path.join(workspaceRoot, 'jump.txt');
fs.writeFileSync(bookPath, 'a\nb\nc\nd\ne\n', 'utf-8');

/**
 * 构造编辑器替身。
 * @param {number} cursorLine 光标所在行
 * @param {number} lineCount 文档总行数
 * @returns {Object} 编辑器替身
 */
function createEditor(cursorLine, lineCount) {
  return {
    document: { isClosed: false, lineCount },
    selection: { active: { line: cursorLine, character: 0 } },
    setDecorations: (_type, decorations) => {
      lastDecorations = decorations;
    },
  };
}

/**
 * 取当前页渲染出来的正文文本。
 * @returns {string[]} 每个显示行的文本
 */
function pageTexts() {
  return (lastDecorations || []).map((item) => item.renderOptions.after.contentText);
}

test('有编辑器时跳转会渲染目标行并写回进度', () => {
  vscodeStub.window.activeTextEditor = createEditor(0, 20);
  bookReader.openBook(bookPath);

  const ok = bookReader.jumpTo(3);

  assert.equal(ok, true);
  assert.deepEqual(pageTexts(), ['d']);
  assert.equal(bookReader.getCurrentBookPath(), bookPath);

  flushProgress();
  const saved = getBookProgress(bookPath);
  assert.equal(saved.currentLine, 3);

  bookReader.stop();
});

test('没有活动编辑器时跳转仍然写回进度', () => {
  // 模拟焦点落在设置面板：既没有活动编辑器，也没有渲染过的编辑器可复用
  vscodeStub.window.activeTextEditor = null;
  bookReader.openBook(bookPath);

  const ok = bookReader.jumpTo(4);

  assert.equal(ok, true);
  // 装饰无法渲染，但会提示用户点击编辑器
  assert.ok(lastStatusText.includes('点击编辑器'));

  flushProgress();
  const saved = getBookProgress(bookPath);
  assert.equal(saved.currentLine, 4, '跳转后重开面板应看到新位置');

  bookReader.stop();
});

test('跳转会清空翻页历史，上一页回到目标位置的上一页', () => {
  vscodeStub.window.activeTextEditor = createEditor(0, 20);
  bookReader.openBook(bookPath);

  // 先翻两页，让历史里存在跳转前的位置
  bookReader.nextPage();
  bookReader.nextPage();
  assert.deepEqual(pageTexts(), ['c']);

  bookReader.jumpTo(4);
  assert.deepEqual(pageTexts(), ['e']);

  bookReader.previousPage();
  // 没有历史记录时退回目标位置的上一页，而不是跳转前停的 c
  assert.deepEqual(pageTexts(), ['d']);

  bookReader.stop();
});

test('非整数行号的跳转会被拒绝且不改变状态', () => {
  vscodeStub.window.activeTextEditor = createEditor(0, 20);
  bookReader.openBook(bookPath);
  bookReader.jumpTo(2);

  const ok = bookReader.jumpTo(1.5);

  assert.equal(ok, false);
  assert.deepEqual(pageTexts(), ['c']);
  assert.ok(infoMessages.some((message) => message.includes('跳转位置无效')));

  bookReader.stop();
});

test('越界的行号会被夹到书内', () => {
  vscodeStub.window.activeTextEditor = createEditor(0, 20);
  bookReader.openBook(bookPath);

  bookReader.jumpTo(999);

  assert.deepEqual(pageTexts(), ['e']);

  bookReader.jumpTo(-5);
  assert.deepEqual(pageTexts(), ['a']);

  bookReader.stop();
});
