// 视频流：minicap socket 二进制协议解析（全局头 24B + 帧头 4B 小端 + JPEG）。
// 事实来源：openstf/minicap README 协议表，禁止凭记忆改字段。
// 帧只在内存转 data URL 推给渲染层，不落盘。
import { connectLoopback, readExactly } from './mirror-session-io.js'

const GLOBAL_HEADER_BYTES = 24
const FRAME_LEN_BYTES = 4
const CONNECT_TIMEOUT = 8000

// 连 minicap 并读全局头。返回 { socket, header }；header 只出现一次。
export async function openMinicapStream(port) {
  const socket = await connectLoopback(port, CONNECT_TIMEOUT)
  const head = await readExactly(socket, GLOBAL_HEADER_BYTES)
  if (head[0] !== 1) {
    socket.destroy()
    throw new Error('MIRROR_PROTOCOL_VERSION:' + head[0])
  }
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
  return { socket, header }
}

// 逐帧读取：把帧回调交给调用方。返回 stop() 用于停止循环。
// 大端/小端：帧长度是 uint32 低字节序（minicap README 明示）。
export function startFrameLoop(socket, session, onFrame, onError) {
  let stopped = false
  const pump = async () => {
    while (!stopped) {
      try {
        const lenBuf = await readExactly(socket, FRAME_LEN_BYTES)
        const n = lenBuf.readUInt32LE(0)
        // 防御：单帧超过 8MB 视为协议错乱，避免恶意/损坏数据吃满内存
        if (n <= 0 || n > 8 * 1024 * 1024) throw new Error('MIRROR_BAD_FRAME_SIZE:' + n)
        const jpeg = await readExactly(socket, n)
        if (stopped) break
        const seq = ++session.frameSeq
        const dataUrl = 'data:image/jpeg;base64,' + jpeg.toString('base64')
        onFrame({ sessionId: session.sessionId, serial: session.serial, seq, dataUrl })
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
