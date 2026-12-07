/**
 * 分页索引计算工具。
 *
 * 阅读器把整本书按行切分为数组，翻页本质上是对「当前行索引」做加减。
 * 这里把加减和边界判断抽成纯函数，好处有两个：
 * 1. 边界条件（首行、末页、每页行数非法）只在一处定义，翻页与状态栏显示不会算出不同结果；
 * 2. 不依赖 vscode 模块，可以直接用普通 Node 单元测试覆盖。
 */

/**
 * 把「每页行数」归一化为合法值。
 * @param {*} linesPerPage 配置项里读到的原始值，可能是字符串、0 或 undefined
 * @returns {number} 至少为 1 的整数
 */
function normalizeLinesPerPage(linesPerPage) {
  const value = Number.parseInt(linesPerPage, 10);
  if (!Number.isFinite(value) || value < 1) return 1;
  return value;
}

/**
 * 允许作为「当前页起始行」的最大索引。
 * 末页不足一屏时，起始行最多只能停到最后一行，否则会渲染出空页。
 * @param {number} totalLines 总行数
 * @returns {number} 最大起始索引，空书时为 0
 */
function maxStartIndex(totalLines) {
  return Math.max(0, totalLines - 1);
}

/**
 * 把任意索引夹到 [0, maxStartIndex] 区间内，非法输入按 0 处理。
 * @param {*} index 待夹取的索引
 * @param {number} totalLines 总行数
 * @returns {number} 合法索引
 */
function clampIndex(index, totalLines) {
  const max = maxStartIndex(totalLines);
  const value = Number.isInteger(index) ? index : 0;
  return Math.min(Math.max(value, 0), max);
}

/**
 * 计算下一页的起始行。
 * 与旧实现的区别：末页不足一屏时也允许推进（把起始行夹到末行），
 * 因此不会出现「按 PageDown 毫无反应」的情况。
 * @param {number} index 当前起始行索引
 * @param {*} linesPerPage 每页行数
 * @param {number} totalLines 总行数
 * @returns {{index: number, moved: boolean, atEnd: boolean}}
 *          index 为新索引；moved 表示索引是否真的变化；atEnd 表示当前页已覆盖最后一行
 */
function nextPage(index, linesPerPage, totalLines) {
  const perPage = normalizeLinesPerPage(linesPerPage);
  if (!Number.isFinite(totalLines) || totalLines <= 0) {
    return { index: 0, moved: false, atEnd: true };
  }

  const current = clampIndex(index, totalLines);
  const max = maxStartIndex(totalLines);
  const target = Math.min(current + perPage, max);

  return {
    index: target,
    moved: target !== current,
    atEnd: target >= max,
  };
}

/**
 * 计算上一页的起始行，到达首行后停在 0。
 * @param {number} index 当前起始行索引
 * @param {*} linesPerPage 每页行数
 * @param {number} totalLines 总行数
 * @returns {number} 新索引
 */
function previousPage(index, linesPerPage, totalLines) {
  const perPage = normalizeLinesPerPage(linesPerPage);
  if (!Number.isFinite(totalLines) || totalLines <= 0) return 0;

  const current = clampIndex(index, totalLines);
  return Math.max(0, current - perPage);
}

/**
 * 判断当前页是否已经读到最后一页。
 * @param {number} index 当前起始行索引
 * @param {*} linesPerPage 每页行数
 * @param {number} totalLines 总行数
 * @returns {boolean} true 表示已到末尾
 */
function isLastPage(index, linesPerPage, totalLines) {
  const perPage = normalizeLinesPerPage(linesPerPage);
  if (!Number.isFinite(totalLines) || totalLines <= 0) return true;

  const current = clampIndex(index, totalLines);
  return current >= maxStartIndex(totalLines) || current + perPage > totalLines - 1;
}

/**
 * 计算阅读进度百分比，用于状态栏与书籍列表。
 * 只有一行时视为已读完（100%），避免出现除以 0。
 * @param {number} index 当前行索引
 * @param {number} totalLines 总行数
 * @returns {number} 0-100 的整数
 */
function progressPercent(index, totalLines) {
  if (!Number.isFinite(totalLines) || totalLines <= 1) return 100;

  const current = clampIndex(index, totalLines);
  return Math.min(100, Math.round((current / (totalLines - 1)) * 100));
}

/**
 * 计算书籍列表用的精细百分比。
 * 与 progressPercent 的区别：保留一位小数，且读过至少一行时最小值是 0.1。
 * 几十万行的大部头读了几十行，真实占比不足 1%，整数百分比会四舍五入成 0%，
 * 用户看到 0% 就会以为「没保存进度」，进而点「开始阅读」从头读，这条路径必须避免。
 * @param {number} currentLine 当前行索引
 * @param {number} totalLines 总行数；为 0 或非法表示未知
 * @returns {number} 0-100 的数值，最多一位小数；总行数未知时返回 0
 */
function progressPercentFine(currentLine, totalLines) {
  const line = Number.isInteger(currentLine) && currentLine > 0 ? currentLine : 0;
  const total = Number.isInteger(totalLines) && totalLines > 0 ? totalLines : 0;

  if (line === 0) return 0;
  // 总行数未知（旧版本记录或文件变更）时不硬猜百分比，交给调用方显示行号
  if (total === 0) return 0;
  if (total === 1) return 100;

  const raw = (line / (total - 1)) * 100;
  if (raw >= 99.95) return 100;
  return Math.max(0.1, Math.round(raw * 10) / 10);
}

module.exports = {
  normalizeLinesPerPage,
  maxStartIndex,
  clampIndex,
  nextPage,
  previousPage,
  isLastPage,
  progressPercent,
  progressPercentFine,
};
