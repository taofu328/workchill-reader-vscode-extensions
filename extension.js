const { registerCommands } = require('./src/commands');
const { initializeConfig } = require('./src/config');
const { setExtensionContext } = require('./src/utils/extensionState');
const bookReader = require('./src/services/bookReader');
const { flushProgress } = require('./src/services/progress');

/**
 * 扩展激活入口。
 * 顺序很重要：先保存 context（进度与面板都要用它取路径），
 * 再初始化配置（配置变更监听需要 push 进 subscriptions），最后注册命令。
 * @param {import('vscode').ExtensionContext} context 扩展上下文
 */
function activate(context) {
  // 保存 context 到状态管理模块
  setExtensionContext(context);

  // 初始化配置
  initializeConfig(context);

  // 注册所有命令
  registerCommands(context);
}

/**
 * 扩展卸载/窗口关闭时的清理。
 * 阅读器会在停止时清除装饰并落盘进度，这里再兜底 flush 一次，
 * 避免用户最后翻的一页因为防抖还没写盘就丢了。
 */
function deactivate() {
  try {
    bookReader.stop();
  } catch (error) {
    console.error('停止阅读时出错', error);
  }
  flushProgress();
}

module.exports = {
  activate,
  deactivate,
};
