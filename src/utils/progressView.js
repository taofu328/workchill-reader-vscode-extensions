const { progressPercentFine } = require('./pagination');

/**
 * 把一条进度记录整理成界面可以直接渲染的结构。
 *
 * 这里刻意把「有没有读过」和「读到百分之几」分开表达：
 * 判断依据是记录是否存在（hasProgress），不是百分比是否大于 0。
 * 几十万行的大部头读了几十行，真实占比不足 1%，四舍五入后百分比就是 0%，
 * 用百分比判断会把这本书记成「未开始阅读」，面板于是只显示「开始阅读」，
 * 用户一点就从第 1 行重来，看起来就像进度没保存。
 *
 * @param {Object|null} entry 进度记录；null 表示磁盘上没有这本书的记录
 * @returns {{hasProgress: boolean, currentLine: number, totalLines: number, segment: number, percent: number}}
 *          hasProgress 是否读过；currentLine 行索引；totalLines 总行数（0 表示未知）；
 *          segment 长行内的折行段序号；percent 保留一位小数的百分比
 */
function buildProgressView(entry) {
  const currentLine = entry && Number.isInteger(entry.currentLine) ? entry.currentLine : 0;
  const totalLines = entry && Number.isInteger(entry.totalLines) ? entry.totalLines : 0;
  const segment = entry && Number.isInteger(entry.segment) ? entry.segment : 0;

  return {
    // 有记录就算读过，哪怕只翻了一页（currentLine 可能仍是 0）
    hasProgress: Boolean(entry),
    currentLine,
    totalLines,
    segment,
    percent: progressPercentFine(currentLine, totalLines),
  };
}

module.exports = { buildProgressView };
