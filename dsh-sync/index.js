/**
 * Host half of @local/dsh-sync.
 *
 * One Fetch route table under `/api/dsh-sync/` serves the Client dialog:
 * it lists this device's workspaces and the devices discovered on the local
 * network, builds a package for a selection and sends it, surfaces an
 * incoming offer for the receiving user to answer, and imports a package once
 * accepted. Export and import of a ZIP file use the same builder and
 * importer, so the file is a fallback when the two devices cannot reach each
 * other.
 *
 * Sessions are only ever added: an import skips a session directory that
 * already exists and never touches the running workspace table except through
 * `workspaceRegistry.create`, which returns an existing project unchanged.
 */
import crypto from 'node:crypto'
import { buildPackage, describeTarget, ensureTarget, importPackage, listSkillRoots, listWorkspaces, parsePackage, suggestLocalPath } from './lib/core.js'
import { PROTO, deviceIdentity, startLan } from './lib/lan.js'

/** Row config defaults; every field can be overridden in the profile patch. */
const DEFAULTS = {
  /** Announce on the local network and accept offers. */
  listen: true,
  /** Override the device name other devices see; empty uses the hostname. */
  deviceName: '',
}

/** Route prefix shared by every entry below. */
const ROUTE = '/api/dsh-sync'

/**
 * JSON response helper.
 * @param value - Serializable body.
 * @param status - HTTP status.
 * @returns A Response.
 */
function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/**
 * Apply the plugin.
 * @param ctx - plugin-owned Host context.
 * @param config - Row config merged over the defaults.
 */
export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...config }
  const registry = ctx.get('workspaceRegistry') ?? null
  const connection = ctx.get('connection')
  const identity = deviceIdentity()
  if (cfg.deviceName) identity.name = cfg.deviceName

  const state = {
    send: { status: 'idle', detail: null, error: null, report: null },
    errors: [],
    lastReport: null,
  }
  /** Packages uploaded as ZIP files, waiting for the mapping form. */
  const localOffers = new Map()

  /**
   * Import a package body with the user's mappings.
   * @param body - ZIP bytes.
   * @param mappings - `Record<dirKey, localPath | null>`.
   * @param onProgress - Progress message sink.
   * @returns The import report.
   */
  async function runImport(body, mappings, onProgress) {
    const report = await importPackage(parsePackage(body), { mappings, registry, onProgress })
    state.lastReport = { at: Date.now(), report }
    return report
  }

  const lan = cfg.listen
    ? startLan({
      importPackage: runImport,
      onError: (error) => {
        const message = error?.message ?? String(error)
        if (!state.errors.includes(message)) state.errors.push(message)
      },
    })
    : null

  /**
   * Describe a manifest's workspaces with a local suggestion for each.
   * @param manifest - Package manifest.
   */
  function describeWorkspaces(manifest) {
    return (manifest.workspaces ?? []).map((ws) => ({ ...ws, suggested: suggestLocalPath(ws.sourcePath) }))
  }

  /**
   * Everything the dialog needs in one object.
   */
  function snapshot() {
    const pending = lan?.pending() ?? null
    return {
      me: { ...identity, port: lan?.port ?? 0, listening: lan !== null },
      proto: PROTO,
      devices: lan?.devices() ?? [],
      workspaces: listWorkspaces(),
      skills: listSkillRoots().map((root) => ({ root: root.root, count: root.skills.length })),
      pending: pending === null ? null : { ...pending, workspaces: describeWorkspaces(pending.manifest) },
      lastResult: describeResult(lan?.lastResult() ?? null),
      send: state.send,
      lastReport: state.lastReport,
      errors: state.errors.slice(-5),
    }
  }

  /**
   * Describe a finished offer for the UI.
   * @param result - `lastResult()` of the LAN module.
   */
  function describeResult(result) {
    return result === null ? null : { ...result, workspaces: describeWorkspaces(result.manifest) }
  }

  /**
   * Refuse mappings that point at nothing, before the offer is accepted, so
   * the receiving user sees the problem in their own form instead of after a
   * transfer.
   * @param mappings - `Record<dirKey, localPath | null>`.
   * @returns The normalized mappings.
   */
  function validateMappings(mappings) {
    const out = {}
    for (const [dirKey, raw] of Object.entries(mappings ?? {})) {
      if (raw === null || raw === undefined) {
        out[dirKey] = null
        continue
      }
      const checked = describeTarget(raw)
      if (!checked.ok) {
        const reason = { empty: 'the path is empty', 'not-absolute': 'the path is not absolute', missing: 'the directory does not exist', 'not-directory': 'the path is not a directory' }[checked.reason]
        throw new Error(`${reason}: ${checked.target}`)
      }
      out[dirKey] = checked.target
    }
    return out
  }

  /**
   * Parse a JSON request body.
   * @param request - Fetch request.
   * @returns The parsed object, or `{}`.
   */
  async function jsonBody(request) {
    const text = await request.text()
    if (!text) return {}
    try {
      return JSON.parse(text)
    } catch {
      throw new Error('request body is not JSON')
    }
  }

  /**
   * Select workspaces by id, rejecting unknown ids.
   * @param body - Request body.
   * @returns `{ workspaceIds, skills, attachments }`.
   */
  function selectionOf(body) {
    const known = new Set(listWorkspaces().map((ws) => ws.id))
    const workspaceIds = Array.isArray(body.workspaceIds) ? body.workspaceIds : []
    for (const id of workspaceIds) if (!known.has(id)) throw new Error(`unknown workspace: ${id}`)
    return { workspaceIds, skills: body.skills !== false, attachments: body.attachments !== false }
  }

  /**
   * Remember a local offer and forget stale ones.
   * @param zip - ZIP bytes.
   * @returns The offer id.
   */
  function parkLocalOffer(zip) {
    const offerId = `local-${crypto.randomBytes(8).toString('hex')}`
    localOffers.set(offerId, { zip, at: Date.now() })
    for (const [id, offer] of localOffers) if (Date.now() - offer.at > 30 * 60 * 1000) localOffers.delete(id)
    return offerId
  }

  /**
   * Route table.
   * @type {Record<string, { methods: string[], fetch: (request: Request) => Promise<Response> }>}
   */
  const routes = {
    state: {
      methods: ['GET'],
      fetch: async () => jsonResponse(snapshot()),
    },

    send: {
      methods: ['POST'],
      fetch: async (request) => {
        const body = await jsonBody(request)
        const device = lan?.devices().find((d) => d.id === body.deviceId)
        if (lan === null || device === undefined) throw new Error('device not found')
        if (state.send.status !== 'idle' && state.send.status !== 'done' && state.send.status !== 'failed') throw new Error('a sync is already running')
        const built = buildPackage(selectionOf(body))
        const detail = { bytes: built.zip.length, workspaces: built.manifest.workspaces.length, device: device.name }
        state.send = { status: 'offering', detail, error: null, report: null }
        lan.send(device, built.zip, built.manifest, {
          onStatus: (status, report) => {
            state.send = { status, detail, error: null, report: report ?? null }
          },
        }).then(
          () => { state.send = { ...state.send, status: 'done', report: state.send.report ?? state.lastReport?.report ?? null } },
          (error) => { state.send = { ...state.send, status: 'failed', error: error?.message ?? String(error), code: error?.code ?? 'network' } },
        )
        return jsonResponse({ started: true })
      },
    },

    accept: {
      methods: ['POST'],
      fetch: async (request) => {
        const body = await jsonBody(request)
        if (lan === null) throw new Error('not listening')
        lan.accept(body.offerId, validateMappings(body.mappings))
        return jsonResponse({ ok: true })
      },
    },

    decline: {
      methods: ['POST'],
      fetch: async (request) => {
        const body = await jsonBody(request)
        lan?.decline(body.offerId)
        localOffers.delete(body.offerId)
        return jsonResponse({ ok: true })
      },
    },

    'add-device': {
      methods: ['POST'],
      fetch: async (request) => {
        const body = await jsonBody(request)
        if (lan === null) throw new Error('not listening')
        if (typeof body.address !== 'string' || !body.address.trim()) throw new Error('enter the other device\'s address')
        const port = Number(body.port)
        if (!Number.isInteger(port) || port <= 0 || port > 0xffff) throw new Error('enter the port the other device shows')
        return jsonResponse({ device: await lan.addDevice(body.address.trim(), port) })
      },
    },

    'check-path': {
      methods: ['POST'],
      fetch: async (request) => {
        const body = await jsonBody(request)
        return jsonResponse(describeTarget(body.path ?? ''))
      },
    },

    'mkdir-path': {
      methods: ['POST'],
      fetch: async (request) => {
        const body = await jsonBody(request)
        return jsonResponse(ensureTarget(body.path ?? ''))
      },
    },

    export: {
      methods: ['POST'],
      fetch: async (request) => {
        const built = buildPackage(selectionOf(await jsonBody(request)))
        return new Response(built.zip, {
          status: 200,
          headers: {
            'content-type': 'application/zip',
            'content-disposition': `attachment; filename="dsh-sync-${new Date().toISOString().slice(0, 10)}.zip"`,
            'cache-control': 'no-store',
          },
        })
      },
    },

    import: {
      methods: ['POST'],
      fetch: async (request) => {
        const zip = Buffer.from(await request.arrayBuffer())
        const pkg = parsePackage(zip)
        return jsonResponse({ offerId: parkLocalOffer(zip), manifest: pkg.manifest, workspaces: describeWorkspaces(pkg.manifest) })
      },
    },

    'import-apply': {
      methods: ['POST'],
      fetch: async (request) => {
        const body = await jsonBody(request)
        const offer = localOffers.get(body.offerId)
        if (offer === undefined) throw new Error('import preview expired; choose the file again')
        localOffers.delete(body.offerId)
        return jsonResponse({ report: await runImport(offer.zip, body.mappings ?? {}, () => {}) })
      },
    },
  }

  // Preferred carrier: exact Fetch routes composed into Connection's `/api`
  // bridge, which admits the authenticated browser Peer before dispatch.
  if (connection !== undefined && connection.fetch !== undefined) {
    for (const [name, route] of Object.entries(routes)) {
      const dispose = connection.fetch.register({
        path: `${ROUTE}/${name}`,
        methods: route.methods,
        requestBody: 'buffered',
        fetch: async (request) => {
          try {
            return await route.fetch(request)
          } catch (error) {
            return jsonResponse({ error: error?.message ?? String(error) }, 400)
          }
        },
      })
      ctx.effect(() => () => { dispose.then((release) => release()) }, `dsh-sync: route ${name}`)
    }
  } else {
    state.errors.push('Connection service unavailable; the dialog cannot reach the Host')
  }

  ctx.effect(() => () => { lan?.stop() }, 'dsh-sync: lan')
}
