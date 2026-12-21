// Bootstrap：创建窗口、注册各模块 IPC。所有子进程调用收口在主进程。
import { app, BrowserWindow, Menu, ipcMain, nativeTheme, shell } from 'electron'
import { WINDOW_MINIMIZE, WINDOW_TOGGLE_MAX, WINDOW_CLOSE, WINDOW_IS_ALWAYS_ON_TOP, WINDOW_SET_THEME, WINDOW_TOGGLE_ALWAYS_ON_TOP, WINDOW_IS_MAXIMIZED, WINDOW_ZOOM_IN, WINDOW_ZOOM_OUT, WINDOW_MAXIMIZE_STATE, APP_META, APP_CHECK_UPDATE, APP_UPDATE_AVAILABLE } from '../shared/ipc-channels.js'
import { checkForUpdates } from './versioncheck.js'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerAdbIpc } from './adb.js'
import { registerDeviceFileIpc } from './devicefile.js'
import { registerLogcatIpc, stopAllLogcatSessions } from './logcat.js'
import { registerMediaIpc, stopAllRecordings } from './media.js'
import { registerMirrorIpc, stopAllMirrorSessions } from './mirror.js'
import { registerNetcapIpc } from './netcap.js'
import { registerOfflineLogIpc } from './offlinelog.js'
import { registerApkIpc } from './apk.js'
import { registerConfigIpc, loadConfig } from './config.js'
import { registerFileIpc } from './file.js'
import { registerAppLogIpc, startAppLog } from './applog.js'
import { registerFontsIpc } from './fonts.js'
import { registerSystemIpc } from './system.js'
import { registerDeviceTrackerIpc, stopDeviceTracker } from './devices.js'
import { registerI18nIpc } from './langpack-ipc.js'
import { getResourcesDir } from './tools.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
let win = null

// 自定义工具：隐藏默认应用菜单（否则会自带 View 缩放等加速器，与下方自定义缩放冲突/重复触发）
Menu.setApplicationMenu(null)

function createWindow() {
  // 主题必须在建窗前定下来：loadConfig 是同步读（main/config.js:86），无异步竞态。
  // nativeTheme 只服务系统文件对话框与 Chromium 内建控件；应用内部配色由渲染层 CSS 变量负责。
  const rawMode = loadConfig().theme
  const mode = rawMode === 'light' || rawMode === 'dark' ? rawMode : 'system'
  nativeTheme.themeSource = mode
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f2329' : '#f5f6f8', // 首帧即正确主题，消除启动白闪
    colorScheme: mode,   // 窗口级原生配色提示，影响滚动条/表单控件
    icon: path.join(getResourcesDir(), 'icon.ico'),  // 开发与打包都用同一份多尺寸图标
    frame: false,        // 去掉原生标题栏，改用菜单栏内自定义窗口控制
    thickFrame: true,     // Windows：保留可拖拽改变窗口大小的边框
    alwaysOnTop: false,   // 默认不置顶；每次启动都复位，由标题栏「置顶」按钮切换
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  if (process.env.ELECTRON_DEV) {
    const devPort = process.env.DEV_PORT || '5173'
    win.loadURL(`http://localhost:${devPort}`)
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }

  // 外部链接（关于页邮箱/GitHub 等）交给系统浏览器，不在应用窗口内打开。
  // 只放行 http(s) 与 mailto，其余协议一律拒绝，避免渲染层借此触发本地协议处理器。
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?:\/\/|mailto:)/i.test(url)) shell.openExternal(url).catch(() => {})
    return { action: 'deny' }
  })

  registerLogcatIpc(win)   // 需要 win 引用推送实时行
  registerDeviceTrackerIpc(win)   // 长驻跟踪设备连接事件，变化时推送渲染进程刷新
  registerAdbIpc()
  registerDeviceFileIpc()   // 设备文件浏览：主进程校验路径、执行 ls 与写操作
  registerMediaIpc(win)   // 分段录屏需 win 推送段事件
  registerMirrorIpc(win)   // 投屏：minicap 帧流 + minitouch 控制（需 win 推送帧与状态）
  registerNetcapIpc(win)   // 网络抓包：设备端 tcpdump 常驻 + 停止刷盘 + 按需 pull（需 win 推送事件）
  registerOfflineLogIpc(win) // 离线日志：设备端 nohup logcat 后台落盘，adbd 断开也不中断
  registerApkIpc()
  registerConfigIpc()
  registerI18nIpc()
  registerFileIpc()
  registerFontsIpc()   // 系统已安装字体列表（设置面板「日志字体」下拉用，零依赖读注册表）
  registerSystemIpc()  // 本机命令参数数组执行 + 顶部「+」终端快捷入口
  registerAppLogIpc()   // 程序日志运行时启停（设置页「程序日志路径」开关 / 目录）

  // 自定义标题栏：窗口控制（置顶切换 / 最小化 / 最大化切换 / 关闭）
  ipcMain.on(WINDOW_MINIMIZE, () => win.minimize())
  ipcMain.on(WINDOW_TOGGLE_MAX, () => {
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.on(WINDOW_CLOSE, () => win.close())
  ipcMain.handle(WINDOW_IS_MAXIMIZED, () => win.isMaximized())
  // 置顶：主进程读取窗口真实状态后翻转，返回实际结果供渲染层同步按钮显示。
  // 不用渲染层传目标值，避免界面状态与窗口状态漂移时点一次不生效。
  ipcMain.handle(WINDOW_IS_ALWAYS_ON_TOP, () => win.isAlwaysOnTop())
  // 主题切换：只改主进程的原生主题源（系统对话框/滚动条），渲染层 CSS 变量由调用方自行同步。
  ipcMain.handle(WINDOW_SET_THEME, (_e, mode) => {
    nativeTheme.themeSource = (mode === 'light' || mode === 'dark') ? mode : 'system'
    return nativeTheme.shouldUseDarkColors
  })
  ipcMain.handle(WINDOW_TOGGLE_ALWAYS_ON_TOP, () => {
    win.setAlwaysOnTop(!win.isAlwaysOnTop())
    return win.isAlwaysOnTop()
  })
  win.on('maximize', () => win.webContents.send(WINDOW_MAXIMIZE_STATE, true))
  win.on('unmaximize', () => win.webContents.send(WINDOW_MAXIMIZE_STATE, false))

  // 运行环境元信息（关于弹窗展示）：版本号以 package.json semver 为单一事实来源
  ipcMain.handle(APP_META, () => ({ version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node }))

  // 手动「版本检测」：渲染进程（关于弹窗按钮 / 升级对话框）主动调用，返回检测结果（或错误）
  ipcMain.handle(APP_CHECK_UPDATE, async () => { try { return await checkForUpdates() } catch (e) { return { error: e.message } } })

  // 缩放（供渲染进程 ctrl+滚轮 调用）：步进 0.1、范围 0.3~3
  ipcMain.on(WINDOW_ZOOM_IN, () => {
    const f = win.webContents.getZoomFactor()
    win.webContents.setZoomFactor(Math.min(f + 0.1, 3))
  })
  ipcMain.on(WINDOW_ZOOM_OUT, () => {
    const f = win.webContents.getZoomFactor()
    win.webContents.setZoomFactor(Math.max(f - 0.1, 0.3))
  })

  // 缩放（键盘）：Ctrl/Cmd + +/-/0。在主进程用 before-input-event 拦截，按物理键 code 匹配，布局无关最稳。
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    if (!input.control && !input.meta) return
    const code = input.code
    const key = input.key
    const isIn = code === 'Equal' || code === 'NumpadAdd' || key === '+' || key === '='
    const isOut = code === 'Minus' || code === 'NumpadSubtract' || key === '-'
    const isReset = code === 'Digit0' || code === 'Numpad0' || key === '0'
    if (!isIn && !isOut && !isReset) return
    event.preventDefault()
    const f = win.webContents.getZoomFactor()
    if (isReset) win.webContents.setZoomFactor(1)
    else if (isIn) win.webContents.setZoomFactor(Math.min(f + 0.1, 3))
    else win.webContents.setZoomFactor(Math.max(f - 0.1, 0.3))
  })
}

app.whenReady().then(() => {
  startAppLog(loadConfig())   // 按配置决定是否把程序运行/调试日志落盘（窗口创建前尽早开启，多捕获启动期日志）
  createWindow()
  // 启动后 30 秒异步检测一次版本升级（受「启动时检测版本升级」配置开关控制）；有更新才推送渲染进程
  if (loadConfig().checkUpdateOnStartup) {
    setTimeout(() => {
      checkForUpdates()
        .then(r => { if (r && r.hasUpdate) win.webContents.send(APP_UPDATE_AVAILABLE, r) })
        .catch(() => {})
    }, 30000)
  }
})
// 退出清理：渲染进程的 useApp.onBeforeUnmount 在关窗时不会执行（Electron 直接销毁渲染进程），
// 长驻 adb 子进程（logcat / 设备跟踪）必须由主进程在退出前统一收掉。
// 离线抓包 / 离线日志刻意不在退出时停止：设备端 nohup 进程继续写盘，重开软件按 PID 文件恢复状态。
// 设备端 pkill 走 adb 可能挂起，加 3 秒兜底超时，不让清理卡住退出。
let quitting = false
app.on('before-quit', (e) => {
  if (quitting) return          // 清理完成后 app.quit() 二次触发，直接放行
  quitting = true
  e.preventDefault()
  const cleanup = (async () => {
    stopAllLogcatSessions()
    stopAllMirrorSessions()
    stopAllRecordings()   // 分段录屏：只发 SIGINT 让设备端写 moov，不留损坏文件
    stopDeviceTracker()
  })()
  let timer
  const timeout = new Promise((r) => { timer = setTimeout(r, 3000) })
  Promise.race([cleanup.catch(() => {}), timeout]).finally(() => { clearTimeout(timer); app.quit() })
})

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
