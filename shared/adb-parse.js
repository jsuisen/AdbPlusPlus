// adb 输出解析纯函数：主进程与单测共用，避免在 main/adb.js 里藏不可测的正则。
import { decodeUnicodeEscapes } from './text.js'

// dumpsys activity services 中提取 ServiceRecord 的 包名/类名。
// 组件类名可含多级包路径（如 /com.android.providers.media.fuse.ExternalStorageServiceImpl），
// 第二段必须允许点号，否则会截断成 /com。$ 兼容内部类名。
export function parseServiceComponents(txt) {
  const set = new Set()
  if (typeof txt !== 'string') return []
  for (const ln of txt.split(/\r?\n/)) {
    if (!ln.includes('ServiceRecord')) continue
    const m = /(\b[\w.]+)\/(\.?[\w.$]+)/.exec(ln)
    if (m) set.add(m[1] + '/' + m[2])
  }
  return [...set]
}

// 从一行结构化标记里提取 pkg/component。只认明确标记，绝不扫描任意 "a/b"：
// 否则 ProcessRecord 的 /u0a47、base.apk 路径的 /com 都会被误当组件。
// 支持 ActivityRecord{... pkg/.Comp ...}、topResumedActivity=...、mActivityComponent=、
// cmp=...、mCurrentFocus=Window{... pkg/.Comp ...} 等形态。
const COMPONENT_RE = /(?:^|[\s{=])([a-zA-Z0-9_.]+)\/([.a-zA-Z0-9_$]+)/g

function componentFromLine(ln) {
  // 明确标记才进入候选，整段文本里其它 "x/y" 一律忽略
  if (!/ActivityRecord|topResumedActivity|ResumedActivity|mResumedActivity|mFocusedActivity|mFocusedApp|mCurrentFocus|mActivityComponent|cmp=|Hist\s+#/.test(ln)) return null
  COMPONENT_RE.lastIndex = 0
  const m = COMPONENT_RE.exec(ln)
  if (!m) return null
  const pkg = m[1]
  const comp = m[2]
  // 包名必须含点且不是纯资源 id；组件须以 . 开头或本身含点（.Launcher / com.x.Foo）
  if (!pkg.includes('.') || pkg === 'id' || pkg === 'android') return null
  if (!comp.startsWith('.') && !comp.includes('.')) return null
  return pkg + '/' + comp
}

// dumpsys activity activities / top 输出中提取前台 Activity（pkg/.Activity），去重。
// 前台项从明确的前台标记行取；列表只收结构化 ActivityRecord 行，避免路径/UID 误匹配。
export function parseActivities(raw) {
  const txt = decodeUnicodeEscapes(raw)
  if (typeof txt !== 'string') return { resumed: '', topResumedActivity: '', list: [] }
  const lines = txt.split(/\r?\n/)
  // 前台项按可信度分层：topResumedActivity 是 Android 12+ 明确的「当前恢复」Activity，
  // 优先于 mCurrentFocus / 覆盖层窗口（锁屏、SystemUI 弹层）和旧版 ResumedActivity。
  // 单独暴露 topResumedActivity 供「锁定顶层包」使用；resumed 保持旧行为兼容其它调用方。
  let resumed = ''
  let topResumedActivity = ''
  for (const ln of lines) {
    if (!/topResumedActivity/.test(ln)) continue
    const c = componentFromLine(ln)
    if (c) { topResumedActivity = c; break }
  }
  const resumedMarker = /ResumedActivity|mResumedActivity|mFocusedActivity|mFocusedApp|mCurrentFocus/
  for (const ln of lines) {
    if (!resumedMarker.test(ln)) continue
    const c = componentFromLine(ln)
    if (c) { resumed = c; break }
  }

  const set = new Set()
  for (const ln of lines) {
    // 只从 ActivityRecord 行收，ProcessRecord/baseDir/Intent 里的 x/y 不碰
    if (!ln.includes('ActivityRecord')) continue
    const c = componentFromLine(ln)
    if (c) set.add(c)
  }
  const list = [...set]
  const best = topResumedActivity || resumed
  list.sort((a, b) => {
    if (a === best) return -1
    if (b === best) return 1
    return a.localeCompare(b)
  })
  return { resumed, topResumedActivity, list }
}

// dumpsys window 的 mCurrentFocus 行提取前台组件：Window{... pkg/.Comp ...}。
// 旧正则 [^\s}]+ 会把 Window{hash 一起吞掉（{ 不在排除集里）。
export function parseForegroundWindow(raw) {
  const txt = decodeUnicodeEscapes(raw)
  if (typeof txt !== 'string') return ''
  for (const ln of txt.split(/\r?\n/)) {
    if (!ln.includes('mCurrentFocus')) continue
    COMPONENT_RE.lastIndex = 0
    const m = COMPONENT_RE.exec(ln)
    if (m && m[1].includes('.') && (m[2].startsWith('.') || m[2].includes('.'))) return m[1] + '/' + m[2]
  }
  return ''
}
