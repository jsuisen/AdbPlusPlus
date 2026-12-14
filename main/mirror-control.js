// 远程控制：minitouch 文本协议（触摸）+ 剪贴板注入（文本）。
// 协议来源：openstf/minitouch README（v/^/$ 头 + d/m/u/c/r/w 命令，LF 结尾）。
// 触摸命令串行写入，同一 commit 内同一 contact 只允许一个 d/m/u。
import { connectLoopback, readExactly } from './mirror-session-io.js'
import { run, resolveTool } from './tools.js'

const ADB = 'adb.exe'
const CONNECT_TIMEOUT = 8000
const PRESSURE = 50   // 固定压力，取握手 ^ 上界内安全值

// 连 minitouch 并读握手头，直到拿到 `^` 行（bounds）与 `$` 行（pid）。
// 顺序：v 1 / ^ maxContacts maxX maxY maxPressure / $ pid
export async function openMinitouch(port) {
  const socket = await connectLoopback(port, CONNECT_TIMEOUT)
  let buf = ''
  let bounds = null
  let pid = 0
  const deadline = Date.now() + CONNECT_TIMEOUT
  while ((!bounds || !pid) && Date.now() < deadline) {
    const chunk = await readLine(socket, deadline - Date.now())
    if (chunk.startsWith('v ')) {
      const ver = Number(chunk.slice(2).trim())
      if (ver !== 1) { socket.destroy(); throw new Error('MIRROR_MINITOUCH_VERSION:' + ver) }
    } else if (chunk.startsWith('^ ')) {
      const p = chunk.slice(2).trim().split(/\s+/).map(Number)
      if (p.length >= 4 && p.every(Number.isFinite)) bounds = { maxContacts: p[0], maxX: p[1], maxY: p[2], maxPressure: p[3] }
    } else if (chunk.startsWith('$ ')) {
      pid = Number(chunk.slice(2).trim())
    }
  }
  if (!bounds || !pid) { socket.destroy(); throw new Error('MIRROR_MINITOUCH_HANDSHAKE') }
  return { socket, bounds, pid }
}

function readLine(socket, timeoutMs) {
  return new Promise((resolve, reject) => {
    let acc = ''
    const timer = setTimeout(() => finish(new Error('MIRROR_HANDSHAKE_TIMEOUT')), Math.max(1, timeoutMs))
    const onData = (d) => {
      acc += d.toString('utf8')
      const i = acc.indexOf('\n')
      if (i >= 0) {
        const line = acc.slice(0, i).replace(/\r$/, '')
        acc = acc.slice(i + 1)
        finish(null, line)
      }
    }
    const finish = (err, line) => {
      clearTimeout(timer)
      socket.off('data', onData)
      socket.off('error', onErr)
      if (err) reject(err); else resolve(line)
    }
    const onErr = (e) => finish(e)
    socket.on('data', onData)
    socket.once('error', onErr)
  })
}

// 把显示坐标钳制到 minitouch 的触控上界（^ 头）。越界可能冻结设备屏幕。
export function mapTouch(action, displayX, displayY, session) {
  const b = session.bounds
  if (!b) return null
  const w = session.displayW || 1
  const h = session.displayH || 1
  const x = clamp(Math.round((Number(displayX) / w) * b.maxX), 0, b.maxX)
  const y = clamp(Math.round((Number(displayY) / h) * b.maxY), 0, b.maxY)
  const p = clamp(PRESSURE, 0, b.maxPressure)
  switch (action) {
    case 'down': return 'd 0 ' + x + ' ' + y + ' ' + p + '\nc\n'
    case 'move': return 'm 0 ' + x + ' ' + y + ' ' + p + '\nc\n'
    case 'up': return 'u 0\nc\n'
    case 'reset': return 'r\n'
    default: return null
  }
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)) }

// 写命令到 minitouch socket。Node 的 socket.write 本身保序，这里不再加队列。
export function sendTouch(session, cmd) {
  if (!session.controlSocket || session.controlSocket.destroyed) return false
  if (!cmd) return false
  session.controlSocket.write(cmd, 'ascii')
  return true
}

// 文本注入：shell `service call clipboard` 写剪贴板 + KEYCODE_PASTE(279) 粘贴。
// 这是免安装前提下唯一的文本注入途径（API 11+ 有 IClipboard 的 setPrimaryClip binder 调用）。
// binder 事务码 2 / 参数布局 i32 1 i32 0 s16 <text> 来自公开资料，[未验证]：不同 ROM 的
// ClipboardService 实现可能不同，事务码或 parcel 布局漂移会导致写入失败或写空。
// 因此：失败必须显式返回 reason，禁止假装成功；真机 A5/A8 验证通过后才算可用。
const KEYCODE_PASTE = 279

export async function injectText(session, text) {
  if (typeof text !== 'string' || !text.length) return { injected: false, reason: 'EMPTY_TEXT' }
  // service call 的参数用独立 argv 传，不拼 shell 字符串；s16 支持 UTF-16（中文）
  const setClip = await run(ADB, [
    '-s', session.serial, 'shell', 'service', 'call', 'clipboard', '2',
    'i32', '1', 'i32', '0', 's16', text
  ], { timeoutMs: 4000 })
  if (setClip.code !== 0) return { injected: false, reason: 'CLIPBOARD_SET_FAILED' }

  // 读回校验：service call clipboard 1 的返回 parcel 里应含刚写入的 UTF-16 文本。
  // 读回失败不阻断粘贴尝试，但记录 VERIFY_FAILED 供排障。
  let verified = true
  try {
    const readBack = await run(ADB, ['-s', session.serial, 'shell', 'service', 'call', 'clipboard', '1'], { timeoutMs: 4000 })
    if (readBack.code !== 0 || !readBack.out || readBack.out.indexOf(text) < 0) verified = false
  } catch { verified = false }

  const pasted = await run(ADB, [
    '-s', session.serial, 'shell', 'input', 'keyevent', String(KEYCODE_PASTE)
  ], { timeoutMs: 4000 })
  if (pasted.code !== 0) return { injected: false, reason: 'PASTE_INJECT_FAILED' }
  return { injected: true, verified }
}

// 按键注入：复用 adb input keyevent（不依赖 minitouch 连接），keycode 必须是整数。
export async function injectKey(session, keycode) {
  const kc = Number(keycode)
  if (!Number.isInteger(kc) || kc < 0) return false
  const r = await run(ADB, ['-s', session.serial, 'shell', 'input', 'keyevent', String(kc)], { timeoutMs: 4000 })
  return r.code === 0
}
