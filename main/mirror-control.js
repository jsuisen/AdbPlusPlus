// 远程控制：minitouch 文本协议（触摸）+ 剪贴板注入（文本）。
// 协议来源：openstf/minitouch README（v/^/$ 头 + d/m/u/c/r/w 命令，LF 结尾）。
// 触摸命令串行写入，同一 commit 内同一 contact 只允许一个 d/m/u。
import path from 'node:path'
import { connectLoopbackRetry, createReader } from './mirror-session-io.js'
import { run, getResourcesDir } from './tools.js'

const ADB = 'adb.exe'
const PRESSURE = 50   // 固定压力，取握手 ^ 上界内安全值
const TEXT_DIR = '/data/local/tmp/adbpp_text'   // 设备端文本 helper 目录
const CLIP_DEX_REL = path.join('text', 'ClipSetter.dex')
const PASTE_DEX_REL = path.join('text', 'PasteInjector.dex')

// 连 minitouch 并读握手头，直到拿到 `^` 行（bounds）与 `$` 行（pid）。
// 顺序：v 1 / ^ maxContacts maxX maxY maxPressure / $ pid
// 三行常在同一 TCP 包到达，必须用持久 reader，否则丢字节。
// 重试：adb forward 先 accept 再由设备端 minitouch 决定是否监听；进程启动慢时首连会 EOF。
export async function openMinitouch(port, { attempts = 6, retryDelayMs = 400 } = {}) {
  let lastErr = null
  for (let attempt = 0; attempt < attempts; attempt++) {
    let socket = null
    try {
      socket = await connectLoopbackRetry(port, { attempts: 3, intervalMs: 200, timeoutMs: 2000 })
      const reader = createReader(socket)
      let bounds = null
      let pid = 0
      for (let i = 0; i < 10 && (!bounds || !pid); i++) {
        const chunk = await reader.readLine()
        if (chunk.startsWith('v ')) {
          const ver = Number(chunk.slice(2).trim())
          if (ver !== 1) throw new Error('MIRROR_MINITOUCH_VERSION:' + ver)
        } else if (chunk.startsWith('^ ')) {
          const p = chunk.slice(2).trim().split(/\s+/).map(Number)
          if (p.length >= 4 && p.every(Number.isFinite)) bounds = { maxContacts: p[0], maxX: p[1], maxY: p[2], maxPressure: p[3] }
        } else if (chunk.startsWith('$ ')) {
          pid = Number(chunk.slice(2).trim())
        }
      }
      if (!bounds || !pid) throw new Error('MIRROR_MINITOUCH_HANDSHAKE')
      return { socket, reader, bounds, pid }
    } catch (e) {
      lastErr = e
      try { socket?.destroy() } catch {}
      if (attempt < attempts - 1) await new Promise((r) => setTimeout(r, retryDelayMs))
    }
  }
  throw lastErr || new Error('MIRROR_MINITOUCH_RETRY_EXHAUSTED')
}

// 把显示坐标钳制到 minitouch 的触控上界（^ 头）。越界可能冻结设备屏幕。
export function mapTouch(action, displayX, displayY, session) {
  const b = session.bounds
  if (!b) return null
  const w = session.displayW || 1
  const h = session.displayH || 1
  const x = clamp(Math.round((Number(displayX) / w) * b.maxX), 0, b.maxX)
  const y = clamp(Math.round((Number(displayY) / h) * b.maxY), 0, b.maxY)
  // 部分 Type B 触摸设备上界 maxPressure=0（4.4 机顶盒实测 ^ 5 1280 720 0）。
  // 此时钳制会得到压力 0，可能被设备判为无效触点。上界<=0 时不钳制，用协议安全默认值 50。
  const p = b.maxPressure > 0 ? clamp(PRESSURE, 0, b.maxPressure) : PRESSURE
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

// 文本注入：设备端 dex helper 设剪贴板（ClipboardManager.setPrimaryClip）+ KEYCODE_PASTE(279) 粘贴。
// 为什么不用 `service call clipboard` 手工构造 parcel：4.4 的 setPrimaryClip(ClipData, pkg)
// 第一个参数是 Parcelable，集市面教程的 `i32 1 i32 0 s16 text` 布局实测返回 "Unknown package"，
// 事务码 2 其实是 getPrimaryClip（返回 "Calling uid 0 does not own package"）。手工构造不可靠。
// 改用 app_process 跑内置 dex（resources/text/ClipSetter.dex），走真实 Android API，免安装 APK。
// 三台真机（API19/25/28）已验证 set 成功；PASTE 输入到目标输入框属 adb input 标准行为。
const textHelperReady = new Set()   // 已推送 helper 的 serial 集合

async function ensureTextHelper(serial) {
  if (textHelperReady.has(serial)) return
  const base = getResourcesDir()
  const r1 = await run(ADB, ['-s', serial, 'shell', 'mkdir', '-p', TEXT_DIR], { timeoutMs: 5000 })
  if (r1.code !== 0) throw new Error('TEXT_HELPER_MKDIR_FAILED')
  for (const [rel, name] of [[CLIP_DEX_REL, 'ClipSetter.dex'], [PASTE_DEX_REL, 'PasteInjector.dex']]) {
    const r = await run(ADB, ['-s', serial, 'push', path.join(base, rel), TEXT_DIR + '/' + name], { timeoutMs: 10000 })
    if (r.code !== 0) throw new Error('TEXT_HELPER_PUSH_FAILED:' + name)
  }
  textHelperReady.add(serial)
}

export async function injectText(session, text) {
  if (typeof text !== 'string' || !text.length) return { injected: false, reason: 'EMPTY_TEXT' }
  try {
    await ensureTextHelper(session.serial)
  } catch (e) {
    return { injected: false, reason: e.message }
  }
  // CLASSPATH 用单个 argv 传；文本作为单独 argv，app_process 原样交给 Java main(String[])。
  // 中文走 UTF-8 argv，Dalvik 按平台默认编码解码（三台真机验证通过）。
  const setClip = await run(ADB, [
    '-s', session.serial, 'shell',
    'CLASSPATH=' + TEXT_DIR + '/ClipSetter.dex', 'app_process', '/system/bin',
    'ClipSetter', text
  ], { timeoutMs: 8000 })
  if (setClip.code !== 0) return { injected: false, reason: 'CLIPBOARD_SET_FAILED' }
  if (!/SET_OK/.test(setClip.out + setClip.err)) {
    return { injected: false, reason: 'CLIPBOARD_SET_REJECTED', detail: (setClip.err || '').trim().slice(0, 200) }
  }
  // 4.4 上 `input keyevent 279`(KEYCODE_PASTE) 是硬件键事件，EditText 不响应（真机实测 text 不变）。
  // 改用 PasteInjector dex 注入 KEYCODE_V + META_CTRL_ON，走标准 Ctrl+V 粘贴路径（真机实测中文进框）。
  const pasted = await run(ADB, [
    '-s', session.serial, 'shell',
    'CLASSPATH=' + TEXT_DIR + '/PasteInjector.dex', 'app_process', '/system/bin',
    'PasteInjector'
  ], { timeoutMs: 8000 })
  if (pasted.code !== 0) return { injected: false, reason: 'PASTE_INJECT_FAILED' }
  if (!/PASTE_OK/.test(pasted.out + pasted.err)) {
    return { injected: false, reason: 'PASTE_INJECT_REJECTED', detail: (pasted.err || '').trim().slice(0, 200) }
  }
  return { injected: true }
}

// 会话结束时移除 helper 就绪标记，下次会话重新推送（设备可能被重置/清数据）
export function resetTextHelper(serial) {
  if (serial) textHelperReady.delete(serial)
  else textHelperReady.clear()
}

// 按键注入：复用 adb input keyevent（不依赖 minitouch 连接），keycode 必须是整数。
export async function injectKey(session, keycode) {
  const kc = Number(keycode)
  if (!Number.isInteger(kc) || kc < 0) return false
  const r = await run(ADB, ['-s', session.serial, 'shell', 'input', 'keyevent', String(kc)], { timeoutMs: 4000 })
  return r.code === 0
}
