<script setup>
// 投屏视图：显示 minicap JPEG 帧，鼠标事件经 useMirror 转 minitouch 命令。
// 组件自取状态与行为，App.vue 只需挂载，不额外传参。
// 方案 C 录屏：API≥21 启动前勾选「投屏时录屏」→ scrcpy 内建 --record，停止投屏即保存；
//              API19 走 screenrecord，投屏中可独立开始/停止录屏。
import { computed } from 'vue'
import { t } from '@/i18n'
import { useMirror } from '@/composables/useMirror'
import { useMedia } from '@/composables/useMedia'
import {
  selectedSerial, mirrorFrame, mirrorState, mirrorError, mirrorMode,
  mirrorDisplay, mirrorBounds, mirrorTouchAvailable, mirrorFrameCount, mirrorLastFrameBytes,
  mirrorRecordWanted, mirrorRecording, mirrorRecordPath, mirrorRecordMode,
  cfg, ymdhms, sanitizeSerial, recording, recordSegments
} from '@/composables/state'

const { startMirror, stopMirror, onPointerDown, onPointerMove, onPointerUp, injectMirrorText, sendMirrorKey } = useMirror()
const { startRec, stopRec } = useMedia()

const isLegacyMode = computed(() => mirrorMode.value === 'MINICAP_MINITOUCH')
const recLocked = computed(() => mirrorState.value === 'running' || mirrorState.value === 'starting')

// scrcpy --record 必须在启动时确定路径，不能用停止时的保存对话框。
function makeRecordPath() {
  // 与 API19 分段录屏一致：cfg.recordDir（留空跟随 cfg.outDir）下建 screenrecord_<时间戳> 子目录
  const base = (cfg.value.recordDir || cfg.value.outDir || '.').replace(/[\\/]$/, '')
  const stamp = ymdhms(new Date())
  return base + '/screenrecord_' + stamp + '/screenrecord_' + stamp + '_' + sanitizeSerial(selectedSerial.value) + '.mp4'
}

async function onStartClick() {
  const record = !!mirrorRecordWanted.value
  const path = record ? makeRecordPath() : ''
  const r = await startMirror({ record, recordPath: path })
  // API19 无 scrcpy --record：主进程忽略 record 参数，这里补起 screenrecord（显式绑会话 serial）
  if (record && r && r.mode === 'MINICAP_MINITOUCH') {
    mirrorRecordMode.value = 'SCREENRECORD'
    await startRec(selectedSerial.value)
  }
}

async function onStopClick() {
  // API19 的 screenrecord 是独立会话，先停它再停投屏，避免录屏残留到 180s 自动结束
  if (mirrorRecordMode.value === 'SCREENRECORD' && recording.value) await stopRec()
  await stopMirror()
}

function toggleLegacyRec() {
  if (recording.value) {
    stopRec()
    mirrorRecordMode.value = ''
  } else {
    startRec(selectedSerial.value)
    mirrorRecordMode.value = 'SCREENRECORD'
  }
}

function onTextSubmit(e) {
  const v = e.target.value
  if (v) injectMirrorText(v)
  e.target.value = ''
}
</script>

<template>
  <div class="mirror-view">
    <div class="mirror-toolbar">
      <button :disabled="!selectedSerial || mirrorState === 'running' || mirrorState === 'starting'" @click="onStartClick">{{ t('action.mirrorStart') }}</button>
      <button :disabled="mirrorState !== 'running'" @click="onStopClick">{{ t('action.mirrorStop') }}</button>
      <label class="mirror-rec-chk" :class="{ disabled: recLocked }" :title="t('mirror.recordHint')">
        <input type="checkbox" v-model="mirrorRecordWanted" :disabled="recLocked" />
        {{ t('mirror.recordWithMirror') }}
      </label>
      <button v-if="isLegacyMode && mirrorState === 'running'" @click="toggleLegacyRec">{{ recording ? t('action.stopRecord') : t('action.recordStart') }}</button>
      <span class="mirror-status">
        {{ t('mirror.status') }}: {{ mirrorState }}
        <template v-if="mirrorMode"> / {{ mirrorMode }}</template>
        <template v-if="mirrorDisplay.w"> / {{ mirrorDisplay.w }}x{{ mirrorDisplay.h }}</template>
        <span v-if="mirrorRecording || (isLegacyMode && recording)" class="mirror-recording"> · {{ t('mirror.recording') }}<template v-if="isLegacyMode && recordSegments"> #{{ recordSegments }}</template></span>
      </span>
      <input class="mirror-text" type="text" :placeholder="t('mirror.textPlaceholder')" :disabled="mirrorState !== 'running'" @keydown.enter="onTextSubmit" />
      <button :disabled="mirrorState !== 'running'" @click="sendMirrorKey(3)">{{ t('mirror.home') }}</button>
      <button :disabled="mirrorState !== 'running'" @click="sendMirrorKey(4)">{{ t('mirror.back') }}</button>
    </div>
    <div v-if="mirrorError" class="mirror-error">{{ mirrorError }}</div>
    <div v-if="mirrorRecordPath" class="mirror-record-path">{{ t('mirror.recordPath') }}{{ mirrorRecordPath }}</div>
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
      <template v-if="mirrorRecordMode === 'SCREENRECORD'"> · {{ t('mirror.recordHintLegacy') }}</template>
      <span v-if="!mirrorTouchAvailable && mirrorState === 'running'"> · {{ t('mirror.touchOff') }}</span>
      <span v-else> · {{ t('mirror.contacts') }}: {{ mirrorBounds.maxContacts }}</span>
    </div>
    <div class="mirror-foot" v-else>
      {{ t('mirror.scrcpyFoot') }}
      <template v-if="mirrorRecordMode === 'SCRCPY'"> · {{ t('mirror.recordHintScrcpy') }}</template>
    </div>
  </div>
</template>
