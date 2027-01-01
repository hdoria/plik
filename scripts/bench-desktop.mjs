/// <reference types="node" />
// A probe, never to be merged: test/desktop-client.test.ts on GitHub's machines, quiet, busy, offline and with defects.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'

const say = (text) => {
  process.stderr.write(`PROBE ${text}\n`)
  if (process.env.GITHUB_STEP_SUMMARY !== undefined) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`)
}
/** @type {(what: string, args: string[], env?: Record<string, string>, cwd?: string) => boolean} */
const run = (what, args, env = {}, cwd = '.') => {
  const start = performance.now()
  const r = spawnSync(process.execPath, args, { cwd, env: { ...process.env, NO_COLOR: '1', ...env }, encoding: 'utf-8', timeout: 300_000, maxBuffer: 268_435_456 })
  const seconds = ((performance.now() - start) / 1000).toFixed(1)
  const text = `${r.stdout}${r.stderr}`
  process.stderr.write(`----- ${what}\n${text.slice(-7000)}\n-----\n`)
  const checks = text.match(/^\s*ok \d+ [^\n]*/gmu) ?? []
  const counted = /Tests {2}[^\n]*/u.exec(text)?.[0] ?? `${checks.length} checks`
  say(`${what}: exit ${r.status}, ${seconds} s, ${counted}`)
  for (const soft of text.match(/^SOFT [^\n]*/gmu) ?? []) say(soft)
  if (r.status !== 0) {
    const why = /(?:AssertionError \[ERR_ASSERTION\]|Error: timed out|TimeoutError|fetch failed|HttpError)[\s\S]{0,420}/u.exec(text)?.[0] ?? text.slice(-400)
    say(`  after: ${checks.at(-1)?.trim() ?? 'nothing'}`)
    say(`  why: ${why.replaceAll(/\s+/gu, ' ')}`)
  }
  return r.status === 0
}
const windows = process.platform === 'win32'
const clean = () => {
  rmSync(join('node_modules', '.cache', 'desktop-client'), { recursive: true, force: true })
  rmSync('out', { recursive: true, force: true })
  rmSync(join('node_modules', 'electron', 'dist'), { recursive: true, force: true })
  rmSync(join('node_modules', 'electron', 'path.txt'), { force: true })
}
const E2E = join('test', 'desktop-client.e2e.mjs')
/** @type {(what: string, env?: Record<string, string>) => boolean} */
const suite = (what, env = {}) => run(what, [join('node_modules', 'vitest', 'vitest.mjs'), 'run', '--reporter=verbose', 'test/desktop-client.test.ts'], env)
/** @type {(what: string, env?: Record<string, string>) => boolean} */
const byHand = (what, env = {}) => run(what, [E2E], env)
const build = () => run('build', [join('node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build', '--logLevel', 'warn'])
const temp = process.env.RUNNER_TEMP ?? '.'

say(`${process.platform} ${process.arch}, ${availableParallelism()} cores, node ${process.version}`)
clean()
run('download the program', [join('node_modules', 'electron', 'install.js')], { electron_config_cache: join(temp, 'electron-first') })
build()
const works = byHand('by hand, with no defect')

// Every check that fails, and not only the first.
if (!works) {
  const soft = join('test', 'soft.e2e.mjs')
  const wrapped = `import strict from 'node:assert/strict'
const soft = (check) => (...given) => { try { check(...given) } catch (error) { console.log('SOFT ' + String(error.message).replaceAll(/\\s+/gu, ' ').slice(0, 500)) } }
const assert = { deepEqual: soft(strict.deepEqual), equal: soft(strict.equal), match: soft(strict.match), ok: soft(strict.ok) }`
  writeFileSync(soft, readFileSync(E2E, 'utf-8').replace("import assert from 'node:assert/strict'", () => wrapped))
  run('by hand, past every check that fails', [soft])
}

// The workflow builds main beside this folder. Its test expects the product's old name.
const before = join('..', 'baseline')
run('the test of main', [E2E], {}, before)
const old = readFileSync(join(before, E2E), 'utf-8')
const renamed = old.replace('Sign in to PopOS', 'Sign in to Plik').replace("['PopOS', 'PopOS']", "['PopOS', 'Plik']").replace('Forget the PopOS at', 'Forget the Plik at')
writeFileSync(join(before, E2E), renamed)
run('the test of main with the new name', [E2E], {}, before)

if (windows) {
  clean()
  suite('in the suite, nothing there yet', { electron_config_cache: join(temp, 'electron-second') })
  say(`out/ was made: ${existsSync('out')}`)
  clean()
  suite('in the suite, no way to download: has to fail', { electron_config_cache: join(temp, 'electron-none'), ELECTRON_MIRROR: 'http://127.0.0.1:9/' })
  suite('in the suite, off GitHub: has to skip', { GITHUB_ACTIONS: 'false' })
  suite('in the suite, again')
  build()
} else {
  suite('in the suite, on another system: has to skip')
}
byHand('by hand, no keychain reachable', { DBUS_SESSION_BUS_ADDRESS: 'disabled:' })

// As in CI, with other tests on every core.
const busy = Array.from({ length: availableParallelism() * 2 }, () => spawn(process.execPath, ['-e', 'for (;;) {}'], { stdio: 'ignore' }))
for (let i = 1; i <= 3; i += 1) byHand(`by hand, busy machine, ${i}`)
for (const one of busy) one.kill()

// What the test has to catch, one at a time. With the test failing without them, they would prove nothing.
const plants = [
  ['a forgotten server keeps its access here', 'src/main/servers.ts', '.clearStorageData()', ''],
  ['a forgotten server keeps the key there', 'src/main/servers.ts', 'const ended = await this.endKey(id)', 'const ended = (this.endKey, true)'],
  ["a server's page gets the connection page's bridge", 'src/preload/server.ts', "contextBridge.exposeInMainWorld('tucanoDesktop', {", "contextBridge.exposeInMainWorld('tucanoConnect', { list: () => ipcRenderer.invoke('servers:list') })\ncontextBridge.exposeInMainWorld('tucanoDesktop', {"],
  ["a server's page covers the app's bar", 'src/main/servers.ts', 'const fills = !!view && this.owned.has(this.active!)', 'const fills = !!view'],
  ["the app doesn't open the connection page", 'src/main/index.ts', 'void win.loadURL(CONNECT_URL)', "void win.loadURL('about:blank')"]
]
if (!works) say('NO DEFECT PLANTED: the test fails without one')
for (const [name, file, from, to] of works && windows ? plants : []) {
  const was = readFileSync(file, 'utf-8')
  if (was.split(from).length === 2) {
    writeFileSync(file, was.replace(from, () => to))
    say(`PLANTED ${name}: ${suite(`defect: ${name}`) ? 'NOT CAUGHT' : 'caught'}`)
    writeFileSync(file, was)
  } else {
    say(`PLANT NOT MADE: ${name}`)
  }
}
const n = { n: 1, median: 0, p95: 0 }
const summary = { launchMs: n, switchMs: n, readBackMs: n, mountedRows: n }
process.stdout.write(JSON.stringify({ versions: [{ summary }, { summary: { ...summary } }] }))
