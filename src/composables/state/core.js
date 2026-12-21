// 共享状态：跨域基础（api 桥 / 配置 / 全局消息 / 窗口状态）+ 日志默认配色/字体常量
import { ref, computed } from 'vue'

export const api = window.api

// 日志级别默认色拆两套。旧 DEFAULT_LOG_COLORS 保留为浅色别名，兼容既有 import。
// I 级浅色为纯黑，深色底上不可读，故深色主题必须换浅色前景。
// W 级旧默认 #FFC0C0（浅粉）在白底上对比度约 1.6:1，改为深琥珀 #9A5A00（约 5.5:1）。
export const DEFAULT_LOG_COLORS_LIGHT = { V: '#CFC4C6', D: '#CFC4C6', I: '#000000', W: '#9A5A00', E: '#FF0000', F: '#FF0000' }
// 仅供旧配置迁移识别：命中旧默认值才按新主题默认值覆盖，用户自选色不动。
export const LEGACY_LOG_COLORS_LIGHT = { W: '#FFC0C0' }
export const DEFAULT_LOG_COLORS_DARK = { V: '#9aa1ab', D: '#b0b7c0', I: '#e6e8eb', W: '#ffc266', E: '#ff6b6b', F: '#ff6b6b' }
export const DEFAULT_LOG_COLORS = DEFAULT_LOG_COLORS_LIGHT

export const DEFAULT_LOG_COLOR_BOLD = { V: false, D: false, I: false, W: false, E: false, F: false }

export const DEFAULT_LOG_BG_COLORS_LIGHT = { V: '#FFFFFF', D: '#FFFFFF', I: '#FFFFFF', W: '#FFFFFF', E: '#FFFFFF', F: '#FFFFFF' }
export const DEFAULT_LOG_BG_COLORS_DARK = { V: '#22262d', D: '#22262d', I: '#22262d', W: '#22262d', E: '#22262d', F: '#22262d' }
export const DEFAULT_LOG_BG_COLORS = DEFAULT_LOG_BG_COLORS_LIGHT

export const DEFAULT_LOG_BG_ON = { V: false, D: false, I: false, W: false, E: false, F: false }

export const DEFAULT_LOG_FONT = { size: 12, family: '"Cascadia Code", Consolas, monospace', bold: false, lineHeight: 1.4 }

export const DEFAULT_FILTER_HISTORY_MAX = 20

// 过滤历史：tag = Tag 过滤，text = 关键字过滤；元素 { text, locked }，数组顺序即「最近在前」。
// 与 cfg 同域：cfg 是唯一持久化入口，历史随 config:save 一起落盘，不另开 IPC。
export const cfg = ref({ lang: '', theme: 'system', sidebarWidth: 208, sidebarLayout: { groups: [] }, bgEnabled: false, bgImage: '', bgZones: { chrome: { enabled: false, color: '', alpha: 100 }, log: { enabled: false, color: '', alpha: 100 } }, keycodeLangMode: 'follow', quickCommands: [], terminalShortcuts: [], lastSerial: '', hiddenSerials: [], outDir: '', targetPkg: '', configPath: '', autoLog: false, appLogEnabled: false, appLogDir: '', debugClickToast: false, closeOnOuterClick: false, checkUpdateOnStartup: true, updateDismissedDate: '', cursorMoveNoScroll: true, mergeTagKeywordFilter: false, findOutlineColor: '#d9483b', findOutlineWidth: 2, findLineBg: '#fff3c4', logColors: { ...DEFAULT_LOG_COLORS }, logBgColors: { ...DEFAULT_LOG_BG_COLORS }, logBgOn: { ...DEFAULT_LOG_BG_ON }, logFont: { ...DEFAULT_LOG_FONT }, captureArgs: '-p -vv -s 0 -w', captureDeviceDir: '/sdcard/adbpp_captures/', captureLocalDir: '', captureAsRoot: false, screenshotDir: '', recordDir: '', maxRender: 20000, filterHistoryMax: DEFAULT_FILTER_HISTORY_MAX, filterHistory: { tag: [], text: [] }, lastConnectIp: '', lastConnectPort: '5555', connectHistory: [], autoReconnect: true, autoReconnectInterval: 5, wheelDownLockBottom: true, logWheelSpeed: 1, screenshotInterval: 1000 })

// 过滤框「历史」下拉当前展开项：'' | 'tag' | 'text'（同一时刻只开一个）
export const filterHistoryOpen = ref('')

// 供过滤框下拉与设置面板共用的列表视图（computed 跟随 cfg 持久化数据，避免两处状态源）
export const tagHistory = computed(() => (cfg.value.filterHistory && cfg.value.filterHistory.tag) || [])
export const textHistory = computed(() => (cfg.value.filterHistory && cfg.value.filterHistory.text) || [])

// 状态栏消息：仅承载「进行中 / 瞬时状态」提示（录屏中、连续截图中、抓包已开始等）。
// 所有成功/失败/导出路径等结果性文字一律改走 showResult() -> ResultModal，不再写这里。
export const lastMsg = ref('')

// 程序日志（app.log）运行时开关
export const appLogEnabled = ref(false)

export const toastMsg = ref('')

export const toastShow = ref(false)

export const updateInfo = ref(null)   // 当前应展示的升级信息（null = 不显示状态栏徽标/对话框）

export const maximized = ref(false)

// 窗口置顶开关（默认不置顶；窗口真实状态以主进程为准，启动时查询同步）
export const alwaysOnTop = ref(false)

export const collapsedSidebar = ref(false)

// 快捷按钮区是否展开（默认收起隐藏；状态栏「快捷按钮」开关切换）
export const quickbarVisible = ref(false)

// 顶部「+」终端快捷入口：列表本体存 cfg.value.terminalShortcuts（随配置跨重启持久），
// 以下只承载弹窗 / 右键菜单的瞬态。按钮配置形如 { name, path, shell }。
// terminalShortcuts 必须是 computed 镜像：模板只拿到顶层解构的 ref，
// 直接操作 cfg.value.terminalShortcuts 后由这里响应，不另建一份会漂移的列表。
export const terminalShortcuts = computed(() => cfg.value.terminalShortcuts || [])
export const terminalAddOpen = ref(false)
export const terminalNewName = ref('')
export const terminalNewPath = ref('')
export const terminalNewShell = ref('cmd')
export const terminalCtxIndex = ref(-1)
export const terminalCtxPos = ref({ x: 0, y: 0 })
export const terminalDeleteIndex = ref(-1)
export const terminalEditIndex = ref(-1) // >=0 表示弹窗处于「修改」模式，对应按钮下标
