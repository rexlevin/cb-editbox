# Changelog

本文件记录项目的所有版本变更。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/)。

## [0.1.6] - 2026-12-24

### feat | 新功能 / Features

新增快速打开（`Ctrl + P`）：文件模式可检索已打开标签、工作区索引、最近文件与当前目录，输入 `:` 前缀可按行号 / 行列跳转
文件菜单新增「快速打开...」，设置页快捷键清单同步登记；无工作区时自动回退到当前文件所在目录

Quick Open (`Ctrl + P`): search open tabs, the workspace index, recent files and the current folder; use a `:` prefix to jump to a line or line/column
Added File > Quick Open... with the shortcut registered in Settings; falls back to the active file's folder when no workspace is open

### fix | 问题修复 / Bug Fixes

文件夹选择对话框标题改为跟随界面语言，不再显示系统默认标题

Folder picker dialogs now use localized titles instead of the system default

## [0.1.5] - 2026-12-22

### feat | 新功能 / Features

工作区支持多根：文件菜单新增「将文件夹添加到工作区...」，资源管理器按文件夹分组，可单独移除且不关闭已打开标签
项目与最近工作区支持多根：项目保存与打开根集合，最近工作区记录单文件夹与多文件夹现场，重开时恢复对应标签会话
新增文件夹时拒绝重复目录、对包含关系给出提示；移除嵌套文件夹时自动重扫其父级，避免文件从侧栏消失
项目选择器按「保存的项目 / 最近工作区」分组显示，便于区分已保存项目与会话记录
新增可拖动的统一消息弹窗，版本更新弹窗支持拖动
新增多种文件类型图标及文件夹图标
CodeEditor 支持 Tab / Shift+Tab 缩进，对齐常规编辑器交互

Multi-root workspaces: add folders from File > Add Folder to Workspace..., the explorer groups files by folder, and each folder can be removed without closing its tabs
Projects and recent workspaces support multiple folders; reopening restores the matching tab session
Duplicate folders are rejected, overlapping folders are flagged, and removing a nested folder rescans its parent so no files go missing
The project picker groups entries into Saved Projects and Recent Workspaces
New draggable unified message dialog; the What's New dialog is draggable too
Added file-type and folder icons
CodeEditor supports Tab / Shift+Tab indentation

### refactor | 重构 / Refactoring

统一打开文件夹快捷键为 Ctrl+K, Ctrl+O，移除重复的大纲快捷键逻辑
文件浏览器与 Markdown 预览快捷键对齐 VS Code 交互

Unified the open-folder shortcut to Ctrl+K, Ctrl+O and removed duplicate outline shortcuts
Aligned explorer and Markdown preview shortcuts with VS Code

### build | 构建 / Build

版本号提升至 0.1.5

Bumped the version to 0.1.5

## [0.1.4] - 2026-12-10

### feat | 新功能 / Features

升级后首次启动展示「更新内容」弹窗，内容取自 CHANGELOG 并支持中英双语
首次安装不弹窗打扰，已读版本记录在本地，最多展示 3 个版本段落

Show a "What's New" dialog on the first launch after an update, sourced from CHANGELOG with bilingual content
Stay silent on first install, remember the last seen version locally, and show at most 3 version sections

### fix | 问题修复 / Bug Fixes

修复设置窗口标题显示为版本号的问题，现按语言显示「EditBox - 设置 / Settings」
修复切换语言后设置窗口标题不更新的问题，并补齐语言设置的本地镜像，避免窗口首次显示时语言闪烁

Fix the Settings window title showing the app version instead of "EditBox - Settings / 设置"
Refresh the Settings window title when switching languages and mirror the language setting locally to avoid a first-frame language flicker

### build | 构建 / Build

版本号提升至 0.1.4

Bump version to 0.1.4

## [0.1.3] - 2026-12-09

### feat | 新功能 / Features

编辑菜单新增行操作：复制行（Ctrl+D）、合并行（Ctrl+J）、拆分行、大小写转换、去尾随空白、整理空行与插入日期时间
新增列选择（Alt+Shift+↑/↓）与改写模式（Insert 切换，状态栏显示 INS/OVR，输入法上屏同样按等长字符覆盖）
设置页快捷键清单补充新增编辑命令的键位条目
增加前端就绪标识，提升窗口关闭流程的可靠性
新增 Windows 任务栏集成，修复固定到任务栏后图标异常的问题

Add line operations to the Edit menu: duplicate line (Ctrl+D), join lines (Ctrl+J), split line, case conversion, trailing-whitespace trimming, blank-line compaction and date-time insertion
Add column selection (Alt+Shift+↑/↓) and overwrite mode (Insert toggles INS/OVR in the status bar; IME commits overwrite equal-length characters as well)
List the new editing commands and their key bindings in the Settings shortcut reference
Add a frontend-ready flag to make the window close flow more reliable
Add Windows taskbar integration and fix the abnormal icon after pinning

### docs | 文档 / Documentation

更新仓库地址及文档中的仓库链接

Update the repository address and repository links in the documentation

### style | 样式 / Styling

TabBar 组件高度与行高改用 em 单位，实现等比缩放

TabBar heights and line heights now use em units for proportional scaling

## [0.1.2] - 2026-11-30

### feat | 新功能 / Features

状态栏新增缩进方式显示与切换，展示当前使用空格还是 Tab 以及每级缩进对应的空格数
自动缩进遵循当前缩进方式，Enter 续行、Tab 键与输入时自动重排统一按该方式缩进
设置新增默认缩进方式与自动缩进开关，单文件缩进方式可覆盖默认值并随会话恢复

Add indent style display and switching in the status bar, showing spaces or tabs and the number of columns per indent level
Auto-indent follows the current indent style, so Enter continuation, the Tab key and re-indent on input all use that style
Add default indent style and auto-indent settings; the per-file indent style overrides the default and is restored with the session

### build | 构建 / Build

更新项目版本号至 0.1.2

Bump project version to 0.1.2

## [0.1.1] - 2026-11-24

### feat | 新功能 / Features

语言选择器支持模糊搜索，例如输入 mkdown 即可匹配 Markdown
窗口首帧渲染完成后再显示，避免启动白屏

Language picker supports fuzzy search, e.g. typing mkdown matches Markdown
Show the window only after the first frame is rendered to avoid a blank startup screen

### fix | 问题修复 / Bug Fixes

修复页面加载失败时应用窗口无法显示的问题

Fix the app window not being shown when page loading fails

### refactor | 重构 / Refactoring

重构语言选择器与工程选择器，复用统一的快速选择浮层样式，保证位置、尺寸与外观一致
优化 Element Plus 按需引入，延迟加载 KaTeX 以减小打包体积

Refactor the language and project pickers to share the quick-pick overlay style, keeping position, size and appearance consistent
Optimize Element Plus on-demand imports and lazy-load KaTeX to reduce bundle size

### style | 样式 / Styling

调整大纲组件的字体大小，优化显示效果

Adjust the outline component font size for better readability

### build | 构建 / Build

更新项目版本号至 0.1.1
新增 Windows 平台 Electron 打包命令及配置
修改 electron-builder 打包命令参数

Bump project version to 0.1.1
Add Windows Electron packaging command and configuration
Adjust electron-builder packaging command arguments

## [0.1.0] - 2026-11-07

### feat | 新功能 / Features

新增主侧栏与文件夹工作区：活动栏、文件浏览器、后台文件索引（2 万文件上限、内置忽略规则、截断提示）、最近工作区
新增编辑上下文：打开 / 切换工作区时保存当前标签会话，关闭工作区后恢复默认上下文的标签，未保存内容不丢失
新增项目能力：保存项目 / 打开项目 / 删除项目 / 重命名项目，项目数据存于独立的 canbox-core store，`Shift+Alt+P` 打开项目选择器
新增 `Ctrl+Shift+O` / `Ctrl+B` / `Shift+Alt+P` 快捷键
新增标签页鼠标拖动排序
新增 `Ctrl+K` 后按 `W` 全部关闭标签页（第二个键不按 Ctrl）

Add the primary sidebar and folder workspaces: activity bar, file explorer, background file index (20k-file cap, built-in ignore rules, truncation notice) and recent workspaces
Add editing contexts: tab sessions are saved per context, closing a workspace restores the default context tabs, and unsaved content is preserved
Add project support: save / open / delete / rename project, stored in a dedicated canbox-core store, with a `Shift+Alt+P` project picker
Add `Ctrl+Shift+O` / `Ctrl+B` / `Shift+Alt+P` shortcuts
Add mouse drag-and-drop tab reordering
Add close all tabs via `Ctrl+K` then `W` (the second key is pressed without Ctrl)

### style | 样式 / Styling

标签页右键菜单字号加大

Enlarge the tab context menu font size

### build | 构建 / Build

项目版本号更新至 0.1.0

Bump project version to 0.1.0

## [0.0.10] - 2026-11-05

### fix | 问题修复 / Bug Fixes

修复关闭标签页后总是跳回第一个标签页的问题，改为激活被关闭标签左侧的标签页（关闭首个标签时激活原位置上的标签）

Fix closing a tab always jumping back to the first tab; the tab to the left of the closed one is now activated (the right one when the first tab is closed)

### docs | 文档 / Documentation

更新语法高亮相关的截图文件

Update the syntax highlighting screenshots

### style | 样式 / Styling

调整语言选择器组件的尺寸与字体大小
调整代码编辑器搜索面板的控件尺寸与图标大小
调整大纲组件的字体大小与行高，优化显示效果

Adjust the size and font of the language picker component
Adjust control and icon sizes in the editor search panel
Adjust the font size and line height of the outline panel for better readability

### build | 构建 / Build

项目版本号更新至 0.0.10

Bump project version to 0.0.10

## [0.0.9] - 2026-11-04

### feat | 新功能 / Features

Markdown 大纲面板支持折叠 / 展开：收起后保留右侧入口条，点击面板按钮或依次按 Ctrl+K、O 恢复
移除「视图 > 显示大纲」菜单项，大纲改由面板入口与快捷键控制，面板宽度随窗口自适应
语言快速选择面板新增 Ctrl+K、O 快捷键，用于切换当前 Markdown 文档的大纲

Add collapse/expand support to the Markdown outline panel, keeping a narrow rail on the right when collapsed; restore it via the panel button or the Ctrl+K, O key sequence
Remove the View > Show Outline menu item so the outline is controlled from the panel and shortcut, and make the panel width adapt to the editor
Add the Ctrl+K, O shortcut to the quick language picker for toggling the outline of the current Markdown document

### fix | 问题修复 / Bug Fixes

修复缩略图背景不跟随浅色 / 深色主题切换的问题
修正长文档下缩略图视窗滑块过小的问题，并设置最小高度便于拖动

Fix the minimap background not following light/dark theme changes
Fix the minimap viewport handle becoming too small in long documents, with a minimum height for easier dragging

### docs | 文档 / Documentation

更新中英文 README，补充 Markdown 实时渲染、大纲面板、缩略图、语言快速选择与新增快捷键的说明
新增 Java 与 Markdown 界面截图

Update the English and Chinese READMEs with Markdown live preview, the outline panel, the minimap, the quick language picker and the new shortcuts
Add Java and Markdown screenshots

### build | 构建 / Build

项目版本号更新至 0.0.9

Bump project version to 0.0.9

## [0.0.8] - 2026-11-03

### feat | 新功能 / Features

新增 Markdown 大纲面板：位于编辑区右侧、缩略图左侧，自动提取 ATX 与 Setext 标题并按层级缩进
点击大纲标题跳转到对应行，光标移动时高亮当前章节；标题过多时面板内部滚动
新增「视图 > 显示大纲」开关（仅 Markdown 生效，无标题时自动隐藏），查找面板同步避让大纲与缩略图
未命名临时文档支持按内容识别语言，并随会话保存与恢复语言设置

Add a Markdown outline panel on the right side of the editor, left of the minimap, listing ATX and Setext headings with level indentation
Click an outline entry to jump to its line and highlight the active section as the cursor moves; long outlines scroll within the panel
Add a View > Show Outline toggle (Markdown only, hidden when there are no headings), and offset the search panel for the outline and minimap
Detect the language of untitled scratch documents from their content and persist/restore it across sessions

### fix | 问题修复 / Bug Fixes

修正语言快速选择快捷键的按键组合与触发条件，简化按键逻辑

Fix the chord and trigger conditions of the quick language picker shortcut

### refactor | 重构 / Refactoring

以自定义缩略图实现替换 codemirror-minimap，支持自动换行感知的缩略图渲染

Replace codemirror-minimap with a custom minimap implementation that is aware of word wrapping

### build | 构建 / Build

项目版本号更新至 0.0.8

Bump project version to 0.0.8

## [0.0.7] - 2026-10-29

### feat | 新功能 / Features

新增 Markdown 实时渲染：标题、粗体、斜体、删除线、行内代码、链接、引用、代码块、分隔线、列表等语法实时呈现，光标所在行保留源码
新增 GFM 表格与 KaTeX 公式的块级预览，源码下方同步展示渲染结果（双显）
新增任务列表复选框渲染，点击可直接改写文档中的 `- [ ]` / `- [x]`
新增图片渲染：支持绝对路径、相对路径与网络图片，独立成行的图片采用「源码 + 下方预览」双显
新增链接 Ctrl+Click 调用系统浏览器打开
新增「Markdown 实时渲染」菜单项、设置开关与 Ctrl+Shift+M 快捷键
新增语言快速选择面板，支持 Ctrl+K, M 和弦唤起、搜索过滤与上下键选择
大文档保护：超过 5000 行或 3MB 时自动关闭实时渲染并提示一次

Add Markdown live preview for headings, bold/italic, strikethrough, inline code, links, quotes, code blocks, horizontal rules and lists, keeping the source of the cursor line
Add block-level previews for GFM tables and KaTeX math, rendered beneath the source
Render task lists as checkboxes; clicking toggles `- [ ]` / `- [x]` in the document
Add image rendering for absolute, relative and remote sources; standalone images use a source + preview double display
Open links in the system browser with Ctrl+Click
Add a "Markdown Live Preview" menu item, settings toggle and Ctrl+Shift+M shortcut
Add a quick language picker with Ctrl+K, M chord, search and arrow-key selection
Disable live preview automatically for documents over 5000 lines or 3MB, with a one-time notice

### build | 构建 / Build

升级 KaTeX、@codemirror/lang-markdown、@codemirror/search、@codemirror/autocomplete 依赖，版本号更新至 0.0.7

Upgrade KaTeX, @codemirror/lang-markdown, @codemirror/search and @codemirror/autocomplete; bump version to 0.0.7

## [0.0.6] - 2026-10-29

### feat | 新功能 / Features

新增编辑器缩略图（minimap），默认关闭，可通过「视图 > 显示缩略图」开关启用
缩略图随语言加载自动对齐代码着色，宽度收窄为 60px，并在打开时自动避让查找面板

Add an editor minimap (off by default, toggled via View > Show Minimap)
Minimap picks up syntax colors once the language loads, uses a 60px width and avoids overlapping the search panel

### fix | 问题修复 / Bug Fixes

文件监听在系统句柄耗尽（EMFILE）时自动降级为轮询，避免会话恢复因监听失败而中断

Fall back to polling when the file watcher hits the handle limit (EMFILE), so session restore no longer breaks

## [0.0.5] - 2026-10-23

### feat | 新功能 / Features

新增「文件 > 最近打开」菜单，最多保留 10 条记录，支持清除
新增 Tab 宽度设置（2 / 4 / 8）与空格 ↔ Tab 缩进转换命令
新增空白符与换行符显示开关
新增外部删除检测：文件在磁盘上被删除时提示保留缓冲区或关闭标签页
新增状态栏编码手动切换（UTF-8 / UTF-8 BOM / UTF-16 / GB18030 / Big5 等），切换后按新编码重写文件
设置界面快捷键条目补齐编辑器内置键位（行/块注释、移动行、多光标、删除行）
新增 Dockerfile、Properties files、TOML 语法高亮

Add a Recent Files submenu (up to 10 entries) with a clear action
Add a tab width setting (2 / 4 / 8) and spaces/tabs indentation conversion commands
Add whitespace and line-ending visibility toggles
Detect external deletion and offer to keep the buffer or close the tab
Add manual encoding switching from the status bar (UTF-8 / UTF-8 BOM / UTF-16 / GB18030 / Big5, etc.), rewriting the file in the new encoding
Register built-in editor keybindings in the Settings shortcuts list (line/block comment, move line, multi-cursor, delete line)
Add syntax highlighting for Dockerfile, Properties files and TOML

### chore | 维护 / Maintenance

版本号更新至 0.0.5

Bump version to 0.0.5

## [0.0.4] - 2026-10-20

### feat | 新功能 / Features

新增 Alt+Z 快捷键，用于切换自动换行开关
语言菜单按首字母分组展示
新增"切换自动换行"快捷键条目并在设置界面展示

Add the Alt+Z shortcut to toggle word wrap
Group the Language menu entries by first letter
Register the "Toggle Word Wrap" entry in the Settings shortcuts list

### build | 构建 / Build

更新 .canbox-app 配置，新增 category 字段为 utility

Update the .canbox-app config with a new category field set to utility

## [0.0.3] - 2026-09-29

### feat | 新功能 / Features

重构查找/替换面板：改为浮动停靠于编辑器右上角，不再挤压编辑区
查找/替换面板按钮全面图标化，补充悬浮提示并支持中英文
新增状态栏界面缩放比例实时显示，缩放变化即时跟随（含设置窗口滑杆、菜单与 Ctrl+滚轮）
状态栏新增当前文档语言显示，按文件名自动识别并与手动切换语言联动

Refactor the find/replace panel into a floating panel pinned to the editor's top-right, no longer squeezing the editing area
Iconify the find/replace panel buttons with hover tooltips and Chinese/English support
Show the interface zoom level live in the status bar, updating on every zoom change (Settings slider, menu and Ctrl+wheel)
Show the current document language in the status bar, auto-detected from the file name and synced with manual language switching

### style | 样式 / Styling

调整查找面板的尺寸与布局，优化显示效果

Adjust the find panel size and layout for a better appearance

### docs | 文档 / Documentation

更新中英文 README，新增界面截图章节并说明截图存放目录

Update the English and Chinese READMEs with a screenshots section and the screenshot directory

## [0.0.2] - 2026-09-29

### feat | 新功能 / Features

新增关闭设置窗口功能，支持按 Esc 快捷键关闭
新增标签页移动功能，支持 Ctrl+Shift+PageUp / Ctrl+Shift+PageDown 前移或后移当前标签页
设置界面新增"设置界面字号"调节项，原生应用菜单支持中英文国际化
字体下拉改用虚拟滚动列表，消除切换"字体"菜单时的卡顿

Add close-settings-window via the Esc shortcut
Add tab reordering with Ctrl+Shift+PageUp / Ctrl+Shift+PageDown to move the active tab
Add a "settings font size" option and internationalized native menu labels
Switch the font dropdown to a virtualized list, eliminating the lag when switching to the Fonts pane

### fix | 问题修复 / Bug Fixes

修复设置窗口会显示原生应用菜单的问题

Fix the settings window showing the native application menu

### style | 样式 / Styling

修正原生菜单文案的助记符显示格式

Fix mnemonic display format in native menu labels

## [0.0.1] - 2026-09-26

首个版本发布，基于 CodeMirror 6 的轻量桌面文本编辑器

First release, a lightweight desktop text editor based on CodeMirror 6

多标签页编辑，标签页状态保活（切换不丢失光标、滚动与编辑内容），支持标签右键菜单（关闭 / 关闭其他 / 全部关闭）

Multi-tab editing with state kept alive across switches (cursor, scroll and content preserved), plus a tab context menu (close / close others / close all)

文件新建、打开、保存、另存为，支持文件拖拽打开

Create, open, save and save-as files, with drag-and-drop file opening

支持 JavaScript、TypeScript、Python、Go、Rust、Java、C/C++、C#、HTML、CSS、Vue、JSON、Markdown、SQL、Shell、YAML 等 30+ 种语言语法高亮，并可手动切换语言

Syntax highlighting for 30+ languages including JavaScript, TypeScript, Python, Go, Rust, Java, C/C++, C#, HTML, CSS, Vue, JSON, Markdown, SQL, Shell and YAML, with manual language override

文档内查找与替换

In-document find and replace

自动探测文件编码（含 BOM 识别），支持编码转换与有损保存二次确认

Automatic encoding detection with BOM recognition, encoding conversion and lossy-save confirmation

支持 CRLF / LF / CR 换行符统计、混行提示与状态栏手动转换

CRLF / LF / CR line ending statistics, mixed-ending detection and manual conversion from the status bar

脏文档自动去抖备份，异常退出后下次启动静默恢复未保存内容

Debounced auto-backup of dirty documents with silent recovery of unsaved content after an abnormal exit

外部文件变更监听：未编辑文档自动重载，有未保存改动时弹出冲突处理提示

External file change watching: untouched documents reload automatically, documents with unsaved edits prompt for conflict resolution

关闭标签/窗口时拦截未保存文档，提供保存 / 不保存 / 取消选择

Intercept closing tabs or windows with unsaved changes, offering save / don't-save / cancel choices

超过 10 MB 的大文件以只读降级模式打开

Open files larger than 10 MB in a degraded read-only mode

自动换行、显示行号开关，界面与编辑器字体可调，浅色 / 深色 / 跟随系统主题（编辑器主题联动）

Word-wrap and line-number toggles, adjustable interface and editor fonts, and light / dark / system themes with the editor theme synced

界面缩放（Ctrl + 滚轮 / Ctrl+= / Ctrl+- / Ctrl+0）并持久化，窗口大小与位置记忆恢复

Interface zoom (Ctrl + wheel / Ctrl+= / Ctrl+- / Ctrl+0) with persistence, and window size and position memory and restoration

中英文国际化，原生应用菜单（文件、编辑、搜索、视图、语言、选项、帮助）与独立设置窗口（界面、字体、快捷键、关于）

Chinese/English internationalization, native application menus (File, Edit, Search, View, Language, Options, Help) and a standalone settings window (appearance, fonts, keyboard shortcuts, about)
