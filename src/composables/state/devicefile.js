// 共享状态：设备文件浏览器（完整树：按目录缓存 children + 展开集合 + 扁平渲染行）
import { ref } from 'vue'

export const dfPath = ref('/')                 // 当前定位/选中的设备路径
export const dfChildren = ref(new Map())       // path -> entries[]，只存已加载目录
export const dfFlat = ref([])                  // 按 dfExpanded 展开后的可见行（含 depth）
export const dfSelected = ref('')              // 选中条目的完整设备路径（不是 name）
export const dfExpanded = ref(new Set())       // 已展开目录的绝对路径集合
export const dfLoading = ref(false)
export const dfBusy = ref('')
export const dfError = ref('')
export const dfRaw = ref('')
// '' | 'mkdir' | 'touch' | 'rename' | 'delete'
export const dfPending = ref('')
export const dfPendingName = ref('')
// 会话内文件剪贴板：{ mode: 'cut' | 'copy', path, name, kind }
export const dfClipboard = ref(null)
