// Render smoke test for client.js with a fake React. Effects run synchronously,
// `fetch` is mocked per route, and the dialog is driven the way a user would:
// the poller publishes a Host snapshot, tab buttons switch tabs, the file input
// starts a ZIP preview. Every element tree is walked so a typo in a
// createElement call fails here instead of in the page.
import fs from 'node:fs'
import vm from 'node:vm'

const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
let calls = 0
const cleanups = []
// Hook memory keyed by component name + hook index: components of one type
// render once per pass here, except the stateless Row.
let currentComponent = null
let currentKey = null
let hookIndex = 0
let forcePoll = false
const hookMemory = new Map()
const hookKey = () => `${currentComponent?.name ?? 'anon'}:${hookIndex++}:${currentKey ?? ''}`
const React = {
  Fragment: Symbol('Fragment'),
  createElement(type, props, ...children) {
    calls += 1
    if (calls > 200000) throw new Error('render runaway')
    return { type, props: props ?? {}, key: props?.key ?? null, children: children.filter((c) => c !== null && c !== false) }
  },
  useState(init) {
    const key = hookKey()
    if (!hookMemory.has(key)) hookMemory.set(key, typeof init === 'function' ? init() : init)
    return [hookMemory.get(key), (value) => { hookMemory.set(key, typeof value === 'function' ? value(hookMemory.get(key)) : value) }]
  },
  useEffect(fn, deps) {
    const key = hookKey()
    const last = hookMemory.get(key)
    const changed = !Array.isArray(deps) || last === undefined || deps.length !== last.length || deps.some((d, i) => !Object.is(d, last[i]))
    // Components stay mounted across renders, as in React; only the poller's
    // effect is re-run on demand so each render refreshes the Host snapshot.
    if (!changed && !(forcePoll && currentComponent?.name === 'FootEntry')) return
    hookMemory.set(key, deps ?? null)
    const c = fn()
    if (typeof c === 'function') cleanups.push({ owner: currentComponent?.name, fn: c })
  },
  useRef() { const key = hookKey(); if (!hookMemory.has(key)) hookMemory.set(key, { current: null }); return hookMemory.get(key) },
}
const registered = []
const ctx = {
  effect(fn) { fn(); return () => {} },
  locale: { register() { return () => {} }, bind() { return (key) => key } },
  slots: {
    inject(name, fn) { fn() },
    register(opts, component) { registered.push({ ...opts, component }) },
  },
}
/** Route mocks: `GET state` answers `nextState`; the rest record their body. */
const mocks = { nextState: null, calls: [], checked: [], made: [] }
async function routeFetch(url, init = {}) {
  mocks.calls.push({ url, method: init.method ?? 'GET', body: init.body === undefined ? undefined : typeof init.body === 'string' ? JSON.parse(init.body) : '[bytes]' })
  if (url.endsWith('/state')) return { ok: true, status: 200, text: async () => JSON.stringify(mocks.nextState), blob: async () => ({}) }
  if (url.endsWith('/check-path')) { const path = JSON.parse(init.body).path; mocks.checked.push(path); return { ok: true, status: 200, text: async () => JSON.stringify(path === '/missing' ? { target: path, ok: false, reason: 'missing' } : { target: path, ok: true, realpath: path }) } }
  if (url.endsWith('/mkdir-path')) { const path = JSON.parse(init.body).path; mocks.made.push(path); return { ok: true, status: 200, text: async () => JSON.stringify({ target: path, ok: true, realpath: path, created: true }) } }
  if (url.endsWith('/import')) return { ok: true, status: 200, text: async () => JSON.stringify({ offerId: 'local-1', manifest, workspaces: offerWs.map((w) => ({ ...w, suggested: 'C:\\suggested' })) }) }
  return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, started: true, device: { id: 'manual-1' }, report }), blob: async () => ({}) }
}
const sandbox = {
  window: { __ModuleLoader__: { load(module) { sandbox.module = module } }, innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {} },
  document: { createElement: () => ({ click() {}, remove() {}, set href(v) {}, set download(v) {} }), body: { appendChild() {} } },
  fetch: routeFetch,
  URL: { createObjectURL() { return '' }, revokeObjectURL() {} },
  console, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, Blob: class {}, Set, Object, Array, JSON, Math, Number, String, Date, Error, Promise, Symbol,
}
vm.createContext(sandbox)
vm.runInContext(source, sandbox)
const module = sandbox.module
const plugin = module.factory((name) => { if (name === 'react') return React; throw new Error('unexpected require ' + name) })
if (!plugin.inject.includes('slots')) throw new Error('inject list wrong')
plugin.apply(ctx)
const bySlot = Object.fromEntries(registered.map((r) => [r.name, r.component]))
console.log('registered slots:', Object.keys(bySlot).join(', '))

/**
 * Walk a tree, executing function components.
 * @param node - Element, array, or text.
 * @param t - Bound translator stub.
 * @returns Flat list of elements.
 */
function walk(node, t, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (Array.isArray(node)) { for (const n of node) walk(n, t, out); return out }
  if (typeof node !== 'object') { if (typeof node !== 'string' && typeof node !== 'number') throw new Error('bad child ' + String(node)); return out }
  if (typeof node.type === 'function') { const prev = currentComponent; const prevKey = currentKey; currentComponent = node.type; currentKey = node.key; hookIndex = 0; const rendered = node.type({ ...node.props, t }); currentComponent = prev; currentKey = prevKey; walk(rendered, t, out); return out }
  if (typeof node.type !== 'string' && typeof node.type !== 'symbol') throw new Error('unknown element type ' + String(node.type))
  out.push(node)
  for (const c of node.children) walk(c, t, out)
  return out
}
const tick = () => new Promise((r) => setTimeout(r, 20))

const WIN = 'WIN-PC'
const device = { id: 'd1', name: WIN, platform: 'Windows', address: '10.0.0.9', port: 40000 }
const workspaces = [
  { id: 'w1', title: 'ChronoSub', path: '/Users/x/ChronoSub', dirKey: '--x--', sessionCount: 12, bytes: 3e6, hasSessions: true },
  { id: 'w2', title: 'empty', path: '/Users/x/empty', dirKey: '--y--', sessionCount: 0, bytes: 0, hasSessions: false },
]
const report = { workspaces: [{ title: 'ChronoSub', sourcePath: '/a', target: 'C:\\a', localKey: '--a--', skipped: false, sessions: 3, existing: 1, registered: true, attached: 4 }, { title: 'skipped', skipped: true, sessions: 0, existing: 0 }], skills: { added: 44, skipped: 1 }, attachments: { added: 18, skipped: 0 }, warnings: ['one note'] }
const offerWs = [{ dirKey: '--x--', sourcePath: '/Users/x/ChronoSub', title: 'ChronoSub', sessionCount: 12, bytes: 3e6, suggested: 'C:\\Users\\me\\ChronoSub' }, { dirKey: '--z--', sourcePath: '/Users/x/other', title: 'other', sessionCount: 2, bytes: 1e6, suggested: null }]
const manifest = { format: 'dsh-sync/1', source: { hostname: 'mac' }, workspaces: offerWs, skills: 162, attachments: 18 }
const me = { name: 'mac', platform: 'macOS', port: 40001, listening: true }
const idle = { status: 'idle', detail: null, error: null, report: null }
const stateOf = (extra) => ({ me, devices: [device], workspaces, skills: [{ root: 'agents', count: 44 }], pending: null, send: idle, lastReport: null, errors: [], ...extra })

/**
 * Render both entries, let the poller publish, and return the dialog's elements.
 * @param label - Test label.
 */
async function render(label) {
  calls = 0
  // Unmount the pill first so the poller restarts and reads a fresh snapshot.
  for (let i = cleanups.length - 1; i >= 0; i--) if (cleanups[i].owner == null || cleanups[i].owner === 'FootEntry') { cleanups.splice(i, 1)[0].fn() }
  forcePoll = true
  walk({ type: bySlot['sidebar.footer.action'], props: { wide: true }, key: 'pill-wide', children: [] }, (k) => k)
  walk({ type: bySlot['sidebar.footer.action'], props: { wide: false }, key: 'pill-rail', children: [] }, (k) => k)
  forcePoll = false
  await tick()
  walk({ type: bySlot['shell.overlay'], props: {}, key: 'overlay', children: [] }, (k) => k)
  await tick()
  const elements = walk({ type: bySlot['shell.overlay'], props: {}, key: 'overlay', children: [] }, (k) => k)
  console.log(`${label}: ${elements.length} elements, last fetch ${mocks.calls.at(-1)?.url}`)
  return elements
}
/** Extra passes without remounting, for state an effect sets during a pass. */
async function settle(label) { await render(label); await tick(); return walk(bySlot['shell.overlay']({}), (k) => k) }
const find = (elements, predicate) => elements.find(predicate)
const byText = (elements, text) => elements.find((e) => typeof e.type === 'string' && e.children.includes(text))

// 1. host unreachable (open the dialog once by clicking the pill, as a user would)
sandbox.fetch = async () => ({ ok: false, status: 500, text: async () => 'boom' })
const pill = walk({ type: bySlot['sidebar.footer.action'], props: { wide: true }, key: 'pill-wide', children: [] }, (k) => k).find((e) => e.type === 'button'); if (typeof pill.onClick !== 'function' && typeof pill.props.onClick !== 'function') throw new Error('pill has no onClick: ' + Object.keys(pill.props).join(',')); (pill.onClick ?? pill.props.onClick)()
let el = await render('host error')
if (!find(el, (e) => e.props.role === 'alert')) throw new Error('missing error alert')
sandbox.fetch = routeFetch

// 2. fresh state, nothing discovered, nothing listening
mocks.nextState = stateOf({ devices: [], workspaces: [], skills: [], me: { ...me, listening: false } })
el = await render('empty')
if (!byText(el, 'devices.searching') || !byText(el, 'workspaces.empty') || !byText(el, 'not-listening')) throw new Error('empty state text missing')
if (find(el, (e) => e.type === 'button' && e.children[0] === 'send')?.props.disabled !== true) throw new Error('send must be disabled without a device')

// 3. device + workspaces, select-all then send
mocks.nextState = stateOf()
el = await render('populated')
// the empty snapshot dropped the selection, as it should when a device disappears; pick it again
const radio = el.find((e) => e.type === 'input' && e.props.type === 'radio')
if (radio.props.checked) throw new Error('radio should be unchecked after the device vanished')
radio.props.onChange({ target: { checked: true } })
await tick(); el = await render('device picked')
if (!el.find((e) => e.type === 'input' && e.props.type === 'radio').props.checked) throw new Error('radio should be checked')
byText(el, 'workspaces.select-all').props.onClick()
el = await render('after select-all')
const wsChecks = el.filter((e) => e.type === 'input' && e.props.type === 'checkbox')
const checked = wsChecks.filter((c) => c.props.checked); if (checked.length !== 3 || !wsChecks.find((c) => c.props.disabled)) throw new Error('select-all should check w1+skills+attachments and leave the empty workspace disabled: ' + checked.length)
byText(el, 'send').props.onClick()
await tick()
const sendCall = mocks.calls.filter((c) => c.url.endsWith('/send')).at(-1)
if (false) console.log('DEBUG calls:', JSON.stringify(mocks.calls.map(c=>c.method+' '+c.url.split('/').pop())), '| send button:', JSON.stringify(byText(el, 'send')?.props.disabled), '| device:', JSON.stringify(el.filter(e=>e.type==='input'&&e.props.type==='radio').map(e=>e.props.checked)))
if (!sendCall || sendCall.body.deviceId !== 'd1' || sendCall.body.workspaceIds.join() !== 'w1' || sendCall.body.skills !== true) throw new Error('send body wrong: ' + JSON.stringify(sendCall?.body))
// manual add
byText(el, 'devices.manual').props.onClick()
el = await render('manual form open')
const inputs = el.filter((e) => e.type === 'input')
inputs.find((i) => i.props.placeholder === 'devices.manual.address').props.onInput({ target: { value: '10.0.0.9' } })
inputs.find((i) => i.props.placeholder === 'devices.manual.port').props.onInput({ target: { value: '40000' } })
await tick(); el = await render('manual filled')
byText(el, 'devices.manual.add').props.onClick()
await tick()
const addCall = mocks.calls.filter((c) => c.url.endsWith('/add-device')).at(-1)
if (!addCall || addCall.body.address !== '10.0.0.9' || addCall.body.port !== 40000) throw new Error('add-device body wrong')

// 4. waiting / failed / done statuses on the send tab
for (const [status, expect] of [['waiting', 'status.waiting'], ['uploading', 'status.uploading'], ['failed', 'status.failed'], ['done', 'report.title']]) {
  mocks.nextState = stateOf({ send: { status, detail: {}, error: status === 'failed' ? 'a transfer is already in progress' : null, code: status === 'failed' ? 'busy' : null, report: status === 'done' ? report : null } })
  el = await render('send ' + status)
  if (!byText(el, expect)) throw new Error(`status ${status} text missing`)
}

// 5. receive tab idle, then an incoming offer auto-opens the dialog
mocks.nextState = stateOf()
el = await render('receive idle (send tab)')
const tabButton = find(el, (e) => e.props.role === 'tab' && e.children.includes('tab.receive'))
tabButton.props.onClick()
el = await render('receive idle')
if (!byText(el, 'receive.none') || !byText(el, 'import')) throw new Error('receive idle text missing')
mocks.nextState = stateOf({ pending: { offerId: 'o1', from: 'MacBook', status: 'pending', manifest, workspaces: offerWs, report: null, error: null } })
el = await render('offer arrives')
if (!byText(el, 'offer.from') || !byText(el, 'mapping.title') || !byText(el, 'accept') || !byText(el, 'decline')) throw new Error('offer form missing')
const pathInputs = el.filter((e) => e.type === 'input' && e.props.placeholder === 'mapping.placeholder')
if (pathInputs[0].props.value !== 'C:\\Users\\me\\ChronoSub' || pathInputs[1].props.value !== '') throw new Error('suggestion prefill wrong: ' + JSON.stringify(pathInputs.map((i) => i.props.value)))
// An empty, unskipped row blocks Accept until the user decides: tick Skip on the second row
el = await settle('offer unchecked')
if (byText(el, 'accept').props.disabled !== true) throw new Error('accept must wait while a row has no path and is not skipped')
el.filter((e) => e.type === 'input' && e.props.type === 'checkbox').filter((c) => c.props.checked === false)[1].props.onChange({ target: { checked: true } })
// PathCheck debounces through setTimeout; the fake useEffect runs per render, so wait for the check round trip
await new Promise((r) => setTimeout(r, 400)); await tick()
el = await settle('offer checked')
if (byText(el, 'accept').props.disabled !== false) throw new Error('accept must be enabled once the suggested path checks out: ' + JSON.stringify(mocks.checked))
// a pasted path with quotes is cleaned up on blur
pathInputs[0].props.onBlur({ target: { value: '"D:\\code\\ChronoSub"' } })
await render('after blur (arm)'); await new Promise((r) => setTimeout(r, 400)); await tick(); el = await settle('after blur')
if (el.filter((e) => e.type === 'input' && e.props.placeholder === 'mapping.placeholder')[0].props.value !== 'D:\\code\\ChronoSub') throw new Error('quotes not stripped on blur')
await render('rechecked (arm)'); await new Promise((r) => setTimeout(r, 400)); await tick(); el = await settle('rechecked')
if (byText(el, 'accept').props.disabled !== false || !mocks.checked.includes('D:\\code\\ChronoSub')) throw new Error('accept must re-enable after the normalized path is checked: ' + JSON.stringify(mocks.checked))
// a missing folder offers an explicit Create button instead of creating silently
el.filter((e) => e.type === 'input' && e.props.placeholder === 'mapping.placeholder')[0].props.onInput({ target: { value: '/missing' } })
await render('missing path (arm)'); await new Promise((r) => setTimeout(r, 400)); await tick(); el = await settle('missing path')
if (!byText(el, 'check.missing') || byText(el, 'accept').props.disabled !== true) throw new Error('missing path must block accept and explain why')
const createButton = byText(el, 'check.create')
if (!createButton) throw new Error('create button missing')
createButton.props.onClick()
await new Promise((r) => setTimeout(r, 50)); await tick(); el = await settle('after create')
if (byText(el, 'accept').props.disabled !== false || !mocks.made.includes('/missing')) throw new Error('accept must enable after the explicit create')
byText(el, 'accept').props.onClick()
await tick()
const acceptCall = mocks.calls.filter((c) => c.url.endsWith('/accept')).at(-1)
if (!acceptCall || acceptCall.body.offerId !== 'o1' || acceptCall.body.mappings['--x--'] !== '/missing' || acceptCall.body.mappings['--z--'] !== null) throw new Error('accept mappings wrong: ' + JSON.stringify(acceptCall?.body))

// 6. offer progress, failure, and report
for (const [status, expect] of [['accepted', 'status.accepted'], ['importing', 'status.importing'], ['failed', 'status.failed']]) {
  mocks.nextState = stateOf({ pending: { offerId: 'o2', from: 'MacBook', status, progress: 'ChronoSub: 12 sessions', manifest, workspaces: offerWs, report: null, error: 'boom' } })
  el = await render('offer ' + status)
  if (!byText(el, expect)) throw new Error(`offer ${status} text missing`)
}
mocks.nextState = stateOf({ pending: { offerId: 'o3', from: 'MacBook', status: 'done', manifest, workspaces: offerWs, report, error: null } })
el = await render('offer done')
if (!byText(el, 'report.title') || !byText(el, 'report.warnings') || !el.some((e) => e.children.some((c) => typeof c === 'string' && c.includes('report.attached')))) throw new Error('report view missing')
if (byText(el, 'report.restart')) throw new Error('restart note must not show when sessions were attached')
// sessions stored but not attached (no workspace registry) still get the restart hint
mocks.nextState = stateOf({ pending: { offerId: 'o4', from: 'MacBook', status: 'done', manifest, workspaces: offerWs, report: { ...report, workspaces: report.workspaces.map((w) => ({ ...w, attached: 0 })) }, error: null } })
el = await render('offer done unattached')
if (!byText(el, 'report.restart')) throw new Error('restart note must show when nothing was attached')

// 7. the finished offer stays visible as the last result after its slot is released
mocks.nextState = stateOf({ lastResult: { offerId: 'o3', from: 'MacBook', status: 'done', finishedAt: Date.now(), manifest, workspaces: offerWs, report, error: null } })
el = await render('last result')
if (!byText(el, 'lastResult.title') || !byText(el, 'report.title')) throw new Error('last result missing')
// 8. ZIP import preview then apply
mocks.nextState = stateOf()
el = await render('back to idle')
const fileInput = find(el, (e) => e.type === 'input' && e.props.type === 'file')
fileInput.props.onChange({ target: { files: [{ arrayBuffer: async () => new ArrayBuffer(8) }], value: '' } })
await tick(); el = await render('zip preview')
if (!byText(el, 'offer.title') || !byText(el, 'apply') || !byText(el, 'cancel')) throw new Error('zip preview form missing')
if (byText(el, 'apply').props.disabled !== true) throw new Error('apply must wait for a valid path')
find(el, (e) => e.type === 'input' && e.props.placeholder === 'mapping.placeholder').props.onInput({ target: { value: 'D:\\code\\ChronoSub' } })
await render('zip path (arm)'); await new Promise((r) => setTimeout(r, 400)); await tick(); el = await settle('zip path typed')
if (byText(el, 'apply').props.disabled !== false) throw new Error('apply must enable after the path checks out')
byText(el, 'apply').props.onClick()
await tick(); el = await render('zip applied')
const applyCall = mocks.calls.filter((c) => c.url.endsWith('/import-apply')).at(-1)
if (!applyCall || applyCall.body.mappings['--x--'] !== 'D:\\code\\ChronoSub') throw new Error('import-apply mappings wrong')
if (!byText(el, 'report.title')) throw new Error('import report missing')

cleanups.splice(0).forEach((c) => c.fn())
console.log('ALL CLIENT SMOKE TESTS PASSED')
