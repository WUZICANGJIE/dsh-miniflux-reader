/** Small prop adapters around the host's shared primitives. No host React identity is copied. */
const ICON_NAMES = Object.freeze({
  'chevron-down': 'IconChevronDownOutlineRegular', 'chevron-right': 'IconChevronRightOutlineRegular',
  'chevron-left': 'IconChevronLeftOutlineRegular', refresh: 'IconRefreshOutlineRegular',
  search: 'IconSearchOutlineRegular', close: 'IconCloseOutlineRegular', warning: 'IconWarningOutlineRegular',
  'link-external': 'IconLinkOutlineRegular', 'star-full': 'IconStarFillRegular',
  star: 'IconStarOutlineRegular', check: 'IconCheckOutlineRegular',
  mail: 'IconMailUnreadOutlineRegular', 'mail-read': 'IconMailReadOutlineRegular',
  'comment-discussion': 'IconNewChatOutlineRegular', sparkle: 'IconSparkleRegular',
  ellipsis: 'IconEllipsisOutlineRegular', loading: 'IconLoadingOutlineRegular'
})
// Fallback glyphs are only for icons absent from an installed primitive version.
const ICON_GLYPHS = Object.freeze({
  'chevron-down': '⌄', 'chevron-right': '›', 'chevron-left': '‹', refresh: '↻', search: '⌕',
  close: '×', warning: '!', 'link-external': '↗', 'star-full': '★', star: '☆', check: '✓',
  'comment-discussion': '…', sparkle: '✧', ellipsis: '⋯', loading: '◌', 'circle-filled': '●', 'circle-outline': '○'
})
const BUTTON_BASE_STYLE = Object.freeze({ borderRadius: 'var(--dsw-radius-lg, 16px)' })
const BUTTON_ICON_STYLE = Object.freeze({ borderRadius: 'var(--dsw-radius-lg, 16px)', width: 34, height: 34, padding: 0, flexShrink: 0 })
const BUTTON_OUTLINE_STYLE = Object.freeze({ borderRadius: 'var(--dsw-radius-lg, 16px)', height: 34, borderColor: 'var(--dsh-button-outline-color, var(--dsw-alias-border-l3))', boxShadow: 'none' })
const EMPTY_STATE_STYLE = Object.freeze({ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', padding: '48px 24px', gap: 12, color: 'var(--dsw-alias-label-tertiary)', flex: 1 })
const EMPTY_DESC_STYLE = Object.freeze({ maxWidth: 420, overflowWrap: 'anywhere' })
const ERROR_STATE_STYLE = Object.freeze({ padding: 24, overflowWrap: 'anywhere' })
const SEPARATOR_STYLE = Object.freeze({ margin: '4px 0', border: 0, borderTop: '1px solid var(--dsw-alias-border-l1)' })

export function createUI(React, P) {
  const h = React.createElement
  function Button({ variant = 'ghost', size = 'sm', loading, style, tooltip, shortcutKeys, ...props }) {
    const iconOnly = size === 'icon-xs'
    // Only toolbar actions opt in. Disabled controls still need native hover text.
    const withTip = tooltip && P.Tooltip
    let buttonStyle
    if (!style && !(iconOnly && variant === 'outline')) {
      buttonStyle = iconOnly ? BUTTON_ICON_STYLE : variant === 'outline' ? BUTTON_OUTLINE_STYLE : BUTTON_BASE_STYLE
    } else {
      buttonStyle = {
        ...BUTTON_BASE_STYLE,
        ...(iconOnly ? { width: 34, height: 34, padding: 0, flexShrink: 0 } : null),
        ...(variant === 'outline' ? { height: 34, borderColor: 'var(--dsh-button-outline-color, var(--dsw-alias-border-l3))', boxShadow: 'none' } : null),
        ...style
      }
    }
    const button = h(P.Button, {
      ...props, type: props.type || 'button', variant, size: 'sm', 'aria-busy': loading || undefined,
      title: withTip && !props.disabled ? undefined : tooltip || props.title,
      style: buttonStyle
    })
    if (!withTip) return button
    return h(P.Tooltip, {
      label: tooltip, shortcutKeys, side: 'bottom', portal: true,
      disabled: props.disabled || props['aria-expanded'] === true
    }, button)
  }
  function Codicon({ name, size = 16, spinning = false }) {
    const Icon = P[ICON_NAMES[name]]
    const pixels = typeof size === 'number' ? size : 14
    // Keep small fallback vectors with the host's stroke geometry if primitives omit them.
    const star = name === 'star' || name === 'star-empty' || name === 'star-full'
    const mail = name === 'mail' || name === 'mail-read'
    if (!Icon && (star || mail)) return h('svg', { width: pixels, height: pixels, viewBox: '0 0 24 24', fill: star && name === 'star-full' ? 'currentColor' : 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      star ? h('path', { d: 'm12 3 2.8 5.7 6.3.9-4.6 4.5 1.1 6.3-5.6-3-5.6 3 1.1-6.3L2.9 9.6l6.3-.9Z' })
        : name === 'mail-read'
          ? h('path', { d: 'm3 10 9-7 9 7v10H3ZM3 10l9 6 9-6M3 20l6-6m12 6-6-6' })
          : h('path', { d: 'M3 5h18v14H3ZM3 5l9 7 9-7' }))
    const content = Icon ? h(Icon, { size: pixels, 'aria-hidden': true })
      : h('span', { 'aria-hidden': true, style: { display: 'inline-flex', width: pixels, height: pixels, justifyContent: 'center', alignItems: 'center', fontSize: pixels, lineHeight: 1 } }, ICON_GLYPHS[name] || '•')
    return spinning ? h('span', { 'data-spinning': 'true', 'aria-hidden': true, style: { display: 'inline-flex', width: pixels, height: pixels } }, content) : content
  }
  function EmptyState({ title, description }) {
    return h('div', { className: 'miniflux-empty', style: EMPTY_STATE_STYLE },
      h('div', null, title), description ? h('div', { style: EMPTY_DESC_STYLE }, description) : null)
  }
  function ErrorState({ title, description, onRetry, retryLabel }) {
    return h('div', { role: 'alert', style: ERROR_STATE_STYLE }, h('p', null, title), description ? h('p', null, description) : null,
      onRetry ? h(Button, { 'data-control': 'retry-article', onClick: onRetry }, retryLabel) : null)
  }
  function SegmentedControl({ value, onChange, options, className }) {
    return h(P.SegmentedTabs, { value, onChange, className, label: 'Miniflux', items: options.map(option => ({ value: option.id, id: 'miniflux-view-' + option.id, panelId: 'miniflux-entries', label: option.label })) })
  }
  const SEPARATOR_EL = h('hr', { style: SEPARATOR_STYLE })
  function Separator() { return SEPARATOR_EL }
  return { Button, Codicon, EmptyState, ErrorState, SegmentedControl, Separator }
}
