<script setup>
// APK 解析弹窗：已装应用列表选择 / 解析结果展示
import * as State from '@/composables/state'
import { maskClose } from '@/composables/useConfig'
import { closeApkModal, parseInstalledPick } from '@/composables/useApk'
import { toast } from '@/composables/useUi'
import { t } from '@/i18n'

const { api, apkModalView, apkFilter, pkgs, pkgsFiltered, apkInfo, apkMsg } = State

// 点击「包名」「设备路径」单元格复制该单元格文本。
// 复用项目通用的 clipboard:write 主进程通道，渲染进程无需额外权限。
async function copyCellText(text) {
  if (!text) return
  try {
    await api.invoke('clipboard:write', { text })
    toast(t('toast.copiedPrefix') + text)
  } catch {
    toast(t('toast.copyFailed'))
  }
}
</script>

<template>
  <div v-if="apkModalView !== 'none'" class="modal-mask" @click.self="maskClose(closeApkModal)">
    <div class="modal apk-modal">
      <div class="modal-head">
        {{ apkModalView === 'list' ? t('apk.selectInstalled') : t('apk.result') }}
        <button class="modal-x" :aria-label="t('common.close')" :title="t('common.close')" @click="closeApkModal">×</button>
      </div>
      <div class="modal-body">
        <div v-if="apkModalView === 'list'" class="apk-search">
          <input class="apk-filter" v-model="apkFilter" :placeholder="t('apk.filterPlaceholder', { n: pkgs.length })" />
          <button class="qf-clear" type="button" @click="apkFilter = ''" :title="t('apk.clearFilter')">×</button>
        </div>
        <table v-if="apkModalView === 'list'" class="apktbl">
          <thead><tr><th>{{ t('modal.package') }}</th><th>{{ t('file.devicePath') }}</th><th></th></tr></thead>
          <tbody>
            <tr v-for="p in pkgsFiltered" :key="p.pkg">
              <td class="apk-copy-cell" :title="t('common.copy')" @click="copyCellText(p.pkg)">{{ p.pkg }}</td>
              <td class="muted apk-copy-cell" :title="t('common.copy')" @click="copyCellText(p.path)">{{ p.path }}</td>
              <td><button @click="parseInstalledPick(p)">{{ t('common.parse') }}</button></td>
            </tr>
            <tr v-if="!pkgsFiltered.length"><td colspan="3" class="muted">{{ t('apk.noPackage') }}</td></tr>
          </tbody>
        </table>
        <pre v-else class="apkinfo">{{ apkInfo || apkMsg }}</pre>
      </div>
      <div class="modal-foot"><button class="primary" @click="closeApkModal">{{ t('common.close') }}</button></div>
    </div>
  </div>
</template>
