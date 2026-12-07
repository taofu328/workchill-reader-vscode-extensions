const vscode = require('vscode');
const EPub = require('epub2').EPub;
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');
const bookReader = require('./bookReader');

/**
 * 由 epub 路径推导缓存 txt 路径。
 * 用 path.parse 而不是字符串截断，避免书名本身带点号（如 a.b.epub）时切错位置。
 * @param {string} epubPath EPUB 文件绝对路径
 * @returns {string} 同名 txt 的绝对路径
 */
function toTxtPath(epubPath) {
  const parsed = path.parse(epubPath);
  return path.join(parsed.dir, `${parsed.name}.txt`);
}

/**
 * 判断已存在的缓存 txt 是否可以直接复用。
 * 条件：文件存在、内容非空、并且修改时间不早于 epub 文件。
 * 满足时跳过整本解析，避免每次打开同一本书都重新转换。
 * @param {string} epubPath EPUB 路径
 * @param {string} txtPath 缓存 txt 路径
 * @returns {boolean} 是否可复用
 */
function isTxtFresh(epubPath, txtPath) {
  try {
    const txtStat = fs.statSync(txtPath);
    const epubStat = fs.statSync(epubPath);
    return txtStat.size > 0 && txtStat.mtimeMs >= epubStat.mtimeMs;
  } catch {
    return false;
  }
}

/**
 * 解析 epub 容器，返回解析完成的实例。
 * 每次调用都新建实例，避免并发打开两本书时共用同一份内部状态。
 * @param {string} bookPath EPUB 路径
 * @returns {Promise<EPub>}
 */
function parseEpub(bookPath) {
  return new Promise((resolve, reject) => {
    const epub = new EPub(bookPath, '/imagewebroot/', '/articlewebroot/');
    epub.on('error', reject);
    epub.on('end', () => resolve(epub));
    epub.parse();
  });
}

/**
 * 从一章的 HTML 中抽取纯文本。
 * 直接把块级标签后面的内容拼成新行，否则 cheerio 的 text() 会把整章压成一行，
 * 配合「每页一行」的默认设置就会出现「一页一章」的极端情况。
 * @param {string} html 章节 HTML
 * @returns {string} 以换行结尾的纯文本
 */
function extractChapterText(html) {
  const $ = cheerio.load(html || '');

  $('br').replaceWith('\n');
  $('p, div, h1, h2, h3, h4, h5, h6, li, tr, blockquote, section, article').each((index, element) => {
    $(element).after('\n');
  });

  return $.text()
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim() + '\n';
}

/**
 * 读取单章纯文本。
 * @param {EPub} epub 已解析的 epub 实例
 * @param {string} contentId 章节 id（来自 spine.contents）
 * @returns {Promise<string>}
 */
function getChapterText(epub, contentId) {
  return new Promise((resolve, reject) => {
    epub.getChapter(contentId, (error, data) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(extractChapterText(data));
    });
  });
}

/**
 * 把整本 epub 转成 txt 并落盘。
 * 关键点：按 spine 顺序逐个 await 章节，最后一次性写文件。
 * 这样章节一定按原书顺序排列，转换中途失败也不会破坏上一次的缓存文件。
 * @param {string} bookPath EPUB 路径
 * @param {string} txtPath 输出路径
 */
async function convertToTxt(bookPath, txtPath) {
  const epub = await parseEpub(bookPath);
  const contents = (epub.spine && epub.spine.contents) || [];

  if (contents.length === 0) {
    throw new Error('EPUB 中没有可读章节');
  }

  const chapters = [];
  for (const item of contents) {
    // 串行读取保证顺序，epub 章节数量有限，串行的额外耗时可以接受
    chapters.push(await getChapterText(epub, item.id));
  }

  const text = chapters.join('');
  if (!text.trim()) {
    throw new Error('EPUB 解析结果为空');
  }

  fs.writeFileSync(txtPath, text, 'utf-8');
}

/**
 * 确保 epub 已经转换成 txt 缓存，返回可读取的 txt 路径。
 * 缓存新鲜时直接复用；过期或缺失时才真正解析。
 * 「跳转」需要先知道全书有多少行、章节在哪，因此必须先把正文准备好。
 * @param {string} bookPath EPUB 路径
 * @param {boolean} [force] 是否忽略缓存强制重新解析
 * @returns {Promise<string>} 缓存 txt 路径；解析失败时抛出异常
 */
async function ensureTxtCache(bookPath, force = false) {
  const txtPath = toTxtPath(bookPath);
  if (!force && isTxtFresh(bookPath, txtPath)) return txtPath;

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: '正在解析 EPUB，首次打开需要一点时间…',
      cancellable: false,
    },
    () => convertToTxt(bookPath, txtPath)
  );

  return txtPath;
}

/**
 * 处理 EPUB 文件的入口：必要时转换成 txt，然后交给阅读器。
 * @param {string} bookPath EPUB 路径
 * @param {{startLine?: number, startSegment?: number, force?: boolean, jump?: boolean}} [options]
 *        startLine 起始行；startSegment 该行内的折行段；force 为 true 时忽略缓存强制重新转换；
 *        jump 为 true 表示这是「跳转」打开，提示语换成已跳转
 * @returns {Promise<boolean>} 是否成功进入阅读
 */
async function handleEpubFile(bookPath, options = {}) {
  const startLine = Number.isInteger(options.startLine) ? options.startLine : 0;
  const startSegment = Number.isInteger(options.startSegment) ? options.startSegment : 0;
  const jump = options.jump === true;
  const txtPath = toTxtPath(bookPath);

  try {
    await ensureTxtCache(bookPath, options.force === true);
  } catch (error) {
    console.error(`解析 EPUB 失败：${bookPath}`, error);
    vscode.window.showErrorMessage(`解析 EPUB 失败：${error.message}`);
    return false;
  }

  // 进度键使用原始的 epub 路径，保证书籍列表能按同一个键查到进度
  return bookReader.openBook(txtPath, { startLine, startSegment, progressKey: bookPath, jump });
}

module.exports = {
  handleEpubFile,
  ensureTxtCache,
  toTxtPath,
  isTxtFresh,
};
