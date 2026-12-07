const vscode = require('vscode');
const { getExtensionContext } = require('./utils/extensionState');

// 配置相关变量
let config;
let bookFolderPath;
let linesPerPage;
let fontSize;
let fontColor;
/** 每行最大显示宽度（半角单位），0 表示跟随编辑器 editor.wordWrapColumn */
let maxLineWidth;
let configChangeListeners = [];

/**
 * 初始化配置
 * @param {vscode.ExtensionContext} context 扩展上下文
 */
function initializeConfig(context) {
  config = vscode.workspace.getConfiguration('workchill');
  bookFolderPath = config.get('bookFolder') || context.extensionPath;
  linesPerPage = config.get('linesPerPage') || 1;
  fontSize = config.get('fontSize') || 14;
  // 空字符串表示跟随编辑器主题颜色，由渲染层换成 ThemeColor
  fontColor = config.get('fontColor') || '';
  // 0 表示不写死宽度，交给渲染层读取编辑器的 wordWrapColumn
  maxLineWidth = config.get('maxLineWidth') || 0;
  
  // 监听配置变更
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(handleConfigChange)
  );
}

/**
 * 处理配置变更
 * @param {vscode.ConfigurationChangeEvent} event 配置变更事件
 */
function handleConfigChange(event) {
  if (event.affectsConfiguration('workchill')) {
    config = vscode.workspace.getConfiguration('workchill');

    if (event.affectsConfiguration('workchill.bookFolder')) {
      // 未设置目录时回落到扩展安装目录，与初始化逻辑保持一致
      const extensionContext = getExtensionContext();
      bookFolderPath = config.get('bookFolder') || (extensionContext ? extensionContext.extensionPath : '');
    }
    
    if (event.affectsConfiguration('workchill.linesPerPage')) {
      linesPerPage = config.get('linesPerPage');
      notifyConfigChange('linesPerPage', linesPerPage);
    }

    if (event.affectsConfiguration('workchill.fontSize')) {
      fontSize = config.get('fontSize');
      notifyConfigChange('fontSize', fontSize);
    }

    if (event.affectsConfiguration('workchill.fontColor')) {
      fontColor = config.get('fontColor') || '';
      notifyConfigChange('fontColor', fontColor);
    }

    if (event.affectsConfiguration('workchill.maxLineWidth')) {
      maxLineWidth = config.get('maxLineWidth') || 0;
      notifyConfigChange('maxLineWidth', maxLineWidth);
    }
  }
}

/**
 * 添加配置变更监听器
 * @param {Function} listener 监听器函数
 */
function addConfigChangeListener(listener) {
  configChangeListeners.push(listener);
}

/**
 * 通知配置变更
 * @param {string} key 配置键
 * @param {any} value 配置值
 */
function notifyConfigChange(key, value) {
  configChangeListeners.forEach(listener => {
    listener(key, value);
  });
}

/**
 * 更新配置
 * @param {string} key 配置键
 * @param {any} value 配置值
 */
async function updateConfig(key, value) {
  // 第三个参数是配置作用域，显式指定全局，避免依赖布尔值到枚举的隐式转换
  await config.update(key, value, vscode.ConfigurationTarget.Global);
  return value;
}

module.exports = {
  initializeConfig,
  getConfig: () => config,
  getBookFolderPath: () => bookFolderPath,
  getLinesPerPage: () => linesPerPage,
  getFontSize: () => fontSize,
  getFontColor: () => fontColor,
  getMaxLineWidth: () => maxLineWidth,
  updateConfig,
  addConfigChangeListener
}; 