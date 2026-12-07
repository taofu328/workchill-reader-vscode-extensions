/**
 * 章节标题识别工具。
 *
 * 阅读器把整本书按行切分，章节跳转只需要知道「哪些行是标题、对应第几行」。
 * 这里用一组针对常见中文小说排版的规则做启发式识别，不依赖任何目录文件：
 * epub 转出来的缓存 txt 同样是纯文本，所以 txt 与 epub 共用这一套规则。
 *
 * 设计取舍：
 * 1. 只做「行首特征」匹配，不做全书结构推断，规则可读、可测、误判少；
 * 2. 标题行通常很短，用显示宽度上限挡掉「正文恰好以『第一章』开头」的段落；
 * 3. 识别结果只用于跳转，识别不到时用户可以改用页码或百分比，不影响阅读。
 */

const { measureDisplayWidth } = require('./textWrap');

/** 标题行的最大显示宽度（半角单位）：约 30 个汉字，够容纳常见章节名 */
const MAX_TITLE_WIDTH = 80;

/** 标题文本截断长度，避免个别超长标题撑坏面板下拉框 */
const MAX_TITLE_LENGTH = 60;

/** 最多返回多少个章节，防止异常文件生成几万条选项拖慢面板 */
const MAX_CHAPTERS = 3000;

/**
 * 中文数字、阿拉伯数字、全角数字，用于「第 X 章」这类编号。
 * 不用 \d 是为了同时覆盖「第十二章」和「第 12 章」两种写法。
 */
const NUMBER_PATTERN = '[0-9０-９零〇一二三四五六七八九十百千万两]';

/**
 * 章节标题的匹配规则，按优先级依次尝试。
 * 只匹配行首，避免正文中间的「第三章」被当成标题。
 */
const CHAPTER_PATTERNS = [
  // 第 12 章 / 第十二回 / 第三卷 风起
  new RegExp(`^第\\s*${NUMBER_PATTERN}+\\s*[章节回卷集部篇话幕].*$`),
  // 卷一 / 卷三 风起（部分排版用「卷」打头而不是「第 X 卷」）
  new RegExp(`^卷\\s*${NUMBER_PATTERN}+.*$`),
  // 序章 / 楔子 / 尾声 / 后记 / 番外 等特殊章节。
  // 注意不能把「正文」放进这一组：正文段落常见的「正文内容……」会被误判成标题
  /^(?:序章|序言|序幕|楔子|引子|前言|终章|尾声|后记|后序|番外|外传|附录).*$/,
  // 单独一行的「正文」「序」「跋」
  /^(?:正文|序|跋)$/,
  // Chapter 12 / Part 3
  /^(?:chapter|part)\s+[0-9ivxlcdm]+\.?.*$/i,
  // Prologue / Epilogue / Interlude 这类不带编号的英文小标题
  /^(?:prologue|epilogue|interlude|foreword|afterword|appendix)\b.*$/i,
  // Markdown 标题
  /^#{1,6}\s+\S.*$/,
];

/**
 * 清理标题文本：去掉 Markdown 井号、合并连续空白、截断超长标题。
 * @param {string} raw 原始行
 * @returns {string} 可直接展示的标题
 */
function normalizeTitle(raw) {
  const withoutHash = raw.trim().replace(/^#{1,6}\s*/, '');
  return withoutHash.replace(/\s+/g, ' ').slice(0, MAX_TITLE_LENGTH);
}

/**
 * 判断一行是否为章节标题。
 * @param {string} line 原始行文本
 * @returns {boolean}
 */
function isChapterTitle(line) {
  if (typeof line !== 'string') return false;

  const trimmed = line.trim();
  if (!trimmed) return false;

  // 先按字符数粗筛：章节标题不会很长，这一步能省掉大量宽度测量
  if (trimmed.length > MAX_TITLE_LENGTH * 2) return false;

  // 正文段落常常以句号结尾，标题一般不会
  if (/[。！？!?]$/.test(trimmed)) return false;

  if (measureDisplayWidth(trimmed) > MAX_TITLE_WIDTH) return false;

  return CHAPTER_PATTERNS.some((pattern) => pattern.test(trimmed));
}

/**
 * 从全书行数组中识别章节标题。
 * @param {string[]} lines 按行切分后的正文
 * @returns {{title: string, line: number}[]} 章节标题与其源行索引（0 开始），按出现顺序排列
 */
function detectChapters(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return [];

  const chapters = [];
  for (let line = 0; line < lines.length; line += 1) {
    if (chapters.length >= MAX_CHAPTERS) break;

    if (!isChapterTitle(lines[line])) continue;

    const title = normalizeTitle(lines[line]);
    if (!title) continue;

    // 连续两行完全相同的标题只保留第一条，避免个别排版把标题重复打印
    const previous = chapters[chapters.length - 1];
    if (previous && previous.title === title) continue;

    chapters.push({ title, line });
  }

  return chapters;
}

module.exports = {
  detectChapters,
  isChapterTitle,
  normalizeTitle,
  MAX_CHAPTERS,
};
