const vscode = require('vscode');
const bookReader = require('../services/bookReader');
const { updateConfig } = require('../config');

/**
 * 每行宽度的校准命令。
 *
 * 背景：VS Code 扩展 API 不提供编辑器视口的像素宽度，
 * 插件无法自己算出「一行到底能放多少字才能填满窗口」。
 * 这里换一个不依赖 API 的办法——在编辑器里画一条由半角字符组成的标尺，
 * 让用户按 PageUp/PageDown 之外的按钮做加减，把标尺调整到刚好抵达右边界，
 * 这个列数就是当前窗口真正能放下的行宽，保存后折行位置会与窗口对齐。
 */

/** 校准时的宽度上下限，避免误操作把行宽调到无法阅读 */
const MIN_CALIBRATION_WIDTH = 20;
const MAX_CALIBRATION_WIDTH = 400;

/** 标尺使用的字符：半角连字符在等宽字体里恰好占一列，且便于数格子 */
const RULER_CHAR = '-';

/**
 * 把宽度夹到校准允许的区间内。
 * @param {number} width 目标宽度
 * @returns {number} 合法宽度
 */
function clampWidth(width) {
  if (!Number.isFinite(width)) return MIN_CALIBRATION_WIDTH;
  return Math.min(MAX_CALIBRATION_WIDTH, Math.max(MIN_CALIBRATION_WIDTH, Math.round(width)));
}

/**
 * 生成标尺文本。
 * @param {number} width 列数
 * @returns {string} 由半角字符组成的标尺
 */
function buildRuler(width) {
  return RULER_CHAR.repeat(width);
}

/**
 * 供选择框使用的调整项。
 * @returns {{label: string, description: string, delta?: number, action?: string}[]}
 */
function buildQuickPickItems() {
  return [
    { label: '$(arrow-right) 窄 50 列', description: '-50', delta: -50 },
    { label: '$(arrow-right) 窄 10 列', description: '-10', delta: -10 },
    { label: '$(arrow-right) 宽 10 列', description: '+10', delta: 10 },
    { label: '$(arrow-right) 宽 50 列', description: '+50', delta: 50 },
    { label: '$(check) 完成并保存', description: '把当前标尺宽度保存为每行最大宽度', action: 'done' },
  ];
}

/**
 * 进入校准模式：先画标尺，再用选择框反复调整，最后保存配置。
 * 中途按 Esc 取消时不改动任何配置，并恢复正文显示。
 * @returns {Promise<boolean>} 是否保存了新的宽度
 */
async function calibrateLineWidth() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage('请先打开一个文件，再校准每行宽度');
    return false;
  }

  if (!bookReader.isReading()) {
    vscode.window.showInformationMessage('请先开始阅读一本书，再校准每行宽度');
    return false;
  }

  let width = clampWidth(bookReader.getEffectiveLineWidth());

  // 先清掉正文，否则标尺和正文叠在同一行，看不清右边界
  bookReader.clearDecorations();

  const anchor = new vscode.Position(editor.selection.active.line, 0);
  const rulerType = vscode.window.createTextEditorDecorationType({});

  /**
   * 重绘标尺。使用独立的装饰类型，校准结束后整块释放，不影响阅读装饰。
   */
  const paint = () => {
    const range = new vscode.Range(anchor, anchor);
    editor.setDecorations(rulerType, [
      {
        range,
        renderOptions: {
          after: {
            contentText: buildRuler(width),
            color: new vscode.ThemeColor('editorCodeLens.foreground'),
            fontSize: 'inherit',
            margin: '0 0 0 0',
          },
        },
      },
    ]);
  };

  // 把标尺滚到屏幕中间，避免被顶部的选择框挡住
  try {
    editor.revealRange(new vscode.Range(anchor, anchor), vscode.TextEditorRevealType.InCenter);
  } catch {
    // 编辑器不支持滚动时忽略，标尺仍在光标所在行
  }
  paint();

  const items = buildQuickPickItems();
  let saved = false;

  // 用循环反复弹出选择框，每次调整后立即重绘标尺，让用户看到实时效果
  while (true) {
    const picked = await vscode.window.showQuickPick(items, {
      title: `标尺宽度 ${width} 列（约 ${Math.floor(width / 2)} 个汉字）`,
      placeHolder: '把标尺调到刚好抵达编辑器右边界，再选择「完成并保存」',
      ignoreFocusOut: true,
    });

    // 按 Esc 取消：不保存任何配置
    if (!picked) break;

    if (picked.action === 'done') {
      saved = true;
      break;
    }

    width = clampWidth(width + picked.delta);
    paint();
  }

  rulerType.dispose();

  if (saved) {
    await updateConfig('maxLineWidth', width);
    vscode.window.showInformationMessage(
      `每行最大宽度已设为 ${width} 列（约 ${Math.floor(width / 2)} 个汉字）`
    );
  }

  // 不论保存还是取消，都要把正文恢复出来
  bookReader.showCurrentLine();
  return saved;
}

/**
 * 注册校准相关命令。
 * @returns {vscode.Disposable[]}
 */
function registerCalibrationCommands() {
  return [
    vscode.commands.registerCommand('workchill.calibrateLineWidth', calibrateLineWidth),
  ];
}

module.exports = {
  registerCalibrationCommands,
  calibrateLineWidth,
};
