const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const bookReader = require('./bookReader');
const { handleEpubFile } = require('./epubReader');
const { getBookProgress } = require('./progress');

/**
 * 统一的开书入口。
 *
 * 命令面板、编辑器右键、设置面板三条路径最终都走这里，
 * 避免出现「命令入口不读进度、面板入口读进度」这种同一功能两种行为的问题。
 */

/**
 * 列出目录下可作为书籍的文件。
 * @param {string} folder 书籍目录
 * @returns {{name: string, filePath: string}[]} 文件名与绝对路径；目录不可读时返回空数组
 */
function listBookFiles(folder) {
  if (!folder) return [];

  try {
    return fs
      .readdirSync(folder)
      .filter((file) => ['.txt', '.epub'].includes(path.extname(file).toLowerCase()))
      .map((file) => ({ name: file, filePath: path.join(folder, file) }));
  } catch (error) {
    console.error(`读取书籍目录失败：${folder}`, error);
    return [];
  }
}

/**
 * 解析起始位置。
 * resume 为 true 时以进度文件为准（没有记录则从头开始），否则使用调用方给的显式行号。
 * 长行被自动折成多段后，同一行内还会记录段序号 segment，用于精确续读。
 * @param {string} bookPath 书籍路径（同时也是进度键）
 * @param {{startLine?: number, resume?: boolean}} options 开书选项
 * @returns {{line: number, segment: number}} 起始行与行内段序号
 */
function resolveStartPosition(bookPath, options) {
  if (options.resume) {
    const saved = getBookProgress(bookPath);
    if (saved && Number.isInteger(saved.currentLine) && saved.currentLine > 0) {
      return {
        line: saved.currentLine,
        segment: Number.isInteger(saved.segment) && saved.segment > 0 ? saved.segment : 0,
      };
    }
    return { line: 0, segment: 0 };
  }

  return {
    line: Number.isInteger(options.startLine) && options.startLine > 0 ? options.startLine : 0,
    // 跳转可能落在长行的中间段，这里必须保留调用方给的段序号
    segment: Number.isInteger(options.startSegment) && options.startSegment > 0 ? options.startSegment : 0,
  };
}

/**
 * 按扩展名分派到对应阅读流程。
 * @param {string} bookPath 书籍绝对路径
 * @param {{startLine?: number, startSegment?: number, resume?: boolean, force?: boolean, jump?: boolean}} [options]
 *        startSegment 该行内的折行段；force 仅对 epub 生效，表示忽略已转换的缓存、强制重新解析；
 *        jump 表示本次打开来自「跳转」，提示语会相应调整
 * @returns {Promise<boolean>} 是否成功进入阅读
 */
async function openBookFromPath(bookPath, options = {}) {
  if (!bookPath) {
    vscode.window.showErrorMessage('没有可打开的书籍路径');
    return false;
  }

  const ext = path.extname(bookPath).toLowerCase();
  const start = resolveStartPosition(bookPath, options);
  const jump = options.jump === true;

  if (ext === '.epub') {
    return handleEpubFile(bookPath, {
      startLine: start.line,
      startSegment: start.segment,
      force: options.force === true,
      jump,
    });
  }

  if (ext === '.txt') {
    return bookReader.openBook(bookPath, {
      startLine: start.line,
      startSegment: start.segment,
      progressKey: bookPath,
      jump,
    });
  }

  vscode.window.showErrorMessage(`不支持的文件格式：${ext || '未知'}`);
  return false;
}

module.exports = {
  openBookFromPath,
  listBookFiles,
  resolveStartPosition,
};
