// 日志窗口虚拟滚动（窗口化渲染）行为层：
//   - 维护行高/偏移模型（新日志追加、过滤/切设备、换行/字体变化）
//   - 依据滚动位置计算挂载窗口 [start, end) 与上下占位高度，撑出完整滚动高度
//   - 挂载后实测行高并校正偏移；保持锚点行（顶部可见行）或底部跟随，避免跳动
//   - 为查找跳转 / 注释聚焦提供「把指定行滚入并挂载」的能力
// DOM 仍是 .logview 作为唯一滚动容器，内部为「顶部占位 + 窗口行 + 底部占位 + 尾部留白」。
import { watch, nextTick, onBeforeUnmount } from 'vue'
import { autoscroll, editingNoteId, logEl, logFmt, logFont, logWinBottomPad, logWinEnd, logWinStart, logWinTopPad, mergedView, wrapLines } from './state'
import { LOG_OVERSCAN, LOG_PIN_MAX_SPAN, LOG_REUSE_GUARD, LOG_VIRTUAL_MIN, applyMeasuredHeights, buildOffsets, calcWindowRange, estimateBaseHeight, estimateRowHeight, syncRowMetrics } from './logWindow'

let metrics = null
let baseHeight = estimateBaseHeight(logFont)
let measureScheduled = false
let indexCacheMetrics = null
let indexCacheMap = null
let resizeObserver = null
let lastClientWidth = 0

function makeEstimateCtx(base) {
  const el = logEl.value
  const size = Number(logFont.size) || 12
  const lhFactor = Number(logFont.lineHeight) || 1.4
  const lineHeight = size * lhFactor
  let charsPerLine = 0
  if (el) {
    const width = Math.max(40, (el.clientWidth || 0) - 16)
    charsPerLine = Math.max(6, Math.floor(width / Math.max(1, size * 0.6)))
  }
  return { base, lineHeight, fontSize: size, wrap: !!wrapLines.value, charsPerLine }
}

function makeEstimateFn(base = baseHeight) {
  const ctx = makeEstimateCtx(base)
  return (row) => estimateRowHeight(row, ctx)
}

function clearIndexCache() {
  indexCacheMetrics = null
  indexCacheMap = null
}

function syncModelWithRows(rows) {
  metrics = syncRowMetrics(metrics, rows, makeEstimateFn())
  clearIndexCache()
}

function resetMetricsEstimates(rows) {
  const n = rows.length
  const est = makeEstimateFn()
  const ids = new Array(n)
  const heights = new Array(n)
  const measured = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    ids[i] = rows[i].id
    heights[i] = est(rows[i])
  }
  const offsets = buildOffsets(heights)
  metrics = { ids, heights, measured, offsets, total: offsets[n] }
  clearIndexCache()
}

// 按 id 查当前显示行下标（用于查找跳转 / 注释定位）；缓存随行模型更新失效
export function findRowIndexById(id) {
  if (!metrics) return -1
  if (indexCacheMetrics !== metrics) {
    const map = new Map()
    const ids = metrics.ids
    for (let i = 0; i < ids.length; i++) map.set(ids[i], i)
    indexCacheMetrics = metrics
    indexCacheMap = map
  }
  const v = indexCacheMap.get(id)
  return v === undefined ? -1 : v
}

function updatePadsFromMetrics() {
  if (!metrics) return
  const n = metrics.ids.length
  const s = Math.min(Math.max(0, logWinStart.value), n)
  const e = Math.min(Math.max(s, logWinEnd.value), n)
  const top = n > LOG_VIRTUAL_MIN ? metrics.offsets[s] : 0
  const bottom = n > LOG_VIRTUAL_MIN ? metrics.total - metrics.offsets[e] : 0
  if (Math.abs(logWinTopPad.value - top) > 0.01) logWinTopPad.value = top
  if (Math.abs(logWinBottomPad.value - bottom) > 0.01) logWinBottomPad.value = bottom
}

// 以 DOM 实际几何取视口顶部可见行作为锚点（返回 { id, offset }：行顶相对视口顶部的偏移）。
// 不用行高模型反推：新挂载窗口上方的行可能还是估算高度（尤其换行模式），反推会把锚点落错行。
function captureViewAnchor(el) {
  const er = el.getBoundingClientRect()
  const viewTop = er.top + el.clientTop
  const nodes = el.querySelectorAll('.logline, .note-line')
  for (let i = 0; i < nodes.length; i++) {
    const nr = nodes[i].getBoundingClientRect()
    if (nr.bottom > viewTop + 0.5) {
      const id = nodes[i].getAttribute('data-log-id')
      if (!id) continue
      return { id, offset: nr.top - viewTop }
    }
  }
  return null
}

// 行高模型更新后，为锚点行计算对应的新 scrollTop（内容坐标 = 顶部 padding + 行偏移）
function scrollTopForAnchor(el, anchor) {
  const idx = findRowIndexById(anchor.id)
  if (idx < 0) return null
  const h = metrics.heights[idx] || 1
  let offset = anchor.offset
  // 行顶部已滚出视口（负值）：最多允许滚到该行底部前 1px
  if (offset < -(h - 1)) offset = -(h - 1)
  const padTop = (typeof window !== 'undefined' && window.getComputedStyle)
    ? (parseFloat(window.getComputedStyle(el).paddingTop) || 0)
    : 0
  const target = padTop + metrics.offsets[idx] - offset
  if (target < 0) return 0
  // 不按 metrics.total - clientHeight 钳上界：真实滚动高度含 .logview 上下 padding 与底部 tail 留白，
  // 否则滚到底部时会把 scrollTop 往回钳约一个 tail 高度导致跳动；超界由浏览器按真实 scrollHeight 收敛。
  return target
}

// 计算并落地窗口范围；forcedScrollTop 用于程序化跳转时按目标位置直接求窗口
function applyWindow(forcedScrollTop = null) {
  const rows = mergedView.value
  const n = rows.length
  if (!metrics || metrics.ids.length !== n) syncModelWithRows(rows)
  const el = logEl.value
  if (!el) {
    if (logWinStart.value !== 0) logWinStart.value = 0
    if (logWinEnd.value !== 0) logWinEnd.value = 0
    if (logWinTopPad.value !== 0) logWinTopPad.value = 0
    if (logWinBottomPad.value !== 0) logWinBottomPad.value = 0
    return
  }
  if (!n) {
    let changed0 = false
    if (logWinStart.value !== 0) { logWinStart.value = 0; changed0 = true }
    if (logWinEnd.value !== 0) { logWinEnd.value = 0; changed0 = true }
    if (logWinTopPad.value !== 0) { logWinTopPad.value = 0; changed0 = true }
    if (logWinBottomPad.value !== 0) { logWinBottomPad.value = 0; changed0 = true }
    void changed0
    return
  }
  const vh = el.clientHeight || 0
  let st
  if (forcedScrollTop !== null) st = forcedScrollTop
  else if (autoscroll.value) st = Math.max(0, metrics.total - vh)
  else st = el.scrollTop
  const pinIdx = editingNoteId.value ? findRowIndexById(editingNoteId.value) : -1
  const r = calcWindowRange({
    offsets: metrics.offsets,
    total: metrics.total,
    scrollTop: st,
    viewportHeight: vh,
    overscan: LOG_OVERSCAN,
    allThreshold: LOG_VIRTUAL_MIN,
    pinIndex: pinIdx,
    pinMaxSpan: LOG_PIN_MAX_SPAN
  })
  let start = r.start
  let end = r.end
  // 窗口复用：当前窗口仍完整覆盖可视区并留有保护带时不重建行列表（避免随滚动逐行重渲染）
  if (n > LOG_VIRTUAL_MIN) {
    const cs = logWinStart.value
    const ce = logWinEnd.value
    if (cs >= 0 && ce <= n && cs < ce) {
      const guard = LOG_REUSE_GUARD
      const covers = cs <= r.first && ce >= r.last + 1 &&
        (cs === 0 || cs <= r.first - guard) &&
        (ce === n || ce >= r.last + 1 + guard)
      const pinOk = pinIdx < 0 || (pinIdx >= cs && pinIdx < ce)
      if (covers && pinOk) { start = cs; end = ce }
    }
  }
  const topPad = n > LOG_VIRTUAL_MIN ? metrics.offsets[start] : 0
  const bottomPad = n > LOG_VIRTUAL_MIN ? metrics.total - metrics.offsets[end] : 0
  let changed = false
  if (logWinStart.value !== start) { logWinStart.value = start; changed = true }
  if (logWinEnd.value !== end) { logWinEnd.value = end; changed = true }
  if (Math.abs(logWinTopPad.value - topPad) > 0.01) { logWinTopPad.value = topPad; changed = true }
  if (Math.abs(logWinBottomPad.value - bottomPad) > 0.01) { logWinBottomPad.value = bottomPad; changed = true }
  if (changed) scheduleMeasure()
}

function scheduleMeasure() {
  if (measureScheduled) return
  measureScheduled = true
  nextTick(() => {
    measureScheduled = false
    measureMountedRows()
  })
}

// 实测当前挂载窗口内尚未测量的行高，校正行高模型与占位高度
function measureMountedRows() {
  const el = logEl.value
  const rows = mergedView.value
  if (!el || !metrics || metrics.ids.length !== rows.length) return
  const n = rows.length
  if (!n || n <= LOG_VIRTUAL_MIN) return
  const start = logWinStart.value
  const end = Math.min(logWinEnd.value, n)
  if (end <= start) return
  const nodes = el.querySelectorAll('.logline, .note-line')
  if (!nodes.length) return
  const wrap = !!wrapLines.value
  const updates = []
  let calibrated = null
  for (let k = 0; k < nodes.length && start + k < end; k++) {
    const idx = start + k
    if (metrics.measured[idx]) continue
    const node = nodes[k]
    if (!node || node.getAttribute('data-log-id') !== metrics.ids[idx]) continue
    const h = node.getBoundingClientRect().height
    if (!(h > 0)) continue
    if (!wrap && rows[idx].kind !== 'note' && !/\n/.test(String(rows[idx].msg || '')) && calibrated === null) calibrated = h
    updates.push({ index: idx, height: h })
  }
  // 锚点需在行高变化前按 DOM 实际几何捕获（顶部可见行 + 行内偏移）
  const anchor = !autoscroll.value ? captureViewAnchor(el) : null
  let baseChanged = false
  if (calibrated !== null && Math.abs(calibrated - baseHeight) > 0.01) {
    // 以实测单行日志高度校准基准行高，未测量行全部按新基准重估（避免 2 万行累积误差）
    baseHeight = calibrated
    const est = makeEstimateFn(baseHeight)
    for (let i = 0; i < n; i++) if (!metrics.measured[i]) metrics.heights[i] = est(rows[i])
    const offsets = buildOffsets(metrics.heights)
    metrics.offsets = offsets
    metrics.total = offsets[n]
    baseChanged = true
  }
  const res = applyMeasuredHeights(metrics, updates)
  if (!baseChanged && !res.changed) return
  updatePadsFromMetrics()
  if (autoscroll.value) {
    nextTick(() => {
      const e = logEl.value
      if (e && autoscroll.value) {
        if (Math.abs(e.scrollHeight - e.clientHeight - e.scrollTop) > 0.5) e.scrollTop = e.scrollHeight
        applyWindow()
      }
    })
    return
  }
  if (anchor) {
    const newTop = scrollTopForAnchor(el, anchor)
    if (newTop !== null) {
      if (Math.abs(newTop - el.scrollTop) > 0.5) {
        applyWindow(newTop)
        nextTick(() => {
          const e = logEl.value
          if (e) {
            if (Math.abs(e.scrollTop - newTop) > 0.5) e.scrollTop = newTop
            applyWindow(newTop)
          }
        })
      } else {
        applyWindow()
      }
      return
    }
  }
  applyWindow()
}

// 换行 / 字体 / 宽度变化导致全量行高改变：按估算重建行高，再按顶部可见行恢复位置
function relayoutHeights() {
  const rows = mergedView.value
  if (!rows.length) { applyWindow(); return }
  const el = logEl.value
  if (!el) { resetMetricsEstimates(rows); return }
  const anchor = !autoscroll.value && metrics && metrics.ids.length === rows.length ? captureViewAnchor(el) : null
  resetMetricsEstimates(rows)
  if (autoscroll.value) {
    applyWindow()
    nextTick(() => {
      const e = logEl.value
      if (e && autoscroll.value) {
        if (Math.abs(e.scrollHeight - e.clientHeight - e.scrollTop) > 0.5) e.scrollTop = e.scrollHeight
        applyWindow()
      }
      scheduleMeasure()
    })
    return
  }
  if (anchor) {
    const target = scrollTopForAnchor(el, anchor)
    if (target !== null) {
      applyWindow(target)
      nextTick(() => {
        const e = logEl.value
        if (e) {
          if (Math.abs(e.scrollTop - target) > 0.5) e.scrollTop = target
          applyWindow(target)
        }
        scheduleMeasure()
      })
      return
    }
  }
  applyWindow()
  scheduleMeasure()
}

// 滚动事件（或外部状态变化）后按当前滚动位置同步窗口
export function syncLogWindow() {
  applyWindow()
}

// 注释文本/编辑态变化后使该行高度失效，下一帧实测修正
export function invalidateLogRowHeight(id) {
  if (!metrics) return
  const idx = findRowIndexById(id)
  if (idx < 0) return
  metrics.measured[idx] = 0
  scheduleMeasure()
}

// 将指定行滚入视口并确保已挂载，返回对应 DOM 行（找不到返回 null）
export async function revealLogRowById(id) {
  const el = logEl.value
  if (!el) return null
  const rows = mergedView.value
  if (!rows.length) return null
  if (!metrics || metrics.ids.length !== rows.length) syncModelWithRows(rows)
  const idx = findRowIndexById(id)
  if (idx < 0) return null
  const sel = '[data-log-id="' + String(id).replace(/"/g, '\\"') + '"]'
  const findNode = () => el.querySelector(sel)
  let node = findNode()
  if (!node) {
    const vh = el.clientHeight || 0
    const h = metrics.heights[idx] || baseHeight
    const maxScroll = Math.max(0, metrics.total - vh)
    let target = metrics.offsets[idx] - Math.max(0, (vh - h) / 2)
    if (target < 0) target = 0
    if (target > maxScroll) target = maxScroll
    el.scrollTop = target
    applyWindow(target)
    await nextTick()
    node = findNode()
    if (!node) {
      // 兜底：强制窗口包含目标行（跨度过大时以目标行为中心重开窗口）
      let s = Math.min(logWinStart.value, idx)
      let e = Math.max(logWinEnd.value, idx + 1)
      if (e - s > LOG_PIN_MAX_SPAN) { s = Math.max(0, idx - 20); e = Math.min(rows.length, idx + 21) }
      logWinStart.value = s
      logWinEnd.value = e
      logWinTopPad.value = metrics.offsets[s]
      logWinBottomPad.value = metrics.total - metrics.offsets[e]
      await nextTick()
      node = findNode()
    }
  } else {
    scheduleMeasure()
  }
  return node
}

function detachResize() {
  if (resizeObserver) { resizeObserver.disconnect(); resizeObserver = null }
}

function onViewResize() {
  const el = logEl.value
  if (!el) return
  const w = el.clientWidth || 0
  if (w !== lastClientWidth) {
    lastClientWidth = w
    if (wrapLines.value) { relayoutHeights(); return }
  }
  applyWindow()
}

export function useLogWindow() {
  watch(mergedView, (rows) => {
    syncModelWithRows(rows)
    applyWindow()
    if (autoscroll.value && logEl.value) {
      nextTick(() => {
        const e = logEl.value
        if (e && autoscroll.value) {
          if (Math.abs(e.scrollHeight - e.clientHeight - e.scrollTop) > 0.5) e.scrollTop = e.scrollHeight
          applyWindow()
        }
      })
    }
  }, { immediate: true })

  watch(autoscroll, (on) => { if (on) applyWindow() })

  watch(logEl, (el) => {
    detachResize()
    if (!el) { applyWindow(); return }
    lastClientWidth = el.clientWidth || 0
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => { onViewResize() })
      resizeObserver.observe(el)
    }
    if (mergedView.value.length) {
      if (wrapLines.value) relayoutHeights()
      else { applyWindow(); scheduleMeasure() }
    }
  })

  watch(wrapLines, () => { relayoutHeights() })

  // 日志格式字段变化会改变行文本长度，换行模式下影响折行高度
  watch(() => [logFmt.date, logFmt.pid, logFmt.pkg, logFmt.tag].join(''), () => {
    if (wrapLines.value) relayoutHeights()
  })

  // 正在编辑的注释行需要尽量保留在挂载窗口内（输入框失去 DOM 会被卸载）
  watch(editingNoteId, () => { applyWindow() })

  watch(() => [logFont.size, logFont.family, logFont.bold, logFont.lineHeight].join('\u0000'), () => {
    baseHeight = estimateBaseHeight(logFont)
    relayoutHeights()
  })

  onBeforeUnmount(() => { detachResize() })

  return { syncLogWindow }
}
