<script setup>
// 媒体操作-预览：内存截图 data URL + 工具栏（实时预览 / 刷新时间）
import { onBeforeUnmount, watch } from 'vue'
import * as State from '@/composables/state'
import { maskClose } from '@/composables/useConfig'
import { closeMediaPreview, refreshMediaPreview, setMediaPreviewInterval, setMediaPreviewLive, stopMediaPreviewLive } from '@/composables/useMedia'
import { t } from '@/i18n'

const { mediaPreviewOpen, mediaPreviewSrc, mediaPreviewLive, mediaPreviewInterval, selectedSerial } = State

// 关闭弹窗 / 组件卸载都要停表，避免定时器与逐帧请求泄漏（本通道为 invoke，无 IPC 监听需释放）
watch(mediaPreviewOpen, (open) => { if (!open) stopMediaPreviewLive() })
onBeforeUnmount(() => { stopMediaPreviewLive() })
</script>

<template>
  <div v-if="mediaPreviewOpen" class="modal-mask" @click.self="maskClose(closeMediaPreview)">
    <div class="modal preview-modal">
      <div class="modal-head">{{ t('preview.title', { s: selectedSerial }) }}<button class="modal-x" @click="closeMediaPreview">×</button></div>
      <div class="modal-body preview-body">
        <div class="toolbar preview-toolbar">
          <label class="preview-interval">
            <input type="checkbox" :checked="mediaPreviewLive" @change="setMediaPreviewLive($event.target.checked)" />{{ t('preview.live') }}
          </label>
          <label class="preview-interval">
            <span>{{ t('preview.interval') }}</span>
            <input type="number" min="50" step="50" :value="mediaPreviewInterval" @input="setMediaPreviewInterval($event.target.value)" />
            <span>{{ t('preview.unit') }}</span>
          </label>
          <button @click="refreshMediaPreview">{{ t('preview.refresh') }}</button>
        </div>
        <p class="muted small">{{ t('preview.hint') }}</p>
        <div class="preview-stage">
          <img v-if="mediaPreviewSrc" class="preview-img" :src="mediaPreviewSrc" :alt="t('preview.title', { s: selectedSerial })" />
          <span v-else class="muted">{{ t('preview.empty') }}</span>
        </div>
      </div>
      <div class="modal-foot"><button class="primary" @click="closeMediaPreview">{{ t('common.close') }}</button></div>
    </div>
  </div>
</template>
