/// <reference types="node" />
// A probe, never to be merged: test/desktop-client.test.ts on GitHub's machines, quiet, busy, offline and with defects.
import { spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'

const say = (text) => {
  process.stderr.write(`PROBE ${text}\n`)
  if (process.env.GITHUB_STEP_SUMMARY !== undefined) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`)
}
/** @type {(what: string, args: string[], env?: Record<string, string>, cwd?: string) => boolean} */
const run = (what, args, env = {}, cwd = '.') => {
  const start = performance.now()
  const r = spawnSync(process.execPath, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf-8', timeout: 600_000, maxBuffer: 268_435_456 })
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
  rmSync(join('node_modules', '.cache', 'desktop-client'), { recursive: true, force: true })
  rmSync('out', { recursive: true, force: true })
  rmSync(join('node_modules', 'electron', 'dist'), { recursive: true, force: true })
  rmSync(join('node_modules', 'electron', 'path.txt'), { force: true })
}
/** @type {(what: string, env?: Record<string, string>) => boolean} */
const vitest = (what, env = {}) => run(what, [join('node_modules', 'vitest', 'vitest.mjs'), 'run', '--reporter=verbose', 'test/desktop-client.test.ts'], env)
const fresh = { electron_config_cache: join(process.env.RUNNER_TEMP ?? '.', `electron-${Date.now()}`) }
const build = () => run('build', [join('node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build', '--logLevel', 'warn'])

say(`${process.platform} ${process.arch}, ${availableParallelism()} cores, node ${process.version}`)
clean()
run('download Electron', [join('node_modules', 'electron', 'install.js')], fresh)
build()
// The workflow builds main beside this folder.
run('the test as it is on main', [join('test', 'desktop-client.e2e.mjs')], {}, join('..', 'baseline'))

// What the test has to catch, one at a time.
const plants = [
  ['a forgotten server keeps its access here', 'src/main/servers.ts', '.clearStorageData()', ''],
  ['a forgotten server keeps the key there', 'src/main/servers.ts', 'const ended = await this.endKey(id)', 'const ended = (this.endKey, true)'],
  ["a server's page gets the connection page's bridge", 'src/preload/server.ts', "contextBridge.exposeInMainWorld('tucanoDesktop', {", "contextBridge.exposeInMainWorld('tucanoConnect', { list: () => ipcRenderer.invoke('servers:list') })\ncontextBridge.exposeInMainWorld('tucanoDesktop', {"],
  ["the app doesn't open the connection page", 'src/main/index.ts', 'void win.loadURL(CONNECT_URL)', "void win.loadURL('about:blank')"],
  ['the bar stays over a page that says nothing', 'src/main/servers.ts', 'const fills = !!view && this.owned.has(this.active!)', 'const fills = !!view']
]
// Only Windows runs the test by itself.
for (const [name, file, from, to] of windows ? plants : []) {
  const was = readFileSync(file, 'utf-8')
  if (was.split(from).length !== 2) {
    say(`PLANT NOT MADE: ${name}`)
    continue
  }
  writeFileSync(file, was.replace(from, () => to))
  const passed = vitest(`defect: ${name}`)
  say(`PLANTED ${name}: ${passed ? 'NOT CAUGHT' : 'caught'}`)
  writeFileSync(file, was)
}
const n = { n: 1, median: 0, p95: 0 }
const summary = { launchMs: n, switchMs: n, readBackMs: n, mountedRows: n }
process.stdout.write(JSON.stringify({ versions: [{ summary }, { summary: { ...summary } }] }))
