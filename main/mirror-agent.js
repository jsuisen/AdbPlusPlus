// 设备端 agent：能力探测 / 随包二进制部署 / 进程启停 / adb forward 生命周期。
// 全部 adb 调用经 tools.run（参数数组 spawn，不拼 shell 字符串）；serial 由上层校验。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { run, resolveTool, getResourcesDir } from './tools.js'

const ADB = 'adb.exe'
const ABSTRACT_MINICAP = 'localabstract:minicap'
const ABSTRACT_MINITOUCH = 'localabstract:minitouch'

// 探测设备能力：SDK / ABI / 显示尺寸 / 朝向。
// Android shell 输出带 CRLF，所有 getprop 结果必须去 \r。
export async function probeDevice(serial) {
  const api = (await adbOut(serial, ['shell', 'getprop', 'ro.build.version.sdk'])).trim()
  const abi = (await adbOut(serial, ['shell', 'getprop', 'ro.product.cpu.abi'])).trim()
  if (!/^\d+$/.test(api)) throw new Error('MIRROR_SDK_UNKNOWN')
  if (!abi || /[^\w-]/.test(abi)) throw new Error('MIRROR_ABI_UNKNOWN')
  const n = Number(api)
  // 用户裁定 2026-12-14：API 20 放弃；API 19 走 minicap；API ≥21 统一走 scrcpy 独立窗口。
  // 理由：scrcpy 走 MediaCodec 编码，能绕开 minicap 抓 layer stack 0 的视频 overlay 黑块；
  // 且 scrcpy 官方最低 API21，覆盖 21..28 与 ≥29 全段，收敛为单栈。
  if (n === 20) throw new Error('UNSUPPORTED_WEAR')
  if (n < 19) throw new Error('UNSUPPORTED_API_LOW')
  const needsScrcpy = n >= 21

  const size = await probeDisplaySize(serial)
  const orientation = await probeOrientation(serial)
  return { api: n, abi, displayW: size.w, displayH: size.h, orientation, needsScrcpy }
}

async function adbOut(serial, args, timeoutMs = 6000) {
  const r = await run(ADB, ['-s', serial, ...args], { timeoutMs })
  if (r.code !== 0) throw new Error('ADB_FAILED:' + args.join(' '))
  return r.out
}

async function probeDisplaySize(serial) {
  // `wm size` 输出如 "Physical size: 1280x720" + "Override size: 1920x1080"。
  // minicap 要的是「当前显示尺寸」，override 优先。
  // 现场（TX3 Mini / API25）实测 wm size 偶发超过 6s 被杀 → 超时放宽到 12s，
  // 再失败则回退 dumpsys display 的 mOverrideDisplayInfo/mBaseDisplayInfo real 字段。
  let out = ''
  try { out = await adbOut(serial, ['shell', 'wm', 'size'], 12000) } catch { /* 慢设备/老设备可能无 wm */ }
  const override = /Override size:\s*(\d+)x(\d+)/.exec(out)
  const physical = /Physical size:\s*(\d+)x(\d+)/.exec(out)
  let m = override || physical
  if (m) return { w: Number(m[1]), h: Number(m[2]), source: override ? 'wm-override' : 'wm-physical' }

  // 回退：dumpsys display。优先 mOverrideDisplayInfo 的 real W x H（与 wm override 同义），
  // 其次 mBaseDisplayInfo 的 real，最后 DisplayViewport logicalFrame 右/下边界。
  let dump = ''
  try { dump = await adbOut(serial, ['shell', 'dumpsys', 'display'], 15000) } catch { /* 交给最终报错 */ }
  const overrideInfo = /mOverrideDisplayInfo=DisplayInfo\{[^}]*?real\s+(\d+)\s+x\s+(\d+)/.exec(dump)
  const baseInfo = /mBaseDisplayInfo=DisplayInfo\{[^}]*?real\s+(\d+)\s+x\s+(\d+)/.exec(dump)
  const viewport = /logicalFrame=Rect\(0,\s*0\s*-\s*(\d+),\s*(\d+)\)/.exec(dump)
  m = overrideInfo || baseInfo || viewport
  if (m) return { w: Number(m[1]), h: Number(m[2]), source: overrideInfo ? 'dumpsys-override' : (baseInfo ? 'dumpsys-base' : 'dumpsys-viewport') }

  throw new Error('MIRROR_SIZE_UNKNOWN')
}

async function probeOrientation(serial) {
  // minicap -P 的 orientation 用「度」表示。user_rotation 返回 0..3，乘 90。
  // 拿不到就回退 0（横屏机顶盒绝大多数为 0），不因朝向探测失败阻断整个会话。
  try {
    const out = await adbOut(serial, ['shell', 'settings', 'get', 'system', 'user_rotation'])
    const v = Number(out.trim())
    if (Number.isFinite(v) && v >= 0 && v <= 3) return v * 90
  } catch { /* 回退 0 */ }
  return 0
}

// 随包资源（按 API 选二进制集）：
//   API ≥21：resources/mirror/<abi>/{minicap,minitouch}        —— DeviceFarmer 2.7.4/1.3.3（NDK r29，目标 Android 21+）
//   API ≤20：resources/mirror-legacy/<abi>/{minicap,minitouch} —— openstf 2.3.0/1.2.0（NDK r15，目标 Android 14，兼容 4.4）
//   minicap.so 统一：resources/mirror/minicap-so/android-<api>/<abi>/minicap.so（按设备 SDK 选）
// 原因：NDK r29 产物依赖 atof / __strncpy_chk2 等符号，Android 4.4 的 bionic 无此符号，link 失败。
export function resolveMirrorResources(abi, api) {
  const base = path.join(getResourcesDir(), 'mirror')
  const useLegacy = Number(api) <= 20
  const binBase = useLegacy ? path.join(getResourcesDir(), 'mirror-legacy') : base
  const binDir = path.join(binBase, abi)
  const minicap = path.join(binDir, 'minicap')
  const minitouch = path.join(binDir, 'minitouch')
  const so = path.join(base, 'minicap-so', 'android-' + api, abi, 'minicap.so')
  const missing = [minicap, minitouch, so].filter((p) => !fs.existsSync(p))
  if (missing.length) {
    const e = new Error('MIRROR_RESOURCE_MISSING')
    e.paths = missing
    e.api = api
    e.tier = useLegacy ? 'legacy' : 'modern'
    throw e
  }
  return { minicap, minitouch, so, tier: useLegacy ? 'legacy' : 'modern' }
}

// push 三个二进制到设备会话目录，chmod 755。目录名含 sessionId，多会话互不覆盖。
export async function deployAgent(session) {
  const res = resolveMirrorResources(session.abi, session.api)
  const remote = '/data/local/tmp/adbpp_' + session.sessionId
  const steps = [
    ['shell', 'mkdir', '-p', remote],
    ['push', res.minicap, remote + '/minicap'],
    ['push', res.minitouch, remote + '/minitouch'],
    ['push', res.so, remote + '/minicap.so'],
    ['shell', 'chmod', '755', remote + '/minicap', remote + '/minitouch']
  ]
  for (const args of steps) {
    const r = await run(ADB, ['-s', session.serial, ...args], { timeoutMs: 15000 })
    if (r.code !== 0) throw new Error('MIRROR_DEPLOY_FAILED:' + args[0])
  }
  session.remoteDir = remote
  return remote
}

// 启动设备端进程。spawn adb shell 保持前台连接；进程句柄留 session 供 stop 时 kill。
// minicap 的 -P 参数格式：{realW}x{realH}@{virtualW}x{virtualH}/{orientation}
export function launchMinicap(session, orientation) {
  const remote = session.remoteDir
  const sizeArg = session.displayW + 'x' + session.displayH + '@' + session.displayW + 'x' + session.displayH + '/' + orientation
  const args = ['-s', session.serial, 'shell', 'LD_LIBRARY_PATH=' + remote, remote + '/minicap', '-P', sizeArg]
  const child = spawn(resolveTool(ADB), args, { windowsHide: true })
  child.on('error', () => {})   // 必须有监听器，adb 缺失时不拖垮主进程
  return child
}

export function launchMinitouch(session) {
  const remote = session.remoteDir
  const args = ['-s', session.serial, 'shell', remote + '/minitouch']
  const child = spawn(resolveTool(ADB), args, { windowsHide: true })
  child.on('error', () => {})
  return child
}

// adb forward：PC 端 port 映射到设备 abstract socket。
export async function addForward(serial, port, name) {
  const abstract = name === 'minitouch' ? ABSTRACT_MINITOUCH : ABSTRACT_MINICAP
  const r = await run(ADB, ['-s', serial, 'forward', 'tcp:' + port, abstract], { timeoutMs: 6000 })
  if (r.code !== 0) throw new Error('MIRROR_FORWARD_FAILED:' + name)
}

export async function removeForward(serial, port) {
  if (!port) return
  try { await run(ADB, ['-s', serial, 'forward', '--remove', 'tcp:' + port], { timeoutMs: 4000 }) } catch {}
}

// 杀设备端进程 + 删会话目录。精确路径，禁止宽通配。
export async function cleanupAgent(session) {
  const remote = session.remoteDir
  if (remote) {
    // kill 只针对本会话 PID（来自协议头），不 pkill 全局名，避免误杀其他会话
    for (const pid of [session.minicapPid, session.minitouchPid]) {
      if (Number.isInteger(pid) && pid > 0) {
        try { await run(ADB, ['-s', session.serial, 'shell', 'kill', String(pid)], { timeoutMs: 3000 }) } catch {}
      }
    }
    try { await run(ADB, ['-s', session.serial, 'shell', 'rm', '-rf', remote], { timeoutMs: 4000 }) } catch {}
  }
  for (const child of [session.minicapChild, session.minitouchChild]) {
    if (child && !child.killed) { try { child.kill() } catch {} }
  }
}
