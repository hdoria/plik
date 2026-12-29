// A server's page that crashes is made again at once; when it can't be (its access no longer opens),
// the window goes back to this computer's page and stops saying a server is shown: that page turns
// off its drag strips while one is (#970), and would come back with no way to drag the window.
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { L } from '../src/shared/lang'

class Contents extends EventEmitter {
  destroyed = false
  isDestroyed = (): boolean => this.destroyed
  close = (): void => void (this.destroyed = true)
  loadURL = async (): Promise<void> => {}
  focus = (): void => {}
  setWindowOpenHandler = (): void => {}
}
const views: { webContents: Contents }[] = []
const { showMessageBox } = vi.hoisted(() => ({ showMessageBox: vi.fn<(...given: unknown[]) => Promise<{ response: number }>>() }))
vi.mock('electron', () => ({
  dialog: { showMessageBox },
  session: { fromPartition: () => ({ cookies: { set: async () => {}, on() {} }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {}, setDisplayMediaRequestHandler() {} }) },
  shell: { openExternal: vi.fn() },
  WebContentsView: class {
    webContents = new Contents()
    setBounds(): void {}
    constructor() {
      views.push(this)
    }
  },
  BrowserWindow: class {}
}))

const { Servers } = await import('../src/main/servers')

// The app's window, with what a notice over it asks of it on a Mac (src/main/questions.ts and ask-over.ts).
// oxlint-disable-next-line unicorn/prefer-event-target -- as Electron's own window is
const win = Object.assign(new EventEmitter(), { isDestroyed: () => false, isEnabled: () => true, isVisible: () => true, getContentBounds: () => ({ width: 1000, height: 800 }), setTitle() {}, setWindowButtonPosition() {}, contentView: { addChildView() {}, removeChildView() {} } })
const system = process.platform
function runOn(value: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value })
}
let dir = ''
beforeEach(() => {
  views.length = 0
  showMessageBox.mockReset().mockResolvedValue({ response: 0 })
})
afterEach(() => {
  runOn(system)
  rmSync(dir, { recursive: true, force: true })
})

describe('a server’s page that crashes', () => {
  // Each system's way on every system: a pull request doesn't run the tests on a Mac.
  it.each<NodeJS.Platform>(['darwin', 'linux', 'win32'])('goes back to this computer when it can’t be made again, and says why, on %s', async (platform) => {
    runOn(platform)
    dir = mkdtempSync(join(tmpdir(), 'tucano-servers-'))
    writeFileSync(join(dir, 'servers.json'), JSON.stringify([{ id: 's1', origin: 'https://kobi.example.com', token: 'sealed', open: true }]))
    let opens = true
    const servers = new Servers({ dataDir: () => dir, seal: (t) => t, unseal: () => (opens ? 'token' : null), changed: () => {}, window: () => win as never, showLocal: () => {} })

    await servers.show('s1')
    expect(servers.summary()[0]?.open).toBe(true)

    opens = false
    views[0]!.webContents.emit('render-process-gone')
    await vi.waitFor(() => expect(servers.summary()[0]?.open).toBe(false))
    expect(servers.list()[0]?.open).toBeFalsy()

    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledOnce())
    const notice: unknown = expect.objectContaining({ message: L('main.servers.couldntOpenTheSavedAccess') })
    // With no window under it, a Mac would stop the whole app until the answer.
    expect(showMessageBox.mock.lastCall).toStrictEqual(platform === 'darwin' ? [win, notice] : [notice])
  })
})
