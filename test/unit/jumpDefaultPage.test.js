const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

/**
 * 「跳转默认填当前页码」测试。
 *
 * 面板切到「按页数」时，输入框要预填用户正在读的那一页，而不是永远从第 1 页开始。
 * 页码是按「显示行」算的，长行被折成多段时会跨页，因此必须由「源行 + 行内段序号」
 * 换算出来。这里锁住三件事：
 * 1. 源行/段序号 → 显示行 的反向换算（含越界夹取）；
 * 2. 扩展下发的 currentPage / currentPercent 与进度记录、每页行数一致；
 * 3. 没有进度时不下发页码，面板据此回退到第 1 页 / 0%。
 *
 * 为了结果可预期，折行宽度与每页行数都在下面写死（宽度 10 半角、每页 2 行）。
 */

/** 每页显示行数，测试里写死，避免依赖用户真实配置 */
const PER_PAGE = 2;

/** 折行宽度（半角单位），写死才能精确预期段数 */
const LINE_WIDTH = 10;

const vscodeStub = {
  StatusBarAlignment: { Left: 1, Right: 2 },
  ProgressLocation: { Notification: 15 },
  ConfigurationTarget: { Global: 1 },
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
    // 折行宽度与每页行数走「用户显式配置」这条分支，结果才是确定的
    getConfiguration: () => ({
      get: (key) => {
        if (key === 'linesPerPage') return PER_PAGE;
        if (key === 'maxLineWidth') return LINE_WIDTH;
        if (key === 'fontSize') return 14;
        return undefined;
      },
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

const { getBookStructure, clearStructureCache } = require('../../src/services/bookStructure');
const { initializeConfig } = require('../../src/config');
const { handleWebviewMessage } = require('../../src/webview/handler');
const { setExtensionContext } = require('../../src/utils/extensionState');
const { clearProgressCache } = require('../../src/services/progress');

/**
 * 测试正文：
 * 第 0 行 6 个汉字 = 12 个半角列，按 10 列折成 2 段（12 > 10）；
 * 第 1 行是空行，仍占 1 个显示行；
 * 第 2 行只有「短行」，占 1 个显示行。
 * 累计显示行为 [2, 3, 4]，共 4 个显示行、每页 2 行即 2 页。
 */
const bookLines = ['一二三四五六', '', '短行'];

const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workchill-jumppage-'));
const bookPath = path.join(storageRoot, '页码测试.txt');
fs.writeFileSync(bookPath, `${bookLines.join('\n')}\n`, 'utf-8');

setExtensionContext({
  globalStorageUri: { fsPath: storageRoot },
  extensionPath: storageRoot,
  subscriptions: [],
});

// 反注册回调返回的对象必须能 dispose，这里给一个空实现即可
initializeConfig({ extensionPath: storageRoot, subscriptions: [] });

/**
 * 写入一条阅读进度，模拟「读到第 N 行第 S 段」。
 * 写完清掉内存缓存，否则同进程内后续用例还会读到上一条进度。
 * @param {{line: number, segment?: number}|null} position 位置；null 表示清空进度
 */
function writeProgress(position) {
  const progressPath = path.join(storageRoot, 'reading-progress.json');
  const data = position === null
    ? {}
    : {
      [bookPath]: {
        currentLine: position.line,
        segment: Number.isInteger(position.segment) ? position.segment : 0,
        totalLines: bookLines.length,
        timestamp: Date.now(),
      },
    };

  fs.writeFileSync(progressPath, JSON.stringify(data), 'utf-8');
  clearProgressCache();
}

/**
 * 发一条 requestJumpInfo 并收集扩展回包。
 * @param {string} file 书籍路径
 * @returns {Promise<Object>} updateJumpInfo 消息
 */
async function requestJumpInfo(file) {
  const inbox = [];
  const panel = {
    webview: {
      postMessage: (message) => {
        inbox.push(message);
      },
    },
  };

  handleWebviewMessage({ command: 'requestJumpInfo', file, seq: 11 }, panel);
  await Promise.resolve();

  const reply = inbox.find((message) => message.command === 'updateJumpInfo');
  assert.ok(reply, '应当收到 updateJumpInfo 回包');
  return reply;
}

test('定位换算：源行 + 段序号 → 显示行，越界值夹到合法范围', () => {
  clearStructureCache();
  const structure = getBookStructure(bookPath, { width: LINE_WIDTH, perPage: PER_PAGE });

  assert.equal(structure.totalRows, 4, '6 个汉字折 2 段 + 空行 1 段 + 短行 1 段 = 4 个显示行');

  // 第 0 行占显示行 0、1
  assert.equal(structure.rowAtPosition(0, 0), 0);
  assert.equal(structure.rowAtPosition(0, 1), 1);
  // 段序号超过该行实际段数时，夹到该行最后一段，而不是跳到下一行
  assert.equal(structure.rowAtPosition(0, 99), 1);
  // 空行仍占一个显示行
  assert.equal(structure.rowAtPosition(1, 0), 2);
  assert.equal(structure.rowAtPosition(2, 0), 3);
  // 行号超过正文长度时夹到末行
  assert.equal(structure.rowAtPosition(999, 0), 3);
  // 非法输入按 0 处理，不抛异常
  assert.equal(structure.rowAtPosition(undefined, undefined), 0);
});

test('默认页码：进度在正文第 3 行时落在第 2 页', async () => {
  writeProgress({ line: 2 });

  const info = await requestJumpInfo(bookPath);

  assert.equal(info.perPage, PER_PAGE);
  assert.equal(info.totalPages, 2);
  assert.equal(info.currentRow, 3);
  assert.equal(info.currentPage, 2);
  // 显示行 3 是最后一个显示行，换算成百分比即 100%
  assert.equal(info.currentPercent, 100);
});

test('默认页码：长行的第 2 段算作下一个显示行，页码随之推进', async () => {
  writeProgress({ line: 0, segment: 1 });

  const info = await requestJumpInfo(bookPath);

  assert.equal(info.currentRow, 1);
  // 显示行 1 仍在本页（每页 2 行），所以页码是 1，但百分比不再是 0
  assert.equal(info.currentPage, 1);
  assert.equal(info.currentPercent, 33.3);
});

test('默认页码：在读第 1 行时落在第 1 页、0%', async () => {
  writeProgress({ line: 0, segment: 0 });

  const info = await requestJumpInfo(bookPath);

  assert.equal(info.currentRow, 0);
  assert.equal(info.currentPage, 1);
  assert.equal(info.currentPercent, 0);
});

test('没有进度记录时下发 null，面板回退到第 1 页 / 0%', async () => {
  writeProgress(null);

  const info = await requestJumpInfo(bookPath);

  assert.equal(info.currentRow, null);
  assert.equal(info.currentPage, null);
  assert.equal(info.currentPercent, null);
  // 书籍结构本身仍然下发，面板可以正常显示总页数
  assert.equal(info.totalPages, 2);
});

test('进度行号超出正文长度时夹到末行，页码为最后一页', async () => {
  writeProgress({ line: 9999 });

  const info = await requestJumpInfo(bookPath);

  assert.equal(info.currentLine, bookLines.length - 1);
  assert.equal(info.currentRow, 3);
  assert.equal(info.currentPage, 2);
});
