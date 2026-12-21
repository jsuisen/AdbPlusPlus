// 由 split_app2.cjs 自动拆分生成（media）；网络抓包事件处理器也归本域（netcap 事件的消费方是抓包状态）
import { ref, reactive, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { t } from '@/i18n'
import {api, captureList, captureOpen, capturing, cfg, lastMsg, mediaPreviewOpen, mediaPreviewSrc, mediaPreviewLive, mediaPreviewLoading, mediaPreviewInterval, recordDir, recordSegments, recording, screenshotting, selectedSerial, showResult, ymdhms} from './state'
import { sanitizeSerial } from './shared'
import { toast } from './useUi'
import { runTask } from './useTask'

// 网络抓包事件（useApp 订阅）：started 是「进行中」状态，只写状态栏提示，不弹结果窗；
// stopped 后刷新设备端文件列表。
// 状态栏只有一行 lastMsg：记住「抓包已开始」是谁写的，停止/异常/设备移除时只清这一条，
// 不误伤别的进行中提示（如录屏 / 连拍）。
let captureMsgSerial = ''
function setCaptureStatus(serial) {
  captureMsgSerial = serial
  lastMsg.value = t('status.captureStarted') + serial
}
function clearCaptureStatus(serial) {
  if (!serial || captureMsgSerial !== serial) return
  captureMsgSerial = ''
  if (lastMsg.value === t('status.captureStarted') + serial) lastMsg.value = ''
}

function onNetcapStarted(p) { if (p && p.serial) { capturing[p.serial] = true; setCaptureStatus(p.serial) } }

function onNetcapStopped(p) {
  if (!p || !p.serial) return
  capturing[p.serial] = false
  clearCaptureStatus(p.serial)
  if (captureOpen.value) refreshCaptures()
  if (p.fallback) toast(t('toast.capturePidLost'))
}

function onNetcapError(p) {
  if (!p || !p.serial) return
  clearCaptureStatus(p.serial)
  toast(t('toast.captureError') + (p.text || ''))
}

// 截图结果的附件：缩略图 data URL + 落盘路径，供结果弹窗做预览与「打开所在目录」。
// 读图失败不影响截图本身，静默降级为纯文本结果。
async function shotAttachment(p) {
  let image = ''
  try { image = (await api.invoke('file:readImage', { path: p })) || '' } catch { /* 预览失败不影响主流程 */ }
  return { image, path: p }
}

async function takeScreenshot() {
  if (!selectedSerial.value) { showResult(t('action.screenshot'), t('err.noDevice'), false); return }
  const outPath = await api.invoke('file:pickSave', {
    defaultPath: (cfg.value.outDir || '') + '/screenshot.png',
    filters: [{ name: 'PNG', extensions: ['png'] }]
  })
  if (!outPath) return
  // 保存对话框在前、busy 在后：用户选路径期间不该显示「正在截图」
  await runTask({
    key: 'media:screenshot:' + selectedSerial.value,
    label: t('action.screenshot'),
    busyText: t('busy.screenshot'),
    task: async () => {
      const p = await api.invoke('media:screenshot', { serial: selectedSerial.value, outPath })
      return { ok: true, text: t('toast.screenshotSaved') + p, ...(await shotAttachment(p)) }
    }
  })
}

// 自动多段录屏：段时长到点自动收尾并续下一段，输出目录按运行时间戳自动建，不弹单文件保存框。
async function startRec(serialArg) {
  // 投屏 tab 显式传会话 serial，避免切设备后录错设备；侧栏调用仍走 selectedSerial。
  const serial = serialArg || selectedSerial.value
  if (!serial) { showResult(t('modal.record'), t('err.noDevice'), false); return }
  const runId = ymdhms(new Date()) + '_' + sanitizeSerial(serial)
  // 录屏目录统一走 cfg.recordDir（留空跟随 cfg.outDir），与 API≥21 scrcpy 录屏一致
  const base = (cfg.value.recordDir || cfg.value.outDir || '.').replace(/[\\/]$/, '')
  const dir = base + '/screenrecord_' + runId
  try {
    const r = await api.invoke('media:recordStart', { serial, outputDir: dir, runId })
    recording.value = true
    recordSegments.value = 0
    recordDir.value = (r && r.dir) || dir
    // 「录屏中」是进行中的状态、不是结果：保留在状态栏，不弹窗
    lastMsg.value = t('status.recordingSegment', { n: 1 })
  } catch (e) { showResult(t('modal.record'), t('toast.recordStartFailed') + e.message, false) }
}

async function stopRec() {
  const serialAtStop = selectedSerial.value
  await runTask({
    key: 'media:recordStop:' + serialAtStop,
    label: t('modal.record'),
    busyText: t('busy.recordStop'),
    task: async () => {
      const r = await api.invoke('media:recordStop')
      recording.value = false
      lastMsg.value = ''
      const files = (r && r.files) || []
      const dir = (r && r.dir) || recordDir.value
      recordSegments.value = files.length
      const body = files.length
        ? t('toast.recordSegmentsSaved') + '\n' + files.map((p, i) => (i + 1) + '. ' + p).join('\n')
        : t('toast.recordNoSegments')
      // path 传首段文件路径：ResultModal 的「打开目录」取它所在文件夹，多段时正好是本次录屏子目录
      return { ok: files.length > 0, text: body, path: files[0] || '' }
    }
  })
}

// 主进程段事件：started 更新段号、saved 更新已落盘段数、watchdog 提示兜底、stopped 复位状态。
function onRecordSegment(p) {
  if (!p || !p.serial) return
  if (p.phase === 'started') {
    recordSegments.value = p.index || 1
    lastMsg.value = t('status.recordingSegment', { n: recordSegments.value })
  } else if (p.phase === 'saved') {
    if (Array.isArray(p.files)) recordSegments.value = p.files.length
    lastMsg.value = t('status.recordSegmentSaved', { n: p.index || recordSegments.value })
  } else if (p.phase === 'watchdog') {
    toast(t('toast.recordWatchdog'))
  } else if (p.phase === 'sigint') {
    // 可观测性：SIGINT 是否真正发出、经哪条路径（pidof/ps）找到的 pid，一次测试即可见证据链
    toast(t('toast.recordSigintDiag') + (p.diag || ''))
  } else if (p.phase === 'stopped') {
    recording.value = false
    lastMsg.value = ''
  }
}

function onRecordError(p) {
  if (!p) return
  toast(t('toast.recordSegmentError') + (p.text || ''))
}

function shotName() {
  const d = new Date()
  return 'screenshot_' + ymdhms(d) + '_' + sanitizeSerial(selectedSerial.value) + '.png'
}

// quiet=true 用于「连续截图」定时流：逐张弹窗会每秒抢占焦点，只刷新状态栏进行中提示。
async function doScreenshotToDir(dir, quiet = false) {
  if (!selectedSerial.value) {
    showResult(t('action.screenshot'), t('err.noDevice'), false, { dedupe: 'screenshotNoDevice' })
    return false
  }
  const serial = selectedSerial.value
  const name = shotName()
  // 连拍（quiet）：高频定时流，上 busy 会让 spinner 常亮闪烁、上 key 防重会丢帧；
  // 保持 status 级反馈，仅走统一包装的异常兜底。单张才上 busy + 防重 + modal。
  const ok = await runTask({
    key: quiet ? null : 'media:screenshotDir:' + serial,
    label: t('action.screenshot'),
    busyText: t('busy.screenshot'),
    busy: !quiet,
    task: async () => {
      const p = await api.invoke('media:screenshotToDir', { serial, dir, name })
      // 连拍（quiet）只写状态栏，不附带预览附件，避免高频读图拖慢定时流
      return { ok: true, text: (quiet ? t('status.shotSaved') : t('toast.screenshotSaved')) + p, level: quiet ? 'status' : 'modal', ...(quiet ? {} : await shotAttachment(p)) }
    }
  })
  return ok !== false
}

async function screenshotToPath() {
  if (!selectedSerial.value) { showResult(t('action.screenshot'), t('err.noDevice'), false); return }
  const dir = cfg.value.screenshotDir || cfg.value.outDir || '.'
  await doScreenshotToDir(dir)
}

function toggleScreenshotTimer() {
  if (screenshotting.value) {
    if (screenshotTimer) { clearInterval(screenshotTimer); screenshotTimer = null }
    screenshotting.value = false
    lastMsg.value = ''
    showResult(t('modal.continuousShot'), t('toast.shotStopped'), true)
    return
  }
  if (!selectedSerial.value) { showResult(t('modal.continuousShot'), t('err.noDevice'), false); return }
  const dir = cfg.value.screenshotDir || cfg.value.outDir || '.'
  const interval = Math.max(200, Number(cfg.value.screenshotInterval) || 1000)
  screenshotting.value = true
  doScreenshotToDir(dir, true) // 立即先截一张
  screenshotTimer = setInterval(() => doScreenshotToDir(dir, true), interval)
  // 启动/进行中属于状态，保留在状态栏
  lastMsg.value = t('status.shotStartedPrefix') + interval + t('status.shotStartedSuffix') + dir
}

// 媒体预览：上一帧未完成时跳过本次 tick，避免实时刷新并发堆积。
let previewTimer = null
// let previewBusy = false   // 已迁移为响应式 mediaPreviewLoading（并发闸门 + 占位动画同源），保留注释以便溯源
async function refreshMediaPreview() {
  if (mediaPreviewLoading.value || !selectedSerial.value) return
  mediaPreviewLoading.value = true
  try {
    mediaPreviewSrc.value = await api.invoke('media:screenshotMemory', { serial: selectedSerial.value })
  } catch (e) {
    // 实时刷新下连续弹提示会刷屏：报错即停表，保留当前帧
    stopMediaPreviewLive()
    toast(t('toast.previewFailed') + (e && e.message ? e.message : ''))
  } finally {
    // 收帧或失败统一收尾：动画隐藏；失败时 mediaPreviewSrc 未赋值 → 仍是上一帧（首帧失败则显示「尚无截图」）
    mediaPreviewLoading.value = false
  }
}

// 预览右键「截图导出」：把当前内存帧（data URL）交给主进程写盘，属用户主动落盘；预览展示本身仍不写文件
async function exportMediaPreview() {
  const dataUrl = mediaPreviewSrc.value
  if (!dataUrl) { toast(t('preview.empty')); return }
  const outPath = await api.invoke('file:pickSave', {
    defaultPath: (cfg.value.outDir || '') + '/preview.png',
    filters: [{ name: 'PNG', extensions: ['png'] }]
  })
  if (!outPath) return
  try {
    await api.invoke('media:exportPreview', { dataUrl, outPath })
    toast(t('toast.previewSaved') + outPath)
  } catch (e) {
    toast(t('toast.previewExportFailed') + (e && e.message ? e.message : ''))
  }
}

// 预览右键「复制图片」/ 悬停图片 Ctrl+C：把当前内存帧（PNG data URL）交给主进程写系统剪贴板，全程不落盘
async function copyMediaPreview() {
  const dataUrl = mediaPreviewSrc.value
  if (!dataUrl) { toast(t('preview.empty')); return }
  try {
    await api.invoke('media:copyPreview', { dataUrl })
    toast(t('toast.previewCopied'))
  } catch (e) {
    toast(t('toast.previewCopyFailed') + (e && e.message ? e.message : ''))
  }
}

function restartMediaPreviewTimer() {
  if (previewTimer) { clearInterval(previewTimer); previewTimer = null }
  const ms = Number(mediaPreviewInterval.value)
  // 未勾选 / 时间留空 / 低于 50ms 都不起定时器；间隔变化会重建定时器
  if (!mediaPreviewLive.value || !mediaPreviewOpen.value || !mediaPreviewInterval.value || !Number.isFinite(ms) || ms < 50) return
  previewTimer = setInterval(refreshMediaPreview, ms)
}

function setMediaPreviewLive(v) { mediaPreviewLive.value = !!v; restartMediaPreviewTimer() }

function setMediaPreviewInterval(v) { mediaPreviewInterval.value = v; restartMediaPreviewTimer() }

function stopMediaPreviewLive() {
  mediaPreviewLive.value = false
  if (previewTimer) { clearInterval(previewTimer); previewTimer = null }
}

function openMediaPreview() {
  if (!selectedSerial.value) { toast(t('err.selectDeviceShort')); return }
  mediaPreviewOpen.value = true
  refreshMediaPreview()   // 打开先抓一帧
}

function closeMediaPreview() {
  mediaPreviewOpen.value = false
  stopMediaPreviewLive()
}

async function startCapture() {
  if (!selectedSerial.value) { toast(t('err.selectDeviceShort')); return }
  try {
    await api.invoke('netcap:start', {
      serial: selectedSerial.value,
      deviceDir: cfg.value.captureDeviceDir,
      args: cfg.value.captureArgs,
      asRoot: cfg.value.captureAsRoot
    })
    capturing[selectedSerial.value] = true
    toast(t('toast.capturing'))
  } catch (e) { toast(t('toast.captureStartFailed') + e.message) }
}

async function stopCapture() {
  const s = selectedSerial.value
  if (!s) return
  try {
    await api.invoke('netcap:stop', { serial: s, deviceDir: cfg.value.captureDeviceDir, asRoot: cfg.value.captureAsRoot })
    capturing[s] = false
    clearCaptureStatus(s)   // 事件推送已清过则为空操作；若事件丢失也必须让状态栏复位
    toast(t('toast.captureStopped'))
  } catch (e) { toast(t('toast.captureStopFailed') + e.message) }
}

function openCaptureManager() {
  if (!selectedSerial.value) { toast(t('err.selectDeviceShort')); return }
  captureOpen.value = true
  refreshCaptures()
}

async function refreshCaptures() {
  if (!selectedSerial.value) return
  try {
    const r = await api.invoke('netcap:list', { serial: selectedSerial.value, deviceDir: cfg.value.captureDeviceDir, asRoot: cfg.value.captureAsRoot })
    const s = selectedSerial.value
    captureList[s] = r.items || []
    // 重启 / 切设备 / 重连后按设备端 current.pid 还原「抓包中」状态；
    // 只有明确拿到 running 字段才改状态，IPC 失败时保留原样。
    if (typeof r.running === 'boolean') {
      capturing[s] = r.running
      if (r.running) setCaptureStatus(s)
      else clearCaptureStatus(s)
    }
  } catch (e) { toast(t('toast.captureListFailed') + e.message) }
}

async function pullCapture(item) {
  if (!selectedSerial.value) return
  const localDir = cfg.value.captureLocalDir || (cfg.value.outDir + '/captures')
  await runTask({
    key: 'netcap:pull:' + selectedSerial.value + ':' + item.path,
    label: t('common.download'),
    busyText: t('busy.capturePull'),
    task: async () => {
      const r = await api.invoke('netcap:pull', { serial: selectedSerial.value, devicePath: item.path, localDir, asRoot: cfg.value.captureAsRoot })
      return { ok: true, text: t('toast.downloaded') + r.localPath, level: 'toast' }
    }
  })
}

async function deleteCapture(item) {
  if (!selectedSerial.value) return
  try {
    await api.invoke('netcap:rm', { serial: selectedSerial.value, devicePath: item.path, asRoot: cfg.value.captureAsRoot })
    await refreshCaptures()
  } catch (e) { toast(t('toast.deleteFailed') + e.message) }
}

async function copyCapturePath(item) {
  try { await api.invoke('clipboard:write', { text: item.path }); toast(t('toast.pathCopied') + item.path) } catch { toast(t('toast.copyFailed')) }
}

let screenshotTimer = null
export function useMedia() {

  return { clearCaptureStatus, closeMediaPreview, copyMediaPreview, copyCapturePath, deleteCapture, doScreenshotToDir, exportMediaPreview, onNetcapError, onNetcapStarted, onNetcapStopped, onRecordError, onRecordSegment, openCaptureManager, openMediaPreview, pullCapture, refreshCaptures, refreshMediaPreview, screenshotToPath, setMediaPreviewInterval, setMediaPreviewLive, shotName, startCapture, startRec, stopCapture, stopMediaPreviewLive, stopRec, takeScreenshot, toggleScreenshotTimer }
}
export { clearCaptureStatus, closeMediaPreview, copyMediaPreview, copyCapturePath, deleteCapture, doScreenshotToDir, exportMediaPreview, onNetcapError, onNetcapStarted, onNetcapStopped, onRecordError, onRecordSegment, openCaptureManager, openMediaPreview, pullCapture, refreshCaptures, refreshMediaPreview, screenshotToPath, setMediaPreviewInterval, setMediaPreviewLive, shotName, startCapture, startRec, stopCapture, stopMediaPreviewLive, stopRec, takeScreenshot, toggleScreenshotTimer }