<script setup>
// 侧边栏配置面板：显隐、拖拽排序、新建父节点、复制子节点、一键恢复默认。
// 状态与行为全在 useSidebarLayout；本组件只负责渲染与原生 HTML5 DnD 事件。
import { ref } from 'vue'
import { t } from '@/i18n'
import { sidebarItemDisplayById } from '@/composables/state'
import {
  layoutGroups, catalogForPicker, groupDisplayName,
  isCustomGroup, sidebarUndo,
  toggleGroupVisible, toggleItemVisible, createGroup, renameGroup, removeGroup,
  addItemRef, removeItemRef, moveGroup, moveItem, resetLayout, undoReset
} from '@/composables/useSidebarLayout'

const newGroupName = ref('')
const pickerFor = ref('')       // 当前展开「添加子节点」的组 id；'' = 无
const confirmRemove = ref('')   // 二次确认删除的组 id；'' = 无

// 拖拽上下文：只在 dragstart 写一次，dragover 只读；配置数组只在 drop 改一次。
const dragCtx = ref(null)
const dropTarget = ref('')      // 'g:gi:before|after' / 'i:groupId:ii:before|after'

function onDragEnd() { dragCtx.value = null; dropTarget.value = '' }

function onGroupDragStart(e, gi) {
  dragCtx.value = { kind: 'group', gi }
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('text/plain', 'g:' + gi)  // Firefox 要求有数据才触发 dragover
}

function onItemDragStart(e, g, gi, ii) {
  dragCtx.value = { kind: 'item', groupId: g.id, gi, ii }
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('text/plain', 'i:' + g.id + ':' + ii)
}

// 护栏 1：目标槽位不变就不写响应式 ref，避免 dragover 高频重渲染整个面板。
function setDropTarget(key) {
  if (dropTarget.value === key) return
  dropTarget.value = key
}

function slotOf(e, el) {
  const r = el.getBoundingClientRect()
  return (e.clientY - r.top) < r.height / 2 ? 'before' : 'after'
}

function onGroupDragOver(e, gi) {
  const c = dragCtx.value
  if (!c || c.kind !== 'group') return
  e.preventDefault()
  e.dataTransfer.dropEffect = 'move'
  setDropTarget('g:' + gi + ':' + slotOf(e, e.currentTarget))
}

function onItemDragOver(e, g, gi, ii) {
  const c = dragCtx.value
  if (!c || c.kind !== 'item' || c.groupId !== g.id) return  // 跨组不接收
  e.preventDefault()
  e.dataTransfer.dropEffect = 'move'
  setDropTarget('i:' + g.id + ':' + ii + ':' + slotOf(e, e.currentTarget))
}

function onGroupDrop(e, gi) {
  const c = dragCtx.value
  if (!c || c.kind !== 'group') return
  e.preventDefault()
  const slot = slotOf(e, e.currentTarget)
  let to = gi + (slot === 'after' ? 1 : 0)
  if (c.gi < to) to--
  moveGroup(c.gi, to)
  onDragEnd()
}

function onItemDrop(e, g, gi, ii) {
  const c = dragCtx.value
  if (!c || c.kind !== 'item' || c.groupId !== g.id) return
  e.preventDefault()
  const slot = slotOf(e, e.currentTarget)
  let to = ii + (slot === 'after' ? 1 : 0)
  if (c.ii < to) to--
  moveItem(g.id, c.ii, to)
  onDragEnd()
}

function groupDropClass(gi) {
  return {
    'drop-before': dropTarget.value === 'g:' + gi + ':before',
    'drop-after': dropTarget.value === 'g:' + gi + ':after'
  }
}
function itemDropClass(g, ii) {
  return {
    'drop-before': dropTarget.value === 'i:' + g.id + ':' + ii + ':before',
    'drop-after': dropTarget.value === 'i:' + g.id + ':' + ii + ':after'
  }
}

function submitNewGroup() {
  const id = createGroup(newGroupName.value)
  newGroupName.value = ''
  if (id) pickerFor.value = id   // 新建后直接展开子节点选择，减少一次点击
}

function onAddChild(id, itemId) { addItemRef(id, itemId) }

function onRemoveGroup(id) {
  if (confirmRemove.value !== id) { confirmRemove.value = id; return }
  removeGroup(id)
  confirmRemove.value = ''
  if (pickerFor.value === id) pickerFor.value = ''
}

function togglePicker(id) { pickerFor.value = pickerFor.value === id ? '' : id }

function itemLabel(id) { return sidebarItemDisplayById(id) }
function isPkg(id) { return id === '__pkg__' }
</script>

<template>
  <div class="sidebar-cfg">
    <p class="muted small">{{ t('settings.sidebarDesc') }}</p>
    <div class="sc-toolbar">
      <button class="outdir-btn" @click="resetLayout" :title="t('settings.sidebarResetHint')">{{ t('settings.sidebarReset') }}</button>
      <button v-if="sidebarUndo" class="ghost" @click="undoReset">{{ t('settings.sidebarUndo') }}</button>
    </div>

    <div class="sc-new">
      <input class="outdir-input" v-model="newGroupName" :placeholder="t('settings.sidebarNewName')"
             spellcheck="false" @keydown.enter="submitNewGroup" />
      <button class="outdir-btn" @click="submitNewGroup">{{ t('settings.sidebarAddGroup') }}</button>
    </div>

    <div class="sc-groups">
      <div v-for="(g, gi) in layoutGroups" :key="g.id" class="sc-group"
           :class="[{ hidden: g.visible === false }, groupDropClass(gi)]"
           @dragover="onGroupDragOver($event, gi)" @drop="onGroupDrop($event, gi)">
        <div class="sc-group-head">
          <span class="sc-grip" draggable="true" :title="t('settings.sidebarDragHint')"
                @dragstart="onGroupDragStart($event, gi)" @dragend="onDragEnd">⠿</span>
          <label class="sc-eye" :title="g.visible === false ? t('settings.sidebarShow') : t('settings.sidebarHide')">
            <input type="checkbox" :checked="g.visible !== false" @change="toggleGroupVisible(g.id)" />
          </label>
          <input v-if="isCustomGroup(g.id)" class="sc-name-input" :value="g.label"
                 spellcheck="false" @change="renameGroup(g.id, $event.target.value)" />
          <span v-else class="sc-name">{{ groupDisplayName(g) }}</span>
          <span v-if="g.visible === false" class="sc-tag">{{ t('settings.sidebarHidden') }}</span>
          <span class="sc-spacer"></span>
          <button class="ghost sc-mini" @click="togglePicker(g.id)">{{ t('settings.sidebarAddChild') }}</button>
          <button v-if="isCustomGroup(g.id)" class="ghost sc-mini danger-text"
                  @click="onRemoveGroup(g.id)">{{ confirmRemove === g.id ? t('settings.sidebarConfirmRemove') : t('common.delete') }}</button>
        </div>

        <div v-if="pickerFor === g.id" class="sc-picker">
          <div v-for="cat in catalogForPicker" :key="cat.key" class="sc-pick-cat">
            <div class="sc-pick-title">{{ cat.title }}</div>
            <div class="sc-pick-items">
              <button v-for="it in cat.items" :key="it.id" class="sc-pick-item"
                      :disabled="it.noCopy || (g.items || []).some(x => x.id === it.id)"
                      :title="it.noCopy ? t('settings.sidebarPkgNoCopy') : it.label"
                      @click="onAddChild(g.id, it.id)">{{ it.label }}</button>
            </div>
          </div>
        </div>

        <div class="sc-items">
          <div v-for="(it, ii) in (g.items || [])" :key="it.id + ':' + ii" class="sc-item"
               :class="[{ hidden: it.visible === false }, itemDropClass(g, ii)]"
               @dragover="onItemDragOver($event, g, gi, ii)" @drop="onItemDrop($event, g, gi, ii)">
            <span class="sc-grip" draggable="true" :title="t('settings.sidebarDragHint')"
                  @dragstart="onItemDragStart($event, g, gi, ii)" @dragend="onDragEnd">⠿</span>
            <label class="sc-eye">
              <input type="checkbox" :checked="it.visible !== false" @change="toggleItemVisible(g.id, it.id)" />
            </label>
            <span class="sc-item-label">{{ itemLabel(it.id) }}</span>
            <span v-if="isPkg(it.id)" class="sc-tag">{{ t('settings.sidebarPkgOnly') }}</span>
            <span v-if="it.visible === false" class="sc-tag">{{ t('settings.sidebarHidden') }}</span>
            <span class="sc-spacer"></span>
            <button v-if="isCustomGroup(g.id)" class="ghost sc-mini" @click="removeItemRef(g.id, it.id)">{{ t('common.delete') }}</button>
          </div>
          <div v-if="!(g.items || []).length" class="sc-empty muted small">{{ t('settings.sidebarEmptyGroup') }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sidebar-cfg { font-size: 13px; }
.sc-toolbar, .sc-new { display: flex; align-items: center; gap: 8px; margin: 10px 0 0; }
.sc-new .outdir-input { max-width: 320px; }
.sc-groups { display: flex; flex-direction: column; gap: 8px; margin: 12px 0 0; }
.sc-group { border: 1px solid var(--border); border-radius: 6px; background: var(--surface); overflow: hidden; }
.sc-group.hidden, .sc-item.hidden { opacity: .55; }
.sc-group.drop-before, .sc-item.drop-before { box-shadow: inset 0 2px 0 var(--primary); }
.sc-group.drop-after, .sc-item.drop-after { box-shadow: inset 0 -2px 0 var(--primary); }
.sc-group-head { display: flex; align-items: center; gap: 8px; padding: 6px 10px; background: var(--panel); min-height: 36px; }
.sc-grip { flex: 0 0 auto; cursor: grab; color: var(--muted); font-size: 16px; line-height: 1; user-select: none; padding: 0 2px; }
.sc-grip:active { cursor: grabbing; }
.sc-eye { flex: 0 0 auto; display: inline-flex; align-items: center; }
.sc-eye input { width: 15px; height: 15px; }
.sc-name { font-weight: 600; }
.sc-name-input { width: 180px; height: 26px; box-sizing: border-box; padding: 0 6px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); color: var(--text); font-size: 13px; }
.sc-tag { font-size: 11px; color: var(--muted); border: 1px solid var(--border); border-radius: 3px; padding: 1px 5px; }
.sc-spacer { flex: 1 1 auto; }
.sc-mini { padding: 3px 8px; height: 24px; font-size: 12px; }
.danger-text { color: var(--danger); }
.sc-items { display: flex; flex-direction: column; }
.sc-item { display: flex; align-items: center; gap: 8px; min-height: 30px; padding: 3px 10px 3px 14px; border-top: 1px solid var(--border); }
.sc-item-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sc-empty { padding: 6px 14px; border-top: 1px solid var(--border); }
.sc-picker { padding: 8px 10px; background: var(--bg); border-top: 1px solid var(--border); max-height: 220px; overflow-y: auto; }
.sc-pick-cat + .sc-pick-cat { margin-top: 8px; }
.sc-pick-title { color: var(--muted); font-size: 12px; margin-bottom: 4px; }
.sc-pick-items { display: flex; flex-wrap: wrap; gap: 4px; }
.sc-pick-item { padding: 3px 8px; font-size: 12px; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); }
.sc-pick-item:hover:not(:disabled) { border-color: var(--primary); }
.sc-pick-item:disabled { opacity: .4; }
</style>
