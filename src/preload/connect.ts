import { contextBridge, ipcRenderer } from 'electron'

// The desktop client's connection page (src/main/connect-page.ts) gets only this: the servers
// without their tokens, signing in step by step (src/main/door.ts: what to draw, never a key), pairing
// with a link (main asks the person first, naming the server), which server is on screen, and the app's newer version (what to
// say of it, src/main/update-note.ts; main asks the person before it restarts). Nothing of the legacy app's bridge to a local core.
contextBridge.exposeInMainWorld('tucanoConnect', {
  list: (): Promise<unknown> => ipcRenderer.invoke('servers:list'),
  door: async (action: unknown): Promise<unknown> => await ipcRenderer.invoke('connect:door', action),
  pair: (link: unknown): Promise<unknown> => ipcRenderer.invoke('connect:pair', link),
  open: (id: unknown): void => ipcRenderer.send('servers:open', id),
  back: (): void => ipcRenderer.send('servers:local'),
  forget: (id: unknown): Promise<unknown> => ipcRenderer.invoke('connect:forget', id),
  onChanged: (cb: () => void): void => {
    ipcRenderer.on('servers', () => cb())
  },
  update: async (): Promise<unknown> => await ipcRenderer.invoke('connect:update'),
  onUpdate: (changed: () => void): void => {
    ipcRenderer.on('connect:update', () => {
      changed()
    })
  },
  installUpdate: (): void => {
    ipcRenderer.send('connect:update-install')
  }
})
