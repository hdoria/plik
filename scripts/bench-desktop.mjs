/// <reference types="node" />
// A probe, never to be merged: test/desktop-client.e2e.mjs looking for the connection page by its address, and as it
// was, with the first page that came; in an app slow to show that page, in one that doesn't quit, and on a busy machine.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'

const began = performance.now()
const minutes = () => (performance.now() - began) / 60_000
const say = (text) => {
  process.stderr.write(`PROBE ${text}\n`)
  if (process.env.GITHUB_STEP_SUMMARY !== undefined) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`)
}
/** @type {(what: string, args: string[]) => boolean} */
const run = (what, args) => {
  const start = performance.now()
  const r = spawnSync(process.execPath, args, { env: { ...process.env, NO_COLOR: '1' }, encoding: 'utf-8', timeout: 240_000, killSignal: 'SIGKILL', maxBuffer: 268_435_456 })
  const seconds = ((performance.now() - start) / 1000).toFixed(1)
  const text = `${r.stdout}${r.stderr}`
  const checks = text.match(/^\s*ok \d+ [^\n]*/gmu) ?? []
  say(`${what}: exit ${r.status}, ${seconds} s, ${checks.length} checks`)
  if (r.status !== 0) {
    process.stderr.write(`----- ${what}\n${text.slice(-5000)}\n-----\n`)
    const why = /(?:AssertionError \[ERR_ASSERTION\]|Error: timed out|Timeout \d+ms exceeded)[\s\S]{0,420}/u.exec(text)?.[0] ?? text.slice(-400)
    say(`  after: ${checks.at(-1)?.trim() ?? 'nothing'}`)
    say(`  ${/open then: [^\n]*/u.exec(text)?.[0] ?? 'open then: not said'}`)
    say(`  why: ${why.replaceAll(/\s+/gu, ' ')}`)
  }
  return r.status === 0
}
const build = () => run('build', [join('node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build', '--logLevel', 'warn'])

// The test as it was before this fix: the same file, with the first page that came.
const AFTER = join('test', 'desktop-client.e2e.mjs')
const BEFORE = join('test', 'desktop-client-before.e2e.mjs')
const BEFORE_SHORT = join('test', 'desktop-client-before-short.e2e.mjs')
const now = readFileSync(AFTER, 'utf-8')
const byAddress = "await until('the connection page', () => app.windows().find((w) => w.url() === CONNECT))"
if (now.split(byAddress).length !== 2) throw new Error('the page is not looked for where this expects it')
const old = now.replace(byAddress, 'await app.firstWindow({ timeout: LATE })')
writeFileSync(BEFORE, old)
writeFileSync(BEFORE_SHORT, old.replace('const LATE = 60_000', 'const LATE = 20_000'))

say(`${process.platform} ${process.arch}, ${availableParallelism()} cores, node ${process.version}`)
build()
run('quiet, by address', [AFTER])

const MAIN = join('src', 'main', 'index.ts')
/** @type {(name: string, from: string, to: string, rounds: [string, string][], file?: string) => void} */
const planted = (name, from, to, rounds, file = MAIN) => {
  const was = readFileSync(file, 'utf-8')
  if (was.split(from).length !== 2) {
    say(`PLANT NOT MADE: ${name}`)
    return
  }
  writeFileSync(
    file,
    was.replace(from, () => to)
  )
  build()
  for (const [how, test] of rounds) {
    run(`${name}, ${how}`, [test])
  }
  writeFileSync(file, was)
}
/** @type {[string, string][]} */
const both = [
  ['the first page', BEFORE_SHORT],
  ['by address', AFTER]
]
planted('connection page 3 s late', 'protocol.handle(IDENTITY.scheme, (req) =>', 'protocol.handle(IDENTITY.scheme, async (req) => (await new Promise((r) => setTimeout(r, 3000)), false) ||', both)
planted('window 3 s late', '  createWindow()\n  setTray()', '  setTimeout(createWindow, 3000)\n  setTray()', both)
planted("the app doesn't open the connection page", 'void win.loadURL(CONNECT_URL)', "void win.loadURL('about:blank')", [['by address', AFTER]])
planted("the app doesn't quit", "app.on('before-quit', () => {", "app.on('before-quit', (e) => {\n  e.preventDefault()", [['by address', AFTER]])
// What the test is for, on the system that runs it: each of these has to fail it.
if (process.platform === 'win32') {
  const SERVERS = join('src', 'main', 'servers.ts')
  /** @type {[string, string][]} */
  const once = [['by address', AFTER]]
  planted('a forgotten server keeps its access here', '.clearStorageData()', '', once, SERVERS)
  planted('a forgotten server keeps the key there', 'const ended = await this.endKey(id)', 'const ended = (this.endKey, true)', once, SERVERS)
  planted("a server's page covers the bar of the app", 'const fills = !!view && this.owned.has(this.active!)', 'const fills = !!view', once, SERVERS)
  planted("a server's page gets the bridge of the connection page", "contextBridge.exposeInMainWorld('tucanoDesktop', {", "contextBridge.exposeInMainWorld('tucanoConnect', { list: () => ipcRenderer.invoke('servers:list') })\ncontextBridge.exposeInMainWorld('tucanoDesktop', {", once, join('src', 'preload', 'server.ts'))
}
build()

// As in CI, with other tests on every core.
const busy = Array.from({ length: availableParallelism() * 2 }, () => spawn(process.execPath, ['-e', 'for (;;) {}'], { stdio: 'ignore' }))
/** @type {(name: string, file: string, most: number, until: number) => void} */
const rounds = (name, file, most, until) => {
  let passed = 0
  let done = 0
  while (done < most && minutes() < until) {
    done += 1
    if (run(`busy machine, ${name}, ${done}`, [file])) passed += 1
  }
  say(`TOTAL busy machine, ${name}: ${passed} of ${done} passed`)
}
rounds('by address', AFTER, 60, 12)
rounds('the first page', BEFORE, 12, 14)
for (const one of busy) one.kill()

const n = { n: 1, median: 0, p95: 0 }
const summary = { launchMs: n, switchMs: n, readBackMs: n, mountedRows: n }
process.stdout.write(JSON.stringify({ versions: [{ summary }, { summary: { ...summary } }] }))
