// Use the workspace and viewer together. A replacement snapshot must never inherit another user's position.
let scope = ''
export function scopeSession(workspace: string | undefined, viewer: string): void {
  scope = workspace ? JSON.stringify([workspace, viewer]) : ''
}

// The workspace and viewer what is kept is scoped to ('' on a server's page, where the address is the workspace).
export const sessionScope = (): string => scope

export function readSession(key: string): string {
  try { return scope && (localStorage.getItem(scope + key) ?? '') } catch { return '' }
}

export function writeSession(key: string, value: string): void {
  try { if (scope) localStorage.setItem(scope + key, value) } catch { /* Storage may be disabled or full. */ }
}

// When the bell's list was last open. Kept on a server's page too, where the address is the workspace.
export const noticesKey = (viewer: string): string => `${scope || JSON.stringify(['', viewer])}notices`
export function readNoticesSeen(key: string): number | undefined {
  try {
    return Number(localStorage.getItem(key)) || undefined
  } catch {
    return undefined
  }
}
export function writeNoticesSeen(key: string, at: number): void {
  try {
    localStorage.setItem(key, String(at))
  } catch {
    // Storage may be disabled or full.
  }
}

export function restoredIds(key: string, available: { id: string; archived?: boolean }[]): string[] {
  const valid = new Set(available.filter((c) => !c.archived).map((c) => c.id))
  try {
    const ids = JSON.parse(readSession(key))
    return Array.isArray(ids) ? [...new Set<string>(ids.filter((id) => valid.has(id)))] : []
  } catch { return [] }
}
