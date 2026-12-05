<script setup>
// 统一结果弹窗：所有原本写进状态栏的成功/失败文本改在这里展示。
// 正文用 <pre> 渲染，user-select:text，可手动拖选，也可点「复制文本」一键复制。
import * as State from '@/composables/state'
import { maskClose } from '@/composables/useConfig'
import { toast } from '@/composables/useUi'
import { t } from '@/i18n'

const { api, closeResult, resultImage, resultOk, resultOpen, resultPath, resultText, resultTitle } = State

// 从落盘文件路径取所在目录，交主进程用系统文件管理器打开
function openContainingFolder() {
  const p = resultPath.value
  if (!p) return
  const dir = p.replace(/[\\/][^\\/]*$/, '')
  api.invoke('file:openDir', { path: dir })
}

async function copyResult() {
  const text = (resultTitle.value || t('result.title')) + '\n' + (resultText.value || '')
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(text)
    else await api.invoke('clipboard:write', { text })
    toast(t('toast.resultCopied'))
  } catch {
    // 渲染进程 clipboard API 不可用时回落到主进程通道（主进程 handler 自行吞异常）
    try { await api.invoke('clipboard:write', { text }); toast(t('toast.resultCopied')) }
    catch { toast(t('toast.copyResultFailed')) }
  }
}
</script>

<template>
  <div v-if="resultOpen" class="modal-mask result-mask" @click.self="maskClose(closeResult)">
    <div class="modal result-modal">
      <div class="modal-head">
        {{ t('result.title') }}
        <button class="modal-x" :aria-label="t('common.close')" :title="t('common.close')" @click="closeResult">×</button>
      </div>
      <div class="modal-body">
        <div class="result-title" :class="resultOk ? 'result-ok' : 'result-fail'">
          <span class="result-badge">{{ resultOk ? t('result.success') : t('result.failure') }}</span>
          <span class="result-name">{{ resultTitle }}</span>
        </div>
        <pre class="result-text">{{ resultText }}</pre>
        <img v-if="resultImage" class="result-preview" :src="resultImage" :alt="resultTitle" />
        <div class="result-tip muted">{{ t('result.hint') }}</div>
      </div>
      <div class="modal-foot">
        <button v-if="resultPath" @click="openContainingFolder">{{ t('result.openDir') }}</button>
        <button @click="copyResult">{{ t('result.copyText') }}</button>
        <button class="primary" @click="closeResult">{{ t('common.close') }}</button>
      </div>
    </div>
  </div>
</template>
