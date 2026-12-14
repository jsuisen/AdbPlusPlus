// 投屏共享 socket IO：连接 + 持久缓冲读取。
// 关键：TCP 是流，一次 data 可能跨多个协议单元（帧头/帧体/握手行）。
// 必须用 socket 级持久缓冲，读函数只从缓冲消费；旧版每次 on/off 临时监听会丢弃超出 n 的字节，导致帧流错乱。
import net from 'node:net'

export function connectLoopback(port, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port })
    let settled = false
    const finish = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v) } }
    const timer = setTimeout(() => {
      try { sock.destroy() } catch {}
      finish(reject, new Error('MIRROR_CONNECT_TIMEOUT'))
    }, timeoutMs)
    sock.once('connect', () => finish(resolve, sock))
    sock.once('error', (e) => {
      try { sock.destroy() } catch {}
      finish(reject, e)
    })
  })
}

// 连接重试：spawn 设备端进程后到监听 socket 有启动延迟，立即连一次常 ECONNREFUSED。
// 每次失败销毁 socket 重建，间隔递增；超时仍未连上则明确报错。
export async function connectLoopbackRetry(port, { attempts = 10, intervalMs = 300, timeoutMs = 3000 } = {}) {
  let lastErr = null
  for (let i = 0; i < attempts; i++) {
    try {
      return await connectLoopback(port, timeoutMs)
    } catch (e) {
      lastErr = e
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, intervalMs))
    }
  }
  throw lastErr || new Error('MIRROR_CONNECT_RETRY_EXHAUSTED')
}

// 创建 socket 读取器。内部缓冲跨调用保留，data 监听只注册一次。
export function createReader(socket) {
  let buf = Buffer.alloc(0)
  let ended = false
  let fatal = null
  socket.on('data', (d) => { buf = Buffer.concat([buf, d]) })
  socket.on('end', () => { ended = true })
  socket.on('error', (e) => { fatal = e })

  const fail = () => {
    if (fatal) return new Error('MIRROR_SOCKET_ERROR:' + (fatal.code || fatal.message))
    if (ended) return new Error('MIRROR_SOCKET_EOF')
    return null
  }

  return {
    // 精确取 n 字节；不足则等下一次 data。0 长度直接返回空 buffer。
    async readExactly(n) {
      if (!Number.isInteger(n) || n < 0) throw new Error('MIRROR_BAD_READ_LEN:' + n)
      while (buf.length < n) {
        const err = fail()
        if (err) throw err
        await new Promise((r) => setTimeout(r, 5))
      }
      const out = buf.subarray(0, n)
      buf = buf.subarray(n)
      return Buffer.from(out)
    },
    // 取一行（LF 结尾，去掉尾部 CR）。等到 \n 出现或流结束。
    async readLine() {
      while (true) {
        const i = buf.indexOf(0x0a)
        if (i >= 0) {
          const line = buf.subarray(0, i).toString('utf8').replace(/\r$/, '')
          buf = buf.subarray(i + 1)
          return line
        }
        const err = fail()
        if (err) throw err
        await new Promise((r) => setTimeout(r, 5))
      }
    },
    get buffered() { return buf.length }
  }
}

// 兼容旧调用：给临时 socket 读一次精确 n 字节（内部仍建 reader，但 reader 注册持久监听，
// 调用结束后 socket 通常随即销毁；视频流必须改用 createReader 全程复用）。
export async function readExactly(socket, n) {
  return createReader(socket).readExactly(n)
}
