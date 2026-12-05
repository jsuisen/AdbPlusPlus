// 通用文本解码：adb/dumpsys 输出对非 ASCII 组件名会写成 Java 风格 \uXXXX。
// 在解析与展示前统一反转义；无转义序列时原样返回，避免无谓的字符串重建。
export function decodeUnicodeEscapes(input) {
  if (typeof input !== 'string' || input.indexOf('\\u') < 0) return input
  return input.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
}
