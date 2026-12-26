import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { calledBy, compareVersions, hasPage, isVersion, newsPages, newsSince, parseChangelog, parsePt, shortItem, shouldMarkSeen, type ReleaseNotes } from '../src/shared/release-notes'

const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8')

const sample = `# Changelog

## [Unreleased]

### Fixed

- **Not out yet.** Still on main.

## [0.3.1] - 2026-12-02

> **Em português:**
> - **Uma correção.** Funciona agora.
>   Com mais detalhe.
>
> Obrigado à Ana!

### Fixed

- **A fix.** It works now. More detail here.

## [0.3.0] - 2026-12-01

> **Em português:** novidades grandes.

### Added

- **Something new.** It does a thing. Thanks [@ana](https://github.com/ana)! ([#7](https://github.com/x/y/pull/7), [#8](https://github.com/x/y/pull/8))
  - A detail that stays in the full notes.

### Changed

- The **old way** changed: now it's like this.

## [0.2.0] - 2026-11-01

### Added

- **Old.** From before.

[0.3.1]: https://github.com/x/y/releases/tag/v0.3.1
`

describe('release notes', () => {
  it('reads each version: its Portuguese summary and the first sentence of each item, without links or thanks', () => {
    const [latest, previous, old] = parseChangelog(sample)
    expect(latest).toEqual({
      version: '0.3.1',
      date: '2026-12-02',
      pt: { points: ['**Uma correção.** Funciona agora. Com mais detalhe.'], outro: 'Obrigado à Ana!' },
      sections: [{ kind: 'Fixed', items: ['**A fix.** It works now.'] }]
    })
    expect(previous!.pt).toEqual({ intro: 'Novidades grandes.', points: [] }) // an older summary, a paragraph: shown whole
    expect(previous!.sections).toEqual([
      { kind: 'Added', items: ['**Something new.** It does a thing.'] },
      { kind: 'Changed', items: ["The **old way** changed: now it's like this."] }
    ])
    expect(old!.pt).toBeUndefined()
  })

  it('shows what came after the version seen, up to the one running; without one seen, the one running only', () => {
    expect(newsSince(sample, '0.3.1', '0.2.0').map((r) => r.version)).toEqual(['0.3.1', '0.3.0'])
    expect(newsSince(sample, '0.3.0', '0.2.0').map((r) => r.version)).toEqual(['0.3.0']) // 0.3.1 isn't running yet
    expect(newsSince(sample, '0.3.1').map((r) => r.version)).toEqual(['0.3.1'])
    expect(newsSince(sample, '0.3.1', '0.3.1')).toEqual([])
    expect(newsSince(sample, '0.9.0')).toEqual([]) // a version with no section: nothing to show
  })

  it('records a version as seen only when it is newer than the one on record', () => {
    expect(shouldMarkSeen('0.2.35', undefined)).toBe(true) // nothing seen yet
    expect(shouldMarkSeen('0.2.35', '0.2.29')).toBe(true) // an update
    expect(shouldMarkSeen('0.2.35', '0.2.35')).toBe(false) // already there
    expect(shouldMarkSeen(undefined, '0.2.29')).toBe(false) // version not known yet
    // An older app of the same workspace never writes its version back over a newer one: the newer
    // one would answer with its own, and the two would trade it forever.
    expect(shouldMarkSeen('0.2.29', '0.2.35')).toBe(false)
    expect(shouldMarkSeen('0.2.9', '0.2.10')).toBe(false) // by number, not by text
  })

  it('takes only a version for a version', () => {
    const versions = ['0.9.0', '10.20.30', '0.10.0-beta.1']
    const others = ['', '0.9', 'v0.9.0', '0.9.0\n', '0.9.0 ', '0.9.0.1', '0.9.x', '123456.0.0', `0.9.0-${'a'.repeat(60)}`, '0.9.0-<b>', 9, null, undefined, ['0.9.0']]
    expect([...others, ...versions].filter(isVersion)).toStrictEqual(versions)
  })

  it('takes the Portuguese topics as written: never splits a paragraph into sentences', () => {
    expect(parsePt(['**Em português:** chegaram as threads. Na conversa aparecem as que abriram uma.'])).toEqual({ intro: 'Chegaram as threads. Na conversa aparecem as que abriram uma.', points: [] })
    expect(parsePt(['**Em português:**', 'Nesta versão:', '- **A.** Um.', '- **B.** Dois.'])).toEqual({ intro: 'Nesta versão:', points: ['**A.** Um.', '**B.** Dois.'] })
    expect(parsePt(['**Em português:**'])).toBeUndefined()
  })

  it('turns the news into pages of a few topics, the summary text on its version’s first and last page', () => {
    const big: ReleaseNotes = { version: '1.0.0', pt: { intro: 'Antes.', points: ['a', 'b', 'c', 'd', 'e', 'f'], outro: 'Obrigado!' }, sections: [{ kind: 'Added', items: ['x', 'y'] }, { kind: 'Fixed', items: ['z'] }] }
    const small: ReleaseNotes = { version: '0.9.0', pt: { points: ['g'] }, sections: [{ kind: 'Fixed', items: ['w'] }] }
    const pt = newsPages([big, small], true, 4)
    expect(pt.map((p) => [p.release.version, p.groups.flatMap((g) => g.items), p.intro, p.outro])).toEqual([
      ['1.0.0', ['a', 'b', 'c', 'd'], 'Antes.', undefined],
      ['1.0.0', ['e', 'f'], undefined, 'Obrigado!'],
      ['0.9.0', ['g'], undefined, undefined]
    ])
    // In English, each section's items, still under their section, across pages.
    expect(newsPages([big], false, 2).map((p) => p.groups)).toEqual([[{ kind: 'Added', items: ['x', 'y'] }], [{ kind: 'Fixed', items: ['z'] }]])
    // An old summary that is all text: one page with it.
    expect(newsPages([{ version: '0.1.0', pt: { intro: 'Tudo.', points: [] }, sections: [] }], true)).toEqual([{ release: expect.anything(), intro: 'Tudo.', groups: [] }])
  })

  it('leaves out on PostgreSQL what an item says it does not have, and never shows the mark', () => {
    const history = `# Changelog

## [0.9.2] - 2027-01-04

> **Em português:**
> Nesta versão:
> - **Aqui não.** Um. <!-- sqlite -->
>
> Obrigado à Ana!

### Fixed

- **Here too.** Four.

## [0.9.1] - 2027-01-03

> **Em português:**
> - **Aqui não.** Dois,
>   em duas linhas. <!-- sqlite -->
> - **Aqui sim.** Três.
>
> Obrigado à Ana!

### Added

- **Not here.** One. More detail. <!-- sqlite -->

### Fixed

- **Here.** Two. More detail.

## [0.8.9] - 2026-12-02

### Added

- **Before.** Three.
`
    const shown = (postgres: boolean, pt: boolean): unknown => newsPages(newsSince(history, '0.9.2', '0.8.0', { postgres, pt }), pt).map((p) => [p.release.version, p.intro, p.groups.flatMap((g) => g.items), p.outro])
    // Nothing is left of 0.9.2 in Portuguese: what is said around it goes too.
    expect(shown(true, true)).toStrictEqual([['0.9.1', undefined, ['**Aqui sim.** Três.'], 'Obrigado à Ana!']])
    expect(shown(true, false)).toStrictEqual([
      ['0.9.2', undefined, ['**Here too.** Four.'], undefined],
      ['0.9.1', undefined, ['**Here.** Two.'], undefined]
    ])
    expect(shown(false, true)).toStrictEqual([
      ['0.9.2', 'Nesta versão:', ['**Aqui não.** Um.'], 'Obrigado à Ana!'],
      ['0.9.1', undefined, ['**Aqui não.** Dois, em duas linhas.', '**Aqui sim.** Três.'], 'Obrigado à Ana!'],
      ['0.8.9', undefined, ['**Before.** Three.'], undefined]
    ])
    expect(shown(false, false)).toStrictEqual([
      ['0.9.2', undefined, ['**Here too.** Four.'], undefined],
      ['0.9.1', undefined, ['**Not here.** One.', '**Here.** Two.'], undefined],
      ['0.8.9', undefined, ['**Before.** Three.'], undefined]
    ])
  })

  it('counts three versions among those with something to show', () => {
    const history = ['0.12.0', '0.11.0', '0.10.0', '0.9.1'].map((v) => `## [${v}] - 2026-12-01\n\n### Added\n\n- **In ${v}.**${v === '0.9.1' ? '' : ' <!-- sqlite -->'}\n`).join('\n')
    expect(newsSince(history, '0.12.0', '0.9.0', { postgres: true, pt: false }).map((r) => r.version)).toStrictEqual(['0.9.1'])
    expect(newsSince(history, '0.12.0', '0.9.0').map((r) => r.version)).toStrictEqual(['0.12.0', '0.11.0', '0.10.0'])
  })

  it('knows a version whose page is written down, and no other', () => {
    const page = 'https://github.com/hdoria/popos/releases/tag/v0.3.0'
    const out = [`## [0.3.0]\n\n[0.3.0]: ${page}\n[0.2.0]: https://x`, `## [0.3.0]\r\n\r\n[0.3.0]: ${page}\r\n`]
    const others = [`## [0.3.0]\n\n- See [0.3.0]: ${page}`, `[0.3.0]: ${page}1`, '[0.3.0]: https://github.com/x/y/compare/v0.2.0...v0.3.0']
    expect([...others, ...out].filter((text) => hasPage(text, '0.3.0', page))).toStrictEqual(out)
  })

  it('puts the name of the product in the text, and leaves what is written that way', () => {
    expect(calledBy('Acme', '**Tucano** opens. It is on Tucano, "Tucano" (Tucano): Tucano\'s own. Tucano.')).toBe('**Acme** opens. It is on Acme, "Acme" (Acme): Acme\'s own. Acme.')
    const kept = 'Run `open -a Tucano` or `TUCANO_URL=x`. The file is Tucano.app, in ~/Tucano or Tucano/data, on https://x.dev/Tucano and tucano.sh. Tucanos and MeuTucano too.'
    expect(calledBy('Acme', kept)).toBe(kept)
    expect(calledBy('A $& B', 'On Tucano.')).toBe('On A $& B.')
  })

  // What a server on PostgreSQL has of the versions it has news of.
  describe('in CHANGELOG.md, on PostgreSQL', () => {
    // What isn't released yet is read as a version too: a mark that is missing shows while its item is written.
    const written = changelog.replace('## [Unreleased]', '## [999.0.0] - 2026-12-31')
    const items = (postgres: boolean, pt: boolean, version = '0.9.0'): string[] => newsPages(newsSince(written, version, undefined, { postgres, pt }), pt).flatMap((p) => p.groups.flatMap((g) => g.items))
    const ran = parseChangelog(written).map((r) => r.version).filter((v) => compareVersions(v, '0.9.0') >= 0)

    it('0.9.0 shows only what is there', () => {
      expect(items(true, true).map((i) => i.slice(0, 44))).toStrictEqual(['**Melhorado:** o sino virou Notificações: em'])
      expect(items(true, false).map((i) => /^\*\*[^*]+\*\*/u.exec(i)?.[0])).toStrictEqual([
        '**Agents in plush.**',
        '**Agents answer you.**',
        '**The search finds people.**',
        "**An agent's page starts with the agent.**",
        '**Who is in a channel, beside it.**',
        '**The bell is Notifications.**',
        "**A short channel or agent name is no longer cut in the conversation's header.**",
        "**The wiki's map takes the page you point at.**",
        '**The Fluffy finish.**'
      ])
    })

    it.each(ran)('%s sends nobody to a screen that is not there, nor names another product', (version) => {
      for (const item of [...items(true, true, version), ...items(true, false, version)]) {
        expect(item).not.toMatch(/Configurações ›|Settings ›|\b(?:In|in|no|modo) Leve\b|Leve's|\bTuca\b|Natal|Christmas|<!--/u)
        expect(calledBy('Acme', item).replaceAll(/`[^`]*`/gu, '')).not.toContain('Tucano')
      }
    })

    it('elsewhere, 0.9.0 is as it was', () => {
      const [all] = newsSince(changelog, '0.9.0')
      expect([all!.pt!.points.length, all!.sections.flatMap((s) => s.items).length]).toStrictEqual([16, 41])
      expect(newsSince(changelog, '0.9.0')).toStrictEqual(newsSince(changelog.replaceAll(' <!-- sqlite -->', ''), '0.9.0'))
      expect(JSON.stringify(parseChangelog(changelog))).not.toContain('<!--')
    })
  })

  it('compares versions by number, not as text', () => {
    expect(compareVersions('0.2.10', '0.2.9')).toBe(1)
    expect(compareVersions('v0.2.9', '0.2.10')).toBe(-1)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
  })

  it('cuts a long first sentence on a word', () => {
    const long = shortItem(`**Lead.** ${'word '.repeat(80)}end.`)
    expect(long.length).toBeLessThanOrEqual(241)
    expect(long.endsWith('…')).toBe(true)
  })

  it('every released version in CHANGELOG.md has something to show', () => {
    const all = parseChangelog(changelog)
    expect(all.length).toBeGreaterThan(10)
    for (const r of all) expect(r.sections.some((s) => s.items.length > 0), r.version).toBe(true)
    const latest = all.find((r) => r.version === '0.2.10')!.pt!
    expect(latest.points[0]).toMatch(/^\*\*Threads\.\*\* Cada resposta/)
    expect(latest.points.at(-1)).toMatch(/^\*\*Correções\.\*\*/)
    expect(latest.outro).toMatch(/^Obrigado à Rayanne/)
  })
})
