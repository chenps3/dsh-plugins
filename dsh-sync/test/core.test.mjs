// Round-trip test for @local/dsh-sync core logic against a throwaway DSH_HOME.
// 1. Build a package from the real home (read-only) for two small workspaces.
// 2. Parse it back and compare counts and bytes.
// 3. Import into a temp DSH_HOME with Windows-style and POSIX targets,
//    verify the session header cwd was rewritten, the physical encoding
//    matches the local root (a two-frame checksummed zstd container), and
//    the dir key and session-segment encoding match the backend.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { buildPackage, describeTarget, detectRootEncoding, encodeSegment, ensureTarget, importPackage, listWorkspaces, mainDirectoryOf, normalizeTarget, parsePackage, projectKey, readWorkspaceTable, rewriteHeader, scanZstdFrames, zstdDecodeAll, zstdFrame } from '../lib/core.js'
import { crc32, readZip, writeZip } from '../lib/zip.js'

const eq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`) }
const ok = (c, msg) => { if (!c) throw new Error(msg) }
const throws = (fn, msg) => { try { fn(); throw new Error(`${msg}: expected a throw`) } catch (error) { if (error.message.includes('expected a throw')) throw error } }

// projectKey parity with the shipped encoder's convention
eq(projectKey('/Users/chenps3/Desktop/GitHub/ChronoSub'), '--Users-chenps3-Desktop-GitHub-ChronoSub--', 'posix key')
eq(projectKey('C:\\Users\\me\\Desktop\\GitHub\\ChronoSub'), '--C-Users-me-Desktop-GitHub-ChronoSub--', 'windows key')
eq(projectKey('/a//b'), '--a-b--', 'collapsed separators')
eq(projectKey('C:/x'), '--C-x--', 'mixed separators')
console.log('projectKey ok')

// session-id segment encoding parity with the persistence backend
eq(encodeSegment('abc-123_X.y'), 'abc-123_X.y', 'safe id stays literal')
eq(encodeSegment('a/b'), 'a~002Fb', 'slash escaped')
eq(encodeSegment('a~b'), 'a~007Eb', 'tilde escaped')
eq(encodeSegment('.'), '~002E', 'dot escaped')
eq(encodeSegment('..'), '~002E~002E', 'dotdot escaped')
console.log('encodeSegment ok')

// physical root encoding detection: empty defaults to zstd, artifacts decide, mixed is refused
const encRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-sync-enc-'))
eq(detectRootEncoding(encRoot), 'zstd', 'empty root defaults to zstd')
fs.mkdirSync(path.join(encRoot, 'proj', 's1'), { recursive: true })
fs.writeFileSync(path.join(encRoot, 'proj', 's1', 'session.v4.jsonl'), '{"type":"session"}\n')
eq(detectRootEncoding(encRoot), 'none', 'a plain artifact selects none')
fs.mkdirSync(path.join(encRoot, 'proj', 's2'), { recursive: true })
fs.writeFileSync(path.join(encRoot, 'proj', 's2', 'session.v4.jsonl.zstd'), zstdFrame('{"type":"session"}\n'))
throws(() => detectRootEncoding(encRoot), 'mixed encodings refused')
fs.rmSync(encRoot, { recursive: true, force: true })
console.log('detectRootEncoding ok')

// workspace table shapes: domain version 2 names the path, version 3 (DSH 0.4.0) moves it into environments
eq(mainDirectoryOf({ path: '/a/b' }, undefined), '/a/b', 'v2 path')
eq(mainDirectoryOf({ defaultEnvironmentId: 'e' }, { e: { resources: [{ kind: 'dir', path: '/a/b' }] } }), '/a/b', 'v3 environment dir')
eq(mainDirectoryOf({ defaultEnvironmentId: 'e' }, { e: { resources: [{ kind: 'other', path: '/x' }, { kind: 'dir', path: '/a/b' }] } }), '/a/b', 'v3 prefers the dir resource')
eq(mainDirectoryOf({ defaultEnvironmentId: 'gone' }, {}), '', 'v3 missing environment')
ok(readWorkspaceTable().every((row) => row.path !== ''), 'every live workspace resolves a directory')
console.log('workspace table ok')

// path normalization: quotes from "Copy as path", trailing separators, drive roots kept
eq(normalizeTarget('  "/tmp/proj"  '), '/tmp/proj', 'quoted path')
eq(normalizeTarget("'/tmp/proj/'"), '/tmp/proj', 'single quotes and trailing slash')
eq(normalizeTarget('C:\\proj\\'), 'C:\\proj', 'windows trailing backslash')
eq(normalizeTarget('C:\\'), 'C:\\', 'drive root keeps its separator')
eq(describeTarget('"' + os.tmpdir() + '"').ok, true, 'quoted existing dir resolves')
eq(describeTarget(path.join(os.tmpdir(), 'definitely/not/here')).reason, 'missing', 'missing dir')
eq(describeTarget('relative/x').reason, 'not-absolute', 'relative path')
console.log('normalize ok')

// explicit creation: a missing nested folder is created on request, roots and paths under a file are refused
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-sync-ensure-'))
const made = ensureTarget(path.join(scratch, 'a', 'b', 'proj'))
eq(made.ok, true, 'created ok'); eq(made.created, true, 'created flag'); ok(fs.existsSync(path.join(scratch, 'a', 'b', 'proj')), 'nested dir exists')
eq(ensureTarget(path.join(scratch, 'a', 'b', 'proj')).created, false, 'existing dir not re-created')
fs.writeFileSync(path.join(scratch, 'file'), 'x')
eq(ensureTarget(path.join(scratch, 'file', 'sub')).reason, 'refused', 'path under a file refused')
eq(ensureTarget('relative/dir').reason, 'not-absolute', 'relative refused before any mkdir')
console.log('ensure ok')

// zip round trip, stored and deflated (deflate via a hand-made entry is covered by readZip path 8 using zlib deflateRaw)
const entries = [{ name: 'a/b.txt', data: Buffer.from('hello') }, { name: '中文.json', data: Buffer.from('{"x":1}') }]
const z = writeZip(entries)
const back = readZip(z)
eq(back.get('a/b.txt').toString(), 'hello', 'zip text'); eq(back.get('中文.json').toString(), '{"x":1}', 'zip utf8 name')
// deflate path: a compressible entry shrinks and inflates back; an incompressible one stays stored
const text = Buffer.from('deflated body '.repeat(100))
const dz = writeZip([{ name: 'd.txt', data: text, deflate: true }, { name: 's.bin', data: crypto.randomBytes(256), deflate: true }])
eq(dz.readUInt16LE(8), 8, 'text entry deflated'); eq(readZip(dz).get('d.txt').toString(), text.toString(), 'zip deflate round trip')
eq(dz.readUInt16LE(dz.indexOf(Buffer.from('s.bin')) - 30 + 8), 0, 'random entry left stored')
eq(crc32(Buffer.from('hello')), 0x3610a686, 'crc32 known value')
console.log('zip ok')

// real package build (read-only against the live home)
const all = listWorkspaces()
const withSessions = all.filter((w) => w.hasSessions).sort((a, b) => a.bytes - b.bytes).slice(0, 2)
ok(withSessions.length === 2, 'need two workspaces with sessions')
console.log('workspaces:', withSessions.map((w) => `${w.title}(${w.sessionCount})`).join(', '), '| total listed', all.length)
const built = buildPackage({ workspaceIds: withSessions.map((w) => w.id), skills: true, attachments: true })
const pkg = parsePackage(built.zip)
eq(pkg.manifest.workspaces.length, 2, 'manifest workspaces')
eq(pkg.workspaces.length, 2, 'parsed workspaces')
eq(pkg.workspaces.reduce((n, w) => n + w.sessions.size, 0), built.manifest.workspaces.reduce((n, w) => n + w.sessionCount, 0), 'session counts')
ok(pkg.skills.length > 0, 'skills present'); ok(built.zip.length < 200 * 1024 * 1024, 'size sane')
console.log('package ok:', (built.zip.length / 1024 / 1024).toFixed(1), 'MB,', pkg.skills.length, 'skill files,', pkg.attachments.length, 'attachments')
const first = pkg.workspaces[0]; const [sid, files] = [...first.sessions][0]
eq(files[0].file, 'session.v4.jsonl.zstd', 'session file name')

// header rewrite
const originalText = zstdDecodeAll(files[0].data).toString('utf8')
const before = JSON.parse(originalText.split('\n')[0]).cwd
// the defect this guards against: Node's one-shot decompressor silently returns
// only the FIRST frame of a real (multi-frame) log, which once dropped every
// event line from rewritten sessions
const oneShot = zlib.zstdDecompressSync(files[0].data).toString('utf8')
ok(oneShot.length > 0 && oneShot.indexOf('\n') === oneShot.length - 1, 'one-shot decompress yields only the header frame')
ok(originalText.length > oneShot.length, 'frame-wise decode restores the event lines')
const rw = rewriteHeader(files[0].data, files[0].file, 'C:\\Users\\me\\proj')
eq(rw.file, 'session.v4.jsonl.zstd', 'rewritten file keeps the zstd name')
const { frames } = scanZstdFrames(rw.data)
eq(frames.length, 2, 'rewritten log is a two-frame container')
for (const { start } of frames) ok((rw.data[start + 4] & 0x04) !== 0, `frame at ${start} carries a checksum`)
const headerFrame = zlib.zstdDecompressSync(rw.data.subarray(frames[0].start, frames[0].end))
ok(headerFrame[headerFrame.length - 1] === 0x0A && headerFrame.indexOf(0x0A) === headerFrame.length - 1, 'first frame is exactly one header line (backend assertZstdHeaderFrame)')
eq(JSON.parse(headerFrame.toString('utf8').trim()).cwd, 'C:\\Users\\me\\proj', 'rewritten cwd')
const expectedHeaderLine = JSON.stringify({ ...JSON.parse(originalText.split('\n')[0]), cwd: 'C:\\Users\\me\\proj' }) + '\n'
ok(rw.data.equals(Buffer.concat([zstdFrame(expectedHeaderLine), zstdFrame(originalText.slice(originalText.indexOf('\n') + 1))])), 'bytes match the harness writer layout exactly')
eq(rw.warnings.length, 0, 'no rewrite warnings')
const same = rewriteHeader(files[0].data, files[0].file, before)
eq(same.file, files[0].file, 'same cwd keeps the original file name')
eq(same.data.length, files[0].data.length, 'same cwd leaves bytes untouched')
const toPlain = rewriteHeader(files[0].data, files[0].file, before, 'none')
eq(toPlain.file, 'session.v4.jsonl', 'plain target drops the suffix')
eq(toPlain.data.toString('utf8'), originalText, 'plain target reproduces the source bytes')
const plainHeader = JSON.stringify({ type: 'session', version: 4, id: 'p', createdAt: 1, cwd: '/old', isSeeded: false, delegationDepth: 0 })
const plainToZstd = rewriteHeader(Buffer.from(plainHeader + '\n{"type":"x"}\n'), 'session.v4.jsonl', '/new', 'zstd')
eq(plainToZstd.file, 'session.v4.jsonl.zstd', 'plain source into a zstd root gains the suffix')
eq(scanZstdFrames(plainToZstd.data).frames.length, 2, 'converted source is a two-frame container')
const headerOnly = rewriteHeader(Buffer.from(plainHeader + '\n'), 'session.v4.jsonl', '/new', 'zstd')
eq(scanZstdFrames(headerOnly.data).frames.length, 1, 'header-only source stays a single frame')
const garbageForeign = rewriteHeader(Buffer.from('nope'), 'session.v4.jsonl', '/new', 'zstd')
eq(garbageForeign.file, null, 'unreadable foreign-encoding log is skipped')
const garbageSame = rewriteHeader(Buffer.from('nope'), 'session.v4.jsonl', '/new', 'none')
eq(garbageSame.file, 'session.v4.jsonl', 'unreadable log in a matching root copies unchanged')
const v3Bytes = zstdFrame(JSON.stringify({ type: 'session', version: 3, id: 'v3', createdAt: 1, cwd: '/old', isSeeded: false, delegationDepth: 0 }) + '\n')
const v3 = rewriteHeader(v3Bytes, 'session.v3.jsonl.zstd', '/new')
eq(v3.file, 'session.v3.jsonl.zstd', 'historical generation keeps its name')
ok(v3.data === v3Bytes || v3.data.equals(v3Bytes), 'historical generation bytes untouched')
eq(v3.warnings.length, 1, 'historical generation warns')
console.log('rewrite ok:', before, '-> C:\\Users\\me\\proj')

// import into a temp home
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-sync-test-'))
const realHome = process.env.DSH_HOME
process.env.DSH_HOME = path.join(tmp, 'home')
fs.mkdirSync(path.join(process.env.DSH_HOME, 'sessions'), { recursive: true })
process.env.DSH_AGENTS_HOME = path.join(tmp, 'agents')
let created = []
const attached = []
const archivedCalls = []
const registry = { async create(p, t) { created.push([p, t]); return { path: p, async attachSession(id) { attached.push(id) }, async archiveSession(id) { archivedCalls.push(id) } } } }
// a subagent session travels with the workspace but must not be attached; the root session is archived on the sender
const ws0 = pkg.workspaces[0]
const [rootId] = [...ws0.sessions.keys()]
const subHeader = { type: 'session', version: 4, id: 'sub-1', createdAt: Date.now(), cwd: ws0.sourcePath, isSeeded: false, origin: 'subagent', parentSession: rootId }
// crafted in the harness writer's own physical layout: a header frame, then an event frame
ws0.sessions.set('sub-1', [{ file: 'session.v4.jsonl.zstd', data: Buffer.concat([zstdFrame(JSON.stringify(subHeader) + '\n'), zstdFrame('{"type":"x"}\n')]) }])
// a session id that must escape into a safe path segment on the receiver
const tildeHeader = { ...subHeader, id: 'a~b' }
ws0.sessions.set('a~b', [{ file: 'session.v4.jsonl.zstd', data: Buffer.concat([zstdFrame(JSON.stringify(tildeHeader) + '\n'), zstdFrame('{"type":"x"}\n')]) }])
ws0.record.archivedSessionIds = [rootId]
const targets = {}
targets[pkg.workspaces[0].dirKey] = path.join(tmp, 'win', 'proj-a')   // posix stand-in for a Windows dir
targets[pkg.workspaces[1].dirKey] = null                                 // skipped
fs.mkdirSync(targets[pkg.workspaces[0].dirKey], { recursive: true })
const report = await importPackage(pkg, { mappings: targets, registry })
eq(report.workspaces.length, 2, 'report rows')
eq(report.workspaces[0].sessions, pkg.workspaces[0].sessions.size, 'written sessions')
eq(report.workspaces[1].skipped, true, 'second skipped')
eq(created.length, 1, 'registry.create called once')
const expectedRoots = [...ws0.sessions.keys()].filter((id) => id !== 'sub-1' && id !== 'a~b')
eq(attached, expectedRoots, 'only the root sessions are attached, the subagent is not')
eq(archivedCalls, [rootId], 'archived session restored as archived')
eq(report.workspaces[0].attached, expectedRoots.length, 'attached count in report')
eq(report.warnings.length, 0, 'no import warnings')
ok(report.skills.added > 0, 'skills added: ' + report.skills.added)
const key = projectKey(targets[pkg.workspaces[0].dirKey])
const writtenDir = path.join(process.env.DSH_HOME, 'sessions', key)
ok(fs.existsSync(writtenDir), 'session dir under local key ' + key)
eq(fs.readdirSync(writtenDir).sort(), [...ws0.sessions.keys()].map((id) => encodeSegment(id)).sort(), 'session dirs use the backend segment encoding')
const subDir = path.join(writtenDir, encodeSegment('sub-1'))
const subLogName = fs.readdirSync(subDir).find((f) => /^session\.v4\.jsonl(\.zstd)?$/.test(f))
eq(subLogName, 'session.v4.jsonl.zstd', 'imported log keeps the zstd name')
const subLogData = fs.readFileSync(path.join(subDir, subLogName))
const { frames: subFrames } = scanZstdFrames(subLogData)
eq(subFrames.length, 2, 'imported log is a two-frame container')
const subHeaderLine = zlib.zstdDecompressSync(subLogData.subarray(subFrames[0].start, subFrames[0].end)).toString('utf8')
eq(JSON.parse(subHeaderLine.trim()).cwd, targets[pkg.workspaces[0].dirKey], 'imported header cwd')
const expectedSub = rewriteHeader(ws0.sessions.get('sub-1')[0].data, 'session.v4.jsonl.zstd', targets[pkg.workspaces[0].dirKey], 'zstd')
ok(subLogData.equals(expectedSub.data), 'imported bytes match the harness writer layout exactly')
// idempotent re-import
const again = await importPackage(pkg, { mappings: targets, registry })
eq(again.workspaces[0].sessions, 0, 're-import writes nothing'); eq(again.workspaces[0].existing, pkg.workspaces[0].sessions.size, 're-import sees existing')
eq(again.skills.added, 0, 'skills not overwritten')
eq(attached.length, expectedRoots.length * 2, 're-import re-attaches the on-disk root sessions and still skips the subagent')
eq(again.warnings.length, 0, 'no warnings on re-import')
console.log('import ok:', JSON.stringify({ written: report.workspaces[0].sessions, skillsAdded: report.skills.added, attachmentsAdded: report.attachments.added, warnings: report.warnings }))

// restore and clean
if (realHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = realHome
fs.rmSync(tmp, { recursive: true, force: true })
console.log('ALL CORE TESTS PASSED')
