// ServiceRecord 组件名解析：多级点号类名不得被截断为 /com
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseServiceComponents, parseActivities, parseForegroundWindow } from '../shared/adb-parse.js'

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

test('parseActivities 只收 ActivityRecord 组件，排除 UID/路径误匹配', () => {
  const txt = [
    '    * Task{cf99fab #6 type=home A=10047:com.android.launcher3 U=0}',
    '      topResumedActivity=ActivityRecord{d189dfa u0 com.android.launcher3/.Launcher t6}',
    '      * Hist  #0: ActivityRecord{d189dfa u0 com.android.launcher3/.Launcher t6}',
    '        packageName=com.android.launcher3 processName=com.android.launcher3',
    '        app=ProcessRecord{d13d092 768:com.android.launcher3/u0a47}',
    '        Intent { act=android.intent.action.MAIN cmp=com.android.launcher3/.Launcher }',
    '        baseDir=/data/app/~~x==/com.android.launcher3-abc/base.apk',
    '    Resumed: ActivityRecord{d189dfa u0 com.android.launcher3/.Launcher t6}'
  ].join('\n')
  const parsed = parseActivities(txt)
  assert.deepEqual(parsed.list, ['com.android.launcher3/.Launcher'])
  assert.equal(parsed.resumed, 'com.android.launcher3/.Launcher')
  assert.ok(!parsed.list.some(x => x.endsWith('/u0a47') || x.endsWith('/com')))
})

test('parseActivities 保留多个真实组件并按前台项优先排序', () => {
  const txt = [
    '  topResumedActivity=ActivityRecord{a u0 com.example.app/.Main t1}',
    '  * ActivityRecord{b u0 com.other.app/.Other t2}',
    '  ResumedActivity: ActivityRecord{a u0 com.example.app/.Main t1}'
  ].join('\n')
  assert.deepEqual(parseActivities(txt), { resumed: 'com.example.app/.Main', topResumedActivity: 'com.example.app/.Main', list: ['com.example.app/.Main', 'com.other.app/.Other'] })
})

test('parseActivities 顶层 resumed 优先于覆盖层 mCurrentFocus，供锁定顶层包使用', () => {
  const txt = [
    '  mCurrentFocus=Window{dbed383 u0 com.android.systemui/.keyguard.KeyguardView}',
    '  topResumedActivity=ActivityRecord{a u0 com.example.app/.Main t1}',
    '  ResumedActivity: ActivityRecord{a u0 com.example.app/.Main t1}'
  ].join('\n')
  const parsed = parseActivities(txt)
  assert.equal(parsed.resumed, 'com.android.systemui/.keyguard.KeyguardView')
  assert.equal(parsed.topResumedActivity, 'com.example.app/.Main')
  assert.equal(parsed.list[0], 'com.example.app/.Main')
})

test('parseForegroundWindow 从 Window{} 中提取组件而非 Window{hash', () => {
  const txt = '  mCurrentFocus=Window{dbed383 u0 com.android.launcher3/com.android.launcher3.Launcher}'
  assert.equal(parseForegroundWindow(txt), 'com.android.launcher3/com.android.launcher3.Launcher')
  assert.equal(parseForegroundWindow('  mCurrentFocus=null'), '')
})
