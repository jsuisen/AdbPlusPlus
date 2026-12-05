// adb 输出解析纯函数：主进程与单测共用，避免在 main/adb.js 里藏不可测的正则。

// dumpsys activity services 中提取 ServiceRecord 的 包名/类名。
// 组件类名可含多级包路径（如 /com.android.providers.media.fuse.ExternalStorageServiceImpl），
// 第二段必须允许点号，否则会截断成 /com。$ 兼容内部类名。
export function parseServiceComponents(txt) {
  const set = new Set()
  if (typeof txt !== 'string') return []
  for (const ln of txt.split(/\r?\n/)) {
    if (!ln.includes('ServiceRecord')) continue
    const m = /(\b[\w.]+)\/(\.?[\w.$]+)/.exec(ln)
    if (m) set.add(m[1] + '/' + m[2])
  }
  return [...set]
}
