// 设备文件浏览器行为层：唯一 IPC 调用方。缓存/请求序号放模块闭包，不进响应式状态。
import { computed, watch } from 'vue'
import { t } from '@/i18n'
import { DEVICEFILE_DELETE, DEVICEFILE_LIST, DEVICEFILE_MKDIR, DEVICEFILE_OPEN, DEVICEFILE_RENAME, DEVICEFILE_TOUCH } from '@shared/ipc-channels.js'
import {
  api, cfg, devices, selectedSerial, showResult,
  dfBusy, dfEntries, dfError, dfExpanded, dfLoading, dfPath, dfPending,
  dfPendingName, dfRaw, dfSelected, dfSort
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

function sortEntries(list) {
  const { key, dir } = dfSort.value
  const factor = dir === 'asc' ? 1 : -1
  return list.sort((a, b) => {
    if (key !== 'name') {
      const ad = a.kind === 'dir'
      const bd = b.kind === 'dir'
      if (ad !== bd) return ad ? -1 : 1
    }
    if (key === 'size') {
      if (a.size == null && b.size == null) return 0
      if (a.size == null) return 1
      if (b.size == null) return -1
    }
    const va = key === 'name' ? String(a.name).toLowerCase() : key === 'permission' ? a.mode : key === 'date' ? a.mtime : (a.size || 0)
    const vb = key === 'name' ? String(b.name).toLowerCase() : key === 'permission' ? b.mode : key === 'date' ? b.mtime : (b.size || 0)
    if (va < vb) return -1 * factor
    if (va > vb) return 1 * factor
    return 0
  })
}

function resetForDevice() {
  dfPath.value = '/'
  dfEntries.value = []
  dfSelected.value = ''
  dfExpanded.value = new Set()
  dfError.value = ''
  dfRaw.value = ''
  dfBusy.value = ''
  dfPending.value = ''
  dfPendingName.value = ''
  cache.clear()
  inflight.clear()
}

function invalidate(serial, p) {
  const prefix = serial + '::' + p
  const childPrefix = p === '/' ? prefix : prefix + '/'
  for (const k of [...cache.keys()]) {
    if (k === prefix || k.startsWith(childPrefix)) cache.delete(k)
  }
}

function resultBody(r) {
  const out = String(r && r.out || '').trim()
  const err = String(r && r.err || r.raw || '').trim()
  return [out, err].filter(Boolean).join('\n').slice(0, 2000) || ('exit code: ' + (r && r.code))
}

const selectedEntry = computed(() => dfEntries.value.find((e) => e.name === dfSelected.value) || null)
const visibleEntries = computed(() => dfEntries.value.slice(0, MAX_ROWS))
const truncated = computed(() => dfEntries.value.length > MAX_ROWS)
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
    dfPath.value = target
    dfEntries.value = sortEntries(hit.entries.slice())
    if (!dfEntries.value.some((e) => e.name === dfSelected.value)) dfSelected.value = ''
    return dfEntries.value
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
      dfEntries.value = []
      dfError.value = (r && r.error) || 'deviceError'
      dfRaw.value = (r && r.raw) || ''
      return []
    }
    cache.set(key, { at: Date.now(), entries: r.entries || [] })
    dfPath.value = r.path || target
    dfEntries.value = sortEntries((r.entries || []).slice())
    if (!dfEntries.value.some((e) => e.name === dfSelected.value)) dfSelected.value = ''
    return dfEntries.value
  } catch (e) {
    if (token !== seq) return []
    dfEntries.value = []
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
  } else if (!dfEntries.value.length && !dfLoading.value && s) {
    loadDirectory(dfPath.value || '/')
  }
}

// 由 useApp 的 adb:devicesChanged 回调调用；即使文件 tab 未挂载也要把状态收敛。
// 必须具名导出：useApp 在模块顶层静态 import 本函数，漏 export 会在模块链接期失败并白屏。
export function onDeviceFileDevicesChanged() {
  const s = selectedSerial.value
  const d = (devices.value || []).find((x) => x.serial === s)
  if (!s || !d) {
    if (lastSerial || dfEntries.value.length) resetForDevice()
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

async function runMutate(label, action, refreshPath, invalidatePath) {
  if (dfBusy.value || !selectedSerial.value) {
    toast(t(dfBusy.value ? 'fileExplorer.busy' : 'fileExplorer.noDevice'))
    return false
  }
  dfBusy.value = label
  dfError.value = ''
  try {
    const r = await action()
    const ok = !!r && r.code === 0 && !r.error
    showResult(t(label === 'pull' ? 'fileExplorer.download' : label === 'push' ? 'fileExplorer.upload' : label === 'mkdir' ? 'fileExplorer.mkdir' : label === 'touch' ? 'fileExplorer.newFile' : label === 'rename' ? 'fileExplorer.rename' : label === 'delete' ? 'fileExplorer.delete' : 'fileExplorer.open'), resultBody(r), ok, { path: r && r.localPath ? r.localPath : '' })
    invalidate(selectedSerial.value, refreshPath)
    if (invalidatePath) invalidate(selectedSerial.value, invalidatePath)
    await loadDirectory(refreshPath, true)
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
  const ok = await runMutate('pull', () => api.invoke('adb:pull', { serial, remote: plain(e.path), local: joinLocal(dir, e.name) }), dfPath.value)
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
  await runMutate('open', () => api.invoke(DEVICEFILE_OPEN, { serial, remote: plain(e.path) }), dfPath.value)
}

async function commitCreateDir(name) {
  const newName = String(name || '').trim()
  if (!newName) { toast(t('fileExplorer.invalidPath')); return false }
  const target = normalizePath(dfPath.value + '/' + newName)
  const ok = await runMutate('mkdir', () => api.invoke(DEVICEFILE_MKDIR, { serial: plain(selectedSerial.value), path: plain(target) }), dfPath.value, target)
  if (ok) dfSelected.value = newName
  return ok
}

async function commitCreateFile(name) {
  const newName = String(name || '').trim()
  if (!newName) { toast(t('fileExplorer.invalidPath')); return false }
  const target = normalizePath(dfPath.value + '/' + newName)
  const ok = await runMutate('touch', () => api.invoke(DEVICEFILE_TOUCH, { serial: plain(selectedSerial.value), path: plain(target) }), dfPath.value, target)
  if (ok) dfSelected.value = newName
  return ok
}

async function commitRename(name) {
  const e = selectedEntry.value
  if (!e) { toast(t('fileExplorer.selectEntry')); return false }
  const newName = String(name || '').trim()
  if (!newName || newName === e.name) return false
  const ok = await runMutate('rename', () => api.invoke(DEVICEFILE_RENAME, { serial: plain(selectedSerial.value), from: plain(e.path), to: plain(newName) }), dfPath.value, e.path)
  if (ok) dfSelected.value = newName
  return ok
}

async function commitDelete() {
  const e = selectedEntry.value
  if (!e) { toast(t('fileExplorer.selectEntry')); return false }
  const ok = await runMutate('delete', () => api.invoke(DEVICEFILE_DELETE, { serial: plain(selectedSerial.value), path: plain(e.path), kind: plain(e.kind) }), dfPath.value, e.path)
  if (ok) dfSelected.value = ''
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
  if (next.has(entry.path)) next.delete(entry.path)
  else next.add(entry.path)
  dfExpanded.value = next
  loadDirectory(entry.path)
}

function toggleSort(key) {
  if (!['name', 'permission', 'date', 'size'].includes(key)) return
  dfSort.value = dfSort.value.key === key
    ? { key, dir: dfSort.value.dir === 'asc' ? 'desc' : 'asc' }
    : { key, dir: 'asc' }
  dfEntries.value = sortEntries(dfEntries.value.slice())
}

function showRawOutput() {
  showResult(t('fileExplorer.unsupportedFormat'), dfRaw.value || t('fileExplorer.noRaw'), false)
}

export function useDevicefile() {
  return {
    dfBusy, dfEntries, dfError, dfExpanded, dfLoading, dfPath, dfPending,
    dfPendingName, dfRaw, dfSelected, dfSort, errorText, selectedEntry,
    visibleEntries, truncated,
    initDeviceFile, onDeviceFileDevicesChanged, loadDirectory, refresh: () => loadDirectory(dfPath.value, true),
    navigateUp: () => loadDirectory(normalizePath(dfPath.value + '/..')),
    navigateRoot: () => loadDirectory('/'),
    navigatePath: (p) => loadDirectory(p),
    selectEntry: (entry) => { dfSelected.value = entry && entry.name ? entry.name : '' },
    downloadSelected, uploadToCurrent, openSelected,
    beginCreateDir, beginCreateFile, beginRename, beginDelete, cancelPending, commitPending,
    toggleDir, toggleSort, showRawOutput
  }
}
