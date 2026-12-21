// 媒体能力：截图（screencap）、录屏（screenrecord）。
// 录屏走「设备落盘 -> 停止 -> pull 到本机」流程，规避流式 h264 需要 ffmpeg 的复杂度。
// API19 分段：screenrecord 硬上限 180s，每段用 --time-limit 170 主动收尾，
// close 后 pull 到本机再启下一段；所有段生命周期操作串行进 recQueue，避免自动切段与用户停止并发重复 pull。
import { clipboard, ipcMain, nativeImage } from 'electron'
import {
  MEDIA_SCREENSHOT, MEDIA_SCREENSHOT_TO_DIR, MEDIA_SCREENSHOT_MEMORY, MEDIA_EXPORT_PREVIEW, MEDIA_COPY_PREVIEW,
  MEDIA_RECORD_START, MEDIA_RECORD_STOP, MEDIA_RECORD_SEGMENT, MEDIA_RECORD_ERROR
} from '../shared/ipc-channels.js'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { run, resolveTool } from './tools.js'

const DEFAULT_SEGMENT_SECONDS = 170     // screenrecord 硬上限 180s，留 10s 余量
const WATCHDOG_EXTRA_MS = 20000         // --time-limit 在个别设备无效时的兜底触发时刻

let recChild = null
let recDevicePath = null
let recLocalName = ''
let recSerial = null
let recOutputDir = ''
let recRunId = ''
let recSeconds = DEFAULT_SEGMENT_SECONDS
let recSegIndex = 0
let recSegFiles = []
let recFailStreak = 0              // 连续 pull 失败数：设备断连时防止「spawn→立刻 close→再 spawn」无限循环
let recActive = false
let recStopping = false
let recWatchdog = null
let recWinRef = null
let recQueue = Promise.resolve()

function pushRecordEvent(channel, payload) {
  if (recWinRef && !recWinRef.isDestroyed()) recWinRef.webContents.send(channel, payload)
}

// 段生命周期串行化：上一任务失败不阻断下一任务，错误统一推给渲染层
function enqueueRecord(fn) {
  recQueue = recQueue.then(fn).catch((e) => {
    console.error('[media] record task failed:', e)
    pushRecordEvent(MEDIA_RECORD_ERROR, { serial: recSerial, text: e && e.message ? e.message : String(e) })
  })
  return recQueue
}

// 找设备端 screenrecord 进程 pid。
// 坑：API19（Android 4.4）shell 是老 toolbox，没有 pidof / pkill（Android 6.0+ toybox 才有），
// 只试 pidof 在 4.4 上必然为空 → SIGINT 从未发出 → MP4 只有 ftyp/free/mdat 没有 moov。
// 兜底：全量 `adb shell ps`，本地解析最后一列 NAME 尾匹配 screenrecord，PID 取第 2 列。
async function findScreenrecordPids(serial) {
  const r = await run('adb.exe', ['-s', serial, 'shell', 'pidof', 'screenrecord']).catch(() => null)
  const direct = String((r && r.out) || '').trim().split(/\s+/).filter((s) => /^\d+$/.test(s))
  if (direct.length) return { pids: direct, via: 'pidof' }
  const ps = await run('adb.exe', ['-s', serial, 'shell', 'ps']).catch(() => null)
  if (!ps || !ps.out) return { pids: [], via: 'ps failed' }
  const found = []
  for (const line of String(ps.out).split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/)
    // toolbox/toybox ps 列数有差异，NAME 恒为最后一列；PID 恒为第 2 列
    if (cols.length >= 2 && /screenrecord$/.test(cols[cols.length - 1]) && /^\d+$/.test(cols[1])) found.push(cols[1])
  }
  return { pids: found, via: 'ps' }
}

// 只给设备端 screenrecord 发 SIGINT，让它自己写 moov 尾部；严禁先杀本地 adb（会丢 MP4 尾部）。
// kill 必须用数字信号 -2（SIGINT）：4.4 toolbox kill 不认 INT 名，但 kill -9/-2 数字形式一直可用。
// 返回诊断信息（找到几个 pid、kill 结果），由调用方推给渲染层，让 SIGINT 是否真正发出可见。
async function signalStopRecord(serial) {
  if (!serial) return { sent: 0, diag: 'no serial' }
  const { pids, via } = await findScreenrecordPids(serial)
  if (!pids.length) {
    return { sent: 0, diag: 'pidof/ps 均未找到 screenrecord 进程（via=' + via + '）' }
  }
  let sent = 0
  const fails = []
  for (const pid of pids) {
    const r = await run('adb.exe', ['-s', serial, 'shell', 'kill', '-2', pid]).catch(() => null)
    if (r && r.code === 0) sent++
    else fails.push('kill ' + pid + ' exit=' + (r ? r.code : 'ERR'))
  }
  const diag = 'via=' + via + ' pids=' + pids.join(',') + ' SIGINT sent=' + sent + '/' + pids.length + (fails.length ? ' fail:' + fails.join(';') : '')
  // 等设备完成 moov 写入，宁可多等也别 pull 半截文件
  await new Promise((r) => setTimeout(r, 1500))
  return { sent, diag }
}

function startSegment() {
  if (!recActive || recStopping || !recSerial) return
  recSegIndex += 1
  const segNo = String(recSegIndex).padStart(3, '0')
  recLocalName = 'screenrecord_' + recRunId + '_seg' + segNo + '.mp4'
  recDevicePath = '/sdcard/adbtool_rec_seg' + segNo + '.mp4'
  // 同名设备文件可能来自上次会话，先清掉，避免 pull 到旧段
  run('adb.exe', ['-s', recSerial, 'shell', 'rm', '-f', recDevicePath]).catch(() => {})
  const args = ['-s', recSerial, 'shell', 'screenrecord', '--time-limit', String(recSeconds), recDevicePath]
  recChild = spawn(resolveTool('adb.exe'), args, { windowsHide: true })
  recChild.on('error', (e) => {
    console.error('[media] screenrecord spawn 失败:', e)
    pushRecordEvent(MEDIA_RECORD_ERROR, { serial: recSerial, text: 'spawn: ' + e.message })
  })
  recChild.once('close', (code) => { enqueueRecord(() => onSegmentEnd(code)) })
  // 兜底：--time-limit 在个别设备无效时，超时后主动 SIGINT
  if (recWatchdog) clearTimeout(recWatchdog)
  recWatchdog = setTimeout(() => {
    if (recActive && !recStopping) {
      pushRecordEvent(MEDIA_RECORD_SEGMENT, { serial: recSerial, index: recSegIndex, phase: 'watchdog' })
      signalStopRecord(recSerial).catch(() => {})
    }
  }, recSeconds * 1000 + WATCHDOG_EXTRA_MS)
  pushRecordEvent(MEDIA_RECORD_SEGMENT, { serial: recSerial, index: recSegIndex, phase: 'started' })
}

// 段结束（自动到点或人为 SIGINT）：pull 当前段 -> 删设备文件 -> 启下一段。
// 不以 recActive 为守卫 —— 用户停止时 recActive 已置 false，但当前段仍必须 pull。
async function onSegmentEnd(code) {
  if (!recDevicePath || !recSerial || !recOutputDir) return
  if (recWatchdog) { clearTimeout(recWatchdog); recWatchdog = null }
  if (code !== 0 && code !== null) {
    pushRecordEvent(MEDIA_RECORD_ERROR, { serial: recSerial, text: '第 ' + recSegIndex + ' 段 screenrecord 退出码 ' + code })
  }
  const dev = recDevicePath
  const local = path.join(recOutputDir, recLocalName)
  const pull = await run('adb.exe', ['-s', recSerial, 'pull', dev, local]).catch((e) => ({ code: -1, err: e.message }))
  if (pull.code === 0) {
    recFailStreak = 0
    if (!recSegFiles.includes(local)) recSegFiles.push(local)
    pushRecordEvent(MEDIA_RECORD_SEGMENT, { serial: recSerial, index: recSegIndex, phase: 'saved', path: local, files: [...recSegFiles] })
  } else {
    recFailStreak += 1
    pushRecordEvent(MEDIA_RECORD_ERROR, { serial: recSerial, text: '第 ' + recSegIndex + ' 段 pull 失败：' + (pull.err || pull.code) })
  }
  await run('adb.exe', ['-s', recSerial, 'shell', 'rm', '-f', dev]).catch(() => {})
  // 连续两段失败（典型为设备断连）：自动停，避免无限切段刷 adb 命令
  if (recFailStreak >= 2) {
    recActive = false
    recStopping = true
    if (recWatchdog) { clearTimeout(recWatchdog); recWatchdog = null }
    pushRecordEvent(MEDIA_RECORD_ERROR, { serial: recSerial, text: '连续 2 段失败，已自动停止录屏' })
    pushRecordEvent(MEDIA_RECORD_SEGMENT, { serial: recSerial, index: recSegIndex, phase: 'stopped', files: [...recSegFiles] })
    return
  }
  if (!recActive || recStopping) return   // 用户已停止：收尾，不再启下一段
  startSegment()
}

async function recordStart({ serial, outputDir, runId, segmentSeconds } = {}) {
  if (!serial) throw new Error('serial 必填')
  if (recActive) throw new Error('已有进行中的录屏')
  if (!outputDir) throw new Error('outputDir 必填')
  fs.mkdirSync(outputDir, { recursive: true })
  // 环境变量优先（便于短时验证多段），其次 IPC 参数，最后默认 170
  const pick = (n) => Number.isFinite(n) && n >= 5 && n <= 170 ? Math.floor(n) : 0
  recSeconds = pick(Number(process.env.ADBPP_RECORD_SEGMENT_SEC)) || pick(Number(segmentSeconds)) || DEFAULT_SEGMENT_SECONDS
  recSerial = serial
  recOutputDir = outputDir
  recRunId = runId || 'run'
  recSegIndex = 0
  recSegFiles = []
  recFailStreak = 0
  recActive = true
  recStopping = false
  enqueueRecord(() => startSegment())
  return { dir: outputDir, segmentSeconds: recSeconds }
}

async function recordStop() {
  if (!recActive && !recSerial) throw new Error('没有进行中的录屏')
  const serial = recSerial
  recStopping = true
  recActive = false
  if (recWatchdog) { clearTimeout(recWatchdog); recWatchdog = null }
  const sig = await signalStopRecord(serial)
  pushRecordEvent(MEDIA_RECORD_SEGMENT, { serial, index: recSegIndex, phase: 'sigint', diag: sig.diag })
  // 等当前段 close：onSegmentEnd 会被 enqueue 并 pull，最多等 5 秒
  if (recChild && recChild.exitCode === null && !recChild.killed) {
    await new Promise((resolve) => {
      let done = false
      const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve() } }
      const timer = setTimeout(finish, 5000)
      recChild.once('close', finish)
    })
  }
  // close 超时 = SIGINT 未生效（进程还在录）：再补一轮，仍超时就明确告知文件可能损坏，别让用户以为能播
  if (recChild && recChild.exitCode === null && !recChild.killed) {
    const retry = await signalStopRecord(serial)
    pushRecordEvent(MEDIA_RECORD_ERROR, { serial, text: 'SIGINT 未生效（' + retry.diag + '），screenrecord 仍在录制，本次文件可能不完整' })
    try { recChild.kill() } catch {}
  }
  await recQueue
  // 兜底：close 事件丢失或 recQueue 里 pull 失败时，这里再试一次当前段
  if (recDevicePath && recSerial) {
    const local = path.join(recOutputDir, recLocalName)
    if (!recSegFiles.includes(local)) {
      const pull = await run('adb.exe', ['-s', recSerial, 'pull', recDevicePath, local]).catch(() => null)
      if (pull && pull.code === 0) recSegFiles.push(local)
    }
    await run('adb.exe', ['-s', recSerial, 'shell', 'rm', '-f', recDevicePath]).catch(() => {})
  }
  if (recChild) { try { recChild.kill() } catch {} recChild = null }
  const result = { files: [...recSegFiles], dir: recOutputDir, segments: recSegFiles.length }
  // 清槽位：异常路径也必须清，否则下次 stop 会对旧设备/旧目录操作
  recSerial = null; recOutputDir = ''; recRunId = ''; recDevicePath = ''; recLocalName = ''
  recSegIndex = 0; recSegFiles = []; recFailStreak = 0; recActive = false; recStopping = false
  pushRecordEvent(MEDIA_RECORD_SEGMENT, { serial, index: result.segments, phase: 'stopped', files: result.files })
  return result
}

// 应用退出：只发 SIGINT 让设备端写 moov，来不及 pull 也不留损坏文件；不参与 3 秒兜底竞速。
export function stopAllRecordings() {
  if (!recActive) return Promise.resolve()
  recStopping = true
  recActive = false
  if (recWatchdog) { clearTimeout(recWatchdog); recWatchdog = null }
  return signalStopRecord(recSerial || '')
}

export function registerMediaIpc(win) {
  recWinRef = win || null
  // 截图：adb exec-out screencap -p -> 二进制直写文件
  ipcMain.handle(MEDIA_SCREENSHOT, async (_e, { serial, outPath }) => {
    if (!serial || !outPath) throw new Error('serial 与 outPath 必填')
    const p = spawn(resolveTool('adb.exe'), ['-s', serial, 'exec-out', 'screencap', '-p'], { windowsHide: true })
    const chunks = []
    p.stdout.on('data', (d) => chunks.push(d))
    // 必须监听 error：adb.exe 缺失时 spawn 会 emit 'error'，无监听器会抛未捕获异常拖垮主进程
    const code = await new Promise((resolve, reject) => {
      p.on('error', reject)
      p.on('close', resolve)
    })
    if (code !== 0) throw new Error('screencap 失败，exit=' + code)
    fs.writeFileSync(outPath, Buffer.concat(chunks))
    return outPath
  })

  // 预览专用：adb exec-out screencap -p -> PNG Buffer -> base64 data URL，全程内存不落盘
  ipcMain.handle(MEDIA_SCREENSHOT_MEMORY, async (_e, { serial }) => {
    if (!serial) throw new Error('serial 必填')
    const p = spawn(resolveTool('adb.exe'), ['-s', serial, 'exec-out', 'screencap', '-p'], { windowsHide: true })
    const chunks = []
    p.stdout.on('data', (d) => chunks.push(d))
    // 必须监听 error：adb.exe 缺失时 spawn 会 emit 'error'，无监听器会抛未捕获异常拖垮主进程
    const code = await new Promise((resolve, reject) => {
      p.on('error', reject)
      p.on('close', resolve)
    })
    if (code !== 0) throw new Error('screencap 失败，exit=' + code)
    return 'data:image/png;base64,' + Buffer.concat(chunks).toString('base64')
  })

  // 预览右键「截图导出」：把渲染侧当前内存帧（PNG data URL）写到用户选定路径。仅此用户主动动作落盘；预览展示全程不写文件
  ipcMain.handle(MEDIA_EXPORT_PREVIEW, async (_e, { dataUrl, outPath }) => {
    if (!dataUrl || !outPath) throw new Error('dataUrl 与 outPath 必填')
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
    if (!m) throw new Error('预览帧数据不是合法的 PNG data URL')
    await fs.promises.writeFile(outPath, Buffer.from(m[1], 'base64'))
    return outPath
  })

  // 预览右键「复制图片」/ 悬停图片 Ctrl+C：把当前内存帧 PNG data URL 写入系统剪贴板，全程不落盘
  ipcMain.handle(MEDIA_COPY_PREVIEW, async (_e, { dataUrl }) => {
    if (!dataUrl) throw new Error('dataUrl 必填')
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
    if (!m) throw new Error('预览帧数据不是合法的 PNG data URL')
    const img = nativeImage.createFromDataURL(dataUrl)
    if (img.isEmpty()) throw new Error('预览帧解码失败，剪贴板未写入')
    clipboard.writeImage(img)
    return true
  })

  // 截图到指定目录（按文件名落盘，连续截图用）：主进程建目录、拼完整路径、screencap 直写文件
  ipcMain.handle(MEDIA_SCREENSHOT_TO_DIR, async (_e, { serial, dir, name }) => {
    if (!serial || !dir || !name) throw new Error('serial / dir / name 必填')
    fs.mkdirSync(dir, { recursive: true })
    const outPath = path.join(dir, name)
    const p = spawn(resolveTool('adb.exe'), ['-s', serial, 'exec-out', 'screencap', '-p'], { windowsHide: true })
    const chunks = []
    p.stdout.on('data', (d) => chunks.push(d))
    // 必须监听 error：adb.exe 缺失时 spawn 会 emit 'error'，无监听器会抛未捕获异常拖垮主进程
    const code = await new Promise((resolve, reject) => {
      p.on('error', reject)
      p.on('close', resolve)
    })
    if (code !== 0) throw new Error('screencap 失败，exit=' + code)
    fs.writeFileSync(outPath, Buffer.concat(chunks))
    return outPath
  })

  // 录屏开始：按 outputDir + runId 自动分段，每段 screenrecord --time-limit 收尾后 pull 并续下一段
  ipcMain.handle(MEDIA_RECORD_START, async (_e, payload) => recordStart(payload || {}))

  // 录屏停止：停当前段、收齐所有已落盘段，返回 { files, dir, segments }
  ipcMain.handle(MEDIA_RECORD_STOP, async () => recordStop())
}
