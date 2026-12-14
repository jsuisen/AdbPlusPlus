// 投屏会话状态：单设备单会话，sessionId 单调递增防串台。
// 纯状态层，不碰 adb / socket / IPC；供 mirror-agent / mirror-video / mirror-control 共用。
// 端口模型：设备端 minicap / minitouch 监听 abstract socket；PC 侧 adb forward tcp:<port> localabstract:<name>，
// PC 作为 TCP 客户端连 127.0.0.1:<port>。不是设备端反向连入。
// socket 连接/精确读工具在 mirror-session-io.js，避免状态层与 IO 层互相导入。
import net from 'node:net'

// serial -> session 对象
const sessions = new Map()
let nextId = 1

export function createSession({ serial, api, abi, mode }) {
  // 单连接约束（minicap / minitouch 都只支持一个连接）：同 serial 已有存活会话则拒绝
  const existing = sessions.get(serial)
  if (existing && existing.state !== 'idle' && existing.state !== 'stopped') {
    return { ok: false, reason: 'ALREADY_RUNNING' }
  }
  const session = {
    sessionId: nextId++,
    serial,
    api,
    abi,
    mode,
    state: 'starting',          // starting | running | error | stopped
    error: '',
    remoteDir: '',
    portMinicap: 0,
    portMinitouch: 0,
    minicapPid: 0,
    minitouchPid: 0,
    videoSocket: null,          // net.Socket → 127.0.0.1:portMinicap（minicap 帧流）
    controlSocket: null,        // net.Socket → 127.0.0.1:portMinitouch（minitouch 命令）
    frameSeq: 0,
    bounds: null,               // minitouch `^` 头：{ maxContacts, maxX, maxY, maxPressure }
    displayW: 0,
    displayH: 0,
    disposed: false             // stop 幂等闸门
  }
  sessions.set(serial, session)
  return { ok: true, session }
}

export function getSession(serial) {
  return sessions.get(serial) || null
}

export function requireSession(serial, sessionId) {
  const s = sessions.get(serial)
  if (!s) return { ok: false, reason: 'NO_SESSION' }
  if (sessionId && s.sessionId !== Number(sessionId)) return { ok: false, reason: 'STALE_SESSION' }
  if (s.state !== 'running' && s.state !== 'starting') return { ok: false, reason: 'SESSION_NOT_RUNNING' }
  return { ok: true, session: s }
}

export function listSessions() {
  return [...sessions.values()].map((s) => ({
    serial: s.serial,
    sessionId: s.sessionId,
    state: s.state,
    mode: s.mode,
    error: s.error
  }))
}

// 仅清引用，不在这里关 socket / 杀进程（由 mirror.js 的 stopSession 统一编排）
export function dropSession(serial, sessionId) {
  const s = sessions.get(serial)
  if (!s) return
  if (sessionId && s.sessionId !== Number(sessionId)) return
  s.state = 'stopped'
  sessions.delete(serial)
}

// 退出兜底：拿到所有仍存活会话，供 before-quit 同步收尾
export function allLiveSessions() {
  return [...sessions.values()].filter((s) => s.state === 'starting' || s.state === 'running')
}

// ============================================================
// 端口工具：adb forward tcp:<port> localabstract:<name> 占用本机 port，
// PC 作为客户端连过去。先用 0 端口探测拿一个空闲号再立即释放，交给 adb 占用。
// 探测与 adb 占用间存在极小竞态；冲突时 forward 会失败并明确报错，不静默。
// ============================================================
export function pickFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port
      probe.close(() => resolve(port))
    })
  })
}
