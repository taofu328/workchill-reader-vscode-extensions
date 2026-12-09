const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const {
  getLinesPerPage,
  getFontSize,
  getFontColor,
  getMaxLineWidth,
  addConfigChangeListener,
} = require('../config');
const { saveReadingProgress, flushProgress } = require('./progress');
const { normalizeLinesPerPage, clampIndex, progressPercent } = require('../utils/pagination');
const { wrapText, normalizeMaxWidth, estimateColumnsForFontSize } = require('../utils/textWrap');
const { splitBookContent } = require('../utils/bookText');

/**
 * 超过该体积的文本文件会在加载时给出提示。
 * 阅读器是整本读入再按行切分的，超大文件会带来明显的加载停顿，
 * 这里不做分块，只在体验上提前告知，避免用户以为插件卡死。
 */
const LARGE_FILE_WARNING_SIZE = 64 * 1024 * 1024;

/** 翻页历史最多保留的页数，避免长时间阅读后数组无限增长 */
const MAX_PAGE_HISTORY = 300;

/** 折行宽度的合法区间：低于 20 个半角会让中文一行只剩几个字 */
const MIN_LINE_WIDTH = 20;

/**
 * 「是否正在阅读」的上下文键，供 package.json 里快捷键的 when 条件使用。
 *
 * 为什么需要它：VS Code 中扩展声明的快捷键优先级高于内置默认键，
 * 只要扩展处于激活状态，End / PageUp / PageDown 就会被永久接管——
 * 即使没在看小说，按 End 也跳不到行尾、按 PageDown 也翻不了屏。
 * 把 when 收窄成 `editorTextFocus && workchill.isReading` 之后，
 * 三个键只在真正阅读时生效，其余时间编辑器保持原生行为。
 */
const READING_CONTEXT_KEY = 'workchill.isReading';

/**
 * 读取「每行最大显示宽度」。
 * VS Code 扩展 API 不暴露编辑器视口的像素宽度，无法真正按窗口像素折行，因此按优先级取值：
 * 1. 用户显式配置的 workchill.maxLineWidth；
 * 2. 用户把 editor.wordWrap 设为 bounded（按列折行）时，沿用他设定的列数；
 * 3. 都没有时，按阅读字号估算常见编辑区宽度，避免固定 80 列导致「不到窗口一半就换行」。
 * @returns {number} 每行最大显示宽度（半角单位）
 */
function resolveMaxLineWidth() {
  // 用户显式配置了宽度就以配置为准
  const configured = Number.parseInt(getMaxLineWidth(), 10);
  if (Number.isFinite(configured) && configured > 0) {
    return normalizeMaxWidth(configured);
  }

  // 编辑器被设为「按列折行」时，wordWrapColumn 是用户自己认可的行宽
  try {
    const editorConfig = vscode.workspace.getConfiguration('editor');
    if (editorConfig.get('wordWrap') === 'bounded') {
      const column = Number.parseInt(editorConfig.get('wordWrapColumn'), 10);
      if (Number.isFinite(column) && column >= MIN_LINE_WIDTH) return column;
    }
  } catch {
    // 读取编辑器配置失败时继续走估算，不影响阅读
  }

  // 兜底：按字号估算常见编辑区宽度
  return estimateColumnsForFontSize(getFontSize());
}

/**
 * 阅读器。
 * 核心设计：不往编辑器文档里写任何内容，而是用「行内装饰」把正文渲染成光标行后的提示文本。
 * 因此读小说不会产生未保存标记、不会进 Git diff，也就不会暴露正在看书。
 *
 * 长行处理：装饰文本是单行的，VS Code 会忽略其中的换行符，
 * 所以「自动换行」由插件自己完成——先把一行按显示宽度折成多段，
 * 再把每一段贴到编辑器的一个连续真实行上，视觉上就是自动换行。
 *
 * 分页单位统一为「显示行」：普通行折出来的每一段、以及每个普通源行，都算一个显示行。
 * 每页最多装「每页行数」配置那么多显示行，装不下时把剩余分段留给下一页，
 * 因此长行会跨页连续推进，而不是一页铺满、下一页直接跳到下一行。
 *
 * 状态只有一份：当前书路径、进度键、行数组、当前页起始位置（源行号 + 行内段序号）。
 * 翻页 = 移动这个位置 + 重新渲染，进度 = 位置写回进度文件。
 */
class BookReader {
  constructor() {
    /** @type {string|null} 实际读取内容的文件路径（epub 场景下是转换后的 txt） */
    this.bookFilePath = null;
    /** @type {string|null} 进度归属键，始终是用户打开的那本书的路径 */
    this.progressKey = null;
    /** @type {string[]} 按行切分后的正文 */
    this.lines = [];
    /** @type {number} 当前页起始源行索引 */
    this.lineIndex = 0;
    /** @type {number} 当前页起始位置在该行内的折行段序号；不折行时恒为 0 */
    this.segment = 0;
    /** @type {vscode.TextEditorDecorationType|null} 当前生效的装饰类型 */
    this.decorationType = null;
    /** @type {vscode.TextEditor|null} 装饰挂在哪个编辑器上，用于切换文件后正确清理 */
    this.decorationEditor = null;
    /** @type {vscode.StatusBarItem|null} 阅读进度指示器 */
    this.statusBarItem = null;
    /** @type {boolean} 本次阅读是否已经提示过「已到末尾」 */
    this.endNotified = false;
    /**
     * 上一次渲染算出的下一页起点。
     * 页面能装下多少内容取决于编辑器行数与每行折出来的段数，
     * 所以翻页步进不能简单等于「每页行数」，必须用渲染时的真实结果。
     * @type {{line: number, segment: number}|null}
     */
    this.pageNext = null;
    /** @type {boolean} 上一次渲染是否已经覆盖到书籍末尾 */
    this.pageAtEnd = false;
    /** @type {{line: number, segment: number}[]} 已访问页面的起点，供上一页回退 */
    this.pageHistory = [];

    // 调整行数/字号/颜色/折行宽度后立即按新配置重绘，让设置面板的修改即时可见
    addConfigChangeListener((key) => {
      const redrawKeys = ['linesPerPage', 'fontSize', 'fontColor', 'maxLineWidth'];
      if (redrawKeys.includes(key) && this.isReading()) {
        this.showCurrentLine();
      }
    });

    // 用户切换编辑器或文件时重新渲染：装饰是挂在具体编辑器上的，不跟随就会消失
    this.editorChangeListener = vscode.window.onDidChangeActiveTextEditor(() => {
      if (this.isReading()) this.showCurrentLine();
    });

    // 插件刚激活时一定不在阅读状态，显式设一次，避免上次会话残留的上下文键让快捷键误生效
    this.updateReadingContext(false);
  }

  /**
   * 同步「是否正在阅读」上下文键，供快捷键 when 条件使用。
   *
   * 只在状态真正变化时设置即可，但重复设置没有副作用；
   * executeCommand 返回 Thenable，必须吞掉失败，否则会变成未处理的 Promise 拒绝，
   * 而单元测试的桩里根本没有 commands.executeCommand，所以整体再包一层 try。
   *
   * @param {boolean} active 是否处于阅读状态
   */
  updateReadingContext(active) {
    try {
      const result = vscode.commands.executeCommand('setContext', READING_CONTEXT_KEY, active === true);
      if (result && typeof result.then === 'function') result.then(undefined, () => {});
    } catch {
      // 环境不支持（测试桩）或扩展正在关闭时忽略，不影响阅读本身
    }
  }

  /**
   * 是否处于阅读状态。
   * @returns {boolean}
   */
  isReading() {
    return this.bookFilePath !== null && this.lines.length > 0;
  }

  /**
   * 当前实际生效的折行宽度。
   * 「校准每行宽度」命令需要用它作为标尺初始值，保证用户看到的标尺就是当前折行位置。
   * @returns {number} 半角列数
   */
  getEffectiveLineWidth() {
    return resolveMaxLineWidth();
  }

  /**
   * 打开一本书并渲染首屏。
   * @param {string} bookPath 实际要读取的文件路径
   * @param {{startLine?: number, startSegment?: number, progressKey?: string, jump?: boolean}} [options]
   *        startLine 起始行；startSegment 该行内的折行段序号；progressKey 进度归属键，缺省等于 bookPath；
   *        jump 表示这次打开来自「跳转」，提示语会相应改成已跳转
   * @returns {boolean} 是否成功打开
   */
  openBook(bookPath, options = {}) {
    const startLine = Number.isInteger(options.startLine) ? options.startLine : 0;
    const startSegment = Number.isInteger(options.startSegment) ? options.startSegment : 0;
    const progressKey = options.progressKey || bookPath;
    const fromJump = options.jump === true;

    let content;
    try {
      const stat = fs.statSync(bookPath);
      if (stat.size > LARGE_FILE_WARNING_SIZE) {
        vscode.window.showInformationMessage('这本书体积较大，加载可能需要几秒，请稍候。');
      }
      content = fs.readFileSync(bookPath, 'utf-8');
    } catch (error) {
      console.error(`读取书籍失败：${bookPath}`, error);
      vscode.window.showErrorMessage(`读取书籍失败：${error.message}`);
      return false;
    }

    // 与「跳转」功能共用同一套切分规则，保证行号语义一致
    const lines = splitBookContent(content);

    if (lines.length === 0) {
      vscode.window.showErrorMessage('这本书没有可阅读的内容');
      return false;
    }

    this.bookFilePath = bookPath;
    this.progressKey = progressKey;
    this.lines = lines;
    this.lineIndex = clampIndex(startLine, lines.length);
    // 段序号可能来自跳转，按该行实际折行段数夹取，避免停在不存在的位置
    const segments = wrapText(lines[this.lineIndex], resolveMaxLineWidth()).length;
    this.segment = Math.min(Math.max(0, startSegment), Math.max(0, segments - 1));
    this.endNotified = false;
    this.pageHistory = [];
    this.pageNext = null;

    this.showCurrentLine();

    // 面板获得焦点时可能没有活动编辑器，showCurrentLine 会提前返回而不写进度；
    // 这里再落一次，保证「跳转打开新书」后重开面板看到的也是新位置
    this.persistProgress();

    // 阅读状态成立，放开翻页/结束快捷键（when: editorTextFocus && workchill.isReading）
    this.updateReadingContext(true);

    if (fromJump) {
      const total = this.lines.length;
      vscode.window.showInformationMessage(`已跳转到第 ${this.lineIndex + 1}/${total} 行`);
    } else if (this.lineIndex > 0) {
      vscode.window.showInformationMessage(`已从第 ${this.lineIndex + 1} 行继续阅读`);
    } else {
      vscode.window.showInformationMessage('开始阅读');
    }
    return true;
  }

  /**
   * 判断某个路径的书是否正是当前正在阅读的书。
   * 进度键在 epub 场景是 epub 路径，在 Windows 上还可能出现盘符大小写差异，
   * 因此统一按「规范化后忽略大小写」比较。
   * @param {string} bookPath 书籍路径
   * @returns {boolean}
   */
  isReadingBook(bookPath) {
    if (!this.isReading() || !bookPath || !this.progressKey) return false;
    if (this.progressKey === bookPath) return true;
    if (process.platform !== 'win32') return false;

    return path.normalize(this.progressKey).toLowerCase() === path.normalize(bookPath).toLowerCase();
  }

  /**
   * 当前正在阅读的书籍路径（进度键）。
   * 设置面板用它标记「正在阅读」并决定跳转是就地定位还是打开新书。
   * @returns {string} 没有在阅读时返回空字符串
   */
  getCurrentBookPath() {
    return this.isReading() && this.progressKey ? this.progressKey : '';
  }

  /**
   * 当前正文行数组（只读，调用方不要修改）。
   * @returns {string[]} 行数组
   */
  getCurrentLines() {
    return this.lines;
  }

  /**
   * 当前阅读位置（源行 + 行内段序号）。
   *
   * 设置面板用它把「跳转 → 按章节」的默认选项定位到用户正在读的那一章。
   * 这里读的是内存状态而不是进度文件：翻页有 500ms 防抖，刚翻过一页就打开面板时，
   * 磁盘上的位置可能还落后一页，用内存值才不会指到上一章。
   *
   * @returns {{line: number, segment: number}|null} 没有在阅读时返回 null
   */
  getCurrentPosition() {
    if (!this.isReading()) return null;

    return {
      line: Number.isInteger(this.lineIndex) ? this.lineIndex : 0,
      segment: Number.isInteger(this.segment) ? this.segment : 0,
    };
  }

  /**
   * 直接跳到指定位置（源行 + 行内段序号）并重新渲染。
   *
   * 与翻页的区别：
   * 1. 清空翻页历史——跳转是一次断点移动，按 PageUp 应该回到「上一页」而不是跳转前的位置；
   * 2. 段序号按该行实际折出来的段数夹取，避免宽度变化后停在不存在的位置；
   * 3. 渲染后会立即写回进度，保证「跳转后重新打开面板」显示的是新位置。
   *
   * @param {number} lineIndex 目标源行索引
   * @param {number} [segment] 该行内的折行段序号
   * @returns {boolean} 是否成功定位
   */
  jumpTo(lineIndex, segment = 0) {
    if (!this.isReading()) return false;
    if (!Number.isInteger(lineIndex)) {
      vscode.window.showErrorMessage('跳转位置无效');
      return false;
    }

    const line = clampIndex(lineIndex, this.lines.length);
    const segments = wrapText(this.lines[line], resolveMaxLineWidth()).length;
    const startSegment = Number.isInteger(segment) && segment > 0 ? segment : 0;
    // 段序号越界时落到最后一个可见段，宁可重显一点也不要跳到不存在的段
    this.segment = Math.min(startSegment, Math.max(0, segments - 1));
    this.lineIndex = line;

    this.pageHistory = [];
    this.endNotified = false;

    this.showCurrentLine();
    // 面板获得焦点时可能没有活动编辑器，showCurrentLine 会提前返回而不写进度；
    // 跳转是明确的进度变更，这里再落一次，保证「跳转后重开面板」看到的是新位置
    this.persistProgress();
    return true;
  }

  /**
   * 构建当前页要显示的文本行。
   *
   * 分页单位是「显示行」，普通行、长行的续段、跨页切换都按同一套规则处理：
   * 1. 每页最多装 pageCapacity 个显示行，pageCapacity = min(每页行数配置, 编辑器可用行数)；
   * 2. 每个源行先按最大宽度折成若干段，一段对应一个显示行；数组里的空行也占一个显示行，
   *    这样它才起到段落间隔的作用；
   * 3. 长行装满一页后仍有剩余段，下一页从剩余段继续，直到该行所有段显示完才取下一行；
   * 4. 一页可以同时装「某个长行的尾段」和「下一个源行的开头」，保证阅读顺序连续：
   *    既不跳过内容，也不把同一段重复显示。
   *
   * @param {number} docLineCount 编辑器文档总行数，用于限制最多能贴多少行装饰
   * @param {number} perPage 每页最多显示多少个显示行
   * @param {number} maxWidth 每行最大显示宽度（半角单位）
   * @returns {{rows: {text: string, line: number, segment: number}[], next: {line: number, segment: number}, atEnd: boolean}}
   */
  buildPage(docLineCount, perPage, maxWidth) {
    const rows = [];
    const docCapacity = Number.isFinite(docLineCount) && docLineCount > 0 ? docLineCount : Infinity;
    // 一页能装下的显示行数：既受「每页行数」配置约束，也不能超过编辑器实际行数，
    // 否则会贴到文档外面去，装饰不显示也白占一页的容量
    const pageCapacity = Math.max(1, Math.min(normalizeLinesPerPage(perPage), docCapacity));

    let line = this.lineIndex;
    let segment = this.segment;

    while (line < this.lines.length && rows.length < pageCapacity) {
      const segments = wrapText(this.lines[line], maxWidth);

      // 理论上 wrapText 至少返回一段；这里仍做防御，避免异常输入导致死循环
      if (segments.length === 0) {
        line += 1;
        segment = 0;
        continue;
      }

      // 折行宽度变大后，进度里的段序号可能越界。
      // 此时退到该行最后一段而不是直接跳过整行，宁可重显一点也不能丢内容。
      if (segment >= segments.length) {
        segment = segments.length - 1;
      }

      // 取「本页还能放几个显示行」与「这一行还剩几段」的较小值
      const take = Math.min(pageCapacity - rows.length, segments.length - segment);
      for (let i = 0; i < take; i += 1) {
        rows.push({ text: segments[segment + i], line, segment: segment + i });
      }
      segment += take;

      // 本页已满而这一行还有剩余段：把断点留在行内，下一页继续显示剩余分段
      if (segment < segments.length) break;

      // 这一行已经全部显示完，才继续取书中的下一行
      line += 1;
      segment = 0;
    }

    // 下一页起点：可能是行内某一段（长行未显示完），也可能是下一行开头
    const next = { line: Math.min(line, this.lines.length), segment };
    return { rows, next, atEnd: next.line >= this.lines.length };
  }

  /**
   * 渲染当前页。
   * 以活动编辑器的光标行作为锚点，向下逐行生成零宽装饰，
   * 正文通过 renderOptions.after.contentText 显示在行尾；同一源行折出来的后续段使用更大的左边距，
   * 视觉上形成悬挂缩进，能看出是哪一行折下来的。
   */
  showCurrentLine() {
    if (!this.isReading()) return;

    const editor = this.pickEditor();
    if (!editor) {
      this.updateStatusBar('点击编辑器任意位置后即可翻页');
      return;
    }

    this.clearDecorations();

    const perPage = normalizeLinesPerPage(getLinesPerPage());
    const maxWidth = resolveMaxLineWidth();
    const docLineCount = editor.document ? editor.document.lineCount : 0;
    const page = this.buildPage(docLineCount, perPage, maxWidth);

    const configuredFontSize = getFontSize();
    const fontSize = Number.isFinite(configuredFontSize) && configuredFontSize > 0 ? configuredFontSize : 14;
    // 颜色留空时跟随主题，避免浅色主题下固定的浅灰文字看不清
    const color = getFontColor() || new vscode.ThemeColor('editorCodeLens.foreground');

    // 光标贴近文件末尾时，把整块装饰上移，保证这一页能完整显示而不是被截断
    const cursorLine = editor.selection.active.line;
    const maxStartLine = Number.isFinite(docLineCount) && docLineCount > 0
      ? Math.max(0, docLineCount - page.rows.length)
      : cursorLine;
    const anchorLine = Math.min(cursorLine, maxStartLine);

    const decorations = [];
    page.rows.forEach((row, offset) => {
      // 空行只占位置不渲染文字，天然形成段落间隔
      if (!row.text || row.text.trim() === '') return;

      const position = new vscode.Position(anchorLine + offset, 0);
      decorations.push({
        range: new vscode.Range(position, position),
        renderOptions: {
          after: {
            contentText: row.text,
            fontStyle: 'normal',
            fontWeight: 'normal',
            fontSize: `${fontSize}px`,
            color,
            // 折行产生的续行多缩进两格，和源行首行区分开
            margin: row.segment > 0 ? '0 0 0 4em' : '0 0 0 2em',
          },
        },
      });
    });

    const decorationType = vscode.window.createTextEditorDecorationType({});
    editor.setDecorations(decorationType, decorations);

    this.decorationType = decorationType;
    this.decorationEditor = editor;
    this.pageNext = page.next;
    this.pageAtEnd = page.atEnd;

    this.updateStatusBar();
    this.persistProgress();
  }

  /**
   * 选择用于渲染的编辑器。
   * 优先使用当前活动编辑器（这样在任何文件里都能看书），
   * 其次复用上次渲染的编辑器（例如焦点落到设置面板上时）。
   * @returns {vscode.TextEditor|null}
   */
  pickEditor() {
    if (vscode.window.activeTextEditor) return vscode.window.activeTextEditor;

    if (this.decorationEditor) {
      try {
        if (!this.decorationEditor.document.isClosed) return this.decorationEditor;
      } catch {
        // 编辑器可能已经被销毁，忽略并退化到「无可用编辑器」
      }
    }
    return null;
  }

  /**
   * 清除当前装饰。
   * 编辑器被关闭后调用 setDecorations 会抛异常，这里逐项兜底，
   * 保证任何情况下都不会卡在「旧装饰清不掉」的状态。
   */
  clearDecorations() {
    if (!this.decorationType) return;

    try {
      if (this.decorationEditor) {
        this.decorationEditor.setDecorations(this.decorationType, []);
      }
    } catch {
      // 编辑器已销毁，装饰会随编辑器一起回收
    }

    try {
      this.decorationType.dispose();
    } catch {
      // 重复 dispose 不影响后续渲染
    }

    this.decorationType = null;
    this.decorationEditor = null;
  }

  /**
   * 记录当前页起点，供「上一页」精确回退。
   * 页面宽度、每页行数都可能被改，靠固定步进回退会跳到页面中间，
   * 所以这里直接记住每次翻页前的起点。
   */
  pushPageHistory() {
    this.pageHistory.push({ line: this.lineIndex, segment: this.segment });
    if (this.pageHistory.length > MAX_PAGE_HISTORY) this.pageHistory.shift();
  }

  /**
   * 下一页。
   */
  nextPage() {
    if (!this.isReading()) return;

    const next = this.pageNext;
    if (!next || next.line >= this.lines.length) {
      this.updateStatusBar('已经是最后一页，按 End 退出阅读');
      return;
    }

    this.pushPageHistory();
    this.lineIndex = next.line;
    this.segment = next.segment || 0;
    this.showCurrentLine();

    if (this.pageAtEnd) this.notifyEndOnce();
  }

  /**
   * 从给定位置往回退一个显示行。
   * 长行内部的回退就是「段序号 - 1」；退到段首后再往前跳到上一个源行的最后一个段，
   * 这样「上一页」在长行跨页时也能精确回到上一屏，而不是整行整行地跳。
   * @param {{line: number, segment: number}} position 当前位置
   * @param {number} maxWidth 折行宽度，用于确定上一个源行折成了几段
   * @returns {{line: number, segment: number}} 回退后的位置；已在书首时原样返回
   */
  stepBackOneRow(position, maxWidth) {
    if (position.segment > 0) {
      return { line: position.line, segment: position.segment - 1 };
    }

    let line = position.line - 1;
    while (line >= 0) {
      const segments = wrapText(this.lines[line], maxWidth);
      if (segments.length > 0) return { line, segment: segments.length - 1 };
      line -= 1;
    }
    return { line: 0, segment: 0 };
  }

  /**
   * 上一页。
   * 优先回到历史里记录的页起点（宽度或每页行数改过也不会跳错）；
   * 没有历史（例如刚续读就按 PageUp）时按「显示行」回退「每页行数」步。
   */
  previousPage() {
    if (!this.isReading()) return;

    if (this.lineIndex === 0 && this.segment === 0) {
      this.updateStatusBar('已经是第一页');
      return;
    }

    const target = this.pageHistory.pop();
    if (target) {
      this.lineIndex = target.line;
      this.segment = target.segment;
    } else {
      const perPage = normalizeLinesPerPage(getLinesPerPage());
      const maxWidth = resolveMaxLineWidth();
      let position = { line: this.lineIndex, segment: this.segment };

      for (let i = 0; i < perPage; i += 1) {
        const previous = this.stepBackOneRow(position, maxWidth);
        if (previous.line === position.line && previous.segment === position.segment) break;
        position = previous;
      }

      this.lineIndex = position.line;
      this.segment = position.segment;
    }

    this.showCurrentLine();
  }

  /**
   * 停止阅读并清理全部状态。
   * 必须把 progressKey / bookFilePath 一并置空，否则 isReading() 仍为 true，
   * 用户停止后只要改一下字号就会被重新「渲染」出正文。
   */
  stop() {
    this.clearDecorations();

    this.bookFilePath = null;
    this.progressKey = null;
    this.lines = [];
    this.lineIndex = 0;
    this.segment = 0;
    this.pageNext = null;
    this.pageAtEnd = false;
    this.pageHistory = [];
    this.endNotified = false;

    this.hideStatusBar();
    // 退出阅读后把 End / PageUp / PageDown 还给编辑器，恢复正常光标与滚动行为
    this.updateReadingContext(false);
    // 停止阅读后不一定还有下一次翻页，立即把进度落盘
    flushProgress();
  }

  /**
   * 把当前位置写回进度文件。键使用 progressKey，
   * 这样 epub 书也能用「epub 路径」查到进度，而不是只能查到转换后的 txt。
   */
  persistProgress() {
    if (!this.progressKey) return;
    saveReadingProgress(this.progressKey, this.lineIndex, this.lines.length, this.segment);
  }

  /**
   * 首次到达末尾时提示一次，避免每次停在末页都弹窗。
   */
  notifyEndOnce() {
    if (this.endNotified) return;
    this.endNotified = true;
    vscode.window.showInformationMessage('已到书籍末尾，按 End 键退出阅读');
  }

  /**
   * 确保状态栏项已创建。
   * @returns {vscode.StatusBarItem}
   */
  ensureStatusBar() {
    if (!this.statusBarItem) {
      this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
      this.statusBarItem.tooltip = 'PageUp / PageDown 翻页，End 退出阅读';
    }
    return this.statusBarItem;
  }

  /**
   * 更新状态栏。传入文本时直接显示该提示，不传则显示当前阅读进度。
   * @param {string} [message] 临时提示文本
   */
  updateStatusBar(message) {
    const item = this.ensureStatusBar();

    if (message) {
      item.text = message;
      item.show();
      return;
    }

    if (!this.isReading()) {
      this.hideStatusBar();
      return;
    }

    const percent = progressPercent(this.lineIndex, this.lines.length);
    // 几十万行的大部头读了几十行，整数百分比会显示 0%，容易被误认为没有进度
    const percentText = percent === 0 && this.lineIndex > 0 ? '<1' : String(percent);

    // 长行会被拆成多页显示，进度百分比在这一行内不会变化，
    // 因此额外标出「该行第几段」，让用户知道翻页确实前进了、还有几屏才到下一行
    let segmentInfo = '';
    if (this.segment > 0) {
      const totalSegments = wrapText(this.lines[this.lineIndex] || '', resolveMaxLineWidth()).length;
      if (totalSegments > 1) {
        const currentSegment = Math.min(this.segment + 1, totalSegments);
        segmentInfo = ` · 该行 ${currentSegment}/${totalSegments} 段`;
      }
    }

    item.text = `$(book) ${percentText}% · ${this.lineIndex + 1}/${this.lines.length} 行${segmentInfo}`;
    item.show();
  }

  /**
   * 隐藏并释放状态栏项。
   */
  hideStatusBar() {
    if (!this.statusBarItem) return;
    this.statusBarItem.hide();
    this.statusBarItem.dispose();
    this.statusBarItem = null;
  }
}

// 导出单例：插件内所有命令共享同一份阅读状态
module.exports = new BookReader();
