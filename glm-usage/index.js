/**
 * Host half of @local/glm-usage.
 *
 * One operation with three callers: `quota()` reads the GLM Coding Plan
 * usage from Zhipu's monitor endpoint and normalizes it. The `/glm-usage`
 * command, the `glm_quota` agent tool, and the `GET /api/glm-usage` route the
 * composer widget polls all return that one result.
 *
 * The plan key is resolved through the harness credential seam under the
 * same reference the `zai-coding-cn` provider route names (`apiKeyEnv`), so a
 * key saved in Settings or in the launch environment works without copying it
 * anywhere. The monitor query is a plain GET and does not consume plan quota.
 */
export const inject = ['commands', 'tools']

/** Row config defaults; every field can be overridden in the profile patch. */
const DEFAULTS = {
  /** Credential reference (environment-variable name) that holds the plan key. */
  apiKeyEnv: 'ZAI_CODING_CN_API_KEY',
  /** Zhipu API host; `https://api.z.ai` serves the overseas plan with the same path. */
  baseUrl: 'https://open.bigmodel.cn',
  /** `?type=` for credit-based plans (1 = personal, 2 = team); null omits it. */
  planType: null,
  /** `bigmodel-organization` header some credit-based plans require. */
  organization: '',
  /** `bigmodel-project` header some credit-based plans require. */
  project: '',
  /** How long one successful reading serves every caller. */
  cacheSeconds: 60,
  /** Upper bound for one upstream request. */
  timeoutMs: 15000,
}

/** Browser route the Client widget polls; also the Fetch route path under Connection's `/api` bridge. */
const ROUTE = '/api/glm-usage'

/** `unit` codes in `limits[]`: 3 = hour, 6 = week; TIME_LIMIT unit 5 = month. */
const UNIT_NAME = { 3: 'hour', 4: 'day', 5: 'month', 6: 'week' }

/**
 * Coerce an upstream number without inventing one.
 * @param value - Raw field.
 * @returns A finite number, or null.
 */
function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * Normalize either the current `limits[]` payload or the legacy
 * `fiveHourPercent`/`weeklyPercent`/`monthlyMCPUsage` payload into one view.
 * @param data - The `data` object of the monitor response.
 * @returns `{ level, windows, mcp }`; windows are sorted by reset time.
 */
export function normalize(data) {
  const view = { level: null, windows: [], mcp: null }
  if (data === null || typeof data !== 'object') return view
  view.level = typeof data.level === 'string' ? data.level : null
  if (Array.isArray(data.limits)) {
    for (const limit of data.limits) {
      if (limit === null || typeof limit !== 'object') continue
      const entry = {
        unit: UNIT_NAME[num(limit.unit)] ?? null,
        number: num(limit.number),
        percent: num(limit.percentage),
        used: num(limit.currentValue),
        total: num(limit.usage),
        remaining: num(limit.remaining),
        resetsAt: num(limit.nextResetTime),
        details: Array.isArray(limit.usageDetails) ? limit.usageDetails : [],
      }
      if (limit.type === 'TIME_LIMIT') view.mcp = entry
      else if (limit.type === 'TOKENS_LIMIT' || limit.type === 'CREDIT_LIMIT') view.windows.push(entry)
    }
  } else if (typeof data.fiveHourPercent === 'number' || typeof data.weeklyPercent === 'number') {
    view.windows.push({ unit: 'hour', number: 5, percent: num(data.fiveHourPercent), used: null, total: null,
      remaining: null, resetsAt: num(data.fiveHourResetTime) ?? num(data.nextResetTime), details: [] })
    view.windows.push({ unit: 'week', number: 1, percent: num(data.weeklyPercent), used: null, total: null,
      remaining: null, resetsAt: num(data.weeklyResetTime) ?? num(data.nextResetTime), details: [] })
    const mcp = data.monthlyMCPUsage
    if (mcp && typeof mcp === 'object') {
      view.mcp = { unit: 'month', number: 1, percent: num(mcp.percentage), used: num(mcp.currentValue),
        total: num(mcp.usage), remaining: num(mcp.remaining), resetsAt: num(mcp.nextResetTime), details: [] }
    }
  }
  view.windows.sort((a, b) => (a.resetsAt ?? Infinity) - (b.resetsAt ?? Infinity))
  return view
}

/**
 * Window name from its span, in the reader's language-neutral form.
 * @param window - One normalized window.
 * @returns For example `5h`, `week`, or `1 month`.
 */
export function windowName(window) {
  if (window.unit === 'hour' && window.number === 5) return '5h'
  if (window.unit === 'week' && window.number === 1) return 'week'
  if (window.unit === 'month' && window.number === 1) return 'month'
  return window.unit === null ? '?' : `${window.number ?? '?'} ${window.unit}${window.number === 1 ? '' : 's'}`
}

const pad = (n) => String(n).padStart(2, '0')

/**
 * Spell a local date-time without a year.
 * @param ms - Epoch milliseconds, or null.
 * @returns `MM-DD HH:mm`, or `?`.
 */
export function fmtTime(ms) {
  if (ms === null) return '?'
  const d = new Date(ms)
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * Duration between now and a deadline, in days and hours.
 * @param ms - Epoch milliseconds, or null.
 * @returns For example `3h52m`, `6d3h`, or `now`.
 */
export function fmtUntil(ms) {
  if (ms === null) return '?'
  let minutes = Math.round((ms - Date.now()) / 60000)
  if (minutes <= 0) return 'now'
  const days = Math.floor(minutes / 1440)
  minutes -= days * 1440
  const hours = Math.floor(minutes / 60)
  minutes -= hours * 60
  if (days > 0) return `${days}d${hours}h`
  if (hours > 0) return `${hours}h${pad(minutes)}m`
  return `${minutes}m`
}

/**
 * A ten-cell meter.
 * @param percent - Used percent, or null.
 * @returns Ten block characters, or `??????????`.
 */
function meter(percent) {
  if (percent === null) return '░'.repeat(10)
  const filled = Math.max(0, Math.min(10, Math.round(percent / 10)))
  return '█'.repeat(filled) + '░'.repeat(10 - filled)
}

/**
 * Plain-text report shared by the command and the tool.
 * @param result - A successful quota result.
 * @returns Multi-line report.
 */
export function formatReport(result) {
  const { view, fetchedAt } = result
  const lines = [`GLM Coding Plan 用量${view.level ? ` · 套餐 ${view.level}` : ''} · 更新于 ${fmtTime(fetchedAt)}`]
  if (view.windows.length === 0 && view.mcp === null) {
    lines.push('接口没有返回任何额度窗口。若你的是积分制套餐，请在插件配置里填写 planType（个人 1 / 团队 2）以及 organization、project。')
    return lines.join('\n')
  }
  for (const window of view.windows) {
    lines.push(`${windowName(window).padEnd(6)} ${meterLine(window)}`)
  }
  if (view.mcp !== null) {
    const calls = view.mcp.total !== null ? ` (${view.mcp.used ?? 0}/${view.mcp.total} 次工具调用)` : ''
    lines.push(`MCP月度 ${meterLine(view.mcp)}${calls}`)
  }
  return lines.join('\n')
}

/**
 * One meter line: ten cells, the percent, and the reset countdown.
 * @param entry - One normalized window or the MCP quota.
 * @returns For example `██████░░░░ 62% · 3h52m 后重置（02-23 03:11）`.
 */
function meterLine(entry) {
  const pct = entry.percent === null ? '?' : `${entry.percent}%`
  const reset = entry.resetsAt === null ? '' : ` · ${fmtUntil(entry.resetsAt)} 后重置（${fmtTime(entry.resetsAt)}）`
  return `${meter(entry.percent)} ${pct}${reset}`
}

/**
 * Register the command, the tool, and the web route over one shared reader.
 * @param ctx - plugin-owned Host context.
 * @param config - Row config merged over the defaults.
 */
export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...config }
  let cache = { at: 0, value: null }
  let inflight = null

  /**
   * Resolve the plan key through the credential seam, then the process env.
   * @returns The key, or null while unconfigured.
   */
  async function resolveKey() {
    const credentials = ctx.get('credentials')
    if (credentials !== undefined) {
      const resolved = await credentials.resolve(cfg.apiKeyEnv)
      if (resolved !== undefined && resolved.value) return resolved.value
    }
    return process.env[cfg.apiKeyEnv] || null
  }

  /**
   * Read the usage once per cache period for every caller.
   * @param options - `force` bypasses a fresh cache entry.
   * @returns `{ ok: true, view, fetchedAt }` or `{ ok: false, error, fetchedAt }`.
   */
  async function quota(options = {}) {
    const ttl = (Number(cfg.cacheSeconds) || DEFAULTS.cacheSeconds) * 1000
    if (!options.force && cache.value !== null && Date.now() - cache.at < ttl) return cache.value
    if (inflight !== null) return inflight
    inflight = (async () => {
      let result
      try {
        const key = await resolveKey()
        if (key === null) {
          result = failure('missing-key', `未配置智谱 API Key（${cfg.apiKeyEnv}）。请在设置的模型页面为 zai-coding-cn 填写 Key。`)
        } else {
          const url = new URL('/api/monitor/usage/quota/limit', cfg.baseUrl)
          if (cfg.planType !== null && cfg.planType !== '') url.searchParams.set('type', String(cfg.planType))
          const headers = { Authorization: key }
          if (cfg.organization) headers['bigmodel-organization'] = cfg.organization
          if (cfg.project) headers['bigmodel-project'] = cfg.project
          const response = await fetch(url, { headers, signal: AbortSignal.timeout(cfg.timeoutMs) })
          const text = await response.text()
          let body = null
          try { body = JSON.parse(text) } catch { body = null }
          if (response.status === 401 || response.status === 403) {
            result = failure('unauthorized', '智谱拒绝了这把 Key（401/403），请检查它是否为 Coding Plan 的 API Key。')
          } else if (!response.ok) {
            result = failure(`http-${response.status}`, `智谱用量接口返回 HTTP ${response.status}：${text.slice(0, 200)}`)
          } else if (body === null || body.success !== true && body.code !== 200) {
            result = failure('api', `智谱用量接口报错：${body?.msg ?? text.slice(0, 200)}`)
          } else {
            const view = normalize(body.data)
            if (view.windows.length === 0 && view.mcp === null) {
              result = failure('empty', '接口返回了空的额度数据。积分制套餐需要 planType（个人 1 / 团队 2）以及 organization、project 请求头，请在插件配置里填写。')
            } else {
              result = { ok: true, view, fetchedAt: Date.now() }
            }
          }
        }
      } catch (error) {
        result = failure('network', `无法连接智谱用量接口：${error?.message ?? String(error)}`)
      }
      cache = { at: Date.now(), value: result }
      return result
    })()
    try {
      return await inflight
    } finally {
      inflight = null
    }
  }

  ctx.effect(() => ctx.commands.register({
    name: 'glm-usage',
    description: 'Show GLM Coding Plan usage: the 5-hour and weekly windows and the monthly MCP quota',
    async handler() {
      const result = await quota({ force: true })
      return result.ok
        ? { kind: 'success', text: formatReport(result) }
        : { kind: 'error', text: result.error.message }
    },
  }), 'glm-usage: command')

  ctx.effect(() => ctx.tools.register({
    name: 'glm_quota',
    description: 'Show the current GLM Coding Plan (Zhipu) usage: used percent and reset time of the 5-hour and weekly token windows, and the monthly MCP tool quota. Use when the user asks how much Coding Plan quota is left or when it resets.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute() {
      const result = await quota()
      if (!result.ok) throw new Error(result.error.message)
      return formatReport(result)
    },
    isConcurrencySafe: () => true,
  }), 'glm-usage: tool')

  /** Serve the shared reading; `?refresh=1` bypasses the cache for a manual click. */
  async function resource(request) {
    const force = new URL(request.url).searchParams.get('refresh') === '1'
    const body = JSON.stringify(await quota({ force }))
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    })
  }

  // Preferred carrier: an exact Fetch route composed into Connection's `/api`
  // bridge, which admits the authenticated browser Peer before dispatch.
  const connection = ctx.get('connection')
  if (connection !== undefined && connection.fetch !== undefined) {
    ctx.effect(() => {
      const dispose = connection.fetch.register({ path: ROUTE, methods: ['GET', 'HEAD'], requestBody: 'buffered', fetch: resource })
      return () => { dispose.then((release) => release()) }
    }, 'glm-usage: fetch route')
    return
  }

  // Fallback for compositions without Connection: a named WebServer route.
  const webServer = ctx.get('webServer')
  if (webServer !== undefined) {
    ctx.effect(() => webServer.register({ kind: 'exact', path: ROUTE, auth: 'required', resource }), 'glm-usage: web route')
  }
}

/**
 * Build a failure result.
 * @param code - Stable reason code.
 * @param message - Human-readable reason.
 * @returns The failure envelope.
 */
function failure(code, message) {
  return { ok: false, error: { code, message }, fetchedAt: Date.now() }
}
