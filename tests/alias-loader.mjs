// 测试用 ESM loader：把 Vite 的 '@/...' 与 '@shared/...' 别名映射到源码目录，
// 让 node --test 能直接 import 渲染层模块（check 是静态扫描、build 只打包，抓不到运行期绑定错误）。
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Vite 会把 '@/i18n' 解析到 src/i18n/index.js；Node ESM 不支持目录 import，这里补上。
function withIndex(target) {
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) return path.join(target, 'index.js')
  return target
}

export function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('@/')) {
    const target = withIndex(path.join(ROOT, 'src', specifier.slice(2)))
    return nextResolve(pathToFileURL(target).href, context)
  }
  if (specifier.startsWith('@shared/')) {
    const target = withIndex(path.join(ROOT, 'shared', specifier.slice(8)))
    return nextResolve(pathToFileURL(target).href, context)
  }
  return nextResolve(specifier, context)
}
