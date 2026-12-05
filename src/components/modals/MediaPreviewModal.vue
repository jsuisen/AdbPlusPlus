<script setup>
// 媒体操作-预览：内存截图 data URL + 工具栏（实时预览 / 刷新时间）
import { onBeforeUnmount, reactive, watch } from 'vue'
import * as State from '@/composables/state'
import { maskClose } from '@/composables/useConfig'
import { closeMediaPreview, copyMediaPreview, exportMediaPreview, refreshMediaPreview, setMediaPreviewInterval, setMediaPreviewLive, stopMediaPreviewLive } from '@/composables/useMedia'
import { t } from '@/i18n'

const { mediaPreviewOpen, mediaPreviewSrc, mediaPreviewLive, mediaPreviewInterval, mediaPreviewLoading, selectedSerial } = State
let previewHover = false   // 鼠标是否悬停在图片展示区：Ctrl+C 劫持的唯一开关

// 关闭弹窗 / 组件卸载都要停表，避免定时器与逐帧请求泄漏（本通道为 invoke，无 IPC 监听需释放）
watch(mediaPreviewOpen, (open) => { if (!open) { stopMediaPreviewLive(); closePreviewCtx(); previewHover = false } })
onBeforeUnmount(() => { window.removeEventListener('keydown', onPreviewKeydown); stopMediaPreviewLive() })

// 图片展示区右键菜单：复用项目 .ctx-overlay/.ctx-menu 主题样式，Teleport 到 body 避免被弹窗 overflow 裁剪
const previewCtx = reactive({ open: false, x: 0, y: 0 })
function openPreviewCtx(e) { previewCtx.x = e.clientX; previewCtx.y = e.clientY; previewCtx.open = true }
function closePreviewCtx() { previewCtx.open = false }
function exportCurrentFrame() { closePreviewCtx(); exportMediaPreview() }
function refreshCurrentFrame() { closePreviewCtx(); refreshMediaPreview() }

function copyCurrentFrame() { closePreviewCtx(); copyMediaPreview() }

// 仅在「弹窗打开 + 鼠标悬停图片区 + 无文本选中 + 非输入聚焦」时劫持 Ctrl+C，其余场景完全放行系统复制
function onPreviewEnter() { previewHover = true }
function onPreviewLeave() { previewHover = false }
function onPreviewKeydown(e) {
  if (!mediaPreviewOpen.value || !previewHover) return
  if (!e.ctrlKey || e.altKey || e.metaKey || e.key.toLowerCase() !== 'c') return
  const sel = window.getSelection && window.getSelection()
  if (sel && !sel.isCollapsed && sel.toString()) return
  const el = document.activeElement
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
  e.preventDefault()
  copyMediaPreview()
}
window.addEventListener('keydown', onPreviewKeydown)
</script>

<template>
  <div v-if="mediaPreviewOpen" class="modal-mask" @click.self="maskClose(closeMediaPreview)">
    <div class="modal preview-modal">
      <div class="modal-head">{{ t('preview.title', { s: selectedSerial }) }}<button class="modal-x" :title="t('common.close')" :aria-label="t('common.close')" @click="closeMediaPreview">×</button></div>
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
        <div class="preview-stage" @mouseenter="onPreviewEnter" @mouseleave="onPreviewLeave" @contextmenu.prevent="openPreviewCtx($event)">
          <img v-if="mediaPreviewSrc" class="preview-img" :src="mediaPreviewSrc" :alt="t('preview.title', { s: selectedSerial })" />
          <span v-else class="muted">{{ t('preview.empty') }}</span>
          <!-- 抓帧占位：绝对定位覆盖，不参与 flex 布局 → 显隐不引起图片区尺寸跳动；pointer-events:none 不挡右键/Ctrl+C -->
          <div v-if="mediaPreviewLoading" class="preview-loading">
            <span class="preview-spinner" aria-hidden="true"></span>
            <span class="preview-loading-text">{{ t('preview.loading') }}</span>
          </div>
        </div>
        <Teleport to="body">
          <div v-if="previewCtx.open" class="ctx-overlay" @click="closePreviewCtx" @contextmenu.prevent="closePreviewCtx">
            <div class="ctx-menu" :style="{ left: previewCtx.x + 'px', top: previewCtx.y + 'px' }" @click.stop>
              <button class="ctx-item" @click="copyCurrentFrame">{{ t('preview.copy') }}</button>
              <button class="ctx-item" @click="exportCurrentFrame">{{ t('preview.export') }}</button>
              <button class="ctx-item" @click="refreshCurrentFrame">{{ t('preview.refresh') }}</button>
            </div>
          </div>
        </Teleport>
      </div>
      <div class="modal-foot"><button class="primary" @click="closeMediaPreview">{{ t('common.close') }}</button></div>
    </div>
  </div>
</template>
