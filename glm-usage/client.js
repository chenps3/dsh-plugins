/**
 * Client half of @local/glm-usage.
 *
 * The plan quota is account-level, so its entry sits in the sidebar foot
 * beside the account launcher (`sidebar.footer.action`, root scope: visible
 * without a Session) as a small "GLM额度" pill. Clicking it opens a card in
 * the frame-wide `shell.overlay` layer laid out like Zhipu's usage page: three
 * tiles (5-hour, weekly, monthly MCP) with a large used percent, a progress
 * bar and the reset time, and a footer with the last refresh time and a
 * refresh button. Clicking outside or Escape closes it.
 *
 * Data comes from this package's Host route `GET /api/glm-usage`, which owns
 * the upstream call and its cache. One poller runs while the pill is mounted
 * and publishes to a module-level store both entries read.
 *
 * Running this bundle only registers a factory. Everything that touches the
 * application happens in apply(ctx) and is released through ctx.effect.
 */
window.__ModuleLoader__.load({
  id: '@local/glm-usage',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect } = React

    /** Locale namespace owned by this plugin. */
    const NS = 'glm-usage'
    /** Cell keys; a fresh id is added beside the shipped entries. */
    const FOOTER_ID = 'glm-usage'
    const OVERLAY_ID = 'glm-usage-popover'
    const ROUTE = '/api/glm-usage'
    const POLL_MS = 5 * 60 * 1000
    const CARD_WIDTH = 660
    const PLAN_PAGE = 'https://bigmodel.cn/coding-plan/personal/usage'

    /** Simplified Chinese dictionary (the key-set source of truth). */
    const zh = {
      'pill': 'GLM额度',
      'title': 'GLM Coding Plan 用量',
      'aria.open': '查看 GLM Coding Plan 用量',
      'aria.close': '关闭',
      'window.5h': '5小时额度',
      'window.week': '周额度',
      'window.month': '月额度',
      'window.generic': '{n} {unit}额度',
      'mcp.title': 'MCP每月额度',
      'mcp.caption': '已使用 {used}/{total} 次',
      'used': '已使用',
      'reset': '重置时间',
      'refreshed': '最近刷新时间',
      'refresh': '刷新',
      'loading': '读取用量…',
      'unavailable': '暂不可用',
      'not-configured': '未配置 Key',
      'retry': '重试',
      'error.prefix': '用量查询失败：{message}',
      'open': '在浏览器中打开智谱套餐页面',
    }

    /** English dictionary, key-identical to the Chinese source of truth. */
    const en = {
      'pill': 'GLM quota',
      'title': 'GLM Coding Plan usage',
      'aria.open': 'Show GLM Coding Plan usage',
      'aria.close': 'Close',
      'window.5h': '5-hour quota',
      'window.week': 'Weekly quota',
      'window.month': 'Monthly quota',
      'window.generic': '{n} {unit} quota',
      'mcp.title': 'Monthly MCP quota',
      'mcp.caption': '{used}/{total} calls used',
      'used': 'used',
      'reset': 'Resets',
      'refreshed': 'Last refreshed',
      'refresh': 'Refresh',
      'loading': 'Reading usage…',
      'unavailable': 'unavailable',
      'not-configured': 'no API key',
      'retry': 'Retry',
      'error.prefix': 'Usage lookup failed: {message}',
      'open': 'Open the Zhipu plan page in a browser',
    }

    /**
     * Fill `{name}` placeholders; the dictionary is the only source of text.
     * @param text - Dictionary entry.
     * @param values - Placeholder values.
     * @returns The filled string.
     */
    function fmt(text, values = {}) {
      return text.replace(/\{(\w+)\}/g, (match, name) => (name in values ? String(values[name]) : match))
    }

    const pad = (n) => String(n).padStart(2, '0')

    /**
     * `HH:mm` for a reset that falls on the same day, `MM-DD HH:mm` otherwise.
     * @param ms - Epoch milliseconds, or null.
     * @returns The formatted time, or `?`.
     */
    function resetTime(ms) {
      if (ms === null || ms === undefined) return '?'
      const d = new Date(ms)
      const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
      const now = new Date()
      const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
      return sameDay ? time : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time}`
    }

    /**
     * `YYYY-MM-DD HH:mm`, the form Zhipu's page uses for weekly and monthly resets.
     * @param ms - Epoch milliseconds, or null.
     * @returns The formatted date-time, or `?`.
     */
    function fullTime(ms) {
      if (ms === null || ms === undefined) return '?'
      const d = new Date(ms)
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }

    /**
     * `YYYY.MM.DD HH:mm`, the form Zhipu's page uses for its refresh stamp.
     * @param ms - Epoch milliseconds, or null.
     * @returns The formatted stamp, or `?`.
     */
    function stamp(ms) {
      if (ms === null || ms === undefined) return '?'
      const d = new Date(ms)
      return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }

    /**
     * Dictionary key for a window's span.
     * @param window - One normalized window.
     * @returns The key, or a generic fallback.
     */
    function windowKey(window) {
      if (window.unit === 'hour' && window.number === 5) return 'window.5h'
      if (window.unit === 'week' && window.number === 1) return 'window.week'
      if (window.unit === 'month' && window.number === 1) return 'window.month'
      return 'window.generic'
    }

    /**
     * Read the Host route.
     * @param force - Bypass the Host cache.
     * @returns The result envelope.
     */
    async function read(force) {
      const response = await fetch(`${ROUTE}${force ? '?refresh=1' : ''}`, { credentials: 'same-origin' })
      const text = await response.text()
      try {
        return JSON.parse(text)
      } catch {
        throw new Error(`HTTP ${response.status} ${text.trim().slice(0, 80)}`)
      }
    }

    // ---- Shared store: one poller, two entries --------------------------------

    const store = {
      status: 'loading', result: null, error: null, code: null, refreshing: false,
      open: false, anchor: null,
      listeners: new Set(),
    }

    /**
     * Merge a patch and notify readers.
     * @param patch - Fields to replace, or a function of the current store.
     */
    function publish(patch) {
      Object.assign(store, typeof patch === 'function' ? patch(store) : patch)
      for (const listener of store.listeners) listener()
    }

    /**
     * Subscribe a component to the store.
     * @returns The current store snapshot.
     */
    function useStore() {
      const [, force] = useState(0)
      useEffect(() => {
        const listener = () => force((n) => n + 1)
        store.listeners.add(listener)
        return () => { store.listeners.delete(listener) }
      }, [])
      return store
    }

    let poller = null

    /**
     * Start the single poller on first mount; stop it on last unmount.
     * @returns The release function.
     */
    function acquirePoller() {
      if (poller !== null) {
        poller.users += 1
        return () => { poller.users -= 1; if (poller.users === 0) stopPoller() }
      }
      const controller = new AbortController()
      let busy = false
      /**
       * Pull one reading unless one is in flight. A failed manual refresh
       * keeps the last good view and shows the reason beside it.
       * @param force - Bypass the Host cache.
       */
      const pull = async (force) => {
        if (busy) return
        busy = true
        if (force) publish({ refreshing: true })
        try {
          const result = await read(force)
          if (controller.signal.aborted) return
          publish(result.ok
            ? { status: 'live', result, error: null, code: null, refreshing: false }
            : { status: 'failed', result, error: result.error.message, code: result.error.code, refreshing: false })
        } catch (error) {
          if (controller.signal.aborted) return
          publish((s) => ({ status: s.status === 'live' ? 'live' : 'failed', result: s.result, error: String(error?.message ?? error), code: 'network', refreshing: false }))
        } finally {
          busy = false
        }
      }
      pull(false)
      const poll = setInterval(() => pull(false), POLL_MS)
      poller = { users: 1, pull }
      function stopPoller() {
        controller.abort(); clearInterval(poll); poller = null
      }
      return () => { poller.users -= 1; if (poller.users === 0) stopPoller() }
    }

    // ---- Shared pieces --------------------------------------------------------

    const buttonStyle = {
      border: 0, background: 'transparent', padding: 0, cursor: 'pointer', font: 'inherit', fontSize: '12px',
      color: 'inherit', outline: 'revert',
    }
    // The plan link stays Zhipu blue in every theme, as requested.
    const linkStyle = { color: '#2563eb', textDecoration: 'none', fontSize: '12px' }

    /**
     * 14px ring: the arc length is the used percent of the most-used window.
     * @param percent - Used percent, or null.
     * @param color - Stroke color.
     */
    function Ring({ percent, color = 'var(--dsw-alias-brand-primary)', size = 14 }) {
      const r = 5.5
      const circumference = 2 * Math.PI * r
      const filled = percent === null ? 0 : Math.max(0, Math.min(100, percent)) / 100
      return h('svg', { width: size, height: size, viewBox: '0 0 14 14', 'aria-hidden': 'true', style: { display: 'block', flex: 'none' } },
        h('circle', { cx: 7, cy: 7, r, fill: 'none', stroke: 'var(--dsw-alias-border-l2)', strokeWidth: 2 }),
        h('circle', {
          cx: 7, cy: 7, r, fill: 'none', stroke: color, strokeWidth: 2, strokeLinecap: 'round',
          strokeDasharray: `${circumference * filled} ${circumference}`, transform: 'rotate(-90 7 7)',
          style: { transition: 'stroke-dasharray .4s' },
        }))
    }

    /** Keyframes rendered as an element inside the pill, so unmounting removes them. */
    const KEYFRAMES = h('style', null,
      '@keyframes glm-usage-spin{to{transform:rotate(360deg)}}',
      '@keyframes glm-usage-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}')

    /** The circular refresh glyph; spins while a refresh is in flight. */
    function RefreshIcon({ spinning }) {
      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true',
        style: { display: 'block', animation: spinning ? 'glm-usage-spin .8s linear infinite' : undefined },
      },
        h('path', {
          d: 'M13 8a5 5 0 1 1-1.47-3.53', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
        h('path', { d: 'M13 3.2V5.5H10.7', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    // ---- Entries --------------------------------------------------------------

    /**
     * Build the two slot entries bound to one translator.
     * @param t - Bound translator for this plugin's namespace.
     * @returns `{ FootEntry, DetailCard }`.
     */
    function createEntries(t) {
      /**
       * The "GLM额度" pill beside the account launcher.
       * @param props - Slot props; `wide` tells rail from full-width sidebar.
       */
      function FootEntry(props) {
        const s = useStore()
        useEffect(() => acquirePoller(), [])
        const wide = props.wide !== false
        const windows = s.result?.view?.windows ?? []
        const percents = windows.map((w) => w.percent).filter((v) => typeof v === 'number')
        const failed = s.status === 'failed'
        const percent = s.status === 'live' && percents.length > 0 ? Math.max(...percents) : null
        const color = failed ? 'var(--dsw-alias-state-error-primary)'
          : percent === null ? 'var(--dsw-alias-brand-primary)'
            : percent >= 80 ? 'var(--dsw-alias-state-error-primary)'
              : percent >= 50 ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-brand-primary)'
        const summary = s.status === 'live'
          ? windows.map((w) => `${t(windowKey(w), { n: w.number ?? '?', unit: w.unit ?? '?' })} ${w.percent ?? '?'}%`).join('，')
          : (s.error ?? t('loading'))

        return h(React.Fragment, null,
          KEYFRAMES,
          h('button', {
          type: 'button', title: `${t('title')}：${summary}`, 'aria-label': t('aria.open'),
          'aria-expanded': s.open, 'aria-haspopup': 'dialog',
          onClick: (event) => publish({ open: !s.open, anchor: rectOf(event.currentTarget) }),
          style: {
            ...buttonStyle, display: 'inline-flex', alignItems: 'center', gap: 6, height: 26, padding: wide ? '0 10px 0 8px' : 0, width: wide ? undefined : 26,
            justifyContent: 'center', borderRadius: 13, marginLeft: 'auto', whiteSpace: 'nowrap',
            background: wide ? 'var(--dsw-alias-bg-layer-1)' : 'transparent',
            border: wide ? '1px solid var(--dsw-alias-border-l1)' : 0,
            color: 'var(--dsw-alias-label-secondary)',
          },
        },
            h(Ring, { percent, color }),
            wide ? h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-primary)' } }, t('pill')) : null))
      }

      /**
       * Serializable anchor rect for the card.
       * @param element - The clicked button.
       */
      function rectOf(element) {
        const r = element.getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top }
      }

      /**
       * One tile, in the shape of Zhipu's usage cards.
       * @param title - Tile heading.
       * @param percent - Used percent, or null.
       * @param caption - Line under the percent ("已使用" or a call count).
       * @param reset - Formatted reset time.
       */
      function Tile({ title, percent, caption, reset }) {
        return h('div', {
          style: {
            flex: '1 1 200px', minWidth: 200, padding: '12px 14px', boxSizing: 'border-box',
            background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10,
          },
        },
          h('div', { style: { fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-primary)', marginBottom: 10 } }, title),
          h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 10 } },
            h('span', { style: { fontSize: 28, fontWeight: 600, lineHeight: 1, color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums' } },
              percent === null ? '?' : `${percent}%`),
            h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } }, caption)),
          h('div', {
            role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent ?? undefined, 'aria-label': title,
            style: { height: 6, borderRadius: 3, background: 'var(--dsw-alias-bg-layer-2)', overflow: 'hidden', marginBottom: 10 },
          }, h('div', {
            style: {
              height: '100%', width: `${percent === null ? 0 : Math.max(0, Math.min(100, percent))}%`, borderRadius: 3,
              background: 'var(--dsw-alias-brand-primary)', transition: 'width .4s',
            },
          })),
          h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, `${t('reset')}：${reset}`))
      }

      /**
       * The floating card; renders nothing while closed.
       */
      function DetailCard() {
        const s = useStore()
        useEffect(() => {
          if (!s.open) return undefined
          const onKey = (event) => { if (event.key === 'Escape') publish({ open: false }) }
          window.addEventListener('keydown', onKey)
          return () => { window.removeEventListener('keydown', onKey) }
        }, [s.open])
        if (!s.open) return null
        const anchor = s.anchor ?? { left: 12, top: window.innerHeight - 48 }
        const width = Math.min(CARD_WIDTH, window.innerWidth - 16)
        const left = Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8))
        const bottom = Math.max(8, window.innerHeight - anchor.top + 8)
        const view = s.result?.view
        const mcp = view?.mcp

        let body
        if (s.status === 'loading') {
          body = h('div', { style: { padding: '12px 0', color: 'var(--dsw-alias-label-secondary)' } }, t('loading'))
        } else if (view && (view.windows.length > 0 || mcp !== null)) {
          body = h('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap' } },
            ...view.windows.map((window) => h(Tile, {
              key: `${window.unit}-${window.number}`,
              title: t(windowKey(window), { n: window.number ?? '?', unit: window.unit ?? '?' }),
              percent: window.percent,
              caption: t('used'),
              reset: window.unit === 'hour' ? resetTime(window.resetsAt) : fullTime(window.resetsAt),
            })),
            mcp === null ? null : h(Tile, {
              key: 'mcp', title: t('mcp.title'), percent: mcp.percent,
              caption: mcp.total !== null ? t('mcp.caption', { used: mcp.used ?? '?', total: mcp.total }) : t('used'),
              reset: fullTime(mcp.resetsAt),
            }))
        } else {
          body = h('div', { style: { padding: '12px 0', color: 'var(--dsw-alias-label-secondary)' } }, t('unavailable'))
        }

        return h('div', {
          style: { position: 'fixed', inset: 0, zIndex: 1 },
          onClick: () => publish({ open: false }),
        },
          h('div', {
            role: 'dialog', 'aria-label': t('title'), tabIndex: -1,
            onClick: (event) => event.stopPropagation(),
            style: {
              position: 'absolute', left, bottom, width, padding: 14, boxSizing: 'border-box',
              background: 'var(--dsw-alias-bg-overlay)', color: 'var(--dsw-alias-label-primary)',
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 12,
              boxShadow: '0 12px 32px rgba(0,0,0,.16)', fontSize: 12, lineHeight: '18px',
              animation: 'glm-usage-in .12s ease-out',
            },
          },
            s.error === null ? null : h('div', {
              role: 'alert',
              style: { marginBottom: 10, padding: '6px 10px', borderRadius: 8, color: 'var(--dsw-alias-state-error-primary)', background: 'var(--dsw-alias-bg-layer-1)' },
            }, t('error.prefix', { message: s.error })),
            body,
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--dsw-alias-border-l1)', color: 'var(--dsw-alias-label-secondary)' } },
              h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, `${t('refreshed')}：${s.result ? stamp(s.result.fetchedAt) : '-'}`),
              h('button', {
                type: 'button', style: { ...buttonStyle, display: 'inline-flex', padding: 2, borderRadius: 6, color: 'var(--dsw-alias-label-secondary)' },
                title: t('refresh'), 'aria-label': t('refresh'), disabled: s.refreshing,
                onClick: () => poller?.pull(true),
              }, h(RefreshIcon, { spinning: s.refreshing })),
              h('span', { style: { marginLeft: 'auto' } },
                h('a', { href: PLAN_PAGE, target: '_blank', rel: 'noopener noreferrer', style: linkStyle }, t('open'))),
              h('button', { type: 'button', style: { ...buttonStyle, padding: '0 2px', color: 'var(--dsw-alias-label-secondary)' }, 'aria-label': t('aria.close'), onClick: () => publish({ open: false }) }, '✕'))))
      }

      return { FootEntry, DetailCard }
    }

    return {
      inject: ['locale', 'slots'],
      /**
       * Register the dictionary, the sidebar-foot pill, and the overlay card.
       * @param ctx - plugin-owned Client context.
       */
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en, ja: en, es: en, fr: en, de: en, ru: en, pt: en }), 'glm-usage: locale')
        const t = ctx.locale.bind(NS)
        const { FootEntry, DetailCard } = createEntries((key, values) => fmt(t(key), values))
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: FOOTER_ID, order: 10, label: () => t('pill'),
        }, FootEntry))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: OVERLAY_ID, order: 50, label: () => t('title'),
        }, DetailCard))
      },
    }
  },
})
