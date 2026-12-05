// afterPack：在 exe 落盘后单独写版本资源。
// 背景：electron-builder 自带的 rcedit 步骤（signAndEditResources）在 exe 刚生成、
// 尚未释放句柄时执行，首次常因 "Unable to commit changes" 失败并打印红色 ⨯，
// 虽会重试成功但日志误导。这里关闭其内置 rcedit（electron-builder.yml 的
// win.signAndEditExecutable: false），改在本钩子中一次性写入，无并发冲突、无红字。
const path = require('node:path')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return

  const appOutDir = context.appOutDir
  const exeName = context.packager.appInfo.productFilename || 'adb++'
  const exePath = path.join(appOutDir, exeName + '.exe')
  if (!fs.existsSync(exePath)) throw new Error('[afterPack] exe 不存在: ' + exePath)

  // rcedit 来自 electron-builder 缓存（与内置 rcedit 同源）
  const cacheRoot = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache', 'winCodeSign')
    : ''
  let rcedit = ''
  if (cacheRoot && fs.existsSync(cacheRoot)) {
    const dirs = fs.readdirSync(cacheRoot).filter(d => d.startsWith('winCodeSign-')).sort().reverse()
    for (const d of dirs) {
      const p = path.join(cacheRoot, d, 'rcedit-x64.exe')
      if (fs.existsSync(p)) { rcedit = p; break }
    }
  }
  if (!rcedit) {
    console.warn('[afterPack] 未找到 rcedit-x64.exe，跳过版本资源写入（exe 仍可用，仅缺版本信息）')
    return
  }

  const projectDir = path.resolve(__dirname, '..')
  const pkg = require('../package.json')
  const iconPath = path.join(projectDir, 'resources', 'icon.ico')
  const ver = pkg.version
  const args = [
    exePath,
    '--set-version-string', 'FileDescription', pkg.description || 'ADB++',
    '--set-version-string', 'ProductName', context.packager.appInfo.productName || 'ADBEnhanceTool',
    '--set-version-string', 'LegalCopyright', pkg.build?.copyright || 'Copyright © 2026',
    '--set-file-version', ver,
    '--set-product-version', ver + '.0',
    '--set-version-string', 'InternalName', exeName,
    '--set-version-string', 'OriginalFilename', '',
    '--set-version-string', 'CompanyName', pkg.author || 'AI审核人员'
  ]
  if (fs.existsSync(iconPath)) args.push('--set-icon', iconPath)

  execFileSync(rcedit, args, { stdio: 'inherit' })
  console.log('[afterPack] 版本资源写入完成: ' + ver)
}
