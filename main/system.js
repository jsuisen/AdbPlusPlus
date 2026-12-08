// 本机命令通道：本机程序执行 + 独立终端窗口启动。
// 硬约束：system:run 一律参数数组 spawn，不拼 shell 字符串、不借 cmd.exe 转发。
// 例外是「启动终端本身」：Windows 上 detached + stdio ignore 只给 DETACHED_PROCESS，
// cmd/powershell 拿不到控制台会秒退，所以必须经 cmd /c start 显式申请新控制台。
// 路径由 /D 指定；Windows 路径不允许含双引号，statSync 已挡住非法字符。
import { ipcMain } from 'electron'
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { SYSTEM_RUN, SYSTEM_OPEN_TERMINAL } from '../shared/ipc-channels.js'
import { mt } from './i18n.js'

const SHELLS = ['cmd', 'powershell', 'bash']
const MAX_ARGS = 64
const MAX_ARG_LEN = 4096

function normalizeArgs(args) {
  if (!Array.isArray(args) || args.length === 0) throw new Error(mt('err.localCmdEmpty'))
  if (args.length > MAX_ARGS) throw new Error(mt('err.localCmdTooMany'))
  const list = []
  for (const a of args) {
    if (typeof a !== 'string' || !a) throw new Error(mt('err.localCmdArg'))
    if (a.length > MAX_ARG_LEN) throw new Error(mt('err.localCmdLong'))
    list.push(a)
  }
  return list
}

function normalizeOpenTerminal(payload) {
  const p = payload && typeof payload === 'object' ? payload : {}
  if (!SHELLS.includes(p.shell)) throw new Error(mt('err.terminalShell'))
  if (typeof p.cwd !== 'string' || !p.cwd.trim()) throw new Error(mt('err.terminalCwd'))
  const cwd = p.cwd.trim()
  let st
  try { st = fs.statSync(cwd) } catch { throw new Error(mt('err.terminalCwdMissing')) }
  if (!st.isDirectory()) throw new Error(mt('err.terminalCwdNotDir'))
  return { shell: p.shell, cwd }
}

// Git Bash 优先：固定安装路径 → PATH 中非 System32 的 bash.exe（System32 的 bash.exe 是 WSL 入口）。
function findGitBash() {
  const fixed = [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe'
  ]
  for (const p of fixed) { try { if (fs.existsSync(p)) return p } catch {} }
  try {
    const txt = execFileSync('where.exe', ['bash'], { encoding: 'utf8', windowsHide: true, timeout: 3000 })
    const hit = txt.split(/\r?\n/).map(s => s.trim()).find(s => s && !/\\System32\\/i.test(s))
    if (hit && fs.existsSync(hit)) return hit
  } catch {}
  return ''
}

// start "" /D "<路径>" <终端命令>：start 给目标进程分配新控制台窗口，
// /D 直接把工作目录设过去；detached 让窗口不随本程序退出。
function launchTerminal(target, cwd) {
  const line = `start "" /D "${cwd}" ${target}`
  const child = spawn('cmd.exe', ['/c', line], { detached: true, stdio: 'ignore', windowsHide: false })
  child.on('error', (e) => console.error('[system] 终端启动失败:', e.message))
  child.unref()
}

export function registerSystemIpc() {
  // 本机命令：args = [exe, ...params]，spawn 不经 shell。
  ipcMain.handle(SYSTEM_RUN, async (_e, args) => {
    const list = normalizeArgs(args)
    return new Promise((resolve, reject) => {
      const child = spawn(list[0], list.slice(1), { windowsHide: true })
      let out = ''
      let err = ''
      if (child.stdout) child.stdout.on('data', (d) => { out += d.toString() })
      if (child.stderr) child.stderr.on('data', (d) => { err += d.toString() })
      child.on('error', reject)
      child.on('close', (code) => resolve({ code, out, err }))
    })
  })

  // 顶部「+」快捷入口：打开独立终端窗口并切到指定目录。
  ipcMain.handle(SYSTEM_OPEN_TERMINAL, async (_e, payload) => {
    const { shell, cwd } = normalizeOpenTerminal(payload)
    if (shell === 'cmd') launchTerminal('cmd.exe /K', cwd)
    else if (shell === 'powershell') launchTerminal('powershell.exe -NoExit', cwd)
    else {
      const gitBash = findGitBash()
      if (gitBash) launchTerminal(`"${gitBash}" -i`, cwd) // -i：交互 shell
      else {
        if (!fs.existsSync('C:\\Windows\\System32\\wsl.exe')) throw new Error(mt('err.terminalWslMissing'))
        launchTerminal('wsl.exe', cwd)
      }
    }
    return { ok: true, shell, cwd }
  })
}
