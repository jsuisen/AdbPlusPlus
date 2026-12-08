// 顶部「+」终端快捷入口：增删改与打开终端。
// 列表本体是 cfg.value.terminalShortcuts（唯一事实源），saveCfg 负责跨重启持久化；
// 本模块只操作该数组，不另建一份镜像状态，避免导入配置/保存配置时两边不同步。
import { t } from '@/i18n'
import { api, cfg, terminalAddOpen, terminalNewName, terminalNewPath, terminalNewShell, terminalCtxIndex, terminalCtxPos, terminalDeleteIndex } from './state'
import { saveCfg } from './useConfig'
import { toast } from './useUi'

const SHELLS = ['cmd', 'powershell', 'bash']

// 读写都要整数组替换：state 里的 terminalShortcuts 是 computed 镜像，
// 原地 push/splice 返回同一引用，Vue 3.4+ 的 computed 值比较可能不触发模板重渲染。
function currentList() {
  if (!Array.isArray(cfg.value.terminalShortcuts)) cfg.value.terminalShortcuts = []
  return cfg.value.terminalShortcuts
}

function openAdd() {
  terminalNewName.value = ''
  terminalNewPath.value = ''
  terminalNewShell.value = 'cmd'
  terminalAddOpen.value = true
}

async function browsePath() {
  const p = await api.invoke('file:pickDir', {
    defaultPath: terminalNewPath.value || cfg.value.outDir || undefined
  })
  if (p) terminalNewPath.value = p
}

function addShortcut() {
  const name = terminalNewName.value.trim()
  const path = terminalNewPath.value.trim()
  const shell = terminalNewShell.value
  if (!name || !path || !SHELLS.includes(shell)) { toast(t('terminal.formRequired')); return }
  if (currentList().some((x) => x && x.name === name)) { toast(t('terminal.duplicateName')); return }
  cfg.value.terminalShortcuts = currentList().concat([{ name, path, shell }])
  terminalAddOpen.value = false
  saveCfg(true)
  toast(t('terminal.added'))
}

function openCtx(index, e) {
  e.preventDefault()
  terminalCtxPos.value = { x: e.clientX, y: e.clientY }
  terminalCtxIndex.value = index
}

function closeCtx() { terminalCtxIndex.value = -1 }

function askDelete(index) {
  terminalDeleteIndex.value = index
  closeCtx()
}

function cancelDelete() { terminalDeleteIndex.value = -1 }

function confirmDelete() {
  const i = terminalDeleteIndex.value
  if (i >= 0 && currentList()[i]) {
    const next = currentList().slice()
    next.splice(i, 1)
    cfg.value.terminalShortcuts = next
    saveCfg(true)
    toast(t('terminal.deleted'))
  }
  terminalDeleteIndex.value = -1
}

async function launchShortcut(item) {
  try {
    await api.invoke('system:openTerminal', { shell: item.shell, cwd: item.path })
  } catch (e) {
    toast(t('terminal.openFailed') + e.message)
  }
}

export function useTerminal() {
  return { addShortcut, askDelete, browsePath, cancelDelete, closeCtx, confirmDelete, launchShortcut, openAdd, openCtx }
}

export { addShortcut, askDelete, browsePath, cancelDelete, closeCtx, confirmDelete, launchShortcut, openAdd, openCtx }
