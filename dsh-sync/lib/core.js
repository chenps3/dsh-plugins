/**
 * Package building and importing for @local/dsh-sync.
 *
 * A package is a ZIP with this layout:
 *
 *   manifest.json                             source device and item counts
 *   workspaces/<dirKey>/record.json           the sender's workspace record
 *   workspaces/<dirKey>/sessions/<id>/<file>  session logs, re-encoded for the
 *                                             receiving device's storage
 *   skills/<root>/<name>/...                  global skill bundles
 *   attachments/<rel>                         content-addressed attachments
 *
 * `<dirKey>` is the sender's session directory name (`projectKey(cwd)`). It is
 * only a label inside the package: the receiver recomputes the key from the
 * local path it maps each workspace to and rewrites the session header's
 * `cwd`, because DeepSeek Harness groups a session under the project whose
 * directory the header records.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { readZip, writeZip } from './zip.js'

export const FORMAT = 'dsh-sync/1'

/** Session header version this plugin can rewrite. */
const HEADER_VERSION = 4

/**
 * The harness home that holds sessions, attachments and storages.
 * @returns Absolute directory.
 */
export function dshHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

/**
 * The shared agent-configuration home that holds `skills/`.
 * @returns Absolute directory.
 */
export function agentsHome() {
  return process.env.DSH_AGENTS_HOME || path.join(os.homedir(), '.agents')
}

/**
 * Session directory name for a project path, byte-identical to the
 * persistence backend's `projectKey`.
 * @param cwd - Project directory.
 * @returns A single filesystem-safe segment.
 */
export function projectKey(cwd) {
  if (typeof cwd !== 'string' || cwd.length === 0) throw new Error('cannot encode an empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0')
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/, '') || 'root').slice(0, 251)}--`
}

/**
 * Encode a session id as a single safe path segment, byte-identical to the
 * persistence backend's `encodeSegment`. A raw session id must never reach
 * the filesystem: the backend rejects a stored log whose directory does not
 * match the encoded header id.
 * @param id - Raw session id.
 * @returns A single filesystem-safe segment.
 */
export function encodeSegment(id) {
  if (typeof id !== 'string' || id.length === 0) throw new Error('cannot encode an empty session id')
  if (id === '.') return '~002E'
  if (id === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < id.length; i++) {
    const code = id.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
    else out += '~' + code.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}
/**
 * The main directory of a workspace record. Domain version 2 names it in
 * `path`; version 3 (DSH 0.4.0) moves it into the `environments` table the
 * record's `defaultEnvironmentId` points at, as the first `dir` resource.
 * @param row - A `tables.workspaces` record.
 * @param environments - The `tables.environments` table, when present.
 * @returns The directory, or an empty string.
 */
export function mainDirectoryOf(row, environments) {
  if (typeof row?.path === 'string') return row.path
  const environment = environments === null || environments === undefined ? undefined : environments[row?.defaultEnvironmentId]
  const resources = Array.isArray(environment?.resources) ? environment.resources : []
  const directory = resources.find((r) => r?.kind === 'dir' && typeof r.path === 'string')
    ?? resources.find((r) => typeof r?.path === 'string')
  return directory ? directory.path : ''
}

/**
 * Read the persisted workspace table without going through a writer.
 * @returns `{ id, path, title, sessionIds, archivedSessionIds }[]`.
 */
export function readWorkspaceTable() {
  const file = path.join(dshHome(), 'storages', 'workspace.json')
  if (!fs.existsSync(file)) return []
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  const table = parsed?.tables?.workspaces
  if (table === null || typeof table !== 'object') return []
  const environments = parsed?.tables?.environments
  const order = Array.isArray(parsed?.global?.workspaceIds) ? parsed.global.workspaceIds : []
  const rows = Object.entries(table).map(([id, row]) => ({
    id,
    path: mainDirectoryOf(row, environments),
    title: typeof row?.title === 'string' && row.title ? row.title : path.basename(mainDirectoryOf(row, environments)),
    sessionIds: Array.isArray(row?.sessionIds) ? row.sessionIds.filter((v) => typeof v === 'string') : [],
    archivedSessionIds: Array.isArray(row?.archivedSessionIds) ? row.archivedSessionIds.filter((v) => typeof v === 'string') : [],
    createdAt: row?.createdAt,
    updatedAt: row?.updatedAt,
  }))
  rows.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  return rows
}

/**
 * Session directories stored under one project key.
 * @param dirKey - A `projectKey` result.
 * @returns `{ id, files: string[], bytes }[]`, or null when the directory is absent.
 */
export function listSessionDirs(dirKey) {
  const root = path.join(dshHome(), 'sessions', dirKey)
  if (!isDir(root)) return null
  const out = []
  for (const id of fs.readdirSync(root)) {
    const dir = path.join(root, id)
    if (!isDir(dir)) continue
    const files = fs.readdirSync(dir).filter((f) => !f.endsWith('.lock') && !f.startsWith('.') && !f.endsWith('.bak'))
    if (files.length === 0) continue
    let bytes = 0
    for (const f of files) bytes += fs.statSync(path.join(dir, f)).size
    out.push({ id, files, bytes })
  }
  return out
}

/**
 * Session ids the user archived, read from the global workspace state.
 * @returns A set of session ids.
 */
export function readArchivedSessionIds() {
  const file = path.join(dshHome(), 'storages', 'workspace.json')
  if (!fs.existsSync(file)) return new Set()
  try {
    const archived = JSON.parse(fs.readFileSync(file, 'utf8'))?.global?.archivedSessionIds
    return new Set(Array.isArray(archived) ? archived.filter((v) => typeof v === 'string') : [])
  } catch {
    return new Set()
  }
}

/**
 * The physical session encoding this device's session root is committed to.
 * DSH configures a session root for exactly one encoding — `zstd` (its
 * default) or plain JSONL (`none`) — and treats an artifact with the other
 * suffix anywhere in the root as a hard listing error, which at its next
 * start takes the workspace registry (and the whole sidebar) down with it.
 * The encoding is detected from stored artifacts so an import lands in the
 * format the device actually reads; a root holding both encodings is already
 * unlistable, so importing into it is refused outright.
 * @param root - The sessions root directory.
 * @returns `'zstd'` or `'none'`.
 */
export function detectRootEncoding(root) {
  let zstd = 0
  let plain = 0
  const visit = (current, depth) => {
    if (depth > 5) return
    let entries
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || entry.name.includes('~deleting-')) continue
        visit(path.join(current, entry.name), depth + 1)
      } else if (/^session\.v\d+\.jsonl\.zstd$/.test(entry.name)) zstd += 1
      else if (/^session\.v\d+\.jsonl$/.test(entry.name)) plain += 1
    }
  }
  visit(root, 0)
  if (zstd > 0 && plain > 0) {
    throw new Error(`session root holds both physical encodings (${zstd} zstd, ${plain} plain artifacts); `
      + 'DSH cannot list such a root and an import would make it worse. '
      + 'Rename the plain session.vN.jsonl files to end in .bak, restart DSH, then sync again')
  }
  return plain > 0 ? 'none' : 'zstd'
}

/**
 * Workspaces the sender can choose from, in sidebar order.
 * @returns `{ id, path, title, dirKey, sessionCount, bytes, hasSessions }[]`.
 */
export function listWorkspaces() {
  return readWorkspaceTable().map((row) => {
    const dirKey = row.path ? projectKey(row.path) : null
    const sessions = dirKey === null ? null : listSessionDirs(dirKey)
    return {
      id: row.id,
      path: row.path,
      title: row.title,
      dirKey,
      sessionCount: sessions === null ? 0 : sessions.length,
      bytes: sessions === null ? 0 : sessions.reduce((n, s) => n + s.bytes, 0),
      hasSessions: sessions !== null && sessions.length > 0,
    }
  })
}

/**
 * Existing global skill roots and the bundles below each.
 * @returns `{ root, dir, skills: { name, dir }[] }[]`.
 */
export function listSkillRoots() {
  const candidates = [
    { root: 'agents', dir: path.join(agentsHome(), 'skills') },
    { root: 'dsh', dir: path.join(dshHome(), 'skills') },
  ]
  return candidates
    .filter((c) => isDir(c.dir))
    .map((c) => ({
      ...c,
      skills: fs.readdirSync(c.dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() || (e.isFile() && e.name.endsWith('.md')))
        .map((e) => ({ name: e.name.replace(/\.md$/, ''), dir: path.join(c.dir, e.name), file: e.isFile() }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }))
}

/**
 * Recursively collect files below a directory with their relative paths.
 * @param dir - Root directory.
 * @returns `{ rel, data }[]`.
 */
function readTree(dir) {
  const out = []
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.DS_Store' || entry.name === 'node_modules') continue
      const full = path.join(current, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(full, rel)
      else if (entry.isFile()) out.push({ rel, data: fs.readFileSync(full) })
    }
  }
  walk(dir, '')
  return out
}

/**
 * Skill entries for a selection.
 * @param include - Whether to include skills at all.
 * @returns `{ name, data, mtime? }[]` ZIP entries.
 */
function skillEntries(include) {
  if (!include) return []
  const entries = []
  for (const rootInfo of listSkillRoots()) {
    for (const skill of rootInfo.skills) {
      if (skill.file) {
        entries.push({ name: `skills/${rootInfo.root}/${skill.name}.md`, data: fs.readFileSync(skill.dir), deflate: true })
        continue
      }
      for (const file of readTree(skill.dir)) entries.push({ name: `skills/${rootInfo.root}/${skill.name}/${file.rel}`, data: file.data, deflate: true })
    }
  }
  return entries
}

/**
 * Attachment entries for a selection.
 * @param include - Whether to include attachments at all.
 * @returns ZIP entries under `attachments/`.
 */
function attachmentEntries(include) {
  if (!include) return []
  const dir = path.join(dshHome(), 'attachments')
  if (!isDir(dir)) return []
  return readTree(dir).map((file) => ({ name: `attachments/${file.rel}`, data: file.data }))
}

/**
 * Build a package for the given selection.
 * @param selection - `{ workspaceIds: string[], skills: boolean, attachments: boolean }`.
 * @returns `{ zip: Buffer, manifest, entries }`.
 */
export function buildPackage(selection) {
  const wanted = new Set(selection.workspaceIds ?? [])
  const workspaces = []
  const entries = []
  const now = Date.now()
  for (const ws of listWorkspaces()) {
    if (!wanted.has(ws.id)) continue
    if (!ws.hasSessions) continue
    const sessions = listSessionDirs(ws.dirKey)
    let bytes = 0
    for (const session of sessions) {
      for (const file of session.files) {
        const data = fs.readFileSync(path.join(dshHome(), 'sessions', ws.dirKey, session.id, file))
        bytes += data.length
        entries.push({ name: `workspaces/${ws.dirKey}/sessions/${session.id}/${file}`, data })
      }
    }
    const row = readWorkspaceTable().find((r) => r.id === ws.id)
    const archived = readArchivedSessionIds()
    const record = {
      id: ws.id,
      path: ws.path,
      title: ws.title,
      createdAt: row?.createdAt ?? null,
      updatedAt: row?.updatedAt ?? null,
      sessionIds: sessions.map((s) => s.id),
      archivedSessionIds: sessions.map((s) => s.id).filter((id) => archived.has(id)),
    }
    entries.push({ name: `workspaces/${ws.dirKey}/record.json`, data: Buffer.from(JSON.stringify(record)), mtime: now })
    workspaces.push({ dirKey: ws.dirKey, sourcePath: ws.path, title: ws.title, sessionCount: sessions.length, bytes })
  }
  entries.push(...skillEntries(selection.skills !== false), ...attachmentEntries(selection.attachments !== false))
  const manifest = {
    format: FORMAT,
    createdAt: new Date(now).toISOString(),
    source: { platform: process.platform, hostname: os.hostname(), home: os.homedir() },
    workspaces,
    skills: entries.filter((e) => e.name.startsWith('skills/')).length,
    attachments: entries.filter((e) => e.name.startsWith('attachments/')).length,
  }
  entries.push({ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)), mtime: now })
  return { zip: writeZip(entries), manifest, entries }
}

/**
 * Parse a package ZIP into its parts.
 * @param buffer - The archive.
 * @returns `{ manifest, workspaces, skills, attachments }`.
 */
export function parsePackage(buffer) {
  const files = readZip(buffer)
  const manifestBytes = files.get('manifest.json')
  if (manifestBytes === undefined) throw new Error('not a sync package: manifest.json is missing')
  let manifest
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8'))
  } catch {
    throw new Error('not a sync package: manifest.json is not JSON')
  }
  if (manifest?.format !== FORMAT) throw new Error(`unsupported package format: ${manifest?.format ?? 'unknown'}`)
  const workspaces = new Map()
  const skills = []
  const attachments = []
  for (const [name, data] of files) {
    if (name.startsWith('workspaces/')) {
      const parts = name.split('/')
      if (parts.length < 3) continue
      const dirKey = parts[1]
      if (!workspaces.has(dirKey)) workspaces.set(dirKey, { dirKey, sourcePath: null, title: dirKey, record: null, sessions: new Map() })
      const ws = workspaces.get(dirKey)
      if (parts[2] === 'record.json' && parts.length === 3) {
        ws.record = JSON.parse(data.toString('utf8'))
        ws.sourcePath = ws.record.path
        ws.title = ws.record.title || dirKey
        continue
      }
      if (parts[2] === 'sessions' && parts.length >= 5) {
        const sessionId = parts[3]
        if (!ws.sessions.has(sessionId)) ws.sessions.set(sessionId, [])
        ws.sessions.get(sessionId).push({ file: parts.slice(4).join('/'), data })
      }
      continue
    }
    if (name.startsWith('skills/')) {
      const parts = name.split('/')
      if (parts.length < 3) continue
      skills.push({ root: parts[1], name: parts[2].replace(/\.md$/, ''), rel: parts.slice(3).join('/'), flat: parts.length === 3 && parts[2].endsWith('.md'), data })
      continue
    }
    if (name.startsWith('attachments/')) attachments.push({ rel: name.slice('attachments/'.length), data })
  }
  const declared = Array.isArray(manifest.workspaces) ? manifest.workspaces : []
  for (const item of declared) {
    if (typeof item?.dirKey === 'string' && !workspaces.has(item.dirKey)) continue
    const ws = workspaces.get(item?.dirKey)
    if (ws && !ws.sourcePath) {
      ws.sourcePath = item.sourcePath
      ws.title = item.title || ws.title
    }
  }
  return { manifest, workspaces: [...workspaces.values()], skills, attachments }
}

/** The 32-bit little-endian magic every Zstandard session frame starts with. */
const ZSTD_FRAME_MAGIC = 0xfd2fb528

/**
 * Locate complete Zstandard frames without decompressing them, mirroring the
 * persistence backend's structural scan: frame magic, header descriptor
 * (reserved bits refuse), window/dictionary/content-size fields, a block walk
 * to the last block for frames without a stored content size, and the
 * optional trailing checksum. An EOF inside a frame is reported as
 * `tornStart` instead of throwing, matching the backend's torn-tail reading.
 * @param buffer - Raw artifact bytes.
 * @returns `{ frames: { start, end }[], tornStart? }`.
 */
export function scanZstdFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) return { frames, tornStart: start }
    if (buffer.readUInt32LE(offset) !== ZSTD_FRAME_MAGIC) throw new Error(`zstd scan: invalid frame magic at byte ${start}`)
    offset += 4
    if (offset === buffer.length) return { frames, tornStart: start }
    const descriptor = buffer[offset++]
    if ((descriptor & 0x18) !== 0) throw new Error(`zstd scan: reserved frame-header bit at byte ${offset - 1}`)
    const sizeCode = (descriptor >> 6) & 0x3
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictCode = descriptor & 0x3
    const dictBytes = dictCode === 3 ? 4 : dictCode
    const sizeBytes = sizeCode === 0 ? (singleSegment ? 1 : 0) : 1 << sizeCode
    const headerBytes = (singleSegment ? 0 : 1) + dictBytes + sizeBytes
    if (buffer.length - offset < headerBytes) return { frames, tornStart: start }
    offset += headerBytes
    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 0x03
      const blockSize = blockHeader >>> 3
      if (blockType === 0x03) throw new Error(`zstd scan: reserved block type at byte ${offset - 3}`)
      const payloadBytes = blockType === 0x01 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start }
      offset += payloadBytes
      if (lastBlock) break
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start }
      offset += 4
    }
    frames.push({ start, end: offset })
  }
  return { frames }
}

/**
 * Decode a Zstandard artifact by decompressing each frame separately and
 * joining the plaintexts. Node's one-shot decompressor silently returns only
 * the first frame's content for multi-frame input — the exact defect that
 * once dropped every event line from rewritten sessions — so frames are
 * never decoded with a single call. A torn final frame contributes nothing,
 * matching the backend's committed-prefix repair.
 * @param buffer - Raw artifact bytes.
 * @returns The concatenated frame plaintexts.
 */
export function zstdDecodeAll(buffer) {
  const { frames } = scanZstdFrames(buffer)
  if (frames.length === 0) throw new Error('zstd decode: no frames')
  return Buffer.concat(frames.map(({ start, end }) => zlib.zstdDecompressSync(buffer.subarray(start, end))))
}

/**
 * One Zstandard frame exactly as the persistence writer produces it: the
 * content checksum enabled, so the frame passes the backend's decoder.
 * @param text - Frame plaintext.
 * @returns The compressed frame.
 */
export function zstdFrame(text) {
  return zlib.zstdCompressSync(Buffer.from(text, 'utf8'), { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } })
}

/**
 * Rewrite a session log for this device: the header's `cwd` becomes the local
 * project path and the physical encoding becomes the local root's encoding.
 *
 * DSH stores sessions either as plain JSONL (`session.vN.jsonl`) or as a
 * multi-frame Zstandard container (`session.vN.jsonl.zstd`), and a session
 * root is configured for exactly one encoding — an artifact in the other one
 * anywhere under the root makes the scanner throw on startup, which once took
 * every workspace and session off the receiving device's sidebar. Rewritten
 * logs therefore always carry the target encoding, laid out like the
 * harness's own writer: a first frame holding exactly the header line, then
 * one frame of event lines, each frame checksummed. Logs whose `cwd` already
 * matches and whose encoding already matches keep their original bytes.
 * @param data - Session log bytes: a Zstandard container or plain JSONL.
 * @param file - File name, used for the output name and diagnostics.
 * @param cwd - The new project directory.
 * @param targetEncoding - The local root's encoding, from
 *   {@link detectRootEncoding}; defaults to DSH's own default, `'zstd'`.
 * @returns `{ file, data, header, warnings }`; `file` is `null` when a
 *   foreign-encoding log could not be read and must not be copied.
 */
export function rewriteHeader(data, file, cwd, targetEncoding = 'zstd') {
  const warnings = []
  const sourceZstd = file.endsWith('.zstd')
  const encodingMatches = (sourceZstd ? 'zstd' : 'none') === targetEncoding
  let text
  try {
    text = (sourceZstd ? zstdDecodeAll(data) : data).toString('utf8')
  } catch {
    if (encodingMatches) {
      return { file, data, header: null, warnings: [`${file}: not a readable session log; copied unchanged`] }
    }
    return { file: null, data: null, header: null, warnings: [`${file}: unreadable log in a foreign physical encoding; skipped to protect this device's session storage`] }
  }
  const newline = text.indexOf('\n')
  const firstLine = newline < 0 ? text : text.slice(0, newline)
  let header
  try {
    header = JSON.parse(firstLine)
  } catch {
    if (encodingMatches) {
      return { file, data, header: null, warnings: [`${file}: first line is not a session header; copied unchanged`] }
    }
    return { file: null, data: null, header: null, warnings: [`${file}: first line is not JSON and the physical encoding does not match; skipped`] }
  }
  if (header?.type !== 'session') {
    if (encodingMatches) {
      return { file, data, header: null, warnings: [`${file}: unexpected header type; copied unchanged`] }
    }
    return { file: null, data: null, header: null, warnings: [`${file}: unexpected first line and a foreign physical encoding; skipped`] }
  }
  if (header.cwd === cwd && encodingMatches) return { file, data, header, warnings: [] }
  if (header.version !== HEADER_VERSION) {
    // Historical generations are the harness's migration domain: never
    // hand-edit their headers, and keep the original bytes whenever the
    // encoding already matches this device's storage.
    if (encodingMatches) {
      return { file, data, header, warnings: [`${file}: header version ${header.version}; copied unchanged`] }
    }
    warnings.push(`${file}: header version ${header.version}; re-encoded for this device's session storage with its cwd left as stored`)
  } else {
    header.cwd = cwd
  }
  const headerLine = JSON.stringify(header) + '\n'
  const body = newline < 0 ? '' : text.slice(newline + 1)
  if (targetEncoding === 'none') {
    return { file: sourceZstd ? file.slice(0, -'.zstd'.length) : file, data: Buffer.from(headerLine + body, 'utf8'), header, warnings }
  }
  const out = body.length === 0
    ? zstdFrame(headerLine)
    : Buffer.concat([zstdFrame(headerLine), zstdFrame(body)])
  return { file: sourceZstd ? file : `${file}.zstd`, data: out, header, warnings }
}

/**
 * Clean a path the user typed or pasted: trims, drops the quotes Windows
 * Explorer's "Copy as path" and many drag-and-drop targets add, and removes
 * a trailing separator while keeping drive roots such as `C:\`.
 * @param raw - The raw input.
 * @returns The normalized path.
 */
export function normalizeTarget(raw) {
  let target = String(raw ?? '').trim()
  if (target.length >= 2 && ((target.startsWith('"') && target.endsWith('"')) || (target.startsWith("'") && target.endsWith("'")))) {
    target = target.slice(1, -1).trim()
  }
  if (target.length > 3 && /[\\/]$/.test(target) && !/^[A-Za-z]:[\\/]$/.test(target)) target = target.replace(/[\\/]+$/, '')
  return target
}

/**
 * Check that a path can receive a workspace.
 * @param raw - The raw input.
 * @returns `{ target, ok, reason?, realpath? }`; `reason` is one of
 *   `empty`, `not-absolute`, `missing`, `not-directory`.
 */
export function describeTarget(raw) {
  const target = normalizeTarget(raw)
  if (target === '') return { target, ok: false, reason: 'empty' }
  if (!path.isAbsolute(target)) return { target, ok: false, reason: 'not-absolute' }
  let stat
  try {
    stat = fs.statSync(target)
  } catch {
    return { target, ok: false, reason: 'missing' }
  }
  if (!stat.isDirectory()) return { target, ok: false, reason: 'not-directory' }
  let realpath = target
  try {
    realpath = fs.realpathSync.native(target)
  } catch { /* keep the literal path */ }
  return { target, ok: true, realpath }
}

/**
 * Create a missing target folder when the user asks for it explicitly.
 * Filesystem roots, the user's home and parents of an existing file are
 * refused: a typo must not quietly scatter folders over the disk.
 * @param raw - The raw input.
 * @returns The same shape as {@link describeTarget}, with `created: true`
 *   when this call made the directory.
 */
export function ensureTarget(raw) {
  const checked = describeTarget(raw)
  if (checked.ok) return { ...checked, created: false }
  if (checked.reason !== 'missing') return checked
  const target = checked.target
  const rootLike = target === '/' || target === '\\' || /^[A-Za-z]:[\\/]?$/.test(target) || /^\\\\[^\\]*\\[^\\]*$/.test(target)
  const home = os.homedir()
  if (rootLike || target === home || target === home.replace(/\\/g, '/')) {
    return { target, ok: false, reason: 'refused', message: 'refusing to create a filesystem root or the home directory' }
  }
  try {
    fs.mkdirSync(target, { recursive: true })
  } catch (error) {
    return { target, ok: false, reason: 'refused', message: error?.message ?? String(error) }
  }
  return { ...describeTarget(target), created: true }
}

/**
 * Suggest a local path for an incoming workspace: a registered workspace
 * whose directory has the same final segment as the sender's.
 * @param sourcePath - The sender's project path.
 * @returns A local path, or null.
 */
export function suggestLocalPath(sourcePath) {
  if (!sourcePath) return null
  const base = sourcePath.split(/[\\/]/).pop()
  if (!base) return null
  const match = readWorkspaceTable().find((row) => row.path && path.basename(row.path) === base && isDir(row.path))
  return match ? match.path : null
}

/**
 * Import a parsed package.
 * @param pkg - Output of {@link parsePackage}.
 * @param options - `{ mappings: Record<dirKey, localPath|null>, registry?, onProgress?(message) }`.
 * @returns A report of what was written and skipped.
 */
export async function importPackage(pkg, options = {}) {
  const mappings = options.mappings ?? {}
  const registry = options.registry ?? null
  const onProgress = options.onProgress ?? (() => {})
  const report = { workspaces: [], skills: { added: 0, skipped: 0 }, attachments: { added: 0, skipped: 0 }, warnings: [] }
  const sessionsRoot = path.join(dshHome(), 'sessions')
  // Every stored log must match the root's one physical encoding, or the
  // device's DSH refuses to list the whole root at its next start.
  const rootEncoding = detectRootEncoding(sessionsRoot)
  for (const ws of pkg.workspaces) {
    const rawTarget = mappings[ws.dirKey]
    const target = rawTarget === null || rawTarget === undefined ? null : normalizeTarget(rawTarget)
    if (target === null || target === '') {
      report.workspaces.push({ title: ws.title, sourcePath: ws.sourcePath, target: null, skipped: true, sessions: 0, existing: 0, registered: false, attached: 0 })
      continue
    }
    const checked = describeTarget(target)
    if (!checked.ok) {
      throw new Error(checked.reason === 'not-absolute' ? `not an absolute path: ${target}`
        : checked.reason === 'not-directory' ? `not a directory: ${target}`
          : `directory does not exist: ${target}`)
    }
    const localKey = projectKey(target)
    const projectDir = path.join(sessionsRoot, localKey)
    fs.mkdirSync(projectDir, { recursive: true })
    let written = 0
    let existing = 0
    /** `{ id, header }` for every session in the package, written or already present. */
    const placed = []
    const onDisk = new Set()
    onProgress(`${ws.title}: ${ws.sessions.size} sessions`)
    for (const [sessionId, files] of ws.sessions) {
      const sessionDir = path.join(projectDir, encodeSegment(sessionId))
      if (isDir(sessionDir) && fs.readdirSync(sessionDir).some((f) => f.startsWith('session.v'))) {
        existing += 1
        onDisk.add(sessionId)
        continue
      }
      fs.mkdirSync(sessionDir, { recursive: true })
      let header = null
      let storedAny = false
      for (const file of files) {
        if (file.file.includes('..') || path.isAbsolute(file.file)) throw new Error(`unsafe entry name: ${file.file}`)
        const result = rewriteHeader(file.data, file.file, target, rootEncoding)
        report.warnings.push(...result.warnings)
        if (result.header !== null) header = result.header
        if (result.file === null) continue
        fs.writeFileSync(path.join(sessionDir, result.file), result.data)
        storedAny = true
      }
      if (!storedAny) {
        report.warnings.push(`${ws.title}: session ${sessionId} has no importable log; skipped`)
        try { fs.rmdirSync(sessionDir) } catch { /* keep an untouched directory */ }
        continue
      }
      written += 1
      placed.push({ id: sessionId, header })
    }
    // Register the project and account every root session in it. The registry
    // never groups stored sessions by itself after its first start, so an
    // import that only wrote files would leave them ungrouped; subagent
    // sessions stay unaccounted, reached through their parent as on the sender.
    let registered = false
    let attached = 0
    const archivedIds = new Set((ws.record?.archivedSessionIds ?? []).filter((v) => typeof v === 'string'))
    if (registry !== null && registry !== undefined) {
      try {
        const entity = await registry.create(target, ws.title)
        registered = true
        const attachable = [...placed, ...[...onDisk].map((id) => ({ id, header: readStoredHeader(path.join(projectDir, encodeSegment(id))) }))]
          .filter(({ header }) => header === null || header.origin !== 'subagent')
        for (const { id, header } of attachable) {
          try {
            await entity.attachSession(id)
            attached += 1
            if (header !== null && archivedIds.has(id)) {
              try {
                await entity.archiveSession(id)
              } catch (error) {
                report.warnings.push(`${ws.title}: session ${id} attached but not archived (${error?.message ?? String(error)})`)
              }
            }
          } catch (error) {
            report.warnings.push(`${ws.title}: session ${id} stored but not attached (${error?.message ?? String(error)})`)
          }
        }
      } catch (error) {
        report.warnings.push(`${ws.title}: workspace not registered (${error?.message ?? String(error)}); add the folder in the sidebar`)
      }
    }
    report.workspaces.push({ title: ws.title, sourcePath: ws.sourcePath, target, localKey, skipped: false, sessions: written, existing, registered, attached })
  }
  const skillTargets = { agents: path.join(agentsHome(), 'skills'), dsh: path.join(dshHome(), 'skills') }
  const bySkill = new Map()
  for (const skill of pkg.skills) {
    if (!bySkill.has(skill.root)) bySkill.set(skill.root, new Map())
    const root = bySkill.get(skill.root)
    if (!root.has(skill.name)) root.set(skill.name, [])
    root.get(skill.name).push(skill)
  }
  for (const [root, skills] of bySkill) {
    const rootDir = skillTargets[root]
    if (rootDir === undefined) {
      report.warnings.push(`unknown skill root: ${root}`)
      continue
    }
    for (const [name, files] of skills) {
      if (!/^[A-Za-z0-9._-]+$/.test(name)) {
        report.warnings.push(`skipped skill with unsafe name: ${name}`)
        continue
      }
      const flat = files[0].flat
      const target = path.join(rootDir, flat ? `${name}.md` : name)
      if (fs.existsSync(target)) {
        report.skills.skipped += 1
        continue
      }
      if (!flat) fs.mkdirSync(target, { recursive: true })
      for (const file of files) {
        if (file.rel.includes('..') || path.isAbsolute(file.rel)) throw new Error(`unsafe entry name: ${file.rel}`)
        const dest = flat ? target : path.join(target, file.rel)
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.writeFileSync(dest, file.data)
      }
      report.skills.added += 1
    }
  }
  const attachmentsDir = path.join(dshHome(), 'attachments')
  for (const file of pkg.attachments) {
    if (file.rel.includes('..') || path.isAbsolute(file.rel)) throw new Error(`unsafe entry name: ${file.rel}`)
    const dest = path.join(attachmentsDir, file.rel)
    if (fs.existsSync(dest)) {
      report.attachments.skipped += 1
      continue
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, file.data)
    report.attachments.added += 1
  }
  return report
}

/**
 * Read a session header from a stored log, for classifying a session that was
 * already on disk.
 * @param sessionDir - The session's directory.
 * @returns The header, or null when it cannot be read.
 */
function readStoredHeader(sessionDir) {
  try {
    const file = fs.readdirSync(sessionDir).find((f) => /^session\.v\d+\.jsonl(\.zstd)?$/.test(f))
    if (file === undefined) return null
    const data = fs.readFileSync(path.join(sessionDir, file))
    const text = (file.endsWith('.zstd') ? zlib.zstdDecompressSync(data) : data).toString('utf8')
    const header = JSON.parse(text.slice(0, text.indexOf('\n') < 0 ? undefined : text.indexOf('\n')))
    return header?.type === 'session' ? header : null
  } catch {
    return null
  }
}

/**
 * Whether a path is an existing directory.
 * @param p - Path to test.
 */
function isDir(p) {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

/**
 * Human-readable byte count.
 * @param n - Bytes.
 * @returns For example `1.2 MB`.
 */
export function formatBytes(n) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}
