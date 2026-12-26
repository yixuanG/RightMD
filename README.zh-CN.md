# 直改 · RightMD

Agent 侧边栏 `.md` 实时编辑器<br>
~~切窗口~~   ~~复制粘贴~~   ~~拖拽文件~~<br>
`⌘L` 哪里不对点哪里<br>
用户直给  AI 直改

[English](README.md) | 简体中文

[![CI](https://github.com/yixuanG/rightmd/actions/workflows/ci.yml/badge.svg)](https://github.com/yixuanG/rightmd/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen.svg)](package.json)

一个跑在本机的所见即所得 Markdown 编辑器，就放在 AI Agent 应用的对话旁边。选中一段文字、写一句要求交给 Agent，改完再一键跳到它改的地方。

> 0.3.0 起项目改名为 RightMD（直改），以前用过的名字见 [更新日志](CHANGELOG.md)。旧版装好的配置由安装脚本自动迁移。

![RightMD 演示](docs/demo.gif)

*RightMD 原生运行在深色 T3 Code 右侧面板中：直接编辑并自动保存，选中两段各按 `⌘L` 生成原生输入框芯片（全程免复制粘贴），发出后看 AI 改动实时同步并逐处闪烁高亮。*

> **姊妹项目：[RightHTML（网页直改）](https://github.com/yixuanG/RightHTML)** 把同样的用法带到 HTML：Agent 写的网页在对话旁实时渲染，点元素选中，双击文字直接改，或按 `⌘L` 把它的源码和行号交给 Agent。共用同一套桥服务、安装器和各家 Agent 接入；两个可以一起装，互不干扰（端口分别是 4517 和 4527）。

## 解决什么问题

跟 coding agent 一起写方案、写设计文档，文件在一个应用里，对话在另一个应用里。你得把段落复制过去，再说明它在哪；Agent 改完，你还得自己去文件里找改了哪儿。RightMD 把编辑器挪到对话旁边：你直接指给 Agent 看，Agent 改完也直接指回给你看。

## 功能

- **所见即所得编辑**：基于 [Milkdown Crepe](https://milkdown.dev/)。多标签页、`⌘P` 快速打开或新建、标题大纲、可折叠的 `<details>` 块、只读源码视图、Mermaid 和 LaTeX 预览，停笔 1.2 秒自动保存。
- **引用进对话（`⌘L`）**：选中文字，写一句要求。Agent 拿到的是原文本身，带文件路径、所属标题和行号。
- **跳回改动处**：Agent 改完调用 `md_locate`，编辑器打开对应文件，滚到那一段并闪烁高亮。
- **diff 尽量小**：没动过的块和 YAML frontmatter 按原字节写回，只重新生成改过的块。
- **不会悄悄覆盖**：每次保存都校验 hash。磁盘上的文件被别人改过，会弹出冲突条并给出差异，而不是直接盖掉。
- **配色方案**：中性、Claude、Codex 三套，各有浅色和深色。默认「自动」，按所在应用选配色，认不出来就用中性。
- **中英文界面**，默认跟随浏览器语言，也可以手动切换。

支持的文件：`.md`、`.markdown`、`.mdx`、`.txt`。

## 各个应用分别能用什么

| 应用 | 接入方式 | 引用怎么交给 Agent |
| --- | --- | --- |
| **T3 Code**（主打） | 原生插件（[`t3code/`](t3code/README.md)）：内置右侧面板、`/md`、`/md-locate`、`⌘⌥M`，无需 4517 网关 | 直接插入 T3 原生输入框芯片（`Enter` 暂存，`⌘Enter` 立即发送）与悬浮预览条，免复制粘贴 |
| Claude Code（CLI 与 Desktop） | mod：`/md`、`/md-locate`、`md_locate`、`md_status` | 输入框里出现一个「Ⓣ 文字选区」（英文界面是「Ⓣ Selection」）标签，发送时原文作为上下文附上 |
| Codex（CLI 与桌面版） | MCP 服务：`md_open`、`md_locate`、`md_status`、`md_selection` | `⌘L` 复制一行引用，你粘贴进对话，Agent 调 `md_selection` 取原文 |
| Antigravity | MCP 服务，同样四个工具 | 同 Codex |
| 其他 MCP 客户端 | 手动注册 stdio 服务 | 同 Codex |

上表是安装脚本会写入的接入方式，并非每个应用都做过完整的实机验证。各应用的具体配置见 [docs/harnesses.md](docs/harnesses.md)。

## 快速开始

### 在 T3 Code 中安装（推荐）

无需常驻 4517 后台网关，也无需单独配置 Node：

1. 打开 **T3 Code Extensions.app** → **设置 → 插件 → 从 URL 安装**，粘贴地址：
   ```text
   https://yixuang.github.io/RightMD/extension/plugin.json
   ```
   或直接下载 [`rightmd-t3code.zip`](https://yixuang.github.io/RightMD/extension/rightmd-t3code.zip) 后选择**上传 ZIP**（本地源码构建见 [t3code/README.md](t3code/README.md)）。
2. 同意插件权限（`界面`、`后台服务`、`T3 数据`）。
3. 点击任意 `.md` 文件、按 `⌘⌥M`，或在对话里输入 `/md` 即可开始。

### 环境要求（Claude Code、Codex、Antigravity）

- Node.js 22.12 及以上，带 npm
- 上表里至少装了一个应用。要用 Claude Code 插件，需要装好 Claude Code，并且 `claude` 命令在 `PATH` 里（安装脚本通过它注册插件）
- 在 macOS 上开发和测试

### 安装

```bash
npx rightmd install
```

一条命令就装好：它会找出本机装了哪些应用，逐个配置。`npx` 是从 npm 的缓存里运行的，而缓存随时可能被清理，所以安装脚本会先把 RightMD 复制到 `~/.rightmd/app/<版本号>/`，再让各个应用指向那里。也可以装成全局命令：

```bash
npm install -g rightmd
rightmd install
```

常用参数（`npx rightmd …` 和 `rightmd …` 一样）：

```bash
rightmd install --harness codex   # claude | codex | antigravity | all
rightmd install --dry-run         # 只打印会改什么，不真改
rightmd uninstall                 # 移除接入（同样可以加 --harness）
```

写进去的配置用的是运行安装命令的那个 Node（如果它本身在 npm 的缓存里，就改用 `PATH` 上第一个 Node.js 22.12 及以上的版本）。删掉那个 Node 版本后，重新运行一次安装即可。升级时运行新版本的安装命令，旧版本会留在 `~/.rightmd/app` 里（每个约 9 MB），这样仍从旧版本运行的东西不会丢文件；`rightmd uninstall` 会把它们全部清掉，确认没有东西在用之后也可以自己删掉某个旧版本的文件夹。

### 从源码安装

```bash
git clone https://github.com/yixuanG/rightmd.git
cd rightmd
npm ci
npm run build
npm run install-harness            # 参数同上，写在 -- 后面
```

写进去的配置指向这份代码。代码挪了位置，重新运行一次安装脚本即可。

**从 0.1 或 0.2 升级**（这两版用的是旧名字）：直接运行安装命令。它会把旧的插件、marketplace 和 MCP 注册项换成一条 RightMD（你在旧 MCP 条目里加的设置，比如 `env`，会保留下来）；`config.json` 搬到 `~/.rightmd/`；还在用旧名字运行的编辑器桥接服务会被停掉；旧的运行时目录里如果只有本项目的文件，也会一并删掉。旧名字的环境变量仍然有效，作为兜底，`RIGHTMD_*` 优先。

### 在 Claude Code 里第一次用

1. 新开一个会话，或在已开的会话里运行 `/reload-plugins`。
2. 运行 `/md path/to/file.md`。Desktop 上文件会在右侧面板打开；终端里会打开一个状态面板，里面有编辑器链接。
3. 选中文字按 `⌘L`，写一句要求，按 `Enter`。输入框里会出现一个「Ⓣ 文字选区」标签，输入框上方一行列出所有标签。Desktop 上鼠标移到标签上会弹出卡片，显示文件名、原文、「⌖ 定位」和「✕ 移除」按钮。插件的界面语言跟随编辑器里选的语言（中文或英文），没选就跟随系统。
4. 发送。原文会作为上下文随消息一起发出；发送前删掉标签，原文就不会附上。

### 在 Codex、Antigravity 等 MCP 应用里第一次用

1. 新开一个 Agent 会话。
2. 让 Agent 打开文件，比如「用 Markdown 编辑器打开 docs/plan.md」。它会调用 `md_open` 并返回一个链接，在应用自带的浏览器面板或你自己的浏览器里打开。
3. 选中文字按 `⌘L`，写一句要求，按 `Enter`。剪贴板里会得到这样一行：

   ```text
   ‹docs/plan.md:12-14› 精简这一段，并补上回滚步骤。
   ```

4. 粘贴进对话。Agent 会用这个引用调用 `md_selection`，拿到原文。

### 单独运行

```bash
RIGHTMD_ROOT=~/notes rightmd start    # 在源码目录里也可以用 npm start
echo "http://127.0.0.1:4517/?t=$(cat ~/.rightmd/token-4517)"
```

打开打印出来的链接一次，token 会换成会话 cookie。

## 用法

### 命令与工具

| 在哪用 | 命令或工具 | 作用 |
| --- | --- | --- |
| Claude Code | `/md` | 打开编辑器，显示上次的文件 |
| Claude Code | `/md <path>` · `/md --new <path>` | 打开文件 · 新建文件 |
| Claude Code | `/md --status` | 状态面板：桥接服务、当前文件、最近的引用 |
| Claude Code | `/md-locate <原文>` | 在当前文件里闪烁高亮这段原文 |
| Claude Code | `/md-locate <file>:12-14` · `/md-locate <file> <原文>` | 打开文件并高亮指定行或原文（路径有空格时加引号） |
| MCP | `md_open` | 打开文件（可指定行号或新建），返回链接 |
| MCP 与 Claude Code | `md_locate` | 显示并闪烁高亮一段原文或行号范围 |
| MCP 与 Claude Code | `md_status` | 桥接状态、工作区、已连接的编辑器、待取的引用 |
| MCP | `md_selection` | 把 `‹file:lines›` 引用还原成原文 |
| 命令行 | `rightmd install` · `rightmd uninstall` | 配置或移除应用接入（参数见上） |
| 命令行 | `rightmd start` · `rightmd mcp` | 启动桥接服务 · 以 stdio 方式运行 MCP 服务 |

### 编辑器快捷键

| 快捷键 | 作用 |
| --- | --- |
| `⌘L` / `Ctrl+L` | 引用选中的文字 |
| `Enter` / `⌘Enter` | 在引用浮窗里：加入对话（或复制引用）/ 直接发送 |
| `Shift+Enter` / `⌥Enter` | 在表格单元格内换行（`<br>`）；在引用浮窗里 `Shift+Enter` 换行 |
| `/toggle` | 插入折叠块（`<details>`）；在标题里按 `Enter` 进入正文，`⌘Enter` / `Ctrl+Enter` 离开折叠块 |
| `Esc` | 关闭浮窗或弹窗 |
| `⌘P` / `Ctrl+P` | 快速打开或新建文件 |
| `⌘S` / `Ctrl+S` | 立即保存 |

「直接发送」只在连上了 Claude Code 输入框时出现。外观（跟随系统、浅色、深色）、配色、文字大小（小、中、大）、页面宽度（标准、宽、撑满）和语言都在右上角的齿轮菜单里，只保存在当前浏览器。

## 配置

| 环境变量 | 默认值 | 作用 |
| --- | --- | --- |
| `RIGHTMD_ROOT` | 当前工作目录 | 工作区根目录，用来解析相对路径和列出文件 |
| `RIGHTMD_PORT` | `4517` | 桥接服务在 `127.0.0.1` 上的端口（Claude Code mod 固定用 4517） |
| `RIGHTMD_TOKEN` | 每次启动随机生成 | 固定的会话 token |
| `RIGHTMD_SERVER` | 读 `config.json` | Claude Code mod 用的 `server/index.mjs` 路径 |
| `RIGHTMD_NODE` | 读 `config.json`，没有就用 `node` | Claude Code mod 用的 Node |

运行时文件放在 `~/.rightmd/`：`config.json`（安装脚本写入）、`token-<port>`（权限 `0600`），用 `npx` 安装时还有 `app/<版本号>/`。

## 工作原理

- **`server/`**：Node 写的 HTTP + SSE 桥接服务，监听 `127.0.0.1:4517`。负责托管编辑器页面、带 hash 校验的读写、文件监听和引用队列。本机所有会话共用一个桥接服务。
- **`web/`**：编辑器本身（Vite + Milkdown Crepe），包括块级字节保留和 `⌘L` 引用浮窗。
- **`mod/`**：Claude Code 的 mod。负责启动桥接服务，把引用以标签形式放进输入框，发送时附上原文。
- **`adapters/mcp/`**：给其他应用用的 MCP 服务，第一次调用工具时启动桥接服务。

更多细节：[ARCHITECTURE.md](ARCHITECTURE.md)、[docs/http-api.md](docs/http-api.md)、[mod/README.md](mod/README.md)（均为英文）。

## 安全

这是单用户的本地服务。只绑定 `127.0.0.1`，校验 `Host` 请求头；需要每次启动生成的 token（换成 `HttpOnly` cookie），写操作还要带 CSRF 请求头；解析符号链接后，只读写上面四种文本扩展名。不要把它暴露到本机以外。威胁模型、已知边界和漏洞上报方式见 [SECURITY.md](SECURITY.md)（英文）。

## 参与贡献

本地开发和测试（`npm test`、`npm run check`、`npm run smoke`、`claude plugin test mod`）见 [CONTRIBUTING.md](CONTRIBUTING.md)，行为准则见 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)（均为英文）。

## 许可证

[MIT](LICENSE)

> RightMD 是独立的开源项目，与 Anthropic、OpenAI 没有隶属关系，也未获其背书。
