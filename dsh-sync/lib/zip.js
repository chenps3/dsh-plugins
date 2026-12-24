/**
 * Minimal ZIP support with no dependencies.
 *
 * The writer stores entries (method 0) unless an entry asks for `deflate`:
 * session logs are already Zstandard frames, so only text such as skills
 * benefits from a second compression. The reader accepts both methods so a
 * package written by another tool can be imported. ZIP64 is not supported;
 * the writer refuses packages that would need it, far beyond any real sync.
 */

import { deflateRawSync, inflateRawSync } from 'node:zlib'

const SIG_LOCAL = 0x04034b50
const SIG_CENTRAL = 0x02014b50
const SIG_EOCD = 0x06054b50
const FLAG_UTF8 = 0x0800
const MAX_ENTRIES = 0xffff
const MAX_BYTES = 0xffffffff

const CRC_TABLE = new Int32Array(256)
for (let n = 0; n < 256; n++) {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  CRC_TABLE[n] = c
}

/**
 * CRC-32 of a buffer, as ZIP records it.
 * @param buffer - Bytes to hash.
 * @returns Unsigned 32-bit checksum.
 */
export function crc32(buffer) {
  let c = -1
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

/**
 * DOS date and time words for a ZIP header.
 * @param when - Epoch milliseconds.
 * @returns `{ time, date }`.
 */
function dosDateTime(when) {
  const d = new Date(when)
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  return { time, date }
}

/**
 * Encode a file name; every name in a package is UTF-8.
 * @param name - Slash-separated path inside the archive.
 * @returns Name bytes.
 */
function nameBytes(name) {
  return Buffer.from(name, 'utf8')
}

/**
 * Build a ZIP from in-memory entries.
 * @param entries - `{ name, data, mtime?, deflate? }` objects; `data` is a Buffer.
 *   A deflated entry keeps the stored form when deflate does not shrink it.
 * @returns The archive.
 */
export function writeZip(entries) {
  if (entries.length > MAX_ENTRIES) throw new Error(`too many entries for a non-ZIP64 archive: ${entries.length}`)
  const parts = []
  const central = []
  let offset = 0
  let total = 0
  for (const entry of entries) {
    const data = entry.data
    let method = 0
    let packed = data
    if (entry.deflate) {
      const shrunk = deflateRawSync(data)
      if (shrunk.length < data.length) {
        method = 8
        packed = shrunk
      }
    }
    const name = nameBytes(entry.name)
    const { time, date } = dosDateTime(entry.mtime ?? Date.now())
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(SIG_LOCAL, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(FLAG_UTF8, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    parts.push(local, name, packed)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(SIG_CENTRAL, 0)
    record.writeUInt16LE(20, 4)
    record.writeUInt16LE(20, 6)
    record.writeUInt16LE(FLAG_UTF8, 8)
    record.writeUInt16LE(method, 10)
    record.writeUInt16LE(time, 12)
    record.writeUInt16LE(date, 14)
    record.writeUInt32LE(crc, 16)
    record.writeUInt32LE(packed.length, 20)
    record.writeUInt32LE(data.length, 24)
    record.writeUInt16LE(name.length, 28)
    record.writeUInt16LE(0, 30)
    record.writeUInt16LE(0, 32)
    record.writeUInt16LE(0, 34)
    record.writeUInt16LE(0, 36)
    record.writeUInt32LE(0, 38)
    record.writeUInt32LE(offset, 42)
    central.push(record, name)
    offset += 30 + name.length + packed.length
    total += packed.length
    if (offset > MAX_BYTES || total > MAX_BYTES) throw new Error('package exceeds the 4 GiB non-ZIP64 limit')
  }
  const cdSize = central.reduce((n, part) => n + part.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(SIG_EOCD, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...parts, ...central, eocd])
}

/**
 * Parse a ZIP into in-memory entries.
 * @param buffer - The archive.
 * @returns `Map<name, Buffer>`; duplicate names keep the last entry.
 */
export function readZip(buffer) {
  const minEocd = 22
  if (buffer.length < minEocd) throw new Error('not a ZIP file: too short')
  const scanFrom = Math.max(0, buffer.length - minEocd - 0xffff)
  let eocd = -1
  for (let i = buffer.length - minEocd; i >= scanFrom; i--) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('not a ZIP file: end-of-central-directory record not found')
  const count = buffer.readUInt16LE(eocd + 10)
  let position = buffer.readUInt32LE(eocd + 16)
  const entries = new Map()
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(position) !== SIG_CENTRAL) throw new Error(`corrupt ZIP: central directory entry ${n}`)
    const flags = buffer.readUInt16LE(position + 8)
    const method = buffer.readUInt16LE(position + 10)
    const crc = buffer.readUInt32LE(position + 16)
    const csize = buffer.readUInt32LE(position + 20)
    const usize = buffer.readUInt32LE(position + 24)
    const nameLength = buffer.readUInt16LE(position + 28)
    const extraLength = buffer.readUInt16LE(position + 30)
    const commentLength = buffer.readUInt16LE(position + 32)
    const localOffset = buffer.readUInt32LE(position + 42)
    const encoding = flags & FLAG_UTF8 ? 'utf8' : 'latin1'
    const name = buffer.toString(encoding, position + 46, position + 46 + nameLength)
    position += 46 + nameLength + extraLength + commentLength
    if (buffer.readUInt32LE(localOffset) !== SIG_LOCAL) throw new Error(`corrupt ZIP: local header for ${name}`)
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const packed = buffer.subarray(dataStart, dataStart + csize)
    let data
    if (method === 0) data = Buffer.from(packed)
    else if (method === 8) data = inflateRawSync(packed)
    else throw new Error(`unsupported ZIP compression method ${method} for ${name}`)
    if (data.length !== usize) throw new Error(`corrupt ZIP: size mismatch for ${name}`)
    if (crc32(data) !== crc) throw new Error(`corrupt ZIP: checksum mismatch for ${name}`)
    entries.set(name, data)
  }
  return entries
}
