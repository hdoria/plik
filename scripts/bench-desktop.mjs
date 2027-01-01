// A probe, never to be merged: how long each step of test/desktop-client.e2e.mjs takes, and what it catches.
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'

const say = (text) => {
  process.stderr.write(`PROBE ${text}\n`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`)
}
const run = (what, file, args, env = {}) => {
  const start = performance.now()
  const r = spawnSync(process.execPath, [file, ...args], { env: { ...process.env, ...env }, encoding: 'utf-8', timeout: 240_000, maxBuffer: 268_435_456 })
  const seconds = ((performance.now() - start) / 1000).toFixed(1)
  const text = `${r.stdout}${r.stderr}`
  process.stderr.write(`----- ${what}\n${text.slice(-6000)}\n-----\n`)
  const why = r.status === 0 ? '' : (/(?:AssertionError|Error|timed out)[^\n]*/u.exec(text)?.[0] ?? '').slice(0, 300)
  const checks = (text.match(/^ok \d+ /gmu) ?? []).length
  say(`${what}: exit ${r.status}, ${seconds} s${checks ? `, ${checks} checks` : ''}${why ? `, ${why}` : ''}`)
  return r.status === 0
}
say(`${process.platform} ${process.arch}, ${cpus().length} cores, node ${process.version}`)
if (process.platform === 'linux') {
  for (const c of ['xvfb-run', 'dbus-run-session', 'gnome-keyring-daemon']) say(`${c}: ${spawnSync('which', [c], { encoding: 'utf-8' }).stdout.trim() || 'missing'}`)
}
const electron = join('node_modules', 'electron')
rmSync(join(electron, 'dist'), { recursive: true, force: true })
rmSync(join(electron, 'path.txt'), { force: true })
run('download Electron', join(electron, 'install.js'), [], { electron_config_cache: mkdtempSync(join(tmpdir(), 'electron-')) })

const vite = join('node_modules', 'electron-vite', 'bin', 'electron-vite.js')
const part = (what) => {
  rmSync('out', { recursive: true, force: true })
  return run(what, vite, ['build', '--config', 'probe.vite.config.ts', '--logLevel', 'warn'])
}
rmSync('out', { recursive: true, force: true })
run('build everything', vite, ['build', '--logLevel', 'warn'])
const e2e = (what, env = {}) => run(what, join('test', 'desktop-client.e2e.mjs'), [], env)
e2e('test, as it is, everything built')
part('build main and preload')
say(`no renderer: ${!existsSync(join('out', 'renderer'))}`)
for (let i = 1; i <= 4; i += 1) e2e(`test ${i}, sealing allowed, only main and preload`, { E2E_SEAL: '1' })

// What the test has to catch, one at a time.
const plants = [
  ['a forgotten server keeps its access here', 'src/main/servers.ts', '.clearStorageData()', ''],
  ['a forgotten server keeps the key there', 'src/main/servers.ts', 'const ended = await this.endKey(id)', 'const ended = (this.endKey, true)'],
  ["a server's page gets the connection page's bridge", 'src/preload/server.ts', "contextBridge.exposeInMainWorld('tucanoDesktop', {", "contextBridge.exposeInMainWorld('tucanoConnect', { list: () => ipcRenderer.invoke('servers:list') })\ncontextBridge.exposeInMainWorld('tucanoDesktop', {"],
  ["the app doesn't open the connection page", 'src/main/index.ts', 'void win.loadURL(CONNECT_URL)', "void win.loadURL('about:blank')"]
]
for (const [name, file, from, to] of plants) {
  const was = readFileSync(file, 'utf-8')
  if (was.split(from).length !== 2) {
    say(`PLANT NOT MADE: ${name}`)
    continue
  }
  writeFileSync(file, was.replace(from, () => to))
  if (part(`build with a defect`)) say(`PLANTED ${name}: ${e2e('test with the defect', { E2E_SEAL: '1' }) ? 'NOT CAUGHT' : 'caught'}`)
  writeFileSync(file, was)
}
const n = { n: 1, median: 0, p95: 0 }
const summary = { launchMs: n, switchMs: n, readBackMs: n, mountedRows: n }
process.stdout.write(JSON.stringify({ versions: [{ summary }, { summary: { ...summary } }] }))
