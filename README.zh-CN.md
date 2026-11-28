# EditInClaude

[English](README.md) | 简体中文

[![CI](https://github.com/yixuanG/edit-in-claude/actions/workflows/ci.yml/badge.svg)](https://github.com/yixuanG/edit-in-claude/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen.svg)](package.json)

面向 Claude Code（CLI 与 Desktop）的本地优先、所见即所得 Markdown 侧栏编辑器：在聊天旁边直接编辑 `.md` 文件，选中文字按 `⌘L` 附上一句指令引用进对话，并随时跳回 Agent 改过的每一处位置。

![EditInClaude 操作演示](docs/demo.gif)

## 解决什么问题

和 coding agent 一起写规格书、设计文档或笔记时，经常要在 Claude Code 和 VS Code / Typora 之间反复切换、来回复制片段，还要手动核对 Agent 在磁盘上改了哪里。EditInClaude 把实时 Markdown 编辑器放到对话旁边，让你和 Claude 基于同一份文件协作——同步过程防冲突，选段引用带结构化上下文，改动位置一键跳回高亮。

## 功能

- **所见即所得 Markdown 编辑**：基于 [Milkdown Crepe](https://milkdown.dev/)，支持多文件标签页（切换前自动保存）、`⌘P` 模糊快搜与新建文件、「大纲」标题导航、只读「查看源码」、Mermaid 图表实时预览、LaTeX 数学公式、浅色/深色主题，以及 1.2 秒自动保存。
- **选段引用进对话（`⌘L` /「AI 编辑」）**：选中任意段落并写一句修改要求，输入框里只出现一个短引用（如 `‹docs/plan.md:12-14›`）和你的要求，原文连同文件路径、所属标题、行号在发送时作为上下文附给 Claude——可「加入对话」填入输入框、点「直接发送」立即提交；如果 Desktop 输入框拒绝直接填充，引用会暂存下来，随你的下一条消息一并附上。
- **从对话跳回编辑器定位**：通过 `/md-locate` 命令或 `md_locate` 工具，按需自动打开目标文件，滚动到对应原文或行号范围并就地闪烁高亮。
- **未改动块逐字节保留**：未编辑的 Markdown 块与 YAML frontmatter 按原字节写回，只重新序列化修改过的块，保持 diff 最小。
- **改动不会互相覆盖**：每次写入在单文件路径锁下校验 `baseHash`，外部修改通过 SSE 实时推送；遇到并发改动时弹出冲突条，可「看差异」、选「载入磁盘版本」或「用我的覆盖」，不会静默覆盖你的编辑。
- **Claude Code Desktop 集成**：提供 `/md` 侧栏面板、在已完成的 `Write` 与 `Edit` 工具调用下方插入「在 Markdown 编辑器打开」链接，以及用于左右分屏编辑的 `--keep-alive` Preview 中继。

> 说明：EditInClaude 0.1.0 仅支持 Markdown 与纯文本文件（`.md`、`.markdown`、`.mdx`、`.txt`）。编辑器界面支持中文和英文，默认跟随浏览器语言。

## 快速开始

### 环境要求

- **Node.js >= 22.12**（`.nvmrc` 指定为 `24`）
- **Claude Code**（CLI 或 Desktop），用于集成 mod；仅独立运行编辑器时可选

### 从源码安装

EditInClaude 尚未发布到 npm。克隆仓库、构建前端页面，然后安装 Claude Code mod：

```bash
git clone https://github.com/yixuanG/edit-in-claude.git
cd edit-in-claude
npm install
npm run build
npm run install-mod
```

`npm run install-mod` 会将 `mod/` 复制到最近一次 Claude Code 会话的 `~/.claude/dev-mods/<session>/edit-in-claude`，并生成 `~/.claude/edit-in-claude/config.json`，写入当前仓库的 `server/index.mjs` 和 `node` 路径。

如需安装到指定会话：

```bash
npm run install-mod -- --list
npm run install-mod -- --session <session-id>
```

### 在 Claude Code 中首次使用

1. 重载当前 Claude Code 会话（或等待当前轮次结束）以加载 mod。mod 会在 `127.0.0.1:4517` 启动本地桥接服务，并以会话的工作目录作为根目录。
2. 在对话中输入 `/md`（或 `/md path/to/file.md`）打开侧栏面板，点击「打开编辑器」链接。
3. 可选 — **Claude Code Desktop 右侧 Preview 分屏**：将 `.claude/launch.example.json` 复制为 `.claude/launch.json`，在 Preview 面板中启动 `md-editor` 配置。它会运行 `node server/index.mjs --keep-alive`，附着到 `4517` 端口的桥接服务（若 Preview 分配了其他端口则自动中继），并通过 15 秒窗口的 `preview-arm` / `preview-claim` 握手完成 cookie 认证。

### 独立运行（不装 mod）

```bash
EDIT_IN_CLAUDE_ROOT=~/notes npm start
```

服务监听 `127.0.0.1:4517`，并将本次运行的 token 写入 `~/.claude/edit-in-claude/token-4517`（权限 `0600`）。用带 token 的链接打开一次，即可换取 `HttpOnly` 会话 cookie：

```bash
echo "http://127.0.0.1:4517/?t=$(cat ~/.claude/edit-in-claude/token-4517)"
```

## 用法

### 命令、快捷键与工具

| 入口 | 触发方式 | 作用 |
| --- | --- | --- |
| Slash 命令 | `/md` | 打开侧栏面板（查看桥接状态、当前文件、最近引用及编辑器链接） |
| Slash 命令 | `/md <path>` | 选中已有文件并打开侧栏面板 |
| Slash 命令 | `/md --new <path>` | 新建文件并打开侧栏面板 |
| Slash 命令 | `/md-locate <excerpt>` | 在当前打开的文件里滚动到指定原文并闪烁高亮 |
| Slash 命令 | `/md-locate <file>:12-14` | 打开 `<file>` 并高亮第 12–14 行（路径含空格时加双引号） |
| Slash 命令 | `/md-locate <file> <excerpt>` | 打开 `<file>` 并高亮指定原文 |
| Agent 工具 | `md_locate` | 供 Claude 调用：打开文件并闪烁高亮改动段落或行号范围 |
| Agent 工具 | `md_status` | 只读诊断：查看 mod 构建版本、暂存引用与投递报告 |
| 编辑器快捷键 | `⌘L` / `Ctrl+L` | 为当前选区打开「AI 编辑」引用浮窗（也可点击工具栏的「AI 编辑」） |
| 引用浮窗 | `Enter` / `⌘Enter`（`Ctrl+Enter`） | 「加入对话」填入输入框 /「直接发送」（直接发送需填写修改要求） |
| 引用浮窗 | `Shift+Enter` / `Esc` | 换行 / 关闭浮窗 |
| 编辑器快捷键 | `⌘P` / `Ctrl+P` | 模糊搜索打开或新建文件 |
| 编辑器快捷键 | `⌘S` / `Ctrl+S` | 立即保存（编辑停止 1.2 秒后也会自动保存） |
| 编辑器设置 | 右上角齿轮 | 切换主题（跟随系统 / 浅色 / 深色）和界面语言（中文 / English），只保存在当前浏览器 |

输入框里只显示引用和你的要求：

```text
‹docs/plan.md:12-14› 精简这一段，并补上回滚步骤。
```

发送时，原文作为上下文一起交给 Claude；发送前删掉引用，原文就不会附上：

```xml
<selection_quote source="docs/plan.md" heading="## Rollout" lines="12-14" ref="‹docs/plan.md:12-14›">
从编辑器里选中的段落
</selection_quote>
```

## 配置

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `EDIT_IN_CLAUDE_ROOT` | `cwd` | 工作区目录，用于解析相对路径和扫描文件列表 |
| `EDIT_IN_CLAUDE_PORT` | `4517` | `127.0.0.1` 监听端口（用于独立服务；mod 目前固定连接 `4517`） |
| `EDIT_IN_CLAUDE_TOKEN` | 每次启动随机生成 | 固定会话 token（仍会写入 `~/.claude/edit-in-claude/token-<port>`） |
| `EDIT_IN_CLAUDE_SERVER` | `~/.claude/edit-in-claude/config.json` | 覆盖 mod 使用的 `server/index.mjs` 路径 |
| `EDIT_IN_CLAUDE_NODE` | `config.json`（或 `node`） | 覆盖 mod 使用的 `node` 可执行文件路径 |

运行时文件保存在 `~/.claude/edit-in-claude/`（包含 `config.json` 和按端口区分的 `token-<port>`）。

## 工作原理

EditInClaude 完全运行在本机，由三层组成：

- **`mod/`**（`mod/hooks/register.tsx`）— 以当前会话的 `cwd` 为根目录启动 `server/index.mjs`，每 600ms 轮询 `/api/quotes` 将引用投递进对话，并注册 `/md`、`/md-locate`、`md_locate` 与 `md_status`。
- **`server/`**（`server/index.mjs`）— 监听 `127.0.0.1:4517` 的 Node.js HTTP + SSE 桥接服务，托管 `web/dist`，负责带 hash 校验的文件读写、文件监听与引用队列。
- **`web/`**（Vite + Milkdown Crepe）— 浏览器端编辑器，提供块级字节保留写回（`web/src/preserve.js`）、Mermaid / LaTeX 预览与 `⌘L` 引用浮窗。

模块边界与数据流见 [ARCHITECTURE.md](ARCHITECTURE.md)（英文），HTTP / SSE 接口约定见 [docs/http-api.md](docs/http-api.md)（英文），mod 细节见 [mod/README.md](mod/README.md)（英文）。

## 安全

EditInClaude 是单用户本地服务，切勿暴露到回环地址之外。

- **回环绑定 + Host 校验**：仅绑定 `127.0.0.1`，拒绝 `Host` 头不是 `127.0.0.1:<port>` 或 `localhost:<port>` 的请求。
- **单次运行 token + CSRF 请求头**：API 路由要求提供 `~/.claude/edit-in-claude/token-<port>`（`0600` 权限）中的 token，通过 `/?t=<token>` 一次性换取 `HttpOnly; SameSite=Strict` cookie（或经由 15 秒窗口的同源 `preview-arm` / `preview-claim` 握手领取）；所有写操作路由还必须携带 `x-edit-in-claude: 1`。
- **扩展名校验 + 沙箱渲染**：文件读写在解析符号链接后仅允许 `.md`、`.markdown`、`.mdx`、`.txt`（对于绝对路径，访问边界是 token 而非 `EDIT_IN_CLAUDE_ROOT`）。`/api/asset` 返回的图片附带 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` 与 `nosniff`；Mermaid 以 `securityLevel: 'strict'` 运行并作为 `<img>` 渲染。

完整威胁模型、已知边界与漏洞上报方式见 [SECURITY.md](SECURITY.md)（英文）。

## 参与贡献

欢迎提交贡献。本地开发（`npm start` + `npm run dev`）、测试套件（`npm test`、`npm run check`、`npm run smoke`、`claude plugin test mod`）及 PR 规范见 [CONTRIBUTING.md](CONTRIBUTING.md)（英文），社区行为准则见 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)（英文）。

## 许可证

[MIT](LICENSE)

> EditInClaude 是独立的开源项目，与 Anthropic 无隶属或背书关系。
