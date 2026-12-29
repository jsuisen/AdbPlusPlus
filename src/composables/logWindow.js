// 日志窗口虚拟滚动纯逻辑（无 Vue 依赖，可单测）：
//   - 行高估计（字体/行高/换行/注释多行）
//   - 行高 + 前缀偏移模型同步（新日志追加、缓冲头部裁剪、过滤/换设备整表重建）
//   - 可视窗口区间计算（顶部/底部占位高度撑出完整滚动高度）
//
// 背景：日志窗口此前把过滤后的所有行一次性塞进 DOM（硬上限 3000 行）。
// 超过 3000 行时首屏同步建树 + 每批日志全量 patch 会把渲染主线程占满导致窗口未响应。
// 现在只挂载视口附近的行，其余行用上下占位块撑出滚动高度，DOM 量级与总行数解耦。

// 可视化窗口阈值：行数不超过该值时全量渲染（与历史行为完全一致，不产生占位块）
export const LOG_VIRTUAL_MIN = 800
// 视口上下各预挂载的行数（给键盘逐行移动 / 方向键 / 选区留出缓冲）
export const LOG_OVERSCAN = 150
// 窗口复用保护带：可视区距离已挂载窗口边缘不足这么多行时才重新计算窗口，
// 避免每滚一行就重建一次行列表（正常浏览时窗口每滑过百余行才切换一次）
export const LOG_REUSE_GUARD = 24
// 正在编辑的注释行最多允许跨多少行强制保留在窗口内（防止滚太远把输入框卸载掉）
export const LOG_PIN_MAX_SPAN = 1200

// 单行日志的基准行高：字号 × 行高倍数 + 上下 padding(1px+1px)
export function estimateBaseHeight(font) {
  const size = Number(font && font.size) || 12
  const lh = Number(font && font.lineHeight) || 1.4
  return size * lh + 2
}

// 日志行换行模式下的近似字符数（按等宽字体 0.6em/字符估算；仅为未测量行的初值，挂载后会实测修正）
export function estimateLogTextLen(row) {
  const msg = row && row.msg ? String(row.msg).length : 0
  const tag = row && row.tag ? String(row.tag).length : 0
  // 前缀（日期时间 / pid-tid / 包名 / 级别 / tag）粗略长度
  return msg + tag + 28
}

// 估算单行高度。ctx: { base, lineHeight, fontSize, wrap, charsPerLine }
// base = 实测校准后的「单行日志实际高度」（含 padding）；多行按每增一行加 lineHeight 估算。
export function estimateRowHeight(row, ctx) {
  const base = ctx && ctx.base > 0 ? ctx.base : 18.8
  const lineHeight = ctx && ctx.lineHeight > 0 ? ctx.lineHeight : Math.max(1, base - 2)
  const fontSize = ctx && ctx.fontSize > 0 ? ctx.fontSize : 12
  const charsPerLine = ctx && ctx.charsPerLine > 0 ? ctx.charsPerLine : 0
  if (!row) return base
  if (row.kind === 'note') {
    // .note-line 始终 pre-wrap（与换行开关无关），按显式换行与宽度折行估算
    const parts = String(row.text || '').split('\n')
    let lines = 0
    for (let i = 0; i < parts.length; i++) {
      const len = parts[i].length
      lines += (charsPerLine > 0 ? Math.max(1, Math.ceil(len / charsPerLine)) : 1)
    }
    if (lines < 1) lines = 1
    // .note-line 的 min-height: 1.2em
    return Math.max(fontSize * 1.2 + 2, base + (lines - 1) * lineHeight)
  }
  let lines = 1
  if (ctx && ctx.wrap && charsPerLine > 0) {
    lines = Math.max(1, Math.ceil(estimateLogTextLen(row) / charsPerLine))
  }
  return base + (lines - 1) * lineHeight
}

// 由行高数组构造前缀偏移（长度 n+1，offsets[0] = 0）
export function buildOffsets(heights) {
  const n = heights.length
  const offsets = new Float64Array(n + 1)
  let acc = 0
  for (let i = 0; i < n; i++) {
    acc += heights[i]
    offsets[i + 1] = acc
  }
  return offsets
}

// 同步行高模型：
//   prev = { ids, heights, measured } | null
//   正常日志流只有尾部追加 / 头部裁剪，按首尾 id 对齐复用已测量行高；
//   过滤条件变化等无法对齐时按 id 映射保留同 id 行高，新行用 estimateFn 估算。
// 返回新的 { ids, heights, measured, offsets, total }。
export function syncRowMetrics(prev, rows, estimateFn) {
  const n = rows.length
  const ids = new Array(n)
  const heights = new Array(n)
  const measured = new Uint8Array(n)
  const prevIds = prev && prev.ids ? prev.ids : []
  const prevN = prevIds.length
  let aligned = false
  if (prevN > 0 && n > 0) {
    let shift = -1
    if (prevIds[0] === rows[0].id) shift = 0
    else {
      for (let i = 1; i < prevN; i++) {
        if (prevIds[i] === rows[0].id) { shift = i; break }
      }
    }
    if (shift >= 0) {
      const overlap = Math.min(prevN - shift, n)
      aligned = true
      for (let j = 0; j < overlap; j++) {
        if (prevIds[shift + j] !== rows[j].id) { aligned = false; break }
      }
      if (aligned) {
        for (let j = 0; j < overlap; j++) {
          ids[j] = rows[j].id
          heights[j] = prev.heights[shift + j]
          measured[j] = prev.measured[shift + j]
        }
        for (let j = overlap; j < n; j++) {
          ids[j] = rows[j].id
          heights[j] = estimateFn(rows[j])
        }
      }
    }
  }
  if (!aligned) {
    const map = new Map()
    if (prevN > 0) for (let i = 0; i < prevN; i++) map.set(prevIds[i], i)
    for (let j = 0; j < n; j++) {
      const id = rows[j].id
      ids[j] = id
      const oi = map.get(id)
      if (oi !== undefined) {
        heights[j] = prev.heights[oi]
        measured[j] = prev.measured[oi]
      } else {
        heights[j] = estimateFn(rows[j])
        measured[j] = false
      }
    }
  }
  const offsets = buildOffsets(heights)
  return { ids, heights, measured, offsets, total: offsets[n] }
}

// 重算 [fromIndex, n] 的前缀偏移（只在行高实测变化时调用）
export function recomputeOffsets(metrics, fromIndex) {
  const n = metrics.heights.length
  let acc = fromIndex <= 0 ? 0 : metrics.offsets[fromIndex]
  for (let i = fromIndex; i < n; i++) {
    acc += metrics.heights[i]
    metrics.offsets[i + 1] = acc
  }
  metrics.total = metrics.offsets[n]
}

// 应用实测行高：updates = [{ index, height }]；返回 { changed, first }
export function applyMeasuredHeights(metrics, updates) {
  let changed = false
  let first = metrics.heights.length
  for (const u of updates) {
    const i = u.index
    if (!(i >= 0 && i < metrics.heights.length)) continue
    if (!(u.height > 0)) continue
    const diff = Math.abs(metrics.heights[i] - u.height)
    if (metrics.measured[i]) {
      if (diff <= 0.01) continue
    } else {
      metrics.measured[i] = 1
      if (diff <= 0.01) continue
    }
    metrics.heights[i] = u.height
    changed = true
    if (i < first) first = i
  }
  if (changed) recomputeOffsets(metrics, first)
  return { changed, first }
}

// 按内容坐标 y 查找所在行号（offsets 单调递增；y 越界时钳到首/末行）
export function findIndexAtOffset(offsets, y) {
  const n = offsets.length - 1
  if (n <= 0) return 0
  if (!(y > 0)) return 0
  if (y >= offsets[n]) return n - 1
  let lo = 0
  let hi = n - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (offsets[mid] <= y) lo = mid
    else hi = mid - 1
  }
  return lo
}

// 计算挂载窗口：
//   n <= allThreshold 时全量渲染（占位为 0）；
//   否则取可视区 [first, last]，向上下各扩 overscan 行；
//   pinIndex（正在编辑的注释行）若距可视区不太远则一并扩进窗口。
// 返回 { start, end, topPad, bottomPad, first, last }，其中 first/last 为可视区行号（供窗口复用判断）。
export function calcWindowRange(opts) {
  const offsets = opts.offsets
  const n = offsets.length - 1
  if (n <= 0) return { start: 0, end: 0, topPad: 0, bottomPad: 0, first: 0, last: -1 }
  const total = opts.total
  const allThreshold = opts.allThreshold ?? LOG_VIRTUAL_MIN
  if (n <= allThreshold) return { start: 0, end: n, topPad: 0, bottomPad: 0, first: 0, last: n - 1 }
  const viewportHeight = Math.max(1, opts.viewportHeight || 0)
  const overscan = opts.overscan ?? LOG_OVERSCAN
  const maxScroll = Math.max(0, total - viewportHeight)
  let top = Number.isFinite(opts.scrollTop) ? opts.scrollTop : 0
  if (top < 0) top = 0
  if (top > maxScroll) top = maxScroll
  const first = findIndexAtOffset(offsets, top)
  const last = findIndexAtOffset(offsets, top + viewportHeight)
  let start = Math.max(0, first - overscan)
  let end = Math.min(n, last + 1 + overscan)
  const pinIndex = opts.pinIndex ?? -1
  if (pinIndex >= 0 && pinIndex < n) {
    const pinMaxSpan = opts.pinMaxSpan ?? LOG_PIN_MAX_SPAN
    if (pinIndex < start && (end - pinIndex) <= pinMaxSpan) start = pinIndex
    else if (pinIndex >= end && (pinIndex - start + 1) <= pinMaxSpan) end = pinIndex + 1
  }
  return {
    start,
    end,
    topPad: offsets[start],
    bottomPad: total - offsets[end],
    first,
    last
  }
}
