/**
 * 书籍结构服务。
 *
 * 「跳转」需要三样东西：全书一共多少行、按当前折行宽度一共多少页、章节标题都在哪些行。
 * 这三样都要读整本正文，对几十万行的大部头如果每次点开面板都重算，体验会很差，
 * 所以这里按「文件路径 + 修改时间 + 大小」缓存正文与章节，按「折行宽度」缓存每行的段数累计表。
 *
 * 缓存只保留少量条目：用户通常在几本书之间切换，不需要无上限增长。
 */

const fs = require('fs');
const path = require('path');
const { normalizeLinesPerPage } = require('../utils/pagination');
const { normalizeMaxWidth, countDisplaySegments } = require('../utils/textWrap');
const { splitBookContent } = require('../utils/bookText');
const { detectChapters, MAX_CHAPTERS } = require('../utils/chapters');
const { toTxtPath, isTxtFresh } = require('./epubReader');

/** 正文与章节缓存最多保留几本书 */
const MAX_CONTENT_CACHE = 4;

/** 行数累计表最多保留几种折行宽度（改字号/校准宽度会产生新宽度） */
const MAX_ROW_CACHE = 4;

/**
 * 正文缓存：绝对路径 → { key, mtimeMs, size, lines, chapters }
 * @type {Map<string, Object>}
 */
const contentCache = new Map();

/**
 * 显示行累计表缓存：`路径|修改时间|大小|宽度` → { cumulative: Uint32Array, totalRows }
 * cumulative[i] 表示「第 0..i 行一共占多少个显示行」，用于二分查找。
 * @type {Map<string, {cumulative: Uint32Array, totalRows: number}>}
 */
const rowCache = new Map();

/**
 * 找出用于读取正文的真实文件。
 * txt 直接读自身；epub 读转换后的缓存 txt（缓存不存在或过期时返回 null，表示需要先解析）。
 * @param {string} bookPath 书籍路径
 * @returns {{contentPath: string, needsParse: boolean}|null}
 */
function resolveContentPath(bookPath) {
  const ext = path.extname(bookPath).toLowerCase();

  if (ext === '.epub') {
    const txtPath = toTxtPath(bookPath);
    if (isTxtFresh(bookPath, txtPath)) return { contentPath: txtPath, needsParse: false };
    return { contentPath: txtPath, needsParse: true };
  }

  return { contentPath: bookPath, needsParse: false };
}

/**
 * 往 Map 里写入并做简易 LRU 淘汰（Map 保持插入顺序）。
 * @param {Map<string, *>} map 目标缓存
 * @param {string} key 键
 * @param {*} value 值
 * @param {number} maxSize 最大条目数
 */
function setWithLimit(map, key, value, maxSize) {
  map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

/**
 * 读取一本书的正文与章节列表（带缓存）。
 * @param {string} bookPath 书籍路径
 * @returns {{key: string, mtimeMs: number, size: number, lines: string[], chapters: {title: string, line: number}[]}|null}
 *          读不到时返回 null
 */
function readBookContent(bookPath) {
  const resolved = resolveContentPath(bookPath);
  if (!resolved || resolved.needsParse) return null;

  const { contentPath } = resolved;

  let stat;
  try {
    stat = fs.statSync(contentPath);
  } catch {
    return null;
  }

  const cached = contentCache.get(contentPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached;
  }

  let content;
  try {
    content = fs.readFileSync(contentPath, 'utf-8');
  } catch (error) {
    console.error(`读取书籍内容失败：${contentPath}`, error);
    return null;
  }

  const lines = splitBookContent(content);
  if (lines.length === 0) return null;

  const entry = {
    key: contentPath,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    lines,
    chapters: detectChapters(lines),
  };
  setWithLimit(contentCache, contentPath, entry, MAX_CONTENT_CACHE);
  return entry;
}

/**
 * 为整本书构建「显示行累计表」。
 *
 * 为什么不直接存每行的段数：跳转只需要把「第 N 个显示行」映射到「第几行第几段」，
 * 累计表配合二分查找可以做到 O(log n)，而每行段数还要再累加一次。
 * 用 Uint32Array 存累计值，几十万行也只占几 MB。
 *
 * @param {Object} content readBookContent 的结果
 * @param {number} width 折行宽度（半角单位）
 * @returns {{cumulative: Uint32Array, totalRows: number}}
 */
function getRowIndex(content, width) {
  const cacheKey = `${content.key}|${content.mtimeMs}|${content.size}|${width}`;
  const cached = rowCache.get(cacheKey);
  if (cached) return cached;

  const cumulative = new Uint32Array(content.lines.length);
  let sum = 0;
  for (let i = 0; i < content.lines.length; i += 1) {
    sum += countDisplaySegments(content.lines[i], width);
    cumulative[i] = sum;
  }

  const entry = { cumulative, totalRows: sum };
  setWithLimit(rowCache, cacheKey, entry, MAX_ROW_CACHE);
  return entry;
}

/**
 * 把显示行索引映射成阅读器使用的定位（源行 + 行内段序号）。
 * @param {Object} content readBookContent 的结果
 * @param {{cumulative: Uint32Array, totalRows: number}} rowIndex 显示行累计表
 * @param {number} row 显示行索引（0 开始）
 * @returns {{line: number, segment: number}} 定位
 */
function positionForRow(content, rowIndex, row) {
  const total = rowIndex.totalRows;
  const target = Math.min(Math.max(0, Number.isInteger(row) ? row : 0), Math.max(0, total - 1));

  // 二分查找第一个「累计段数 > target」的行，就是目标行
  let low = 0;
  let high = content.lines.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (rowIndex.cumulative[mid] > target) high = mid;
    else low = mid + 1;
  }

  const before = low === 0 ? 0 : rowIndex.cumulative[low - 1];
  return { line: low, segment: Math.max(0, target - before) };
}

/**
 * 构建一本书的跳转信息。
 * epub 尚未解析（没有缓存 txt）时返回 needsParse，面板会据此提示「首次跳转会先解析」。
 *
 * @param {string} bookPath 书籍路径
 * @param {{width?: *, perPage?: *}} [options] width 折行宽度；perPage 每页显示行数
 * @returns {{
 *   needsParse: boolean,
 *   totalLines: number,
 *   totalRows: number,
 *   totalPages: number,
 *   perPage: number,
 *   lineWidth: number,
 *   chapters: {title: string, line: number, page: number}[],
 *   chaptersTruncated: boolean,
 * }|null} 书籍不存在时返回 null
 */
function getBookStructure(bookPath, options = {}) {
  const perPage = normalizeLinesPerPage(options.perPage);
  const width = normalizeMaxWidth(options.width);

  const content = readBookContent(bookPath);
  if (!content) {
    const resolved = resolveContentPath(bookPath);
    if (resolved && resolved.needsParse) {
      return {
        needsParse: true,
        totalLines: 0,
        totalRows: 0,
        totalPages: 1,
        perPage,
        lineWidth: width,
        chapters: [],
        chaptersTruncated: false,
      };
    }
    return null;
  }

  const rowIndex = getRowIndex(content, width);
  const totalPages = Math.max(1, Math.ceil(rowIndex.totalRows / perPage));

  // 章节页码用「标题之前已经占了多少显示行」换算，与页码跳转口径完全一致
  const chapters = content.chapters.map((chapter) => {
    const rowsBefore = chapter.line === 0 ? 0 : rowIndex.cumulative[chapter.line - 1] || 0;
    return {
      title: chapter.title,
      line: chapter.line,
      row: rowsBefore,
      page: Math.floor(rowsBefore / perPage) + 1,
    };
  });

  return {
    needsParse: false,
    totalLines: content.lines.length,
    totalRows: rowIndex.totalRows,
    totalPages,
    perPage,
    lineWidth: width,
    chapters,
    chaptersTruncated: content.chapters.length >= MAX_CHAPTERS,
    /**
     * 把显示行索引换算成阅读器定位。
     * 只给扩展内部使用，不要整体 postMessage 给 Webview（里面含 Uint32Array）。
     * @param {number} row 显示行索引
     * @returns {{line: number, segment: number}}
     */
    positionAtRow: (row) => positionForRow(content, rowIndex, row),
  };
}

/**
 * 专供测试与调试使用：清空内部缓存。
 */
function clearStructureCache() {
  contentCache.clear();
  rowCache.clear();
}

module.exports = {
  getBookStructure,
  readBookContent,
  getRowIndex,
  positionForRow,
  resolveContentPath,
  clearStructureCache,
};
