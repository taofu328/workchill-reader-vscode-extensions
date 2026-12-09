const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

/**
 * 「跳转默认选中当前阅读章节」测试。
 *
 * 设置面板的跳转方式默认是「按章节」，下拉框要落在用户正在读的那一章，
 * 而不是每次都从第一章开始。这里验证三件事：
 * 1. 章节归属判定：当前行落在哪一章（含「在所有章节标题之前」的边界）；
 * 2. 扩展下发的 currentChapterLine / currentChapterIndex 与进度记录一致；
 * 3. 没有进度、或书里没有章节标题时，能安全退回第一章而不是给出错误位置。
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

const { chapterIndexAtLine } = require('../../src/utils/jumpTarget');
const { handleWebviewMessage } = require('../../src/webview/handler');
const { setExtensionContext } = require('../../src/utils/extensionState');
const { clearProgressCache } = require('../../src/services/progress');

const PER_PAGE = 1;

/** 三章、每章两行正文，章节标题在 0 / 3 / 6 行 */
const bookLines = [
  '第一章 风起',
  '正文一',
  '正文二',
  '第二章 落雨',
  '正文三',
  '正文四',
  '第三章 终章',
  '正文五',
];

const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workchill-jumpchapter-'));
const bookPath = path.join(storageRoot, '章节测试.txt');
fs.writeFileSync(bookPath, `${bookLines.join('\n')}\n`, 'utf-8');

// 进度文件的落地目录由扩展上下文决定，这里指向临时目录，避免污染真实进度
setExtensionContext({
  globalStorageUri: { fsPath: storageRoot },
  extensionPath: storageRoot,
  subscriptions: [],
});

/**
 * 写入一条阅读进度，模拟「读到第 N 行」。
 * 写完必须清掉内存缓存，否则同一进程里后续用例读到的还是上一次的进度。
 * @param {number|null} currentLine 源行索引；null 表示清空进度
 */
function writeProgress(currentLine) {
  const progressPath = path.join(storageRoot, 'reading-progress.json');
  const data = currentLine === null
    ? {}
    : { [bookPath]: { currentLine, totalLines: bookLines.length, timestamp: Date.now() } };
  fs.writeFileSync(progressPath, JSON.stringify(data), 'utf-8');
  clearProgressCache();
}

/**
 * 发一条 requestJumpInfo 并收集扩展回包。
 * 面板只做一个 postMessage 的壳，把消息收进数组即可断言。
 * @param {string} file 书籍路径
 * @returns {Promise<Object>} 收到的 updateJumpInfo 消息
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

  handleWebviewMessage({ command: 'requestJumpInfo', file, seq: 7 }, panel);

  // 等一次微任务队列，处理函数是同步实现，这里只是给未来改成异步留余量
  await Promise.resolve();

  const reply = inbox.find((message) => message.command === 'updateJumpInfo');
  assert.ok(reply, '应当收到 updateJumpInfo 回包');
  return reply;
}

test('章节归属：取标题行之后、下一个标题之前的章节', () => {
  const chapters = [
    { line: 0, title: '第一章' },
    { line: 3, title: '第二章' },
    { line: 6, title: '第三章' },
  ];

  assert.equal(chapterIndexAtLine(chapters, 0), 0);
  assert.equal(chapterIndexAtLine(chapters, 2), 0);
  assert.equal(chapterIndexAtLine(chapters, 3), 1);
  assert.equal(chapterIndexAtLine(chapters, 5), 1);
  assert.equal(chapterIndexAtLine(chapters, 6), 2);
  // 超出末尾仍归属最后一章（书被改短时不会算出空章节）
  assert.equal(chapterIndexAtLine(chapters, 999), 2);
});

test('章节归属：没有章节、非法行号都返回 -1', () => {
  assert.equal(chapterIndexAtLine([], 3), -1);
  assert.equal(chapterIndexAtLine(null, 3), -1);
  assert.equal(chapterIndexAtLine([{ line: 5 }], -1), -1);
  assert.equal(chapterIndexAtLine([{ line: 5 }], null), -1);
  // 所有章节都在目标行之后：这一行属于章节之前的前言部分
  assert.equal(chapterIndexAtLine([{ line: 5 }], 2), -1);
});

test('默认选中当前阅读章节：进度在第二章时下发第二章', async () => {
  writeProgress(4);

  const info = await requestJumpInfo(bookPath);

  assert.equal(info.currentChapterIndex, 1);
  assert.equal(info.currentChapterLine, 3);
  assert.equal(info.chapters[info.currentChapterIndex].title, '第二章 落雨');
  // 没在阅读时用进度记录定位，行号原样下发
  assert.equal(info.currentLine, 4);
});

test('读到第三章正文时默认选中第三章', async () => {
  writeProgress(7);

  const info = await requestJumpInfo(bookPath);

  assert.equal(info.currentChapterIndex, 2);
  assert.equal(info.currentChapterLine, 6);
});

test('没有进度记录时不下发默认章节（面板回退第一章）', async () => {
  writeProgress(null);

  const info = await requestJumpInfo(bookPath);

  assert.equal(info.currentLine, null);
  assert.equal(info.currentChapterIndex, -1);
  assert.equal(info.currentChapterLine, null);
  // 章节列表仍然下发，面板可以正常列出并默认选第一项
  assert.equal(info.chapters.length, 3);
});

test('进度行号超出正文长度时夹到末行，仍能落到最后一章', async () => {
  writeProgress(9999);

  const info = await requestJumpInfo(bookPath);

  assert.equal(info.currentLine, bookLines.length - 1);
  assert.equal(info.currentChapterIndex, 2);
  assert.equal(info.currentChapterLine, 6);
  assert.equal(info.perPage, PER_PAGE);
});
