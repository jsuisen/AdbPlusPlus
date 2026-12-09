<script setup>
// 设备文件浏览器视图。状态与 IPC 全部由 useDevicefile 持有，本组件只负责渲染与输入。
import { onMounted, ref, watch } from 'vue'
import { t } from '@/i18n'
import { selectedSerial } from '@/composables/state'
import { useDevicefile } from '@/composables/useDevicefile'

const {
  dfBusy, dfEntries, dfError, dfExpanded, dfLoading, dfPath, dfPending,
  dfPendingName, dfSelected, dfSort, errorText, selectedEntry, visibleEntries,
  truncated, initDeviceFile, navigatePath, navigateRoot, navigateUp,
  selectEntry, downloadSelected, uploadToCurrent, openSelected,
  beginCreateDir, beginRename, beginDelete, cancelPending, commitPending,
  toggleDir, toggleSort, showRawOutput
} = useDevicefile()

const pathInput = ref('/')
watch(dfPath, (p) => { pathInput.value = p })

onMounted(initDeviceFile)

function depth(p) {
  return Math.max(0, String(p || '').split('/').filter(Boolean).length - 1)
}

function sizeText(e) {
  if (!e || e.size == null) return ''
  const n = Number(e.size) || 0
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB'
  return (n / 1024 / 1024 / 1024).toFixed(1) + ' GB'
}

function sortMark(key) {
  if (dfSort.value.key !== key) return ''
  return dfSort.value.dir === 'asc' ? ' ▲' : ' ▼'
}
</script>

<template>
  <div class="dfe">
    <div class="dfe-toolbar">
      <span class="dfe-device" :title="selectedSerial">{{ selectedSerial || t('fileExplorer.noDevice') }}</span>
      <input v-model="pathInput" class="dfe-path" :placeholder="t('fileExplorer.pathPlaceholder')"
             :disabled="!selectedSerial" @keydown.enter="navigatePath(pathInput)" />
      <button type="button" :disabled="!selectedSerial || !!dfBusy" :title="t('fileExplorer.up')" @click="navigateUp">↑</button>
      <button type="button" :disabled="!selectedSerial || !!dfBusy" :title="t('fileExplorer.root')" @click="navigateRoot">/</button>
      <button type="button" :disabled="!selectedSerial || !!dfBusy" @click="downloadSelected">{{ t('fileExplorer.download') }}</button>
      <button type="button" :disabled="!selectedSerial || !!dfBusy" @click="uploadToCurrent">{{ t('fileExplorer.upload') }}</button>
      <button type="button" :disabled="!selectedSerial || !!dfBusy" @click="beginCreateDir">{{ t('fileExplorer.mkdir') }}</button>
      <button type="button" :disabled="!selectedSerial || !!dfBusy || !selectedEntry" @click="beginRename">{{ t('fileExplorer.rename') }}</button>
      <button type="button" class="danger" :disabled="!selectedSerial || !!dfBusy || !selectedEntry" @click="beginDelete">{{ t('fileExplorer.delete') }}</button>
      <button type="button" :disabled="!selectedSerial || !!dfBusy || !selectedEntry || selectedEntry.kind === 'dir'" @click="openSelected">{{ t('fileExplorer.open') }}</button>
    </div>

    <div class="dfe-head dfe-row">
      <button type="button" class="dfe-col" @click="toggleSort('name')">{{ t('fileExplorer.name') }}{{ sortMark('name') }}</button>
      <button type="button" class="dfe-col" @click="toggleSort('permission')">{{ t('fileExplorer.permission') }}{{ sortMark('permission') }}</button>
      <button type="button" class="dfe-col" @click="toggleSort('date')">{{ t('fileExplorer.date') }}{{ sortMark('date') }}</button>
      <button type="button" class="dfe-col" @click="toggleSort('size')">{{ t('fileExplorer.size') }}{{ sortMark('size') }}</button>
    </div>

    <div class="dfe-body">
      <div v-if="!selectedSerial" class="dfe-empty muted">{{ t('fileExplorer.noDevice') }}</div>
      <div v-else-if="dfLoading && !dfEntries.length" class="dfe-empty muted">{{ t('common.loading') }}</div>
      <div v-else-if="!dfEntries.length && !dfError" class="dfe-empty muted">{{ t('fileExplorer.empty') }}</div>
      <div v-for="e in visibleEntries" :key="e.path" class="dfe-row dfe-entry"
           :class="{ selected: dfSelected === e.name }" @click="selectEntry(e)" @dblclick="openSelected">
        <span class="dfe-name" :style="{ paddingLeft: (depth(e.path) * 16) + 'px' }">
          <button v-if="e.kind === 'dir'" type="button" class="dfe-exp" @click.stop="toggleDir(e)">{{ dfExpanded.has(e.path) ? '▾' : '▸' }}</button>
          <span v-else class="dfe-exp-space"></span>
          <span :title="e.path">{{ e.name }}</span>
        </span>
        <span class="dfe-cell" :title="e.mode">{{ e.mode }}</span>
        <span class="dfe-cell">{{ e.mtime }}</span>
        <span class="dfe-cell dfe-size">{{ sizeText(e) }}</span>
      </div>
      <div v-if="truncated" class="dfe-empty muted">{{ t('fileExplorer.truncated') }}</div>
    </div>

    <div v-if="dfError" class="dfe-error">
      <span>{{ errorText }}</span>
      <button v-if="dfError === 'unsupportedFormat'" type="button" @click="showRawOutput">{{ t('fileExplorer.showRaw') }}</button>
    </div>

    <div v-if="dfPending" class="danger-confirm">
      <template v-if="dfPending === 'delete'">
        <span class="danger-text">{{ t('fileExplorer.confirmDelete') }} {{ selectedEntry && selectedEntry.path }}</span>
      </template>
      <template v-else>
        <input v-model="dfPendingName" class="dfe-input" @keydown.enter="commitPending" />
      </template>
      <button type="button" class="danger" :disabled="!!dfBusy" @click="commitPending">{{ t('common.confirm') }}</button>
      <button type="button" :disabled="!!dfBusy" @click="cancelPending">{{ t('common.cancel') }}</button>
    </div>
  </div>
</template>

<style scoped>
.dfe { display:flex; flex-direction:column; height:100%; min-height:0; background:var(--panel); }
.dfe-toolbar { flex:0 0 auto; display:flex; align-items:center; gap:6px; flex-wrap:wrap; padding:6px 8px; border-bottom:1px solid var(--border); }
.dfe-toolbar button { flex:0 0 auto; padding:3px 9px; font-size:12px; }
.dfe-device { flex:0 0 auto; max-width:220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font:12px/1.4 "Cascadia Code", Consolas, monospace; color:var(--muted); }
.dfe-path { flex:1 1 260px; min-width:140px; }
.dfe-row { display:grid; grid-template-columns:44% 18% 24% 14%; align-items:center; }
.dfe-head { flex:0 0 auto; position:sticky; top:0; z-index:1; border-bottom:1px solid var(--border); background:var(--surface-alt); }
.dfe-col { border:0; background:transparent; color:var(--text); text-align:left; font-size:12px; font-weight:600; padding:5px 6px; cursor:pointer; }
.dfe-body { flex:1 1 auto; min-height:0; overflow:auto; scrollbar-color:var(--border) transparent; }
.dfe-entry { min-height:22px; border-bottom:1px solid var(--border); font-size:12px; cursor:default; }
.dfe-entry:hover { background:var(--surface-alt); }
.dfe-entry.selected { background:var(--surface-alt); outline:1px solid var(--border); }
.dfe-name { display:flex; align-items:center; gap:3px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; padding-right:4px; }
.dfe-exp { flex:0 0 16px; width:16px; border:0; background:transparent; color:var(--muted); font-size:12px; padding:0; cursor:pointer; }
.dfe-exp-space { flex:0 0 16px; width:16px; }
.dfe-cell { padding:2px 6px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; font-family:"Cascadia Code", Consolas, monospace; }
.dfe-size { text-align:right; }
.dfe-empty { padding:8px; font-size:12px; }
.dfe-error { flex:0 0 auto; display:flex; align-items:center; gap:8px; padding:4px 8px; color:var(--danger); font-size:12px; border-top:1px solid var(--border); }
.dfe-input { flex:1 1 auto; min-width:120px; }
</style>
