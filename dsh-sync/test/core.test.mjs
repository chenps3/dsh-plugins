// Round-trip test for @local/dsh-sync core logic against a throwaway DSH_HOME.
// 1. Build a package from the real home (read-only) for two small workspaces.
// 2. Parse it back and compare counts and bytes.
// 3. Import into a temp DSH_HOME with Windows-style and POSIX targets,
//    verify the session header cwd was rewritten and the dir key matches.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { buildPackage, describeTarget, ensureTarget, importPackage, listWorkspaces, mainDirectoryOf, normalizeTarget, parsePackage, projectKey, readWorkspaceTable, rewriteHeader } from '../lib/core.js'
import { crc32, readZip, writeZip } from '../lib/zip.js'

const eq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`) }
const ok = (c, msg) => { if (!c) throw new Error(msg) }

// projectKey parity with the shipped encoder's convention
eq(projectKey('/Users/chenps3/Desktop/GitHub/ChronoSub'), '--Users-chenps3-Desktop-GitHub-ChronoSub--', 'posix key')
eq(projectKey('C:\\Users\\me\\Desktop\\GitHub\\ChronoSub'), '--C-Users-me-Desktop-GitHub-ChronoSub--', 'windows key')
eq(projectKey('/a//b'), '--a-b--', 'collapsed separators')
eq(projectKey('C:/x'), '--C-x--', 'mixed separators')
console.log('projectKey ok')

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
const header = zlib.zstdDecompressSync(files[0].data).toString('utf8').split('\n')[0]
const before = JSON.parse(header).cwd
const rw = rewriteHeader(files[0].data, files[0].file, 'C:\\Users\\me\\proj')
eq(rw.file, 'session.v4.jsonl', 'rewritten file stored as plain jsonl')
eq(JSON.parse(rw.data.toString('utf8').split('\n')[0]).cwd, 'C:\\Users\\me\\proj', 'rewritten cwd')
eq(rw.warnings.length, 0, 'no rewrite warnings')
const same = rewriteHeader(files[0].data, files[0].file, before)
eq(same.file, files[0].file, 'same cwd keeps the original file name')
eq(same.data.length, files[0].data.length, 'same cwd leaves bytes untouched')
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
ws0.sessions.set('sub-1', [{ file: 'session.v4.jsonl.zstd', data: zlib.zstdCompressSync(Buffer.from(JSON.stringify(subHeader) + '\n{"type":"x"}\n')) }])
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
const expectedRoots = [...ws0.sessions.keys()].filter((id) => id !== 'sub-1')
eq(attached, expectedRoots, 'only the root sessions are attached, the subagent is not')
eq(archivedCalls, [rootId], 'archived session restored as archived')
eq(report.workspaces[0].attached, expectedRoots.length, 'attached count in report')
eq(report.warnings.length, 0, 'no import warnings')
ok(report.skills.added > 0, 'skills added: ' + report.skills.added)
const key = projectKey(targets[pkg.workspaces[0].dirKey])
const writtenDir = path.join(process.env.DSH_HOME, 'sessions', key)
ok(fs.existsSync(writtenDir), 'session dir under local key ' + key)
const writtenSid = fs.readdirSync(writtenDir)[0]
const writtenFiles = fs.readdirSync(path.join(writtenDir, writtenSid))
const writtenLogFile = writtenFiles.find((f) => /^session\.v4\.jsonl(\.zstd)?$/.test(f))
ok(writtenLogFile !== undefined, 'a session.v4 log exists: ' + writtenFiles.join(', '))
eq(writtenLogFile, 'session.v4.jsonl', 'rewritten session stored as plain jsonl')
const writtenLogData = fs.readFileSync(path.join(writtenDir, writtenSid, writtenLogFile))
const writtenLogText = writtenLogFile.endsWith('.zstd') ? zlib.zstdDecompressSync(writtenLogData).toString('utf8') : writtenLogData.toString('utf8')
const writtenHeader = JSON.parse(writtenLogText.split('\n')[0])
eq(writtenHeader.cwd, targets[pkg.workspaces[0].dirKey], 'imported header cwd')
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
