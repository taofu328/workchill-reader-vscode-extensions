const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const { getExtensionContext } = require('../utils/extensionState');

const PROGRESS_FILE = 'reading-progress.json';

/**
 * 进度落盘的防抖间隔（毫秒）。
 * 每次翻页都会触发一次保存，直接同步写盘会让翻页手感变差，
 * 因此先更新内存，空闲一段时间后再合并成一次磁盘写入。
 */
const SAVE_DELAY_MS = 500;

/** 内存中的进度表，结构：{ [书籍绝对路径]: { currentLine, totalLines, timestamp } } */
let progressCache = null;
/** 解析后的进度文件绝对路径，首次使用时计算并缓存 */
let storageFilePath = null;
/** 防抖定时器句柄 */
let saveTimer = null;
/** 磁盘写入失败只提示一次，避免翻页时反复弹窗 */
let writeFailureWarned = false;

/**
 * 获取进度文件路径。
 * 优先使用 VS Code 提供的 globalStorageUri（用户级扩展数据目录），
 * 这样扩展升级或重新安装时进度不会丢失，也避免写入只读的安装目录。
 * 老版本 VS Code 可能没有该字段，此时退回安装目录以保持可用。
 * @returns {string|null} 进度文件绝对路径，无法获取上下文时返回 null
 */
function getStorageFilePath() {
  if (storageFilePath) return storageFilePath;

  const context = getExtensionContext();
  if (!context) return null;

  if (context.globalStorageUri && context.globalStorageUri.fsPath) {
    const dir = context.globalStorageUri.fsPath;
    try {
      // 该目录首次使用时不一定存在，必须确保创建成功后再写入
      fs.mkdirSync(dir, { recursive: true });
    } catch (error) {
      console.error('创建进度存储目录失败', error);
    }
    storageFilePath = path.join(dir, PROGRESS_FILE);
  } else {
    storageFilePath = path.join(context.extensionPath, PROGRESS_FILE);
  }

  return storageFilePath;
}

/**
 * 读取并解析一个 JSON 文件，任何异常都降级为空对象，避免损坏的进度文件阻断阅读。
 * @param {string} filePath 文件绝对路径
 * @returns {Object} 解析结果
 */
function readJsonFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return {};
    const raw = fs.readFileSync(filePath, 'utf-8');
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (error) {
    console.error(`读取进度文件失败：${filePath}`, error);
    return {};
  }
}

/**
 * 把进度表写入磁盘。
 * 写入失败不抛出异常，只提示一次：阅读功能不应因为磁盘问题而中断。
 * @param {Object} data 进度表
 * @returns {boolean} 是否写入成功
 */
function writeJsonFile(data) {
  const filePath = getStorageFilePath();
  if (!filePath) return false;

  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  } catch (error) {
    console.error(`写入进度文件失败：${filePath}`, error);
    if (!writeFailureWarned) {
      writeFailureWarned = true;
      vscode.window.showWarningMessage(
        '阅读进度暂时无法保存到磁盘，本次阅读仍可继续，但重启后可能丢失进度。'
      );
    }
    return false;
  }
}

/**
 * 一次性迁移旧版进度文件。
 * 旧版本把进度写在扩展安装目录下的同名文件里，升级后需要把它合并到新位置，
 * 否则用户会突然发现所有书都变成了「未开始阅读」。
 * 只在新的进度文件不存在时执行，避免覆盖用户在新版本里产生的进度。
 * @param {string} targetPath 新进度文件路径
 * @returns {Object} 进度表
 */
function migrateLegacyProgress(targetPath) {
  const context = getExtensionContext();
  if (!context) return {};

  const legacyPath = path.join(context.extensionPath, PROGRESS_FILE);
  if (legacyPath === targetPath || !fs.existsSync(legacyPath)) return {};

  const legacy = readJsonFile(legacyPath);
  const keys = Object.keys(legacy);
  if (keys.length === 0) return {};

  writeJsonFile(legacy);
  console.log(`已迁移 ${keys.length} 条旧版阅读进度`);
  return legacy;
}

/**
 * 加载进度表（带内存缓存）。
 * @returns {Object} 进度表
 */
function loadProgress() {
  if (progressCache) return progressCache;

  const filePath = getStorageFilePath();
  if (!filePath) {
    progressCache = {};
    return progressCache;
  }

  if (fs.existsSync(filePath)) {
    progressCache = readJsonFile(filePath);
  } else {
    progressCache = migrateLegacyProgress(filePath);
  }

  return progressCache;
}

/**
 * 在进度表里查找与给定书籍路径对应的键。
 *
 * 先做精确匹配；Windows 上再做大小写不敏感匹配。
 * 同一个文件可能以 `C:\book\a.txt` 和 `c:\book\a.txt` 两种形式出现：
 * VS Code 的 Uri.fsPath 会把盘符规整成小写，而用户手填的配置、或外部脚本传入的路径可能是大写盘符。
 * 键不一致会让已有进度查不到，表现就是「明明读过却显示未开始阅读」。
 *
 * @param {Object} progressMap 进度表
 * @param {string} bookPath 书籍路径
 * @returns {string|null} 进度表里实际存在的键；不存在返回 null
 */
function findProgressKey(progressMap, bookPath) {
  if (!bookPath || !progressMap) return null;
  if (Object.prototype.hasOwnProperty.call(progressMap, bookPath)) return bookPath;
  if (process.platform !== 'win32') return null;

  const target = path.normalize(bookPath).toLowerCase();
  const matched = Object.keys(progressMap).find(
    (key) => path.normalize(key).toLowerCase() === target
  );
  return matched || null;
}

/**
 * 保存一本书的阅读进度。
 * 只更新内存并安排一次延迟写入，返回时磁盘上可能还是旧值，
 * 需要立即落盘时调用 flushProgress()。
 * @param {string} bookPath 进度键，使用用户实际打开的源文件路径（txt 或 epub）
 * @param {number} currentLine 当前起始行索引
 * @param {number} totalLines 该书总行数
 * @param {number} [segment] 该行内的折行段序号；长行被自动折成多段时用来记住读到第几段
 */
function saveReadingProgress(bookPath, currentLine, totalLines, segment) {
  if (!bookPath) return;

  const progress = loadProgress();
  // 已存在同一本书的记录时沿用原键，避免盘符大小写不同导致同一本书出现两条进度
  const key = findProgressKey(progress, bookPath) || bookPath;
  const line = Number.isInteger(currentLine) && currentLine > 0 ? currentLine : 0;
  const startSegment = Number.isInteger(segment) && segment > 0 ? segment : 0;

  progress[key] = {
    currentLine: line,
    segment: startSegment,
    timestamp: Date.now(),
    totalLines: Number.isInteger(totalLines) && totalLines > 0 ? totalLines : 0,
  };

  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    writeJsonFile(progress);
  }, SAVE_DELAY_MS);
}

/**
 * 立即把内存中的进度写入磁盘。
 * 在停止阅读、扩展卸载等「可能不再有下一次翻页」的时机调用。
 */
function flushProgress() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (progressCache) {
    writeJsonFile(progressCache);
  }
}

/**
 * 获取全部阅读进度。
 * @returns {Object} 以书籍路径为键的进度表（调用方请勿修改返回对象）
 */
function getReadingProgress() {
  return loadProgress();
}

/**
 * 获取单本书的阅读进度。
 * @param {string} bookPath 书籍路径
 * @returns {{currentLine: number, segment?: number, totalLines: number, timestamp: number}|null} 没有记录时返回 null
 */
function getBookProgress(bookPath) {
  if (!bookPath) return null;
  const progress = loadProgress();
  const key = findProgressKey(progress, bookPath);
  return key ? progress[key] : null;
}

/**
 * 清空进度内存缓存，让下一次读取重新从磁盘加载。
 *
 * 两个用途：
 * 1. 扩展上下文在运行中发生变化（例如重载窗口后 globalStorageUri 换了位置）时，
 *    旧的缓存路径与数据都不再对应真实文件；
 * 2. 测试需要在同一进程里模拟「进度文件被改写后重新读取」。
 *
 * 只清缓存不改磁盘，调用后已有的写入操作仍按防抖策略执行。
 */
function clearProgressCache() {
  progressCache = null;
  storageFilePath = null;
}

module.exports = {
  saveReadingProgress,
  flushProgress,
  getReadingProgress,
  getBookProgress,
  findProgressKey,
  getStorageFilePath,
  clearProgressCache,
};
