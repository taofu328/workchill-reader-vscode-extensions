/**
 * 跳转目标校验与换算工具。
 *
 * 阅读器的分页单位是「显示行」：普通行算一行，长行按宽度折出来的每一段也算一行。
 * 因此「第 N 页」对应的是第 (N-1)*每页行数 个显示行，而不是第 N 个源行。
 * 这里把这些换算与输入校验抽成纯函数：
 * 1. 面板前端和扩展端可以复用同一套提示文案，不会出现前后端判断口径不一致；
 * 2. 不依赖 vscode，可直接用 Node 单元测试覆盖边界。
 */

const { normalizeLinesPerPage } = require('./pagination');

/** 页码从 1 开始 */
const MIN_PAGE = 1;

/** 百分比取值范围 */
const MIN_PERCENT = 0;
const MAX_PERCENT = 100;

/**
 * 计算总页数。
 * @param {number} totalRows 总显示行数
 * @param {*} perPage 每页显示行数（配置值）
 * @returns {number} 总页数，至少为 1
 */
function totalPagesFor(totalRows, perPage) {
  const rows = Number.isFinite(totalRows) && totalRows > 0 ? totalRows : 0;
  const capacity = normalizeLinesPerPage(perPage);
  if (rows === 0) return 1;
  return Math.max(1, Math.ceil(rows / capacity));
}

/**
 * 校验页码输入。
 * 只做「是不是合法正整数」的判断，是否超出范围由 checkPageRange 负责，
 * 这样面板可以先提示格式错误，再在拿到总页数后提示范围错误。
 * @param {*} value 用户输入
 * @returns {{page: number}|{error: string}}
 */
function normalizePageInput(value) {
  const raw = typeof value === 'string' ? value.trim() : value;

  if (raw === '' || raw === null || raw === undefined) {
    return { error: '请输入要跳转的页码' };
  }

  const page = Number(raw);
  if (!Number.isFinite(page)) {
    return { error: '页码必须是数字' };
  }
  if (!Number.isInteger(page)) {
    return { error: '页码必须是整数，不支持小数' };
  }
  if (page < MIN_PAGE) {
    return { error: `页码从 ${MIN_PAGE} 开始，请输入不小于 ${MIN_PAGE} 的整数` };
  }

  return { page };
}

/**
 * 校验页码是否在全书范围内。
 * @param {number} page 已通过格式校验的页码
 * @param {number} totalPages 总页数
 * @returns {string|null} 错误提示；合法时返回 null
 */
function checkPageRange(page, totalPages) {
  const max = Number.isInteger(totalPages) && totalPages >= 1 ? totalPages : 1;
  if (page < MIN_PAGE || page > max) {
    return `页码超出范围：本书共 ${max} 页，请输入 ${MIN_PAGE}-${max}`;
  }
  return null;
}

/**
 * 校验百分比输入。
 * @param {*} value 用户输入
 * @returns {{percent: number}|{error: string}}
 */
function normalizePercentInput(value) {
  const raw = typeof value === 'string' ? value.trim().replace('%', '') : value;

  if (raw === '' || raw === null || raw === undefined) {
    return { error: '请输入要跳转的百分比' };
  }

  const percent = Number(raw);
  if (!Number.isFinite(percent)) {
    return { error: '百分比必须是数字' };
  }
  if (percent < MIN_PERCENT) {
    return { error: `百分比不能小于 ${MIN_PERCENT}%` };
  }
  if (percent > MAX_PERCENT) {
    return { error: `百分比不能大于 ${MAX_PERCENT}%（${MAX_PERCENT}% 就是书籍末尾）` };
  }

  return { percent };
}

/**
 * 把页码换算成「第几个显示行」（0 开始）。
 * 最后一页可能不满一屏，直接按每页行数乘会越界，这里夹到最后一个显示行。
 * @param {number} page 页码（1 开始）
 * @param {*} perPage 每页显示行数
 * @param {number} totalRows 总显示行数
 * @returns {number} 显示行索引
 */
function rowForPage(page, perPage, totalRows) {
  const capacity = normalizeLinesPerPage(perPage);
  const rows = Number.isFinite(totalRows) && totalRows > 0 ? totalRows : 1;
  const target = (page - MIN_PAGE) * capacity;
  return Math.min(Math.max(0, target), rows - 1);
}

/**
 * 把百分比换算成「第几个显示行」（0 开始）。
 * @param {number} percent 0-100
 * @param {number} totalRows 总显示行数
 * @returns {number} 显示行索引
 */
function rowForPercent(percent, totalRows) {
  const rows = Number.isFinite(totalRows) && totalRows > 0 ? totalRows : 0;
  if (rows <= 1) return 0;

  const value = Math.min(MAX_PERCENT, Math.max(MIN_PERCENT, percent));
  return Math.min(rows - 1, Math.round((value / 100) * (rows - 1)));
}

/**
 * 把显示行索引换算回页码（1 开始）。
 * @param {number} row 显示行索引
 * @param {*} perPage 每页显示行数
 * @returns {number} 页码
 */
function pageForRow(row, perPage) {
  const capacity = normalizeLinesPerPage(perPage);
  const value = Number.isInteger(row) && row > 0 ? row : 0;
  return Math.floor(value / capacity) + 1;
}

/**
 * 把显示行索引换算成百分比（保留一位小数）。
 * @param {number} row 显示行索引
 * @param {number} totalRows 总显示行数
 * @returns {number} 0-100 的数值
 */
function percentForRow(row, totalRows) {
  const rows = Number.isFinite(totalRows) && totalRows > 0 ? totalRows : 0;
  if (rows <= 1) return 100;

  const value = Math.min(Math.max(0, row), rows - 1);
  const percent = (value / (rows - 1)) * 100;
  if (percent >= 99.95) return 100;
  return Math.round(percent * 10) / 10;
}

/**
 * 找出「某个源行落在哪个章节里」，返回该章节在列表中的下标。
 *
 * 判定口径是「章节标题所在行及之后、下一个章节标题之前」都属于该章，
 * 所以取所有 `chapter.line <= line` 的章节里最后一个，就是当前所在的章节。
 * 返回 -1 表示这一行在所有章节标题之前（例如书名页、前言），此时没有所属章节。
 *
 * 依赖 chapters 按 line 升序排列（章节扫描本来就是从头到尾一次完成的），
 * 因此可以用二分查找；一部大书可能识别出上千个章节，线性扫描在每次打开面板时都会跑一遍。
 *
 * @param {Array<{line: number}>} chapters 章节列表（按行升序）
 * @param {number|null|undefined} line 目标源行索引
 * @returns {number} 章节下标；找不到返回 -1
 */
function chapterIndexAtLine(chapters, line) {
  if (!Array.isArray(chapters) || chapters.length === 0) return -1;
  if (!Number.isInteger(line) || line < 0) return -1;

  let low = 0;
  let high = chapters.length - 1;
  let found = -1;

  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const chapterLine = chapters[middle] && chapters[middle].line;

    if (!Number.isInteger(chapterLine)) {
      // 数据异常时退回线性结果，避免二分的单调前提被破坏后给出错的章节
      return chapters.reduce((acc, chapter, index) => (
        Number.isInteger(chapter.line) && chapter.line <= line ? index : acc
      ), -1);
    }

    if (chapterLine <= line) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  return found;
}

module.exports = {
  MIN_PAGE,
  MIN_PERCENT,
  MAX_PERCENT,
  totalPagesFor,
  normalizePageInput,
  checkPageRange,
  normalizePercentInput,
  rowForPage,
  rowForPercent,
  pageForRow,
  percentForRow,
  chapterIndexAtLine,
};
