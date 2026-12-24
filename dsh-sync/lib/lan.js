/**
 * Local-network transport for @local/dsh-sync.
 *
 * Discovery: every device broadcasts a small JSON announcement over UDP every
 * two seconds and remembers the announcements it receives, so both sides see
 * each other even when only one can broadcast. Transfers go over a plain HTTP
 * listener the receiver owns: the sender posts an offer (the manifest), the
 * receiving user accepts or declines it in their own UI, and only then may
 * the sender upload the package.
 */
import crypto from 'node:crypto'
import dgram from 'node:dgram'
import http from 'node:http'
import os from 'node:os'
import { FORMAT } from './core.js'

/** Wire protocol marker shared by announcements and HTTP. */
export const PROTO = 'dsh-sync/lan/1'
/** UDP port every listener binds for announcements. */
const DISCOVERY_PORT = 53318
/** Announcement cadence. */
const ANNOUNCE_MS = 2000
/** A device disappears from the list after this much silence. */
const EXPIRE_MS = 12000
/** Status poll cadence while waiting for the other user. */
const POLL_MS = 1000
/** How long an offer waits for a decision. */
const OFFER_TTL_MS = 5 * 60 * 1000
/** Largest package the receiver accepts. */
const MAX_UPLOAD = 4 * 1024 * 1024 * 1024

/**
 * Stable per-device id and a friendly name.
 * @returns `{ id, name, platform }`.
 */
export function deviceIdentity() {
  const seed = `${os.hostname()}\n${os.homedir()}\n${process.platform}`
  const id = crypto.createHash('sha1').update(seed).digest('hex').slice(0, 16)
  const platform = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[process.platform] ?? process.platform
  return { id, name: os.hostname(), platform }
}

/**
 * Read a request body fully, refusing anything above the limit.
 * @param request - Incoming message.
 * @param limit - Byte limit.
 * @returns The body.
 */
function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('request body too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

/**
 * Answer one request with JSON.
 * @param response - Server response.
 * @param status - HTTP status.
 * @param body - Serializable value.
 */
function json(response, status, body) {
  const data = Buffer.from(JSON.stringify(body))
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': data.length,
    'cache-control': 'no-store',
  })
  response.end(data)
}

/**
 * One HTTP request to another device.
 * @param device - `{ address, port }`.
 * @param method - HTTP method.
 * @param pathname - Path with query string.
 * @param body - Optional Buffer or JSON-serializable body.
 * @param extraHeaders - Additional request headers.
 * @returns `{ status, json, buffer }`.
 */
function request(device, method, pathname, body, extraHeaders = {}) {
  const isBuffer = Buffer.isBuffer(body)
  const payload = body === undefined ? undefined : isBuffer ? body : Buffer.from(JSON.stringify(body))
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: device.address,
      port: device.port,
      method,
      path: pathname,
      headers: {
        'content-type': isBuffer ? 'application/zip' : 'application/json',
        'x-dsh-sync': PROTO,
        ...extraHeaders,
        ...(payload ? { 'content-length': payload.length } : {}),
      },
      timeout: 60_000,
    }, (res) => {
      readBody(res, MAX_UPLOAD).then((buffer) => {
        let parsed = null
        try {
          parsed = JSON.parse(buffer.toString('utf8'))
        } catch {
          parsed = null
        }
        resolve({ status: res.statusCode ?? 0, json: parsed, buffer })
      }, reject)
    })
    req.on('timeout', () => req.destroy(new Error('timed out')))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

/**
 * An error carrying a stable code the Client can translate.
 * @param code - Stable reason code.
 * @param message - Fallback text.
 * @returns The error.
 */
function failure(code, message) {
  return Object.assign(new Error(message), { code })
}

/**
 * Start discovery, the receiver listener, and return the sender API.
 * @param options - `{ info: object, importPackage: async (pkg, mappings, onProgress) => report, onError: (error) => void }`.
 * @returns `{ id, port, devices, pending, lastResult, accept, decline, send, stop }`.
 */
export function startLan(options) {
  const identity = deviceIdentity()
  const devices = new Map()
  const errors = []
  let httpPort = 0
  let stopped = false
  let pending = null
  let pendingTimer = null
  /** The last finished offer (done or failed), kept for the UI until the next offer. */
  let lastResult = null
  const announce = { proto: PROTO, format: FORMAT, id: identity.id, name: identity.name, platform: identity.platform, port: 0 }

  // ---- Receiver -------------------------------------------------------------

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (req.method === 'GET' && url.pathname === '/info') {
        json(res, 200, { ...announce, port: httpPort, busy: pending !== null })
        return
      }
      if (req.method === 'POST' && url.pathname === '/offer') {
        // Only a live transfer blocks a new offer. A waiting, declined, expired
        // or failed offer is replaced: the sender may be retrying right away,
        // and a stuck slot must never keep the device busy.
        if (pending !== null && (pending.status === 'accepted' || pending.status === 'importing')) {
          json(res, 409, { error: 'busy', code: 'busy', message: 'a transfer is already in progress; try again in a moment' })
          return
        }
        clearTimeout(pendingTimer)
        const body = await readBody(req, 4 * 1024 * 1024)
        const manifest = JSON.parse(body.toString('utf8'))
        if (manifest?.format !== FORMAT) {
          json(res, 400, { error: 'format', message: `unsupported package format: ${manifest?.format ?? 'unknown'}` })
          return
        }
        const from = typeof req.headers['x-dsh-sync-name'] === 'string' ? req.headers['x-dsh-sync-name'] : 'unknown device'
        const offerId = crypto.randomBytes(16).toString('hex')
        pending = { offerId, from, manifest, status: 'pending', mappings: null, report: null, error: null, receivedAt: Date.now() }
        pendingTimer = setTimeout(() => {
          if (pending?.offerId === offerId && pending.status === 'pending') pending = null
        }, OFFER_TTL_MS)
        options.onOffer?.(view(pending))
        json(res, 200, { offerId })
        return
      }
      if (req.method === 'GET' && url.pathname === '/offer-status') {
        const offer = pending !== null && pending.offerId === url.searchParams.get('id') ? pending : null
        if (offer === null) {
          json(res, 404, { error: 'not-found', code: 'not-found' })
          return
        }
        json(res, 200, { status: offer.status, report: offer.report, error: offer.error })
        return
      }
      if (req.method === 'POST' && url.pathname === '/upload') {
        const offer = pending !== null && pending.offerId === url.searchParams.get('id') ? pending : null
        if (offer === null || offer.status !== 'accepted') {
          json(res, 409, { error: 'not-accepted', code: 'not-accepted', message: 'the offer was not accepted' })
          return
        }
        offer.status = 'importing'
        const body = await readBody(req, MAX_UPLOAD)
        try {
          offer.report = await options.importPackage(body, offer.mappings, (message) => { offer.progress = message })
          offer.status = 'done'
          json(res, 200, { status: 'done', report: offer.report })
        } catch (error) {
          offer.status = 'failed'
          offer.error = error?.message ?? String(error)
          json(res, 500, { status: 'failed', error: offer.error })
        } finally {
          // Release the slot at once; the result stays visible through lastResult.
          clearTimeout(pendingTimer)
          offer.finishedAt = Date.now()
          lastResult = view(offer)
          pending = null
        }
        return
      }
      json(res, 404, { error: 'not-found' })
    } catch (error) {
      options.onError?.(error)
      json(res, 500, { error: 'internal', message: error?.message ?? String(error) })
    }
  })

  server.listen(0, '0.0.0.0', () => {
    httpPort = server.address().port
    announce.port = httpPort
  })
  server.on('error', (error) => {
    errors.push(error?.message ?? String(error))
    options.onError?.(error)
  })

  // ---- Discovery ------------------------------------------------------------

  let udp = null
  try {
    udp = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    udp.on('error', (error) => {
      errors.push(error?.message ?? String(error))
      options.onError?.(error)
      try { udp.close() } catch { /* already closed */ }
      udp = null
    })
    udp.on('message', (raw, rinfo) => {
      let msg
      try {
        msg = JSON.parse(raw.toString('utf8'))
      } catch {
        return
      }
      if (msg?.proto !== PROTO || typeof msg.id !== 'string' || msg.id === identity.id) return
      if (typeof msg.port !== 'number' || msg.port <= 0) return
      const known = devices.get(msg.id)
      if (known === undefined || Date.now() - known.lastSeen > 5000) {
        // Answer new or long-silent peers unicast, so a device that cannot
        // broadcast still learns about us.
        sendAnnouncement(rinfo)
      }
      devices.set(msg.id, {
        id: msg.id,
        name: typeof msg.name === 'string' ? msg.name : msg.id,
        platform: typeof msg.platform === 'string' ? msg.platform : '',
        version: typeof msg.format === 'string' ? msg.format : '',
        address: rinfo.address,
        port: msg.port,
        lastSeen: Date.now(),
        manual: false,
      })
    })
    udp.bind(DISCOVERY_PORT, () => {
      try { udp.setBroadcast(true) } catch { /* broadcast unavailable; unicast answers still work */ }
    })
  } catch (error) {
    errors.push(error?.message ?? String(error))
    options.onError?.(error)
  }

  /**
   * Send our announcement to one peer, or broadcast when no peer is given.
   * A peer answer goes back to the port the peer spoke from, which is the
   * discovery port for real devices.
   * @param peer - `{ address, port }`, or null to broadcast.
   */
  function sendAnnouncement(peer) {
    if (udp === null || httpPort === 0) return
    const packet = Buffer.from(JSON.stringify(announce))
    try {
      if (peer) udp.send(packet, peer.port, peer.address)
      else udp.send(packet, DISCOVERY_PORT, '255.255.255.255')
    } catch { /* ignore send failures; the next tick retries */ }
  }

  const announceTimer = setInterval(() => {
    sendAnnouncement()
    const now = Date.now()
    for (const [id, device] of devices) if (!device.manual && now - device.lastSeen > EXPIRE_MS) devices.delete(id)
  }, ANNOUNCE_MS)

  // ---- Sender ---------------------------------------------------------------

  /**
   * Public view of the pending offer for the UI.
   * @param offer - Internal offer record.
   */
  function view(offer) {
    if (offer === null) return null
    return {
      offerId: offer.offerId,
      from: offer.from,
      manifest: offer.manifest,
      status: offer.status,
      progress: offer.progress ?? null,
      report: offer.report,
      error: offer.error,
      finishedAt: offer.finishedAt ?? null,
    }
  }

  return {
    identity,
    /** Current HTTP port; 0 until the listener is up. */
    get port() { return httpPort },
    /** Whether the listener hit an error (for example a busy port). */
    get errors() { return [...errors] },
    /** Devices seen in the last twelve seconds. */
    devices() { return [...devices.values()].sort((a, b) => a.name.localeCompare(b.name)) },
    pending() { return view(pending) },
    /** The last finished offer, or null. */
    lastResult() { return lastResult },

    /**
     * Add a device by address for networks where discovery is blocked. It
     * stays listed until removed and is refreshed with `/info` when possible.
     * @param address - Host name or IP.
     * @param port - HTTP port the other device shows.
     * @returns The device row.
     */
    async addDevice(address, port) {
      const id = `manual-${address}:${port}`
      const device = { id, name: address, platform: '', version: '', address, port, lastSeen: Date.now(), manual: true }
      devices.set(id, device)
      try {
        const info = await request(device, 'GET', '/info')
        if (info.status === 200 && info.json?.proto === PROTO && typeof info.json.name === 'string') {
          device.name = info.json.name
          device.platform = info.json.platform ?? ''
        }
      } catch { /* keep the manual row; sending will report the failure */ }
      return device
    },

    /**
     * Record the receiving user's decision.
     * @param offerId - Offer to answer.
     * @param mappings - `Record<dirKey, localPath | null>`.
     */
    accept(offerId, mappings) {
      if (pending === null || pending.offerId !== offerId || pending.status !== 'pending') throw new Error('offer is no longer pending')
      pending.mappings = mappings ?? {}
      pending.status = 'accepted'
    },

    /**
     * Decline an offer.
     * @param offerId - Offer to answer.
     */
    decline(offerId) {
      if (pending === null || pending.offerId !== offerId || pending.status !== 'pending') return
      clearTimeout(pendingTimer)
      pending = null
    },

    /**
     * Offer a package to a device and upload it once accepted.
     * @param device - A row from `devices()`.
     * @param zip - The package.
     * @param manifest - Its manifest.
     * @param hooks - `{ onStatus(status: string, detail?: object) }`.
     * @returns The receiver's report.
     */
    async send(device, zip, manifest, hooks = {}) {
      const onStatus = hooks.onStatus ?? (() => {})
      onStatus('offering')
      const offer = await request(device, 'POST', '/offer', manifest, { 'x-dsh-sync-name': identity.name })
      if (offer.status !== 200 || typeof offer.json?.offerId !== 'string') {
        throw failure(offer.json?.code ?? 'refused', offer.json?.message ?? `the device refused the offer (HTTP ${offer.status})`)
      }
      const { offerId } = offer.json
      const deadline = Date.now() + OFFER_TTL_MS
      while (true) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
        if (stopped) throw failure('stopped', 'sync stopped')
        const status = await request(device, 'GET', `/offer-status?id=${encodeURIComponent(offerId)}`)
        if (status.status === 404) throw failure('not-found', 'the device no longer knows this offer')
        if (status.status !== 200) continue
        const state = status.json?.status
        if (state === 'declined') throw failure('declined', 'declined on the receiving device')
        if (state === 'expired') throw failure('expired', 'no answer on the receiving device; try again')
        if (state === 'accepted') break
        if (state === 'pending') onStatus('waiting')
        if (Date.now() > deadline) throw failure('timeout', 'no answer on the receiving device; try again')
      }
      onStatus('uploading')
      const upload = await request(device, 'POST', `/upload?id=${encodeURIComponent(offerId)}`, zip)
      if (upload.status !== 200) throw failure(upload.json?.code ?? 'upload-failed', upload.json?.error ?? upload.json?.message ?? `upload failed (HTTP ${upload.status})`)
      onStatus('done', upload.json.report)
      return upload.json.report
    },

    /** Release every socket and timer. */
    stop() {
      stopped = true
      clearInterval(announceTimer)
      clearTimeout(pendingTimer)
      if (udp !== null) try { udp.close() } catch { /* already closed */ }
      server.close()
    },
  }
}
