const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const { getExtensionContext } = require('../utils/extensionState');
const { handleWebviewMessage, updateFileList } = require('../webview/handler');
const { getBookFolderPath, getConfig, updateConfig } = require('../config');

/**
 * 读取设置面板要展示的初始配置。
 * 字体颜色为空字符串表示「跟随编辑器主题」，面板会据此勾选对应选项；
 * 折行宽度为 0 表示按字号自动估算。
 * @returns {{linesPerPage: number, fontSize: number, fontColor: string, maxLineWidth: number, bookFolderPath: string}}
 */
function readCurrentSettings() {
  const config = getConfig();

  return {
    linesPerPage: config.get('linesPerPage') || 1,
    fontSize: config.get('fontSize') || 14,
    fontColor: config.get('fontColor') || '',
    maxLineWidth: config.get('maxLineWidth') || 0,
    bookFolderPath: getBookFolderPath() || '',
  };
}

/**
 * 读取设置面板的 HTML。
 *
 * 面板 HTML 在打包时由 esbuild 内联成字符串，保证「面板」与「处理面板消息的代码」
 * 永远出自同一次构建。若改成运行时从磁盘现读（旧实现就是这样），
 * 会出现「面板已经是新版、正在跑的插件代码还是旧版」的错配：
 * 面板发出的新命令被旧代码的默认分支静默丢弃，界面就一直停在「正在统计书籍结构…」。
 *
 * 未打包环境（例如测试脚本直接 require 本文件）没有 HTML loader，此时回落到读磁盘，
 * 宁可退回旧行为，也不要让面板白屏。
 *
 * @param {vscode.ExtensionContext} context 扩展上下文
 * @returns {string} 面板 HTML
 */
function loadSettingsHtml(context) {
  try {
    return require('../webview/index.html');
  } catch {
    const webviewPath = vscode.Uri.file(
      path.join(context.extensionPath, 'src', 'webview', 'index.html')
    );
    return fs.readFileSync(webviewPath.fsPath, 'utf-8');
  }
}

function registerSettingsCommands() {
  const commands = [];

  // 选择书籍目录（命令面板入口，不需要面板即可生效）
  commands.push(
    vscode.commands.registerCommand('workchill.selectBookFolder', async () => {
      const folderUri = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
      });

      if (folderUri && folderUri[0]) {
        await updateConfig('bookFolder', folderUri[0].fsPath);
        vscode.window.showInformationMessage(`书籍目录已设置为：${folderUri[0].fsPath}`);
      }
    })
  );

  // 打开设置面板
  commands.push(
    vscode.commands.registerCommand('workchill.showSettings', () => {
      const context = getExtensionContext();
      if (!context) {
        vscode.window.showErrorMessage('扩展上下文不可用，请重载窗口后重试');
        return;
      }

      const panel = vscode.window.createWebviewPanel(
        'workchillSettings',
        'Workchill Settings',
        vscode.ViewColumn.One,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
        }
      );

      // 面板 HTML 随产物内联，和当前代码同源，不会出现新面板配旧逻辑
      panel.webview.html = loadSettingsHtml(context);

      // 第三参数是 thisArg 而不是订阅容器，这里显式把 Disposable 放进 subscriptions
      const messageSubscription = panel.webview.onDidReceiveMessage((message) =>
        handleWebviewMessage(message, panel)
      );
      context.subscriptions.push(messageSubscription);

      // 初始化时发送当前设置与书籍列表
      panel.webview.postMessage({
        command: 'updateSettings',
        settings: readCurrentSettings(),
      });
      updateFileList(panel);
    })
  );

  return commands;
}

module.exports = {
  registerSettingsCommands,
};
