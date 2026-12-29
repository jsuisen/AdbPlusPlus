// 运行期验证：真正 import state/logcat.js 并求一次 displayLogs.value。
// 静态 check（纯文本扫描）、matchLogLine 纯函数单测、vite build（只打包不执行）都抓不到
// `export { X } from 'y'` 不创建本地绑定这类错误；必须实际求值模块内的 computed。
// 用 node --experimental-loader=./tests/alias-loader.mjs 运行（package.json 的 test 脚本走 NODE_OPTIONS）。
import { test } from 'node:test'
import assert from 'node:assert/strict'

// core.js / result.js 在模块作用域访问 window.api；测试里给一个最小 stub。
globalThis.window = {
  api: { invoke: () => Promise.resolve({}), send: () => {}, on: () => () => {} },
  addEventListener: () => {}, removeEventListener: () => {}, getSelection: () => null,
  innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1,
  requestAnimationFrame: (cb) => setTimeout(cb, 0)
}
globalThis.document = {
  addEventListener: () => {}, removeEventListener: () => {}, createElement: () => ({ style: {} })
}

test('displayLogs 首次求值不抛 ReferenceError（LEVEL_PRI 本地绑定存在）', async () => {
  const m = await import('../src/composables/state/logcat.js')
  const { activeLogSerial } = await import('../src/composables/state/devices.js')
  // 显式断言 LEVEL_PRI 经模块导出且值正确
  assert.equal(m.LEVEL_PRI.D, 1)
  assert.equal(m.LEVEL_PRI.E, 4)

  // 设置一条日志与过滤条件，强制 displayLogs 进入含 LEVEL_PRI[lvl] 的代码路径。
  m.logsMap['test-serial'] = [{ id: 'l_1', pid: 100, tid: 1, level: 'I', tag: 'Tag', msg: 'hello' }]
  m._logFilter['test-serial'] = { ...m.LOG_FILTER_DEFAULTS(), level: 'I' }
  activeLogSerial.value = 'test-serial'

  let rows
  assert.doesNotThrow(() => { rows = m.displayLogs.value }, 'displayLogs 求值不应抛 ReferenceError')
  assert.deepEqual(rows.map((x) => x.id), ['l_1'])

  // 级别过滤路径：level=E 应把 I 级行滤掉，确证 LEVEL_PRI 真的参与判定
  m._logFilter['test-serial'].level = 'E'
  assert.deepEqual(m.displayLogs.value, [])
})

test('displayLogs 选中进程后不混入快照外的 PID；快照整体为空时才降级保行', async () => {
  const m = await import('../src/composables/state/logcat.js')
  const { activeLogSerial } = await import('../src/composables/state/devices.js')
  const serial = 'display-filter-serial'
  m.logsMap[serial] = [
    { id: 'l_sys', pid: 3519, tid: 9390, level: 'I', tag: 'WifiService', msg: 'getConnectionInfo uid=1000' },
    { id: 'l_app', pid: 22463, tid: 22448, level: 'I', tag: 'WsMMapper', msg: 'send success' }
  ]
  m._logFilter[serial] = { ...m.LOG_FILTER_DEFAULTS(), level: 'D', pkg: 'com.example.app' }
  // 主进程 adb:ps 只返回应用进程，system_server(3519) 不在快照里
  m.procsMap[serial] = [{ pid: '22463', pkg: 'com.example.app' }]
  activeLogSerial.value = serial

  assert.deepEqual(m.displayLogs.value.map((x) => x.id), ['l_app'], 'system_server 日志不得混入选中进程')

  // 进程快照整体缺失（首次拉取/失败）：无法判定 PID 归属，降级保行避免空屏
  m.procsMap[serial] = []
  assert.deepEqual(m.displayLogs.value.map((x) => x.id), ['l_sys', 'l_app'])
})

test('displayLogs 关键字过滤命中 PID→包名映射，且进程下拉/快照变化会触发缓存重建', async () => {
  const m = await import('../src/composables/state/logcat.js')
  const { activeLogSerial } = await import('../src/composables/state/devices.js')
  const serial = 'display-keyword-pkg-serial'
  m.logsMap[serial] = [
    { id: 'l_pkg', pid: 30455, tid: 30455, level: 'I', tag: 'ait_EsAppActivity', msg: 'shortcutKey|keyCode:501' }
  ]
  m.procsMap[serial] = [{ pid: '30455', pkg: 'com.ain.ipc.hall.launcher' }]
  m._logFilter[serial] = { ...m.LOG_FILTER_DEFAULTS(), level: 'D', text: 'com.ain.ipc.hall.launcher' }
  activeLogSerial.value = serial

  assert.deepEqual(m.displayLogs.value.map((x) => x.id), ['l_pkg'], '关键字应命中显示行里的 /package 段')

  // 进程快照换成别的包：pidMap 引用变化必须让增量缓存整表重建，不能沿用旧命中
  m.procsMap[serial] = [{ pid: '30455', pkg: 'com.other.app' }]
  assert.deepEqual(m.displayLogs.value.map((x) => x.id), [])

  // 进程下拉另选一个包时，关键字命中也不能越过 PID 过滤（AND 语义）
  m.procsMap[serial] = [{ pid: '30455', pkg: 'com.ain.ipc.hall.launcher' }]
  m._logFilter[serial].pkg = 'com.other.app'
  assert.deepEqual(m.displayLogs.value.map((x) => x.id), [])
})

test('窄过滤下追加命中日志必须触发 displayLogs 依赖更新（同一引用 bug 回归）', async () => {
  const { watch, nextTick } = await import('vue')
  const m = await import('../src/composables/state/logcat.js')
  const { activeLogSerial } = await import('../src/composables/state/devices.js')
  const serial = 'display-delta-ref-serial'
  m.logsMap[serial] = [
    { id: 'l_1', pid: 100, tid: 1, level: 'I', tag: 'ait_Foo', msg: 'first line' }
  ]
  // 窄过滤：命中行数远小于 maxRender，旧实现会走「返回同一 rows 引用」的增量分支
  m._logFilter[serial] = { ...m.LOG_FILTER_DEFAULTS(), level: 'D', tag: 'ait_' }
  activeLogSerial.value = serial

  assert.deepEqual(m.displayLogs.value.map((x) => x.id), ['l_1'])

  let changed = 0
  const stop = watch(m.displayLogs, () => { changed++ })
  try {
    await nextTick()
    changed = 0
    // 追加一条同样命中的日志：响应式依赖 logsMap 变化会令 computed 重新求值，
    // 必须返回新引用才能通知 watch（否则窄过滤下新日志「始终为空」）
    m.logsMap[serial].push({ id: 'l_2', pid: 100, tid: 1, level: 'I', tag: 'ait_Bar', msg: 'second line' })
    await nextTick()
    assert.ok(changed > 0, '追加命中日志后 displayLogs 必须触发依赖更新')
    assert.deepEqual(m.displayLogs.value.map((x) => x.id), ['l_1', 'l_2'])
  } finally {
    stop()
  }
})

test('合并模式：隐藏的 Tag 条件不参与过滤，普通关键字命中 Tag；切回普通模式恢复原语义', async () => {
  const m = await import('../src/composables/state/logcat.js')
  const { activeLogSerial } = await import('../src/composables/state/devices.js')
  const { cfg } = await import('../src/composables/state/core.js')
  const serial = 'display-merged-filter-serial'
  m.logsMap[serial] = [
    { id: 'l_tag', pid: 30455, tid: 30455, level: 'I', tag: 'ait_ShortcutKeyReceiver', msg: 'onReceive|keyCode:501' }
  ]
  m.procsMap[serial] = [{ pid: '30455', pkg: 'com.ain.ipc.hall.launcher' }]
  // tag 是合并前遗留的隐藏条件；合并开启后必须被忽略，否则单框模式仍会被旧 Tag 条件污染。
  m._logFilter[serial] = { ...m.LOG_FILTER_DEFAULTS(), level: 'D', tag: 'NoSuchTag', text: 'ShortcutKeyReceiver' }
  activeLogSerial.value = serial

  cfg.value.mergeTagKeywordFilter = true
  try {
    assert.deepEqual(m.displayLogs.value.map((x) => x.id), ['l_tag'], '合并模式：关键字普通文本命中 Tag，且忽略隐藏 Tag 条件')
    cfg.value.mergeTagKeywordFilter = false
    assert.deepEqual(m.displayLogs.value.map((x) => x.id), [], '普通模式：隐藏 Tag 条件恢复生效，普通关键字不查 Tag')
  } finally {
    cfg.value.mergeTagKeywordFilter = false
  }
})

test('mergedView：注释锚定行滚出显示窗口后随日志滚出，不再残留末尾', async () => {
  const m = await import('../src/composables/state/logcat.js')
  const { activeLogSerial } = await import('../src/composables/state/devices.js')
  const { cfg } = await import('../src/composables/state/core.js')
  const serial = 'merged-note-anchor-serial'
  const mk = (i) => ({ id: 'l' + i, pid: 100, tid: 1, level: 'I', tag: 'Tag', msg: 'line ' + i })
  m.logsMap[serial] = [mk(1), mk(2), mk(3)]
  m._logFilter[serial] = { ...m.LOG_FILTER_DEFAULTS(), level: 'D' }
  // 注释锚定在 l3（当时的最后一行），模拟「底部回车新增空白行」
  m.notesMap[serial] = [{ id: 'n1', kind: 'note', text: '', anchorId: 'l3', editing: true, savedLen: 0 }]
  activeLogSerial.value = serial
  const prevMax = cfg.value.maxRender
  cfg.value.maxRender = 3   // 只显示尾部 3 行，让锚定行尽快滚出窗口
  try {
    assert.deepEqual(m.mergedView.value.map((x) => x.id), ['l1', 'l2', 'l3', 'n1'], '锚定行在窗口内时注释紧跟其后')
    m.logsMap[serial].push(mk(4), mk(5), mk(6))
    // 窗口滑到 l4/l5/l6，l3 已滚出；注释必须随之滚出，不能被补到末尾「残留」
    assert.deepEqual(m.mergedView.value.map((x) => x.id), ['l4', 'l5', 'l6'], '锚定行滚出后注释不得补到末尾')
    // __tail__ 锚点（空日志时插入）没有对应日志行，仍应显示在末尾
    m.notesMap[serial].push({ id: 'n2', kind: 'note', text: '', anchorId: '__tail__', editing: true, savedLen: 0 })
    assert.equal(m.mergedView.value.map((x) => x.id).pop(), 'n2', '__tail__ 注释仍显示在末尾')
  } finally {
    cfg.value.maxRender = prevMax
  }
})

test('maxRender 上限 1 亿：有效值收敛、缓冲上限随配置放大、极小值仍按原语义生效', async () => {
  const m = await import('../src/composables/state/logcat.js')
  const { cfg } = await import('../src/composables/state/core.js')
  assert.equal(m.MAX_RENDER_HARD_CAP, 100000000)
  assert.equal(m.MAX_RENDER_RECOMMENDED, 100000)
  const prevMax = cfg.value.maxRender
  try {
    // 未配置/非法值回落默认 20000
    cfg.value.maxRender = undefined
    assert.equal(m.effectiveMaxRender.value, m.DEFAULT_MAX_RENDER)
    // 小于 MAX_BUFFER 的值仍按原语义截取尾部（测试夹具依赖极小 maxRender）
    cfg.value.maxRender = 3
    assert.equal(m.effectiveMaxRender.value, 3)
    assert.equal(m.logBufferLimit.value, m.MAX_BUFFER, '小 maxRender 时缓冲保底 MAX_BUFFER')
    // 超过硬上限收敛到 1 亿
    cfg.value.maxRender = 999999999999
    assert.equal(m.effectiveMaxRender.value, m.MAX_RENDER_HARD_CAP)
    // 调大后缓冲上限同步放大，避免「配置超过缓冲上限变空配置」
    cfg.value.maxRender = 1000000
    assert.equal(m.effectiveMaxRender.value, 1000000)
    assert.equal(m.logBufferLimit.value, 1000000)
  } finally {
    cfg.value.maxRender = prevMax
  }
})
