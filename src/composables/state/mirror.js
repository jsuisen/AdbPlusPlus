// 共享状态：投屏会话（minicap 帧 + minitouch 控制）。
import { ref, reactive } from 'vue'

// 当前投屏会话。serial 跟随 selectedSerial，切换设备时由 useMirror 负责先 stop 旧会话。
export const mirrorSessionId = ref(0)
export const mirrorState = ref('idle')       // idle | starting | running | error | stopped
export const mirrorMode = ref('')
export const mirrorError = ref('')
export const mirrorFrame = ref('')           // JPEG data URL，只在内存
export const mirrorBounds = reactive({ maxContacts: 0, maxX: 0, maxY: 0, maxPressure: 0 })
export const mirrorDisplay = reactive({ w: 0, h: 0 })

// 鼠标按下态：驱动 down/move/up 序列，抬起后必须发 up 避免触点残留
export const mirrorPointerDown = ref(false)
