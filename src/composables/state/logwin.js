// 共享状态：日志窗口虚拟滚动（可视窗口范围 / 上下占位高度 / 全选态）
import { ref, computed } from 'vue'
import { mergedView } from './logcat.js'

// 当前挂载到 DOM 的行区间 [logWinStart, logWinEnd) 与上下占位高度（px）
export const logWinStart = ref(0)
export const logWinEnd = ref(0)
export const logWinTopPad = ref(0)
export const logWinBottomPad = ref(0)

// 窗口内行列表：全量渲染时直接返回 mergedView 原数组，虚拟窗口时切出当前区间
export const logWinRows = computed(() => {
  const rows = mergedView.value
  const s = logWinStart.value
  const e = logWinEnd.value
  if (s <= 0 && e >= rows.length) return rows
  if (s >= e) return []
  return rows.slice(s, e)
})

// 虚拟化下的「全选」态：只挂载视口附近行，原生 selection 无法覆盖全量文本，
// 因此全选由标记位驱动（渲染层高亮 + 复制时按全量显示行生成文本）。
export const logSelectAll = ref(false)
