import { describe, expect, it } from 'vitest'
import { keyFingerprint, openInstallation, PostgresStartupError } from '../src/core/postgres/installation'
import { loadMigrations } from '../src/core/postgres/migrations'
import { freePort } from './helpers/postgres-proof'

describe('opening a PostgreSQL installation', () => {
  it('refuses to start when its server cannot be reached, with nothing to fall back to', async () => {
    const port = await freePort()
    const opening = openInstallation({
      connection: { host: '127.0.0.1', port, user: 'chat_app', password: 'unused', database: 'chat', connectionTimeoutMillis: 2_000 },
      identity: { id: 'installation-a', name: 'a', keyFingerprint: keyFingerprint(Buffer.alloc(32)) },
      migrations: loadMigrations()
    })
    await expect(opening).rejects.toBeInstanceOf(PostgresStartupError)
    await expect(opening).rejects.toMatchObject({ reason: 'connection' })
  })

  it('names a key by a fingerprint that does not reveal it', () => {
    const key = Buffer.alloc(32, 7)
    expect(keyFingerprint(key)).toMatch(/^[0-9a-f]{64}$/)
    expect(keyFingerprint(key)).toBe(keyFingerprint(Buffer.alloc(32, 7)))
    expect(keyFingerprint(key)).not.toBe(keyFingerprint(Buffer.alloc(32, 8)))
    expect(keyFingerprint(key)).not.toContain(key.toString('hex'))
  })
})
