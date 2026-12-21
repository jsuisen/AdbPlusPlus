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
// recordPath：scrcpy 5.1 的 `--record=file.mp4` 只能启动时指定（无运行中开关），因此必须在
// startScrcpy 时传入；路径含空格无需引号 —— spawn 参数数组原生按单个 argv 传递。
export function buildScrcpyArgs(serial, title, extra = '', recordPath = '') {
  const args = [
    '--serial=' + serial,
    '--window-title=' + title,
    '--no-audio'
  ]
  if (recordPath) args.push('--record=' + recordPath)
  if (extra && typeof extra === 'string') {
    // extra 是用户在 UI 填的附加参数，按空白切分（不含空格路径；路径型参数不支持，明确约束）
    const parts = extra.trim().split(/\s+/).filter(Boolean)
    for (const p of parts) args.push(p)
  }
  return args
}

// 启动 scrcpy。返回 { child, ready } —— ready 是 Promise，scrcpy 输出就绪标志或进程早退时 settle。
// 失败显式抛错，绝不假装成功（对齐 mirror-control 的 SET_OK/PASTE_OK 契约）。
export function startScrcpy(serial, title, extra = '', recordPath = '') {
  const { dir, exe, server } = scrcpyPaths()
  const args = buildScrcpyArgs(serial, title, extra, recordPath)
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

// Windows taskkill 封装：force=false 发 WM_CLOSE（scrcpy 可正常收尾录屏），force=true /T /F 强杀进程树。
function taskkillWindows(pid, force) {
  const args = force ? ['/PID', String(pid), '/T', '/F'] : ['/PID', String(pid)]
  return new Promise((resolve) => {
    const p = spawn('taskkill', args, { windowsHide: true, stdio: 'ignore' })
    p.on('close', resolve)
    p.on('error', resolve)
  })
}

// 停止 scrcpy。graceful=true（录屏模式）先走 WM_CLOSE，让 scrcpy 自身关闭 recorder 并写 MP4 moov；
// 2 秒内未退出再 /T /F 强杀。before-quit 有 3 秒兜底，故优雅等待上限只能是 2 秒，不能设 4 秒。
// 非 Windows 走 SIGTERM（scrcpy 同样会正常处理）。
export async function stopScrcpy(child, { graceful = false } = {}) {
  if (!child) return { ok: true, graceful: false, alreadyExited: true }
  if (child.exitCode !== null || child.killed) {
    // 用户手动关闭 scrcpy 窗口也会走到这里：exitCode=0 表示正常退出，录屏已 finalize
    return { ok: true, graceful: child.exitCode === 0, alreadyExited: true }
  }
  const pid = child.pid
  if (!pid) return { ok: true, graceful: false }
  if (process.platform === 'win32') {
    if (graceful) {
      await taskkillWindows(pid, false)
      const deadline = Date.now() + 2000
      while (child.exitCode === null && !child.killed && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100))
      }
      if (child.exitCode !== null || child.killed) {
        child.killed = true
        return { ok: true, graceful: true }
      }
    }
    await taskkillWindows(pid, true)
  } else {
    try { process.kill(pid, 'SIGTERM') } catch {}
  }
  child.killed = true
  return { ok: true, graceful: false }
}

export function scrcpyAvailable() {
  try { scrcpyPaths(); return true } catch { return false }
}
