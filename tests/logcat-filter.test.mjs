// 日志视图层过滤：选中应用/进程后严格按 PID 过滤；只有进程快照整体缺失时才降级保行。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchLogLine, LEVEL_PRI } from '../src/composables/shared.js'

const ctx = (pkg, pidMap, byPkg = false, allowUnknownPid = false) => ({
  hasLvl: false, lvlPri: LEVEL_PRI.D, tag: '', tagWhole: false,
  txt: '', re: null, pkg, byPkg, pidMap, allowUnknownPid
})
const line = (pid, msg = 'x') => ({ pid, tid: 1, level: 'I', tag: 'T', msg })

test('按进程名过滤：命中的包保留，已知的不同包丢弃', () => {
  const c = ctx('com.example.app:remote', { '100': 'com.example.app:remote', '200': 'com.google.android.gms.persistent' })
  assert.equal(matchLogLine(line(100), c), true)
  assert.equal(matchLogLine(line(200), c), false)
})

test('按基础包名过滤：覆盖同包多进程', () => {
  const c = ctx('com.example.app', { '100': 'com.example.app', '101': 'com.example.app:remote', '200': 'com.google.android.gms.persistent' }, true)
  assert.equal(matchLogLine(line(100), c), true)
  assert.equal(matchLogLine(line(101), c), true)
  assert.equal(matchLogLine(line(200), c), false)
})

test('快照非空时，映射查不到的 PID 必须丢弃（system_server 不得混入选中进程）', () => {
  const c = ctx('com.example.app', { '22463': 'com.example.app' })
  assert.equal(matchLogLine(line(22463), c), true)
  assert.equal(matchLogLine(line(3519), c), false, 'system_server 不在应用进程快照中，必须丢弃')
})

test('按包名过滤时同样丢弃快照外的 PID', () => {
  const c = ctx('com.example.app', { '100': 'com.example.app' }, true)
  assert.equal(matchLogLine(line(100), c), true)
  assert.equal(matchLogLine(line(301), c), false)
  assert.equal(matchLogLine(line(302), c), false)
})

test('快照整体缺失时降级保行，避免首次拉取/失败导致空屏', () => {
  const c = ctx('com.example.app', {}, false, true)
  assert.equal(matchLogLine(line(301), c), true)
  assert.equal(matchLogLine(line(302), c), true)
})

test('级别 / Tag / 关键字过滤仍然生效', () => {
  const c = { ...ctx(''), hasLvl: true, lvlPri: LEVEL_PRI.W, tag: 'foo', tagWhole: true, txt: 'bar', re: null }
  assert.equal(matchLogLine({ pid: 1, level: 'I', tag: 'foo', msg: 'bar' }, c), false)
  assert.equal(matchLogLine({ pid: 1, level: 'E', tag: 'foo', msg: 'bar' }, c), true)
  assert.equal(matchLogLine({ pid: 1, level: 'E', tag: 'foo ', msg: 'bar' }, c), true)
  assert.equal(matchLogLine({ pid: 1, level: 'E', tag: 'other', msg: 'bar' }, c), false)
})

// 语义扩展：关键字过滤同时匹配 fmtLineOf 显示出来的 PID→包名段。
const realLine = { pid: 30455, tid: 30455, level: 'I', tag: 'ait_ShortcutKeyReceiver', msg: 'onReceive|action:com.chinamobile.action.KEY_PRESS_DOWN' }
const realPidMap = { '30455': 'com.ain.ipc.hall.launcher', '3519': 'system_server' }

test('关键字普通模式：命中 PID→包名映射（用户复现场景）', () => {
  const c = { ...ctx('', realPidMap), txt: 'com.ain.ipc.hall.launcher' }
  assert.equal(matchLogLine(realLine, c), true)
})

test('关键字普通模式：不命中映射外的包名，也不误命中无映射行', () => {
  const c = { ...ctx('', realPidMap), txt: 'com.ain.ipc.hall.launcher' }
  assert.equal(matchLogLine({ ...realLine, pid: 999 }, c), false)
  const noMap = { ...ctx('', {}), txt: 'com.ain.ipc.hall.launcher' }
  assert.equal(matchLogLine(realLine, noMap), false)
})

test('关键字正则模式：正文 / Tag / 包名三处都能命中', () => {
  const c = { ...ctx('', realPidMap), txt: 'com\\.ain\\.', re: /com\.ain\./i }
  assert.equal(matchLogLine(realLine, c), true)
  assert.equal(matchLogLine({ ...realLine, pid: 999, msg: 'com.ain.in.msg' }, c), true)
  assert.equal(matchLogLine({ ...realLine, pid: 999, tag: 'com.ain.Tag', msg: '' }, c), true)
  assert.equal(matchLogLine({ ...realLine, pid: 999, tag: 'Other', msg: '' }, c), false)
})

test('过滤条件叠加：Tag + 关键字包名 + 级别 + 包名进程下拉按 AND 生效', () => {
  const c = {
    ...ctx('com.ain.ipc.hall.launcher', realPidMap, true),
    hasLvl: true, lvlPri: LEVEL_PRI.I,
    tag: 'ait_', tagWhole: false,
    txt: 'com.ain.ipc.hall.launcher', re: null
  }
  assert.equal(matchLogLine(realLine, c), true)
  assert.equal(matchLogLine({ ...realLine, tag: 'PackageManager' }, c), false, 'Tag 不匹配必须丢弃')
  assert.equal(matchLogLine({ ...realLine, level: 'D' }, c), false, '级别不匹配必须丢弃')
  assert.equal(matchLogLine({ ...realLine, pid: 999 }, c), false, '进程下拉必须仍然限制 PID')
})

test('合并模式开关：普通关键字仅在开启时命中 Tag', () => {
  const base = { ...ctx('', realPidMap), txt: 'shortcutkeyreceiver' }
  assert.equal(matchLogLine(realLine, base), false, '未开启时普通关键字不查 Tag')
  assert.equal(matchLogLine(realLine, { ...base, txtMatchTag: true }), true, '合并模式普通关键字命中 Tag')
})
