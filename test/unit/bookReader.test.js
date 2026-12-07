const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

/**
 * 这组测试用轻量桩替代 vscode 模块，
 * 目的是在不开 VS Code 的前提下验证阅读器的状态流转：
 * 渲染几个装饰、翻页索引怎么走、停止后状态是否真的被清空、进度落在哪里。
 */

const infoMessages = [];
const statusBarItems = [];
const configValues = { bookFolder: '', linesPerPage: 2, fontSize: 14, fontColor: '' };
let lastDecorations = null;
let lastStatusText = '';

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
  ViewColumn: { One: 1 },
  window: {
    activeTextEditor: null,
    createTextEditorDecorationType: () => ({ dispose: () => {} }),
    createStatusBarItem: () => {
      const item = {
        tooltip: '',
        show: () => {},
        hide: () => {},
        dispose: () => {},
      };
      // 把 text 的读写转发到模块级变量，方便断言最终显示的提示语
      Object.defineProperty(item, 'text', {
        get: () => lastStatusText,
        set: (value) => {
          lastStatusText = value;
        },
      });
      statusBarItems.push(item);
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
  commands: { registerCommand: () => ({ dispose: () => {} }) },
};

const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'vscode') return vscodeStub;
  return originalLoad.apply(this, arguments);
};

/**
 * 构造一个最小可用的编辑器替身。
 * @param {number} cursorLine 光标所在行，渲染锚点
 * @returns {Object} 编辑器替身
 */
function createEditor(cursorLine) {
  return {
    document: { isClosed: false, lineCount: 500 },
    selection: { active: { line: cursorLine, character: 0 } },
    setDecorations: (_type, decorations) => {
      lastDecorations = decorations;
    },
  };
}

const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workchill-reader-'));
const storageDir = path.join(workspaceRoot, 'global-storage');
const bookPath = path.join(workspaceRoot, 'sample.txt');

fs.writeFileSync(bookPath, 'a\n\nb\nc\nd\n', 'utf-8');

const context = {
  extensionPath: workspaceRoot,
  globalStorageUri: { fsPath: storageDir },
  subscriptions: [],
};

const { setExtensionContext } = require('../../src/utils/extensionState');
const { initializeConfig } = require('../../src/config');
const { flushProgress } = require('../../src/services/progress');
const bookReader = require('../../src/services/bookReader');

setExtensionContext(context);
initializeConfig(context);
vscodeStub.window.activeTextEditor = createEditor(5);

test('打开书籍时按光标行渲染，空行只占位不显示', () => {
  const opened = bookReader.openBook(bookPath);

  assert.equal(opened, true);
  assert.equal(bookReader.isReading(), true);
  // 每页 2 行，第 1 行是空行，所以只渲染 1 条装饰
  assert.equal(lastDecorations.length, 1);
  assert.equal(lastDecorations[0].renderOptions.after.contentText, 'a');
  assert.equal(lastDecorations[0].range.start.line, 5);
  assert.equal(lastDecorations[0].range.end.line, 5);
});

test('翻页后渲染下一页内容', () => {
  bookReader.nextPage();

  assert.equal(lastDecorations.length, 2);
  assert.equal(lastDecorations[0].renderOptions.after.contentText, 'b');
  assert.equal(lastDecorations[0].range.start.line, 5);
  assert.equal(lastDecorations[1].renderOptions.after.contentText, 'c');
  assert.equal(lastDecorations[1].range.start.line, 6);
});

test('末页能推进到最后一行并只提示一次', () => {
  bookReader.nextPage();

  assert.equal(lastDecorations.length, 1);
  assert.equal(lastDecorations[0].renderOptions.after.contentText, 'd');
  assert.equal(
    infoMessages.filter((message) => message.includes('末尾')).length,
    1
  );
});

test('已在末页时按下一页不再改变进度', () => {
  bookReader.nextPage();
  bookReader.nextPage();

  assert.equal(lastDecorations.length, 1);
  assert.equal(lastDecorations[0].renderOptions.after.contentText, 'd');
  assert.ok(lastStatusText.includes('最后一页'));
});

test('停止阅读会清空装饰与阅读状态', () => {
  bookReader.stop();

  assert.equal(bookReader.isReading(), false);
  assert.deepEqual(lastDecorations, []);
});

test('进度写入 globalStorage 且键为书籍路径', () => {
  flushProgress();

  const progressFile = path.join(storageDir, 'reading-progress.json');
  assert.equal(fs.existsSync(progressFile), true);

  const saved = JSON.parse(fs.readFileSync(progressFile, 'utf-8'));
  assert.equal(saved[bookPath].currentLine, 4);
  assert.equal(saved[bookPath].totalLines, 5);
  assert.equal(typeof saved[bookPath].timestamp, 'number');
});

test('按起始行打开可以从中途继续', () => {
  const opened = bookReader.openBook(bookPath, { startLine: 4 });

  assert.equal(opened, true);
  assert.equal(lastDecorations[0].renderOptions.after.contentText, 'd');
  assert.ok(infoMessages.some((message) => message.includes('继续阅读')));

  bookReader.stop();
});
