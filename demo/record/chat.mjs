// The chat half of the demo frame: a neutral, generic agent chat, built here for the
// recording. It is no particular app: no vendor name, logo, colours or layout.
//
// Only what RightMD itself puts into a chat is modelled on the product, with the
// mod's own labels and rules (mod/hooks/register.tsx): each quote becomes a numbered
// chip `Ⓣ Selection 1`, `Ⓣ Selection 2`, … in the prompt box, the lowest number free,
// and a chip that arrives while text stands before the cursor starts a line of its own
// (placeChip); the band above the prompt shows one pill per chip, `Ⓣ 1 Ⓣ 2`, and the
// card that opens over the pill under the pointer (file name, line range, a two-line
// passage, "✕ Remove", "⌖ Locate"). Sending carries every chip in one message.
//
// The page is served at the bridge's origin (the recorder answers the request itself),
// so the editor in the iframe is same-origin and the recorder reads both documents
// from one context. Its `window.chat` is what the recorder calls to play the chat.

export const CHAT_TEXT = {
  en: {
    title: 'Webhook rollout',
    role: 'Agent',
    where: '~/webhooks',
    userDraft: 'Draft a rollout plan for async webhook delivery',
    toolDraft: ['Wrote', 'rollout-plan.md'],
    agentDraft: 'Done: release stages, retry policy, signing, and a rollout checklist.',
    userOpen: 'Open rollout-plan.md in the side editor',
    toolOpen: ['', 'md_open rollout-plan.md'],
    agentOpen: 'It’s open on the right. Select anything that needs work and send it here.',
    placeholder: 'Reply…',
    chip: 'Ⓣ Selection',
    lines: (l) => (l.includes('-') ? `Lines ${l}` : `Line ${l}`),
    remove: '✕ Remove',
    locate: '⌖ Locate',
    toolEdit: ['Edited', 'rollout-plan.md'],
    toolLocate: 'md_locate rollout-plan.md',
    agentDone: '408s are retried now. Tightened the checklist and added a rollback step.',
  },
  zh: {
    title: 'Webhook 上线',
    role: 'AI Agent',
    where: '~/webhooks',
    userDraft: '帮我写一份异步 webhook 投递的上线计划',
    toolDraft: ['已写入', 'rollout-plan.md'],
    agentDraft: '写好了：发布阶段、重试策略、签名，还有一份上线检查清单。',
    userOpen: '在侧边编辑器里打开 rollout-plan.md',
    toolOpen: ['', 'md_open rollout-plan.md'],
    agentOpen: '已在右侧打开。哪里要改，选中发过来就行。',
    placeholder: '回复…',
    chip: 'Ⓣ 文字选区',
    lines: (l) => `第 ${l} 行`,
    remove: '✕ 移除',
    locate: '⌖ 定位',
    toolEdit: ['已编辑', 'rollout-plan.md'],
    toolLocate: 'md_locate rollout-plan.md',
    agentDone: '408 现在也会重试；清单精简了，另加了一条回滚步骤。',
  },
}

export function chatHtml(lang, editorSrc, stage) {
  const L = CHAT_TEXT[lang]
  const text = Object.fromEntries(Object.entries(L).filter(([, v]) => typeof v !== 'function'))
  return `<!doctype html>
<html lang="${lang === 'zh' ? 'zh-CN' : 'en'}">
<head>
<meta charset="utf-8">
<title>demo</title>
<style>
  :root {
    --paper: #f4f3ef; --card: #ffffff; --ink: #24231f; --ink-2: #5f5c55; --ink-3: #8f8b82;
    --line: rgba(36, 35, 31, 0.1); --line-2: rgba(36, 35, 31, 0.16); --pill: #e7e4dc; --bubble: #e9e7e1;
    --font: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Helvetica Neue', sans-serif;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; overflow: hidden; background: var(--paper); font-family: var(--font); color: var(--ink); -webkit-font-smoothing: antialiased; }
  #stage { position: fixed; inset: 0; display: grid; grid-template-columns: ${stage.chatWidth}px 1fr; }
  #chat { display: flex; flex-direction: column; min-height: 0; border-right: 1px solid var(--line-2); background: var(--paper); }
  #editor { width: 100%; height: 100%; border: 0; display: block; background: #faf9f5; }
  header { height: 48px; flex: none; display: flex; align-items: center; justify-content: space-between; padding: 0 20px; border-bottom: 1px solid var(--line); }
  header .t { display: flex; align-items: center; gap: 8px; }
  header b { font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
  header em { font-style: normal; font-size: 11px; font-weight: 600; color: var(--ink-2); background: rgba(36,35,31,0.06); border: 1px solid var(--line); border-radius: 999px; padding: 1px 8px; }
  header span { font-size: 12px; color: var(--ink-3); font-family: ui-monospace, 'SF Mono', Menlo, monospace; }
  #log { flex: 1; min-height: 0; overflow: hidden; display: flex; flex-direction: column; justify-content: flex-end; gap: 14px; padding: 20px 20px 56px; font-size: 14px; line-height: 1.55; }
  .me { align-self: flex-end; max-width: 82%; background: var(--bubble); border-radius: 16px 16px 4px 16px; padding: 8px 13px; }
  .ai { align-self: stretch; display: grid; gap: 7px; padding-right: 18px; }
  .tool { display: inline-flex; align-items: center; gap: 7px; justify-self: start; font-size: 12px; color: var(--ink-2); border: 1px solid var(--line-2); border-radius: 8px; padding: 3px 9px; background: rgba(255,255,255,0.55); }
  .tool code { font-family: ui-monospace, 'SF Mono', Menlo, monospace; font-size: 12px; }
  .tool i { font-style: normal; width: 7px; height: 7px; border-radius: 50%; background: #6b9a5b; }
  .chip { display: inline-block; background: var(--pill); border-radius: 6px; padding: 0 6px; font-weight: 600; margin-right: 2px; white-space: nowrap; }
  .typing { display: inline-flex; gap: 4px; padding: 6px 0; }
  .typing i { width: 6px; height: 6px; border-radius: 50%; background: var(--ink-3); animation: blink 1s infinite ease-in-out; }
  .typing i:nth-child(2) { animation-delay: 0.15s; } .typing i:nth-child(3) { animation-delay: 0.3s; }
  @keyframes blink { 0%, 80%, 100% { opacity: 0.25; } 40% { opacity: 1; } }
  .in { animation: rise 0.28s cubic-bezier(0.2, 0.7, 0.2, 1) both; }
  @keyframes rise { from { opacity: 0; transform: translateY(8px); } }
  #composer { flex: none; padding: 0 16px 18px; }
  #band { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; padding: 0 4px 8px; }
  #band:empty { display: none; }
  .cards { display: grid; width: 100%; }
  .cards > .card { grid-area: 1 / 1; }
  .card { display: flex; visibility: hidden; flex-direction: column; gap: 4px; width: 100%; border: 1.5px solid var(--pill); border-radius: 10px; background: var(--card); padding: 8px 11px; font-size: 13px; line-height: 1.45; box-shadow: 0 6px 18px rgba(36,35,31,0.08); }
  .card .top { display: flex; gap: 8px; align-items: baseline; }
  .card .top b { font-weight: 600; } .card .top span { color: var(--ink-3); }
  .card .ex { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; color: var(--ink); }
  .card .acts { display: flex; justify-content: flex-end; gap: 16px; color: var(--ink-2); font-size: 12px; }
  .pills { display: flex; gap: 6px; }
  .pill { font-size: 12px; font-weight: 600; background: var(--pill); border-radius: 6px; padding: 2px 8px; transition: background-color 0.12s; }
  /* the hover card: the recorder says when the pointer is over the chip (see chat.hover) */
  /* the card keeps its room when hidden, so the messages above never jump */
  .card.on { visibility: visible; animation: rise 0.18s cubic-bezier(0.2, 0.7, 0.2, 1) both; }
  .pill.on { background: #dbd7cd; }
  #box { background: var(--card); border: 1px solid var(--line-2); border-radius: 16px; padding: 12px 14px 10px; box-shadow: 0 1px 2px rgba(36,35,31,0.04); }
  #draft { min-height: 44px; font-size: 14px; line-height: 1.55; }
  #draft .ln + .ln { margin-top: 3px; }
  .me .ln + .ln { margin-top: 3px; }
  #draft:empty::before { content: attr(data-placeholder); color: var(--ink-3); }
  #box .row { display: flex; justify-content: space-between; align-items: center; margin-top: 6px; }
  #box .row span { font-size: 18px; color: var(--ink-3); line-height: 1; }
  #send { width: 32px; height: 32px; border-radius: 50%; border: 0; background: var(--ink); color: #fff; display: grid; place-items: center; transition: background-color 0.12s, transform 0.12s; }
  #send:disabled { background: #cfccc4; }
  #send:hover:not(:disabled) { background: #000; }
  #send:active:not(:disabled) { transform: scale(0.94); }
  #send svg { width: 16px; height: 16px; }
</style>
</head>
<body>
<div id="stage">
  <section id="chat">
    <header><div class="t"><b></b><em></em></div><span></span></header>
    <div id="log"></div>
    <div id="composer">
      <div id="band"></div>
      <div id="box">
        <div id="draft"></div>
        <div class="row"><span>+</span><button id="send" disabled aria-label="send"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg></button></div>
      </div>
    </div>
  </section>
  <iframe id="editor" src="${editorSrc}"></iframe>
</div>
<script>
  const T = ${JSON.stringify(text)}
  const LINES = ${L.lines.toString()}
  const $ = (s) => document.querySelector(s)
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e }
  $('header b').textContent = T.title
  $('header em').textContent = T.role
  $('header span').textContent = T.where
  $('#draft').dataset.placeholder = T.placeholder
  const log = $('#log')
  const say = (node, animate) => { if (animate) node.classList.add('in'); log.append(node); return node }
  // [words, name]: words in the UI font, the tool or file name in mono
  const tool = ([words, name]) => {
    const t = el('div', 'tool'); t.append(el('i'))
    if (words) t.append(document.createTextNode(words))
    t.append(el('code', '', name)); return t
  }
  const chipText = (n) => T.chip + ' ' + n
  // the staged quotes, in the order their chips stand in the box
  const staged = []
  const line = (n, prompt) => { const d = el('div', 'ln'); d.append(el('span', 'chip', chipText(n)), document.createTextNode(' ' + prompt)); return d }
  window.chat = {
    seed() {
      say(el('div', 'me', T.userDraft))
      const d = el('div', 'ai'); d.append(tool(T.toolDraft), el('div', '', T.agentDraft)); say(d)
      say(el('div', 'me', T.userOpen))
      const a = el('div', 'ai'); a.append(tool(T.toolOpen), el('div', '', T.agentOpen)); say(a)
    },
    // What the mod does when a quote arrives: the next chip and its instruction go into
    // the box (on a line of their own when text is already there), and the band above
    // the box gets a pill and a card for it.
    stage(q) {
      const n = staged.length + 1
      staged.push({ ...q, n })
      const ln = line(n, q.prompt); ln.classList.add('in')
      $('#draft').append(ln)
      const band = $('#band')
      if (!band.firstChild) {
        band.append(el('div', 'cards'), el('div', 'pills'))
        band.classList.add('in')
      }
      const card = el('div', 'card')
      const top = el('div', 'top'); top.append(el('b', '', '▤ ' + q.name), el('span', '', LINES(q.lines)))
      const acts = el('div', 'acts'); acts.append(el('span', '', T.remove), el('span', '', T.locate))
      card.append(top, el('div', 'ex', q.text.replace(/\\s+/g, ' ').trim()), acts)
      band.querySelector('.cards').append(card)
      const pill = el('span', 'pill', 'Ⓣ ' + n); pill.dataset.n = n
      band.querySelector('.pills').append(pill)
      $('#send').disabled = false
      return n
    },
    // the card over the pill under the pointer (0: none)
    hover(n) {
      document.querySelectorAll('#band .card').forEach((c, i) => c.classList.toggle('on', i + 1 === n))
      document.querySelectorAll('#band .pill').forEach((p, i) => p.classList.toggle('on', i + 1 === n))
    },
    sent: false,
    typing() { const a = el('div', 'ai'); const d = el('span', 'typing'); d.append(el('i'), el('i'), el('i')); a.append(d); a.id = 'typing'; say(a, true) },
    // ranges: the line range md_locate was called with, one per place the agent changed
    reply(ranges) {
      $('#typing')?.remove()
      const a = el('div', 'ai'); a.append(tool(T.toolEdit), ...ranges.map((r) => tool(['', T.toolLocate + ':' + r])), el('div', '', T.agentDone)); say(a, true)
    },
  }
  $('#send').addEventListener('click', () => {
    if (!staged.length) return
    const me = el('div', 'me'); me.append(...staged.map((q) => line(q.n, q.prompt))); say(me, true)
    $('#draft').textContent = ''; $('#band').textContent = ''; $('#send').disabled = true
    staged.length = 0
    window.chat.sent = true
  })
  window.chat.seed()
</script>
</body>
</html>`
}
