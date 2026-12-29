// 日志窗口虚拟滚动纯逻辑单测：行高估算 / 偏移模型同步 / 实测校正 / 窗口区间计算。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  LOG_OVERSCAN,
  LOG_VIRTUAL_MIN,
  applyMeasuredHeights,
  buildOffsets,
  calcWindowRange,
  estimateBaseHeight,
  estimateRowHeight,
  estimateLogTextLen,
  findIndexAtOffset,
  syncRowMetrics
} from '../src/composables/logWindow.js'

const logRow = (id, msg = 'hello', tag = 'T') => ({ id, kind: 'log', msg, tag })
const noteRow = (id, text = '') => ({ id, kind: 'note', text, anchorId: 'l_1' })

test('estimateBaseHeight：字号 × 行高倍数 + 上下 padding', () => {
  assert.equal(estimateBaseHeight({ size: 12, lineHeight: 1.4 }), 12 * 1.4 + 2)
  assert.equal(estimateBaseHeight({}), 12 * 1.4 + 2)
})

test('estimateRowHeight：单行基准高度可被实测校准值驱动', () => {
  const ctx = { base: 20, lineHeight: 16, fontSize: 12, wrap: false, charsPerLine: 80 }
  assert.equal(estimateRowHeight(logRow('l_1'), ctx), 20)
  // 校准 base 后，未测量行跟着变化（旧的 lines*lineHeight+2 写法会忽略 base）
  const ctx2 = { ...ctx, base: 24 }
  assert.equal(estimateRowHeight(logRow('l_1'), ctx2), 24)
})

test('estimateRowHeight：换行模式按字符数折行累加行高', () => {
  const ctx = { base: 20, lineHeight: 16, fontSize: 12, wrap: true, charsPerLine: 10 }
  // 文本长度 = msg(0) + tag(1) + 28 = 29 → ceil(29/10) = 3 行
  assert.equal(estimateLogTextLen(logRow('l_1', '', 'T')), 29)
  assert.equal(estimateRowHeight(logRow('l_1', '', 'T'), ctx), 20 + 2 * 16)
  // 不换行时始终按单行估算
  assert.equal(estimateRowHeight(logRow('l_1', '', 'T'), { ...ctx, wrap: false }), 20)
})

test('estimateRowHeight：注释行按显式换行与宽度折行，且不小于 min-height', () => {
  const ctx = { base: 20, lineHeight: 16, fontSize: 12, wrap: false, charsPerLine: 10 }
  assert.equal(estimateRowHeight(noteRow('n_1', ''), ctx), 20)
  // 两行显式换行 → 20 + 16；min-height = 12*1.2+2 = 16.4 不占优
  assert.equal(estimateRowHeight(noteRow('n_1', 'a\nb'), ctx), 36)
  // 单行超宽折行（15 字符 / 10 每行 → 2 行）
  assert.equal(estimateRowHeight(noteRow('n_1', 'a'.repeat(15)), ctx), 36)
  // min-height 兜底：base 很小且 fontSize 大时用字号下限
  assert.equal(estimateRowHeight(noteRow('n_1', ''), { ...ctx, base: 5, lineHeight: 4, fontSize: 20 }), 20 * 1.2 + 2)
})

test('buildOffsets：前缀和偏移数组', () => {
  const offsets = buildOffsets([10, 20, 30])
  assert.deepEqual(Array.from(offsets), [0, 10, 30, 60])
  assert.deepEqual(Array.from(buildOffsets([])), [0])
})

test('syncRowMetrics：首次构建 + 尾部追加复用已测行高', () => {
  const estimateFn = (r) => r.h
  const rows1 = [{ id: 'a', h: 10 }, { id: 'b', h: 12 }]
  const m1 = syncRowMetrics(null, rows1, estimateFn)
  assert.deepEqual(m1.ids, ['a', 'b'])
  assert.deepEqual(m1.heights, [10, 12])
  assert.deepEqual(Array.from(m1.measured), [0, 0])
  assert.equal(m1.total, 22)

  // 模拟第一行已实测为 13
  const res = applyMeasuredHeights(m1, [{ index: 0, height: 13 }])
  assert.equal(res.changed, true)
  assert.equal(m1.measured[0], 1)

  const rows2 = [...rows1, { id: 'c', h: 14 }]
  const m2 = syncRowMetrics(m1, rows2, estimateFn)
  assert.deepEqual(m2.ids, ['a', 'b', 'c'])
  assert.deepEqual(m2.heights, [13, 12, 14])
  assert.deepEqual(Array.from(m2.measured), [1, 0, 0])
  assert.equal(m2.total, 39)
  assert.deepEqual(Array.from(m2.offsets), [0, 13, 25, 39])
})

test('syncRowMetrics：头部裁剪（缓冲截断）按首尾对齐并保留已测行高', () => {
  const estimateFn = (r) => r.h
  const rows1 = [{ id: 'a', h: 10 }, { id: 'b', h: 12 }, { id: 'c', h: 14 }]
  const m1 = syncRowMetrics(null, rows1, estimateFn)
  applyMeasuredHeights(m1, [{ index: 1, height: 20 }])

  // 头部裁掉 a、尾部加入 d
  const rows2 = [{ id: 'b', h: 12 }, { id: 'c', h: 14 }, { id: 'd', h: 16 }]
  const m2 = syncRowMetrics(m1, rows2, estimateFn)
  assert.deepEqual(m2.ids, ['b', 'c', 'd'])
  // b 保留实测值 20；c 保留原高度；d 用估算
  assert.deepEqual(m2.heights, [20, 14, 16])
  assert.deepEqual(Array.from(m2.measured), [1, 0, 0])
  assert.equal(m2.total, 50)
})

test('syncRowMetrics：过滤/重排无法首尾对齐时按 id 保留同 id 行高，新行估算', () => {
  const estimateFn = (r) => r.h
  const rows1 = [{ id: 'a', h: 10 }, { id: 'b', h: 12 }, { id: 'c', h: 14 }]
  const m1 = syncRowMetrics(null, rows1, estimateFn)
  applyMeasuredHeights(m1, [{ index: 2, height: 30 }])

  const rows2 = [{ id: 'c', h: 14 }, { id: 'x', h: 18 }]
  const m2 = syncRowMetrics(m1, rows2, estimateFn)
  assert.deepEqual(m2.ids, ['c', 'x'])
  assert.deepEqual(m2.heights, [30, 18])
  assert.deepEqual(Array.from(m2.measured), [1, 0])
  assert.equal(m2.total, 48)
})

test('applyMeasuredHeights：只从最早变化行重算偏移，重复相同高度不算变化', () => {
  const m = syncRowMetrics(null, [logRow('a'), logRow('b'), logRow('c')], () => 20)
  const r1 = applyMeasuredHeights(m, [{ index: 1, height: 30 }])
  assert.equal(r1.changed, true)
  assert.equal(r1.first, 1)
  assert.deepEqual(Array.from(m.offsets), [0, 20, 50, 70])
  assert.equal(m.total, 70)
  assert.equal(m.measured[1], 1)

  const r2 = applyMeasuredHeights(m, [{ index: 1, height: 30 }])
  assert.equal(r2.changed, false)
  assert.equal(m.total, 70)

  // 非法输入被忽略
  const r3 = applyMeasuredHeights(m, [{ index: 99, height: 50 }, { index: 0, height: 0 }, { index: -1, height: 10 }])
  assert.equal(r3.changed, false)
  assert.equal(m.total, 70)
})

test('findIndexAtOffset：边界与越界钳位', () => {
  const offsets = buildOffsets([10, 20, 30])   // [0, 10, 30, 60]
  assert.equal(findIndexAtOffset(offsets, -5), 0)
  assert.equal(findIndexAtOffset(offsets, 0), 0)
  assert.equal(findIndexAtOffset(offsets, 9.9), 0)
  assert.equal(findIndexAtOffset(offsets, 10), 1)
  assert.equal(findIndexAtOffset(offsets, 29), 1)
  assert.equal(findIndexAtOffset(offsets, 30), 2)
  assert.equal(findIndexAtOffset(offsets, 60), 2)
  assert.equal(findIndexAtOffset(offsets, 999), 2)
  assert.equal(findIndexAtOffset(buildOffsets([]), 100), 0)
})

test('calcWindowRange：行数不超过阈值时全量渲染（占位为 0）', () => {
  const rows = Array.from({ length: 5 }, (_, i) => logRow('l_' + i))
  const metrics = syncRowMetrics(null, rows, () => 20)
  const r = calcWindowRange({
    offsets: metrics.offsets, total: metrics.total, scrollTop: 0, viewportHeight: 300,
    overscan: LOG_OVERSCAN, allThreshold: LOG_VIRTUAL_MIN
  })
  assert.deepEqual(r, { start: 0, end: 5, topPad: 0, bottomPad: 0, first: 0, last: 4 })

  const empty = calcWindowRange({
    offsets: buildOffsets([]), total: 0, scrollTop: 0, viewportHeight: 300,
    overscan: LOG_OVERSCAN, allThreshold: LOG_VIRTUAL_MIN
  })
  assert.deepEqual(empty, { start: 0, end: 0, topPad: 0, bottomPad: 0, first: 0, last: -1 })
})

test('calcWindowRange：超过阈值时按视口 + 上下 overscan 裁剪并给出占位高度', () => {
  const rows = Array.from({ length: 1000 }, (_, i) => logRow('l_' + i))
  const metrics = syncRowMetrics(null, rows, () => 10)   // total = 10000
  const base = {
    offsets: metrics.offsets, total: metrics.total, viewportHeight: 100,
    overscan: 5, allThreshold: LOG_VIRTUAL_MIN
  }
  // scrollTop=5000 → first=500，视口 100px 覆盖到 [5000,5100] → last=510
  const r = calcWindowRange({ ...base, scrollTop: 5000 })
  assert.equal(r.first, 500)
  assert.equal(r.last, 510)
  assert.equal(r.start, 495)
  assert.equal(r.end, 516)
  assert.equal(r.topPad, metrics.offsets[495])
  assert.equal(r.bottomPad, metrics.total - metrics.offsets[516])

  // scrollTop 负数钳到 0
  const top = calcWindowRange({ ...base, scrollTop: -50 })
  assert.equal(top.first, 0)
  assert.equal(top.start, 0)
  assert.equal(top.topPad, 0)

  // scrollTop 超过最大滚动量钳到底部：end 不超过 n，bottomPad 为 0
  const bottom = calcWindowRange({ ...base, scrollTop: 99999 })
  assert.equal(bottom.last, 999)
  assert.equal(bottom.end, 1000)
  assert.equal(bottom.bottomPad, 0)
})

test('calcWindowRange：正在编辑的注释行在允许跨度内被强行纳入窗口，超出跨度则忽略', () => {
  const rows = Array.from({ length: 1000 }, (_, i) => logRow('l_' + i))
  const metrics = syncRowMetrics(null, rows, () => 10)
  const base = {
    offsets: metrics.offsets, total: metrics.total, scrollTop: 0, viewportHeight: 100,
    overscan: 5, allThreshold: LOG_VIRTUAL_MIN
  }
  // 默认窗口 [0, 16)；pin=100 在 pinMaxSpan=1200 内 → 窗口扩到 101
  const pinned = calcWindowRange({ ...base, pinIndex: 100, pinMaxSpan: 1200 })
  assert.equal(pinned.start, 0)
  assert.equal(pinned.end, 101)
  assert.equal(pinned.topPad, 0)
  assert.equal(pinned.bottomPad, metrics.total - metrics.offsets[101])

  // pin 在窗口上方且跨度超限 → 忽略
  const farAbove = calcWindowRange({
    ...base, scrollTop: 5000, pinIndex: 10, pinMaxSpan: 20
  })
  assert.equal(farAbove.first, 500)
  assert.equal(farAbove.start, 495)
  assert.equal(farAbove.end, 516)

  // pin 越界（<0 / >=n）忽略
  assert.deepEqual(
    calcWindowRange({ ...base, pinIndex: -1 }),
    calcWindowRange(base)
  )
  assert.deepEqual(
    calcWindowRange({ ...base, pinIndex: 1000 }),
    calcWindowRange(base)
  )
})
