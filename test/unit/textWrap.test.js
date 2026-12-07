const test = require('node:test');
const assert = require('node:assert/strict');

const {
  charDisplayWidth,
  measureDisplayWidth,
  normalizeMaxWidth,
  wrapText,
  estimateColumnsForFontSize,
} = require('../../src/utils/textWrap');

/**
 * 折行工具的单元测试。
 * 重点验证三件事：宽度计算（中文占 2 列）、按宽度切分不丢字符、标点不会被折到行首。
 */

test('中文与全角标点占两列，英文数字占一列', () => {
  assert.equal(charDisplayWidth('中'), 2);
  assert.equal(charDisplayWidth('，'), 2);
  assert.equal(charDisplayWidth('a'), 1);
  assert.equal(charDisplayWidth('1'), 1);
  assert.equal(charDisplayWidth(' '), 1);
});

test('整段文本宽度是逐字符宽度之和', () => {
  assert.equal(measureDisplayWidth('中文abc'), 7);
  assert.equal(measureDisplayWidth(''), 0);
});

test('折行宽度非法时回落到默认值', () => {
  assert.equal(normalizeMaxWidth(0), 80);
  assert.equal(normalizeMaxWidth(-5), 80);
  assert.equal(normalizeMaxWidth('abc'), 80);
  assert.equal(normalizeMaxWidth('30'), 30);
});

test('按字号估算列数：14px 约 140 列，字号越大列数越少', () => {
  // 1200px 编辑区 / (14 * 0.6) ≈ 143 列，约 71 个汉字
  assert.ok(estimateColumnsForFontSize(14) > 130);
  assert.ok(estimateColumnsForFontSize(14) < 160);
  assert.ok(estimateColumnsForFontSize(20) < estimateColumnsForFontSize(14));
  // 非法字号按 14 处理，极端字号被夹到上下限
  assert.equal(estimateColumnsForFontSize(0), estimateColumnsForFontSize(14));
  assert.equal(estimateColumnsForFontSize(9999), 40);
});

test('空行返回一个空串，调用方仍能保留段落间隔', () => {
  assert.deepEqual(wrapText('', 20), ['']);
});

test('中文按宽度折行且不丢字符', () => {
  const text = '一二三四五六七八九十甲乙丙丁戊己庚辛壬癸';
  const segments = wrapText(text, 10);

  // 宽度 10 等于 5 个汉字
  assert.equal(segments.length, 4);
  segments.forEach((segment) => assert.equal(measureDisplayWidth(segment), 10));
  assert.equal(segments.join(''), text);
});

test('英文字符按半角宽度折行', () => {
  const text = 'abcdefghijklmnopqrst';
  const segments = wrapText(text, 8);

  assert.deepEqual(segments, ['abcdefgh', 'ijklmnop', 'qrst']);
});

test('逗号句号不会被折到行首', () => {
  const text = '一二三四五，六七八九十。';
  const segments = wrapText(text, 10);

  segments.forEach((segment) => {
    assert.notEqual(segment.charAt(0), '，');
    assert.notEqual(segment.charAt(0), '。');
  });
  assert.equal(segments.join(''), text);
});

test('开引号不会被留在行末', () => {
  const text = '一二三四五“六七八九十”';
  const segments = wrapText(text, 10);

  segments.forEach((segment) => {
    assert.notEqual(segment.slice(-1), '“');
  });
  assert.equal(segments.join(''), text);
});

test('单字符宽度超过上限时独占一段，不会死循环', () => {
  const segments = wrapText('😀😀😀', 2);
  assert.equal(segments.join(''), '😀😀😀');
  assert.ok(segments.length >= 1);
});

test('折行结果总宽度不超过上限（标点微调允许超出至多一个字符）', () => {
  const text = '按窗口宽度自动换行的小说正文测试，内容要足够长才能折出多段。';
  const segments = wrapText(text, 20);

  segments.forEach((segment) => {
    assert.ok(measureDisplayWidth(segment) <= 22);
  });
  assert.equal(segments.join(''), text);
});
