<script setup>
// 设备文件浏览器视图。状态与 IPC 全部由 useDevicefile 持有，本组件只负责渲染与输入。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { t } from '@/i18n'
import { selectedSerial } from '@/composables/state'
import { useDevicefile } from '@/composables/useDevicefile'

const {
  dfBusy, dfClipboard, dfError, dfExpanded, dfFlat, dfLoading, dfPath, dfPending,
  dfPendingName, dfSelected, errorText, selectedEntry, visibleEntries,
  truncated, initDeviceFile, navigatePath, navigateRoot, navigateUp,
  selectEntry, downloadSelected, uploadToCurrent, openSelected, copyPath,
  setClipboard, pasteHere, commitChmod,
  beginCreateDir, beginCreateFile, beginRename, beginDelete, cancelPending, commitPending,
  toggleDir, showRawOutput
} = useDevicefile()

const pathInput = ref('/')
watch(dfPath, (p) => { pathInput.value = p })

// 文件区搜索：只作用于当前已展开显示的条目，不跨未展开的子目录。
const searchOpen = ref(false)
const searchText = ref('')
const searchInput = ref(null)
const bodyEl = ref(null)
const matchIndex = ref(0)
const query = computed(() => searchText.value.trim().toLowerCase())
const matchList = computed(() => {
  if (!query.value) return []
  return visibleEntries.value.map((e, i) => ({ e, i })).filter(({ e }) => String(e.name || '').toLowerCase().includes(query.value))
})
const matchCount = computed(() => matchList.value.length)
const currentMatchIndex = computed(() => matchList.value.length
  ? matchList.value[Math.min(matchIndex.value, matchList.value.length - 1)].i
  : -1)

// 右键菜单、属性与权限弹窗。
const ctx = ref({ open: false, x: 0, y: 0 })
const propsEntry = ref(null)
const chmodOpen = ref(false)
const chmodPath = ref('')
const chmodMode = ref('')

function isMatch(e) {
  return !!query.value && String(e.name || '').toLowerCase().includes(query.value)
}

function highlightParts(name) {
  const s = String(name || '')
  const q = query.value
  if (!q) return [{ t: s, hit: false }]
  const lower = s.toLowerCase()
  const out = []
  let i = 0
  while (i < s.length) {
    const j = lower.indexOf(q, i)
    if (j < 0) { out.push({ t: s.slice(i), hit: false }); break }
    if (j > i) out.push({ t: s.slice(i, j), hit: false })
    out.push({ t: s.slice(j, j + q.length), hit: true })
    i = j + q.length
  }
  return out
}

function scrollToMatch() {
  if (currentMatchIndex.value < 0 || !bodyEl.value) return
  const el = bodyEl.value.querySelector('[data-dfe-index="' + currentMatchIndex.value + '"]')
  if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' })
}

function stepMatch(delta) {
  if (!matchList.value.length) return
  matchIndex.value = (matchIndex.value + delta + matchList.value.length) % matchList.value.length
  scrollToMatch()
}

function openSearch() {
  searchOpen.value = true
  nextTick(() => { if (searchInput.value) { searchInput.value.focus(); searchInput.value.select() } })
}

function closeSearch() {
  searchOpen.value = false
  searchText.value = ''
  matchIndex.value = 0
}

function closeCtx() {
  ctx.value.open = false
}

function openCtx(entry, e) {
  if (entry) selectEntry(entry)
  else dfSelected.value = ''
  ctx.value = {
    open: true,
    x: Math.max(8, Math.min(e.clientX, window.innerWidth - 200)),
    y: Math.max(8, Math.min(e.clientY, window.innerHeight - 400))
  }
}

function runCtx(fn) {
  closeCtx()
  fn()
}

function openProps() {
  const e = selectedEntry.value
  if (!e) return
  propsEntry.value = { ...e }
}

function openChmod() {
  const e = selectedEntry.value
  if (!e) return
  chmodPath.value = e.path
  chmodMode.value = e.kind === 'dir' ? '0755' : '0644'
  chmodOpen.value = true
}

async function applyChmod() {
  const m = chmodMode.value.trim()
  if (!/^[0-7]{3,4}$/.test(m)) return
  const ok = await commitChmod(chmodPath.value, m)
  if (ok) chmodOpen.value = false
}

// 捕获阶段先于 useApp 注册的 document Ctrl+F（日志查找）监听器；文件 tab 存活期间独占 Ctrl+F。
function onDocKey(e) {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'f' || e.key === 'F')) {
    e.preventDefault()
    e.stopPropagation()
    openSearch()
    return
  }
  if (e.key === 'Escape') {
    if (ctx.value.open) { e.preventDefault(); e.stopPropagation(); closeCtx(); return }
    if (propsEntry.value) { e.preventDefault(); e.stopPropagation(); propsEntry.value = null; return }
    if (chmodOpen.value) { e.preventDefault(); e.stopPropagation(); chmodOpen.value = false; return }
    if (searchOpen.value) { e.preventDefault(); e.stopPropagation(); closeSearch() }
  }
}

watch(searchText, () => { matchIndex.value = 0; nextTick(scrollToMatch) })
watch(visibleEntries, () => { matchIndex.value = 0; if (query.value) nextTick(scrollToMatch) })

onMounted(() => {
  initDeviceFile()
  document.addEventListener('keydown', onDocKey, true)
})
onBeforeUnmount(() => document.removeEventListener('keydown', onDocKey, true))

function sizeText(e) {
  if (!e || e.size == null) return ''
  const n = Number(e.size) || 0
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB'
  return (n / 1024 / 1024 / 1024).toFixed(1) + ' GB'
}
</script>

<template>
  <div class="dfe">
    <div class="dfe-toolbar">
      <span class="dfe-device" :title="selectedSerial">{{ selectedSerial || t('fileExplorer.noDevice') }}</span>
      <input v-model="pathInput" class="dfe-path" :placeholder="t('fileExplorer.pathPlaceholder')"
             :disabled="!selectedSerial" @keydown.enter="navigatePath(pathInput)" />
      <button type="button" class="dfe-nav" :disabled="!selectedSerial || !!dfBusy" :title="t('fileExplorer.up')" @click="navigateUp">↑</button>
      <button type="button" class="dfe-nav" :disabled="!selectedSerial || !!dfBusy" :title="t('fileExplorer.root')" @click="navigateRoot">/</button>
      <span class="muted dfe-hint">{{ t('fileExplorer.ctxHint') }}</span>
    </div>

    <div v-if="searchOpen" class="dfe-search">
      <input ref="searchInput" v-model="searchText" class="dfe-search-input" :placeholder="t('fileExplorer.searchPlaceholder')"
             @keydown.enter.prevent="stepMatch(1)" />
      <span class="dfe-match">{{ searchText ? (matchCount ? (matchIndex + 1) + '/' + matchCount : t('fileExplorer.noMatch')) : t('fileExplorer.searchHint') }}</span>
      <button type="button" :disabled="!matchCount" :title="t('fileExplorer.prevMatch')" @click="stepMatch(-1)">↑</button>
      <button type="button" :disabled="!matchCount" :title="t('fileExplorer.nextMatch')" @click="stepMatch(1)">↓</button>
      <button type="button" :title="t('fileExplorer.closeSearch')" @click="closeSearch">×</button>
    </div>

    <div class="dfe-head dfe-row">
      <span class="dfe-col">{{ t('fileExplorer.name') }}</span>
      <span class="dfe-col">{{ t('fileExplorer.permission') }}</span>
      <span class="dfe-col">{{ t('fileExplorer.date') }}</span>
      <span class="dfe-col">{{ t('fileExplorer.size') }}</span>
    </div>

    <div ref="bodyEl" class="dfe-body" @contextmenu.prevent="openCtx(null, $event)">
      <div v-if="!selectedSerial" class="dfe-empty muted">{{ t('fileExplorer.noDevice') }}</div>
      <div v-else-if="dfLoading && !dfFlat.length" class="dfe-empty muted">{{ t('common.loading') }}</div>
      <div v-else-if="!dfFlat.length && !dfError" class="dfe-empty muted">{{ t('fileExplorer.empty') }}</div>
      <div v-for="(e, i) in visibleEntries" :key="e.path" class="dfe-row dfe-entry" :data-dfe-index="i"
           :class="{ selected: dfSelected === e.path, match: isMatch(e), 'match-current': i === currentMatchIndex }"
           @click="selectEntry(e)" @dblclick="openSelected" @contextmenu.stop.prevent="openCtx(e, $event)">
        <span class="dfe-name" :style="{ paddingLeft: ((e.depth || 0) * 20) + 'px' }">
          <button v-if="e.kind === 'dir'" type="button" class="dfe-exp" :class="{ expanded: dfExpanded.has(e.path) }"
                  :title="dfExpanded.has(e.path) ? t('fileExplorer.collapse') : t('fileExplorer.expand')"
                  @click.stop="toggleDir(e)">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 11 8 6 12.5" /></svg>
          </button>
          <span v-else class="dfe-exp-space"></span>
          <span :title="e.path"><template v-for="(part, pi) in highlightParts(e.name)" :key="pi"><mark v-if="part.hit" class="dfe-hit">{{ part.t }}</mark><template v-else>{{ part.t }}</template></template></span>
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

    <Teleport to="body">
      <div v-if="ctx.open" class="dfe-ctx-overlay" @click="closeCtx" @contextmenu.prevent="closeCtx">
        <div class="dfe-ctx" :style="{ left: ctx.x + 'px', top: ctx.y + 'px' }" @click.stop>
          <button type="button" :disabled="!selectedEntry || selectedEntry.kind === 'dir'" @click="runCtx(openSelected)">{{ t('fileExplorer.open') }}</button>
          <button type="button" :disabled="!selectedEntry" @click="runCtx(copyPath)">{{ t('fileExplorer.copyPath') }}</button>
          <div class="dfe-ctx-sep"></div>
          <button type="button" :disabled="!selectedEntry" @click="runCtx(() => setClipboard('cut'))">{{ t('fileExplorer.cut') }}</button>
          <button type="button" :disabled="!selectedEntry" @click="runCtx(() => setClipboard('copy'))">{{ t('fileExplorer.copy') }}</button>
          <button type="button" :disabled="!dfClipboard || !selectedSerial" @click="runCtx(pasteHere)">{{ t('fileExplorer.paste') }}</button>
          <div class="dfe-ctx-sep"></div>
          <button type="button" :disabled="!selectedEntry" @click="runCtx(beginDelete)">{{ t('fileExplorer.delete') }}</button>
          <button type="button" :disabled="!selectedEntry" @click="runCtx(beginRename)">{{ t('fileExplorer.rename') }}</button>
          <div class="dfe-ctx-sep"></div>
          <button type="button" :disabled="!selectedEntry || selectedEntry.kind === 'dir'" @click="runCtx(downloadSelected)">{{ t('fileExplorer.download') }}</button>
          <button type="button" :disabled="!selectedSerial || !!dfBusy" @click="runCtx(uploadToCurrent)">{{ t('fileExplorer.upload') }}</button>
          <button type="button" :disabled="!selectedSerial || !!dfBusy" @click="runCtx(beginCreateDir)">{{ t('fileExplorer.mkdir') }}</button>
          <button type="button" :disabled="!selectedSerial || !!dfBusy" @click="runCtx(beginCreateFile)">{{ t('fileExplorer.newFile') }}</button>
          <div class="dfe-ctx-sep"></div>
          <button type="button" :disabled="!selectedEntry" @click="runCtx(openChmod)">{{ t('fileExplorer.editAttrs') }}</button>
          <button type="button" :disabled="!selectedEntry" @click="runCtx(openProps)">{{ t('fileExplorer.properties') }}</button>
        </div>
      </div>
    </Teleport>

    <div v-if="propsEntry" class="modal-mask" @click.self="propsEntry = null">
      <div class="modal">
        <div class="modal-head">{{ t('fileExplorer.properties') }}</div>
        <div class="modal-body">
          <div class="prop-row"><span class="prop-k">{{ t('fileExplorer.name') }}</span><span>{{ propsEntry.name }}</span></div>
          <div class="prop-row"><span class="prop-k">{{ t('fileExplorer.propPath') }}</span><span>{{ propsEntry.path }}</span></div>
          <div class="prop-row"><span class="prop-k">{{ t('fileExplorer.propKind') }}</span><span>{{ propsEntry.kind }}</span></div>
          <div class="prop-row"><span class="prop-k">{{ t('fileExplorer.permission') }}</span><span>{{ propsEntry.mode }}</span></div>
          <div class="prop-row"><span class="prop-k">{{ t('fileExplorer.propOwner') }}</span><span>{{ propsEntry.owner }}</span></div>
          <div class="prop-row"><span class="prop-k">{{ t('fileExplorer.propGroup') }}</span><span>{{ propsEntry.group }}</span></div>
          <div class="prop-row"><span class="prop-k">{{ t('fileExplorer.size') }}</span><span>{{ sizeText(propsEntry) || '—' }}</span></div>
          <div class="prop-row"><span class="prop-k">{{ t('fileExplorer.date') }}</span><span>{{ propsEntry.mtime }}</span></div>
          <div v-if="propsEntry.linkTarget" class="prop-row"><span class="prop-k">{{ t('fileExplorer.propLink') }}</span><span>{{ propsEntry.linkTarget }}</span></div>
        </div>
        <div class="modal-foot"><button class="primary" @click="propsEntry = null">{{ t('common.close') }}</button></div>
      </div>
    </div>

    <div v-if="chmodOpen" class="modal-mask" @click.self="chmodOpen = false">
      <div class="modal">
        <div class="modal-head">{{ t('fileExplorer.editAttrs') }}</div>
        <div class="modal-body">
          <label>{{ t('fileExplorer.chmodHint') }}
            <input v-model="chmodMode" class="dfe-input" maxlength="4" @keydown.enter="applyChmod" />
          </label>
          <div class="muted small">{{ t('fileExplorer.chmodExample') }}</div>
        </div>
        <div class="modal-foot">
          <button @click="chmodOpen = false">{{ t('common.cancel') }}</button>
          <button class="primary" :disabled="!!dfBusy" @click="applyChmod">{{ t('common.confirm') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dfe { display:flex; flex-direction:column; height:100%; min-height:0; background:var(--panel); }
.dfe-toolbar { flex:0 0 auto; display:flex; align-items:center; gap:6px; padding:6px 8px; border-bottom:1px solid var(--border); }
.dfe-toolbar button { flex:0 0 auto; padding:3px 9px; font-size:12px; }
.dfe-toolbar button.dfe-nav { font-weight:700; font-size:13px; }
.dfe-device { flex:0 0 auto; max-width:220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font:12px/1.4 "Cascadia Code", Consolas, monospace; color:var(--muted); }
.dfe-path { flex:1 1 260px; min-width:140px; }
.dfe-hint { flex:0 0 auto; font-size:12px; }
.dfe-search { flex:0 0 auto; display:flex; align-items:center; gap:6px; padding:5px 8px; border-bottom:1px solid var(--border); background:var(--surface-alt); }
.dfe-search-input { flex:1 1 220px; min-width:120px; }
.dfe-search button { flex:0 0 auto; padding:2px 8px; font-size:12px; }
.dfe-match { flex:0 0 auto; min-width:64px; text-align:right; font-size:12px; color:var(--muted); }
.dfe-row { display:grid; grid-template-columns:44% 18% 24% 14%; align-items:center; }
.dfe-head { flex:0 0 auto; position:sticky; top:0; z-index:1; border-bottom:1px solid var(--border); background:var(--surface-alt); }
.dfe-col { border:0; background:transparent; color:var(--text); text-align:left; font-size:12px; font-weight:600; padding:5px 6px; }
.dfe-body { flex:1 1 auto; min-height:0; overflow:auto; scrollbar-color:var(--border) transparent; }
.dfe-entry { min-height:24px; border-bottom:1px solid var(--border); font-size:12px; cursor:default; }
.dfe-entry:hover { background:var(--surface-alt); }
.dfe-entry.selected { background:var(--surface-alt); outline:1px solid var(--border); }
.dfe-entry.match { background:color-mix(in srgb, var(--primary) 18%, transparent); }
.dfe-entry.match-current { outline:1px solid var(--primary); }
.dfe-hit { background:var(--primary); color:var(--on-primary); border-radius:2px; padding:0 1px; }
.dfe-name { display:flex; align-items:center; gap:3px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; padding-right:4px; }
.dfe-exp { flex:0 0 20px; width:20px; height:20px; display:inline-flex; align-items:center; justify-content:center; border:0; border-radius:3px; background:transparent; color:var(--text); padding:0; cursor:pointer; }
.dfe-exp:hover { background:var(--border); }
.dfe-exp svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:2; stroke-linecap:round; stroke-linejoin:round; transition:transform .12s ease; }
.dfe-exp.expanded svg { transform:rotate(90deg); }
.dfe-exp-space { flex:0 0 20px; width:20px; }
.dfe-cell { padding:2px 6px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; font-family:"Cascadia Code", Consolas, monospace; }
.dfe-size { text-align:right; }
.dfe-empty { padding:8px; font-size:12px; }
.dfe-error { flex:0 0 auto; display:flex; align-items:center; gap:8px; padding:4px 8px; color:var(--danger); font-size:12px; border-top:1px solid var(--border); }
.dfe-input { flex:1 1 auto; min-width:120px; }
.prop-row { display:flex; gap:8px; padding:3px 0; font-size:12px; word-break:break-all; }
.prop-k { flex:0 0 90px; color:var(--muted); }
.dfe-ctx-overlay { position:fixed; inset:0; z-index:1000; }
.dfe-ctx { position:fixed; min-width:180px; display:flex; flex-direction:column; padding:4px; border:1px solid var(--border); border-radius:6px; background:var(--panel); box-shadow:0 6px 24px rgba(0,0,0,.25); }
.dfe-ctx button { border:0; border-radius:3px; background:transparent; color:var(--text); text-align:left; padding:5px 10px; font-size:12px; cursor:pointer; }
.dfe-ctx button:hover:not(:disabled) { background:var(--surface-alt); }
.dfe-ctx button:disabled { color:var(--muted); cursor:default; }
.dfe-ctx-sep { height:1px; margin:4px 2px; background:var(--border); }
</style>
