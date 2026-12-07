const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

/**
 * 长行折行 + 按显示行分页的集成测试。
 *
 * 阅读器的渲染方式是「装饰文本 + 连续真实行」，VS Code 不支持装饰文本内换行，
 * 所以一行超长正文会先按宽度折成多段，每段占一个显示行。
 * 这组测试要锁定的核心行为是：
 * 1. 每页只显示「每页行数」那么多显示行，长行不会一页铺满；
 * 2. 翻页时先逐页显示当前长行的剩余分段，该行全部显示完后才推进到书中的下一行；
 * 3. 普通行、长行、编辑器行数不足这三种情况共用同一套分页边界，不漏内容、不重复。
 */

const infoMessages = [];
let lastDecorations = null;
let lastStatusText = '';

const configValues = {
  bookFolder: '',
  // 每页最多 2 个显示行：长行（6 段）需要 3 页，普通短行一页能装 2 行
  linesPerPage: 2,
  fontSize: 14,
  fontColor: '',
  // 宽度 20 = 10 个汉字一段，便于把长行精确切成等长分段做断言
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
  ViewColumn: { One: 1 },
  window: {
    activeTextEditor: null,
    createTextEditorDecorationType: () => ({ dispose: () => {} }),
    createStatusBarItem: () => {
      const item = { tooltip: '', show: () => {}, hide: () => {}, dispose: () => {} };
      // 让状态栏文本落到模块级变量上，测试可以断言最终提示内容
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
 * 构造编辑器替身。
 * @param {number} cursorLine 光标行，装饰锚点
 * @param {number} lineCount 文档总行数，用来模拟「编辑器行数不足」的极端情况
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
 * 取出最近一次渲染的装饰文本，按显示顺序排列。
 * @returns {string[]} 每个显示行对应的文本
 */
function pageTexts() {
  return lastDecorations.map((item) => item.renderOptions.after.contentText);
}

const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workchill-wrap-'));
const storageDir = path.join(workspaceRoot, 'global-storage');
const bookPath = path.join(workspaceRoot, 'long.txt');

// 第 1 行 60 个汉字（宽度 20 时应折成 6 段，每段 10 字），其后是 3 个普通短行
const longLine = '零一二三四五六七八九'.repeat(6);
const shortLines = ['短句一', '短句二', '短句三'];
fs.writeFileSync(bookPath, `${longLine}\n${shortLines.join('\n')}\n`, 'utf-8');

// 第二个样本：一行 3 段（不满两页但又不整除每页行数），用于验证「长行尾段 + 下一行开头」同页
const mixedPath = path.join(workspaceRoot, 'mixed.txt');
const mixedLine = '甲乙丙丁戊己庚辛壬癸'.repeat(3);
fs.writeFileSync(mixedPath, `${mixedLine}\n尾巴行\n`, 'utf-8');

const context = {
  extensionPath: workspaceRoot,
  globalStorageUri: { fsPath: storageDir },
  subscriptions: [],
};

const { setExtensionContext } = require('../../src/utils/extensionState');
const { initializeConfig } = require('../../src/config');
const bookReader = require('../../src/services/bookReader');

setExtensionContext(context);
initializeConfig(context);

test('长行先折成多段，但一页只显示配置的行数', () => {
  vscodeStub.window.activeTextEditor = createEditor(5, 500);
  bookReader.openBook(bookPath);

  const texts = pageTexts();
  // 每页 2 行，即使这一行能折出 6 段，也只显示前 2 段
  assert.equal(texts.length, 2);
  assert.equal(texts.join(''), longLine.slice(0, 20));

  // 两段贴在连续的真实行上，视觉上就是换行；续段用更大的缩进区分
  assert.deepEqual(lastDecorations.map((item) => item.range.start.line), [5, 6]);
  assert.equal(lastDecorations[0].renderOptions.after.margin, '0 0 0 2em');
  assert.equal(lastDecorations[1].renderOptions.after.margin, '0 0 0 4em');
});

test('翻页先继续显示同一长行的剩余分段，而不是跳到下一行', () => {
  bookReader.nextPage();

  assert.equal(pageTexts().join(''), longLine.slice(20, 40));
  // 位置仍在同一个源行内部，只是段序号推进
  assert.equal(bookReader.lineIndex, 0);
  assert.equal(bookReader.segment, 2);
});

test('长行末页显示完后，下一页才读取书中的下一行', () => {
  bookReader.nextPage();
  assert.equal(pageTexts().join(''), longLine.slice(40, 60));

  bookReader.nextPage();
  // 长行已全部显示，普通短行按显示行装页，一页能装 2 行
  assert.deepEqual(pageTexts(), [shortLines[0], shortLines[1]]);
  assert.equal(bookReader.lineIndex, 1);
  assert.equal(bookReader.segment, 0);
});

test('普通行与长行连续翻页时不重叠、不丢内容', () => {
  bookReader.openBook(bookPath);

  const pages = [pageTexts()];
  for (let i = 0; i < 20 && bookReader.pageNext && bookReader.pageNext.line < bookReader.lines.length; i += 1) {
    bookReader.nextPage();
    pages.push(pageTexts());
  }

  assert.equal(pages.flat().join(''), longLine + shortLines.join(''));
  // 6 段长行分 3 页，3 个短句分 2 页（2 + 1），共 5 页
  assert.equal(pages.length, 5);
});

test('上一页在长行内部也能精确回到上一屏', () => {
  bookReader.openBook(bookPath);
  bookReader.nextPage();
  bookReader.nextPage();
  assert.equal(bookReader.segment, 4);

  bookReader.previousPage();

  assert.equal(bookReader.lineIndex, 0);
  assert.equal(bookReader.segment, 2);
  assert.equal(pageTexts().join(''), longLine.slice(20, 40));
});

test('编辑器行数不足时按可用行数装页，并从剩余分段继续', () => {
  bookReader.stop();
  vscodeStub.window.activeTextEditor = createEditor(0, 1);
  bookReader.openBook(bookPath);

  // 配置每页 2 行，但文档只有 1 行：一页只能贴 1 条装饰
  assert.equal(pageTexts().length, 1);
  assert.equal(pageTexts()[0], longLine.slice(0, 10));

  bookReader.nextPage();
  // 从下一段继续，而不是整行跳过
  assert.equal(pageTexts()[0], longLine.slice(10, 20));
});

test('长行尾段与下一行开头可以同页，阅读顺序连续', () => {
  bookReader.stop();
  vscodeStub.window.activeTextEditor = createEditor(5, 500);
  bookReader.openBook(mixedPath);

  // 3 段的长行，每页 2 行：第一页先显示前 2 段
  assert.equal(pageTexts().join(''), mixedLine.slice(0, 20));

  bookReader.nextPage();

  // 第二页先接上长行的最后一段，再顺势显示书中的下一行，不留半页空白
  assert.deepEqual(pageTexts(), [mixedLine.slice(20, 30), '尾巴行']);
  assert.deepEqual(lastDecorations.map((item) => item.range.start.line), [5, 6]);
  // 顺序没有跳：拼起来就是原文
  assert.equal(pageTexts().join(''), `${mixedLine.slice(20, 30)}尾巴行`);
});

test('到达整本书末尾后继续翻页只提示、不改变当前页', () => {
  // 提示数组是跨用例共享的，这里只比较本用例新增的次数
  const before = infoMessages.filter((message) => message.includes('末尾')).length;

  bookReader.stop();
  vscodeStub.window.activeTextEditor = createEditor(5, 500);
  bookReader.openBook(bookPath);

  // 5 页内容：长行 3 页 + 短句 2 页
  for (let i = 0; i < 4; i += 1) bookReader.nextPage();
  assert.deepEqual(pageTexts(), [shortLines[2]]);

  bookReader.nextPage();

  assert.ok(lastStatusText.includes('最后一页'));
  assert.deepEqual(pageTexts(), [shortLines[2]]);
  // 只在第一次到达末尾时提示一次
  const after = infoMessages.filter((message) => message.includes('末尾')).length;
  assert.equal(after - before, 1);

  bookReader.stop();
});
