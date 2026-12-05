// dumpsys 输出中 Java 风格 \\uXXXX 反转义的纯函数单测
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeUnicodeEscapes } from '../shared/text.js'

test('decodeUnicodeEscapes 反转义 dumpsys 的组件名', () => {
  assert.equal(decodeUnicodeEscapes('com.android.launcher3/\\u0a47'), 'com.android.launcher3/\u0a47')
})

test('decodeUnicodeEscapes 正确处理代理对', () => {
  assert.equal(decodeUnicodeEscapes('\\uD83D\\uDE00'), '\uD83D\uDE00')
})

test('decodeUnicodeEscapes 无转义时原样返回', () => {
  assert.equal(decodeUnicodeEscapes('com.example/.MainActivity'), 'com.example/.MainActivity')
  assert.equal(decodeUnicodeEscapes(''), '')
  assert.equal(decodeUnicodeEscapes(undefined), undefined)
})
