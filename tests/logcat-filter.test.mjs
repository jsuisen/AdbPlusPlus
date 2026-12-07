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
