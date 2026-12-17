import { onBeforeUnmount, onMounted, ref } from 'vue';

/**
 * 弹层拖动：按住把手（通常是标题栏）左键拖动面板，位移限制在窗口可视区域内。
 * Canbox APP 规范要求所有带标题栏的弹出框都支持该交互。
 * @param {import('vue').Ref<HTMLElement | null>} panelRef 被拖动的面板元素
 * @param {import('vue').Ref<HTMLElement | null>} handleRef 拖动把手（标题栏）元素
 */
export function usePanelDrag(panelRef, handleRef) {
    // 拖动偏移（相对布局居中位置的位移）
    const offset = ref({ x: 0, y: 0 });
    const dragging = ref(false);
    let state = null;

    function clamp(value, min, max) {
        return Math.min(max, Math.max(min, value));
    }

    function onPointerDown(event) {
        if (event.button !== 0) return;
        // 标题栏内的按钮、输入控件不参与拖动
        if (event.target.closest && event.target.closest('button, a, input, select, textarea')) return;
        const panel = panelRef.value;
        if (!panel) return;
        const rect = panel.getBoundingClientRect();
        state = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            // 按下瞬间的可视位置，后续按指针位移累加，避免丢掉已有偏移
            startLeft: rect.left,
            startTop: rect.top,
            // 去掉已有位移后的位置即布局原位，用于把可视位置换算回 transform 偏移
            baseLeft: rect.left - offset.value.x,
            baseTop: rect.top - offset.value.y,
            width: rect.width,
            height: rect.height
        };
        dragging.value = true;
        // 捕获指针，鼠标移出标题栏后仍能收到 move / up
        if (handleRef.value && handleRef.value.setPointerCapture) {
            handleRef.value.setPointerCapture(event.pointerId);
        }
        event.preventDefault();
    }

    function onPointerMove(event) {
        if (!state || event.pointerId !== state.pointerId) return;
        const left = clamp(
            state.startLeft + (event.clientX - state.startX),
            0,
            Math.max(0, window.innerWidth - state.width)
        );
        const top = clamp(
            state.startTop + (event.clientY - state.startY),
            0,
            Math.max(0, window.innerHeight - state.height)
        );
        offset.value = { x: left - state.baseLeft, y: top - state.baseTop };
    }

    function onPointerUp(event) {
        if (!state || event.pointerId !== state.pointerId) return;
        const handle = handleRef.value;
        if (handle && handle.hasPointerCapture && handle.hasPointerCapture(event.pointerId)) {
            handle.releasePointerCapture(event.pointerId);
        }
        state = null;
        dragging.value = false;
    }

    /** 窗口尺寸变化后把弹层重新收进可视区域 */
    function onWindowResize() {
        const panel = panelRef.value;
        if (!panel) return;
        const rect = panel.getBoundingClientRect();
        const baseLeft = rect.left - offset.value.x;
        const baseTop = rect.top - offset.value.y;
        const left = clamp(rect.left, 0, Math.max(0, window.innerWidth - rect.width));
        const top = clamp(rect.top, 0, Math.max(0, window.innerHeight - rect.height));
        offset.value = { x: left - baseLeft, y: top - baseTop };
    }

    onMounted(() => {
        const handle = handleRef.value;
        if (!handle) return;
        handle.addEventListener('pointerdown', onPointerDown);
        handle.addEventListener('pointermove', onPointerMove);
        handle.addEventListener('pointerup', onPointerUp);
        handle.addEventListener('pointercancel', onPointerUp);
        window.addEventListener('resize', onWindowResize);
    });

    onBeforeUnmount(() => {
        const handle = handleRef.value;
        if (handle) {
            handle.removeEventListener('pointerdown', onPointerDown);
            handle.removeEventListener('pointermove', onPointerMove);
            handle.removeEventListener('pointerup', onPointerUp);
            handle.removeEventListener('pointercancel', onPointerUp);
        }
        window.removeEventListener('resize', onWindowResize);
    });

    return { offset, dragging };
}
