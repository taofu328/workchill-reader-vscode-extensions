const vscode = require('vscode');
const path = require('path');
const bookReader = require('../services/bookReader');
const { openBookFromPath, listBookFiles } = require('../services/openBook');
const { getBookFolderPath } = require('../config');
const { getReadingProgress, findProgressKey } = require('../services/progress');
const { progressPercentFine } = require('../utils/pagination');

/**
 * 把书籍目录下的文件包装成 QuickPick 选项，附带已读进度。
 * 命令面板里直接显示进度，用户不用先打开设置面板确认读到哪了。
 * 「有没有读过」看记录是否存在，不看百分比：几十万行的大部头读了几十行，
 * 百分比仍是 0%，用百分比判断会误显示成「未开始」。
 * @param {{name: string, filePath: string}[]} files 书籍文件列表
 * @returns {vscode.QuickPickItem[]} 带 filePath 的选项
 */
function buildBookItems(files) {
  const progressMap = getReadingProgress();

  return files.map((file) => {
    const key = findProgressKey(progressMap, file.filePath);
    const saved = key ? progressMap[key] : null;
    const hasProgress = Boolean(saved);
    const percent = saved ? progressPercentFine(saved.currentLine, saved.totalLines) : 0;
    const totalLines = saved && Number.isInteger(saved.totalLines) ? saved.totalLines : 0;
    const currentLine = saved && Number.isInteger(saved.currentLine) ? saved.currentLine : 0;

    // 行数比百分比更能说明读到哪了，尤其是大部头
    const description = hasProgress
      ? totalLines > 0
        ? `已读 ${percent}%（第 ${currentLine + 1}/${totalLines} 行）`
        : `已读 ${percent}%`
      : '未开始';

    return {
      label: file.name,
      description,
      detail: file.filePath,
      filePath: file.filePath,
    };
  });
}

/**
 * 从书籍目录里选一本书。
 * @param {string} placeholder QuickPick 提示语
 * @param {string} [filterExt] 只保留指定扩展名（含点号）
 * @returns {Promise<{filePath: string}|undefined>} 用户取消时返回 undefined
 */
async function pickBook(placeholder, filterExt) {
  const folder = getBookFolderPath();
  if (!folder) {
    vscode.window.showErrorMessage('请先选择书籍目录');
    return undefined;
  }

  let files = listBookFiles(folder);
  if (filterExt) {
    files = files.filter((file) => path.extname(file.filePath).toLowerCase() === filterExt);
  }

  if (files.length === 0) {
    vscode.window.showErrorMessage(
      filterExt ? `书籍目录中没有 ${filterExt} 文件` : '书籍目录中没有找到可用的书籍文件'
    );
    return undefined;
  }

  return vscode.window.showQuickPick(buildBookItems(files), { placeHolder: placeholder });
}

function registerReadingCommands() {
  const commands = [];

  // 开始阅读：选书后优先从上次位置继续，没有记录则从头开始
  commands.push(
    vscode.commands.registerCommand('workchill.startReading', async () => {
      const picked = await pickBook('选择要阅读的书籍（有进度会自动从上次位置继续）');
      if (!picked) return;
      await openBookFromPath(picked.filePath, { resume: true });
    })
  );

  // 强制重新解析 epub：缓存 txt 与实际内容不一致、或想应用新的解析规则时使用
  commands.push(
    vscode.commands.registerCommand('workchill.reconvertEpub', async () => {
      const picked = await pickBook('选择要重新解析的 EPUB（会覆盖同名 txt 缓存）', '.epub');
      if (!picked) return;
      await openBookFromPath(picked.filePath, { resume: true, force: true });
    })
  );

  // 停止阅读：清理装饰与阅读状态
  commands.push(
    vscode.commands.registerCommand('workchill.stopReading', () => {
      bookReader.stop();
    })
  );

  // 下一页
  commands.push(
    vscode.commands.registerCommand('workchill.nextLine', () => {
      bookReader.nextPage();
    })
  );

  // 上一页
  commands.push(
    vscode.commands.registerCommand('workchill.previousLine', () => {
      bookReader.previousPage();
    })
  );

  return commands;
}

module.exports = {
  registerReadingCommands,
};
