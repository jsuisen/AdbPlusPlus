// 侧边栏布局编辑行为：所有增删改移都直接改 cfg.value.sidebarLayout（单一数据源），
// 并立即 saveCfg(true) 落盘。动作定义仍在 state/devices.js 的 catalog，本模块只操作引用。
import { ref, computed } from 'vue'
import { t } from '@/i18n'
import { cfg, devGroups, groupOpen, defaultSidebarLayout, sidebarItemId, sidebarItemDisplay, sidebarItemDisplayById, sidebarItemIsPkg } from './state'
import { saveCfg } from './useConfig'

// 会话内撤销栈：只保留最近一次「恢复默认」前的布局。刻意不持久化，重启后不出现。
export const sidebarUndo = ref(null)

function clone(obj) { return JSON.parse(JSON.stringify(obj)) }

// 编辑器看到的分组（含隐藏组）。配置未物化时用 catalog 默认，但不回写——
// 只有用户真的动手改了才由 ensureLayout() 物化。
export const layoutGroups = computed(() => {
  const raw = cfg.value && cfg.value.sidebarLayout
  if (raw && Array.isArray(raw.groups) && raw.groups.length) return raw.groups
  return defaultSidebarLayout()
})

// 内置分组查表，用于区分内置/自定义与显示名称。
function builtinGroup(id) { return devGroups.find((g) => g.key === id) || null }

export function groupDisplayName(g) {
  const b = builtinGroup(g && g.id)
  if (b) return b.titleKey ? t(b.titleKey) : (b.label || b.key)
  return (g && g.label) || t('settings.sidebarUntitled')
}

export function isCustomGroup(id) { return !builtinGroup(id) }

// 供「添加子节点」面板使用：catalog 全量分组 + 每个动作的显示名与 id。
export const catalogForPicker = computed(() => devGroups.map((g) => ({
  key: g.key,
  title: g.titleKey ? t(g.titleKey) : (g.label || g.key),
  items: (g.items || []).map((it) => ({
    id: sidebarItemId(it),
    label: sidebarItemDisplay(it),
    noCopy: sidebarItemIsPkg(sidebarItemId(it))  // 包名输入框是单例，复制到别组没有意义
  })).filter((x) => x.id)
})))

// 任何后续编辑都让「撤销恢复」失效，避免拿旧布局覆盖新改动。
function dropUndo() { sidebarUndo.value = null }

function groups() {
  let raw = cfg.value && cfg.value.sidebarLayout
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.groups) || !raw.groups.length) {
    raw = { groups: defaultSidebarLayout() }
    cfg.value.sidebarLayout = raw
  }
  return raw.groups
}

function commit() { saveCfg(true) }

export function toggleGroupVisible(id) {
  const g = groups().find((x) => x.id === id)
  if (!g) return
  g.visible = !g.visible
  dropUndo(); commit()
}

export function toggleItemVisible(groupId, itemId) {
  const g = groups().find((x) => x.id === groupId)
  if (!g) return
  const it = (g.items || []).find((x) => x.id === itemId)
  if (!it) return
  it.visible = !it.visible
  dropUndo(); commit()
}

export function createGroup(name) {
  const list = groups()
  const label = String(name == null ? '' : name).trim() || t('settings.sidebarUntitled')
  const id = 'custom_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6)
  list.push({ id, label, visible: true, items: [] })
  groupOpen[id] = true   // 新建组默认展开，否则用户看不到自己刚加的子节点
  dropUndo(); commit()
  return id
}

export function renameGroup(id, name) {
  const g = groups().find((x) => x.id === id)
  if (!g || !isCustomGroup(id)) return
  g.label = String(name == null ? '' : name).trim() || t('settings.sidebarUntitled')
  dropUndo(); commit()
}

export function removeGroup(id) {
  if (!isCustomGroup(id)) return   // 内置组只能隐藏，不能删
  const list = groups()
  const i = list.findIndex((x) => x.id === id)
  if (i < 0) return
  list.splice(i, 1)
  dropUndo(); commit()
}

export function addItemRef(groupId, itemId) {
  const g = groups().find((x) => x.id === groupId)
  if (!g || !itemId || sidebarItemIsPkg(itemId)) return
  if (!Array.isArray(g.items)) g.items = []
  if (g.items.some((x) => x.id === itemId)) return   // 同一组不重复引用
  g.items.push({ id: itemId, visible: true })
  dropUndo(); commit()
}

export function removeItemRef(groupId, itemId) {
  const g = groups().find((x) => x.id === groupId)
  if (!g || !isCustomGroup(groupId)) return   // 内置组项只能隐藏，自定义组引用可移除
  const i = (g.items || []).findIndex((x) => x.id === itemId)
  if (i < 0) return
  g.items.splice(i, 1)
  dropUndo(); commit()
}

// 组换位 / 同组内子节点换位。from/to 都是编辑列表的下标。
export function moveGroup(from, to) {
  const list = groups()
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return
  const [g] = list.splice(from, 1)
  list.splice(to, 0, g)
  dropUndo(); commit()
}

export function moveItem(groupId, from, to) {
  const g = groups().find((x) => x.id === groupId)
  if (!g || !Array.isArray(g.items)) return
  const list = g.items
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return
  const [it] = list.splice(from, 1)
  list.splice(to, 0, it)
  dropUndo(); commit()
}

// 一键恢复默认：置空 groups 立即回退 catalog；先存撤销栈。
export function resetLayout() {
  const cur = cfg.value && cfg.value.sidebarLayout
  sidebarUndo.value = (cur && Array.isArray(cur.groups) && cur.groups.length) ? clone(cur) : null
  cfg.value.sidebarLayout = { groups: [] }
  commit()
}

export function undoReset() {
  if (!sidebarUndo.value) return
  cfg.value.sidebarLayout = clone(sidebarUndo.value)
  sidebarUndo.value = null
  commit()
}

export function useSidebarLayout() {
  return {
    catalogForPicker, groupDisplayName, isCustomGroup, layoutGroups, sidebarItemDisplayById, sidebarUndo,
    addItemRef, createGroup, moveGroup, moveItem, removeGroup, removeItemRef,
    renameGroup, resetLayout, toggleGroupVisible, toggleItemVisible, undoReset
  }
}
