const test = require('node:test');
const assert = require('node:assert/strict');

const {
  detectChapters,
  isChapterTitle,
  normalizeTitle,
} = require('../../src/utils/chapters');

/**
 * 章节识别测试。
 *
 * 正则启发式最容易「误判正文」和「漏掉常见排版」，这里把两种错误都锁住：
 * 1. 常见章节写法必须能识别（中文章节号、英文章节、Markdown 标题、特殊章节名）；
 * 2. 以「第 X 章」开头的正文段落、超长标题行不能识别，否则章节列表会被灌水。
 */

test('识别常见的中文章节标题', () => {
  const lines = [
    '第一章 风起',
    '第十二回 落雨',
    '第 3 节 山门',
    '第三卷 长安',
    '序章',
    '楔子',
    '番外 少年时',
  ];

  const chapters = detectChapters(lines);

  assert.deepEqual(chapters.map((item) => item.line), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(chapters[0].title, '第一章 风起');
  assert.equal(chapters[2].title, '第 3 节 山门');
});

test('识别英文章节与 Markdown 标题', () => {
  const lines = ['Chapter 12 The End', 'PROLOGUE', '## 第一章 风起', '# 后记'];

  const chapters = detectChapters(lines);

  assert.equal(chapters.length, 4);
  // Markdown 井号在展示前会被去掉
  assert.equal(chapters[2].title, '第一章 风起');
  assert.equal(chapters[3].title, '后记');
});

test('以「第 X 章」开头的正文段落不算标题', () => {
  const lines = [
    '他翻到第三章的时候，外面已经下起了雨，屋檐上的水一串串往下掉。',
    '第三章讲的是主角离开故乡，这一段在全书里其实并不算长。',
    '第一章',
  ];

  const chapters = detectChapters(lines);

  // 前两行以句号结尾，属于正文；只有第三行是真正的标题
  assert.deepEqual(chapters.map((item) => item.line), [2]);
});

test('超长行即使以章节字样开头也不识别', () => {
  const longLine = `第一章 ${'风'.repeat(60)}`;

  assert.equal(isChapterTitle(longLine), false);
});

test('连续重复的同名标题只保留第一条', () => {
  const lines = ['第一章 风起', '第一章 风起', '正文内容', '第二章 落雨'];

  const chapters = detectChapters(lines);

  assert.deepEqual(chapters.map((item) => item.line), [0, 3]);
});

test('空行与空白行不会被识别成章节', () => {
  assert.equal(isChapterTitle(''), false);
  assert.equal(isChapterTitle('   '), false);
  assert.deepEqual(detectChapters([]), []);
  assert.deepEqual(detectChapters(null), []);
});

test('标题文本会去井号、合并空白并截断超长标题', () => {
  assert.equal(normalizeTitle('##   第一章    风起  '), '第一章 风起');
  assert.equal(normalizeTitle('# 短'), '短');

  const longTitle = normalizeTitle(`# ${'字'.repeat(100)}`);
  assert.equal(longTitle.length, 60);
});
