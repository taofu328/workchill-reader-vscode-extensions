const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

/**
 * 「是否正在阅读」上下文键测试。
 *
 * 快捷键在 package.json 里声明为 `editorTextFocus && workchill.isReading`：
 * 只有阅读状态打开时，End / PageUp / PageDown 才归插件处理，其余时间交还编辑器。
 * 这里验证阅读器在「进入阅读」和「停止阅读」两个时机正确地设置了上下文键，
 * 并且 setContext 本身失败时不会影响阅读流程（测试桩、扩展关闭中都会遇到）。
 */

const contextCalls = [];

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
    activeTextEditor: {
      document: { isClosed: false, lineCount: 200 },
      selection: { active: { line: 0, character: 0 } },
      setDecorations: () => {},
    },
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
  commands: {
    registerCommand: () => ({ dispose: () => {} }),
    executeCommand: (command, key, value) => {
      contextCalls.push([command, key, value]);
      return Promise.resolve();
    },
  },
};

const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'vscode') return vscodeStub;
  return originalLoad.apply(this, arguments);
};

const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workchill-context-'));
const bookPath = path.join(workspaceRoot, 'sample.txt');
fs.writeFileSync(bookPath, '第一行\n第二行\n第三行\n', 'utf-8');

const { setExtensionContext } = require('../../src/utils/extensionState');
const { initializeConfig } = require('../../src/config');
const bookReader = require('../../src/services/bookReader');

const context = {
  extensionPath: workspaceRoot,
  globalStorageUri: { fsPath: path.join(workspaceRoot, 'global-storage') },
  subscriptions: [],
};
setExtensionContext(context);
initializeConfig(context);

/**
 * 取最后一次 setContext 的状态值。
 * @returns {boolean|undefined} 上下文键的值
 */
function lastContextValue() {
  const calls = contextCalls.filter((call) => call[0] === 'setContext' && call[1] === 'workchill.isReading');
  return calls.length > 0 ? calls[calls.length - 1][2] : undefined;
}

test('进入阅读时把 workchill.isReading 置为 true', () => {
  contextCalls.length = 0;

  const opened = bookReader.openBook(bookPath);

  assert.equal(opened, true);
  assert.equal(bookReader.isReading(), true);
  assert.equal(lastContextValue(), true);
});

test('停止阅读时把 workchill.isReading 置回 false', () => {
  bookReader.stop();

  assert.equal(bookReader.isReading(), false);
  assert.equal(lastContextValue(), false);
});

test('setContext 抛异常时不影响阅读流程', () => {
  const record = vscodeStub.commands.executeCommand;
  vscodeStub.commands.executeCommand = () => {
    throw new Error('setContext 不可用');
  };

  try {
    assert.doesNotThrow(() => bookReader.openBook(bookPath));
    assert.equal(bookReader.isReading(), true);
  } finally {
    vscodeStub.commands.executeCommand = record;
    bookReader.stop();
  }
});
