const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

/**
 * 进度存储相关的测试：旧版进度迁移、损坏文件降级、写入位置。
 * 每次都通过清空 require 缓存拿到全新的模块状态，避免内存缓存互相污染。
 */

const vscodeStub = {
  window: {
    showWarningMessage: () => {},
  },
};

const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'vscode') return vscodeStub;
  return originalLoad.apply(this, arguments);
};

const { setExtensionContext } = require('../../src/utils/extensionState');

/**
 * 重新加载进度模块，得到干净的内部状态。
 * @returns {Object} 进度模块
 */
function loadFreshProgressModule() {
  const modulePath = require.resolve('../../src/services/progress');
  delete require.cache[modulePath];
  return require(modulePath);
}

test('首次使用时把旧版进度迁移到 globalStorage', () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workchill-progress-'));
  const storageDir = path.join(workspaceRoot, 'global-storage');
  const legacyPath = path.join(workspaceRoot, 'reading-progress.json');
  const legacyKey = path.join(workspaceRoot, 'old-book.txt');

  fs.writeFileSync(
    legacyPath,
    JSON.stringify({ [legacyKey]: { currentLine: 11, totalLines: 23, timestamp: 1 } }),
    'utf-8'
  );

  setExtensionContext({
    extensionPath: workspaceRoot,
    globalStorageUri: { fsPath: storageDir },
    subscriptions: [],
  });

  const progress = loadFreshProgressModule();
  const loaded = progress.getReadingProgress();

  assert.equal(loaded[legacyKey].currentLine, 11);

  const migratedPath = path.join(storageDir, 'reading-progress.json');
  assert.equal(fs.existsSync(migratedPath), true);
  const migrated = JSON.parse(fs.readFileSync(migratedPath, 'utf-8'));
  assert.equal(migrated[legacyKey].totalLines, 23);
});

test('进度文件损坏时降级为空进度而不是抛异常', () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workchill-broken-'));
  const storageDir = path.join(workspaceRoot, 'global-storage');

  fs.mkdirSync(storageDir, { recursive: true });
  fs.writeFileSync(path.join(storageDir, 'reading-progress.json'), '{ not json', 'utf-8');

  setExtensionContext({
    extensionPath: workspaceRoot,
    globalStorageUri: { fsPath: storageDir },
    subscriptions: [],
  });

  const progress = loadFreshProgressModule();
  assert.deepEqual(progress.getReadingProgress(), {});
});

test('保存后能按书籍路径读回，并支持立即落盘', () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workchill-save-'));
  const storageDir = path.join(workspaceRoot, 'global-storage');
  const bookPath = path.join(workspaceRoot, 'book.txt');

  setExtensionContext({
    extensionPath: workspaceRoot,
    globalStorageUri: { fsPath: storageDir },
    subscriptions: [],
  });

  const progress = loadFreshProgressModule();
  progress.saveReadingProgress(bookPath, 42, 100);
  progress.flushProgress();

  const saved = JSON.parse(
    fs.readFileSync(path.join(storageDir, 'reading-progress.json'), 'utf-8')
  );
  assert.equal(saved[bookPath].currentLine, 42);
  assert.equal(saved[bookPath].totalLines, 100);
  assert.equal(progress.getBookProgress(bookPath).currentLine, 42);
  assert.equal(progress.getBookProgress(path.join(workspaceRoot, 'none.txt')), null);
});

test('Windows 上盘符大小写不同也能匹配到同一条进度', { skip: process.platform !== 'win32' }, () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workchill-case-'));

  setExtensionContext({
    extensionPath: workspaceRoot,
    globalStorageUri: { fsPath: path.join(workspaceRoot, 'global-storage') },
    subscriptions: [],
  });

  const progress = loadFreshProgressModule();
  // 模拟：VS Code 的 fsPath 写成小写盘符，用户配置或外部脚本传入大写盘符
  progress.saveReadingProgress('C:\\book\\novel.txt', 10, 100);

  assert.equal(progress.getBookProgress('c:\\book\\novel.txt').currentLine, 10);

  // 用另一种大小写再次保存时沿用原键，不产生重复记录
  progress.saveReadingProgress('c:\\book\\novel.txt', 20, 100);
  const sameBookKeys = Object.keys(progress.getReadingProgress()).filter(
    (key) => path.normalize(key).toLowerCase() === path.normalize('c:\\book\\novel.txt').toLowerCase()
  );
  assert.equal(sameBookKeys.length, 1);
  assert.equal(progress.getBookProgress('C:\\book\\novel.txt').currentLine, 20);
});
