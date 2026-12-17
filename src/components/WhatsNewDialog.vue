<template>
    <div class="wn-mask" @click.self="close">
        <div
            ref="panelRef"
            class="wn-panel"
            :class="{ 'is-dragging': dragging }"
            :style="{ transform: `translate(${offset.x}px, ${offset.y}px)` }"
            role="dialog"
            aria-modal="true"
        >
            <header ref="headerRef" class="wn-header">
                <h2 class="wn-title">{{ t('whatsNew.title') }}</h2>
                <p class="wn-subtitle">{{ t('whatsNew.subtitle', { version: currentVersion }) }}</p>
            </header>
            <div class="wn-body">
                <section v-for="section in renderedSections" :key="section.version" class="wn-section">
                    <h3 class="wn-version">
                        <span>v{{ section.version }}</span>
                        <span v-if="section.date" class="wn-date">{{ section.date }}</span>
                    </h3>
                    <template v-for="(block, index) in section.blocks" :key="index">
                        <h4 v-if="block.type === 'h'" class="wn-heading">{{ block.text }}</h4>
                        <p v-else class="wn-line">{{ block.text }}</p>
                    </template>
                </section>
            </div>
            <footer class="wn-footer">
                <button ref="dismissBtn" class="wn-btn" @click="close">{{ t('whatsNew.dismiss') }}</button>
            </footer>
        </div>
    </div>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { usePanelDrag } from '@/utils/usePanelDrag';

// 升级后首次启动的“更新内容”弹窗。
// 版本判定与已读记录由 canbox-core 的 whatsNew 服务负责，
// 内容来自 APP 根目录的 CHANGELOG.md（与 package.json 同级）。

const props = defineProps({
    payload: { type: Object, required: true }
});
const emit = defineEmits(['close']);

const api = window.editbox;
const { t, locale } = useI18n();
const dismissBtn = ref(null);
const panelRef = ref(null);
const headerRef = ref(null);
// 标题栏按住左键可拖动弹窗（Canbox APP 基础能力）
const { offset, dragging } = usePanelDrag(panelRef, headerRef);

const currentVersion = computed(() => props.payload.currentVersion || '');
const CJK_RE = /[\u4e00-\u9fa5]/;
const HEADING_RE = /^(#{1,6}\s*)(.*?)\s*\/\s*(.+)$/;

/**
 * CHANGELOG 每个条目“中文一行、英文一行”成对书写，按当前语言筛选。
 * 分类标题中英并存（如 "### feat | 新功能 / Features"），非中文时取斜杠后的英文。
 */
function localizeBody(body) {
    const isZh = String(locale.value || '').toLowerCase().startsWith('zh');
    const out = [];
    for (const line of String(body || '').split('\n')) {
        if (!line.trim()) {
            out.push('');
            continue;
        }
        if (CJK_RE.test(line) === isZh) {
            out.push(line);
        } else if (/^#{1,6}\s/.test(line)) {
            out.push(isZh ? line : line.replace(HEADING_RE, '$1$3'));
        }
    }
    return out.join('\n');
}

/** 极简 markdown 转块结构：只处理标题、列表项与普通段落，避免引入渲染依赖 */
function toBlocks(body) {
    const blocks = [];
    for (const raw of localizeBody(body).split('\n')) {
        const text = raw.trim();
        if (!text) continue;
        const heading = text.match(/^(#{1,6})\s+(.*)$/);
        if (heading) {
            blocks.push({ type: 'h', text: heading[2] });
        } else {
            blocks.push({ type: 'p', text: text.replace(/^[-*]\s+/, '') });
        }
    }
    return blocks;
}

const renderedSections = computed(() => {
    const sections = props.payload.sections || [];
    return sections.map(section => ({ ...section, blocks: toBlocks(section.body) }));
});

function close() {
    const version = currentVersion.value;
    emit('close');
    // 记录已读；失败时下次启动再提示一次，不打扰用户
    if (api.whatsNew) api.whatsNew.ack(version).catch(() => {});
}

function onKeydown(event) {
    if (event.key === 'Escape') {
        event.preventDefault();
        close();
    }
}

onMounted(() => {
    document.addEventListener('keydown', onKeydown, true);
    nextTick(() => dismissBtn.value?.focus());
});

onUnmounted(() => {
    document.removeEventListener('keydown', onKeydown, true);
});
</script>

<style scoped>
.wn-mask {
    position: fixed;
    inset: 0;
    z-index: 2700;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.28);
}

.wn-panel {
    width: 560px;
    max-width: calc(100vw - 48px);
    max-height: calc(100vh - 96px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--el-bg-color-overlay);
    border: 1px solid var(--el-border-color);
    border-radius: 8px;
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.22);
}

.wn-header {
    flex: none;
    padding: 18px 20px 12px;
    border-bottom: 1px solid var(--el-border-color-lighter);
    cursor: move;
}

.wn-panel.is-dragging .wn-header {
    cursor: grabbing;
}

.wn-title {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    color: var(--el-text-color-primary);
}

.wn-subtitle {
    margin: 6px 0 0;
    font-size: calc(var(--ui-font-size, 13px) * 0.92);
    color: var(--el-text-color-secondary);
}

.wn-body {
    flex: 1;
    min-height: 0;
    padding: 12px 20px 16px;
    overflow: auto;
}

.wn-section + .wn-section {
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px solid var(--el-border-color-lighter);
}

.wn-version {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin: 0 0 6px;
    font-size: calc(var(--ui-font-size, 13px) * 1.05);
    font-weight: 600;
    color: var(--el-color-primary);
}

.wn-date {
    font-size: calc(var(--ui-font-size, 13px) * 0.86);
    font-weight: 400;
    color: var(--el-text-color-secondary);
}

.wn-heading {
    margin: 10px 0 4px;
    font-size: calc(var(--ui-font-size, 13px) * 0.95);
    font-weight: 600;
    color: var(--el-text-color-primary);
}

.wn-line {
    margin: 4px 0;
    line-height: 1.65;
    word-break: break-word;
    color: var(--el-text-color-regular);
}

.wn-footer {
    flex: none;
    display: flex;
    justify-content: flex-end;
    padding: 10px 20px 14px;
    border-top: 1px solid var(--el-border-color-lighter);
}

.wn-btn {
    min-width: 80px;
    padding: 6px 14px;
    border: 1px solid var(--el-color-primary);
    border-radius: 4px;
    background: var(--el-color-primary);
    color: #fff;
    font-family: inherit;
    font-size: var(--ui-font-size, 13px);
    cursor: pointer;
}

.wn-btn:hover {
    background: var(--el-color-primary-light-3);
    border-color: var(--el-color-primary-light-3);
}

.wn-btn:focus-visible {
    outline: 2px solid var(--el-color-primary-light-5);
    outline-offset: 2px;
}
</style>
