// 设备文件浏览器行为层：唯一 IPC 调用方。完整树按目录缓存 children，按 dfExpanded 展平成可见行。
import { computed, watch } from 'vue'
import { t } from '@/i18n'
import { DEVICEFILE_CHMOD, DEVICEFILE_DELETE, DEVICEFILE_LIST, DEVICEFILE_MKDIR, DEVICEFILE_OPEN, DEVICEFILE_PASTE, DEVICEFILE_RENAME, DEVICEFILE_TOUCH } from '@shared/ipc-channels.js'
import {
  api, cfg, devices, selectedSerial, showResult,
  dfBusy, dfChildren, dfClipboard, dfError, dfExpanded, dfFlat, dfLoading, dfPath, dfPending,
  dfPendingName, dfRaw, dfSelected
} from './state'
import { toast } from './useUi'

const CACHE_TTL_MS = 5000
const MAX_ROWS = 500
const cache = new Map()
const inflight = new Map()
let seq = 0
let activeLoads = 0
let lastSerial = ''

const plain = (v) => JSON.parse(JSON.stringify(v == null ? '' : v))

function normalizePath(input) {
  const s = String(input == null ? '' : input).trim()
  const src = s.startsWith('/') ? s : '/' + s
  const out = []
  for (const seg of src.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') { out.pop(); continue }
    out.push(seg)
  }
  return '/' + out.join('/')
}

function parentPath(p) {
  const s = normalizePath(p)
  if (s === '/') return '/'
  const i = s.lastIndexOf('/')
  return i <= 0 ? '/' : s.slice(0, i)
}

function joinLocal(dir, name) {
  const root = String(dir || '').replace(/[\\/]+$/, '')
  const sep = String(dir || '').includes('\\') ? '\\' : '/'
  return root + sep + name
}

function baseName(p) {
  const s = String(p || '')
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  return i >= 0 ? s.slice(i + 1) : s
}

// 把「目录 children + 展开集合」展平成一棵可见树。只在内存里做，不再发 IPC。
function rebuildFlat() {
  const rows = []
  const walk = (dir, depth) => {
    const list = dfChildren.value.get(dir) || []
    for (const e of list) {
      rows.push({ ...e, depth })
      if (e.kind === 'dir' && dfExpanded.value.has(e.path)) walk(e.path, depth + 1)
    }
  }
  walk('/', 0)
  dfFlat.value = rows
  if (!rows.some((r) => r.path === dfSelected.value)) dfSelected.value = ''
}

function setChildren(path, entries) {
  const m = new Map(dfChildren.value)
  m.set(path, entries || [])
  dfChildren.value = m
  rebuildFlat()
}

function resetForDevice() {
  dfPath.value = '/'
  dfChildren.value = new Map()
  dfFlat.value = []
  dfSelected.value = ''
  dfExpanded.value = new Set()
  dfError.value = ''
  dfRaw.value = ''
  dfBusy.value = ''
  dfPending.value = ''
  dfPendingName.value = ''
  dfClipboard.value = null
  cache.clear()
  inflight.clear()
}

function invalidate(serial, p) {
  const prefix = serial + '::' + p
  const childPrefix = p === '/' ? prefix : prefix + '/'
  for (const k of [...cache.keys()]) {
    if (k === prefix || k.startsWith(childPrefix)) cache.delete(k)
  }
  const m = new Map(dfChildren.value)
  for (const k of [...m.keys()]) {
    if (k === p || (p === '/' ? k.startsWith('/') : k.startsWith(p + '/'))) m.delete(k)
  }
  dfChildren.value = m
  rebuildFlat()
}

function resultBody(r) {
  const out = String(r && r.out || '').trim()
  const err = String(r && r.err || r.raw || '').trim()
  return [out, err].filter(Boolean).join('\n').slice(0, 2000) || ('exit code: ' + (r && r.code))
}

const selectedEntry = computed(() => dfFlat.value.find((e) => e.path === dfSelected.value) || null)
const visibleEntries = computed(() => dfFlat.value.slice(0, MAX_ROWS))
const truncated = computed(() => dfFlat.value.length > MAX_ROWS)
const errorText = computed(() => dfError.value ? t('fileExplorer.' + dfError.value) : '')

async function loadDirectory(input, force = false) {
  const serial = selectedSerial.value
  if (!serial) {
    dfError.value = 'noDevice'
    return []
  }
  const target = normalizePath(input)
  const key = serial + '::' + target
  const token = ++seq
  dfError.value = ''
  dfRaw.value = ''

  const hit = cache.get(key)
  if (!force && hit && Date.now() - hit.at < CACHE_TTL_MS) {
    setChildren(target, hit.entries)
    dfPath.value = target
    return hit.entries
  }

  activeLoads += 1
  dfLoading.value = true
  let promise = inflight.get(key)
  if (!promise) {
    promise = api.invoke(DEVICEFILE_LIST, { serial: plain(serial), path: plain(target) }).finally(() => inflight.delete(key))
    inflight.set(key, promise)
  }

  try {
    const r = await promise
    if (token !== seq) return []
    if (!r || r.code !== 0 || r.error) {
      dfError.value = (r && r.error) || 'deviceError'
      dfRaw.value = (r && r.raw) || ''
      return []
    }
    const entries = r.entries || []
    cache.set(key, { at: Date.now(), entries })
    setChildren(target, entries)
    dfPath.value = r.path || target
    return entries
  } catch (e) {
    if (token !== seq) return []
    dfError.value = 'deviceError'
    dfRaw.value = String(e && e.message || e)
    return []
  } finally {
    activeLoads = Math.max(0, activeLoads - 1)
    dfLoading.value = activeLoads > 0
  }
}

function initDeviceFile() {
  const s = selectedSerial.value
  if (s !== lastSerial) {
    lastSerial = s
    resetForDevice()
    if (s) loadDirectory('/')
  } else if (s && !dfChildren.value.has('/') && !dfLoading.value) {
    loadDirectory('/')
  }
}

// 由 useApp 的 adb:devicesChanged 回调调用；即使文件 tab 未挂载也要把状态收敛。
// 必须具名导出：useApp 在模块顶层静态 import 本函数，漏 export 会在模块链接期失败并白屏。
export function onDeviceFileDevicesChanged() {
  const s = selectedSerial.value
  const d = (devices.value || []).find((x) => x.serial === s)
  if (!s || !d) {
    if (lastSerial || dfFlat.value.length) resetForDevice()
    lastSerial = s
    return
  }
  if (d.status !== 'device') {
    dfBusy.value = ''
    dfError.value = 'offline'
    return
  }
  if (s !== lastSerial) {
    lastSerial = s
    resetForDevice()
    loadDirectory('/')
  }
}

watch(selectedSerial, (s) => {
  lastSerial = s
  resetForDevice()
  if (s) loadDirectory('/')
})

async function runMutate(label, action, refreshPath, invalidatePaths = []) {
  if (dfBusy.value || !selectedSerial.value) {
    toast(t(dfBusy.value ? 'fileExplorer.busy' : 'fileExplorer.noDevice'))
    return false
  }
  dfBusy.value = label
  dfError.value = ''
  try {
    const r = await action()
    const ok = !!r && r.code === 0 && !r.error
    const title = label === 'pull' ? 'fileExplorer.download'
      : label === 'push' ? 'fileExplorer.upload'
        : label === 'mkdir' ? 'fileExplorer.mkdir'
          : label === 'touch' ? 'fileExplorer.newFile'
            : label === 'rename' ? 'fileExplorer.rename'
              : label === 'delete' ? 'fileExplorer.delete'
                : label === 'paste' ? 'fileExplorer.paste'
                  : label === 'chmod' ? 'fileExplorer.editAttrs' : 'fileExplorer.open'
    showResult(t(title), resultBody(r), ok, { path: r && r.localPath ? r.localPath : '' })
    const serial = selectedSerial.value
    if (refreshPath) invalidate(serial, refreshPath)
    for (const p of invalidatePaths) invalidate(serial, p)
    if (refreshPath) await loadDirectory(refreshPath, true)
    else rebuildFlat()
    if (!ok) dfError.value = (r && r.error) || 'deviceError'
    return ok
  } catch (e) {
    dfError.value = 'deviceError'
    showResult(t('fileExplorer.' + label), String(e && e.message || e), false)
    return false
  } finally {
    dfBusy.value = ''
  }
}

async function downloadSelected() {
  const e = selectedEntry.value
  if (!e || e.kind === 'dir') { toast(t('fileExplorer.selectFile')); return }
  const dir = await api.invoke('file:pickDir', { defaultPath: plain(cfg.value.outDir || '') })
  if (!dir) return
  const serial = plain(selectedSerial.value)
  const ok = await runMutate('pull', () => api.invoke('adb:pull', { serial, remote: plain(e.path), local: joinLocal(dir, e.name) }), parentPath(e.path))
  if (ok) await api.invoke('file:openDir', { path: plain(dir) })
}

async function uploadToCurrent() {
  const local = await api.invoke('file:openFile', { filters: [{ name: t('fileExplorer.allFiles'), extensions: ['*'] }] })
  if (!local) return
  const remote = normalizePath(dfPath.value + '/' + baseName(local))
  const serial = plain(selectedSerial.value)
  await runMutate('push', () => api.invoke('adb:push', { serial, local: plain(local), remote: plain(remote) }), dfPath.value)
}

async function openSelected() {
  const e = selectedEntry.value
  if (!e || e.kind === 'dir') { toast(t('fileExplorer.selectFile')); return }
  const serial = plain(selectedSerial.value)
  await runMutate('open', () => api.invoke(DEVICEFILE_OPEN, { serial, remote: plain(e.path) }), '')
}

async function commitCreateDir(name) {
  const newName = String(name || '').trim()
  if (!newName) { toast(t('fileExplorer.invalidPath')); return false }
  const target = normalizePath(dfPath.value + '/' + newName)
  const ok = await runMutate('mkdir', () => api.invoke(DEVICEFILE_MKDIR, { serial: plain(selectedSerial.value), path: plain(target) }), dfPath.value, [target])
  if (ok) dfSelected.value = target
  return ok
}

async function commitCreateFile(name) {
  const newName = String(name || '').trim()
  if (!newName) { toast(t('fileExplorer.invalidPath')); return false }
  const target = normalizePath(dfPath.value + '/' + newName)
  const ok = await runMutate('touch', () => api.invoke(DEVICEFILE_TOUCH, { serial: plain(selectedSerial.value), path: plain(target) }), dfPath.value, [target])
  if (ok) dfSelected.value = target
  return ok
}

async function commitRename(name) {
  const e = selectedEntry.value
  if (!e) { toast(t('fileExplorer.selectEntry')); return false }
  const newName = String(name || '').trim()
  if (!newName || newName === e.name) return false
  const dir = parentPath(e.path)
  const dst = normalizePath(dir + '/' + newName)
  const ok = await runMutate('rename', () => api.invoke(DEVICEFILE_RENAME, { serial: plain(selectedSerial.value), from: plain(e.path), to: plain(newName) }), dir, [e.path, dst])
  if (ok) dfSelected.value = dst
  return ok
}

async function commitDelete() {
  const e = selectedEntry.value
  if (!e) { toast(t('fileExplorer.selectEntry')); return false }
  const ok = await runMutate('delete', () => api.invoke(DEVICEFILE_DELETE, { serial: plain(selectedSerial.value), path: plain(e.path), kind: plain(e.kind) }), parentPath(e.path), [e.path])
  if (ok) dfSelected.value = ''
  return ok
}

async function copyPath() {
  const e = selectedEntry.value
  if (!e) { toast(t('fileExplorer.selectEntry')); return }
  await api.invoke('clipboard:write', { text: plain(e.path) })
  toast(t('fileExplorer.copiedPath'))
}

function setClipboard(mode) {
  const e = selectedEntry.value
  if (!e) { toast(t('fileExplorer.selectEntry')); return }
  dfClipboard.value = { mode, path: e.path, name: e.name, kind: e.kind }
  toast(t(mode === 'cut' ? 'fileExplorer.cutDone' : 'fileExplorer.copyDone'))
}

async function pasteHere() {
  const clip = dfClipboard.value
  if (!clip) { toast(t('fileExplorer.clipboardEmpty')); return false }
  if (!selectedSerial.value) { toast(t('fileExplorer.noDevice')); return false }
  const dir = normalizePath(dfPath.value)
  if (clip.mode === 'cut' && parentPath(clip.path) === dir) {
    toast(t('fileExplorer.pasteSameDir'))
    return false
  }
  const dst = normalizePath(dir + '/' + clip.name)
  const ok = await runMutate('paste', () => api.invoke(DEVICEFILE_PASTE, {
    serial: plain(selectedSerial.value), from: plain(clip.path), toDir: plain(dir), mode: plain(clip.mode)
  }), dir, [clip.path, dst])
  if (ok && clip.mode === 'cut') dfClipboard.value = null
  return ok
}

async function commitChmod(path, mode) {
  const p = normalizePath(path)
  const ok = await runMutate('chmod', () => api.invoke(DEVICEFILE_CHMOD, {
    serial: plain(selectedSerial.value), path: plain(p), mode: plain(mode)
  }), parentPath(p))
  return ok
}

function beginCreateDir() {
  dfPending.value = 'mkdir'
  dfPendingName.value = ''
}
function beginCreateFile() {
  dfPending.value = 'touch'
  dfPendingName.value = ''
}
function beginRename() {
  if (!selectedEntry.value) { toast(t('fileExplorer.selectEntry')); return }
  dfPending.value = 'rename'
  dfPendingName.value = selectedEntry.value.name
}
function beginDelete() {
  if (!selectedEntry.value) { toast(t('fileExplorer.selectEntry')); return }
  dfPending.value = 'delete'
  dfPendingName.value = ''
}
function cancelPending() {
  dfPending.value = ''
  dfPendingName.value = ''
}

async function commitPending() {
  const mode = dfPending.value
  if (!mode) return
  if (mode === 'delete') {
    const ok = await commitDelete()
    if (ok) cancelPending()
    return
  }
  const ok = mode === 'mkdir' ? await commitCreateDir(dfPendingName.value)
    : mode === 'touch' ? await commitCreateFile(dfPendingName.value)
      : await commitRename(dfPendingName.value)
  if (ok) cancelPending()
}

function toggleDir(entry) {
  if (!entry || entry.kind !== 'dir') return
  const next = new Set(dfExpanded.value)
  if (next.has(entry.path)) {
    next.delete(entry.path)
    dfExpanded.value = next
    rebuildFlat()
    return
  }
  next.add(entry.path)
  dfExpanded.value = next
  if (!dfChildren.value.has(entry.path)) loadDirectory(entry.path)
  else rebuildFlat()
}

// 逐级展开到目标路径：补齐每一级 children，再整体展开，避免树中"跳级"显示。
async function revealPath(input) {
  const target = normalizePath(input)
  const parts = target.split('/').filter(Boolean)
  const prefixes = ['/']
  let cur = ''
  for (const p of parts) {
    cur = cur ? cur + '/' + p : '/' + p
    prefixes.push(cur)
  }
  const expanded = new Set([...dfExpanded.value, ...prefixes])
  for (const p of prefixes) {
    if (!dfChildren.value.has(p)) await loadDirectory(p)
  }
  dfExpanded.value = expanded
  dfPath.value = target
  dfSelected.value = target
  rebuildFlat()
  return target
}

async function refresh() {
  const serial = selectedSerial.value
  if (!serial) return
  const paths = ['/', ...dfExpanded.value].filter((p, i, a) => a.indexOf(p) === i)
  for (const p of paths) invalidate(serial, p)
  for (const p of paths) await loadDirectory(p, true)
  rebuildFlat()
}

function showRawOutput() {
  showResult(t('fileExplorer.unsupportedFormat'), dfRaw.value || t('fileExplorer.noRaw'), false)
}

export function useDevicefile() {
  return {
    dfBusy, dfChildren, dfClipboard, dfError, dfExpanded, dfFlat, dfLoading, dfPath, dfPending,
    dfPendingName, dfRaw, dfSelected, errorText, selectedEntry, visibleEntries, truncated,
    initDeviceFile, onDeviceFileDevicesChanged, loadDirectory, refresh, revealPath,
    navigateUp: () => revealPath(parentPath(dfSelected.value || dfPath.value)),
    navigateRoot: () => revealPath('/'),
    navigatePath: (p) => revealPath(p),
    selectEntry: (entry) => { dfSelected.value = entry && entry.path ? entry.path : '' },
    downloadSelected, uploadToCurrent, openSelected, copyPath, setClipboard, pasteHere, commitChmod,
    beginCreateDir, beginCreateFile, beginRename, beginDelete, cancelPending, commitPending,
    toggleDir, showRawOutput
  }
}
