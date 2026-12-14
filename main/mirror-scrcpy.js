// v1.5 scrcpy 栈：API ≥21 走官方 scrcpy 二进制（独立原生窗口），免 root、零安装。
// API19 保留 minicap（scrcpy 官方最低 API21，覆盖不了 4.4）。
// 集成方式参考 Escrcpy（viarotel-org/escrcpy）：spawn 官方 scrcpy.exe，
// 投屏画面由 scrcpy 自己的 SDL 窗口渲染，ADB++ 不接管帧流/触摸/文本。
// scrcpy.exe 与 scrcpy-server 严格同版本，随包放 resources/scrcpy/。
import { spawn } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import { getResourcesDir } from './tools.js'

const SCRCPY_DIR = 'scrcpy'
const EXE = 'scrcpy.exe'
const SERVER = 'scrcpy-server'
const READY_RE = /(?:Renderer:|Texture:|\[server\]\s+INFO:\s+Device:)/i

function scrcpyPaths() {
  const dir = path.join(getResourcesDir(), SCRCPY_DIR)
  const exe = path.join(dir, EXE)
  const server = path.join(dir, SERVER)
  const missing = [exe, server].filter((p) => !fs.existsSync(p))
  if (missing.length) {
    const e = new Error('SCRCPY_RESOURCE_MISSING')
    e.paths = missing
    throw e
  }
  return { dir, exe, server }
}

// scrcpy 参数：--serial 设备、--window-title 窗口名、--no-audio 避免 API21-29 音频报错。
// server 路径用环境变量 SCRCPY_SERVER_PATH 传（scrcpy v5.1 无 --server 命令行选项）。
export function buildScrcpyArgs(serial, title, extra = '') {
  const args = [
    '--serial=' + serial,
    '--window-title=' + title,
    '--no-audio'
  ]
  if (extra && typeof extra === 'string') {
    // extra 是用户在 UI 填的附加参数，按空白切分（不含空格路径；路径型参数不支持，明确约束）
    const parts = extra.trim().split(/\s+/).filter(Boolean)
    for (const p of parts) args.push(p)
  }
  return args
}

// 启动 scrcpy。返回 { child, ready } —— ready 是 Promise，scrcpy 输出就绪标志或进程早退时 settle。
// 失败显式抛错，绝不假装成功（对齐 mirror-control 的 SET_OK/PASTE_OK 契约）。
export function startScrcpy(serial, title, extra = '') {
  const { dir, exe, server } = scrcpyPaths()
  const args = buildScrcpyArgs(serial, title, extra)
  let settled = false
  let stdout = ''
  let stderr = ''

  const child = spawn(exe, args, {
    cwd: dir,
    env: { ...process.env, SCRCPY_SERVER_PATH: server },
    windowsHide: false,             // scrcpy 需要显示自己的 SDL 窗口
    stdio: ['ignore', 'pipe', 'pipe']
  })
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')

  const ready = new Promise((resolve, reject) => {
    const settle = (fn, value) => {
      if (settled) return
      settled = true
      fn(value)
    }
    const onData = (chunk) => {
      const text = String(chunk || '')
      if (READY_RE.test(text)) {
        settle(resolve, { ok: true, pid: child.pid })
      }
    }
    child.stdout.on('data', (d) => { stdout += d; onData(d) })
    child.stderr.on('data', (d) => { stderr += d; onData(d) })
    child.once('error', (e) => settle(reject, e))
    child.once('close', (code) => {
      const detail = (stderr || stdout).trim().slice(0, 400)
      settle(reject, new Error('SCRCPY_EXITED:' + code + (detail ? ':' + detail : '')))
    })
    // 兜底：scrcpy 启动后有窗口但不一定打 ready 标志（不同版本日志差异），3 秒未报错即认为起来
    const timer = setTimeout(() => {
      if (!child.killed && child.exitCode === null) settle(resolve, { ok: true, pid: child.pid, byTimeout: true })
    }, 3000)
    child.once('close', () => clearTimeout(timer))
  })

  return { child, ready }
}

// 停止 scrcpy。Windows 用 taskkill /T 杀进程树，避免残留 server/子进程。
export async function stopScrcpy(child) {
  if (!child || child.exitCode !== null || child.killed) return { ok: true }
  const pid = child.pid
  if (!pid) return { ok: true }
  if (process.platform === 'win32') {
    await new Promise((resolve) => {
      const p = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      p.on('close', resolve)
      p.on('error', resolve)
    })
  } else {
    try { process.kill(pid, 'SIGTERM') } catch {}
  }
  child.killed = true
  return { ok: true }
}

export function scrcpyAvailable() {
  try { scrcpyPaths(); return true } catch { return false }
}
