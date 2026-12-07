const Module = require('node:module');
const test = require('node:test');
const assert = require('node:assert/strict');

/**
 * 设置面板消息路由的「握手 / 未知命令」测试。
 *
 * 起因：面板 HTML 每次打开都从磁盘重读，插件代码却要重载窗口才更新。
 * 版本错配时旧代码会把面板发来的新命令静默丢弃，界面永远停在「正在统计书籍结构…」，
 * 用户完全看不出哪里坏了。这里锁定两条防呆约定：
 * 1. 面板发 hello 时必须回 helloReply，并声明支持跳转；
 * 2. 不认识且带 seq 的命令必须回 unknownCommand，让面板能立刻提示重载窗口。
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

const { handleWebviewMessage, PROTOCOL_VERSION } = require('../../src/webview/handler');

/**
 * 造一个只负责记录回包的面板。
 * @returns {{panel: Object, sent: Object[]}} 面板与已发送的消息列表
 */
function createPanel() {
  const sent = [];
  return {
    sent,
    panel: {
      webview: {
        postMessage: (payload) => {
          sent.push(payload);
          return Promise.resolve(true);
        },
      },
    },
  };
}

test('面板握手：回 helloReply 并声明支持跳转', () => {
  const { panel, sent } = createPanel();

  handleWebviewMessage({ command: 'hello', seq: 7 }, panel);

  assert.equal(sent.length, 1);
  assert.equal(sent[0].command, 'helloReply');
  assert.equal(sent[0].seq, 7);
  assert.equal(sent[0].protocolVersion, PROTOCOL_VERSION);
  assert.ok(sent[0].capabilities.includes('jump'));
});

test('未知命令：带 seq 时回 unknownCommand，面板据此提示重载窗口', () => {
  const { panel, sent } = createPanel();

  handleWebviewMessage({ command: 'someFutureCommand', seq: 3 }, panel);

  assert.equal(sent.length, 1);
  assert.equal(sent[0].command, 'unknownCommand');
  assert.equal(sent[0].seq, 3);
  assert.equal(sent[0].requestCommand, 'someFutureCommand');
});

test('未知命令：没有 seq 时只留日志，不回包', () => {
  const { panel, sent } = createPanel();

  handleWebviewMessage({ command: 'fireAndForget' }, panel);

  assert.equal(sent.length, 0);
});

test('非法消息不抛异常', () => {
  const { panel, sent } = createPanel();

  assert.doesNotThrow(() => handleWebviewMessage(null, panel));
  assert.doesNotThrow(() => handleWebviewMessage({ command: 123 }, panel));
  assert.equal(sent.length, 0);
});
