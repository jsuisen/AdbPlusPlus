// 投屏共享 socket IO：连接与精确读。从 mirror-session.js 拆出，避免 video/control 反向依赖状态层。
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

// 精确读 n 字节。TCP 是流，data 可能任意切分，必须用内部缓冲累积到 n 才 resolve。
export function readExactly(socket, n) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let got = 0
    const onData = (d) => {
      const need = n - got
      if (d.length > need) {
        chunks.push(d.subarray(0, need))
        got = n
      } else {
        chunks.push(d)
        got += d.length
      }
      if (got >= n) finish(null, Buffer.concat(chunks, n))
    }
    const onEnd = () => finish(new Error('MIRROR_SOCKET_EOF'))
    const onErr = (e) => finish(e)
    const finish = (err, buf) => {
      socket.off('data', onData)
      socket.off('end', onEnd)
      socket.off('error', onErr)
      if (err) reject(err)
      else resolve(buf)
    }
    socket.on('data', onData)
    socket.once('end', onEnd)
    socket.once('error', onErr)
  })
}
