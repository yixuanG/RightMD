// Curated synchronous CodeMirror language definitions for the bundled T3 Code
// extension. Avoids pulling ~150 legacy dynamic-import modes (~1.1 MB) while
// covering all mainstream languages and Mermaid code fences.
import { LanguageDescription, LanguageSupport, StreamLanguage } from '@codemirror/language'
import { cpp } from '@codemirror/lang-cpp'
import { css } from '@codemirror/lang-css'
import { go } from '@codemirror/lang-go'
import { html } from '@codemirror/lang-html'
import { java } from '@codemirror/lang-java'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'
import { php } from '@codemirror/lang-php'
import { python } from '@codemirror/lang-python'
import { rust } from '@codemirror/lang-rust'
import { sql } from '@codemirror/lang-sql'
import { xml } from '@codemirror/lang-xml'
import { yaml } from '@codemirror/lang-yaml'
import { diff } from '@codemirror/legacy-modes/mode/diff'
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { toml } from '@codemirror/legacy-modes/mode/toml'

const sync = (name, alias, extensions, load) =>
  LanguageDescription.of({ name, alias, extensions, support: load() })

const stream = (mode) => new LanguageSupport(StreamLanguage.define(mode))
const plainMermaid = {
  token(s) {
    s.skipToEnd()
    return null
  },
}

export const languages = [
  sync('JavaScript', ['js', 'mjs', 'cjs'], ['js', 'mjs', 'cjs'], () => javascript()),
  sync('JSX', ['jsx'], ['jsx'], () => javascript({ jsx: true })),
  sync('TypeScript', ['ts', 'mts', 'cts'], ['ts', 'mts', 'cts'], () => javascript({ typescript: true })),
  sync('TSX', ['tsx'], ['tsx'], () => javascript({ jsx: true, typescript: true })),
  sync('Python', ['py', 'python3'], ['py'], () => python()),
  sync('Go', ['golang'], ['go'], () => go()),
  sync('Rust', ['rs'], ['rs'], () => rust()),
  sync('Java', ['java'], ['java'], () => java()),
  sync('C++', ['cpp', 'c++', 'c', 'h', 'hpp', 'cc'], ['c', 'cpp', 'h', 'hpp', 'cc'], () => cpp()),
  sync('HTML', ['htm'], ['html', 'htm'], () => html()),
  sync('CSS', ['scss', 'less'], ['css', 'scss'], () => css()),
  sync('JSON', ['jsonc', 'jsonl'], ['json'], () => json()),
  sync('YAML', ['yml'], ['yaml', 'yml'], () => yaml()),
  sync('SQL', ['sqlite', 'postgres', 'postgresql', 'mysql'], ['sql'], () => sql()),
  sync('Markdown', ['md', 'mdx'], ['md', 'markdown', 'mdx'], () => markdown()),
  sync('XML', ['svg', 'plist'], ['xml', 'svg'], () => xml()),
  sync('PHP', ['php'], ['php'], () => php()),
  sync('Shell', ['sh', 'bash', 'zsh', 'shell'], ['sh', 'bash', 'zsh'], () => stream(shell)),
  sync('TOML', ['toml'], ['toml'], () => stream(toml)),
  sync('Dockerfile', ['docker'], ['dockerfile'], () => stream(dockerFile)),
  sync('Diff', ['patch'], ['diff', 'patch'], () => stream(diff)),
  sync('Mermaid', ['mermaid', 'mmd'], ['mmd'], () => stream(plainMermaid)),
]
