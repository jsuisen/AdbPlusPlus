// 共享状态：媒体与抓包（录屏 / 截图 / 网络抓包会话）
import { ref, reactive } from 'vue'

export const recording = ref(false)

export const screenshotting = ref(false)

// serial -> 是否抓包中
export const capturing = reactive({})

// serial -> [{name,size,mtime,path}]
export const captureList = reactive({})

export const captureOpen = ref(false)

// 媒体预览：data URL 只在内存中流转；live / interval 驱动定时器，关闭即停表
export const mediaPreviewOpen = ref(false)
export const mediaPreviewSrc = ref('')
export const mediaPreviewLive = ref(false)
export const mediaPreviewInterval = ref(500)
