const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizePageInput,
  checkPageRange,
  normalizePercentInput,
  rowForPage,
  rowForPercent,
  pageForRow,
  percentForRow,
} = require('../../src/utils/jumpTarget');

/**
 * 跳转换算与输入校验测试。
 *
 * 这些函数的返回值会被面板直接当作提示文案显示，所以除了「算得对」，
 * 还要锁定「错误提示是明确的中文句子」——用户输错时得知道错在哪、合法范围是多少。
 */

test('页码输入：空值、非数字、小数、小于 1 都有明确提示', () => {
  assert.match(normalizePageInput('').error, /请输入/);
  assert.match(normalizePageInput('   ').error, /请输入/);
  assert.match(normalizePageInput(null).error, /请输入/);
  assert.match(normalizePageInput('abc').error, /必须是数字/);
  assert.match(normalizePageInput('3.5').error, /整数/);
  assert.match(normalizePageInput('0').error, /从 1 开始/);
  assert.match(normalizePageInput('-2').error, /从 1 开始/);
});

test('页码输入：合法值原样返回，字符串自动转数字', () => {
  assert.deepEqual(normalizePageInput('12'), { page: 12 });
  assert.deepEqual(normalizePageInput(7), { page: 7 });
});

test('页码范围校验会给出本书总页数', () => {
  assert.equal(checkPageRange(1, 3), null);
  assert.equal(checkPageRange(3, 3), null);

  const tooLarge = checkPageRange(4, 3);
  assert.match(tooLarge, /超出范围/);
  assert.match(tooLarge, /共 3 页/);

  // 总页数异常时按 1 页兜底，提示里不会出现 0 页这种说法
  assert.match(checkPageRange(2, 0), /共 1 页/);
});

test('百分比输入：超范围与非数字都有明确提示', () => {
  assert.match(normalizePercentInput('').error, /请输入/);
  assert.match(normalizePercentInput('abc').error, /必须是数字/);
  assert.match(normalizePercentInput('-1').error, /不能小于 0%/);
  assert.match(normalizePercentInput('101').error, /不能大于 100%/);
});

test('百分比输入：允许带 % 后缀和小数', () => {
  assert.deepEqual(normalizePercentInput('35'), { percent: 35 });
  assert.deepEqual(normalizePercentInput('12.5%'), { percent: 12.5 });
  assert.deepEqual(normalizePercentInput(0), { percent: 0 });
  assert.deepEqual(normalizePercentInput(100), { percent: 100 });
});

test('页码换算成显示行：首页从 0 开始，越界夹到最后一个显示行', () => {
  assert.equal(rowForPage(1, 2, 10), 0);
  assert.equal(rowForPage(3, 2, 10), 4);
  // 最后一页可能不满一屏，页码超过总页数时仍落在最后一行，不会算出越界索引
  assert.equal(rowForPage(99, 2, 10), 9);
  // 每页行数非法时按 1 行处理
  assert.equal(rowForPage(2, 0, 10), 1);
});

test('百分比换算成显示行：0% 是首行，100% 是末行', () => {
  assert.equal(rowForPercent(0, 10), 0);
  assert.equal(rowForPercent(100, 10), 9);
  assert.equal(rowForPercent(50, 11), 5);
  // 单行书任何百分比都只能落到第 0 行
  assert.equal(rowForPercent(50, 1), 0);
});

test('显示行换回页码与百分比', () => {
  assert.equal(pageForRow(0, 2), 1);
  assert.equal(pageForRow(1, 2), 1);
  assert.equal(pageForRow(4, 2), 3);

  assert.equal(percentForRow(0, 11), 0);
  assert.equal(percentForRow(5, 11), 50);
  assert.equal(percentForRow(10, 11), 100);
  // 百分比保留一位小数，避免几十万行的小部头整段读下来一直是同一个整数
  assert.equal(percentForRow(1, 1001), 0.1);
  assert.equal(percentForRow(0, 1), 100);
});
