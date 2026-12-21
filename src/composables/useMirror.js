// 投屏行为层：会话启停、帧订阅、触摸/文本/按键下发。
// 渲染层不解析二进制、不直连 socket；全部经 window.api 白名单通道。
import { onBeforeUnmount } from 'vue'
import { t } from '@/i18n'
import {
  api, selectedSerial, lastMsg,
  mirrorSerial, mirrorSessionId, mirrorState, mirrorMode, mirrorError, mirrorFrame,
  mirrorBounds, mirrorDisplay, mirrorPointerDown, mirrorTouchAvailable,
  mirrorFrameCount, mirrorLastFrameBytes,
  mirrorRecording, mirrorRecordPath, mirrorRecordMode, showResult
} from './state'
import { toast } from './useUi'

let unsubFrame = null
let unsubStatus = null

function onFrame(payload) {
  if (!payload) return
  // 竞态修复：主进程在帧循环启动后才推 status，首帧可能先于 mirrorSessionId 就绪到达。
  // 若会话尚未分配 id（starting 且 id=0），接受首帧并回填 id，避免静止画面设备（Android 4.4
  // 只在画面变化时发帧）因丢首帧而永久黑屏。id 已就绪时仍严格校验，丢弃旧会话迟到帧。
  if (mirrorSessionId.value === 0) {
    if (mirrorState.value !== 'starting' && mirrorState.value !== 'running') return
    mirrorSessionId.value = payload.sessionId || 0
  } else if (payload.sessionId !== mirrorSessionId.value) {
    return
  }
  mirrorFrame.value = payload.dataUrl || ''
  mirrorFrameCount.value++
  mirrorLastFrameBytes.value = Math.floor((payload.dataUrl || '').length * 3 / 4)
}

function onStatus(p) {
  if (!p || p.serial !== selectedSerial.value) return
  mirrorState.value = p.state || 'idle'
  mirrorSessionId.value = p.sessionId || 0
  mirrorMode.value = p.mode || ''
  mirrorError.value = p.error || ''
  if (typeof p.touchAvailable === 'boolean') mirrorTouchAvailable.value = p.touchAvailable
  if (p.state === 'error') toast(t('toast.mirrorError') + (p.error || ''))
}

function subscribe() {
  if (unsubFrame) return
  unsubFrame = api.on('mirror:frame', onFrame)
  unsubStatus = api.on('mirror:statusChanged', onStatus)
}

function unsubscribe() {
  if (unsubFrame) { unsubFrame(); unsubFrame = null }
  if (unsubStatus) { unsubStatus(); unsubStatus = null }
}

async function startMirror({ record = false, recordPath = '' } = {}) {
  const serial = selectedSerial.value
  if (!serial) { toast(t('err.noDevice')); return null }
  subscribe()
  mirrorState.value = 'starting'
  mirrorError.value = ''
  mirrorFrame.value = ''
  mirrorFrameCount.value = 0
  mirrorLastFrameBytes.value = 0
  // 录屏态先清，避免上次会话残留（失败路径同样干净）
  mirrorRecording.value = false
  mirrorRecordPath.value = ''
  mirrorRecordMode.value = ''
  lastMsg.value = t('status.mirrorStarting')
  try {
    const r = await api.invoke('mirror:start', { serial, record, recordPath })
    if (!r || !r.ok) {
      mirrorState.value = 'error'
      mirrorError.value = (r && r.reason) || 'MIRROR_START_ERROR'
      toast(t('toast.mirrorError') + mirrorError.value)
      return r
    }
    mirrorSessionId.value = r.sessionId
    mirrorSerial.value = serial
    mirrorMode.value = r.mode
    mirrorState.value = 'running'
    mirrorTouchAvailable.value = !!r.touchAvailable
    if (r.touchError === 'SCRCPY_EXTERNAL_WINDOW') {
      // v1.5：scrcpy 独立窗口自己渲染画面与处理键鼠，投屏区内嵌视图无帧
      toast(t('toast.mirrorScrcpyWindow'))
    } else if (r.touchAvailable === false) toast(t('toast.mirrorTouchUnavailable'))
    if (r.bounds) Object.assign(mirrorBounds, r.bounds)
    if (r.display) Object.assign(mirrorDisplay, r.display)
    // scrcpy 内建录屏：启动成功即开录；API19 由 MirrorView 补起 screenrecord
    mirrorRecording.value = !!r.record
    mirrorRecordPath.value = r.recordPath || ''
    mirrorRecordMode.value = r.record ? 'SCRCPY' : ''
    lastMsg.value = t('status.mirrorRunning')
    return r
  } catch (e) {
    mirrorState.value = 'error'
    mirrorError.value = e && e.message ? e.message : 'MIRROR_START_ERROR'
    toast(t('toast.mirrorError') + mirrorError.value)
    return null
  }
}

async function stopMirror() {
  // 必须用会话自己的 serial：切设备后 selectedSerial 已变，用它 stop 会 NO_SESSION，
  // 旧会话（含 scrcpy 录屏进程）泄漏，MP4 无法 finalize。
  const serial = mirrorSerial.value || selectedSerial.value
  if (!serial || !mirrorSessionId.value) {
    mirrorState.value = 'idle'
    mirrorFrame.value = ''
    mirrorSerial.value = ''
    mirrorRecording.value = false
    mirrorRecordPath.value = ''
    mirrorRecordMode.value = ''
    return
  }
  let r = null
  try {
    r = await api.invoke('mirror:stop', { serial, sessionId: mirrorSessionId.value })
  } catch {}
  mirrorSessionId.value = 0
  mirrorSerial.value = ''
  mirrorState.value = 'idle'
  mirrorFrame.value = ''
  mirrorFrameCount.value = 0
  mirrorLastFrameBytes.value = 0
  mirrorPointerDown.value = false
  // 录屏收尾：与 API19 一样走统一结果弹窗（含路径 + 打开所在文件夹按钮）
  if (r && r.recordSaved) showResult(t('modal.record'), t('toast.mirrorRecordSaved') + r.recordPath, true, { path: r.recordPath })
  else if (r && r.recordFailed) showResult(t('modal.record'), t('toast.mirrorRecordFailed') + (r.recordPath || ''), false)
  mirrorRecording.value = false
  mirrorRecordPath.value = ''
  mirrorRecordMode.value = ''
  lastMsg.value = t('status.mirrorStopped')
  return r
}

// 鼠标事件 → minitouch 命令。坐标是渲染容器内 CSS 像素，由主进程按 ^ 头映射到触控上界。
async function sendTouch(action, x, y) {
  if (mirrorState.value !== 'running' || !mirrorSessionId.value) return
  try {
    await api.invoke('mirror:touch', {
      serial: selectedSerial.value, sessionId: mirrorSessionId.value, action, x, y
    })
  } catch {}
}

function onPointerDown(e) {
  if (e.button !== 0) return
  mirrorPointerDown.value = true
  sendTouch('down', e.offsetX, e.offsetY)
}
function onPointerMove(e) {
  if (!mirrorPointerDown.value) return
  sendTouch('move', e.offsetX, e.offsetY)
}
function onPointerUp() {
  if (!mirrorPointerDown.value) return
  mirrorPointerDown.value = false
  sendTouch('up', 0, 0)
}

// 文本注入：设备端 dex helper 设剪贴板 + KEYCODE_PASTE（免安装，API19/25/28 真机验证 set 成功）
async function injectMirrorText(text) {
  if (!text) return
  const r = await api.invoke('mirror:text', {
    serial: selectedSerial.value, sessionId: mirrorSessionId.value, text
  })
  if (!r || !r.ok) {
    toast(t('toast.mirrorTextUnsupported') + (r && r.reason ? ' [' + r.reason + ']' : ''))
    if (r && r.detail) console.warn('[mirror:text]', r.detail)
  } else toast(t('toast.mirrorTextOk'))
}

async function sendMirrorKey(keycode) {
  if (mirrorState.value !== 'running') return
  await api.invoke('mirror:key', {
    serial: selectedSerial.value, sessionId: mirrorSessionId.value, keycode
  })
}

// 组件卸载/设备切换只停帧推送引用，进程清理由主进程 stop 负责
onBeforeUnmount(() => { /* 订阅保留到应用关闭，避免切 tab 丢帧 */ })

export function useMirror() {
  return {
    startMirror, stopMirror,
    onPointerDown, onPointerMove, onPointerUp,
    injectMirrorText, sendMirrorKey
  }
}
