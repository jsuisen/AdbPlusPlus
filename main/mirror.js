// 投屏 IPC 编排层：会话生命周期、事件推送、退出清理。
// 所有 adb / socket 细节下沉到 mirror-agent / mirror-video / mirror-control。
import { ipcMain } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import {
  MIRROR_START, MIRROR_STOP, MIRROR_STATUS, MIRROR_TOUCH, MIRROR_TEXT, MIRROR_KEY, MIRROR_FRAME, MIRROR_STATUS_CHANGED
} from '../shared/ipc-channels.js'
import {
  createSession, getSession, requireSession, listSessions, dropSession,
  allLiveSessions, pickFreePort
} from './mirror-session.js'
import {
  probeDevice, deployAgent, launchMinicap, launchMinitouch,
  addForward, removeForward, cleanupAgent
} from './mirror-agent.js'
import { openMinicapStream, startFrameLoop } from './mirror-video.js'
import { openMinitouch, mapTouch, sendTouch, injectText, injectKey, resetTextHelper } from './mirror-control.js'
import { startScrcpy, stopScrcpy, scrcpyAvailable } from './mirror-scrcpy.js'

let winRef = null

function pushFrame(payload) {
  if (winRef && !winRef.isDestroyed()) winRef.webContents.send(MIRROR_FRAME, payload)
}

function pushStatus(serial) {
  if (!winRef || winRef.isDestroyed()) return
  const s = getSession(serial)
  winRef.webContents.send(MIRROR_STATUS_CHANGED, s ? {
    serial: s.serial, sessionId: s.sessionId, state: s.state,
    mode: s.mode, error: s.error, touchAvailable: !!s.touchAvailable
  } : { serial, state: 'idle' })
}

// 停止会话：先断 socket（触发帧循环退出）→ remove forward → 设备端清理 → 清引用。
// 幂等：disposed 闸门保证 before-quit 与 UI stop 同时触发只执行一次。
export async function stopSession(serial, sessionId) {
  const s = getSession(serial)
  if (!s || (sessionId && s.sessionId !== Number(sessionId))) return { ok: false, reason: 'NO_SESSION' }
  if (s.disposed) return { ok: true }
  s.disposed = true
  s.state = 'stopped'

  // v1.5 scrcpy 会话：无 socket/forward/设备 agent，只需收进程。
  // 录屏模式必须优雅停止（WM_CLOSE）—— 强杀会让 MP4 缺 moov 尾部，文件打不开。
  if (s.mode === 'SCRCPY') {
    const hadRecord = !!s.recordPath
    const stopped = await stopScrcpy(s.scrcpyChild, { graceful: hadRecord })
    dropSession(serial, s.sessionId)
    pushStatus(serial)
    return {
      ok: true,
      recordSaved: hadRecord && !!stopped.graceful,
      recordPath: hadRecord ? s.recordPath : '',
      recordFailed: hadRecord && !stopped.graceful
    }
  }

  try { if (s.stopFrameLoop) s.stopFrameLoop() } catch {}
  for (const sock of [s.videoSocket, s.controlSocket]) {
    if (sock) { try { sock.destroy() } catch {} }
  }
  await removeForward(serial, s.portMinicap)
  await removeForward(serial, s.portMinitouch)
  await cleanupAgent(s)
  resetTextHelper(serial)
  dropSession(serial, s.sessionId)
  pushStatus(serial)
  return { ok: true }
}

// v1.5：API ≥21 走 scrcpy 独立窗口。复用 session 表，让 stopSession / before-quit 统一清理。
async function startScrcpySession(serial, info, opts = {}) {
  if (!scrcpyAvailable()) return { ok: false, reason: 'SCRCPY_RESOURCE_MISSING' }
  const created = createSession({ serial, api: info.api, abi: info.abi, mode: 'SCRCPY' })
  if (!created.ok) return created
  const s = created.session
  s.displayW = info.displayW
  s.displayH = info.displayH
  // 录屏路径由渲染层在启动前生成（cfg.outDir + 时间戳）；scrcpy --record 必须启动时指定。
  const recordPath = opts.record ? (opts.recordPath || '') : ''
  s.recordPath = recordPath
  // 输出目录不存在时 scrcpy 会直接退出，启动前先建好（失败也交给后续 ready 报错，不静默）
  if (recordPath) { try { fs.mkdirSync(path.dirname(recordPath), { recursive: true }) } catch {} }
  try {
    const title = 'ADB++ ' + serial
    const launched = startScrcpy(serial, title, '', recordPath)
    s.scrcpyChild = launched.child
    const ready = await launched.ready
    if (!ready.ok) throw new Error('SCRCPY_NOT_READY')
    s.scrcpyPid = ready.pid
    s.state = 'running'
    s.error = ''
    s.touchAvailable = false
    s.bounds = null
    pushStatus(serial)
    return {
      ok: true, sessionId: s.sessionId, mode: s.mode,
      bounds: null, touchAvailable: false, touchError: 'SCRCPY_EXTERNAL_WINDOW',
      display: { w: info.displayW, h: info.displayH },
      record: !!recordPath,
      recordPath
    }
  } catch (e) {
    s.state = 'error'
    s.error = e && e.message ? e.message : 'SCRCPY_START_ERROR'
    await stopSession(serial, s.sessionId).catch(() => {})
    pushStatus(serial)
    return { ok: false, reason: s.error }
  }
}

// 启动会话：探测 → API 分流 →（minicap 栈 | scrcpy 独立窗口栈）。
// API ≥21 走 scrcpy：官方二进制窗口自己渲染画面并处理键鼠，ADB++ 不接管帧/触摸/文本；
//           录屏走 scrcpy 内建 --record（与投屏同一帧流），由 opts.record/recordPath 控制。
// API19 走 minicap（scrcpy 官方最低 API21）；录屏由渲染层补起 screenrecord（本函数忽略 record）。
// 任一步失败都走 stopSession 回收，不留半开进程/端口。
export async function startSession(serial, opts = {}) {
  if (!serial) return { ok: false, reason: 'NO_SERIAL' }
  let info
  try {
    info = await probeDevice(serial)
  } catch (e) {
    return { ok: false, reason: e.message }
  }

  if (info.needsScrcpy) return startScrcpySession(serial, info, opts)

  const created = createSession({
    serial, api: info.api, abi: info.abi, mode: 'MINICAP_MINITOUCH'
  })
  if (!created.ok) return created
  const s = created.session
  s.displayW = info.displayW
  s.displayH = info.displayH

  try {
    await deployAgent(s)
    s.portMinicap = await pickFreePort()
    s.portMinitouch = await pickFreePort()
    await addForward(serial, s.portMinicap, 'minicap')
    await addForward(serial, s.portMinitouch, 'minitouch')

    s.minicapChild = launchMinicap(s, info.orientation)

    const video = await openMinicapStream(s.portMinicap)
    s.videoSocket = video.socket
    s.minicapPid = video.header.pid

    // minitouch 是可选组件：机顶盒常只有蓝牙遥控器（KEY 事件）而无触摸屏（ABS_MT_*），
    // 此时 minitouch 报 "Unable to find a suitable touch device" 退出。不能让它阻断画面会话；
    // 按键注入走 adb input keyevent，不依赖 minitouch。
    try {
      s.minitouchChild = launchMinitouch(s)
      const ctl = await openMinitouch(s.portMinitouch)
      s.controlSocket = ctl.socket
      s.bounds = ctl.bounds
      s.minitouchPid = ctl.pid
      s.touchAvailable = true
    } catch (e) {
      s.touchAvailable = false
      s.touchError = e && e.message ? e.message : 'MINITOUCH_UNAVAILABLE'
      await removeForward(serial, s.portMinitouch).catch(() => {})
      s.portMinitouch = 0
    }

    s.stopFrameLoop = startFrameLoop(s.videoSocket, video.reader, s, pushFrame, (e) => {
      // 帧流出错（设备端进程死/EOF/协议错乱）必须走完整清理并 dropSession。
      // 旧实现只把 state 设 error 就留在 sessions Map 里，createSession 判定非 idle/stopped
      // → 下次启动报 ALREADY_RUNNING，而设备进程早已没了，会话表永久泄漏。
      s.state = 'error'
      s.error = e && e.message ? e.message : 'MIRROR_FRAME_ERROR'
      stopSession(serial, s.sessionId).catch(() => {})
    })
    s.state = 'running'
    s.error = ''
    pushStatus(serial)
    return {
      ok: true,
      sessionId: s.sessionId,
      mode: s.mode,
      bounds: s.bounds,
      touchAvailable: !!s.touchAvailable,
      touchError: s.touchError || '',
      display: { w: s.displayW, h: s.displayH }
    }
  } catch (e) {
    s.state = 'error'
    s.error = e && e.message ? e.message : 'MIRROR_START_ERROR'
    await stopSession(serial, s.sessionId).catch(() => {})
    // 保留一条错误状态给 UI；会话已移除
    pushStatus(serial)
    return { ok: false, reason: s.error, paths: e && e.paths }
  }
}

export function registerMirrorIpc(win) {
  winRef = win

  ipcMain.handle(MIRROR_START, async (_e, { serial, record, recordPath }) => startSession(serial, { record, recordPath }))
  ipcMain.handle(MIRROR_STOP, async (_e, { serial, sessionId }) => stopSession(serial, sessionId))
  ipcMain.handle(MIRROR_STATUS, async (_e, { serial }) => {
    if (serial) {
      const s = getSession(serial)
      return s ? { serial, sessionId: s.sessionId, state: s.state, mode: s.mode, error: s.error, touchAvailable: !!s.touchAvailable } : { serial, state: 'idle' }
    }
    return listSessions()
  })
  ipcMain.handle(MIRROR_TOUCH, async (_e, { serial, sessionId, action, x, y }) => {
    const r = requireSession(serial, sessionId)
    if (!r.ok) return { ok: false, reason: r.reason }
    if (!r.session.touchAvailable) return { ok: false, reason: 'TOUCH_UNAVAILABLE' }
    const cmd = mapTouch(action, x, y, r.session)
    if (!cmd) return { ok: false, reason: 'BAD_TOUCH' }
    return { ok: sendTouch(r.session, cmd) }
  })
  ipcMain.handle(MIRROR_TEXT, async (_e, { serial, sessionId, text }) => {
    const r = requireSession(serial, sessionId)
    if (!r.ok) return { ok: false, reason: r.reason }
    // injectText 返回 {injected:true|false, reason?}，与本通道其余 IPC 的 {ok} 契约不同。
    // 统一映射成 ok，否则成功结果 {injected:true} 在渲染层 r.ok 为 undefined → 误报"注入失败"。
    const injected = await injectText(r.session, text)
    return {
      ok: !!injected.injected,
      reason: injected.reason || '',
      detail: injected.detail || ''
    }
  })
  ipcMain.handle(MIRROR_KEY, async (_e, { serial, sessionId, keycode }) => {
    const r = requireSession(serial, sessionId)
    if (!r.ok) return { ok: false, reason: r.reason }
    return { ok: await injectKey(r.session, keycode) }
  })
}

// before-quit 同步收尾：所有存活会话强制 stop，3 秒兜底由调用方控制。
export function stopAllMirrorSessions() {
  return Promise.all(allLiveSessions().map((s) => stopSession(s.serial, s.sessionId).catch(() => {})))
}
