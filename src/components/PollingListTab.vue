<script setup>
import { t } from '@/i18n'
import AppSelect from './AppSelect.vue'
// 轮询检测列表 Tab：Service / 进程 / 线程 / 前台Activity 四个列表共用的
// 工具栏（过滤 + 可选查询方式 + 开始/停止 + 刷新 + 可选复制 + 自动刷新 + 间隔）与 加载中/未开始/结果框 骨架。
// 列表体各 Tab 不同，经默认 slot 传入。filter/auto/interval 经 defineModel 双向绑定到 state 层 ref。
const filter = defineModel('filter')
const auto = defineModel('auto')
const interval = defineModel('interval')

defineProps({
  running: { type: Boolean, default: false },
  loading: { type: Boolean, default: false },
  label: { type: String, required: true },        // 结果框标题，如「前台 Activity」
  loadingText: { type: String, required: true }, // 加载中文案
  emptyText: { type: String, required: true },   // 未开始文案的宾语，如「前台 Activity」
  count: { type: Number, default: 0 },            // -1 = 隐藏条数（原文模式无解析条目数）
  matched: { type: Number, default: 0 },
  serial: { type: String, default: '' },
  queryMode: { type: Number, default: 0 },
  queryOptions: { type: Array, default: () => [] },
  copyable: { type: Boolean, default: false },
  filterPlaceholder: { type: String, default: '' }
})

defineEmits(['toggle', 'refresh', 'changeQuery', 'copy'])
</script>

<template>
  <div class="listarea">
    <div class="list-toolbar">
      <input class="list-filter" v-model="filter" :disabled="!running" :placeholder="filterPlaceholder || t('polling.filterPlaceholder', { n: count })" />
      <AppSelect v-if="queryOptions.length" class="query-select" :model-value="queryMode" :options="queryOptions"
                 :title="queryOptions.find(o => o.value === queryMode)?.label" @change="$emit('changeQuery', $event)" />
      <button :class="running ? 'danger' : 'primary'" @click="$emit('toggle')">{{ running ? t('common.stop') : t('common.start') }}</button>
      <button :disabled="!running" @click="$emit('refresh')">{{ t('common.refresh') }}</button>
      <button v-if="copyable" :disabled="!running" @click="$emit('copy')">{{ t('common.copy') }}</button>
      <label class="auto-chk"><input type="checkbox" v-model="auto" :disabled="!running" /> {{ t('polling.auto') }}</label>
      <label class="auto-int">{{ t('polling.interval') }}<input type="number" min="1" v-model="interval" class="auto-int-input" :disabled="!running" /></label>
    </div>
    <div v-if="loading" class="muted">{{ loadingText }}</div>
    <div v-else-if="!running" class="muted">{{ t('polling.emptyHint', { dev: serial || t('common.device'), label: emptyText }) }}</div>
    <div v-else class="info-block">
      <div class="info-label">{{ label }}<span v-if="count >= 0">{{ t('polling.count', { n: count, m: filter ? t('polling.matched', { c: matched }) : '' }) }}</span></div>
      <div class="svc-list">
        <slot />
      </div>
    </div>
  </div>
</template>
