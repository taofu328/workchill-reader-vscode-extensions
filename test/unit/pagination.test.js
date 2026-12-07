const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeLinesPerPage,
  clampIndex,
  nextPage,
  previousPage,
  isLastPage,
  progressPercent,
  progressPercentFine,
} = require('../../src/utils/pagination');

test('每页行数非法时归一化为 1', () => {
  assert.equal(normalizeLinesPerPage(undefined), 1);
  assert.equal(normalizeLinesPerPage(0), 1);
  assert.equal(normalizeLinesPerPage(-3), 1);
  assert.equal(normalizeLinesPerPage('2'), 2);
  assert.equal(normalizeLinesPerPage(3.7), 3);
});

test('索引会被夹取到合法区间', () => {
  assert.equal(clampIndex(-5, 10), 0);
  assert.equal(clampIndex(99, 10), 9);
  assert.equal(clampIndex(3, 10), 3);
  assert.equal(clampIndex(0, 0), 0);
});

test('中间页按步长前进', () => {
  const result = nextPage(0, 3, 10);
  assert.equal(result.index, 3);
  assert.equal(result.moved, true);
  assert.equal(result.atEnd, false);
});

test('末页不足一屏时也能推进到最后一行', () => {
  // 旧实现要求 index + perPage < total，7 + 3 = 10 不小于 10，会被卡住
  const result = nextPage(7, 3, 10);
  assert.equal(result.index, 9);
  assert.equal(result.moved, true);
  assert.equal(result.atEnd, true);
});

test('已在最后一行时不再前进', () => {
  const result = nextPage(9, 3, 10);
  assert.equal(result.index, 9);
  assert.equal(result.moved, false);
  assert.equal(result.atEnd, true);
});

test('上一页按步长回退，首行处停住', () => {
  assert.equal(previousPage(7, 3, 10), 4);
  assert.equal(previousPage(2, 3, 10), 0);
  assert.equal(previousPage(0, 3, 10), 0);
});

test('末页判定覆盖不足一屏的情况', () => {
  assert.equal(isLastPage(9, 1, 10), true);
  assert.equal(isLastPage(7, 3, 10), true);
  assert.equal(isLastPage(6, 3, 10), false);
  assert.equal(isLastPage(0, 3, 10), false);
});

test('进度百分比按首尾行归一化', () => {
  assert.equal(progressPercent(0, 23), 0);
  assert.equal(progressPercent(11, 23), 50);
  assert.equal(progressPercent(22, 23), 100);
  assert.equal(progressPercent(0, 1), 100);
  assert.equal(progressPercent(0, 0), 100);
});

test('空书不会产生非法索引', () => {
  const result = nextPage(5, 2, 0);
  assert.deepEqual(result, { index: 0, moved: false, atEnd: true });
  assert.equal(previousPage(5, 2, 0), 0);
});

test('大部头读了几十行时百分比不会变成 0', () => {
  // 461891 行的书读到第 44 行：整数百分比是 0%，精细值至少保留 0.1
  assert.equal(progressPercent(44, 461891), 0);
  assert.equal(progressPercentFine(44, 461891), 0.1);
  // 常规区间保留一位小数
  assert.equal(progressPercentFine(11, 23), 50);
  assert.equal(progressPercentFine(1, 3), 50);
});

test('精细百分比处理边界：未读、未知总行数、读完', () => {
  assert.equal(progressPercentFine(0, 100), 0);
  assert.equal(progressPercentFine(0, 1), 0);
  // 总行数未知（旧记录或文件被改）时不硬猜百分比
  assert.equal(progressPercentFine(10, 0), 0);
  assert.equal(progressPercentFine(99, 100), 100);
  assert.equal(progressPercentFine(1, 1), 100);
});
