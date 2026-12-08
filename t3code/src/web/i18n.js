// Side-effect-free i18n helper for the T3 Code RightMD extension.
// Shares base strings from web/src/strings.js and adds T3-specific strings.
import { strings as base } from '../../../web/src/strings.js'

const extraZh = {
  't3.previewMode': 'T3 预览',
  't3.editInRightMd': '用 RightMD 编辑',
  't3.openRightMd': '在 RightMD 中打开',
  't3.locateChange': '定位改动',
  't3.newMd': '新建 .md',
  't3.findPlaceholder': '在文档中查找…',
  't3.findPrev': '上一个 (⇧↵)',
  't3.findNext': '下一个 (↵)',
  't3.findNoMatch': '无匹配',
  't3.remoteNotice': '当前会话运行在远程环境（{env}），RightMD 本地编辑仅支持本机工作区，已保留 T3 原生预览。',
  't3.addedToComposer': '已加入输入框',
  't3.sentToThread': '已发送到对话',
  't3.sendNoComposer': '当前无法自动提交输入框，选区已保留在草稿中，请按回车发送。',
  't3.sendWithDraftConfirm': '输入框里已有未发送的草稿，直接发送会一并提交。已改为加入输入框。',
  't3.chipRemove': '移除',
  't3.chipLocate': '定位',
  't3.slashOpened': '已在 RightMD 打开 {file}',
  't3.slashLocated': '已在 RightMD 中定位',
  't3.slashUsage': '用法：/md <路径> · /md --new <路径> · /md-locate <原文或文件:行号>',
  't3.settings.title': 'RightMD 编辑器',
  't3.settings.desc': '在 T3 Code 右侧面板直接所见即所得编辑 Markdown，无需后台网关，⌘L 直接以芯片形式加入对话。',
  't3.settings.appearance': '外观与阅读',
  't3.settings.schemeT3': '跟随 T3',
  't3.settings.behavior': '交互行为',
  't3.settings.autoFlash': 'AI 修改后自动高亮改动行',
  't3.settings.autoFlashDesc': '检测到磁盘更新或编辑工具完成后自动滚动并闪烁改动段落。',
  't3.settings.slash': '启用 /md 与 /md-locate 命令',
  't3.settings.slashDesc': '在输入框按回车时拦截 /md、/md --new 和 /md-locate。',
  't3.settings.chipBar': '在输入框上方显示选区卡片栏',
  't3.settings.chipBarDesc': '一比一还原 Claude Code 的选区芯片悬停预览、⌖ 定位与 ✕ 移除按钮。',
  't3.settings.diag': '运行状态',
  't3.settings.serverOk': '后台服务已连接（无需 4517 网关）',
  't3.settings.serverErr': '后台服务未就绪：{msg}',
  't3.settings.storesOk': 'T3 输入框与右侧面板已接通',
  't3.settings.storesPartial': '部分 T3 内部接口未找到（已安全降级）',
  't3.settings.cwd': '当前工作区',
  't3.settings.noCwd': '打开本地会话后显示',
  't3.settings.shortcuts': '快捷键：编辑器内 ⌘L 选中发给 AI · ⌘P 切换/新建文件 · ⌘S 保存 · ⌘F 查找 · 全局 ⌘⌥M 快速打开 .md',
}

const extraEn = {
  't3.previewMode': 'T3 Preview',
  't3.editInRightMd': 'Edit in RightMD',
  't3.openRightMd': 'Open in RightMD',
  't3.locateChange': 'Locate edit',
  't3.newMd': 'New .md',
  't3.findPlaceholder': 'Find in document…',
  't3.findPrev': 'Previous (⇧↵)',
  't3.findNext': 'Next (↵)',
  't3.findNoMatch': 'No match',
  't3.remoteNotice': 'This thread runs on a remote environment ({env}). RightMD local editing is available on local workspaces; keeping T3 native preview.',
  't3.addedToComposer': 'Added to composer',
  't3.sentToThread': 'Sent to chat',
  't3.sendNoComposer': 'Could not auto-submit composer; the selection is staged in your draft—press Enter to send.',
  't3.sendWithDraftConfirm': 'Composer already has an unsent draft; added as a chip so your draft is not sent unexpectedly.',
  't3.chipRemove': 'Remove',
  't3.chipLocate': 'Locate',
  't3.slashOpened': 'Opened {file} in RightMD',
  't3.slashLocated': 'Located in RightMD',
  't3.slashUsage': 'Usage: /md <path> · /md --new <path> · /md-locate <text or file:lines>',
  't3.settings.title': 'RightMD Editor',
  't3.settings.desc': 'WYSIWYG Markdown editor docked in T3 Code’s right panel. No background gateway; press ⌘L to stage selections as native composer chips.',
  't3.settings.appearance': 'Appearance & Reading',
  't3.settings.schemeT3': 'Match T3',
  't3.settings.behavior': 'Behavior',
  't3.settings.autoFlash': 'Auto-flash AI edits',
  't3.settings.autoFlashDesc': 'Automatically highlight changed lines when disk updates or file_change items arrive.',
  't3.settings.slash': 'Enable /md and /md-locate commands',
  't3.settings.slashDesc': 'Intercept /md, /md --new, and /md-locate in the chat composer on Enter.',
  't3.settings.chipBar': 'Show selection chip bar above composer',
  't3.settings.chipBarDesc': 'Matches RightMD in Claude Code with hover preview, ⌖ Locate, and ✕ Remove actions.',
  't3.settings.diag': 'Status',
  't3.settings.serverOk': 'Background service connected (no port 4517 gateway)',
  't3.settings.serverErr': 'Background service unavailable: {msg}',
  't3.settings.storesOk': 'T3 composer & right panel connected',
  't3.settings.storesPartial': 'Some T3 internals unavailable (graceful fallback active)',
  't3.settings.cwd': 'Active workspace',
  't3.settings.noCwd': 'Open a local thread to see workspace',
  't3.settings.shortcuts': 'Shortcuts: ⌘L Quote to AI · ⌘P Quick open/create · ⌘S Save · ⌘F Find · Global ⌘⌥M Open .md',
}

export const allStrings = {
  zh: { ...base.zh, ...extraZh },
  en: { ...base.en, ...extraEn },
}

export function createTranslator(getLang) {
  return function t(key, vars) {
    const lang = getLang() === 'zh' ? 'zh' : 'en'
    const s = allStrings[lang][key] ?? allStrings.zh[key] ?? key
    return vars ? s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? '')) : s
  }
}
