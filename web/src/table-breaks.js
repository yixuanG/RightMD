// GFM table <br> rendering, <br> serialization, and WYSIWYG Shift+Enter / Opt+Enter
// line-break support shared by standalone RightMD (web/src/editor.js) and the T3 Code
// RightMD extension (t3code/src/web/editor-panel.js).
//
// Why Milkdown Crepe 7.23 needs this:
// 1. Parse/render: remark-gfm parses `<br>` inside table cells as mdast `html` nodes,
//    which Milkdown's `htmlSchema` renders as literal `<br>` text spans instead of breaks.
// 2. Shortcuts: Milkdown's `hardbreakFilterNodes` defaults to `['table', 'code_block']`,
//    silently rejecting Shift-Enter inside tables; `Alt-Enter` (Option+Enter on macOS) is
//    unbound; and Milkdown's default `insertHardbreakCommand` splits into a second paragraph
//    when a block ends with a hardbreak (invalid inside single-paragraph GFM `table_cell`s).
//    We keep `hardbreakFilterNodes` untouched so Milkdown's built-in command remains blocked
//    on any cross-cell or non-single-cell fallthrough, while our high-priority table shortcut
//    handles single-cell `Shift-Enter` / `Alt-Enter` safely without setting `meta('hardbreak')`.
// 3. Serialize: mdast-util-to-markdown's default `break` handler converts `\n`-unsafe
//    breaks inside `tableCell` into a plain space instead of `<br>`, and Milkdown's
//    `serializeCellContent` strips a cell's trailing `hardbreak` unless `tableCellSchema`
//    and `tableHeaderSchema` emit the full paragraph content.
import { remarkStringifyOptionsCtx } from '@milkdown/kit/core'
import { tableCellSchema, tableHeaderSchema } from '@milkdown/kit/preset/gfm'
import { TextSelection } from '@milkdown/kit/prose/state'
import { $remark, $shortcut } from '@milkdown/kit/utils'

const BR_HTML_RE = /^<br\s*\/?\s*>$/i

export function isBrHtmlNode(node) {
  return node?.type === 'html' && typeof node.value === 'string' && BR_HTML_RE.test(node.value.trim())
}

// Convert `<br>`, `<br/>`, `<br />` HTML nodes inside GFM `tableCell` subtrees into
// mdast `break` nodes so Milkdown parses them as real ProseMirror `hardbreak` (`<br>`)
// nodes rather than literal `<span data-type="html"><br></span>` text.
// Preserves a lone `<br />` empty-cell placeholder (handled by Milkdown's
// remarkPreserveEmptyLinePlugin) and never touches inline code (`<br>` in backticks)
// or other HTML tags.
export function transformTableBrTree(tree) {
  function replaceInCell(node, isCellRoot) {
    if (!node || !Array.isArray(node.children)) return
    if (isCellRoot && node.children.length === 1 && isBrHtmlNode(node.children[0])) return
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i]
      if (isBrHtmlNode(child)) {
        node.children[i] = { type: 'break' }
      } else {
        replaceInCell(child, false)
      }
    }
  }

  function walk(node) {
    if (!node || !Array.isArray(node.children)) return
    if (node.type === 'tableCell') {
      replaceInCell(node, true)
      return
    }
    for (const child of node.children) walk(child)
  }

  walk(tree)
  return tree
}

export const remarkTableBrPlugin = $remark('rightmdTableBr', () => () => transformTableBrTree)

function patternInScope(stack, pattern) {
  const inList = (list, none) => {
    if (!list || (Array.isArray(list) && list.length === 0)) return none
    const arr = typeof list === 'string' ? [list] : list
    return arr.some((item) => stack.includes(item))
  }
  return inList(pattern.inConstruct, true) && !inList(pattern.notInConstruct, false)
}

// Custom remark-stringify `break` handler: emit `<br>` inside GFM table cells
// (both header and body cells), and preserve standard CommonMark serialization
// (`\` + newline, or space in newline-unsafe non-table constructs) everywhere else.
export function createTableBreakHandler(prevBreak) {
  return function tableAwareBreakHandler(node, parent, state, info) {
    if (Array.isArray(state?.stack) && state.stack.includes('tableCell')) {
      return '<br>'
    }
    if (typeof prevBreak === 'function') {
      return prevBreak(node, parent, state, info)
    }
    for (const pattern of state?.unsafe || []) {
      if (
        pattern.character === '\n' &&
        !pattern.before &&
        !pattern.after &&
        patternInScope(state.stack || [], pattern)
      ) {
        return /[\t ]/.test(info?.before || '') ? '' : ' '
      }
    }
    return '\\\n'
  }
}

// Milkdown's built-in `serializeCellContent` drops a trailing `hardbreak` at the end
// of a table cell's paragraph, which would silently delete trailing `<br>` tags
// (`tail<br>`, `tail<br><br>`, `**b<br>**`, `<br><br>`) whenever a table row is
// re-serialized. Emit the full paragraph content whenever the cell ends with a
// non-inline `hardbreak`, delegating all other cells (including empty cells) to the
// original runner.
export function patchTableCellSchemaFactory(prevFactory) {
  return (ctx) => {
    const spec = prevFactory(ctx)
    const prevToMarkdown = spec.toMarkdown
    if (!prevToMarkdown?.runner) return spec
    return {
      ...spec,
      toMarkdown: {
        ...prevToMarkdown,
        runner: (state, node) => {
          const p = node.content.firstChild
          if (
            node.childCount === 1 &&
            p?.type.name === 'paragraph' &&
            p.lastChild?.type.name === 'hardbreak' &&
            !p.lastChild.attrs?.isInline
          ) {
            state.openNode('tableCell')
            state.next(p.content)
            state.closeNode()
            return
          }
          prevToMarkdown.runner(state, node)
        },
      },
    }
  }
}

export function isInsideTableCell($pos) {
  if (!$pos) return false
  for (let d = $pos.depth; d > 0; d--) {
    const name = $pos.node(d).type.name
    if (name === 'table_cell' || name === 'table_header') return true
  }
  return false
}

// Insert a ProseMirror `hardbreak` (`<br>`) inside a single table cell (`table_cell`
// or `table_header`) without splitting the cell's paragraph.
// - Completely outside tables: returns `false` so Milkdown's built-in shortcuts handle
//   non-table content untouched.
// - Cross-cell / table-boundary TextSelection: returns `true` as a safe no-op without
//   dispatching, preventing both Milkdown's `insertHardbreakCommand` and native browser
//   Enter handling from merging cells or deleting content.
export function insertTableHardbreak(state, dispatch, view) {
  const { selection, schema } = state
  if (!(selection instanceof TextSelection)) return false
  const { $from, $to } = selection
  const fromInCell = isInsideTableCell($from)
  const toInCell = isInsideTableCell($to)
  if (!fromInCell && !toInCell) return false
  if (view && !view.editable) return true
  if (!fromInCell || !toInCell || $from.parent !== $to.parent) return true
  const hardbreakType = schema.nodes.hardbreak
  if (!hardbreakType) return false
  if (dispatch) {
    const tr = state.tr
      .replaceSelectionWith(hardbreakType.create(), false)
      .scrollIntoView()
    dispatch(tr)
  }
  return true
}

export const tableBreakShortcut = $shortcut(() => ({
  'Shift-Enter': {
    key: 'Shift-Enter',
    priority: 100,
    onRun: () => insertTableHardbreak,
  },
  'Alt-Enter': {
    key: 'Alt-Enter',
    priority: 100,
    onRun: () => insertTableHardbreak,
  },
}))

export function useTableBreaks(editor) {
  return editor
    .config((ctx) => {
      ctx.update(remarkStringifyOptionsCtx, (prev) => ({
        ...prev,
        handlers: {
          ...(prev?.handlers || {}),
          break: createTableBreakHandler(prev?.handlers?.break),
        },
      }))
      if (ctx.isInjected(tableCellSchema.key)) {
        ctx.update(tableCellSchema.key, patchTableCellSchemaFactory)
      }
      if (ctx.isInjected(tableHeaderSchema.key)) {
        ctx.update(tableHeaderSchema.key, patchTableCellSchemaFactory)
      }
    })
    .use(remarkTableBrPlugin)
    .use(tableBreakShortcut)
}
