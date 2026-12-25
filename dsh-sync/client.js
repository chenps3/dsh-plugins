/**
 * Client half of @local/dsh-sync.
 *
 * A "同步" pill in the sidebar foot opens a frame-wide overlay dialog with two
 * tabs. "发送" lists the devices discovered on the local network and this
 * device's workspaces, then sends the selection (or saves it as a ZIP).
 * "接收" shows an incoming offer with one path field per workspace — prefilled
 * with a registered folder of the same name when there is one — and the
 * Accept / Decline buttons; the same form imports a ZIP file.
 *
 * All data comes from this package's Host routes under `/api/dsh-sync/`. One
 * poller runs while the pill is mounted and reads `state` every two seconds,
 * so an incoming offer opens the dialog even when it was closed.
 *
 * Running this bundle only registers a factory. Everything that touches the
 * application happens in apply(ctx) and is released through ctx.effect.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-sync',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef } = React

    /** Locale namespace owned by this plugin. */
    const NS = 'dsh-sync'
    const FOOTER_ID = 'dsh-sync'
    const OVERLAY_ID = 'dsh-sync-dialog'
    const ROUTE = '/api/dsh-sync'
    const POLL_MS = 2000

    /** Simplified Chinese dictionary (the key-set source of truth). */
    const zh = {
      'pill': '同步',
      'title': '局域网同步',
      'aria.open': '打开局域网同步',
      'aria.close': '关闭',
      'tab.send': '发送',
      'tab.receive': '接收',
      'me': '本机：{name}（{platform}）· 端口 {port}',
      'not-listening': '本机未开启局域网接收（插件配置 listen 为 false）',
      'devices': '局域网内的设备',
      'devices.searching': '正在发现设备…',
      'devices.none': '还没有发现其他设备。确认两台电脑在同一网络、都安装并启用了本插件；Windows 首次运行时请在防火墙提示里允许访问。',
      'devices.manual': '手动添加',
      'devices.manual.address': 'IP 或主机名',
      'devices.manual.port': '端口',
      'devices.manual.add': '添加',
      'devices.manual.hint': '对方「接收」页顶部显示的端口',
      'workspaces': '要发送的工作区（只含会话记录）',
      'workspaces.select-all': '全选',
      'workspaces.select-none': '清空',
      'workspaces.empty': '没有含会话记录的工作区',
      'workspaces.count': '{n} 个会话 · {bytes}',
      'workspaces.no-sessions': '无会话',
      'option.skills': '全局 skill（{n}）',
      'option.attachments': '附件（图片等）',
      'send': '发送到「{device}」',
      'send.pick-device': '请先选择设备',
      'send.pick-items': '请至少选择一个工作区或 skill',
      'export': '导出 ZIP 文件',
      'import': '导入 ZIP 文件',
      'status.idle': '尚未发送',
      'status.offering': '已向对方发送请求…',
      'status.waiting': '等待对方确认（请在对方设备上点击「接收」）…',
      'status.uploading': '对方已接收，正在传输…',
      'status.done': '发送完成',
      'status.failed': '发送失败：{message}',
      'receive.none': '目前没有待接收的请求。另一台设备发送后，会在这里出现。',
      'receive.import-hint': '或者选择一个之前导出的 ZIP 文件导入。',
      'offer.from': '「{name}」想发送：',
      'offer.workspaces': '{n} 个工作区的会话记录',
      'offer.skills': '{n} 个 skill 文件',
      'offer.attachments': '{n} 个附件',
      'offer.bytes': '共 {bytes}',
      'offer.title': '来自 {name} 的同步包',
      'mapping.title': '每个工作区对应本机的哪个文件夹？',
      'mapping.hint': '填这个项目文件夹本身（不是上一级目录），也就是 git clone 出来的那个目录。不会往里面写任何文件，会话记录仍存在 DSH 自己的目录里。已按同名文件夹自动匹配，请核对。',
      'mapping.source': '来源：{path}',
      'mapping.skip': '跳过',
      'mapping.sessions': '{n} 个会话',
      'mapping.placeholder': '本机文件夹的完整路径',
      'accept': '接收',
      'decline': '拒绝',
      'apply': '开始导入',
      'cancel': '取消',
      'status.accepted': '已接收，等待对方传输…',
      'status.importing': '正在导入… {progress}',
      'report.title': '导入结果',
      'report.ws': '{title}：写入 {written} 个会话{existing}',
      'report.ws.skipped': '{title}：已跳过',
      'report.existing': '（{n} 个已存在，未覆盖）',
      'report.attached': '，{n} 个已挂到工作区',
      'report.skills': 'Skill：新增 {added}，已存在 {skipped}',
      'report.attachments': '附件：新增 {added}，已存在 {skipped}',
      'report.restart': '新会话会在重启 DSH 后出现在对应工作区下。',
      'report.warnings': '注意事项',
      'report.empty': '没有写入任何内容。',
      'error': '出错：{message}',
      'error.generic': '操作失败',
      'expired': '预览已过期，请重新选择文件。',
      'check.checking': '检查中…',
      'check.ok': '✓ 找到文件夹',
      'check.ok.realpath': '✓ {path}',
      'check.missing': '目录不存在，请核对路径',
      'check.not-absolute': '需要完整的绝对路径',
      'check.not-directory': '这是一个文件，不是文件夹',
      'check.refused': '不能创建这个位置：{message}',
      'check.create': '创建此文件夹',
      'check.creating': '正在创建…',
      'check.fix-hint': '提示：可以直接粘贴资源管理器「复制文件地址」的结果，引号会自动去掉。',
      'error.busy': '对方正在传输另一个同步，等它结束再试。',
      'error.declined': '对方拒绝了这次同步。',
      'error.expired': '对方长时间没有回应，请重试。',
      'error.timeout': '对方长时间没有回应，请重试。',
      'error.not-found': '对方已不记得这次请求（可能已重启），请重新发送。',
      'error.network': '连不上对方设备：{message}',
      'error.refused': '对方拒绝了请求：{message}',
      'lastResult.title': '上一次结果（来自 {name}）',
    }

    /** English dictionary, key-identical to the Chinese source of truth. */
    const en = {
      'pill': 'Sync',
      'title': 'LAN sync',
      'aria.open': 'Open LAN sync',
      'aria.close': 'Close',
      'tab.send': 'Send',
      'tab.receive': 'Receive',
      'me': 'This device: {name} ({platform}) · port {port}',
      'not-listening': 'LAN receiving is off for this device (plugin config listen is false)',
      'devices': 'Devices on the local network',
      'devices.searching': 'Looking for devices…',
      'devices.none': 'No other device found yet. Make sure both computers share a network and run this plugin; on Windows, allow access when the firewall prompt appears the first time.',
      'devices.manual': 'Add manually',
      'devices.manual.address': 'IP or host name',
      'devices.manual.port': 'Port',
      'devices.manual.add': 'Add',
      'devices.manual.hint': 'The port shown at the top of the other device\'s Receive tab',
      'workspaces': 'Workspaces to send (session history only)',
      'workspaces.select-all': 'Select all',
      'workspaces.select-none': 'Clear',
      'workspaces.empty': 'No workspace has sessions',
      'workspaces.count': '{n} sessions · {bytes}',
      'workspaces.no-sessions': 'no sessions',
      'option.skills': 'Global skills ({n})',
      'option.attachments': 'Attachments (images and files)',
      'send': 'Send to "{device}"',
      'send.pick-device': 'Choose a device first',
      'send.pick-items': 'Choose at least one workspace or skill',
      'export': 'Export as ZIP',
      'import': 'Import a ZIP file',
      'status.idle': 'Nothing sent yet',
      'status.offering': 'Request sent…',
      'status.waiting': 'Waiting for the other device to accept (open its Receive tab)…',
      'status.uploading': 'Accepted; transferring…',
      'status.done': 'Sent',
      'status.failed': 'Sending failed: {message}',
      'receive.none': 'No offer is waiting. It appears here when another device sends one.',
      'receive.import-hint': 'Or import a ZIP file exported earlier.',
      'offer.from': '"{name}" wants to send:',
      'offer.workspaces': 'session history of {n} workspaces',
      'offer.skills': '{n} skill files',
      'offer.attachments': '{n} attachments',
      'offer.bytes': '{bytes} in total',
      'offer.title': 'Package from {name}',
      'mapping.title': 'Which local folder holds each workspace?',
      'mapping.hint': 'Enter the project folder itself (not its parent): the directory git clone created. Nothing is written into it; sessions stay in the DSH data directory. Folders with the same name are matched automatically; please check them.',
      'mapping.source': 'From: {path}',
      'mapping.skip': 'Skip',
      'mapping.sessions': '{n} sessions',
      'mapping.placeholder': 'Full path of the local folder',
      'accept': 'Accept',
      'decline': 'Decline',
      'apply': 'Import',
      'cancel': 'Cancel',
      'status.accepted': 'Accepted; waiting for the transfer…',
      'status.importing': 'Importing… {progress}',
      'report.title': 'Import result',
      'report.ws': '{title}: {written} sessions written{existing}',
      'report.ws.skipped': '{title}: skipped',
      'report.existing': ' ({n} already existed, not overwritten)',
      'report.attached': ', {n} attached to the workspace',
      'report.skills': 'Skills: {added} added, {skipped} already present',
      'report.attachments': 'Attachments: {added} added, {skipped} already present',
      'report.restart': 'New sessions appear under their workspaces after DSH restarts.',
      'report.warnings': 'Notes',
      'report.empty': 'Nothing was written.',
      'error': 'Error: {message}',
      'error.generic': 'The operation failed',
      'expired': 'The preview expired; choose the file again.',
      'check.checking': 'Checking…',
      'check.ok': '✓ folder found',
      'check.ok.realpath': '✓ {path}',
      'check.missing': 'The folder does not exist; check the path',
      'check.not-absolute': 'A full absolute path is required',
      'check.not-directory': 'This is a file, not a folder',
      'check.refused': 'Cannot create this location: {message}',
      'check.create': 'Create this folder',
      'check.creating': 'Creating…',
      'check.fix-hint': 'Tip: paste the path as copied by the file manager; surrounding quotes are removed automatically.',
      'error.busy': 'The other device is transferring another sync; try again when it finishes.',
      'error.declined': 'The other device declined this sync.',
      'error.expired': 'The other device did not answer in time; try again.',
      'error.timeout': 'The other device did not answer in time; try again.',
      'error.not-found': 'The other device no longer knows this offer (it may have restarted); send again.',
      'error.network': 'Cannot reach the other device: {message}',
      'error.refused': 'The other device refused the request: {message}',
      'lastResult.title': 'Last result (from {name})',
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

    /**
     * Human-readable byte count.
     * @param n - Bytes, or null.
     * @returns For example `1.2 MB`, or `-`.
     */
    function bytes(n) {
      if (n === null || n === undefined) return '-'
      if (n < 1024) return `${n} B`
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
      if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
      return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
    }

    /**
     * Call one Host route with JSON.
     * @param name - Route under `/api/dsh-sync/`.
     * @param body - JSON body for POST, or null for GET.
     * @returns The parsed response.
     */
    async function api(name, body = null) {
      const response = await fetch(`${ROUTE}/${name}`, {
        method: body === null ? 'GET' : 'POST',
        credentials: 'same-origin',
        headers: body === null ? undefined : { 'content-type': 'application/json' },
        body: body === null ? undefined : JSON.stringify(body),
      })
      const text = await response.text()
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch {
        throw new Error(`HTTP ${response.status} ${text.trim().slice(0, 120)}`)
      }
      if (!response.ok || parsed.error) throw failure(parsed.error ?? parsed.message ?? `HTTP ${response.status}`, parsed.code)
      return parsed
    }

    /**
     * An error with a stable code for {@link errorMessage}.
     * @param message - Fallback text.
     * @param code - Stable reason code, or undefined.
     * @returns The error.
     */
    function failure(message, code) {
      return Object.assign(new Error(message), { code })
    }

    /**
     * Localize an error by its code when known.
     * @param error - An Error, or `{ code, message }`.
     * @param t - Bound translator.
     * @returns The message to show.
     */
    function errorMessage(error, t) {
      const message = String(error?.message ?? error ?? '')
      const code = typeof error?.code === 'string' ? error.code : null
      const key = code === null ? null : `error.${code}`
      const known = key !== null && key in zh
      if (code === 'network' || (code === null && /fetch|network|ECONN|ENOTFOUND|HTTP/i.test(message))) return fmt(t('error.network'), { message })
      if (code === 'refused') return fmt(t('error.refused'), { message })
      if (known) return fmt(t(key))
      return message ? `${t('error.generic')}：${message}` : t('error.generic')
    }

    /**
     * Clean a path the user typed or pasted, matching the Host's normalization.
     * @param raw - The raw input.
     * @returns The normalized path.
     */
    function normalizePath(raw) {
      let target = String(raw ?? '').trim()
      if (target.length >= 2 && ((target.startsWith('"') && target.endsWith('"')) || (target.startsWith("'") && target.endsWith("'")))) target = target.slice(1, -1).trim()
      if (target.length > 3 && /[\\/]$/.test(target) && !/^[A-Za-z]:[\\/]$/.test(target)) target = target.replace(/[\\/]+$/, '')
      return target
    }

    /**
     * POST a body and return the binary response as a Blob.
     * @param name - Route under `/api/dsh-sync/`.
     * @param body - JSON body.
     * @returns The Blob.
     */
    async function apiBlob(name, body) {
      const response = await fetch(`${ROUTE}/${name}`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      })
      if (!response.ok) {
        const text = await response.text()
        let message = text
        try { message = JSON.parse(text).error ?? text } catch { /* keep text */ }
        throw new Error(message)
      }
      return response.blob()
    }

    /**
     * POST raw bytes with a JSON response.
     * @param name - Route under `/api/dsh-sync/`.
     * @param data - Bytes.
     * @param mime - Content type.
     * @returns The parsed response.
     */
    async function apiUpload(name, data, mime) {
      const response = await fetch(`${ROUTE}/${name}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': mime }, body: data })
      const text = await response.text()
      let parsed
      try { parsed = JSON.parse(text) } catch { throw new Error(`HTTP ${response.status} ${text.trim().slice(0, 120)}`) }
      if (!response.ok || parsed.error) throw new Error(parsed.error ?? `HTTP ${response.status}`)
      return parsed
    }

    /**
     * Trigger a browser download.
     * @param blob - File content.
     * @param filename - Suggested name.
     */
    function download(blob, filename) {
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    }

    // ---- Shared store ---------------------------------------------------------

    const store = {
      open: false,
      tab: 'send',
      state: null,
      error: null,
      selectedDevice: null,
      selected: new Set(),
      skills: true,
      attachments: true,
      busy: false,
      /** ZIP import preview from the Host: `{ offerId, manifest, workspaces }`. */
      localOffer: null,
      /** `Record<offerId, Record<dirKey, { path, skip }>>` */
      mappings: {},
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
     * Stop the poller; safe from any release closure because every handle
     * lives on the shared `poller` object rather than in a closure scope.
     */
    function stopPoller() {
      if (poller === null) return
      poller.controller.abort()
      clearInterval(poller.timer)
      poller = null
    }

    /**
     * Start the single poller on first mount; stop it on last unmount.
     * @returns The release function.
     */
    function acquirePoller() {
      if (poller !== null) {
        poller.users += 1
        return () => { if (poller !== null) { poller.users -= 1; if (poller.users === 0) stopPoller() } }
      }
      const controller = new AbortController()
      let inFlight = false
      /**
       * Read one snapshot and react to a new incoming offer.
       */
      const pull = async () => {
        if (inFlight) return
        inFlight = true
        try {
          const state = await api('state')
          if (controller.signal.aborted) return
          const previous = store.state?.pending?.offerId ?? null
          const next = state.pending?.offerId ?? null
          const patch = { state, error: null }
          if (next !== null && next !== previous && state.pending.status === 'pending') {
            patch.open = true
            patch.tab = 'receive'
            patch.mappings = { ...store.mappings, [next]: initialMappings(state.pending.workspaces) }
          }
          if (store.selectedDevice !== null && !state.devices.some((d) => d.id === store.selectedDevice)) patch.selectedDevice = null
          publish(patch)
        } catch (error) {
          if (controller.signal.aborted) return
          publish({ error: String(error?.message ?? error) })
        } finally {
          inFlight = false
        }
      }
      const timer = setInterval(pull, POLL_MS)
      pull()
      poller = { users: 1, pull, controller, timer }
      return () => { if (poller !== null) { poller.users -= 1; if (poller.users === 0) stopPoller() } }
    }

    /**
     * Mapping rows for an offer: suggested path or empty, nothing skipped.
     * @param workspaces - Offer workspaces with `suggested`.
     * @returns `Record<dirKey, { path, skip }>`.
     */
    function initialMappings(workspaces) {
      const out = {}
      for (const ws of workspaces ?? []) out[ws.dirKey] = { path: ws.suggested ?? '', skip: false }
      return out
    }

    /**
     * Selection the Host accepts: workspaces plus the two switches.
     * @param s - Store snapshot.
     */
    function selectionOf(s) {
      return { workspaceIds: [...s.selected], skills: s.skills, attachments: s.attachments }
    }

    // ---- Shared styles --------------------------------------------------------

    const buttonStyle = {
      border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)',
      padding: '5px 12px', borderRadius: 8, cursor: 'pointer', font: 'inherit', fontSize: 12, lineHeight: '18px', whiteSpace: 'nowrap',
    }
    const primaryStyle = { ...buttonStyle, background: 'var(--dsw-alias-brand-primary)', borderColor: 'var(--dsw-alias-brand-primary)', color: '#fff' }
    const inputStyle = {
      font: 'inherit', fontSize: 12, padding: '4px 8px', borderRadius: 6, width: '100%', boxSizing: 'border-box',
      border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)',
    }
    const muted = { color: 'var(--dsw-alias-label-secondary)' }
    const panelStyle = { padding: '12px 14px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1)' }
    const scrollStyle = { maxHeight: 300, overflowY: 'auto', padding: '4px 2px' }

    /** Keyframes rendered as an element inside the pill, so unmounting removes them. */
    const KEYFRAMES = h('style', null,
      '@keyframes dsh-sync-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}',
      '@keyframes dsh-sync-pulse{0%,100%{opacity:1}50%{opacity:.35}}')

    // ---- Entries --------------------------------------------------------------

    /**
     * Build the slot entries bound to one translator.
     * @param t - Bound translator for this plugin's namespace.
     * @returns `{ FootEntry, Dialog }`.
     */
    function createEntries(t) {
      /**
       * The "同步" pill beside the account launcher; it pulses while an offer
       * is waiting for an answer.
       */
      function FootEntry(props) {
        const s = useStore()
        useEffect(() => acquirePoller(), [])
        const wide = props.wide !== false
        const waiting = s.state?.pending?.status === 'pending'
        const dot = h('span', {
          'aria-hidden': 'true',
          style: {
            width: 8, height: 8, borderRadius: 4, background: 'var(--dsw-alias-brand-primary)', flex: 'none',
            animation: waiting ? 'dsh-sync-pulse 1s ease-in-out infinite' : undefined,
          },
        })
        return h(React.Fragment, null,
          KEYFRAMES,
          h('button', {
            type: 'button', title: t('title'), 'aria-label': t('aria.open'), 'aria-expanded': s.open, 'aria-haspopup': 'dialog',
            onClick: () => publish({ open: !s.open }),
            style: {
              ...buttonStyle, display: 'inline-flex', alignItems: 'center', gap: 6, height: 26, padding: wide ? '0 10px 0 8px' : 0,
              width: wide ? undefined : 26, justifyContent: 'center', borderRadius: 13, marginLeft: 'auto', borderColor: 'transparent', background: 'transparent',
              color: 'var(--dsw-alias-label-secondary)',
            },
          }, dot, wide ? h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-primary)' } }, t('pill')) : null))
      }

      /**
       * One row of a list with a checkbox or radio.
       * @param props - `{ kind, checked, onChange, disabled, title, meta }`.
       */
      function Row({ kind, checked, onChange, disabled, title, meta }) {
        return h('label', {
          style: {
            display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', borderRadius: 6, cursor: disabled ? 'default' : 'pointer',
            opacity: disabled ? 0.55 : 1, background: checked ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
          },
        },
          h('input', { type: kind, checked, disabled, onChange: (event) => onChange(event.target.checked) }),
          h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--dsw-alias-label-primary)' } }, title),
          meta === null ? null : h('span', { style: { ...muted, fontSize: 11, whiteSpace: 'nowrap' } }, meta))
      }

      /**
       * The send tab.
       * @param s - Store snapshot.
       */
      function SendPanel({ s }) {
        const state = s.state
        const devices = state?.devices ?? []
        const workspaces = state?.workspaces ?? []
        const skillCount = (state?.skills ?? []).reduce((n, r) => n + r.count, 0)
        const [manualOpen, setManualOpen] = useState(false)
        const [address, setAddress] = useState('')
        const [port, setPort] = useState('')
        const [localError, setLocalError] = useState(null)
        const selectedDevice = devices.find((d) => d.id === s.selectedDevice) ?? null
        const sendable = workspaces.filter((w) => w.hasSessions)
        const canSend = selectedDevice !== null && (s.selected.size > 0 || s.skills || s.attachments)
        const sendStatus = state?.send ?? { status: 'idle' }

        /**
         * Run one action with the shared busy flag and error line.
         * @param work - Async function.
         */
        async function run(work) {
          setLocalError(null)
          publish({ busy: true })
          try {
            await work()
          } catch (error) {
            setLocalError(String(error?.message ?? error))
          } finally {
            publish({ busy: false })
          }
        }

        /**
         * Send the selection to the chosen device.
         */
        const send = () => run(async () => {
          if (selectedDevice === null) throw new Error(t('send.pick-device'))
          if (s.selected.size === 0 && !s.skills && !s.attachments) throw new Error(t('send.pick-items'))
          await api('send', { deviceId: selectedDevice.id, ...selectionOf(s) })
          poller?.pull()
        })

        /**
         * Save the selection as a ZIP file.
         */
        const exportZip = () => run(async () => {
          const blob = await apiBlob('export', selectionOf(s))
          download(blob, `dsh-sync-${new Date().toISOString().slice(0, 10)}.zip`)
        })

        /**
         * Add a device by address.
         */
        const addManual = () => run(async () => {
          const result = await api('add-device', { address, port: Number(port) })
          publish({ selectedDevice: result.device.id })
          setManualOpen(false)
        })

        const statusText = {
          idle: t('status.idle'),
          offering: t('status.offering'),
          waiting: t('status.waiting'),
          uploading: t('status.uploading'),
          done: t('status.done'),
          failed: t('status.failed', { message: errorMessage({ code: sendStatus.code, message: sendStatus.error ?? '' }, t) }),
        }[sendStatus.status] ?? sendStatus.status
        const report = sendStatus.report ?? state?.lastReport?.report ?? null

        return h('div', { style: { display: 'grid', gap: 12 } },
          state === null ? h('div', { style: muted }, s.error ?? '…') : null,
          state !== null && !state.me.listening ? h('div', { role: 'alert', style: { ...muted, fontSize: 12 } }, t('not-listening')) : null,
          h('section', { style: panelStyle },
            h('h4', { style: { margin: '0 0 6px', fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, t('devices')),
            devices.length === 0 ? h('div', { style: { ...muted, fontSize: 12, padding: '4px 8px' } }, t('devices.searching')) : null,
            devices.length === 0 || devices.length > 1 ? h('div', { style: { ...muted, fontSize: 11, padding: '0 8px 6px', lineHeight: '16px' } }, t('devices.none')) : null,
            h('div', { style: scrollStyle },
              ...devices.map((device) => h(Row, {
                key: device.id, kind: 'radio', checked: s.selectedDevice === device.id, title: device.name,
                meta: device.platform || `${device.address}:${device.port}`,
                onChange: () => publish({ selectedDevice: device.id }),
              }))),
            manualOpen ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' } },
              h('input', { style: { ...inputStyle, flex: '2 1 140px' }, placeholder: t('devices.manual.address'), value: address, onInput: (e) => setAddress(e.target.value) }),
              h('input', { style: { ...inputStyle, flex: '0 1 80px' }, placeholder: t('devices.manual.port'), value: port, onInput: (e) => setPort(e.target.value.replace(/\D/g, '')) }),
              h('button', { type: 'button', style: buttonStyle, disabled: s.busy, onClick: addManual }, t('devices.manual.add')),
              h('span', { style: { ...muted, fontSize: 11, flexBasis: '100%' } }, t('devices.manual.hint')))
              : h('button', { type: 'button', style: { ...buttonStyle, border: 0, background: 'transparent', padding: '4px 8px', color: 'var(--dsw-alias-label-secondary)', textDecoration: 'underline' }, onClick: () => setManualOpen(true) }, t('devices.manual'))),
          h('section', { style: panelStyle },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 } },
              h('h4', { style: { margin: 0, fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-primary)', flex: 1 } }, t('workspaces')),
              h('button', { type: 'button', style: { ...buttonStyle, border: 0, background: 'transparent', padding: '2px 4px', color: 'var(--dsw-alias-label-secondary)' }, onClick: () => publish({ selected: new Set(sendable.map((w) => w.id)) }) }, t('workspaces.select-all')),
              h('button', { type: 'button', style: { ...buttonStyle, border: 0, background: 'transparent', padding: '2px 4px', color: 'var(--dsw-alias-label-secondary)' }, onClick: () => publish({ selected: new Set() }) }, t('workspaces.select-none'))),
            workspaces.length === 0 ? h('div', { style: { ...muted, fontSize: 12, padding: '4px 8px' } }, t('workspaces.empty')) : null,
            h('div', { style: scrollStyle },
              ...workspaces.map((ws) => h(Row, {
                key: ws.id, kind: 'checkbox', checked: s.selected.has(ws.id), disabled: !ws.hasSessions, title: ws.title,
                meta: ws.hasSessions ? t('workspaces.count', { n: ws.sessionCount, bytes: bytes(ws.bytes) }) : t('workspaces.no-sessions'),
                onChange: (checked) => publish((current) => {
                  const next = new Set(current.selected)
                  if (checked) next.add(ws.id); else next.delete(ws.id)
                  return { selected: next }
                }),
              })),
              h(Row, { kind: 'checkbox', checked: s.skills, disabled: skillCount === 0, title: t('option.skills', { n: skillCount }), meta: null, onChange: (v) => publish({ skills: v }) }),
              h(Row, { kind: 'checkbox', checked: s.attachments, title: t('option.attachments'), meta: null, onChange: (v) => publish({ attachments: v }) })),
          localError === null ? null : h('div', { role: 'alert', style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, t('error', { message: localError })),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('button', { type: 'button', style: primaryStyle, disabled: s.busy || !canSend || sendStatus.status === 'offering' || sendStatus.status === 'waiting' || sendStatus.status === 'uploading', onClick: send },
              t('send', { device: selectedDevice?.name ?? '…' })),
            h('button', { type: 'button', style: buttonStyle, disabled: s.busy || s.selected.size === 0, onClick: exportZip }, t('export')),
            h('span', { style: { ...muted, fontSize: 12, flex: '1 1 160px', textAlign: 'right' } }, statusText)),
          report !== null && sendStatus.status === 'done' ? h(ReportView, { report, t }) : null))
      }

      /**
       * The receive tab: an incoming offer, or a ZIP import preview.
       * @param s - Store snapshot.
       */
      function ReceivePanel({ s }) {
        const state = s.state
        const pending = state?.pending ?? null
        const [localError, setLocalError] = useState(null)
        const [report, setReport] = useState(null)
        const fileInput = useRef(null)

        /**
         * Run one action with the shared busy flag and error line.
         * @param work - Async function.
         */
        async function run(work) {
          setLocalError(null)
          publish({ busy: true })
          try {
            await work()
          } catch (error) {
            setLocalError(String(error?.message ?? error))
          } finally {
            publish({ busy: false })
          }
        }

        /**
         * Mapping rows as the Host takes them.
         * @param offerId - Offer key in the store.
         */
        const mappingsFor = (offerId) => {
          const rows = s.mappings[offerId] ?? {}
          const out = {}
          for (const [dirKey, row] of Object.entries(rows)) out[dirKey] = row.skip || !row.path.trim() ? null : row.path.trim()
          return out
        }

        /**
         * Update one mapping row.
         * @param offerId - Offer key in the store.
         * @param dirKey - Workspace key.
         * @param patch - `{ path?, skip? }`.
         */
        const setMapping = (offerId, dirKey, patch) => publish((current) => ({
          mappings: { ...current.mappings, [offerId]: { ...(current.mappings[offerId] ?? {}), [dirKey]: { ...(current.mappings[offerId]?.[dirKey] ?? { path: '', skip: false }), ...patch } } },
        }))

        /**
         * Read a chosen ZIP and ask the Host for a preview.
         * @param file - The selected file.
         */
        const previewZip = async (file) => {
          if (!file) return
          await run(async () => {
            const preview = await apiUpload('import', await file.arrayBuffer(), 'application/zip')
            publish({ localOffer: preview, mappings: { ...s.mappings, [preview.offerId]: initialMappings(preview.workspaces) } })
            setReport(null)
          })
        }

        /**
         * Accept a LAN offer with the current mappings.
         */
        const accept = () => run(async () => { await api('accept', { offerId: pending.offerId, mappings: mappingsFor(pending.offerId) }) })

        /**
         * Decline a LAN offer.
         */
        const decline = () => run(async () => { await api('decline', { offerId: pending.offerId }); publish({ localOffer: null }) })

        /**
         * Import the previewed ZIP with the current mappings.
         */
        const applyImport = () => run(async () => {
          const result = await api('import-apply', { offerId: s.localOffer.offerId, mappings: mappingsFor(s.localOffer.offerId) })
          setReport(result.report)
          publish({ localOffer: null })
        })

        const progressText = {
          pending: null,
          accepted: t('status.accepted'),
          importing: t('status.importing', { progress: pending?.progress ?? '' }),
          done: null,
          failed: t('status.failed', { message: pending?.error ?? '' }),
          declined: null,
          expired: null,
        }[pending?.status ?? 'pending'] ?? null
        const live = pending !== null && ['pending', 'accepted', 'importing'].includes(pending.status)
        const local = s.localOffer
        /** Whether every non-skipped row of the visible form points at an existing folder. */
        const [ready, setReady] = useState(false)
        const last = state?.lastResult ?? null
        const lastFresh = last !== null && (last.finishedAt ?? 0) > Date.now() - 15 * 60 * 1000

        return h('div', { style: { display: 'grid', gap: 12 } },
          pending !== null && live ? h('section', { style: panelStyle },
            h(OfferForm, {
              title: t('offer.from', { name: pending.from }), offer: pending, rows: s.mappings[pending.offerId] ?? {},
              setMapping: (dirKey, patch) => setMapping(pending.offerId, dirKey, patch), onReady: setReady, t,
            }),
            progressText === null ? null : h('div', { style: { ...muted, fontSize: 12, marginTop: 8 } }, progressText),
            pending.status === 'pending' ? h('div', { style: { display: 'flex', gap: 8, marginTop: 10 } },
              h('button', { type: 'button', style: primaryStyle, disabled: s.busy || !ready, onClick: accept }, t('accept')),
              h('button', { type: 'button', style: buttonStyle, disabled: s.busy, onClick: decline }, t('decline'))) : null) : null,
          pending !== null && !live ? h(ReportView, { report: pending.report, error: pending.error, t }) : null,
          pending === null && local === null && lastFresh ? h('section', { style: panelStyle },
            h('div', { style: { fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-primary)', marginBottom: 6 } }, t('lastResult.title', { name: last.from })),
            h(ReportView, { report: last.report, error: last.error, t })) : null,
          pending === null && local === null ? h('section', { style: panelStyle },
            h('div', { style: { ...muted, fontSize: 12 } }, t('receive.none')),
            h('div', { style: { ...muted, fontSize: 12, marginTop: 6 } }, t('receive.import-hint')),
            h('div', { style: { marginTop: 8 } },
              h('input', { ref: fileInput, type: 'file', accept: '.zip,application/zip', style: { display: 'none' }, onChange: (e) => { previewZip(e.target.files?.[0]); e.target.value = '' } }),
              h('button', { type: 'button', style: buttonStyle, disabled: s.busy, onClick: () => fileInput.current?.click() }, t('import')))) : null,
          local !== null ? h('section', { style: panelStyle },
            h(OfferForm, {
              title: t('offer.title', { name: local.manifest.source?.hostname ?? '' }), offer: local, rows: s.mappings[local.offerId] ?? {},
              setMapping: (dirKey, patch) => setMapping(local.offerId, dirKey, patch), onReady: setReady, t,
            }),
            h('div', { style: { display: 'flex', gap: 8, marginTop: 10 } },
              h('button', { type: 'button', style: primaryStyle, disabled: s.busy || !ready, onClick: applyImport }, t('apply')),
              h('button', { type: 'button', style: buttonStyle, disabled: s.busy, onClick: () => publish({ localOffer: null }) }, t('cancel')))) : null,
          report !== null ? h(ReportView, { report, t }) : null,
          localError === null ? null : h('div', { role: 'alert', style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, errorMessage(localError, t)))
      }

      /**
       * Live check of one path against the Host's filesystem.
       * @param props - `{ path, skip, onStatus, t }`; `onStatus(ok)` reports the result.
       */
      function PathCheck({ path, skip, onStatus, t }) {
        const [check, setCheck] = useState(null)
        const [creating, setCreating] = useState(false)
        /**
         * Create the missing folder on the user's explicit click, then re-check.
         */
        async function createFolder() {
          setCreating(true)
          try {
            const result = await api('mkdir-path', { path: normalized })
            setCheck(result)
            onStatus(result.ok === true)
          } catch (error) {
            setCheck({ ok: false, reason: 'refused', message: String(error?.message ?? error) })
            onStatus(false)
          } finally {
            setCreating(false)
          }
        }
        const normalized = normalizePath(path)
        useEffect(() => {
          if (skip) { setCheck(null); onStatus(true); return undefined }
          if (normalized === '') { setCheck(null); onStatus(false); return undefined }
          let cancelled = false
          setCheck({ status: 'checking' })
          const timer = setTimeout(async () => {
            try {
              const result = await api('check-path', { path: normalized })
              if (!cancelled) { setCheck(result); onStatus(result.ok === true) }
            } catch (error) {
              if (!cancelled) { setCheck({ ok: false, reason: 'missing', error: String(error?.message ?? error) }); onStatus(false) }
            }
          }, 300)
          return () => { cancelled = true; clearTimeout(timer) }
        }, [normalized, skip])
        if (skip || normalized === '') return null
        const color = check === null || check.status === 'checking' ? 'var(--dsw-alias-label-secondary)'
          : check.ok ? 'var(--dsw-alias-state-success-primary, #2e9e5b)' : 'var(--dsw-alias-state-error-primary)'
        const text = check === null ? t('check.checking')
          : check.status === 'checking' ? t('check.checking')
            : check.ok ? fmt(t('check.ok.realpath'), { path: check.realpath && check.realpath !== normalized ? check.realpath : normalized })
              : check.reason === 'refused' ? fmt(t('check.refused'), { message: check.message ?? '' })
                : fmt(t(`check.${check.reason ?? 'missing'}`))
        const canCreate = check !== null && check.status !== 'checking' && check.ok === false && check.reason === 'missing'
        return h('div', { style: { fontSize: 11, marginTop: 3, color, display: 'flex', alignItems: 'center', gap: 8, overflow: 'hidden' } },
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: text }, text),
          canCreate ? h('button', {
            type: 'button', disabled: creating, onClick: createFolder,
            style: { ...buttonStyle, fontSize: 11, lineHeight: '16px', padding: '1px 8px', flex: 'none' },
          }, creating ? t('check.creating') : t('check.create')) : null)
      }

      /**
       * Offer summary and one path row per workspace; reports whether the form
       * is ready to submit.
       * @param props - `{ title, offer, rows, setMapping, onReady, t }`.
       */
      function OfferForm({ title, offer, rows, setMapping, onReady, t }) {
        const manifest = offer.manifest
        const workspaces = offer.workspaces ?? []
        const total = workspaces.reduce((n, ws) => n + (ws.bytes ?? 0), 0)
        const [statuses, setStatuses] = useState({})
        const active = workspaces.filter((ws) => !(rows[ws.dirKey] ?? { skip: false }).skip)
        const ready = active.length > 0 && active.every((ws) => statuses[ws.dirKey] === true)
        useEffect(() => { onReady(ready) }, [ready])
        const summary = [
          t('offer.workspaces', { n: workspaces.length }),
          manifest.skills ? t('offer.skills', { n: manifest.skills }) : null,
          manifest.attachments ? t('offer.attachments', { n: manifest.attachments }) : null,
          total ? t('offer.bytes', { bytes: bytes(total) }) : null,
        ].filter(Boolean).join(' · ')
        const anyInvalid = Object.values(statuses).some((v) => v === false)
        return h('div', null,
          h('div', { style: { fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, title),
          h('div', { style: { ...muted, fontSize: 12, marginTop: 2 } }, summary),
          h('div', { style: { marginTop: 10, fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, t('mapping.title')),
          h('div', { style: { ...muted, fontSize: 11, marginTop: 2, lineHeight: '16px' } }, t('mapping.hint')),
          anyInvalid ? h('div', { style: { ...muted, fontSize: 11, marginTop: 4, lineHeight: '16px' } }, t('check.fix-hint')) : null,
          h('div', { style: { ...scrollStyle, marginTop: 6 } },
            ...workspaces.map((ws) => {
              const row = rows[ws.dirKey] ?? { path: '', skip: false }
              return h('div', { key: ws.dirKey, style: { padding: '6px 4px', borderBottom: '1px solid var(--dsw-alias-border-l1)' } },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                  h('span', { style: { fontWeight: 600, color: 'var(--dsw-alias-label-primary)', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: ws.sourcePath ?? '' }, ws.title),
                  h('span', { style: { ...muted, fontSize: 11 } }, t('mapping.sessions', { n: ws.sessionCount ?? 0 })),
                  h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 4, ...muted, fontSize: 11 } },
                    h('input', { type: 'checkbox', checked: row.skip, onChange: (e) => setMapping(ws.dirKey, { skip: e.target.checked }) }), t('mapping.skip'))),
                h('div', { style: { display: 'flex', gap: 6, marginTop: 4, alignItems: 'center' } },
                  h('input', {
                    style: inputStyle, disabled: row.skip, value: row.path, placeholder: t('mapping.placeholder'), spellCheck: false,
                    onInput: (e) => setMapping(ws.dirKey, { path: e.target.value }),
                    onBlur: (e) => { const fixed = normalizePath(e.target.value); if (fixed !== e.target.value) setMapping(ws.dirKey, { path: fixed }) },
                  })),
                h(PathCheck, { key: `${ws.dirKey}:check`, path: row.path, skip: row.skip, onStatus: (ok) => setStatuses((prev) => (prev[ws.dirKey] === ok ? prev : { ...prev, [ws.dirKey]: ok })), t }),
                h('div', { style: { ...muted, fontSize: 10, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, t('mapping.source', { path: ws.sourcePath ?? '?' })))
            })))
      }

      /**
       * Import report.
       * @param props - `{ report, error?, t }`.
       */
      function ReportView({ report, error, t }) {
        if (error) return h('section', { style: panelStyle }, h('div', { role: 'alert', style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 } }, t('status.failed', { message: error })))
        if (!report) return null
        const wroteSomething = report.workspaces.some((w) => !w.skipped && w.sessions > 0) || report.skills.added > 0 || report.attachments.added > 0
        const unattached = report.workspaces.some((w) => !w.skipped && (w.sessions + w.existing) > 0 && w.attached === 0)
        return h('section', { style: panelStyle },
          h('div', { style: { fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-primary)', marginBottom: 6 } }, t('report.title')),
          ...report.workspaces.map((w, i) => h('div', { key: i, style: { fontSize: 12, color: 'var(--dsw-alias-label-primary)', padding: '2px 0' } },
            w.skipped
              ? t('report.ws.skipped', { title: w.title })
              : fmt(t('report.ws', { title: w.title, written: w.sessions, existing: '' }), {}) + (w.existing ? t('report.existing', { n: w.existing }) : '')
                + (w.attached > 0 ? t('report.attached', { n: w.attached }) : ''))),
          h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-primary)', padding: '2px 0' } }, t('report.skills', { added: report.skills.added, skipped: report.skills.skipped })),
          h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-primary)', padding: '2px 0' } }, t('report.attachments', { added: report.attachments.added, skipped: report.attachments.skipped })),
          !wroteSomething ? h('div', { style: { ...muted, fontSize: 12, padding: '4px 0' } }, t('report.empty')) : null,
          unattached ? h('div', { style: { ...muted, fontSize: 11, marginTop: 6 } }, t('report.restart')) : null,
          report.warnings.length > 0 ? h('div', { style: { marginTop: 6 } },
            h('div', { style: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, t('report.warnings')),
            ...report.warnings.map((w, i) => h('div', { key: i, style: { ...muted, fontSize: 11, padding: '1px 0' } }, w))) : null)
      }

      /**
       * The floating dialog; renders nothing while closed.
       */
      function Dialog() {
        const s = useStore()
        useEffect(() => {
          if (!s.open) return undefined
          const onKey = (event) => { if (event.key === 'Escape') publish({ open: false }) }
          window.addEventListener('keydown', onKey)
          return () => { window.removeEventListener('keydown', onKey) }
        }, [s.open])
        if (!s.open) return null
        const me = s.state?.me
        const width = Math.min(620, window.innerWidth - 32)
        return h('div', {
          style: { position: 'fixed', inset: 0, zIndex: 1, background: 'rgba(0,0,0,.25)' },
          onClick: () => publish({ open: false }),
        },
          h('div', {
            role: 'dialog', 'aria-label': t('title'), tabIndex: -1,
            onClick: (event) => event.stopPropagation(),
            style: {
              position: 'absolute', left: Math.max(16, (window.innerWidth - width) / 2), top: Math.max(16, window.innerHeight * 0.12), width, padding: 16, boxSizing: 'border-box',
              background: 'var(--dsw-alias-bg-overlay)', color: 'var(--dsw-alias-label-primary)',
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 12,
              boxShadow: '0 12px 32px rgba(0,0,0,.2)', fontSize: 12, lineHeight: '18px',
              animation: 'dsh-sync-in .12s ease-out', maxHeight: window.innerHeight - 64, overflowY: 'auto',
            },
          },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 } },
              h('span', { style: { fontSize: 15, fontWeight: 600 } }, t('title')),
              me ? h('span', { style: { ...muted, fontSize: 11, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, t('me', { name: me.name, platform: me.platform, port: me.port })) : null,
              h('button', { type: 'button', style: { ...buttonStyle, border: 0, background: 'transparent', padding: '0 2px', color: 'var(--dsw-alias-label-secondary)' }, 'aria-label': t('aria.close'), onClick: () => publish({ open: false }) }, '✕')),
            h('div', { role: 'tablist', style: { display: 'flex', gap: 4, marginBottom: 12, borderBottom: '1px solid var(--dsw-alias-border-l1)' } },
              ...[['send', 'tab.send'], ['receive', 'tab.receive']].map(([id, key]) => h('button', {
                key: id, type: 'button', role: 'tab', 'aria-selected': s.tab === id,
                onClick: () => publish({ tab: id }),
                style: {
                  ...buttonStyle, border: 0, background: 'transparent', borderRadius: '6px 6px 0 0', padding: '6px 12px', cursor: 'pointer',
                  color: s.tab === id ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
                  fontWeight: s.tab === id ? 600 : 400, boxShadow: s.tab === id ? 'inset 0 -2px 0 var(--dsw-alias-brand-primary)' : undefined,
                },
              }, t(key)))),
            s.error !== null ? h('div', { role: 'alert', style: { marginBottom: 10, color: 'var(--dsw-alias-state-error-primary)' } }, t('error', { message: s.error })) : null,
            s.tab === 'send' ? h(SendPanel, { s }) : h(ReceivePanel, { s })))
      }

      return { FootEntry, Dialog }
    }

    return {
      inject: ['locale', 'slots'],
      /**
       * Register the dictionary, the sidebar-foot pill, and the overlay dialog.
       * @param ctx - plugin-owned Client context.
       */
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en, ja: en, es: en, fr: en, de: en, ru: en, pt: en }), 'dsh-sync: locale')
        const t = ctx.locale.bind(NS)
        const { FootEntry, Dialog } = createEntries((key, values) => fmt(t(key), values))
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: FOOTER_ID, order: 11, label: () => t('pill'),
        }, FootEntry))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: OVERLAY_ID, order: 51, label: () => t('title'),
        }, Dialog))
      },
    }
  },
})
