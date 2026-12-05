<script setup>
// Monkey 压力测试弹窗
import { ref } from 'vue'
import * as State from '@/composables/state'
import { maskClose } from '@/composables/useConfig'
import { closeMonkeyModal, runMonkey } from '@/composables/useActions'
import { t } from '@/i18n'

const { monkeyModalOpen, monkeyPkg, monkeySeed, monkeyThrottle, monkeyCount } = State
const confirmed = ref(false)
</script>

<template>
  <div v-if="monkeyModalOpen" class="modal-mask" @click.self="maskClose(closeMonkeyModal)">
    <div class="modal">
      <div class="modal-head">{{ t('monkey.title') }}<button class="modal-x" :aria-label="t('common.close')" :title="t('common.close')" @click="closeMonkeyModal">×</button></div>
      <div class="modal-body">
        <label>{{ t('modal.package') }}<input v-model="monkeyPkg" placeholder="com.example.app" style="width:100%" /></label>
        <label>{{ t('monkey.seed') }}<input v-model="monkeySeed" :placeholder="t('monkey.seedHint')" style="width:100%" /></label>
        <label>{{ t('monkey.throttle') }}<input v-model="monkeyThrottle" :placeholder="t('monkey.countHint')" style="width:100%" /></label>
        <label>{{ t('monkey.count') }}<input v-model="monkeyCount" placeholder="1000" style="width:100%" /></label>
        <label class="danger-confirm"><input type="checkbox" v-model="confirmed" /><span class="danger-text">压力测试会向设备连续发送随机事件，可能导致应用异常或数据丢失，请确认仅在测试设备上执行。</span></label>
      </div>
      <div class="modal-foot">
        <button class="ghost" @click="closeMonkeyModal">{{ t('common.cancel') }}</button>
        <button class="primary" :disabled="!confirmed" @click="runMonkey">{{ t('common.start') }}</button>
      </div>
    </div>
  </div>
</template>
