// A probe, never to be merged: test/desktop-client.test.ts on GitHub's machines, quiet, busy, offline and with defects.
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'

const say = (text) => {
  process.stderr.write(`PROBE ${text}\n`)
  if (process.env.GITHUB_STEP_SUMMARY !== undefined) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`)
}
const run = (what, args, env = {}) => {
  const start = performance.now()
  const r = spawnSync(process.execPath, args, { env: { ...process.env, ...env }, encoding: 'utf-8', timeout: 600_000, maxBuffer: 268_435_456 })
  const seconds = ((performance.now() - start) / 1000).toFixed(1)
  const text = `${r.stdout}${r.stderr}`
  process.stderr.write(`----- ${what}\n${text.slice(-7000)}\n-----\n`)
  const why = r.status === 0 ? '' : (/(?:AssertionError|timed out|TimeoutError|HttpError|TypeError)[^\n]*/u.exec(text)?.[0] ?? '').slice(0, 300)
  const counted = /Tests {2}[^\n]*/u.exec(text)?.[0] ?? `${(text.match(/^ok \d+ /gmu) ?? []).length} checks`
  say(`${what}: exit ${r.status}, ${seconds} s, ${counted}${why === '' ? '' : `, ${why}`}`)
  return r.status === 0
}
const windows = process.platform === 'win32'
const clean = () => {
  rmSync('out', { recursive: true, force: true })
  rmSync(join('node_modules', 'electron', 'dist'), { recursive: true, force: true })
  rmSync(join('node_modules', 'electron', 'path.txt'), { force: true })
}
const vitest = (what, env = {}) => run(what, [join('node_modules', 'vitest', 'vitest.mjs'), 'run', '--reporter=verbose', 'test/desktop-client.test.ts'], env)
const fresh = { electron_config_cache: join(process.env.RUNNER_TEMP ?? '.', `electron-${Date.now()}`) }
const byHand = (what, env = {}) => run(what, [join('test', 'desktop-client.e2e.mjs')], env)
const build = () => run('build', [join('node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build', '--logLevel', 'warn'])

say(`${process.platform} ${process.arch}, ${availableParallelism()} cores, node ${process.version}`)
if (windows) {
  clean()
  vitest('in vitest, nothing there yet', fresh)
  clean()
  vitest('in vitest, no way to download: has to fail', { electron_config_cache: join(process.env.RUNNER_TEMP ?? '.', 'electron-none'), ELECTRON_MIRROR: 'http://127.0.0.1:9/' })
  clean()
  vitest('in vitest, off GitHub: has to skip', { GITHUB_ACTIONS: 'false' })
  vitest('in vitest, again')
} else {
  vitest('in vitest, on another system: has to skip')
  build()
}
byHand('by hand, no keychain reachable', { DBUS_SESSION_BUS_ADDRESS: 'disabled:' })

// As in CI, with other tests on every core.
const busy = Array.from({ length: availableParallelism() * 2 }, () => spawn(process.execPath, ['-e', 'for (;;) {}'], { stdio: 'ignore' }))
for (let i = 1; i <= 5; i += 1) byHand(`by hand, busy machine, ${i}`)
for (const one of busy) one.kill()

// What the test has to catch, one at a time.
const plants = [
  ['a forgotten server keeps its access here', 'src/main/servers.ts', '.clearStorageData()', ''],
  ['a forgotten server keeps the key there', 'src/main/servers.ts', 'const ended = await this.endKey(id)', 'const ended = (this.endKey, true)'],
  ["a server's page gets the connection page's bridge", 'src/preload/server.ts', "contextBridge.exposeInMainWorld('tucanoDesktop', {", "contextBridge.exposeInMainWorld('tucanoConnect', { list: () => ipcRenderer.invoke('servers:list') })\ncontextBridge.exposeInMainWorld('tucanoDesktop', {"],
  ["the app doesn't open the connection page", 'src/main/index.ts', 'void win.loadURL(CONNECT_URL)', "void win.loadURL('about:blank')"],
  ['the bar stays over a page that says nothing', 'src/main/servers.ts', 'const fills = !!view && this.owned.has(this.active!)', 'const fills = !!view']
]
for (const [name, file, from, to] of plants) {
  const was = readFileSync(file, 'utf-8')
  if (was.split(from).length !== 2) {
    say(`PLANT NOT MADE: ${name}`)
    continue
  }
  writeFileSync(file, was.replace(from, () => to))
  const passed = windows ? vitest(`defect: ${name}`) : build() && byHand(`defect: ${name}`)
  say(`PLANTED ${name}: ${passed ? 'NOT CAUGHT' : 'caught'}`)
  writeFileSync(file, was)
}
const n = { n: 1, median: 0, p95: 0 }
const summary = { launchMs: n, switchMs: n, readBackMs: n, mountedRows: n }
process.stdout.write(JSON.stringify({ versions: [{ summary }, { summary: { ...summary } }] }))
