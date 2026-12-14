# Workchill Reader - VSCode Extension

一个用来上班摸鱼的 VSCode 阅读插件。支持在编辑区域阅读本地 txt、epub 小说。隐蔽性极高，支持自动保存阅读进度，设置每次展示行数，设置字体大小，颜色等。

## 安装

不想自己构建的话，直接下打好的安装包：[最新版本 Releases](https://github.com/taofu328/workchill-reader-vscode-extensions/releases/latest)

```bash
# 下载 workchill-reader-*.vsix 后执行（把文件名换成实际版本）
code --install-extension workchill-reader-0.0.9.vsix --force
```

也可以在扩展面板点右上角 `...` →「从 VSIX 安装…」并选中该文件。安装完重载窗口生效，要求 VS Code 1.96 及以上。

想从源码自己打包：

```bash
npm install
npm run vsix      # 生成 workchill-reader-<版本>.vsix
```

## 来源与致谢

本项目基于 [tong822218/workchill-reader-vscode-extensions](https://github.com/tong822218/workchill-reader-vscode-extensions) 修改，
分叉自提交 [`d239a59`](https://github.com/tong822218/workchill-reader-vscode-extensions/commit/d239a59)（v0.0.8）。
原作者版权归其所有，遵循 MIT 许可，原始许可声明保留在 [LICENSE](LICENSE) 中。

上游的完整提交历史保留在 `git log` 里（`d239a59` 及之前的提交均为原作者提交），
之后的提交是本仓库在此基础上所做的修改，逐条变更见 [CHANGELOG.md](CHANGELOG.md)。主要改动：

- 修复阅读进度保存与显示的问题：进度键统一为源文件路径、进度迁到扩展数据目录、长行按段位精确续读
- 超长文本行按编辑器宽度自动折行，支持中文避头尾，可按标尺校准行宽
- 设置面板新增「跳转」：支持按页数、百分比、章节定位，并同步更新阅读进度
- 快捷键只在阅读状态下生效，不再抢占编辑器默认的 `End` / `PageUp` / `PageDown`
- 补充单元测试、调试配置与测试样章

## 效果预览

### 阅读界面(每页读一行)
![阅读界面](https://github.com/user-attachments/assets/f3a2db4c-c4d2-48dc-a006-40811277c2a0)

### 阅读界面(每页读三行)
![阅读界面](https://github.com/user-attachments/assets/3287b1c7-25dc-4de8-ac0e-56eb9101887d)

### 设置界面
![设置界面](https://github.com/user-attachments/assets/1ed4cefc-70db-4671-8cb5-eea8211d957b)


## 功能特性

- 支持 txt 和 epub 格式的本地小说阅读
- 自动保存阅读进度，可以继续上次阅读位置
- 支持上下翻页快捷键操作
- 超长的一行会按宽度自动折成多行显示，不会再被编辑器右边裁掉
- 一页只显示设定的行数：长行折出的分段会逐页翻过去，整行读完才进入下一行
- 可自定义书籍目录
- 可配置每页显示行数（含长行折出来的续行）
- 可配置每行最大宽度（默认跟随编辑器的自动换行列数）
- 支持自定义阅读字体大小
- 字体颜色可自定义，也可留空跟随编辑器主题
- 支持浅色/深色主题自适应
- 设置页支持按页数、按百分比、按章节跳转，并会校验输入范围
- epub 文件自动转换为 txt 格式，并缓存转换结果（二次打开秒开）

## 使用说明

直接在代码编辑区域鼠标右键，选择 workchill show settings 打开设置页面
![1736815976806](https://github.com/user-attachments/assets/cd38789a-7671-4e64-b1f2-d5db2ab8ded9)

或者通过命令的方式：
1. 按 `Ctrl + Shift + P` (mac 是 `Cmd + Shift + P`) 打开命令面板
2. 输入 `workchill show settings` 打开设置页面
   - 点击选择目录，选择一个书籍目录（默认插件根目录）
   - 可以设置每页显示行数（长行折出来的续行也算一行）
   - 可以设置每行最大宽度（0 表示跟随编辑器自动换行的列数）
   - 可以设置阅读字体大小
   - 可以设置阅读字体颜色
   - 可以查看和管理书籍列表
3. 选择要阅读的书籍
   - 点击"开始阅读"从头开始
   - 点击"继续阅读"从上次位置继续
4. 在编辑器代码页面随便选中一行（使编辑器聚焦），按 Page Up/Page Down 键进行翻页阅读（注意不是上下箭头，是page up， page down）
5. 使用 End 键停止阅读

### 跳转

设置页面下方的「跳转」区块可以快速定位到书的任意位置：

- **按章节**（默认）：从下拉框选章节，直接跳到该章标题所在的位置。下拉框默认选中你正在读的那一章，打开就能在附近前后翻，不用从头往下找。章节按正文里的「第 X 章」「第十二回」「序章」「Chapter 3」等标题自动识别，识别不到时改用页数或百分比即可。
- **按页数**：填页码。页码范围是 1 到该书的实际总页数，页数按当前「每页显示行数」和「每行最大宽度」换算，改配置后会重新计算。输入框默认填你当前所在的页，改个数字就能前后挪几页。
- **按百分比**：填 0-100 的数值，可带一位小数。0% 是开头，100% 是末尾。同样默认填你当前所在的百分比。

跳转前会先显示这本书的总行数与总页数；输入为空、不是数字、或超出范围时，区块下方会给出明确提示，不会改变当前阅读位置。跳转成功后进度会立即落盘，重开面板显示的就是新位置。

如果目标书籍正在阅读中，跳转是就地移动；如果换了一本书，会直接打开那本书并定位到目标位置。


## 命令说明

| 命令 | 描述 | 快捷键 |
|------|------|--------|
| workchill show settings | 显示设置页面 | 无 |
| workchill next line | 下一页 | Page Down |
| workchill previous line | 上一页 | Page Up |
| workchill start reading | 开始阅读（有进度则自动续读） | 无 |
| workchill stop reading | 停止阅读 | End |
| workchill select book folder | 选择书籍目录 | 无 |
| workchill rebuild epub cache | 强制重新解析所选 epub | 无 |
| workchill calibrate line width | 用标尺校准每行宽度，让它正好填满编辑器 | 无 |


## 配置项

| 配置项 | 类型 | 默认值 | 描述 |
|--------|------|--------|------|
| workchill.bookFolder | string | "" | 书籍文件根目录 |
| workchill.linesPerPage | number | 1 | 每页最多显示的行数，长行折出的续行也算一行 |
| workchill.maxLineWidth | number | 0（按字号估算，14px 约 143 列） | 每行最大显示宽度，半角字符为单位，一个汉字算 2 |
| workchill.fontSize | number | 14 | 阅读文字大小(px) |
| workchill.fontColor | string | ""（跟随主题） | 阅读文字颜色 |


## 注意事项

1. epub 文件首次打开时会自动转换为同名的 txt 文件，并复用该缓存；如果 epub 内容有更新，用 `workchill rebuild epub cache` 命令强制重新解析
2. 阅读进度保存在 VS Code 的扩展数据目录（globalStorage）中，升级或重装插件都不会丢失；从旧版本升级时会自动迁移原有进度
3. 字体颜色可以填写任何有效的 CSS 颜色值（如：#FF0000、rgb(255,0,0)），留空则跟随编辑器主题颜色
4. 字体大小建议设置在 8-72px 之间以获得最佳阅读体验
5. VS Code 扩展 API 拿不到编辑器窗口的像素宽度，所以「每行最大宽度」默认按字号估算；想让它和你的窗口严丝合缝，执行一次 `workchill calibrate line width`，把标尺调到刚好抵达右边界即可
6. 分页按「显示行」计数：一行太长被折成多段时，每页仍只显示设定的行数，剩下的分段按 Page Down 逐页翻；这一行全部显示完，下一页才读下一行。所以长行会连续占好几页，状态栏会标出「该行第 x/y 段」
7. 跳转的页码口径与翻页一致（都按显示行算），所以「跳到第 N 页」和连续按 N-1 次 Page Down 落在同一处；章节列表依赖标题识别，排版特殊的书可能识别不全，这属于预期行为，不影响用页码或百分比跳转

## 问题反馈

如果你在使用过程中遇到任何问题，或者有功能建议，欢迎在本仓库提交 Issue：
[https://github.com/taofu328/workchill-reader-vscode-extensions/issues](https://github.com/taofu328/workchill-reader-vscode-extensions/issues)

上游原项目的问题请到 [tong822218/workchill-reader-vscode-extensions](https://github.com/tong822218/workchill-reader-vscode-extensions) 反馈。


## License

MIT
