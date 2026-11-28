// Interface strings in Chinese and English. t('key') picks the viewer's language
// (the setting, else the browser's); t('key', { name }) fills {name}.
// Add a string: give it a key in both tables. A key missing from `en` falls
// back to Chinese, so a gap shows up as untranslated text, never as a blank.
import { prefs } from './prefs.js'

const zh = {
  close: '关闭',
  unsaved: '未保存',
  'file.open': '打开文件',
  'ai.edit': 'AI 编辑',
  outline: '大纲',
  'outline.aria': '文档大纲',
  'outline.none': '没有标题',
  'source.view': '查看源码',
  'tabs.aria': '打开的文件',
  'tabs.close': '关闭 {name}',

  'auth.page': '这个编辑器页面没有授权（服务重启过，或不是从 Claude Code 打开的）。请在 Claude Code 的 edit-in-claude 面板里点「打开编辑器」重新打开。',
  'auth.short': '未授权：请从 edit-in-claude 面板重新打开编辑器',

  'banner.diff': '看差异',
  'banner.takeDisk': '载入磁盘版本',
  'banner.keepMine': '用我的覆盖',
  'banner.diffTitle': '差异（− 磁盘版本　+ 我的版本）',
  'conflict.external': '文件在磁盘上被改动了（可能是对话里的 Claude 改的），而你这边还有没保存的修改。',
  'conflict.unsaved': '文件在磁盘上被改动了，而你还有没保存的修改。',
  'file.removed': '文件已被删除或移走。',
  'file.resave': '用当前内容重新保存',

  'status.unauthorized': '未授权',
  'status.reconnecting': '连接断开，重连中…',
  'status.delivered': '引用已投递',
  'status.wholeFile': '格式保留：整篇',
  'status.saving': '保存中…',
  'status.saved': '已保存',
  'status.conflict': '有冲突',
  'status.saveFailed': '保存失败',

  'toast.synced': '已同步磁盘上的改动',
  'toast.openFailed': '打不开：{msg}',
  'toast.resolveFirst': '先处理当前文件的保存问题，再切换文件。',
  'toast.saveFailed': '保存失败：{msg}',
  'save.blockedMissing': '保存被拦下：磁盘上的文件已被删除或移走。',
  'save.blockedChanged': '保存被拦下：磁盘上的文件在你编辑期间被改过。',

  'locate.noLine': '文件里没有这个行号',
  'locate.noText': '这一行没有可定位的正文',
  'locate.notFound': '找不到这段原文，试试用文件行号定位',

  'empty.title': 'Markdown 编辑器',
  'empty.recent': '最近文件',
  'empty.project': '项目文件',
  'empty.hint': '在文件选择器里输入路径即可新建。',

  'editor.placeholder': '输入 / 唤起命令，或直接开始写…',
  'mermaid.previewLabel': '图表预览',
  'mermaid.editSource': '编辑源码',
  'mermaid.previewOnly': '仅看图表',
  'mermaid.drawing': '正在绘制图表…',
  'mermaid.empty': '输入 Mermaid 源码后显示图表',
  'mermaid.alt': 'Mermaid 图表',
  'mermaid.error': '图表无法预览，请检查 Mermaid 源码。',
  'code.copy': '复制',
  'code.searchLanguage': '搜索语言',
  'code.noLanguage': '没有匹配的语言',

  'picker.placeholder': '搜索文件，或输入新文件的路径',
  'picker.aria': '搜索文件',
  'picker.loading': '正在读取项目文件…',
  'picker.openError': '无法打开文件。请检查当前文件的保存状态或所选路径。',
  'picker.createFailed': '新建失败。{msg}',
  'picker.create': '新建 {name}',
  'picker.noMatch': '没有匹配的文件',
  'picker.typeToCreate': '输入文件名，例如 notes.md，即可新建。',
  'picker.readError': '无法读取文件。{msg}',

  'quote.selectFirst': '先选中一段文字',
  'quote.inputAria': '给 Claude 的修改要求',
  'quote.placeholder': '这段要怎么改？',
  'quote.add': '加入对话',
  'quote.send': '直接发送',
  'quote.closeAria': '关闭 AI 编辑',
  'quote.newline': '⇧↵ 换行',
  'quote.needInstruction': '写一句修改要求，或只把选区加入对话。',
  'quote.stale': '原文已更新。请重新选择要引用的段落。',
  'quote.resolveFirst': '先解决当前文件的保存问题，再提交引用。',
  'quote.queued': '引用已加入对话队列',
  'quote.failed': '提交失败。{msg}',

  settings: '设置',
  'settings.theme': '主题',
  'settings.language': '语言',
  'settings.system': '跟随系统',
  'settings.light': '浅色',
  'settings.dark': '深色',
}

const en = {
  close: 'Close',
  unsaved: 'Unsaved',
  'file.open': 'Open file',
  'ai.edit': 'AI edit',
  outline: 'Outline',
  'outline.aria': 'Document outline',
  'outline.none': 'No headings',
  'source.view': 'View source',
  'tabs.aria': 'Open files',
  'tabs.close': 'Close {name}',

  'auth.page': 'This editor page is not authorized (the server restarted, or it was not opened from Claude Code). Reopen it from the edit-in-claude pane in Claude Code.',
  'auth.short': 'Not authorized: reopen the editor from the edit-in-claude pane',

  'banner.diff': 'Show diff',
  'banner.takeDisk': 'Load disk version',
  'banner.keepMine': 'Keep mine',
  'banner.diffTitle': 'Diff (− disk version   + mine)',
  'conflict.external': 'The file changed on disk (Claude may have edited it) while you have unsaved changes.',
  'conflict.unsaved': 'The file changed on disk while you have unsaved changes.',
  'file.removed': 'The file was deleted or moved.',
  'file.resave': 'Save current content again',

  'status.unauthorized': 'Not authorized',
  'status.reconnecting': 'Disconnected, reconnecting…',
  'status.delivered': 'Quote delivered',
  'status.wholeFile': 'Whole-file rewrite',
  'status.saving': 'Saving…',
  'status.saved': 'Saved',
  'status.conflict': 'Conflict',
  'status.saveFailed': 'Save failed',

  'toast.synced': 'Synced changes from disk',
  'toast.openFailed': 'Could not open: {msg}',
  'toast.resolveFirst': 'Resolve the save problem in this file before switching.',
  'toast.saveFailed': 'Save failed: {msg}',
  'save.blockedMissing': 'Save blocked: the file on disk was deleted or moved.',
  'save.blockedChanged': 'Save blocked: the file on disk changed while you were editing.',

  'locate.noLine': 'The file has no such line',
  'locate.noText': 'Nothing to show on that line',
  'locate.notFound': 'Could not find that passage. Try a line number.',

  'empty.title': 'Markdown editor',
  'empty.recent': 'Recent files',
  'empty.project': 'Project files',
  'empty.hint': 'Type a path in the file picker to create a file.',

  'editor.placeholder': 'Type / for commands, or start writing…',
  'mermaid.previewLabel': 'Diagram preview',
  'mermaid.editSource': 'Edit source',
  'mermaid.previewOnly': 'Diagram only',
  'mermaid.drawing': 'Drawing the diagram…',
  'mermaid.empty': 'Enter Mermaid source to see the diagram',
  'mermaid.alt': 'Mermaid diagram',
  'mermaid.error': 'This diagram cannot be previewed. Check the Mermaid source.',
  'code.copy': 'Copy',
  'code.searchLanguage': 'Search language',
  'code.noLanguage': 'No matching language',

  'picker.placeholder': 'Search files, or type a path to create one',
  'picker.aria': 'Search files',
  'picker.loading': 'Reading project files…',
  'picker.openError': 'Could not open the file. Check the current file’s save state or the path.',
  'picker.createFailed': 'Could not create the file. {msg}',
  'picker.create': 'Create {name}',
  'picker.noMatch': 'No matching files',
  'picker.typeToCreate': 'Type a file name such as notes.md to create it.',
  'picker.readError': 'Could not read files. {msg}',

  'quote.selectFirst': 'Select some text first',
  'quote.inputAria': 'Instruction for Claude',
  'quote.placeholder': 'What should change here?',
  'quote.add': 'Add to chat',
  'quote.send': 'Send now',
  'quote.closeAria': 'Close AI edit',
  'quote.newline': '⇧↵ new line',
  'quote.needInstruction': 'Write an instruction, or just add the selection to the chat.',
  'quote.stale': 'The text changed. Select the passage again.',
  'quote.resolveFirst': 'Resolve the save problem in this file before quoting.',
  'quote.queued': 'Quote queued for the chat',
  'quote.failed': 'Could not submit. {msg}',

  settings: 'Settings',
  'settings.theme': 'Theme',
  'settings.language': 'Language',
  'settings.system': 'System',
  'settings.light': 'Light',
  'settings.dark': 'Dark',
}

export const strings = { zh, en }

export const lang =
  prefs.lang === 'zh' || prefs.lang === 'en'
    ? prefs.lang
    : /^zh\b/i.test(navigator.language || '')
      ? 'zh'
      : 'en'

document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en'

export function t(key, vars) {
  const s = strings[lang][key] ?? zh[key] ?? key
  return vars ? s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? '')) : s
}

// CSS-drawn labels (the editor toolbar's AI button) read their text from here.
document.documentElement.style.setProperty('--eic-ai-label', JSON.stringify(t('ai.edit')))
