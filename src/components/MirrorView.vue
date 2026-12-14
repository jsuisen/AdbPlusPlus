<script setup>
// 投屏视图：显示 minicap JPEG 帧，鼠标事件经 useMirror 转 minitouch 命令。
// 组件自取状态与行为，App.vue 只需挂载，不额外传参。
import { t } from '@/i18n'
import { useMirror } from '@/composables/useMirror'
import {
  selectedSerial, mirrorFrame, mirrorState, mirrorError, mirrorMode,
  mirrorDisplay, mirrorBounds, mirrorTouchAvailable, mirrorFrameCount, mirrorLastFrameBytes
} from '@/composables/state'

const { startMirror, stopMirror, onPointerDown, onPointerMove, onPointerUp, injectMirrorText, sendMirrorKey } = useMirror()

function onTextSubmit(e) {
  const v = e.target.value
  if (v) injectMirrorText(v)
  e.target.value = ''
}
</script>

<template>
  <div class="mirror-view">
    <div class="mirror-toolbar">
      <button :disabled="!selectedSerial || mirrorState === 'running' || mirrorState === 'starting'" @click="startMirror">{{ t('action.mirrorStart') }}</button>
      <button :disabled="mirrorState !== 'running'" @click="stopMirror">{{ t('action.mirrorStop') }}</button>
      <span class="mirror-status">
        {{ t('mirror.status') }}: {{ mirrorState }}
        <template v-if="mirrorMode"> / {{ mirrorMode }}</template>
        <template v-if="mirrorDisplay.w"> / {{ mirrorDisplay.w }}x{{ mirrorDisplay.h }}</template>
      </span>
      <input class="mirror-text" type="text" :placeholder="t('mirror.textPlaceholder')" :disabled="mirrorState !== 'running'" @keydown.enter="onTextSubmit" />
      <button :disabled="mirrorState !== 'running'" @click="sendMirrorKey(3)">{{ t('mirror.home') }}</button>
      <button :disabled="mirrorState !== 'running'" @click="sendMirrorKey(4)">{{ t('mirror.back') }}</button>
    </div>
    <div v-if="mirrorError" class="mirror-error">{{ mirrorError }}</div>
    <div class="mirror-stage" :class="{ live: mirrorState === 'running' }"
         @mousedown="onPointerDown" @mousemove="onPointerMove"
         @mouseup="onPointerUp" @mouseleave="onPointerUp">
      <template v-if="mirrorMode === 'SCRCPY'">
        <div class="mirror-placeholder">
          <span>{{ t('mirror.scrcpyHint') }}</span>
        </div>
      </template>
      <template v-else>
        <img v-if="mirrorFrame" :src="mirrorFrame" :alt="t('mirror.alt')" draggable="false" />
        <div v-else class="mirror-placeholder">
          <span v-if="mirrorState === 'running'">{{ t('mirror.waitingFrame') }}</span>
          <span v-else>{{ t('mirror.idleHint') }}</span>
        </div>
        <div v-if="mirrorState === 'running' && mirrorFrameCount === 0" class="mirror-noflag">{{ t('mirror.noFramesHint') }}</div>
      </template>
    </div>
    <div class="mirror-foot" v-if="mirrorMode !== 'SCRCPY'">
      {{ t('mirror.frames') }}: {{ mirrorFrameCount }}<template v-if="mirrorLastFrameBytes"> / {{ mirrorLastFrameBytes }} B</template> ·
      {{ t('mirror.foot') }}
      <span v-if="!mirrorTouchAvailable && mirrorState === 'running'"> · {{ t('mirror.touchOff') }}</span>
      <span v-else> · {{ t('mirror.contacts') }}: {{ mirrorBounds.maxContacts }}</span>
    </div>
    <div class="mirror-foot" v-else>{{ t('mirror.scrcpyFoot') }}</div>
  </div>
</template>
