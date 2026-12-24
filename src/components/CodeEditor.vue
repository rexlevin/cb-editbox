<template>
    <div ref="hostEl" class="cm-host" :style="fontStyle"></div>
</template>

<script setup>
import { onMounted, onBeforeUnmount, ref, watch, computed } from 'vue';
import { useI18n } from 'vue-i18n';
import {
    EditorView, ViewPlugin, keymap, Decoration, WidgetType,
    lineNumbers, highlightActiveLineGutter, highlightSpecialChars, drawSelection,
    dropCursor, rectangularSelection, crosshairCursor, highlightActiveLine
} from '@codemirror/view';
import { EditorState, Compartment, Prec, EditorSelection, countColumn } from '@codemirror/state';
import {
    indentMore, indentLess, undo, redo, selectAll, insertNewline,
    copyLineDown, splitLine,
    history, historyKeymap, defaultKeymap
} from '@codemirror/commands';
import {
    openSearchPanel, search, searchPanelOpen, searchKeymap, highlightSelectionMatches,
    selectNextOccurrence
} from '@codemirror/search';
import {
    LanguageDescription, indentUnit,
    bracketMatching, foldGutter, foldKeymap, indentOnInput,
    syntaxHighlighting, defaultHighlightStyle
} from '@codemirror/language';
import {
    autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap
} from '@codemirror/autocomplete';
import { languages } from '@codemirror/language-data';
import { markdown as markdownLang, markdownLanguage } from '@codemirror/lang-markdown';
import { ElMessage } from 'element-plus';
import { oneDark } from '@codemirror/theme-one-dark';
import { useEditorStore } from '@/stores/editor';
import { markdownLivePreview } from './markdownLivePreview';
import { minimap, refreshMinimap } from './minimap';
import { outline } from './outline';

// basicSetup 的自定义等价版本：去掉 lintKeymap
// （本应用没有诊断面板，该键位会吞掉按键并打开空的 "No diagnostics" 面板），其余基础能力保持一致
const editorSetup = [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    bracketMatching(),
    closeBrackets(),
    autocompletion(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    keymap.of([
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap
    ])
];

const props = defineProps({
    tab: { type: Object, required: true }
});

const { t } = useI18n();

const store = useEditorStore();
const hostEl = ref(null);
let view = null;
const languageComp = new Compartment();
const wrapComp = new Compartment();
const lineNumComp = new Compartment();
const themeComp = new Compartment();
const indentComp = new Compartment();
const autoIndentComp = new Compartment();
const whitespaceComp = new Compartment();
const minimapComp = new Compartment();
const markdownComp = new Compartment();
const outlineComp = new Compartment();

let tabSize = 4;
let defaultIndentStyle = 'spaces'; // 全局默认缩进方式：'spaces' | 'tabs'
let autoIndentEnabled = true;
let showWhitespace = false;
let showEol = false;
let markdownPreview = true;
// 改写模式标志：由标签的 overwrite 字段驱动
let overwriteEnabled = false;
// 输入法上屏的改写补偿：EditContext 路径下组合事务到达时 composed 状态仍为真，
// 无法在事务内改写，改为组合结束后删除等长字符
let imeOverwritePending = null;
let imePollTimer = null;
let imePollCount = 0;

// 大文档阈值：超过任一项即关闭实时渲染并提示一次，避免装饰计算拖慢编辑
const MARKDOWN_MAX_LINES = 5000;
const MARKDOWN_MAX_BYTES = 3 * 1024 * 1024;
let previewInstalled = false;
let outlineInstalled = false;
let previewTooLargeWarned = false;
let docTooLarge = false;

function docIsTooLarge(doc) {
    return doc.lines > MARKDOWN_MAX_LINES || doc.length > MARKDOWN_MAX_BYTES;
}

// 缩略图：默认关闭，由视图菜单/设置开启；超过行数阈值的大文档由扩展内部自动不渲染
const minimapOn = ref(false);
// 大纲：仅在 Markdown 文档显示，默认展开；折叠后保留右侧入口条
const outlineExpanded = ref(true);

const cursorSave = { line: 1, col: 1, scrollTop: 0 };

// 字体通过 CSS 变量驱动（由父级/全局设置更新）
const fontFamily = ref('Consolas, "Courier New", monospace');
const fontSize = ref('15px');
const fontStyle = computed(() => ({
    '--editor-font-family': fontFamily.value,
    '--editor-font-size': fontSize.value
}));

// 语言支持加载：Markdown 默认是严格 CommonMark，这里改用含 GFM
// （表格、任务列表、删除线、自动链接）的基础语言
function loadLanguageSupport(desc) {
    if (desc.name === 'Markdown') {
        return Promise.resolve(markdownLang({ base: markdownLanguage }));
    }
    return desc.load();
}

function loadLanguage(view2, filename) {
    // 未命名临时文档没有扩展名可识别，优先使用用户选择/会话恢复的语言
    const stored = props.tab.untitled ? props.tab.language : null;
    const desc = stored
        ? languages.find(l => l.name === stored)
        : LanguageDescription.matchFilename(languages, filename || '');
    store.setTabLanguage(props.tab.id, desc ? desc.name : null);
    if (!desc) {
        view2.dispatch({ effects: languageComp.reconfigure([]) });
        return;
    }
    loadLanguageSupport(desc).then((support) => {
        if (view2 && !view2.destroyed) {
            view2.dispatch({ effects: languageComp.reconfigure(support) });
            applyMarkdownPreview();
            applyOutline();
        }
    }).catch(() => {
        if (view2 && !view2.destroyed) {
            view2.dispatch({ effects: languageComp.reconfigure([]) });
        }
    });
}

// 按语言名称手动切换（菜单 → 语言）
function setLanguage(name) {
    if (!view || view.destroyed) return;
    const desc = languages.find(l => l.name === name);
    store.setTabLanguage(props.tab.id, desc ? desc.name : null);
    if (!desc) {
        view.dispatch({ effects: languageComp.reconfigure([]) });
        return;
    }
    loadLanguageSupport(desc).then((support) => {
        if (view && !view.destroyed) {
            view.dispatch({ effects: languageComp.reconfigure(support) });
            applyMarkdownPreview();
            applyOutline();
        }
    });
}

// Markdown 实时渲染：仅对语言为 Markdown 的标签页生效，由视图菜单/快捷键切换
// 超过行数/体积阈值时自动关闭并提示一次
function applyMarkdownPreview() {
    if (!view || view.destroyed) return;
    const isMarkdown = props.tab.language === 'Markdown';
    const tooLarge = isMarkdown && docIsTooLarge(view.state.doc);
    docTooLarge = tooLarge;
    if (isMarkdown && markdownPreview && tooLarge && !previewTooLargeWarned) {
        previewTooLargeWarned = true;
        ElMessage.warning(t('msg.markdownTooLarge'));
    }
    const on = markdownPreview && isMarkdown && !tooLarge;
    if (on === previewInstalled) return;
    previewInstalled = on;
    view.dispatch({
        effects: markdownComp.reconfigure(on
            ? markdownLivePreview({ getFilePath: () => props.tab.path })
            : [])
    });
}

// 面板按钮已图标化、开关已符号化，此处补上悬浮提示
function decorateSearchPanel(view2) {
    const panel = view2.dom.querySelector('.cm-panel.cm-search');
    if (!panel) return;
    const titles = {
        'button[name="next"]': t('act.findNext'),
        'button[name="prev"]': t('act.findPrev'),
        'button[name="select"]': t('act.selectAllMatches'),
        'button[name="replace"]': t('act.replaceOne'),
        'button[name="replaceAll"]': t('act.replaceAll'),
        'button[name="close"]': t('act.closeFindPanel'),
        'label:has(input[name="case"])': t('act.matchCase'),
        'label:has(input[name="word"])': t('act.wholeWord'),
        'label:has(input[name="re"])': t('act.useRegexp')
    };
    for (const selector of Object.keys(titles)) {
        const el = panel.querySelector(selector);
        if (el && el.title !== titles[selector]) el.title = titles[selector];
    }
}

const searchPanelDecorator = ViewPlugin.fromClass(class {
    constructor(view2) { decorateSearchPanel(view2); }
    update(update) {
        if (searchPanelOpen(update.state)) decorateSearchPanel(update.view);
    }
});

// ---------------------------------------------------------------------------
// 缩进配置：Tab 宽度同时用于显示宽度与自动缩进单位；
// 缩进方式优先取当前文件覆盖，否则跟随全局默认（空格 / Tab）
// ---------------------------------------------------------------------------
function effectiveIndentStyle() {
    return props.tab.indentStyle === 'tabs' || props.tab.indentStyle === 'spaces'
        ? props.tab.indentStyle
        : defaultIndentStyle;
}

function indentExtensions() {
    return [
        EditorState.tabSize.of(tabSize),
        indentUnit.of(effectiveIndentStyle() === 'tabs' ? '\t' : ' '.repeat(tabSize))
    ];
}

function applyIndent() {
    if (!view || view.destroyed) return;
    view.dispatch({ effects: indentComp.reconfigure(indentExtensions()) });
}

// Tab：在光标处插入缩进（按当前文件的缩进方式，空格缩进对齐到下一个制表位）；
// 选中内容跨行时改为整行缩进，与常规编辑器行为一致
function insertIndentTab(cm) {
    const { state, dispatch } = cm;
    if (state.readOnly) return false;
    const style = effectiveIndentStyle();
    const spansLines = state.selection.ranges.some(range => !range.empty
        && state.doc.lineAt(range.from).number !== state.doc.lineAt(range.to).number);
    if (spansLines) return indentMore(cm);
    const tr = state.changeByRange((range) => {
        let insert = style === 'tabs' ? '\t' : ' '.repeat(tabSize);
        if (range.empty && style === 'spaces') {
            const line = state.doc.lineAt(range.head);
            const col = countColumn(line.text.slice(0, range.head - line.from), state.tabSize);
            insert = ' '.repeat(tabSize - (col % tabSize));
        }
        return {
            changes: { from: range.from, to: range.to, insert },
            range: EditorSelection.cursor(range.from + insert.length)
        };
    });
    dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input' }));
    return true;
}

// ---------------------------------------------------------------------------
// 空白符 / 换行符可见性（按可视区域生成装饰，不扫描整篇文档）
// ---------------------------------------------------------------------------
const spaceMark = Decoration.mark({ class: 'cm-ws-space' });
const tabMark = Decoration.mark({ class: 'cm-ws-tab' });

class EolWidget extends WidgetType {
    eq() { return true; }
    toDOM() {
        const el = document.createElement('span');
        el.className = 'cm-ws-eol';
        el.textContent = '↵';
        return el;
    }
    ignoreEvent() { return true; }
}
const eolMark = Decoration.widget({ widget: new EolWidget(), side: 1 });

function buildWhitespaceDecorations(view2, showWs, eolVisible) {
    if (!showWs && !eolVisible) return Decoration.none;
    const doc = view2.state.doc;
    const ranges = [];
    for (const { from, to } of view2.visibleRanges) {
        let pos = from;
        while (pos <= to) {
            const line = doc.lineAt(pos);
            if (showWs) {
                for (let i = 0; i < line.text.length; i++) {
                    const ch = line.text[i];
                    if (ch === ' ') ranges.push(spaceMark.range(line.from + i, line.from + i + 1));
                    else if (ch === '\t') ranges.push(tabMark.range(line.from + i, line.from + i + 1));
                }
            }
            if (eolVisible && line.to < doc.length) ranges.push(eolMark.range(line.to));
            if (line.to >= doc.length) break;
            pos = line.to + 1;
        }
    }
    return Decoration.set(ranges, true);
}

function whitespaceExtensions(showWs, eolVisible) {
    if (!showWs && !eolVisible) return [];
    return ViewPlugin.fromClass(class {
        constructor(view2) {
            this.decorations = buildWhitespaceDecorations(view2, showWs, eolVisible);
        }
        update(update) {
            if (update.docChanged || update.viewportChanged) {
                this.decorations = buildWhitespaceDecorations(update.view, showWs, eolVisible);
            }
        }
    }, {
        decorations: v => v.decorations
    });
}

// ---------------------------------------------------------------------------
// 缩略图（minimap）：按真实行块高度绘制，自动换行后仍与文档内容保持同步；
// 超大文档（>5000 行）由扩展内部自动停止渲染，保证编辑流畅
// ---------------------------------------------------------------------------
function minimapExtensions() {
    if (!minimapOn.value) return [];
    return minimap();
}

// ---------------------------------------------------------------------------
// Markdown 大纲（outline）：停靠在右侧、缩略图左侧的标题导航面板；
// Markdown 文档始终装载（折叠时保留入口条），展开状态由设置持久化
// ---------------------------------------------------------------------------
function outlineExtensions() {
    return outline({
        title: t('outline.title'),
        emptyText: t('outline.empty'),
        expandLabel: t('outline.expand'),
        collapseLabel: t('outline.collapse'),
        expanded: outlineExpanded.value,
        onToggle: toggleOutline
    });
}

// 面板按钮切换：立即生效并持久化；其他编辑器经主进程 settingApplied 广播同步
function toggleOutline(next = !outlineExpanded.value) {
    const value = Boolean(next);
    if (value === outlineExpanded.value) return;
    outlineExpanded.value = value;
    refreshOutline();
    if (window.editbox && window.editbox.settingsSet) {
        window.editbox.settingsSet('showOutline', value);
    }
}

function refreshOutline() {
    if (!view || view.destroyed || !outlineInstalled) return;
    view.dispatch({ effects: outlineComp.reconfigure(outlineExtensions()) });
}

function applyOutline() {
    if (!view || view.destroyed) return;
    const on = props.tab.language === 'Markdown';
    if (on === outlineInstalled) return;
    outlineInstalled = on;
    view.dispatch({ effects: outlineComp.reconfigure(on ? outlineExtensions() : []) });
}

onMounted(async () => {
    // 读取视图/字体/主题/缩进设置
    let wordWrap = true, lineNumbers = true, dark = false;
    try {
        const s = await window.editbox.settingsGetAll();
        if (s.wordWrap === false) wordWrap = false;
        if (s.lineNumbers === false) lineNumbers = false;
        if (s.editorFontFamily) fontFamily.value = s.editorFontFamily;
        if (s.editorFontSize) fontSize.value = s.editorFontSize;
        tabSize = [2, 4, 8].includes(Number(s.tabSize)) ? Number(s.tabSize) : 4;
        defaultIndentStyle = s.indentStyle === 'tabs' ? 'tabs' : 'spaces';
        autoIndentEnabled = s.autoIndent !== false;
        showWhitespace = s.showWhitespace === true;
        showEol = s.showEol === true;
        markdownPreview = s.markdownLivePreview !== false;
        minimapOn.value = s.showMinimap === true;
        outlineExpanded.value = s.showOutline !== false;
        dark = s.theme === 'dark'
            || (s.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    } catch (e) { /* 用默认值 */ }

    outlineInstalled = props.tab.language === 'Markdown';

    const state = EditorState.create({
        doc: props.tab.content,
        extensions: [
            editorSetup,
            // Enter 的自动缩进开关需先于默认键位判定（同优先级下先注册的键位优先），
            // 故单独提升优先级；自动缩进开启时返回 false，交回默认的语法缩进行为
            Prec.high(keymap.of([
                {
                    key: 'Enter',
                    run: (cm) => (autoIndentEnabled ? false : insertNewline(cm))
                }
            ])),
            // 行操作键位：Mod-d 覆盖 searchKeymap 的 selectNextOccurrence 与 defaultKeymap 的
            // deleteCharForward，改为复制行；选中下一个匹配改绑 Mod-Shift-d；Mod-j 为新增合并行
            Prec.high(keymap.of([
                { key: 'Mod-d', run: () => { duplicateLineCmd(); return true; } },
                { key: 'Mod-Shift-d', run: (cm) => selectNextOccurrence(cm) },
                { key: 'Mod-j', run: () => { joinLinesCmd(); return true; } }
            ])),
            // 列选择：覆盖 defaultKeymap 的 Shift-Alt-ArrowUp/Down（复制行已改由 Ctrl+D 承担）
            Prec.high(keymap.of([
                { key: 'Alt-Shift-ArrowUp', run: () => { columnSelectCmd(-1); return true; } },
                { key: 'Alt-Shift-ArrowDown', run: () => { columnSelectCmd(1); return true; } },
                { key: 'Insert', run: () => { toggleOverwriteCmd(); return true; } }
            ])),
            // 查找/替换面板固定在编辑器顶部（默认在底部）
            search({ top: true }),
            searchPanelDecorator,
            keymap.of([
                {
                    // Ctrl+Shift+V：切换 Markdown 实时渲染（对齐 VS Code 的 Markdown: Open Preview）。
                    // CodeMirror 处理按键时会 preventDefault，原生菜单加速键收不到，
                    // 因此这里直接转发给主进程，由主进程持久化设置并广播给所有编辑器
                    key: 'Mod-Shift-v',
                    run: () => {
                        if (window.editbox && window.editbox.toggleMarkdownPreview) {
                            window.editbox.toggleMarkdownPreview();
                        }
                        return true;
                    }
                },
                {
                    key: 'Tab',
                    run: insertIndentTab
                },
                {
                    key: 'Shift-Tab',
                    run: (cm) => indentLess(cm)
                }
            ]),
            languageComp.of([]),
            indentComp.of(indentExtensions()),
            autoIndentComp.of(autoIndentEnabled ? indentOnInput() : []),
            whitespaceComp.of(whitespaceExtensions(showWhitespace, showEol)),
            wrapComp.of(wordWrap ? EditorView.lineWrapping : []),
            lineNumComp.of(lineNumbers ? [] : EditorView.theme({ '.cm-gutters': { display: 'none !important' } })),
            minimapComp.of(minimapExtensions()),
            markdownComp.of([]),
            outlineComp.of(outlineInstalled ? outlineExtensions() : []),
            themeComp.of(dark ? oneDark : []),
            // 改写模式：把「空光标处的输入」改写成替换后面的等长字符。
            // 输入法组合进行中不拦截；组合结束事件会先把 composed 状态复位，随后提交的事务同样被改写
            EditorState.transactionFilter.of(tr => overwriteFilter(tr)),
            EditorView.updateListener.of((update) => {
                if (!update.docChanged && !update.selectionSet && !update.geometryChanged) return;
                const line = update.state.doc.lineAt(update.state.selection.main.head);
                cursorSave.line = line.number;
                cursorSave.col = update.state.selection.main.head - line.from + 1;
                if (update.geometryChanged) {
                    cursorSave.scrollTop = update.view.scrollDOM.scrollTop;
                }
                if (update.docChanged) {
                    // 跨越大文档阈值时实时启停渲染（缩回阈值内则恢复）
                    if (docIsTooLarge(update.state.doc) !== docTooLarge) {
                        applyMarkdownPreview();
                    }
                    store.markDirty(props.tab.id, {
                        content: update.state.doc.toString(),
                        cursorLine: cursorSave.line,
                        cursorCol: cursorSave.col,
                        scrollTop: cursorSave.scrollTop
                    });
                } else {
                    store.updateCursor(props.tab.id, cursorSave.line, cursorSave.col);
                }
            })
        ]
    });
    view = new EditorView({ state, parent: hostEl.value });
    view.scrollDOM.addEventListener('scroll', () => {
        store.updateScroll(props.tab.id, view.scrollDOM.scrollTop);
    });
    loadLanguage(view, props.tab.name);
    // 恢复光标与滚动位置
    try {
        const lineInfo = view.state.doc.line(props.tab.cursorLine || 1);
        const pos = Math.min(lineInfo.from + (props.tab.cursorCol ? props.tab.cursorCol - 1 : 0), lineInfo.to);
        view.dispatch({ selection: { anchor: pos } });
    } catch (e) { /* 越界则保持默认 */ }
    if (props.tab.scrollTop) {
        requestAnimationFrame(() => {
            view.scrollDOM.scrollTop = props.tab.scrollTop;
        });
    }
    // 新建/打开/恢复后，若本编辑器处于激活状态则自动聚焦
    // （onMounted 为 async，父级 nextTick 调 focusEditor 时 view 可能尚未创建）
    if (store.activeId === props.tab.id) {
        requestAnimationFrame(() => {
            if (view && !view.destroyed) view.focus();
        });
    }
});

// 外部内容替换（重载 / 会话恢复备份）
watch(() => props.tab.docRev, () => {
    if (!view || view.destroyed) return;
    const current = view.state.doc.toString();
    if (current === props.tab.content) return;
    view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: props.tab.content }
    });
});

// 文件名变化（另存为）→ 重配语言
watch(() => props.tab.name, (name) => {
    if (view && !view.destroyed) loadLanguage(view, name);
});

// 语言变化（自动识别或菜单手动切换）→ 重配 Markdown 实时渲染与大纲
watch(() => props.tab.language, () => {
    applyMarkdownPreview();
    applyOutline();
});

// 单文件缩进方式变化（状态栏切换）→ 立即按新方式缩进新输入
watch(() => props.tab.indentStyle, () => {
    applyIndent();
});

// 单文件改写模式变化（Insert 键或菜单切换）→ 同步到 inputHandler
watch(() => props.tab.overwrite, (value) => {
    overwriteEnabled = value === true;
}, { immediate: true });

// 暴露给菜单栏/设置窗口的命令
function focusEditor() {
    if (view && !view.destroyed) view.focus();
}

// 快速打开的行号模式：文档行列信息（1 基）
function getDocMeta() {
    if (!view || view.destroyed) return null;
    const doc = view.state.doc;
    const head = view.state.selection.main.head;
    const line = doc.lineAt(head);
    return { lines: doc.lines, line: line.number, col: head - line.from + 1 };
}

// 跳转到指定行列：行/列越界自动收敛，列超出本行长度时落到行尾
function jumpToLine(lineNumber, colNumber) {
    if (!view || view.destroyed) return;
    const doc = view.state.doc;
    const lineNo = Math.min(Math.max(1, Math.trunc(Number(lineNumber)) || 1), doc.lines);
    const info = doc.line(lineNo);
    const col = Math.min(Math.max(1, Math.trunc(Number(colNumber)) || 1) - 1, info.length);
    const pos = info.from + col;
    view.focus();
    view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'center' })
    });
}

function setWordWrap(on) {
    if (!view || view.destroyed) return;
    view.dispatch({ effects: wrapComp.reconfigure(on ? EditorView.lineWrapping : []) });
}
function setLineNumbers(on) {
    if (!view || view.destroyed) return;
    view.dispatch({ effects: lineNumComp.reconfigure(on ? [] : EditorView.theme({ '.cm-gutters': { display: 'none !important' } })) });
}
function setTabSize(size) {
    const next = [2, 4, 8].includes(Number(size)) ? Number(size) : 4;
    if (next === tabSize) return;
    tabSize = next;
    applyIndent();
}
function setDefaultIndentStyle(style) {
    const next = style === 'tabs' ? 'tabs' : 'spaces';
    if (next === defaultIndentStyle) return;
    defaultIndentStyle = next;
    // 仅影响跟随默认值的文件，单文件覆盖保持不变
    applyIndent();
}
function setAutoIndent(on) {
    const next = Boolean(on);
    if (next === autoIndentEnabled) return;
    autoIndentEnabled = next;
    if (view && !view.destroyed) {
        view.dispatch({ effects: autoIndentComp.reconfigure(next ? indentOnInput() : []) });
    }
}
function setShowWhitespace(on) {
    const next = Boolean(on);
    if (next === showWhitespace) return;
    showWhitespace = next;
    applyWhitespace();
}
function setShowEol(on) {
    const next = Boolean(on);
    if (next === showEol) return;
    showEol = next;
    applyWhitespace();
}
function applyWhitespace() {
    if (!view || view.destroyed) return;
    view.dispatch({ effects: whitespaceComp.reconfigure(whitespaceExtensions(showWhitespace, showEol)) });
}
function setShowMinimap(on) {
    const next = Boolean(on);
    if (next === minimapOn.value) return;
    minimapOn.value = next;
    if (view && !view.destroyed) {
        view.dispatch({ effects: minimapComp.reconfigure(minimapExtensions()) });
    }
}
function setMarkdownPreview(on) {
    const next = Boolean(on);
    if (next === markdownPreview) return;
    markdownPreview = next;
    applyMarkdownPreview();
}
function setShowOutline(on) {
    const next = Boolean(on);
    if (next === outlineExpanded.value) return;
    outlineExpanded.value = next;
    refreshOutline();
}

// 缩进转换：有选区时作用于选区覆盖的整行，否则作用于整篇文档
function convertIndent(mode) {
    if (!view || view.destroyed) return;
    const state = view.state;
    const sel = state.selection.main;
    const from = state.doc.lineAt(sel.from).from;
    const to = state.doc.lineAt(sel.to).to;
    const text = state.doc.sliceString(from, to);
    const converted = text.split('\n').map((line) => {
        const lead = (/^[ \t]*/.exec(line) || [''])[0];
        if (!lead) return line;
        let width = 0;
        for (const ch of lead) width += ch === '\t' ? tabSize : 1;
        const indent = mode === 'tabs'
            ? '\t'.repeat(Math.floor(width / tabSize)) + ' '.repeat(width % tabSize)
            : ' '.repeat(width);
        return indent + line.slice(lead.length);
    }).join('\n');
    if (converted === text) return;
    view.dispatch({ changes: { from, to, insert: converted } });
}
function spacesToTabs() {
    if (!view || view.destroyed) return;
    view.focus();
    convertIndent('tabs');
}
function tabsToSpaces() {
    if (!view || view.destroyed) return;
    view.focus();
    convertIndent('spaces');
}
function setEditorFont(family, size) {
    if (family) fontFamily.value = family;
    if (size) fontSize.value = size;
}
function setAppTheme(dark) {
    if (!view || view.destroyed) return;
    view.dispatch({ effects: themeComp.reconfigure(dark ? oneDark : []) });
    // 缩略图背景为绘制时解析的内联色，主题切换后需重绘才能跟着变
    refreshMinimap(view);
}
function undoCmd() {
    if (view && !view.destroyed) { view.focus(); undo(view); }
}
function redoCmd() {
    if (view && !view.destroyed) { view.focus(); redo(view); }
}
function selectAllCmd() {
    if (view && !view.destroyed) { view.focus(); selectAll(view); }
}
function openFind() {
    if (view && !view.destroyed) { view.focus(); openSearchPanel(view); }
}
function openReplace() {
    if (view && !view.destroyed) {
        view.focus();
        openSearchPanel(view);
        requestAnimationFrame(() => {
            const panel = view.dom.querySelector('.cm-panel-search');
            if (!panel) return;
            const btns = Array.from(panel.querySelectorAll('button'));
            const toggle = btns.find(b => !b.classList.contains('cm-button')) || btns[btns.length - 1];
            if (toggle) {
                toggle.click();
                if (!panel.querySelector('.cm-replace')) {
                    for (const b of btns) {
                        if (b === toggle) continue;
                        b.click();
                        if (panel.querySelector('.cm-replace')) break;
                    }
                }
            }
        });
    }
}
function cutCmd() {
    if (view && !view.destroyed) { view.focus(); document.execCommand('cut'); }
}
function copyCmd() {
    if (view && !view.destroyed) { view.focus(); document.execCommand('copy'); }
}
function pasteCmd() {
    if (view && !view.destroyed) { view.focus(); document.execCommand('paste'); }
}

// ---------- 行操作 ----------
function duplicateLineCmd() {
    if (!view || view.destroyed) return;
    view.focus();
    copyLineDown(view);
}
function splitLineCmd() {
    if (!view || view.destroyed) return;
    view.focus();
    splitLine(view);
}
// 合并行：把选区覆盖的每一行与下一行合并；两侧都是非空白字符时补一个空格
function joinLinesCmd() {
    if (!view || view.destroyed) return;
    view.focus();
    const state = view.state;
    const changes = [];
    const seen = new Set();
    for (const range of state.selection.ranges) {
        const first = state.doc.lineAt(range.from).number;
        const last = state.doc.lineAt(range.to).number;
        for (let no = first; no <= last; no += 1) {
            if (seen.has(no) || no >= state.doc.lines) continue;
            seen.add(no);
            const line = state.doc.line(no);
            const next = state.doc.line(no + 1);
            const prevChar = line.text.slice(-1);
            const nextChar = next.text.slice(0, 1);
            const needSpace = Boolean(prevChar) && Boolean(nextChar)
                && !/\s/.test(prevChar) && !/\s/.test(nextChar);
            changes.push({ from: line.to, to: next.from, insert: needSpace ? ' ' : '' });
        }
    }
    if (changes.length === 0) return;
    view.dispatch({ changes, userEvent: 'input.joinLines' });
}
// 大小写转换：有选区转选区，无选区转光标所在单词（[A-Za-z0-9_$]）
function isWordChar(ch) {
    return /[A-Za-z0-9_$]/.test(ch);
}
function wordRangeAt(state, pos) {
    const line = state.doc.lineAt(pos);
    const text = line.text;
    let start = pos - line.from;
    let end = start;
    while (start > 0 && isWordChar(text[start - 1])) start -= 1;
    while (end < text.length && isWordChar(text[end])) end += 1;
    if (start === end) return null;
    return { from: line.from + start, to: line.from + end };
}
function transformCaseCmd(mode) {
    if (!view || view.destroyed) return;
    view.focus();
    const state = view.state;
    const changes = [];
    const seen = new Set();
    for (const range of state.selection.ranges) {
        let from = range.from;
        let to = range.to;
        if (from === to) {
            const word = wordRangeAt(state, range.head);
            if (!word) continue;
            from = word.from;
            to = word.to;
        }
        if (seen.has(from)) continue;
        seen.add(from);
        const text = state.doc.sliceString(from, to);
        const next = mode === 'upper'
            ? text.toUpperCase()
            : mode === 'lower'
                ? text.toLowerCase()
                : text.toLowerCase().replace(/\b[A-Za-z]/g, ch => ch.toUpperCase());
        if (next === text) continue;
        changes.push({ from, to, insert: next });
    }
    if (changes.length === 0) return;
    view.dispatch({ changes, userEvent: 'input.transformCase' });
}
// 文档级命令的作用范围：有选区按选区覆盖的整行，否则整篇
function targetLineSpan(state) {
    const sel = state.selection.main;
    if (sel.empty) return { first: 1, last: state.doc.lines };
    return {
        first: state.doc.lineAt(sel.from).number,
        last: state.doc.lineAt(sel.to).number
    };
}
function trimTrailingWhitespaceCmd() {
    if (!view || view.destroyed) return;
    view.focus();
    const state = view.state;
    const { first, last } = targetLineSpan(state);
    const changes = [];
    for (let no = first; no <= last; no += 1) {
        const line = state.doc.line(no);
        const matched = /[ \t]+$/.exec(line.text);
        if (!matched) continue;
        changes.push({ from: line.from + matched.index, to: line.to });
    }
    if (changes.length === 0) return;
    view.dispatch({ changes, userEvent: 'input.trimTrailingWhitespace' });
}
// 整理空行：连续空行压缩为一行；整篇模式下文末多余空行一并删除（只留一个结尾换行）
function removeBlankLinesCmd() {
    if (!view || view.destroyed) return;
    view.focus();
    const state = view.state;
    const { first, last } = targetLineSpan(state);
    const targets = new Set();
    let blankRun = 0;
    for (let no = first; no <= last; no += 1) {
        const line = state.doc.line(no);
        if (line.text.trim() !== '') {
            blankRun = 0;
            continue;
        }
        blankRun += 1;
        if (blankRun >= 2) targets.add(no);
    }
    const changes = Array.from(targets)
        .filter(no => no > 1)
        .sort((a, b) => a - b)
        .map((no) => {
            const line = state.doc.line(no);
            return { from: line.from - 1, to: line.to };
        });
    if (changes.length === 0) return;
    view.dispatch({ changes, userEvent: 'input.removeBlankLines' });
}
function insertDateTimeCmd() {
    if (!view || view.destroyed) return;
    view.focus();
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const text = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} `
        + `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    view.dispatch({ ...view.state.replaceSelection(text), userEvent: 'input.insertDateTime' });
}

// 列选择：空光标时向相邻行同列追加光标；已有横向选区时把相同列范围复制到相邻行
function columnSelectCmd(dir) {
    if (!view || view.destroyed) return;
    view.focus();
    const state = view.state;
    const ranges = state.selection.ranges.slice();
    let extreme = ranges[0];
    for (const range of ranges) {
        const lineNo = state.doc.lineAt(range.head).number;
        const extremeNo = state.doc.lineAt(extreme.head).number;
        if (dir > 0 ? lineNo > extremeNo : lineNo < extremeNo) extreme = range;
    }
    const baseLine = state.doc.lineAt(extreme.head);
    const headCol = extreme.head - baseLine.from;
    const singleLine = state.doc.lineAt(extreme.from).number === baseLine.number;
    const fromCol = singleLine ? Math.min(extreme.from, extreme.head) - baseLine.from : headCol;
    const toCol = singleLine ? Math.max(extreme.from, extreme.head) - baseLine.from : headCol;
    const targetNo = baseLine.number + dir;
    if (targetNo < 1 || targetNo > state.doc.lines) return;
    const target = state.doc.line(targetNo);
    const addedFrom = target.from + Math.min(fromCol, target.length);
    const addedTo = target.from + Math.min(toCol, target.length);
    ranges.push(EditorSelection.range(addedFrom, addedTo));
    view.dispatch({
        selection: EditorSelection.create(ranges, ranges.length - 1),
        scrollIntoView: true
    });
}

// 记录本次组合的上屏长度，待组合结束后按上屏字数删除后面的字符
function scheduleImeOverwrite(tr) {
    if (!tr.docChanged || !tr.isUserEvent('input.type')) return;
    if (!tr.startState.selection.main.empty) return;
    // 组合首个事务时记录起点，后续增量事务只更新终点与长度
    if (!imeOverwritePending) {
        imeOverwritePending = { startDocLen: tr.startState.doc.length, head: 0, inserted: 0, docLen: 0 };
    }
    const inserted = tr.newDoc.length - imeOverwritePending.startDocLen;
    imeOverwritePending.head = tr.newSelection.main.head;
    imeOverwritePending.inserted = inserted;
    imeOverwritePending.docLen = tr.newDoc.length;
    if (inserted <= 0) {
        imeOverwritePending = null;
        return;
    }
    clearTimeout(imePollTimer);
    imePollCount = 0;
    imePollTimer = setTimeout(imePoll, 0);
}

// 组合结束事件与最后一次组合事务不在同一个任务里，轮询等待 composed 状态复位
function imePoll() {
    if (!imeOverwritePending) return;
    if (!overwriteEnabled || !view || view.destroyed) {
        imeOverwritePending = null;
        return;
    }
    if (view.composing) {
        imePollCount += 1;
        if (imePollCount <= 40) {
            imePollTimer = setTimeout(imePoll, 25);
        } else {
            // 长时间不结束视为残余状态，清掉待办，避免误删
            imeOverwritePending = null;
        }
        return;
    }
    applyImeOverwrite();
}

function applyImeOverwrite() {
    const pending = imeOverwritePending;
    if (!pending) return;
    if (!overwriteEnabled || !view || view.destroyed) {
        imeOverwritePending = null;
        return;
    }
    // 组合仍在进行：保留待办，等下一次组合事务重新计时
    if (view.composing) return;
    imeOverwritePending = null;
    const state = view.state;
    if (state.doc.length !== pending.docLen) return;
    const sel = state.selection.main;
    if (!sel.empty || sel.head !== pending.head) return;
    const line = state.doc.lineAt(sel.head);
    let end = sel.head;
    let remaining = pending.inserted;
    while (remaining > 0 && end < line.to) {
        const ch = state.doc.sliceString(end, Math.min(end + 1, line.to));
        const step = /[\uD800-\uDBFF]/.test(ch) ? 2 : 1;
        end = Math.min(end + step, line.to);
        remaining -= step;
    }
    if (end === sel.head) return;
    view.dispatch({ changes: { from: sel.head, to: end }, userEvent: 'input.type.compose' });
}

// 改写过滤器：仅处理「无选区时的输入事件」，把插入改写成替换后面的等长字符
function overwriteFilter(tr) {
    if (!overwriteEnabled) return tr;
    // 组合事务（含组合结束时的预编辑替换）一律放行，交给补偿逻辑按上屏长度删除
    if (tr.isUserEvent('input.type.compose') || (view && view.composing)) {
        // 输入法组合事务：先行放行，待组合结束后补偿删除
        scheduleImeOverwrite(tr);
        return tr;
    }
    if (!tr.isUserEvent('input.type')) return tr;
    if (!tr.docChanged) return tr;
    const before = tr.startState;
    if (before.selection.ranges.some(range => !range.empty)) return tr;
    const changes = [];
    let valid = true;
    let lastFrom = -1;
    tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
        if (!valid) return;
        if (fromA !== toA || inserted.length === 0) { valid = false; return; }
        if (fromA === lastFrom) { valid = false; return; }
        if (!before.selection.ranges.some(range => range.head === fromA)) { valid = false; return; }
        lastFrom = fromA;
        const line = before.doc.lineAt(fromA);
        let end = fromA;
        let remaining = inserted.length;
        while (remaining > 0 && end < line.to) {
            const ch = before.doc.sliceString(end, Math.min(end + 1, line.to));
            const step = /[\uD800-\uDBFF]/.test(ch) ? 2 : 1;
            end = Math.min(end + step, line.to);
            remaining -= step;
        }
        changes.push({ from: fromA, to: end, insert: inserted.toString() });
    });
    if (!valid || changes.length === 0) return tr;
    // 已在事务内完成改写，取消可能残留的输入法补偿
    imeOverwritePending = null;
    // 光标落在新插入文字的末尾：按改动逐个累加位移，避免落在被替换字符之前
    const heads = before.selection.ranges.map((range) => {
        let shift = 0;
        for (const change of changes) {
            if (change.from > range.head) break;
            if (change.from === range.head) return change.from + shift + change.insert.length;
            shift += change.insert.length - (change.to - change.from);
        }
        return range.head + shift;
    });
    return {
        changes,
        selection: EditorSelection.create(heads.map(head => EditorSelection.cursor(head)), before.selection.mainIndex),
        userEvent: 'input.type'
    };
}

function toggleOverwriteCmd() {
    if (!view || view.destroyed) return;
    view.focus();
    store.toggleTabOverwrite(props.tab.id);
}

defineExpose({
    focusEditor, setLanguage, setWordWrap, setLineNumbers, setTabSize,
    getDocMeta, jumpToLine,
    setDefaultIndentStyle, setAutoIndent,
    setShowWhitespace, setShowEol, setShowMinimap, setShowOutline, setMarkdownPreview,
    setEditorFont, setAppTheme,
    spacesToTabs, tabsToSpaces,
    duplicateLine: duplicateLineCmd, joinLines: joinLinesCmd, splitLine: splitLineCmd,
    transformCase: transformCaseCmd, trimTrailingWhitespace: trimTrailingWhitespaceCmd,
    removeBlankLines: removeBlankLinesCmd, insertDateTime: insertDateTimeCmd,
    toggleOverwrite: toggleOverwriteCmd,
    undoCmd, redoCmd, selectAllCmd, openFind, openReplace, cutCmd, copyCmd, pasteCmd
});

onBeforeUnmount(() => {
    if (view) view.destroy();
    view = null;
});
</script>

<style scoped>
.cm-host {
    height: 100%;
    overflow: hidden;
}
.cm-host :deep(.cm-editor) {
    height: 100%;
}
.cm-host :deep(.cm-scroller) {
    font-family: var(--editor-font-family, Consolas, 'Courier New', monospace);
    font-size: var(--editor-font-size, 15px);
    line-height: 1.6;
}
/* 空白符 / 换行符可见性：不改变文本内容与布局，仅叠加视觉标记 */
.cm-host :deep(.cm-ws-space) {
    position: relative;
}
.cm-host :deep(.cm-ws-space)::before {
    content: '·';
    position: absolute;
    inset: 0;
    text-align: center;
    line-height: inherit;
    color: currentColor;
    opacity: 0.35;
    pointer-events: none;
    user-select: none;
}
.cm-host :deep(.cm-ws-tab) {
    position: relative;
}
.cm-host :deep(.cm-ws-tab)::before {
    content: '→';
    position: absolute;
    left: 0;
    top: 0;
    line-height: inherit;
    color: currentColor;
    opacity: 0.35;
    pointer-events: none;
    user-select: none;
}
.cm-host :deep(.cm-ws-eol) {
    opacity: 0.35;
    pointer-events: none;
    user-select: none;
}
/* 面板浮在编辑器右上角：脱离布局流，不占（不挤压）编辑区；宽度固定，不随窗口拉伸 */
.cm-host :deep(.cm-panels-top:has(.cm-panel.cm-search)) {
    position: absolute;
    top: 8px;
    right: calc(14px + var(--cm-minimap-width, 0px) + var(--cm-outline-width, 0px));
    left: auto;
    width: 368px;
    max-width: calc(100% - 24px - var(--cm-minimap-width, 0px) - var(--cm-outline-width, 0px));
    border: none;
    border-radius: 6px;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.28);
}
/* 查找/替换面板：参照 VSCode —— 两行排布，从替换输入框起换行，按钮全部图标化 */
.cm-host :deep(.cm-panel.cm-search) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 3px 3px;
    padding: 5px 28px 5px 6px;
    font-size: var(--editor-font-size, 15px);
}
.cm-host :deep(.cm-panel.cm-search input.cm-textfield) {
    width: 148px;
    min-width: 100px;
    height: 26px;
    margin: 0;
    padding: 0 5px;
    font-size: 100%;
    border-radius: 4px;
}
/* CodeMirror 用 <br> 分隔查找行与替换行，但 flex 容器里 <br> 不撑宽、不换行，
   故隐藏它，改用面板自身的 ::before 作为撑满一行的换行块 */
.cm-host :deep(.cm-panel.cm-search br) {
    display: none;
}
.cm-host :deep(.cm-panel.cm-search)::before {
    content: '';
    order: 7;
    flex: 0 0 100%;
    height: 0;
}
/* 开关（区分大小写 / 全字匹配 / 正则）：隐藏复选框与内置文字，改用符号，选中时加底色 */
.cm-host :deep(.cm-panel.cm-search label) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    margin: 0;
    font-size: 0;
    border: 1px solid transparent;
    border-radius: 4px;
    cursor: pointer;
}
.cm-host :deep(.cm-panel.cm-search label input[type='checkbox']) {
    display: none;
}
.cm-host :deep(.cm-panel.cm-search label)::before {
    font-family: Consolas, 'Courier New', monospace;
    font-size: 14px;
    line-height: 1;
}
.cm-host :deep(.cm-panel.cm-search label:has(input[name='case']))::before { content: 'Aa'; }
.cm-host :deep(.cm-panel.cm-search label:has(input[name='word']))::before { content: 'ab'; }
.cm-host :deep(.cm-panel.cm-search label:has(input[name='re']))::before { content: '.*'; }
.cm-host :deep(.cm-panel.cm-search label:hover) {
    background-color: rgba(127, 127, 127, 0.2);
}
.cm-host :deep(.cm-panel.cm-search label:has(input:checked)) {
    background-color: rgba(127, 127, 127, 0.35);
}
/* 按钮：隐藏内置文字，改用 SVG 图标（蒙版取 currentColor，自动适配明暗主题） */
.cm-host :deep(.cm-panel.cm-search button.cm-button) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    margin: 0;
    padding: 0;
    font-size: 0;
    color: inherit;
    background: transparent;
    border: none;
    border-radius: 4px;
    cursor: pointer;
}
.cm-host :deep(.cm-panel.cm-search button.cm-button)::before {
    content: '';
    width: 18px;
    height: 18px;
    background-color: currentColor;
    -webkit-mask-repeat: no-repeat;
    -webkit-mask-position: center;
    -webkit-mask-size: 18px 18px;
    -webkit-mask-image: var(--search-panel-icon);
    mask-repeat: no-repeat;
    mask-position: center;
    mask-size: 18px 18px;
    mask-image: var(--search-panel-icon);
}
.cm-host :deep(.cm-panel.cm-search button.cm-button:hover) {
    background-color: rgba(127, 127, 127, 0.2);
}
.cm-host :deep(.cm-panel.cm-search button[name='next']) {
    --search-panel-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 6.5l4 4 4-4'/%3E%3C/svg%3E");
}
.cm-host :deep(.cm-panel.cm-search button[name='prev']) {
    --search-panel-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 9.5l4-4 4 4'/%3E%3C/svg%3E");
}
.cm-host :deep(.cm-panel.cm-search button[name='select']) {
    --search-panel-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='2.5' y='2.5' width='11' height='11' rx='2'/%3E%3Cpath d='M5.4 8.2l1.9 1.9 3.5-4.2'/%3E%3C/svg%3E");
}
.cm-host :deep(.cm-panel.cm-search button[name='replace']) {
    --search-panel-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3.2 4.6v6.8'/%3E%3Cpath d='M6.4 8h6.5'/%3E%3Cpath d='M10 5.1L12.9 8 10 10.9'/%3E%3C/svg%3E");
}
.cm-host :deep(.cm-panel.cm-search button[name='replaceAll']) {
    --search-panel-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 5.5h6.2'/%3E%3Cpath d='M6.8 3.1L9.2 5.5 6.8 7.9'/%3E%3Cpath d='M3 10.5h6.2'/%3E%3Cpath d='M6.8 8.1L9.2 10.5 6.8 12.9'/%3E%3C/svg%3E");
}
/* 关闭按钮：右上角，与查找行居中对齐 */
.cm-host :deep(.cm-panel.cm-search [name='close']) {
    top: 6px;
    right: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    margin: 0;
    padding: 0;
    font-size: 15px;
    line-height: 1;
    background: transparent;
    border: none;
    border-radius: 4px;
    cursor: pointer;
}
.cm-host :deep(.cm-panel.cm-search [name='close']:hover) {
    background-color: rgba(127, 127, 127, 0.2);
}
/* 排列顺序参照 VSCode：输入框 → 开关 → 选中全部匹配 → 上一个/下一个 → 换行 → 替换 */
.cm-host :deep(.cm-panel.cm-search input[name='search']) { order: 0; }
.cm-host :deep(.cm-panel.cm-search label:has(input[name='case'])) { order: 1; }
.cm-host :deep(.cm-panel.cm-search label:has(input[name='word'])) { order: 2; }
.cm-host :deep(.cm-panel.cm-search label:has(input[name='re'])) { order: 3; }
.cm-host :deep(.cm-panel.cm-search button[name='select']) { order: 4; }
.cm-host :deep(.cm-panel.cm-search button[name='next']) { order: 5; }
.cm-host :deep(.cm-panel.cm-search button[name='prev']) { order: 6; }
.cm-host :deep(.cm-panel.cm-search input[name='replace']) { order: 8; }
.cm-host :deep(.cm-panel.cm-search button[name='replace']) { order: 9; }
.cm-host :deep(.cm-panel.cm-search button[name='replaceAll']) { order: 10; }

/* ---------------- Markdown 实时渲染（B-lite） ---------------- */
.cm-host :deep(.cm-line.md-h1) { font-size: 1.9em; font-weight: 700; line-height: 1.3; }
.cm-host :deep(.cm-line.md-h2) { font-size: 1.6em; font-weight: 700; line-height: 1.3; }
.cm-host :deep(.cm-line.md-h3) { font-size: 1.35em; font-weight: 600; line-height: 1.35; }
.cm-host :deep(.cm-line.md-h4) { font-size: 1.18em; font-weight: 600; }
.cm-host :deep(.cm-line.md-h5) { font-size: 1.08em; font-weight: 600; }
.cm-host :deep(.cm-line.md-h6) { font-size: 1em; font-weight: 600; opacity: 0.85; }
.cm-host :deep(.md-strong) { font-weight: 700; }
.cm-host :deep(.md-em) { font-style: italic; }
.cm-host :deep(.md-strike) { text-decoration: line-through; opacity: 0.7; }
.cm-host :deep(.md-code) {
    background-color: rgba(127, 127, 127, 0.18);
    border-radius: 3px;
}
.cm-host :deep(.md-link) { color: #3b82f6; }
.cm-host :deep(.cm-line.md-quote) {
    border-left: 3px solid rgba(127, 127, 127, 0.45);
    padding-left: 10px;
    color: var(--el-text-color-regular, inherit);
}
.cm-host :deep(.cm-line.md-codeblock) { background-color: rgba(127, 127, 127, 0.1); }
.cm-host :deep(.md-img) {
    max-width: 100%;
    max-height: 320px;
    border-radius: 4px;
    vertical-align: middle;
}
/* 独立成行的图片：源码下方追加渲染结果（双显），与源码行之间留出间距 */
.cm-host :deep(.md-img-preview) {
    padding: 9px 0 8px;
}
.cm-host :deep(.md-hr) {
    display: inline-block;
    width: 100%;
    height: 0;
    border-top: 1px solid rgba(127, 127, 127, 0.45);
    margin: 4px 0;
    vertical-align: middle;
}
.cm-host :deep(.md-bullet) { opacity: 0.85; }
/* 表格预览：源码下方追加渲染结果（双显），与源码行之间留出间距 */
.cm-host :deep(.md-table-preview) {
    padding: 9px 0 7px;
    overflow-x: auto;
}
.cm-host :deep(.md-table) {
    border-collapse: collapse;
    font-size: 0.95em;
    color: inherit;
}
.cm-host :deep(.md-table th),
.cm-host :deep(.md-table td) {
    border: 1px solid rgba(127, 127, 127, 0.35);
    padding: 4px 10px;
    line-height: 1.45;
}
.cm-host :deep(.md-table th) {
    background-color: rgba(127, 127, 127, 0.12);
    font-weight: 600;
}
.cm-host :deep(.md-table-preview code) {
    background-color: rgba(127, 127, 127, 0.18);
    border-radius: 3px;
    padding: 0 3px;
}
/* 公式预览：与源码行之间留出间距 */
.cm-host :deep(.md-math-preview) {
    padding: 9px 0 9px;
    overflow-x: auto;
    overflow-y: hidden;
}
/* 任务列表复选框：点击直接改写文档 */
.cm-host :deep(.md-task-checkbox) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    margin-right: 4px;
    border: 1px solid rgba(127, 127, 127, 0.6);
    border-radius: 3px;
    font-size: 11px;
    line-height: 1;
    vertical-align: middle;
    cursor: pointer;
    user-select: none;
    color: var(--el-color-primary, #3b82f6);
}
.cm-host :deep(.md-task-checkbox:hover) {
    background-color: rgba(127, 127, 127, 0.15);
}
</style>
