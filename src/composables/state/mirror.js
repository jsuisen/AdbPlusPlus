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

// 触摸可用性：机顶盒常只有遥控器无触摸屏，minitouch 起不来；画面仍可用，触摸禁用并提示
export const mirrorTouchAvailable = ref(false)

// 诊断：累计收到的帧数 + 最后帧字节数。黑屏时用于区分「没收到帧」与「收到但没渲染」。
export const mirrorFrameCount = ref(0)
export const mirrorLastFrameBytes = ref(0)
