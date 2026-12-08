<script setup>
// 顶部「+」终端快捷入口的新增弹窗：名称 + 本机目录 + shell 类型。
import * as State from '@/composables/state'
import { t } from '@/i18n'
import AppSelect from '../AppSelect.vue'
import { browsePath, saveShortcut } from '@/composables/useTerminal'

const { terminalAddOpen, terminalNewName, terminalNewPath, terminalNewShell, terminalEditIndex } = State

const shells = [
  { value: 'cmd', label: 'cmd' },
  { value: 'powershell', label: 'powershell' },
  { value: 'bash', label: 'bash (Git Bash / WSL)' }
]
</script>

<template>
  <div v-if="terminalAddOpen" class="modal-mask" @click.self="terminalAddOpen = false">
    <div class="modal connect-modal">
      <div class="modal-head">
        {{ terminalEditIndex >= 0 ? t('terminal.editTitle') : t('terminal.addTitle') }}
        <button class="modal-x" :aria-label="t('common.close')" :title="t('common.close')" @click="terminalAddOpen = false">×</button>
      </div>
      <div class="modal-body connect-body">
        <label class="cf-row"><span>{{ t('common.name') }}</span><input v-model="terminalNewName" :placeholder="t('terminal.namePlaceholder')" /></label>
        <label class="cf-row"><span>{{ t('terminal.path') }}</span><input v-model="terminalNewPath" :placeholder="t('terminal.pathPlaceholder')" /><button @click="browsePath">{{ t('common.browse') }}</button></label>
        <label class="cf-row"><span>{{ t('terminal.shell') }}</span><AppSelect v-model="terminalNewShell" :options="shells" /></label>
        <p class="muted small">{{ t('terminal.hint') }}</p>
      </div>
      <div class="modal-foot">
        <button @click="terminalAddOpen = false">{{ t('common.cancel') }}</button>
        <button class="primary" @click="saveShortcut">{{ t('common.confirm') }}</button>
      </div>
    </div>
  </div>
</template>
