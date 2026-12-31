// The looks of Completo: each has every color, on its light and its dark side, and what is read over
// each color stays readable. Reads skins.css as text: the colors are plain hex in light-dark().
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Db } from '../src/core/db'
import { isPersonalSetting } from '../src/core/policy-people'
import { initializeWorkspace } from '../src/core/seed'
import { settingsPatchError } from '../src/core/settings-patch'
import { brandVars } from '../src/shared/brand'
import { DEFAULT_SKIN, NEW_INSTALL_SKIN, SKINS, type Skin } from '../src/shared/skins'

const css = readFileSync(join(import.meta.dirname, '..', 'src/renderer/src/skins.css'), 'utf8')
type Side = 'light' | 'dark'

function colors(skin: Skin, side: Side): Record<string, string> {
  const at = css.indexOf(`.skin-tile[data-skin='${skin}'] {`)
  expect(at, skin).toBeGreaterThan(0)
  const block = css.slice(at, css.indexOf('\n}', at))
  return Object.fromEntries([...block.matchAll(/--([\w-]+): light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\)/g)].map((m) => [m[1]!, side === 'light' ? m[2]! : m[3]!]))
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
// color-mix(in srgb, a N%, b), as completo.css makes its soft blocks.
function mix(a: string, part: number, b: string): string {
  const at = (hex: string, i: number): number => parseInt(hex.slice(i, i + 2), 16)
  return '#' + [1, 3, 5].map((i) => Math.round(at(a, i) * part + at(b, i) * (1 - part)).toString(16).padStart(2, '0')).join('')
}
function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m) as [number, number]
  return (x + 0.05) / (y + 0.05)
}

// [what is read, what it is over]
const PAIRS: [string, string][] = [
  ['text', 'panel'],
  ['text', 'bg'],
  ['text', 'bubble'],
  ['text-2', 'panel'],
  ['text-3', 'panel'],
  ['text-3', 'bg'],
  ['accent', 'panel'],
  ['accent', 'ticket'],
  ['text', 'ticket'],
  ['text-2', 'ticket'],
  ['primary-text', 'primary'],
  ['on-notice', 'notice'],
  ['bar-text', 'bar'],
  ['bar-text', 'bar-foot'],
  ['bar-text', 'bar-on'],
  ['bar-dim', 'bar']
]

// The rings that show where the keyboard is or which look is on, and what each is drawn over: [file, rule] of both.
// The colors are read from those rules, so a ring that goes back to a color that fades is caught, and so is a new box.
type Rule = [file: string, selector: string]
const CARD: Rule[] = [['styles.css', '.approval'], ['completo.css', ':root[data-skin] .ticket,\n:root[data-skin] .conversation .ticket']]
// A card of the board and what is behind it: in "Precisa de você" both are of another color. A team's board has the first two.
const BOARD: Rule[] = [':root[data-skin] .bd', ':root[data-skin] .bd-card', ':root[data-skin] .bd-col.wait-col', ':root[data-skin] .bd-col.wait-col .bd-card'].map((selector) => ['completo.css', selector])
const RINGS: { ring: Rule; over: Rule[] }[] = [
  { ring: ['styles.css', '.approval__title:focus-visible'], over: CARD },
  { ring: ['styles.css', '.approval__notes:focus-visible'], over: CARD },
  { ring: ['postgres-agents.css', '.agent-page__save .field__error:focus-visible'], over: [['postgres-agents.css', '.agent-page__save']] },
  { ring: ['styles.css', '.bd-card.focus:not(.ghost, .bd-clone),\n.tb-column .bd-card:focus:not(.ghost)'], over: BOARD },
  { ring: ['completo.css', ".looks__side .skins__one[aria-checked='true'] .skin-tile"], over: [['completo.css', ':root[data-skin] .form-modal.looks']] }
]
// The look's colors a rule paints a property with.
function paintedWith([file, selector]: Rule, property: 'outline' | 'background'): string[] {
  const [, rule, ...others] = readFileSync(join(import.meta.dirname, '..', 'src/renderer/src', file), 'utf-8').split(`\n${selector} {\n`)
  expect(others, `${selector} is in ${file} once`).toStrictEqual([])
  const value = new RegExp(`^  ${property}(?:-color)?: (?<value>[^;]+);`, 'mu').exec(rule?.split('\n}')[0] ?? '')?.groups?.value ?? ''
  const names = [...value.matchAll(/var\(--(?<name>[\w-]+)\)/gu)].map((m) => m.groups!.name!)
  expect(names, `${property} of ${selector} in ${file}`).not.toStrictEqual([])
  return names
}

// What a rule declares. The first with that selector counts: styles.css goes back to :root further down for other things.
function declared([file, selector]: Rule): Record<string, string> {
  const [, rule] = readFileSync(join(import.meta.dirname, '..', 'src/renderer/src', file), 'utf-8').split(`\n${selector} {`)
  expect(rule, `${selector} is in ${file}`).toBeDefined()
  return Object.fromEntries([...rule!.slice(0, rule!.indexOf('}')).matchAll(/(?<name>[\w-]+): (?<value>[^;]+);/gu)].map((m) => [m.groups!.name!, m.groups!.value!]))
}
// What a value comes to, followed from variable to variable as the page does, and the color that is.
function follow(value: string, vars: Record<string, string>): string {
  const name = /^var\((?<name>--[\w-]+)\)$/u.exec(value)?.groups?.name
  return name === undefined ? value : follow(vars[name] ?? `nothing sets ${name}`, vars)
}
function colorOf(value: string, vars: Record<string, string>): string {
  const color = follow(value, vars)
  expect(color).toMatch(/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/u)
  return color.length === 4 ? color.replaceAll(/[0-9a-f]/gu, '$&$&') : color
}

// All that the page can be dressed in: a look, a company's color over the plain one, or none, as in the introduction.
// The companies are made up: one's color is too pale to read on the light side and too deep on the dark one, another's comes
// out just at the limit when it is made to read, and the last one's reads.
const COMPANIES = { edge: { dark: '#111111', light: '#00c2d1' }, faint: { dark: '#16306b', light: '#ffd400' }, plain: { dark: '#7fb2ff', light: '#1f5fbf' } } as const
const EVERY_LOOK = declared(['skins.css', ":root[data-skin]:not([data-skin='desktop'])[data-skin]"])
const NO_LOOK = { dark: declared(['styles.css', ":root[data-theme='dark']"]), light: declared(['styles.css', ':root']) }
const inLook = (skin: Skin, side: Side): Record<string, string> => ({ ...NO_LOOK.light, ...EVERY_LOOK, ...Object.fromEntries(Object.entries(colors(skin, side)).map(([name, color]) => [`--${name}`, color])) })
const inCompany = (company: keyof typeof COMPANIES, side: Side): Record<string, string> => ({ ...inLook(DEFAULT_SKIN, side), ...brandVars({ [side]: { accent: COMPANIES[company][side], accentText: '#ffffff' } }, side) })
const ON_A_DARK_SYSTEM = declared(['styles.css', "  :root:not([data-theme='light'])"])
const DRESSED = [...(['light', 'dark'] as const).flatMap((side) => [
  ...SKINS.map((skin) => ({ look: true, of: `${skin} ${side}`, vars: inLook(skin, side) })),
  { look: true, of: `a faint company ${side}`, vars: inCompany('faint', side) },
  { look: true, of: `an edge company ${side}`, vars: inCompany('edge', side) },
  { look: true, of: `a plain company ${side}`, vars: inCompany('plain', side) },
  { look: false, of: `no look ${side}`, vars: { ...NO_LOOK.light, ...NO_LOOK[side] } }
]), { look: false, of: 'no look on a dark system', vars: { ...NO_LOOK.light, ...ON_A_DARK_SYSTEM } }]

describe('the looks', () => {
  it('have the same colors each, none missing', () => {
    const names = Object.keys(colors('mata', 'light')).filter((k) => !k.startsWith('art-')).sort()
    expect(names.length).toBeGreaterThan(20)
    for (const skin of SKINS) expect(Object.keys(colors(skin, 'dark')).filter((k) => !k.startsWith('art-')).sort(), skin).toEqual(names)
  })

  it.each(['delta', 'popcode', 'plik'] as const)('keeps the %s workspace and server indicator visible in both modes', (skin) => {
    for (const side of ['light', 'dark'] as const) {
      const c = colors(skin, side)
      expect(contrast(c['art-logo']!, c['art-sky']!)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(c.notice!, c.bar!)).toBeGreaterThanOrEqual(3)
      expect(contrast(c.notice!, c['bar-on']!)).toBeGreaterThanOrEqual(3)
    }
  })

  it('keep what is read readable, on both sides', () => {
    const weak: string[] = []
    for (const skin of SKINS)
      for (const side of ['light', 'dark'] as const) {
        const c = colors(skin, side)
        for (const [over, under] of PAIRS) {
          const got = contrast(c[over]!, c[under]!)
          if (!(got >= 4.5)) weak.push(`${skin} ${side}: ${over} over ${under} ${got.toFixed(2)}`)
        }
      }
    expect(weak).toEqual([])
  })

  it('stay readable on the soft blocks, on a page and in a window', () => {
    const weak: string[] = []
    for (const skin of SKINS)
      for (const side of ['light', 'dark'] as const) {
        const c = colors(skin, side)
        for (const [where, soft] of [['page', mix(c['text']!, 0.04, c['panel']!)], ['window', mix(c['text']!, 0.05, c['field']!)]] as const)
          for (const over of ['text', 'text-2', 'text-3', 'accent']) {
            const got = contrast(c[over]!, soft)
            if (!(got >= 4.5)) weak.push(`${skin} ${side}: ${over} on a soft block, ${where} ${got.toFixed(2)}`)
          }
      }
    expect(weak).toEqual([])
  })

  it('show the ring of the keyboard and of the look that is on, on both sides', () => {
    // All that skins.css has, so a look made later is measured too.
    expect(new Set([...css.matchAll(/^\.skin-tile\[data-skin='(?<skin>[\w-]+)'\] \{/gmu)].map((m) => m.groups!.skin))).toStrictEqual(new Set(SKINS))
    const pairs = RINGS.flatMap(({ ring, over }) => paintedWith(ring, 'outline').flatMap((line) => over.flatMap((box) => paintedWith(box, 'background')).map((under) => ({ line, of: ring[1], under }))))
    const weak: string[] = []
    for (const skin of SKINS) {
      for (const side of ['light', 'dark'] as const) {
        const c = colors(skin, side)
        for (const { line, of, under } of pairs) {
          expect(Object.keys(c), `${of} is in the look's colors`).toContain(line)
          expect(Object.keys(c), `what ${of} is over is in the look's colors`).toContain(under)
          const got = contrast(c[line]!, c[under]!)
          if (!(got >= 3)) {
            weak.push(`${skin} ${side}: ${of}, ${line} over ${under} ${got.toFixed(2)}`)
          }
        }
      }
    }
    expect(weak).toStrictEqual([])
  })

  it('say why a message was refused in a color that reads over the field', () => {
    const said = declared(['styles.css', '.composer__refusal']).color!
    const field = { look: declared(['completo.css', ':root[data-skin] .composer-wrap .composer']).background!, none: declared(['styles.css', '.composer']).background! }
    const weak = DRESSED.map(({ look, of, vars }) => ({ got: contrast(colorOf(said, vars), colorOf(look ? field.look : field.none, vars)), of })).filter(({ got }) => !(got >= 4.5))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it('warn in a color that reads on the page, on a panel, on a message and on its own soft color', () => {
    const weak: string[] = []
    for (const { of, vars } of DRESSED) {
      const warn = colorOf('var(--warn)', vars)
      const plain = ['--bg', '--panel', '--bubble'].map((name) => ({ color: colorOf(`var(${name})`, vars), name }))
      // A look's soft color is one of its own. Without a look it is a tint, over any of those.
      const tint = /^rgba\((?<rgb>\d+, \d+, \d+), (?<part>[\d.]+)\)$/u.exec(vars['--warn-soft']!)?.groups
      const hue = `#${(tint?.rgb ?? '').split(', ').map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`
      const soft = tint ? plain.map(({ color, name }) => ({ color: mix(hue, Number(tint.part), color), name: `the soft color on ${name}` })) : [{ color: colorOf('var(--warn-soft)', vars), name: 'the soft color' }]
      for (const { color, name } of [...plain, ...soft]) {
        const got = contrast(warn, color)
        if (!(got >= 4.5)) {
          weak.push(`${of}: over ${name} ${got.toFixed(2)}`)
        }
      }
    }
    expect(weak).toStrictEqual([])
  })

  it('say what waits on the person in a color that reads where it is said', () => {
    // [what is said, its property, what it is over]. The rules of completo.css are for a page with a look.
    const said: [Rule, string, string[]][] = [
      [['completo.css', ':root[data-skin] .ticket :is(.approval__badge, .ask__badge)'], 'color', ['--ticket', '--ticket-pale']],
      [['completo.css', ':root[data-skin] .composer-wrap :is(.ask-strip, .approval-reminder) .icon'], 'color', ['--ticket-pale']],
      [['completo.css', ':root[data-skin] .bd'], '--bd-warn-ink', ['--panel', '--bg', '--warn-soft']],
      [['completo.css', '.notices__waits h3'], 'color', ['--ticket', '--ticket-pale']],
      [['work.css', '.work-card__now.is-you'], 'color', ['--panel']],
      [['work.css', '.stage.is-you .stage__title small'], 'color', ['--panel']],
      [['work.css', '.piece.is-you'], 'color', ['--panel']]
    ]
    const weak = DRESSED.filter(({ look }) => look).flatMap(({ of, vars }) => said.flatMap(([rule, property, over]) => over.map((name) => ({ got: contrast(colorOf(declared(rule)[property]!, vars), colorOf(`var(${name})`, vars)), of: `${of}: ${rule[1]} over ${name}` })))).filter(({ got }) => !(got >= 4.5))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it('warn in a color that reads on a tint of itself, as the small labels are made', () => {
    const labels: [Rule, tone: string][] = [
      [['styles.css', '.wk-ro'], '--warn'],
      [['styles.css', '.pill-pick__btn'], '--tone']
    ]
    const weak = labels.flatMap(([rule, tone]) => {
      const { part } = new RegExp(`^color-mix\\(in srgb, var\\(${tone}\\) (?<part>\\d+)%, transparent\\)$`, 'u').exec(declared(rule).background!)!.groups!
      return DRESSED.map(({ of, vars }) => {
        const warn = colorOf('var(--warn)', vars)
        return { got: contrast(warn, mix(warn, Number(part) / 100, colorOf('var(--panel)', vars))), of: `${of}: ${rule[1]}` }
      })
    }).filter(({ got }) => !(got >= 4.5))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it('draw the mark of a card that is paused in a color that reads over the warning', () => {
    const mark = { ...declared(['styles.css', '.bd-bang']), ...declared(['styles.css', '.paused .bd-bang']) }
    const weak = DRESSED.map(({ of, vars }) => ({ got: contrast(colorOf(mark.color!, vars), colorOf(mark.background!, vars)), of })).filter(({ got }) => !(got >= 4.5))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it('leave a warning that already reads in the color it had', () => {
    for (const side of ['light', 'dark'] as const) {
      for (const skin of SKINS) {
        expect(colorOf('var(--warn)', inLook(skin, side)), `${skin} ${side}`).toBe(colors(skin, side).accent)
      }
      expect(colorOf('var(--warn)', inCompany('plain', side))).toBe(COMPANIES.plain[side])
    }
  })

  it('are a choice of each person, and only one of them', () => {
    expect(isPersonalSetting('skin')).toBe(true)
    for (const skin of SKINS) expect(settingsPatchError({ skin })).toBeUndefined()
    expect(settingsPatchError({ skin: 'arara' })).toBeTruthy()
  })
})

describe('the look a workspace starts in', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

  it('is the keyboard on a new install, and paper on one from before the looks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tucano-skins-'))
    dirs.push(dir)
    const db = new Db(join(dir, 'tucano.db'))
    // Nothing chosen: what an install from before the looks has.
    expect(db.getSettings({} as never).skin ?? DEFAULT_SKIN).toBe('papel')
    expect(NEW_INSTALL_SKIN).toBe('plik')
    initializeWorkspace(db, {})
    expect(db.getSettings({} as never).skin).toBe(NEW_INSTALL_SKIN)
    db.close()
  })
})
