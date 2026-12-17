import { ElMessageBox } from 'element-plus';

// 弹出框统一行为（Canbox APP 基础能力）：
// - draggable：按住标题栏左键可拖动整个弹框
// - closeOnPressEscape：Esc 关闭；Element Plus 的 alert 变体默认禁用，必须显式打开
const BASE_OPTIONS = { draggable: true, closeOnPressEscape: true };

/** 提示框：标题栏可拖动，Esc 关闭 */
export function alertBox(message, title, options = {}) {
    return ElMessageBox.alert(message, title, { ...BASE_OPTIONS, ...options });
}

/** 确认框：标题栏可拖动，Esc 关闭（等同取消/右上角关闭） */
export function confirmBox(message, title, options = {}) {
    return ElMessageBox.confirm(message, title, { ...BASE_OPTIONS, ...options });
}

/** 输入框：标题栏可拖动，Esc 关闭 */
export function promptBox(message, title, options = {}) {
    return ElMessageBox.prompt(message, title, { ...BASE_OPTIONS, ...options });
}
