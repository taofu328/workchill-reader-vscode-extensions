/**
 * 书籍正文切分工具。
 *
 * 阅读器与「跳转」功能必须对「第几行」有一致的理解：
 * 同一本书如果两边切分规则不同，按行号跳转就会偏差，所以统一放在这里。
 */

/**
 * 把整本书的原始文本切成行数组。
 *
 * 规则：
 * 1. 兼容 \n 与 \r\n 两种换行；
 * 2. 保留正文中间的空行——它们承担段落间隔的作用，不能滤掉；
 * 3. 只去掉文件末尾的连续空行，避免多出几页空白。
 *
 * @param {string} content 文件原始内容
 * @returns {string[]} 行数组
 */
function splitBookContent(content) {
  const lines = String(content === null || content === undefined ? '' : content).split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
    lines.pop();
  }
  return lines;
}

module.exports = {
  splitBookContent,
};
