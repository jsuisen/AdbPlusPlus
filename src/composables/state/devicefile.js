// 共享状态：设备文件浏览器（视图状态与瞬态，不持久化、不放 IPC 句柄）
import { ref } from 'vue'

export const dfPath = ref('/')
export const dfEntries = ref([])
export const dfSelected = ref('')
export const dfExpanded = ref(new Set())
export const dfLoading = ref(false)
export const dfBusy = ref('')
export const dfError = ref('')
export const dfRaw = ref('')
export const dfSort = ref({ key: 'name', dir: 'asc' })
// '' | 'mkdir' | 'touch' | 'rename' | 'delete'
export const dfPending = ref('')
export const dfPendingName = ref('')
