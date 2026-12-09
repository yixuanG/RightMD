// Floating selection toolbar builder shared by both the standalone web editor
// (web/src/editor.js) and the T3 Code extension (t3code/src/web/editor-panel.js).
//
// Keeps inline selection formatting clean (AI edit | Inline formatting | Function)
// in clean DOM order with zero CSS `order` hacks; block-level conversions (Text,
// Heading 1–4, Lists, Code, Quote) live on the left 6-dot block handle menu
// (web/src/block-menu.js).

export function buildRightMdToolbar(builder, { t, quoteIcon, onQuote }) {
  const existing = builder.build().map((g) => ({
    key: g.key,
    label: g.label,
    items: [...g.items],
  }))
  builder.clear()

  builder.addGroup('mir-ai', 'AI').addItem('mir-quote', {
    icon: quoteIcon,
    label: t('ai.edit'),
    active: () => false,
    onRun: () => onQuote(),
  })

  for (const g of existing) {
    if (!g.items.length) continue
    const group = builder.addGroup(g.key, g.label)
    for (const item of g.items) group.addItem(item.key, item)
  }
}
