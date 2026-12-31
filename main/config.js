// 配置持久化：快捷命令、过滤条件、上次序列号、导出目录等存到 exe/工程根同级的 JSON。
import { ipcMain, app } from 'electron'
import { CONFIG_GET, CONFIG_SAVE } from '../shared/ipc-channels.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { initMainI18n, localeFromSystem, setMainLocale } from './i18n.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// 配置文件存放目录：与 exe（打包态）或工程根（开发态，含 logs 目录）同级，方便整体拷贝/便携。
// 风险：若安装到受控目录（如 C:\Program Files），普通权限无法写入，需以管理员运行或选择可写目录安装。
function configDir() {
  if (app.isPackaged) return path.dirname(app.getPath('exe'))
  return path.resolve(__dirname, '..')
}

// 配置文件默认位置（与 exe/工程根同级）
function defaultCfgPath() {
  return path.join(configDir(), 'adbtool-config.json')
}

// 指针文件：固定在 userData，记录用户自定义的配置文件路径。
// “配置文件路径”本身也要被记住，程序重启后得有个永远可写的地方找回它；userData 不受 Program Files 权限限制。
const pointerPath = path.join(app.getPath('userData'), 'adbtool-path.json')

// 解析真实配置文件路径：指针里有自定义路径就用它，否则用默认位置
function resolveCfgPath() {
  try {
    const p = JSON.parse(fs.readFileSync(pointerPath, 'utf8')).configPath
    if (typeof p === 'string' && p.trim()) return p.trim()
  } catch {}
  return defaultCfgPath()
}

// 当前生效的配置文件路径（load 时确定，save 时更新）
let activeCfgPath = defaultCfgPath()

// 自动保存日志的默认落盘目录：打包后取 exe 所在目录；开发态取工程根（main 的上一级）。
export function defaultOutDir() {
  if (app.isPackaged) return path.dirname(app.getPath('exe'))
  return path.resolve(__dirname, '..')
}

// 背景分区参数：旧配置/导入文件可能缺子键或带非法值，统一在这里收敛形状。
function normalizeBgZones(raw) {
  const out = {}
  for (const k of ['chrome', 'log']) {
    const z = (raw && typeof raw === 'object' && raw[k] && typeof raw[k] === 'object') ? raw[k] : {}
    let color = typeof z.color === 'string' ? z.color.trim() : ''
    if (/^#[0-9a-fA-F]{3}$/.test(color)) {
      color = '#' + color.slice(1).split('').map(c => c + c).join('').toLowerCase()
    } else if (/^#[0-9a-fA-F]{6}$/.test(color)) {
      color = color.toLowerCase()
    } else {
      color = ''
    }
    let alpha = Number(z.alpha)
    if (!Number.isFinite(alpha)) alpha = 100
    alpha = Math.max(0, Math.min(100, Math.round(alpha)))
    out[k] = { enabled: !!z.enabled, color, alpha }
  }
  return out
}

// 终端快捷入口形状收敛：只接受合法 shell 与非空名称/路径，重名只保留第一项。
function normalizeTerminalShortcuts(raw) {
  const arr = Array.isArray(raw) ? raw : []
  const shells = ['cmd', 'powershell', 'bash']
  const seen = new Set()
  const out = []
  for (const it of arr) {
    if (!it || typeof it !== 'object') continue
    const name = String(it.name || '').trim()
    const p = String(it.path || '').trim()
    if (!name || !p || seen.has(name)) continue
    seen.add(name)
    out.push({ name, path: p, shell: shells.includes(it.shell) ? it.shell : 'cmd' })
  }
  return out
}

// 侧边栏布局形状收敛：配置里只存「组顺序/显隐/组名/子节点 id 引用」，动作定义仍在代码 catalog。
// 主进程不知道 catalog，只做形状校验 + 去重 + 限量；id 有效性由渲染层解析时判定（解析不到就丢弃）。
const SIDEBAR_MAX_GROUPS = 30
const SIDEBAR_MAX_ITEMS = 100
function normalizeSidebarLayout(raw) {
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {}
  const arr = Array.isArray(src.groups) ? src.groups : []
  const groups = []
  const seenGroups = new Set()
  for (const g of arr) {
    if (!g || typeof g !== 'object' || Array.isArray(g)) continue
    const id = String(g.id == null ? '' : g.id).trim()
    if (!id || seenGroups.has(id)) continue
    seenGroups.add(id)
    const itemArr = Array.isArray(g.items) ? g.items : []
    const items = []
    const seenItems = new Set()
    for (const it of itemArr) {
      if (!it || typeof it !== 'object' || Array.isArray(it)) continue
      const iid = String(it.id == null ? '' : it.id).trim()
      if (!iid || seenItems.has(iid)) continue
      seenItems.add(iid)
      items.push({ id: iid, visible: !!it.visible })
      if (items.length >= SIDEBAR_MAX_ITEMS) break
    }
    groups.push({ id, label: String(g.label == null ? '' : g.label), visible: !!g.visible, items })
    if (groups.length >= SIDEBAR_MAX_GROUPS) break
  }
  return { groups }
}

const DEFAULT = {
  lang: '',            // 界面语言 id：空 = 首次启动按系统语言探测；外部语言包 id 亦可直接写这里
  theme: 'system',     // 界面主题：'system' 跟随系统 / 'light' 浅色 / 'dark' 深色；非法值在启动时回落 system
  sidebarWidth: 208,   // 左侧侧边栏宽度（px），拖拽右边缘调整；160~480，与渲染侧 shared.js 同规则
  sidebarLayout: { groups: [] }, // 侧边栏布局：组顺序/显隐/组名/子节点引用；空 groups = 未配置，渲染层回退代码 catalog
  bgEnabled: false,    // 自定义背景总开关：关闭后背景图与两区背景色/透明度全部失效
  bgImage: '',         // 背景图路径（只存路径；data URL 运行时生成，不落盘）
  bgZones: normalizeBgZones(), // { chrome, log } 各自 enabled / color / alpha
  keycodeLangMode: 'follow', // KEYCODE 描述语言：'follow' 跟随界面 / 'en' 始终英文（本机偏好，不随设置导入导出）
  quickCommands: [],   // [{ name, args: string[] }]
  terminalShortcuts: [], // 顶部「+」终端快捷入口：[{ name, path, shell: cmd|powershell|bash }]
  levelFilter: '',     // V/D/I/W/E/F 或空
  tagFilter: '',
  textFilter: '',
  lastSerial: '',
  hiddenSerials: [],   // 用户点过「关闭」的网络设备：不再在侧栏显示，直到再次连接成功
  outDir: '',          // 空 → 落到 exe 所在目录
  targetPkg: '',
  configPath: '',      // 自定义 adbtool-config.json 路径（完整文件路径，含文件名）；空 → 用默认位置（exe/工程根同级）
  autoLog: false,      // 是否自动写日志到磁盘
  appLogEnabled: false, // 是否把程序自身运行/调试日志（console.*）落盘到 app.log
  appLogDir: '',       // 程序日志落盘目录：空 → 落到 exe 所在目录
  debugClickToast: false, // 调试开关：开启后侧栏按钮点击弹「已点击：xxx」提示；默认关闭
  logColors: {},
  logFont: { size: 12, family: '"Cascadia Code", Consolas, monospace', bold: false }, // 日志窗口字体：大小(px)/类型/是否加粗
  keyButtons: [],       // 用户新增的模拟按键（预设键不存盘）
  textButtons: [],      // 用户新增的输入文本动作（名称 + 文本值）
  tapButtons: [],       // 用户新增的模拟点击动作（名称 + x/y）
  swipeButtons: [],      // 用户新增的模拟滑动动作（名称 + x1/y1/x2/y2/duration）
  captureArgs: '-p -vv -s 0 -w',        // tcpdump 参数（设置 tab 文本框，默认即用户给的命令参数）
  captureDeviceDir: '/sdcard/adbpp_captures/', // 设备端抓包落盘目录（设置 tab「生成包文件路径」，可改）
  captureLocalDir: '',  // 本机保存目录：空 → cfg.outDir + '/captures'
  captureAsRoot: false, // 是否以 root 运行 tcpdump（su -c 仅给 tcpdump 提权，默认关，延续「默认 shell」决定）
  offlineLogArgs: '-v threadtime', // 离线日志 logcat 参数（*:V 等过滤表达式可在后面追加）
  offlineLogDeviceDir: '/sdcard/adbpp_logs/', // 设备端离线日志落盘目录
  offlineLogLocalDir: '',  // 本机保存目录：空 → cfg.outDir + '/offline-logs'
  offlineLogAsRoot: false, // 是否以 root 运行设备端 logcat / 读写 .pid 文件
  screenshotDir: '',    // 截图保存目录：空 → 落到 exe 所在目录
  recordDir: '',        // 录屏保存目录：空 → 跟随 cfg.outDir（截图/录屏/抓包统一可配置）
  screenshotInterval: 1000, // “开始截图”连续截图间隔（毫秒），默认 1000（每秒 1 张）
  maxRender: 20000,        // 日志窗口数据窗口上限（过滤后截取尾部行数，硬上限 1 亿，建议不超过 10 万）；窗口化渲染只挂载视口附近行，更早日志仍在内存缓冲与自动落盘文件中
  filterHistoryMax: 20,    // 过滤历史每条（Tag / 关键字）最多保存条数；锁定项不占上限、不被裁剪/清空
  filterHistory: { tag: [], text: [] }, // [{ text, locked }]：tag=Tag 过滤，text=关键字过滤；数组顺序=最近在前
  lastConnectIp: '',   // 连接设备弹窗上次填写的 IP（连接动作即保存，含失败尝试）
  lastConnectPort: '5555', // 连接设备弹窗上次填写的端口
  connectHistory: [],  // [{ ip, port, alias }] 连接成功过的设备，最近在前；alias 可为空
  autoReconnect: true,       // 网络设备非人工断开后是否自动重连（默认开启）
  autoReconnectInterval: 5,  // 自动重连间隔（秒），1~3600
  wheelDownLockBottom: true, // 日志已滚到底时再向下滚轮是否重新锁定底部跟随（默认开启）
  logWheelSpeed: 1,    // 日志区滚轮滚动速度倍率，0.25~99，1=系统默认
  checkUpdateOnStartup: true, // 启动后是否异步检测一次版本升级（默认开启）
  mergeTagKeywordFilter: false, // 日志工具栏把 Tag 过滤与关键字过滤合并为一个关键字框（默认关闭）
  findOutlineColor: '#d9483b', // 查找命中红框颜色（CSS 合法颜色值）
  findOutlineWidth: 2,         // 查找命中红框粗细（px），1~12
  findLineBg: '#fff3c4',       // 查找命中整行高亮背景色（CSS 合法颜色值）
  activityQueryMode: 0,        // 前台 Activity 页查询结果：0=dumpsys activity activities 解析列表，1=window windows grep Window #，2=window windows 原文
  updateDismissedDate: ''     // 本日已「取消提醒」的日期（YYYY-MM-DD），当天不再弹升级对话框
}

export function loadConfig() {
  activeCfgPath = resolveCfgPath()
  let raw = {}
  try {
    raw = JSON.parse(fs.readFileSync(activeCfgPath, 'utf8'))
  } catch { raw = {} }
  const merged = { ...DEFAULT, ...raw }
  // 背景配置形状收敛：浅合并遇到半截 bgZones 会丢子键，必须显式重建。
  merged.bgEnabled = !!merged.bgEnabled
  merged.bgImage = typeof merged.bgImage === 'string' ? merged.bgImage : ''
  merged.bgZones = normalizeBgZones(raw.bgZones)
  merged.terminalShortcuts = normalizeTerminalShortcuts(raw.terminalShortcuts)
  // 侧栏布局：空数组是合法的「恢复默认」状态，不能被浅合并的默认值覆盖；显式按 raw 归一化。
  merged.sidebarLayout = normalizeSidebarLayout(raw.sidebarLayout)
  // 自动重连：旧配置缺字段走默认；异常值收敛到 1~3600 秒，避免 0 间隔把 adb 打爆
  merged.autoReconnect = !!merged.autoReconnect
  // 调试点击提示：旧配置缺字段一律 false，避免升级后突然冒出「已点击」toast
  merged.debugClickToast = !!merged.debugClickToast
  // 合并过滤：旧配置缺字段一律 false，避免升级后突然变成单框模式
  merged.mergeTagKeywordFilter = !!merged.mergeTagKeywordFilter
  // 查找高亮：颜色只接受 #RGB/#RRGGBB（与设置页颜色选择器一致），异常回落默认；框粗细 1~12
  const normFindHex = (v, def) => {
    const s = typeof v === 'string' ? v.trim() : ''
    if (/^#[0-9a-fA-F]{3}$/.test(s)) return '#' + s.slice(1).split('').map((c) => c + c).join('').toLowerCase()
    if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase()
    return def
  }
  merged.findOutlineColor = normFindHex(merged.findOutlineColor, '#d9483b')
  merged.findLineBg = normFindHex(merged.findLineBg, '#fff3c4')
  let findWidth = Number(merged.findOutlineWidth)
  if (!Number.isFinite(findWidth)) findWidth = 2
  merged.findOutlineWidth = Math.max(1, Math.min(12, Math.round(findWidth)))
  let retrySec = Number(merged.autoReconnectInterval)
  if (!Number.isFinite(retrySec)) retrySec = 5
  merged.autoReconnectInterval = Math.max(1, Math.min(3600, Math.floor(retrySec)))
  merged.wheelDownLockBottom = !!merged.wheelDownLockBottom
  // 前台 Activity 查询结果模式：0~2，旧配置缺字段走默认 0；异常值收敛到 0
  let activityQueryMode = Number(merged.activityQueryMode)
  if (!Number.isFinite(activityQueryMode)) activityQueryMode = 0
  merged.activityQueryMode = Math.max(0, Math.min(2, Math.floor(activityQueryMode)))
  // 侧栏宽度：旧配置缺字段走默认 208；异常值收敛到 160~480，避免把日志区挤没或撑爆窗口
  let sidebarWidth = Number(merged.sidebarWidth)
  if (!Number.isFinite(sidebarWidth)) sidebarWidth = 208
  merged.sidebarWidth = Math.max(160, Math.min(480, Math.round(sidebarWidth)))
  let wheelSpeed = Number(merged.logWheelSpeed)
  if (!Number.isFinite(wheelSpeed)) wheelSpeed = 1
  merged.logWheelSpeed = Math.max(0.25, Math.min(99, Math.round(wheelSpeed * 100) / 100))
  // 日志数据窗口上限：异常值收敛到 1000~100000000（1 亿），默认 20000；界面建议不超过 10 万行
  let maxRender = Number(merged.maxRender)
  if (!Number.isFinite(maxRender)) maxRender = 20000
  merged.maxRender = Math.max(1000, Math.min(100000000, Math.round(maxRender)))
  // outDir 为空时落到 exe 所在目录，保证自动日志/导出有可写落点
  if (!merged.outDir) merged.outDir = defaultOutDir()
  // appLogDir 为空时同样落到 exe 所在目录
  if (!merged.appLogDir) merged.appLogDir = defaultOutDir()
  // screenshotDir 为空时落到 exe 所在目录（截图到路径 / 连续截图的默认落点）
  if (!merged.screenshotDir) merged.screenshotDir = defaultOutDir()
  // 只登记语言包所在目录与首选语言，不扫盘不解析（首次 i18n IPC 才懒加载）。
  // lang 留空 = 跟随系统：app.getLocale() 探测 zh* → zh-CN，其余 → en-US。
  // 探测结果不写回配置文件，用户换系统语言后仍然跟随。
  initMainI18n(configDir(), merged.lang || localeFromSystem(app.getLocale()))
  return merged
}

export function saveConfig(cfg) {
  // 只落盘 DEFAULT 登记的键：外部 IPC / 导入文件带来的未知键不得写进配置，
  // 否则下次被 netcap 等模块读出来就可能成为设备端命令的一部分（注入链）。
  const clean = {}
  for (const k of Object.keys(DEFAULT)) {
    if (Object.prototype.hasOwnProperty.call(cfg, k)) clean[k] = cfg[k]
  }
  // 本次落盘路径：配置里带了自定义 configPath 就用它，否则用默认位置
  const target = (typeof clean.configPath === 'string' && clean.configPath.trim())
    ? clean.configPath.trim()
    : defaultCfgPath()
  fs.mkdirSync(path.dirname(target), { recursive: true })
  // 原子写：先写同目录临时文件再 rename，避免写到一半进程退出留下截断的 JSON（下次 loadConfig 解析失败会静默丢全部配置）。
  // Windows 上 renameSync 覆盖已存在文件走 MoveFileEx(REPLACE_EXISTING)；万一失败回退直写并清临时文件。
  const body = JSON.stringify(clean, null, 2)
  const tmp = target + '.tmp'
  try {
    fs.writeFileSync(tmp, body)
    fs.renameSync(tmp, target)
  } catch {
    try { fs.rmSync(tmp, { force: true }) } catch {}
    fs.writeFileSync(target, body)
  }
  // 指针文件同步：自定义路径则记录，否则删除指针（走默认位置）
  if (target === defaultCfgPath()) {
    try { fs.rmSync(pointerPath, { force: true }) } catch {}
  } else {
    fs.mkdirSync(path.dirname(pointerPath), { recursive: true })
    fs.writeFileSync(pointerPath, JSON.stringify({ configPath: target }, null, 2))
  }
  activeCfgPath = target
  setMainLocale(clean.lang || localeFromSystem(app.getLocale()))
  return clean
}

export function registerConfigIpc() {
  ipcMain.handle(CONFIG_GET, () => loadConfig())
  ipcMain.handle(CONFIG_SAVE, (_e, cfg) => saveConfig(cfg))
}
