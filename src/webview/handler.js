const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { getBookFolderPath, getLinesPerPage, updateConfig } = require('../config');
const { openBookFromPath } = require('../services/openBook');
const { ensureTxtCache, toTxtPath } = require('../services/epubReader');
const {
  getReadingProgress,
  getBookProgress,
  findProgressKey,
  flushProgress,
} = require('../services/progress');
const { buildProgressView } = require('../utils/progressView');
const bookReader = require('../services/bookReader');
const { getBookStructure } = require('../services/bookStructure');
const { normalizeLinesPerPage } = require('../utils/pagination');
const {
  normalizePageInput,
  checkPageRange,
  normalizePercentInput,
  rowForPage,
  rowForPercent,
  pageForRow,
  percentForRow,
  chapterIndexAtLine,
} = require('../utils/jumpTarget');

/**
 * 面板与扩展之间的协议版本。
 *
 * 设置面板的 HTML 每次打开都会从磁盘重新读取，而插件代码只有在「重载窗口 / 重启 VS Code」
 * 之后才会换成新版本。于是会出现「面板是新的、插件还是旧的」这种版本错配：
 * 面板发的新命令会被旧代码的 switch 默认分支静默丢弃，界面就永远停在「正在统计书籍结构…」。
 * 面板连上来时先握手，拿不到回应就明确提示需要重载窗口，把静默卡死变成可诊断的提示。
 */
const PROTOCOL_VERSION = 2;

/** 握手回复里声明的能力，面板据此判断跳转相关功能是否真的可用 */
const CAPABILITIES = ['jump'];

/**
 * 设置面板的消息路由。
 * Webview 只能通过 postMessage 与扩展通信，这里把各类消息分发到具体处理函数。
 * @param {{command: string, seq?: number}} message 来自 Webview 的消息
 * @param {vscode.WebviewPanel} panel 消息来源面板
 */
function handleWebviewMessage(message, panel) {
  if (!message || typeof message.command !== 'string') return;

  switch (message.command) {
    case 'hello':
      handleHello(message, panel);
      break;
    case 'selectDirectory':
      handleSelectDirectory(panel);
      break;
    case 'saveSettings':
      handleSaveSettings(message);
      break;
    case 'selectFile':
      handleSelectFile(message, panel);
      break;
    case 'requestJumpInfo':
      handleRequestJumpInfo(message, panel);
      break;
    case 'jump':
      handleJump(message, panel);
      break;
    default:
      handleUnknownCommand(message, panel);
      break;
  }
}

/**
 * 回应面板的握手，声明当前插件代码的协议版本与能力。
 * @param {{seq?: number}} message Webview 消息
 * @param {vscode.WebviewPanel} panel 设置面板
 */
function handleHello(message, panel) {
  panel.webview.postMessage({
    command: 'helloReply',
    seq: message.seq,
    protocolVersion: PROTOCOL_VERSION,
    capabilities: CAPABILITIES,
  });
}

/**
 * 处理未知命令。
 *
 * 不静默丢弃：面板收到明确回包后可以立刻提示「插件代码与面板不匹配」，
 * 而不是让用户对着一个永远转圈的「正在统计…」猜哪里坏了。
 * 没有 seq 的消息（扩展本身不认识、也不属于任何一次请求）只在日志里留痕。
 *
 * @param {{command: string, seq?: number}} message Webview 消息
 * @param {vscode.WebviewPanel} panel 设置面板
 */
function handleUnknownCommand(message, panel) {
  console.warn(`未知的设置面板消息：${message.command}`);

  if (typeof message.seq !== 'number') return;

  panel.webview.postMessage({
    command: 'unknownCommand',
    seq: message.seq,
    requestCommand: message.command,
  });
}

/**
 * 选择书籍目录并刷新列表。
 * @param {vscode.WebviewPanel} panel 设置面板
 */
async function handleSelectDirectory(panel) {
  const folderUri = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
  });

  if (folderUri && folderUri[0]) {
    await updateConfig('bookFolder', folderUri[0].fsPath);
    updateFileList(panel);
  }
}

/**
 * 查询一本书的进度。
 * epub 的进度现在记在 epub 路径上，但旧版本记在转换后的 txt 路径上，
 * 两个键都查一下可以让升级用户的历史进度继续显示。
 * 返回 null 表示确实没有记录，「有没有读过」必须用这个判断，
 * 不能用百分比是否大于 0 来判断（大部头读了几十行百分比仍是 0%）。
 * @param {Object} progressMap 全部进度
 * @param {string} filePath 书籍路径
 * @returns {{currentLine?: number, segment?: number, totalLines?: number, timestamp?: number}|null} 进度对象
 */
function lookupProgress(progressMap, filePath) {
  const key = findProgressKey(progressMap, filePath);
  if (key) return progressMap[key] || null;

  if (path.extname(filePath).toLowerCase() === '.epub') {
    const legacyKey = findProgressKey(progressMap, toTxtPath(filePath));
    if (legacyKey) return progressMap[legacyKey] || null;
  }

  return null;
}

/**
 * 列出书籍目录并把结果推给 Webview。
 * @param {vscode.WebviewPanel} panel 设置面板
 */
function updateFileList(panel) {
  const bookFolderPath = getBookFolderPath();

  if (!bookFolderPath || !fs.existsSync(bookFolderPath)) {
    panel.webview.postMessage({
      command: 'updateFileList',
      currentFolder: bookFolderPath || '未设置书籍目录',
      currentBook: bookReader.getCurrentBookPath(),
      files: [],
    });
    return;
  }

  let fileNames = [];
  try {
    fileNames = fs.readdirSync(bookFolderPath);
  } catch (error) {
    console.error(`读取书籍目录失败：${bookFolderPath}`, error);
  }

  const progressMap = getReadingProgress();
  const files = fileNames
    .filter((file) => ['.txt', '.epub'].includes(path.extname(file).toLowerCase()))
    .map((file) => {
      const filePath = path.join(bookFolderPath, file);
      return {
        name: file,
        path: filePath,
        progress: buildProgressView(lookupProgress(progressMap, filePath)),
      };
    });

  panel.webview.postMessage({
    command: 'updateFileList',
    currentFolder: bookFolderPath,
    // 正在阅读的书会标出「（正在阅读）」，跳转时也能直接就地定位
    currentBook: bookReader.getCurrentBookPath(),
    files,
  });
}

/**
 * 保存阅读设置。
 * 非法输入不直接报错，而是回落到安全默认值，避免面板里输错一个字符就整页设置失效。
 * 折行宽度允许 0，表示跟随编辑器的 wordWrapColumn。
 * @param {{linesPerPage: *, fontSize: *, fontColor: *, maxLineWidth: *}} message Webview 传来的设置
 */
async function handleSaveSettings(message) {
  const linesPerPage = Number.parseInt(message.linesPerPage, 10);
  const fontSize = Number.parseInt(message.fontSize, 10);
  const fontColor = typeof message.fontColor === 'string' ? message.fontColor.trim() : '';
  const maxLineWidth = Number.parseInt(message.maxLineWidth, 10);

  try {
    await updateConfig('linesPerPage', Number.isFinite(linesPerPage) && linesPerPage > 0 ? linesPerPage : 1);
    await updateConfig('fontSize', Number.isFinite(fontSize) && fontSize >= 8 && fontSize <= 72 ? fontSize : 14);
    // 空字符串表示「跟随编辑器主题颜色」
    await updateConfig('fontColor', fontColor);
    // 0 表示按字号自动估算；负数等非法值同样按 0 处理
    await updateConfig('maxLineWidth', Number.isFinite(maxLineWidth) && maxLineWidth > 0 ? maxLineWidth : 0);
    vscode.window.showInformationMessage('设置已保存并生效');
  } catch (error) {
    vscode.window.showErrorMessage(`保存设置失败：${error.message}`);
  }
}

/**
 * 确认是否要放弃已有进度重新开始。
 * 「开始阅读 / 重新开始」会把进度重置到第 1 行，误点一次就会丢掉读到一半的位置，
 * 因此有进度时弹一次模态确认；没有进度则直接放行。
 * @param {string} filePath 书籍路径
 * @returns {Promise<boolean>} true 表示可以重新开始
 */
async function confirmRestart(filePath) {
  const saved = getBookProgress(filePath);
  const currentLine = saved && Number.isInteger(saved.currentLine) ? saved.currentLine : 0;
  if (currentLine <= 0) return true;

  const choice = await vscode.window.showWarningMessage(
    `《${path.basename(filePath)}》已读到第 ${currentLine + 1} 行，重新开始会覆盖这条进度。`,
    { modal: true },
    '重新开始'
  );
  return choice === '重新开始';
}

/**
 * 在设置面板里点「开始阅读 / 继续阅读」后打开书籍。
 * 只有真正进入阅读才关闭面板，失败时保留面板让用户重试。
 * @param {{file: string, startLine?: number, resume?: boolean, force?: boolean}} message Webview 消息
 * @param {vscode.WebviewPanel} panel 设置面板
 */
async function handleSelectFile(message, panel) {
  // 非续读即「从头开始」，有进度时需要用户二次确认
  if (message.resume !== true) {
    const ok = await confirmRestart(message.file);
    if (!ok) return;
  }

  const success = await openBookFromPath(message.file, {
    startLine: message.startLine,
    resume: message.resume === true,
    force: message.force === true,
  });

  if (success) panel.dispose();
}

/**
 * 构建跳转所需的书籍结构（行数、页数、章节）。
 * 折行宽度与每页行数取「当前配置值」，和阅读时实际使用的分页口径保持一致。
 * @param {string} file 书籍路径
 * @returns {ReturnType<typeof getBookStructure>} 结构；书籍不存在时返回 null
 */
function buildStructure(file) {
  return getBookStructure(file, {
    width: bookReader.getEffectiveLineWidth(),
    perPage: normalizeLinesPerPage(getLinesPerPage()),
  });
}

/**
 * 取一本书「当前读到哪里」，用于把跳转面板的默认页码、默认章节落在正在读的位置。
 *
 * 优先用阅读器内存里的位置：翻页写盘有 500ms 防抖，刚翻过一页就打开面板时，
 * 进度文件里的行号可能还落后一页。没在阅读这本书时退回进度记录，
 * 这样即使中途停止了阅读，重新打开面板也能定位到上次停下的位置。
 *
 * 返回的是完整定位而不是单个行号：长行被折成多段时，同一行会跨页，
 * 少了段序号就分不清用户到底停在该行的第几段（也就是第几页）。
 *
 * @param {string} file 书籍路径
 * @returns {{line: number, segment: number}|null} 源行索引 + 行内段序号；既没在阅读也没有进度记录时返回 null
 */
function resolveCurrentPosition(file) {
  if (bookReader.isReadingBook(file)) {
    const live = bookReader.getCurrentPosition();
    if (live) return live;
  }

  const saved = lookupProgress(getReadingProgress(), file);
  if (saved && Number.isInteger(saved.currentLine)) {
    return {
      line: saved.currentLine,
      segment: Number.isInteger(saved.segment) ? saved.segment : 0,
    };
  }

  return null;
}

/**
 * 处理「请求跳转信息」。
 * epub 尚未解析时不做耗时转换，只回一个 needsParse 标记，
 * 面板会提示「首次跳转会先解析」，真正跳转时再解析，避免只是下拉切换就卡住。
 * @param {{file?: string, seq?: number}} message Webview 消息
 * @param {vscode.WebviewPanel} panel 设置面板
 */
async function handleRequestJumpInfo(message, panel) {
  const file = typeof message.file === 'string' ? message.file : '';
  const seq = message.seq;

  if (!file) {
    panel.webview.postMessage({
      command: 'updateJumpInfo',
      seq,
      file,
      error: '请先选择要跳转的书籍',
    });
    return;
  }

  try {
    const structure = buildStructure(file);
    if (!structure) {
      panel.webview.postMessage({
        command: 'updateJumpInfo',
        seq,
        file,
        error: `读取不到书籍内容：${path.basename(file)}`,
      });
      return;
    }

    // 章节数据量可能很大，只把面板需要的字段发过去
    const chapters = structure.chapters.map((chapter) => ({
      title: chapter.title,
      line: chapter.line,
      page: chapter.page,
    }));

    // 面板的「按章节」是默认方式，默认选项要落在用户正在读的那一章，
    // 而不是每次都从头开始选第一章。书被改短时把行号夹回有效范围，避免算出不存在的章节。
    const lastLine = Math.max(0, structure.totalLines - 1);
    const rawPosition = structure.needsParse ? null : resolveCurrentPosition(file);
    const currentLine = rawPosition === null
      ? null
      : Math.min(Math.max(0, rawPosition.line), lastLine);
    const currentChapterIndex = chapterIndexAtLine(chapters, currentLine);
    const currentChapter = currentChapterIndex >= 0 ? chapters[currentChapterIndex] : null;

    // 「按页数」「按百分比」同样要默认填当前位置：页码是按显示行算的，
    // 长行折段后一行会跨页，所以必须先把源行换算成显示行再换算页码。
    const currentRow = currentLine === null
      ? null
      : structure.rowAtPosition(currentLine, rawPosition.segment);
    const currentPage = currentRow === null ? null : pageForRow(currentRow, structure.perPage);
    const currentPercent = currentRow === null ? null : percentForRow(currentRow, structure.totalRows);

    panel.webview.postMessage({
      command: 'updateJumpInfo',
      seq,
      file,
      needsParse: structure.needsParse,
      totalLines: structure.totalLines,
      totalRows: structure.totalRows,
      totalPages: structure.totalPages,
      perPage: structure.perPage,
      lineWidth: structure.lineWidth,
      chapters,
      chaptersTruncated: structure.chaptersTruncated,
      currentBook: bookReader.getCurrentBookPath(),
      // currentLine 只用于说明「已经读到第几行」，面板不拿它做跳转
      currentLine,
      currentChapterIndex,
      // 章节下拉的 option 用 line 作为 value，面板据此选中默认项
      currentChapterLine: currentChapter ? currentChapter.line : null,
      // 页码/百分比输入的默认值；没有进度时是 null，面板回退到第 1 页、0%
      currentRow,
      currentPage,
      currentPercent,
    });
  } catch (error) {
    console.error(`统计书籍结构失败：${file}`, error);
    panel.webview.postMessage({
      command: 'updateJumpInfo',
      seq,
      file,
      error: `统计书籍结构失败：${error.message}`,
    });
  }
}

/**
 * 把「页数 / 百分比 / 章节」输入换算成阅读器定位。
 * @param {Object} structure 书籍结构
 * @param {string} mode 跳转方式：page | percent | chapter
 * @param {*} value 用户输入（章节模式下是章节所在行号）
 * @returns {{position: {line: number, segment: number}, page: number, percent: number}|{error: string}}
 */
function resolveJumpTarget(structure, mode, value) {
  if (!structure || structure.needsParse) {
    return { error: '这本书还没解析出正文，请先打开一次再跳转' };
  }

  if (mode === 'page') {
    const parsed = normalizePageInput(value);
    if (parsed.error) return { error: parsed.error };

    const rangeError = checkPageRange(parsed.page, structure.totalPages);
    if (rangeError) return { error: rangeError };

    const row = rowForPage(parsed.page, structure.perPage, structure.totalRows);
    return {
      position: structure.positionAtRow(row),
      page: parsed.page,
      percent: percentForRow(row, structure.totalRows),
    };
  }

  if (mode === 'percent') {
    const parsed = normalizePercentInput(value);
    if (parsed.error) return { error: parsed.error };

    const row = rowForPercent(parsed.percent, structure.totalRows);
    return {
      position: structure.positionAtRow(row),
      page: pageForRow(row, structure.perPage),
      percent: parsed.percent,
    };
  }

  if (mode === 'chapter') {
    const line = Number(value);
    if (!Number.isInteger(line) || line < 0 || line >= structure.totalLines) {
      return { error: '请选择一个有效的章节' };
    }

    const chapter = structure.chapters.find((item) => item.line === line);
    if (!chapter) return { error: '没有找到该章节，请重新选择' };

    return {
      position: { line: chapter.line, segment: 0 },
      page: chapter.page,
      percent: percentForRow(chapter.row, structure.totalRows),
    };
  }

  return { error: `不支持的跳转方式：${mode || '未知'}` };
}

/**
 * 处理「跳转」请求。
 *
 * 流程：解析/读取正文 → 校验并换算目标位置 → 就地定位或按该位置打开书籍 → 刷新面板进度。
 * 任何一步失败都只回提示、不改变当前阅读状态，避免用户点了跳转反而丢失当前位置。
 *
 * @param {{file?: string, mode?: string, value?: *, seq?: number}} message Webview 消息
 * @param {vscode.WebviewPanel} panel 设置面板
 */
async function handleJump(message, panel) {
  const file = typeof message.file === 'string' ? message.file : '';
  const seq = message.seq;

  const reply = (ok, text) => {
    panel.webview.postMessage({ command: 'jumpResult', seq, file, ok, message: text });
  };

  if (!file) {
    reply(false, '请先选择要跳转的书籍');
    return;
  }

  if (!fs.existsSync(file)) {
    reply(false, `找不到书籍文件：${path.basename(file)}`);
    return;
  }

  // epub 首次跳转需要先有缓存 txt，才能统计行数与章节
  if (path.extname(file).toLowerCase() === '.epub') {
    try {
      await ensureTxtCache(file);
    } catch (error) {
      console.error(`解析 EPUB 失败：${file}`, error);
      reply(false, `解析 EPUB 失败：${error.message}`);
      return;
    }
  }

  let structure;
  try {
    structure = buildStructure(file);
  } catch (error) {
    console.error(`统计书籍结构失败：${file}`, error);
    reply(false, `统计书籍结构失败：${error.message}`);
    return;
  }

  const target = resolveJumpTarget(structure, message.mode, message.value);
  if (target.error) {
    reply(false, target.error);
    return;
  }

  const position = target.position;
  const wasReading = bookReader.isReadingBook(file);

  let ok = false;
  try {
    if (wasReading) {
      ok = bookReader.jumpTo(position.line, position.segment);
    } else {
      ok = await openBookFromPath(file, {
        startLine: position.line,
        startSegment: position.segment,
        jump: true,
      });
    }
  } catch (error) {
    console.error(`跳转失败：${file}`, error);
    reply(false, `跳转失败：${error.message}`);
    return;
  }

  if (!ok) {
    reply(false, '跳转失败，请稍后重试');
    return;
  }

  // 跳转是一次明确的进度变更，立即落盘，避免 500ms 防抖窗口内关闭窗口导致进度没保存
  flushProgress();

  const action = wasReading ? '已跳到' : `已打开《${path.basename(file)}》并跳到`;
  reply(
    true,
    `${action}第 ${position.line + 1}/${structure.totalLines} 行（第 ${target.page}/${structure.totalPages} 页，${target.percent}%）`
  );

  // 进度条与「继续阅读」按钮要反映新位置
  updateFileList(panel);
}

module.exports = {
  handleWebviewMessage,
  updateFileList,
  resolveJumpTarget,
  PROTOCOL_VERSION,
};
