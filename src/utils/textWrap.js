/**
 * 文本宽度测量与自动折行工具。
 *
 * 阅读器把正文放在装饰器的 after.contentText 里显示，而 VS Code 会忽略该字段中的换行符
 * （装饰文本本质是单行贴纸，官方 issue #63600 有明确记录）。
 * 因此「按窗口宽度自动换行」只能由插件自己完成：把一行中文按显示宽度切成若干段，
 * 再把这些段分别贴到编辑器连续的真实行上，视觉上就是自动换行。
 *
 * 这里只做纯计算，不依赖 vscode，方便单元测试直接覆盖。
 */

/** 折行宽度的最小值，低于该值会让中文一行只放得下几个字，没有阅读意义 */
const MIN_WIDTH = 2;

/** 宽度缺省值：VS Code 编辑器 editor.wordWrapColumn 的默认值也是 80 */
const DEFAULT_WIDTH = 80;

/**
 * 估算编辑区宽度时使用的经验值。
 * VS Code 扩展 API 不暴露编辑器视口的像素宽度，只能按「常见窗口宽度 ÷ 单字符宽度」估算：
 * 单列编辑区（侧边栏展开）在 1080p 屏幕上通常有 1100~1400 像素可用，这里取 1200 作为中位值；
 * 等宽字体下半角字符宽度约为字号的 0.6 倍，中文占两个半角，因此一个汉字约等于 1.2 个字号宽度。
 */
const TYPICAL_EDITOR_WIDTH_PX = 1200;
const HALF_WIDTH_RATIO = 0.6;
const MIN_ESTIMATED_COLUMNS = 40;
const MAX_ESTIMATED_COLUMNS = 300;

/**
 * 全角字符区间表。
 * 中日韩文字、全角标点、注音符号、部分表情符号在等宽字体下占两个半角位置，
 * 区间取自 Unicode 的 East Asian Width 常见实现，覆盖小说正文实际会遇到的字符。
 */
const WIDE_RANGES = [
  [0x1100, 0x115f], // 韩文字母
  [0x2e80, 0x303e], // 中日韩部首、康熙部首、注音
  [0x3041, 0x33ff], // 平假名、片假名、中日韩兼容字符
  [0x3400, 0x4dbf], // 中日韩扩展 A
  [0x4e00, 0x9fff], // 中日韩统一表意文字
  [0xa000, 0xa4cf], // 彝文
  [0xa960, 0xa97f], // 韩文字母扩展 A
  [0xac00, 0xd7a3], // 韩文音节
  [0xf900, 0xfaff], // 中日韩兼容表意文字
  [0xfe10, 0xfe19], // 竖排标点
  [0xfe30, 0xfe6f], // 中日韩兼容形式
  [0xff00, 0xff60], // 全角 ASCII 与全角标点
  [0xffe0, 0xffe6], // 全角货币符号
  [0x1f300, 0x1f64f], // 表情符号（占两列）
  [0x1f900, 0x1f9ff], // 表情符号补充区
  [0x20000, 0x3fffd], // 中日韩扩展 B 及以后
];

/**
 * 禁止出现在行首的标点（避头）。
 * 中文排版里这些标点如果被折到下一行开头会非常难看，需要把它们拽回上一行末尾。
 */
const FORBIDDEN_LINE_START = new Set([
  '，', '。', '、', '；', '：', '？', '！', '…', '—', '～', '·',
  '）', '】', '》', '」', '』', '〕', '〉', '］', '｝', '〉',
  ',', '.', ';', ':', '?', '!', ')', ']', '}', '%',
  '”', '’',
]);

/**
 * 禁止出现在行末的标点（避尾）。
 * 开引号、开括号留在上一行末尾，会让读者以为引文还没开始，需要推到下一行开头。
 */
const FORBIDDEN_LINE_END = new Set([
  '（', '【', '《', '「', '』', '〔', '〈', '［', '｛',
  '(', '[', '{', '<',
  '“', '‘',
]);

/**
 * 计算单个字符的显示宽度。
 * @param {string} char 单个字符（可以是代理对，如表情符号）
 * @returns {number} 半角为 1，全角为 2
 */
function charDisplayWidth(char) {
  if (!char) return 0;

  const codePoint = char.codePointAt(0);
  if (!Number.isFinite(codePoint)) return 0;

  // 控制字符不占位，制表符按两个半角处理，与编辑器默认 tab 宽度接近
  if (codePoint < 0x20) return codePoint === 0x09 ? 2 : 0;

  for (const [start, end] of WIDE_RANGES) {
    if (codePoint >= start && codePoint <= end) return 2;
  }
  return 1;
}

/**
 * 计算整段文本的显示宽度。
 * @param {string} text 任意文本
 * @returns {number} 以半角字符为单位的宽度
 */
function measureDisplayWidth(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;

  let width = 0;
  for (const char of text) {
    width += charDisplayWidth(char);
  }
  return width;
}

/**
 * 把折行宽度归一化为合法整数。
 * @param {*} maxWidth 配置里读到的原始值
 * @returns {number} 至少为 MIN_WIDTH 的整数
 */
function normalizeMaxWidth(maxWidth) {
  const value = Number.parseInt(maxWidth, 10);
  if (!Number.isFinite(value) || value < MIN_WIDTH) return DEFAULT_WIDTH;
  return value;
}

/**
 * 把折行结果里被折到行首/行末的禁则标点移动到合适的分段。
 * 逐段就地调整，不做二次重排：标点最多移动一个字符，不会破坏整体宽度。
 * @param {string[]} segments 按宽度硬折出来的分段
 * @returns {string[]} 调整后的分段（去掉空段）
 */
function rebalancePunctuation(segments) {
  const result = segments.slice();

  for (let i = 1; i < result.length; i += 1) {
    // 行首禁则：上一行末尾的字符挪到本行开头，直到本行开头不是禁则标点
    while (
      result[i].length > 0 &&
      result[i - 1].length > 1 &&
      FORBIDDEN_LINE_START.has(result[i].charAt(0))
    ) {
      const previousChars = Array.from(result[i - 1]);
      const moved = previousChars.pop();
      result[i - 1] = previousChars.join('');
      result[i] = moved + result[i];
    }

    // 行末禁则：本行末尾的开引号/开括号推到下一行开头
    while (result[i - 1].length > 1 && FORBIDDEN_LINE_END.has(result[i - 1].slice(-1))) {
      const previousChars = Array.from(result[i - 1]);
      const moved = previousChars.pop();
      result[i - 1] = previousChars.join('');
      result[i] = moved + result[i];
    }
  }

  return result.filter((segment) => segment.length > 0);
}

/**
 * 按显示宽度把一行文本折成多段。
 * 中文没有空格可断词，因此按宽度硬折，再用避头尾规则微调标点位置。
 * @param {string} text 原始行文本
 * @param {*} maxWidth 每行最大显示宽度（半角单位）
 * @returns {string[]} 分段结果；空行返回 ['']，保证调用方仍能保留段落间隔
 */
function wrapText(text, maxWidth) {
  if (typeof text !== 'string' || text.length === 0) return [''];

  const width = normalizeMaxWidth(maxWidth);
  // 快路径：单字符最多占 2 列，字符数不超过半宽时一定放得下，无需逐字符测量
  if (text.length * 2 <= width) return [text];

  const segments = [];
  let current = [];
  let currentWidth = 0;

  for (const char of text) {
    const charWidth = charDisplayWidth(char);

    // 放不下就结束当前段，超宽的单字符（如表情符号）独占一段，避免死循环
    if (current.length > 0 && currentWidth + charWidth > width) {
      segments.push(current.join(''));
      current = [char];
      currentWidth = charWidth;
      continue;
    }

    current.push(char);
    currentWidth += charWidth;
  }

  if (current.length > 0) segments.push(current.join(''));

  return rebalancePunctuation(segments);
}

/**
 * 统计一行文本会折成几个显示行（段落）。
 *
 * 与 wrapText 的分段结果严格一致，但只计数、不拼接字符串：
 * 跳转功能需要知道「整本书一共占多少个显示行」才能换算页码，
 * 对几十万行的大部头，逐行构造分段数组既慢又费内存。
 *
 * 说明：wrapText 的避头尾调整只会在相邻分段之间移动字符，不会合并或拆出新的分段，
 * 因此两者算出的段数相同。
 *
 * @param {string} text 原始行文本
 * @param {*} maxWidth 每行最大显示宽度（半角单位）
 * @returns {number} 段数，至少为 1（空行也占一个显示行）
 */
function countDisplaySegments(text, maxWidth) {
  if (typeof text !== 'string' || text.length === 0) return 1;

  const width = normalizeMaxWidth(maxWidth);
  // 快路径：单字符最多占 2 列，字符数不超过半宽时必然只有一段
  if (text.length * 2 <= width) return 1;

  let segments = 1;
  let currentWidth = 0;

  for (const char of text) {
    const charWidth = charDisplayWidth(char);

    // 与 wrapText 一致：当前段已非空且放不下时才开新段
    if (currentWidth > 0 && currentWidth + charWidth > width) {
      segments += 1;
      currentWidth = charWidth;
      continue;
    }

    currentWidth += charWidth;
  }

  return segments;
}

/**
 * 根据字号估算编辑区一行能放下多少列。
 *
 * 拿不到真实窗口宽度时的兜底方案：用常见编辑区像素宽除以单字符宽度。
 * 字号越大列数越少，随用户改字号自动适配；结果再做一次上下限夹取，避免极端字号算出荒唐值。
 * @param {*} fontSize 编辑器 / 阅读字体大小（像素）
 * @returns {number} 估算的列数（半角单位）
 */
function estimateColumnsForFontSize(fontSize) {
  const size = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 14;
  const columns = Math.round(TYPICAL_EDITOR_WIDTH_PX / (size * HALF_WIDTH_RATIO));
  return Math.min(MAX_ESTIMATED_COLUMNS, Math.max(MIN_ESTIMATED_COLUMNS, columns));
}

module.exports = {
  charDisplayWidth,
  measureDisplayWidth,
  normalizeMaxWidth,
  wrapText,
  countDisplaySegments,
  estimateColumnsForFontSize,
  DEFAULT_WIDTH,
};
