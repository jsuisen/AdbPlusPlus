// 共享状态：logcat 域（日志缓冲与分桶 / 过滤 computed / 快筛 / 查找窗口 / 注释 / 自动保存 / 日志格式）
import { ref, reactive, computed } from 'vue'
import { t } from '@/i18n'
import { activeLogSerial } from './devices.js'
import { cfg } from './core.js'
import { escapeRegExp, LEVEL_PRI, matchLogLine, sortPkgs } from '../shared.js'

// 内存中保留的日志行下限（单设备）：无论 maxRender 设多小，日志缓冲至少保留这么多行
// （供注释锚定、过滤切换后回看等；实际缓冲上限见 logBufferLimit，随 maxRender 放大）。
export const MAX_BUFFER = 50000

// 数据窗口上限（过滤后截取尾部参与显示的行数）；可被配置 maxRender 覆盖（见设置-通用）。
// 日志窗口已改为「窗口化/虚拟渲染」：仅把视口附近的行挂载到 DOM，DOM 行数与 maxRender 解耦，
// 因此该值只决定可回看的过滤后历史行数，不再决定 DOM 规模。
export const DEFAULT_MAX_RENDER = 20000
// 数据窗口硬上限：面向其他用户开放到 1 亿行（实际可用行数受物理内存与浏览器布局坐标上限约束，
// 界面与本文件均建议不超过 10 万行）。运行时内存缓冲会随 maxRender 放大到同量级（见 logBufferLimit）。
export const MAX_RENDER_HARD_CAP = 100000000
// 推荐上限：普通使用建议不超过 10 万行（用于文案/校验提示，不是硬限制）
export const MAX_RENDER_RECOMMENDED = 100000

// 生效的渲染窗口长度：配置值经上下界收敛（与旧实现一致，允许测试用极小值如 3 行）
export const effectiveMaxRender = computed(() => {
  const raw = Number(cfg.value.maxRender)
  const v = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MAX_RENDER
  return Math.min(Math.round(v), MAX_RENDER_HARD_CAP)
})

// 渲染层单设备日志缓冲上限：至少 MAX_BUFFER，配置调大时同步放大，
// 否则 maxRender 超过缓冲上限的部分只是无效配置
export const logBufferLimit = computed(() => Math.max(MAX_BUFFER, effectiveMaxRender.value))

// 多设备并行：日志/运行状态/进程列表全部按 serial 分桶
export const logsMap = reactive({})   // serial -> 设备日志行数组
// 用户注释（仅新增，不修改/不删除设备日志，类比 AS Logcat）：serial -> [{ id, kind:'note', text, anchorId, editing }]
// anchorId 锚定到某条设备日志的 id，决定注释插入位置；锚定的设备行被缓冲截断则注释落到末尾
export const notesMap = reactive({})
export const scrollPosMap = {}        // serial -> 日志滚动位置（切换设备时按设备记忆 / 恢复）
export let _logSeq = 0
export const nextLogId = () => 'l_' + (++_logSeq)
export let _noteSeq = 0
export const nextNoteId = () => 'n_' + (++_noteSeq)
export const runningMap = reactive({}) // serial -> 是否采集中
export const logErrMap = reactive({})  // serial -> 错误信息
export const procsMap = reactive({})   // serial -> 进程列表
export const procsLoading = reactive({}) // serial -> 进程列表是否正在拉取（下拉显示「加载中」，避免空白误导）

export const LOG_FILTER_DEFAULTS = () => ({ level: 'D', pkg: '', tag: '', tagWhole: false, regex: false, text: '', autoscroll: true, wrap: false, byPkg: false, lockTopPkg: false })

// 「锁定顶层包」轮询 adb:activities 的间隔：前台 App 切换未必伴随 proc:changed
export const TOP_PKG_POLL_MS = 2000

export const _logFilter = reactive({})   // serial -> 过滤状态对象

// 过滤状态按 serial 惰性创建：state 层的过滤 computed 写入与 logcat 采集侧共用
export function ensureLogFilter(serial) {
  if (serial && !_logFilter[serial]) _logFilter[serial] = LOG_FILTER_DEFAULTS()
  return _logFilter[serial]
}

// 读时回落默认（不创建，避免 computed 副作用）；写时按当前查看设备落地
export const levelFilter = computed({
  get: () => (activeLogSerial.value && _logFilter[activeLogSerial.value] ? _logFilter[activeLogSerial.value].level : 'D'),
  set: (v) => { const s = activeLogSerial.value; if (s) ensureLogFilter(s).level = v }
})

export const tagFilter = computed({
  get: () => (activeLogSerial.value && _logFilter[activeLogSerial.value] ? _logFilter[activeLogSerial.value].tag : ''),
  set: (v) => { const s = activeLogSerial.value; if (s) ensureLogFilter(s).tag = v }
})

// 「全词匹配」：勾选后 Tag 过滤从「包含」改为「完全等于」（仍忽略大小写）
export const tagWholeWord = computed({
  get: () => (activeLogSerial.value && _logFilter[activeLogSerial.value] ? !!_logFilter[activeLogSerial.value].tagWhole : false),
  set: (v) => { const s = activeLogSerial.value; if (s) ensureLogFilter(s).tagWhole = !!v }
})

export const textFilter = computed({
  get: () => (activeLogSerial.value && _logFilter[activeLogSerial.value] ? _logFilter[activeLogSerial.value].text : ''),
  set: (v) => { const s = activeLogSerial.value; if (s) ensureLogFilter(s).text = v }
})

export const autoscroll = computed({
  get: () => (activeLogSerial.value && _logFilter[activeLogSerial.value] ? _logFilter[activeLogSerial.value].autoscroll : true),
  set: (v) => { const s = activeLogSerial.value; if (s) ensureLogFilter(s).autoscroll = v }
})

export const wrapLines = computed({
  get: () => (activeLogSerial.value && _logFilter[activeLogSerial.value] ? _logFilter[activeLogSerial.value].wrap : false),
  set: (v) => { const s = activeLogSerial.value; if (s) ensureLogFilter(s).wrap = v }
})

export const regexFilter = computed({
  get: () => (activeLogSerial.value && _logFilter[activeLogSerial.value] ? _logFilter[activeLogSerial.value].regex : false),
  set: (v) => { const s = activeLogSerial.value; if (s) ensureLogFilter(s).regex = v }
})

export const selectedProc = computed({
  get: () => (activeLogSerial.value && _logFilter[activeLogSerial.value] ? _logFilter[activeLogSerial.value].pkg : ''),
  set: (v) => { const s = activeLogSerial.value; if (s) ensureLogFilter(s).pkg = v }
})

// 「按包名过滤」勾选框：勾选时下拉值为去重后的基础包名（覆盖多进程 APK 全部进程），默认不勾选
export const procFilterByPkg = computed({
  get: () => (activeLogSerial.value && _logFilter[activeLogSerial.value] ? !!_logFilter[activeLogSerial.value].byPkg : false),
  set: (v) => { const s = activeLogSerial.value; if (s) ensureLogFilter(s).byPkg = !!v }
})

// 「锁定顶层包」勾选框：勾选后「包名进程」下拉跟随当前前台 App（resumed 包名）；按设备独立，默认不勾选
export const lockTopPkg = computed({
  get: () => (activeLogSerial.value && _logFilter[activeLogSerial.value] ? !!_logFilter[activeLogSerial.value].lockTopPkg : false),
  set: (v) => { const s = activeLogSerial.value; if (s) ensureLogFilter(s).lockTopPkg = !!v }
})

// 最近一次轮询到的顶层包名（按设备），供工具栏展示与变化判定；非响应式的轮询句柄由 useLogcat 管理
export const topPkgMap = reactive({})   // serial -> 当前顶层包名（含 :suffix 则去掉后缀）

// 勾选「锁定顶层包」前的手动过滤值（按设备）。锁定期间 selectedProc 被顶层包占用，
// 取消锁定时用它恢复用户手动选择（采集流始终不动）。
// byPkg 也一并记住：applyTopPkg 在快照缺失时会切到包名模式，解锁需还原用户原来的模式。
export const manualProcMap = reactive({})   // serial -> { pkg, byPkg }（锁定前的手动过滤）

export const procs = computed(() => procsMap[activeLogSerial.value] || [])

// 下拉可选值：按 procFilterByPkg 切换「进程名」与「包名」两种模式；排序沿用原 sortPkgs 规则（android./com.android. 置底 + 字典序）
export const procOptions = computed(() => {
  const list = procsMap[activeLogSerial.value] || []
  if (procFilterByPkg.value) {
    // 包名模式：取基础包名（去冒号后缀）去重，每个 App 仅一项；多选该 App 即命中其全部进程（含 :remote 等私有进程）
    const bases = [...new Set(list.map((p) => p.pkg.split(':')[0]))]
    return sortPkgs(bases.map((b) => ({ pkg: b }))).map((b) => ({ key: 'b_' + b.pkg, value: b.pkg, label: b.pkg }))
  }
  // 进程名模式（原行为）：每条进程一项，值为完整进程名（含 :suffix）
  return sortPkgs(list).map((p) => ({ key: 'p_' + p.pid, value: p.pkg, label: p.pkg + '(' + p.pid + ')' }))
})

export const pidPkgMap = computed(() => {
  const m = {}
  for (const p of (procsMap[activeLogSerial.value] || [])) m[String(p.pid)] = p.pkg
  return m
})

export const logEl = ref(null)

export const editingNoteId = ref(null)

// 基于已 import 的本地绑定转发：displayLogs 内也要用 LEVEL_PRI，
// 若写成 `export { LEVEL_PRI } from '../shared.js'` 则不会创建本地绑定，运行时抛 ReferenceError。
export { LEVEL_PRI }

// 正则编译结果单独缓存：displayLogs 每 200ms 重算一次，不该在 computed 体内反复 new RegExp。
// 非法正则返回 null，保持「不过滤」的原有语义。
const textFilterRe = computed(() => {
  const txt = textFilter.value.trim()
  if (!txt || !regexFilter.value) return null
  try { return new RegExp(txt, 'i') } catch { return null }
})

// displayLogs 增量过滤缓存：源数组每 200ms 追加一批，对 50000 行全量 filter 会打满渲染主线程。
// 按「上一批最后一行 id」从尾部定位新行，只过滤增量；过滤条件 / 设备 / 进程映射变化时整表重建。
// 缓存是普通对象，不进 Vue 依赖；响应式追踪仍落在 logsMap / 过滤 ref / cfg 上。
const displayCache = { serial: '', key: '', pidMapRef: null, lastId: '', rows: [] }

export const displayLogs = computed(() => {
  const serial = activeLogSerial.value
  const arr = logsMap[serial] || []
  const lvl = levelFilter.value
  // 合并模式：工具栏只剩关键字框，隐藏的 Tag 条件不得继续参与过滤。
  const merged = !!cfg.value.mergeTagKeywordFilter
  const tag = merged ? '' : tagFilter.value.trim().toLowerCase()
  const tagWhole = merged ? false : tagWholeWord.value
  const txt = textFilter.value.trim()
  const regex = regexFilter.value
  const pkg = selectedProc.value
  const byPkg = procFilterByPkg.value
  // 必须无条件取 pidMap：关键字过滤已扩展为「正文 / Tag / PID→包名」三处匹配，
  // 即使没有选中进程过滤，也要能把窗口里显示的 /package 段纳入关键字命中。
  // pidMap 的引用变化会经 displayCache.pidMapRef 比对触发整表重建。
  const pidMap = pidPkgMap.value
  // 只有快照整体为空（首次拉取失败/尚未回来）才降级保行；快照里有任何应用进程时，
  // 查不到映射的日志行（典型是 system_server）必须丢弃，否则选中进程后仍混入别的进程日志。
  const allowUnknownPid = !!pkg && !!pidMap && Object.keys(pidMap).length === 0
  const maxRender = effectiveMaxRender.value
  const key = [merged ? '1' : '0', lvl, tag, tagWhole ? '1' : '0', txt, regex ? '1' : '0', pkg, byPkg ? '1' : '0', allowUnknownPid ? '1' : '0'].join('\u0000')
  const ctx = {
    hasLvl: !!lvl, lvlPri: LEVEL_PRI[lvl],
    tag, tagWhole: !!tagWhole,
    txt: txt.toLowerCase(), re: regex ? textFilterRe.value : null,
    txtMatchTag: merged,
    pkg, byPkg: !!byPkg, pidMap, allowUnknownPid
  }

  // 从尾部向前找上一批最后一行：新增行都追加在尾部，正常只需走一个 batch 的长度。
  // 找不到即视为换设备 / 清空 / 条件变化，走整表重建。
  let start = -1
  if (displayCache.serial === serial && displayCache.key === key && displayCache.pidMapRef === pidMap) {
    const last = displayCache.lastId
    if (!last && !arr.length) start = 0
    else if (last) {
      for (let i = arr.length - 1; i >= 0; i--) { if (arr[i].id === last) { start = i + 1; break } }
    }
  }
  if (start < 0) {
    const rows = []
    for (let i = 0; i < arr.length; i++) if (matchLogLine(arr[i], ctx)) rows.push(arr[i])
    displayCache.serial = serial
    displayCache.key = key
    displayCache.pidMapRef = pidMap
    displayCache.lastId = arr.length ? arr[arr.length - 1].id : ''
    displayCache.rows = rows
  } else if (start < arr.length) {
    for (let i = start; i < arr.length; i++) if (matchLogLine(arr[i], ctx)) displayCache.rows.push(arr[i])
    displayCache.lastId = arr[arr.length - 1].id
  }
  // rows 只增不减会无界增长：按渲染层缓冲上限（随 maxRender 放大）裁掉旧行，不影响尾部 maxRender 窗口
  const bufLimit = logBufferLimit.value
  if (displayCache.rows.length > bufLimit) displayCache.rows.splice(0, displayCache.rows.length - bufLimit)
  const rows = displayCache.rows
  // 关键：增量命中必须返回「新数组引用」。rows 是普通数组且被 displayCache 长期持有，
  // 当命中行数 < maxRender 时旧实现返回同一 rows 引用，Vue 的 computed 判定值未变化，
  // 不会通知 mergedView / 模板重渲染 —— 表现为窄过滤（如 ait_）下后续新日志「始终为空」，
  // 直到清空再填过滤条件改变 key 触发整表重建、换了引用才刷新。
  // slice() 在命中行数 <= maxRender 时复制整个数组（上限受 logBufferLimit 约束，大 maxRender 时按配置放大），
  // 行数 > maxRender 时只复制尾部窗口，代价可控。
  return rows.length > maxRender ? rows.slice(rows.length - maxRender) : rows.slice()
})

export const mergedView = computed(() => {
  const dev = displayLogs.value
  const notes = notesMap[activeLogSerial.value] || []
  if (!notes.length) return dev
  // 按 anchorId 建索引，避免对每行都遍历全部注释（原来是 O(n·m)）
  const byAnchor = new Map()
  for (const n of notes) {
    if (!byAnchor.has(n.anchorId)) byAnchor.set(n.anchorId, [])
    byAnchor.get(n.anchorId).push(n)
  }
  const placed = new Set()
  const out = []
  for (const l of dev) {
    out.push(l)
    const hit = byAnchor.get(l.id)
    if (hit) for (const n of hit) { out.push(n); placed.add(n.id) }
  }
  // 注释锚定到具体日志行：该行滚出显示窗口（尾部 maxRender 截断 / 缓冲截断）后，
  // 注释应随之一并滚出视野，不能再补到末尾 —— 否则回车新增的空白行会「残留」在底部不再上移。
  // 只有 __tail__ 锚点（日志为空时插入，没有对应日志行）仍显示在末尾。
  // 注释本体仍在 notesMap / 自动落盘 / 导出中，滚出视图不等于丢失。
  for (const n of notes) if (!placed.has(n.id) && n.anchorId === '__tail__') out.push(n)
  return out
})

export const currentRunning = computed(() => !!runningMap[activeLogSerial.value])

export const currentLogErr = computed(() => logErrMap[activeLogSerial.value] || '')

// ---------- 快筛：Tag 快速过滤 ----------
export const qfOpen = ref(false)

export const qfTags = ref([])

export const qfAllChecked = computed(() => qfTags.value.length > 0 && qfTags.value.every((t) => t.checked))

export const qfSearch = ref('')

export const qfTagsFiltered = computed(() => {
  const q = qfSearch.value.trim().toLowerCase()
  if (!q) return qfTags.value
  return qfTags.value.filter((t) => t.tag.toLowerCase().includes(q))
})

// ---------- 自动写日志（异步落盘，按设备分文件） ----------
export const autoLog = ref(false)          // 设置开关：是否自动写日志
export const autoLogBufMap = reactive({}) // serial -> 待写入行的文本缓冲（已 fmtLineOf 格式化）
export const autoLogMeta = {}             // serial -> { day, ts, path }（非响应式，仅日期滚动用）

// ---------- 日志格式 ----------
export const logFmt = reactive({ date: true, pid: true, pkg: true, tag: true })

export const fmtModalOpen = ref(false)

export const fmtDraft = reactive({ date: true, pid: true, pkg: true, tag: true })

export const SAMPLE_LOG = { date: '2018-02-07', time: '06:16:28.555', pid: 123, tid: 456, pkg: 'com.android.sample', level: 'I', tag: 'SampleTag', msg: 'This is a sample message' }

export const exampleText = computed(() => {
  const segs = []
  if (fmtDraft.date) segs.push(SAMPLE_LOG.date + ' ' + SAMPLE_LOG.time)
  let ident = ''
  if (fmtDraft.pid) ident = `${SAMPLE_LOG.pid}-${SAMPLE_LOG.tid}`
  if (fmtDraft.pkg) ident += (fmtDraft.pid ? '/' : '') + SAMPLE_LOG.pkg
  if (ident) segs.push(ident)
  const pre = segs.join(' ') + (segs.length ? ' ' : '')
  const post = (fmtDraft.tag ? '/' + SAMPLE_LOG.tag : '') + ':' + SAMPLE_LOG.msg
  return pre + SAMPLE_LOG.level + post
})

// ---------- 日志区右键菜单 ----------
export const ctxMenu = reactive({ visible: false, x: 0, y: 0, text: '', all: false })

// ---------- 查找窗口 ----------
export const findOpen = ref(false)

export const findEl = ref(null)

export const findTargetInput = ref(null)

export const findDraft = reactive({
  target: '',            // 查找目标
  backward: false,       // 反向查找：反转「查找上一个 / 下一个」的方向
  wholeWord: false,      // 全词匹配（普通模式按 \b 包裹，即只命中独立单词）
  matchCase: false,      // 匹配大小写
  wrap: true,            // 循环查找：到头后从另一端继续
  mode: 'normal',        // 'normal' 普通 | 'regex' 正则表达式
  dotAll: false,         // 正则模式下 . 是否匹配换行符
  transparent: false,    // 透明度开关
  transMode: 'blur',     // 'blur' 失去焦点后 | 'always' 始终
  transValue: 90         // 不透明度百分比 20~100
})

export const findHistory = ref([])

export const findSnap = ref(null)

export const findIndex = ref(-1)

export const findBox = ref('')

export const findFocused = ref(false)

export const findPos = reactive({ x: 40, y: 90, ready: false })

export const findSize = reactive({ w: 660, h: 0 })

export const findPattern = computed(() => {
  const t = findDraft.target
  if (!t) return { re: null, err: '' }
  try {
    const flags = (findDraft.matchCase ? '' : 'i') + 'g' + (findDraft.mode === 'regex' && findDraft.dotAll ? 's' : '')
    const body = findDraft.mode === 'regex'
      ? t
      : (findDraft.wholeWord ? '\\b' + escapeRegExp(t) + '\\b' : escapeRegExp(t))
    return { re: new RegExp(body, flags), err: '' }
  } catch (e) {
    return { re: null, err: t('err.invalidRegex') + e.message }
  }
})

export const findPatternError = computed(() => findPattern.value.err)

export const findMatches = computed(() => {
  const p = findPattern.value
  const snap = findSnap.value
  const out = []
  if (!p.re || !snap) return out
  for (const ln of snap.lines) {
    let li = 0
    p.re.lastIndex = 0
    let m
    while ((m = p.re.exec(ln.text)) !== null) {
      out.push({ lineId: ln.id, li: li++, start: m.index, end: m.index + m[0].length })
      if (m[0] === '') p.re.lastIndex++    // 零长度匹配：强制前进，避免死循环
      if (out.length > 200000) break       // 极端情况（如 .* 之类）兜底封顶
    }
    if (out.length > 200000) break
  }
  return out
})

export const findHitsByLine = computed(() => {
  const m = new Map()
  for (const h of findMatches.value) {
    let a = m.get(h.lineId)
    if (!a) { a = []; m.set(h.lineId, a) }
    a.push({ start: h.start, end: h.end, li: h.li })
  }
  return m
})

export const findCur = computed(() => findMatches.value[findIndex.value] || null)

export const findWinStyle = computed(() => {
  let op = 1
  if (findDraft.transparent) {
    const v = Math.min(100, Math.max(20, Number(findDraft.transValue) || 100)) / 100
    op = findDraft.transMode === 'always' ? v : (findFocused.value ? 1 : v)
  }
  const s = { left: findPos.x + 'px', top: findPos.y + 'px', opacity: op, width: findSize.w + 'px' }
  if (findSize.h) s.height = findSize.h + 'px'
  return s
})

// 查找命中高亮样式（设置-日志搜索可配）：以 CSS 变量形式下发到 logview，
// 红框颜色/粗细作用于 .find-hit/.find-cur 的 outline，整行高亮作用于 .find-line 背景。
export const findHighlightVars = computed(() => ({
  '--find-outline-color': cfg.value.findOutlineColor || '#d9483b',
  '--find-outline-width': (Number(cfg.value.findOutlineWidth) || 2) + 'px',
  '--find-line-bg': cfg.value.findLineBg || '#fff3c4'
}))

export let _noteSaveTimers = {}
