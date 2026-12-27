import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { app, updater } = vi.hoisted(() => {
  const { EventEmitter: Emitter } = require('node:events') as { EventEmitter: typeof EventEmitter }
  return {
    app: Object.assign(new Emitter(), { isPackaged: true, getVersion: () => '1.0.0' }),
    updater: Object.assign(new Emitter(), {
      logger: undefined as unknown,
      setFeedURL: vi.fn(),
      autoDownload: false,
      autoInstallOnAppQuit: false,
      checkForUpdates: undefined as unknown as ReturnType<typeof vi.fn>,
      quitAndInstall: undefined as unknown as ReturnType<typeof vi.fn>
    })
  }
})

vi.mock('electron', () => ({ app }))
vi.mock('electron-updater', () => ({ default: { autoUpdater: updater } }))

import { Updates } from '../src/main/updates'

it('never downloads the original local app over the server client', () => {
  vi.stubEnv('TUCANO_UPDATE_URL', undefined)
  try {
    updater.checkForUpdates = vi.fn()
    const updates = new Updates(() => {})
    expect(updates.get().status).toBe('off')
    updates.check()
    expect(updater.checkForUpdates).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllEnvs()
  }
})

describe('what it says of a newer version', () => {
  it('names a newer version only until it finds that it has the latest', () => {
    vi.stubEnv('TUCANO_UPDATE_URL', 'https://updates.example.com')
    try {
      updater.removeAllListeners()
      const updates = new Updates(() => {})
      updater.emit('update-available', { version: '2.0.0' })
      updater.emit('error', new Error('sha512 checksum mismatch'))
      expect(updates.get()).toMatchObject({ status: 'error', errorKind: 'other', next: '2.0.0' })
      // It was taken back, and then the app only failed to look.
      updater.emit('update-not-available')
      updater.emit('error', new Error('404 Not Found'))
      expect(updates.get()).toMatchObject({ status: 'error', errorKind: 'other', next: undefined })
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

// A server's page can't tell which app it is in, so the app says it with every state (Update.tsx).
describe("whether PopOS's releases page has this app, and its name", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.doUnmock('../src/shared/identity')
    vi.doUnmock('../src/shared/product')
    vi.resetModules()
  })

  it.each([
    ['PopOS', 'PopOS', true],
    ['AcmeWorks', 'Acme Works', false]
  ])('are said with every state: %s', async (name, appName, onReleases) => {
    vi.stubEnv('TUCANO_UPDATE_URL', undefined)
    vi.resetModules()
    vi.doMock(import('../src/shared/identity'), async (original) => {
      const real = await original()
      return { ...real, IDENTITY: { ...real.IDENTITY, name } }
    })
    vi.doMock(import('../src/shared/product'), async (original) => {
      const real = await original()
      return { ...real, PRODUCT: { ...real.PRODUCT, displayName: appName } }
    })
    const built = await import('../src/main/updates')
    expect(new built.Updates(() => {}).get()).toMatchObject({ status: 'off', onReleases, appName })
    // The question to restart (src/main/index.ts) calls it the same.
    const { L } = await import('../src/shared/lang')
    expect(L('main.index.restartToInstallTucano', { next: '2.0.0' })).toContain(`${appName} 2.0.0`)

    vi.stubEnv('TUCANO_UPDATE_URL', 'https://updates.example.com')
    updater.removeAllListeners()
    const told: unknown[] = []
    const updates = new built.Updates((state) => {
      told.push(state)
    })
    updater.emit('update-available', { version: '2.0.0' })
    updater.emit('error', new Error('sha512 checksum mismatch'))
    expect(told).toMatchObject([
      { status: 'downloading', onReleases, appName },
      { status: 'error', next: '2.0.0', onReleases, appName }
    ])
    expect(updates.get()).toStrictEqual(told.at(-1))
  })
})

describe('installing an update from an AppImage', () => {
  let dir: string
  let file: string
  let updates: Updates
  const appImageBefore = process.env['APPIMAGE']

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tucano-updates-'))
    file = join(dir, 'tucano-linux-x86_64.AppImage')
    writeFileSync(file, 'new version')
    process.env['APPIMAGE'] = join(dir, 'Tucano.AppImage')
    app.removeAllListeners()
    updater.removeAllListeners()
    updater.checkForUpdates = vi.fn(() => Promise.resolve(null))
    updater.quitAndInstall = vi.fn()
    vi.stubEnv('TUCANO_UPDATE_URL', 'https://updates.example.com')
    updates = new Updates(() => {})
    updater.emit('update-downloaded', { version: '2.0.0', downloadedFile: file })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    if (appImageBefore === undefined) delete process.env['APPIMAGE']
    else process.env['APPIMAGE'] = appImageBefore
    rmSync(dir, { recursive: true, force: true })
  })

  it('still installs on quit while the download is there', () => {
    app.emit('will-quit')
    expect(updater.autoInstallOnAppQuit).toBe(true)
  })

  it('does not install on quit once the download is gone', () => {
    rmSync(file)
    app.emit('will-quit')
    expect(updater.autoInstallOnAppQuit).toBe(false)
  })

  it('still restarts into the update while the download is there', () => {
    updates.install()
    expect(updater.quitAndInstall).toHaveBeenCalledOnce()
  })

  it('downloads again, instead of restarting, once the download is gone', () => {
    rmSync(file)
    updates.install()
    expect(updater.quitAndInstall).not.toHaveBeenCalled()
    expect(updater.checkForUpdates).toHaveBeenCalledOnce()
    expect(updates.get().status).toBe('idle')
  })

  it('leaves other package formats to their own installers', () => {
    delete process.env['APPIMAGE']
    rmSync(file)
    app.emit('will-quit')
    updates.install()
    expect(updater.autoInstallOnAppQuit).toBe(true)
    expect(updater.quitAndInstall).toHaveBeenCalledOnce()
  })
})
