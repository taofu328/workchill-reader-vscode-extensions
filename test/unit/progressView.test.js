const test = require('node:test');
const assert = require('node:assert/strict');
const { buildProgressView } = require('../../src/utils/progressView');

/**
 * 设置面板与选书列表共用的进度视图测试。
 *
 * 重点锁定一个回归：「读过」不能用百分比判断。
 * 几十万行的大部头读了几十行，百分比四舍五入就是 0%，
 * 旧逻辑据此显示「未开始阅读」，用户点「开始阅读」后从头重读，表现为「进度没保存」。
 */

test('大部头读了几十行：有进度且百分比不至于归零', () => {
  // 用户真实记录：读《剑来》到第 44 行，全书 461891 行
  const view = buildProgressView({ currentLine: 44, totalLines: 461891, timestamp: 1796442784532 });

  assert.equal(view.hasProgress, true);
  assert.equal(view.currentLine, 44);
  assert.equal(view.totalLines, 461891);
  assert.equal(view.percent, 0.1);
});

test('没有任何记录时才算未读', () => {
  const view = buildProgressView(null);

  assert.equal(view.hasProgress, false);
  assert.equal(view.currentLine, 0);
  assert.equal(view.percent, 0);
});

test('记录里没有行号（只打开未翻页）也算读过', () => {
  const view = buildProgressView({ currentLine: 0, totalLines: 100, timestamp: 1 });

  assert.equal(view.hasProgress, true);
  assert.equal(view.percent, 0);
});

test('旧版本记录缺少 totalLines 时保留行号且不瞎猜百分比', () => {
  const view = buildProgressView({ currentLine: 11, timestamp: 1736677681470 });

  assert.equal(view.hasProgress, true);
  assert.equal(view.currentLine, 11);
  assert.equal(view.totalLines, 0);
  assert.equal(view.percent, 0);
});

test('长行内的段序号会原样带到面板与续读逻辑', () => {
  const view = buildProgressView({ currentLine: 72, segment: 3, totalLines: 200, timestamp: 2 });

  assert.equal(view.segment, 3);
  assert.equal(view.percent, 36.2);
});

test('读到末行时显示 100%', () => {
  const view = buildProgressView({ currentLine: 99, totalLines: 100, timestamp: 3 });

  assert.equal(view.percent, 100);
});
