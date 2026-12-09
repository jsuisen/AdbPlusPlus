// 设备文件浏览：路径校验、ls 输出解析与文件操作全部收口在主进程。
// 渲染进程只能传 serial / 设备绝对路径，绝不传本机 shell 命令。
import { ipcMain, shell } from 'electron'
import { DEVICEFILE_CHMOD, DEVICEFILE_DELETE, DEVICEFILE_LIST, DEVICEFILE_MKDIR, DEVICEFILE_OPEN, DEVICEFILE_PASTE, DEVICEFILE_RENAME, DEVICEFILE_TOUCH } from '../shared/ipc-channels.js'
import { run } from './tools.js'
import { assertIdent, shellLiteral } from './adb-safety.js'
import fs from 'node:fs'
import os from 'node:os'
import path, { posix as posixPath } from 'node:path'
import crypto from 'node:crypto'

const DEVICE_QUERY_TIMEOUT_MS = 10000
const RAW_LIMIT = 2048

// adbd 会把 adb shell 的参数再拼成 /system/bin/sh -c，所以设备路径必须在这里收口。
export function assertRemotePath(p) {
  if (typeof p !== 'string' || !p.startsWith('/')) throw new Error('设备路径必须是绝对路径')
  if (/[\0\r\n]/.test(p) || p.length > 4096) throw new Error('设备路径含非法字符或过长')
  const out = []
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') { out.pop(); continue }
    out.push(seg)
  }
  return '/' + out.join('/')
}

export function assertEntryName(n) {
  if (typeof n !== 'string' || !n.trim()) throw new Error('名称不能为空')
  const s = n.trim()
  if (s.includes('/') || s.includes('\\') || /[\0\r\n]/.test(s) || s === '.' || s === '..') {
    throw new Error('名称含非法字符')
  }
  return s
}

// 解析 Android 4.x 与 toybox 两代 ls -l 输出。
// 关键：日期之后的整段都是文件名，不能按空白切分，否则含空格的文件名会丢失。
export function parseLs(raw, basePath = '/') {
  const lines = String(raw || '').split(/\r?\n/)
  const entries = []
  let failed = 0
  const dateRe = /(\d{4}-\d{2}-\d{2}|\d{2}-\d{2})\s+\d{2}:\d{2}/g

  for (const line of lines) {
    const s = line.trimEnd()
    if (!s.trim() || /^total\s+\d+/i.test(s.trim())) continue
    if (s.trim() === '.' || s.trim() === '..') continue
    const m = /^([-dlbcps][rwxXsStT-]{9})[.+]?\s+(.*)$/.exec(s)
    if (!m) { failed += 1; continue }

    const mode = m[1]
    const rest = m[2]
    dateRe.lastIndex = 0
    let dm = null
    for (let x = dateRe.exec(rest); x; x = dateRe.exec(rest)) dm = x
    if (!dm) { failed += 1; continue }

    const mtime = dm[0]
    let name = rest.slice(dm.index + dm[0].length).trim()
    if (!name) { failed += 1; continue }

    const before = rest.slice(0, dm.index).trim().split(/\s+/).filter(Boolean)
    let size = null
    if (before.length && /^\d+$/.test(before[before.length - 1])) size = Number(before.pop())
    const nonNumeric = before.filter((tok) => !/^\d+$/.test(tok))
    const group = nonNumeric.length > 1 ? nonNumeric[nonNumeric.length - 1] : ''
    const owner = nonNumeric.length > 1 ? nonNumeric[nonNumeric.length - 2] : (nonNumeric[0] || '')

    // ls -la 会给每个目录输出 . 和 .. 两行；上一行的整行跳过只覆盖裸行，这里按解析出的 name 再过滤一次。
    if (name === '.' || name === '..') continue

    let linkTarget = null
    const arrow = name.indexOf(' -> ')
    if (arrow >= 0) {
      linkTarget = name.slice(arrow + 4)
      name = name.slice(0, arrow).trim()
    }
    if (!name || name.includes('/')) { failed += 1; continue }

    const head = mode[0]
    const kind = head === 'd' ? 'dir' : head === '-' ? 'file' : head === 'l' ? 'link' : 'other'
    entries.push({
      name,
      path: posixPath.join(basePath, name),
      kind,
      mode,
      owner,
      group,
      size: kind === 'dir' ? null : size,
      mtime,
      linkTarget,
      raw: s
    })
  }

  const total = entries.length + failed
  if (total > 0 && failed / total > 0.2) return { entries: [], error: 'unsupportedFormat' }
  return { entries, error: null }
}

const clip = (s) => String(s == null ? '' : s).slice(0, RAW_LIMIT)
const errorOf = (err, out) => {
  const text = String(err || out || '')
  if (/permission denied|operation not permitted/i.test(text)) return 'permissionDenied'
  return 'deviceError'
}
const shellArgs = (serial, rest) => ['-s', serial, ...rest]
const mutateResult = (r) => ({ code: r.code, out: clip(r.out), err: clip(r.err), error: r.code === 0 ? null : errorOf(r.err, r.out) })

export function registerDeviceFileIpc() {
  ipcMain.handle(DEVICEFILE_LIST, async (_e, { serial, path: p } = {}) => {
    let s = ''
    let target = ''
    try {
      s = assertIdent(serial, 'serial')
      target = assertRemotePath(p)
    } catch (e) {
      return { code: -1, path: '', entries: [], error: 'invalidPath', raw: clip(e.message) }
    }
    try {
      let r = await run('adb.exe', shellArgs(s, ['shell', 'ls', '-la', shellLiteral(target)]), { timeoutMs: DEVICE_QUERY_TIMEOUT_MS })
      // 极老的设备 ls 不认 -a，回退一次 -l；其它错误原样上报。
      if (r.code !== 0 && /unknown option|unrecognized option|invalid option/i.test(r.err)) {
        r = await run('adb.exe', shellArgs(s, ['shell', 'ls', '-l', shellLiteral(target)]), { timeoutMs: DEVICE_QUERY_TIMEOUT_MS })
      }
      if (r.code !== 0) return { code: r.code, path: target, entries: [], error: errorOf(r.err, r.out), raw: clip(r.err || r.out) }
      const parsed = parseLs(r.out, target)
      if (parsed.error) return { code: r.code, path: target, entries: [], error: parsed.error, raw: clip(r.out) }
      return { code: 0, path: target, entries: parsed.entries, error: null, raw: '' }
    } catch (e) {
      return { code: -1, path: target, entries: [], error: 'deviceError', raw: clip(e.stack || e.message) }
    }
  })

  ipcMain.handle(DEVICEFILE_MKDIR, async (_e, { serial, path: p } = {}) => {
    try {
      const s = assertIdent(serial, 'serial')
      const target = assertRemotePath(p)
      const r = await run('adb.exe', shellArgs(s, ['shell', 'mkdir', shellLiteral(target)]), { timeoutMs: DEVICE_QUERY_TIMEOUT_MS })
      return mutateResult(r)
    } catch (e) {
      return { code: -1, out: '', err: clip(e.message), error: 'invalidPath' }
    }
  })

  // 设备内剪切/复制：渲染层只给源路径与目标目录，主进程拼目标文件名并校验。
  ipcMain.handle(DEVICEFILE_PASTE, async (_e, { serial, from, toDir, mode } = {}) => {
    try {
      const s = assertIdent(serial, 'serial')
      const src = assertRemotePath(from)
      const dir = assertRemotePath(toDir)
      if (src === '/' || mode !== 'cut' && mode !== 'copy') throw new Error('粘贴参数非法')
      const dst = posixPath.join(dir, assertEntryName(posixPath.basename(src)))
      if (src === dst) throw new Error('源和目标相同')
      const cmd = mode === 'cut'
        ? ['shell', 'mv', shellLiteral(src), shellLiteral(dst)]
        : ['shell', 'cp', '-r', shellLiteral(src), shellLiteral(dst)]
      const r = await run('adb.exe', shellArgs(s, cmd), { timeoutMs: DEVICE_QUERY_TIMEOUT_MS })
      return mutateResult(r)
    } catch (e) {
      return { code: -1, out: '', err: clip(e.message), error: 'invalidPath' }
    }
  })

  // chmod：权限只接受 3~4 位八进制，避免把外部输入拼进设备 shell。
  ipcMain.handle(DEVICEFILE_CHMOD, async (_e, { serial, path: p, mode } = {}) => {
    try {
      const s = assertIdent(serial, 'serial')
      const target = assertRemotePath(p)
      const m = String(mode == null ? '' : mode).trim()
      if (!/^[0-7]{3,4}$/.test(m)) throw new Error('权限必须是 3~4 位八进制')
      const r = await run('adb.exe', shellArgs(s, ['shell', 'chmod', m, shellLiteral(target)]), { timeoutMs: DEVICE_QUERY_TIMEOUT_MS })
      return mutateResult(r)
    } catch (e) {
      return { code: -1, out: '', err: clip(e.message), error: 'invalidPath' }
    }
  })

  ipcMain.handle(DEVICEFILE_TOUCH, async (_e, { serial, path: p } = {}) => {
    try {
      const s = assertIdent(serial, 'serial')
      const target = assertRemotePath(p)
      if (target === '/') throw new Error('不能创建根文件')
      const r = await run('adb.exe', shellArgs(s, ['shell', 'touch', shellLiteral(target)]), { timeoutMs: DEVICE_QUERY_TIMEOUT_MS })
      return mutateResult(r)
    } catch (e) {
      return { code: -1, out: '', err: clip(e.message), error: 'invalidPath' }
    }
  })

  ipcMain.handle(DEVICEFILE_DELETE, async (_e, { serial, path: p, kind } = {}) => {
    try {
      const s = assertIdent(serial, 'serial')
      const target = assertRemotePath(p)
      if (target === '/') throw new Error('不能删除根目录')
      const cmd = kind === 'dir' ? ['shell', 'rm', '-r', shellLiteral(target)] : ['shell', 'rm', shellLiteral(target)]
      const r = await run('adb.exe', shellArgs(s, cmd), { timeoutMs: DEVICE_QUERY_TIMEOUT_MS })
      return mutateResult(r)
    } catch (e) {
      return { code: -1, out: '', err: clip(e.message), error: 'invalidPath' }
    }
  })

  ipcMain.handle(DEVICEFILE_RENAME, async (_e, { serial, from, to } = {}) => {
    try {
      const s = assertIdent(serial, 'serial')
      const src = assertRemotePath(from)
      if (src === '/') throw new Error('不能重命名根目录')
      const name = assertEntryName(to)
      const dst = posixPath.join(posixPath.dirname(src), name)
      if (posixPath.dirname(src) !== posixPath.dirname(dst)) throw new Error('只允许同目录重命名')
      const r = await run('adb.exe', shellArgs(s, ['shell', 'mv', shellLiteral(src), shellLiteral(dst)]), { timeoutMs: DEVICE_QUERY_TIMEOUT_MS })
      return mutateResult(r)
    } catch (e) {
      return { code: -1, out: '', err: clip(e.message), error: 'invalidPath' }
    }
  })

  ipcMain.handle(DEVICEFILE_OPEN, async (_e, { serial, remote } = {}) => {
    let local = ''
    try {
      const s = assertIdent(serial, 'serial')
      const src = assertRemotePath(remote)
      if (src === '/') throw new Error('不能打开根目录')
      const hash = crypto.createHash('sha256').update(s).digest('hex').slice(0, 12)
      const dir = path.join(os.tmpdir(), 'adbpp-dfe', hash)
      // POSIX 文件名可能带 Windows 非法字符，落本机前统一替换。
      const base = posixPath.basename(src).replace(/[<>:"\\|?*\x00-\x1f]/g, '_').slice(0, 120) || 'file'
      local = path.join(dir, base)
      if (fs.existsSync(local)) local = path.join(dir, Date.now() + '-' + base)
      fs.mkdirSync(dir, { recursive: true })
      const r = await run('adb.exe', shellArgs(s, ['pull', src, local]), { timeoutMs: DEVICE_QUERY_TIMEOUT_MS })
      if (r.code !== 0) {
        try { fs.rmSync(local, { force: true }) } catch {}
        return { code: r.code, localPath: '', error: errorOf(r.err, r.out), raw: clip(r.err || r.out) }
      }
      const openErr = await shell.openPath(local)
      if (openErr) return { code: 0, localPath: local, error: 'openFailed', raw: clip(openErr) }
      return { code: 0, localPath: local, error: null, raw: '' }
    } catch (e) {
      return { code: -1, localPath: '', error: 'invalidPath', raw: clip(e.message) }
    }
  })
}
