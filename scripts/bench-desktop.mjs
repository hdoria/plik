/// <reference types="node" />
// A probe, never to be merged: test/desktop-client.e2e.mjs with and without its wait for the way back,
// in an app slow to go back and on a busy machine.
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
  const r = spawnSync(process.execPath, args, { env: { ...process.env, NO_COLOR: '1' }, encoding: 'utf-8', timeout: 180_000, maxBuffer: 268_435_456 })
  const seconds = ((performance.now() - start) / 1000).toFixed(1)
  const text = `${r.stdout}${r.stderr}`
  const checks = text.match(/^\s*ok \d+ [^\n]*/gmu) ?? []
  say(`${what}: exit ${r.status}, ${seconds} s, ${checks.length} checks`)
  if (r.status !== 0) {
    process.stderr.write(`----- ${what}\n${text.slice(-5000)}\n-----\n`)
    const why = /(?:AssertionError \[ERR_ASSERTION\]|Error: timed out|Timeout \d+ms exceeded)[\s\S]{0,420}/u.exec(text)?.[0] ?? text.slice(-400)
    say(`  after: ${checks.at(-1)?.trim() ?? 'nothing'}`)
    say(`  why: ${why.replaceAll(/\s+/gu, ' ')}`)
  }
  return r.status === 0
}
const build = () => run('build', [join('node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build', '--logLevel', 'warn'])

// The test as it was before the fix: the same file without the wait.
const AFTER = join('test', 'desktop-client.e2e.mjs')
const BEFORE = join('test', 'desktop-client-before.e2e.mjs')
const now = readFileSync(AFTER, 'utf-8')
const wait = "  await page.waitForSelector('body:not(.on-server)')\n  ok('still takes"
if (now.split(wait).length !== 2) throw new Error('the wait is not where this looks for it')
writeFileSync(BEFORE, now.replace(wait, "  ok('still takes"))

say(`${process.platform} ${process.arch}, ${availableParallelism()} cores, node ${process.version}`)
build()
run('quiet, with the wait', [AFTER])

// The click on the way back takes 3 s to reach the app: what a busy machine does now and then, every time.
const BRIDGE = join('src', 'preload', 'connect.ts')
const was = readFileSync(BRIDGE, 'utf-8')
const from = "ipcRenderer.send('servers:local')"
if (was.split(from).length !== 2) throw new Error('the way back is not where this looks for it')
writeFileSync(
  BRIDGE,
  was.replace(from, () => `void setTimeout(() => ${from}, 3000)`)
)
build()
run('slow way back, without the wait', [BEFORE])
run('slow way back, with the wait', [AFTER])
writeFileSync(BRIDGE, was)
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
rounds('with the wait', AFTER, 20, 8)
rounds('without the wait', BEFORE, 12, 12)
for (const one of busy) one.kill()

const n = { n: 1, median: 0, p95: 0 }
const summary = { launchMs: n, switchMs: n, readBackMs: n, mountedRows: n }
process.stdout.write(JSON.stringify({ versions: [{ summary }, { summary: { ...summary } }] }))
