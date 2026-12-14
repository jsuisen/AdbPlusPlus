// 视频流：minicap socket 二进制协议解析（全局头 24B + 帧头 4B 小端 + JPEG）。
// 事实来源：minicap README 协议表，禁止凭记忆改字段。
// 帧只在内存转 data URL 推给渲染层，不落盘。
// 关键：整个 socket 生命周期共用一个 reader，跨协议单元保留缓冲，绝不丢字节。
import { connectLoopbackRetry, createReader } from './mirror-session-io.js'

const GLOBAL_HEADER_BYTES = 24
const FRAME_LEN_BYTES = 4
const MAX_FRAME_BYTES = 8 * 1024 * 1024

// 连 minicap 并读全局头。返回 { socket, reader, header }；header 只出现一次。
// 重试必要性：adb forward 的 TCP 握手由 adb 层完成，设备端 minicap 未 listen 时连接也会被 accept，
// 随后立刻 EOF。因此「读到头之前 EOF」必须当作启动竞态重试，不能只靠 connect 失败重试。
export async function openMinicapStream(port, { attempts = 8, retryDelayMs = 400 } = {}) {
  let lastErr = null
  for (let i = 0; i < attempts; i++) {
    let socket = null
    try {
      socket = await connectLoopbackRetry(port, { attempts: 3, intervalMs: 200, timeoutMs: 2000 })
      const reader = createReader(socket)
      const head = await reader.readExactly(GLOBAL_HEADER_BYTES)
      if (head[0] !== 1) throw new Error('MIRROR_PROTOCOL_VERSION:' + head[0])
      return finishHeader(socket, reader, head)
    } catch (e) {
      lastErr = e
      try { socket?.destroy() } catch {}
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, retryDelayMs))
    }
  }
  throw lastErr || new Error('MIRROR_MINICAP_HANDSHAKE_RETRY_EXHAUSTED')
}

function finishHeader(socket, reader, head) {
  const header = {
    version: head[0],
    headerSize: head[1],
    pid: head.readUInt32LE(2),
    realW: head.readUInt32LE(6),
    realH: head.readUInt32LE(10),
    virtualW: head.readUInt32LE(14),
    virtualH: head.readUInt32LE(18),
    orientation: head[22],
    quirks: head[23]
  }
  return { socket, reader, header }
}

// 逐帧读取：onFrame 收到 {sessionId, serial, seq, dataUrl}；onError 收到异常。
// 帧长度 uint32 低字节序（minicap README 明示）。超大帧视为协议错乱，防内存打满。
export function startFrameLoop(socket, reader, session, onFrame, onError) {
  let stopped = false
  const pump = async () => {
    while (!stopped) {
      try {
        const lenBuf = await reader.readExactly(FRAME_LEN_BYTES)
        const n = lenBuf.readUInt32LE(0)
        if (n <= 0 || n > MAX_FRAME_BYTES) throw new Error('MIRROR_BAD_FRAME_SIZE:' + n)
        const jpeg = await reader.readExactly(n)
        if (stopped) return
        onFrame({
          sessionId: session.sessionId,
          serial: session.serial,
          seq: ++session.frameSeq,
          dataUrl: 'data:image/jpeg;base64,' + jpeg.toString('base64')
        })
      } catch (e) {
        if (stopped) return
        onError(e)
        return
      }
    }
  }
  pump()
  return () => { stopped = true }
}
