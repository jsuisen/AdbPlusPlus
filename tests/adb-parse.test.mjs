// ServiceRecord 组件名解析：多级点号类名不得被截断为 /com
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseServiceComponents } from '../shared/adb-parse.js'

test('parseServiceComponents 保留完整多级组件名', () => {
  const txt = [
    '  * ServiceRecord{a973db4 u0 com.android.providers.media.module/com.android.providers.media.fuse.ExternalStorageServiceImpl}',
    '  * ServiceRecord{d4ff345 u0 android.ext.services/.notification.Assistant}',
    '  * ServiceRecord{a28ec04 u0 com.android.systemui/.keyguard.KeyguardService}'
  ].join('\n')
  assert.deepEqual(parseServiceComponents(txt), [
    'com.android.providers.media.module/com.android.providers.media.fuse.ExternalStorageServiceImpl',
    'android.ext.services/.notification.Assistant',
    'com.android.systemui/.keyguard.KeyguardService'
  ])
})

test('parseServiceComponents 忽略非 ServiceRecord 行并去重', () => {
  const txt = [
    '  * ServiceRecord{x u0 com.example.app/.Foo}',
    '  * ServiceRecord{y u0 com.example.app/.Foo}',
    'random line com.example.app/.Bar'
  ].join('\n')
  assert.deepEqual(parseServiceComponents(txt), ['com.example.app/.Foo'])
})

test('parseServiceComponents 对空输入返回空数组', () => {
  assert.deepEqual(parseServiceComponents(''), [])
  assert.deepEqual(parseServiceComponents(null), [])
})
