// The looks of Completo: each has every color, on its light and its dark side, and what is read over
// each color stays readable. Reads skins.css as text: the colors are plain hex in light-dark().
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Db } from '../src/core/db'
import { isPersonalSetting } from '../src/core/policy-people'
import { initializeWorkspace } from '../src/core/seed'
import { settingsPatchError } from '../src/core/settings-patch'
import { brandVars, defaultBrand } from '../src/shared/brand'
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
  // The board says the color of its page and of its cards by a name, for the background and for what passes for it.
  const value = new RegExp(`^  (?:${property}(?:-color)?|--bd-page|--bd-card): (?<value>[^;]+);`, 'mu').exec(rule?.split('\n}')[0] ?? '')?.groups?.value ?? ''
  const names = [...value.matchAll(/var\(--(?<name>[\w-]+)\)/gu)].map((m) => m.groups!.name!)
  expect(names, `${property} of ${selector} in ${file}`).not.toStrictEqual([])
  return names
}

// What a rule declares. The first with that selector counts: styles.css goes back to :root further down for other things.
function declared([file, selector]: Rule): Record<string, string> {
  const [, rule] = readFileSync(join(import.meta.dirname, '..', 'src/renderer/src', file), 'utf-8').split(`\n${selector} {`)
  expect(rule, `${selector} is in ${file}`).toBeDefined()
  return Object.fromEntries([...rule!.slice(0, rule!.indexOf('}')).replaceAll(/\/\*[\s\S]*?\*\//gu, '').matchAll(/(?<name>[\w-]+): (?<value>[^;]+);/gu)].map((m) => [m.groups!.name!, m.groups!.value!]))
}
// What a value comes to, followed from variable to variable as the page does, and the color that is.
function follow(value: string, vars: Record<string, string>): string {
  const { name, otherwise } = /^var\((?<name>--[\w-]+)(?:, (?<otherwise>.+))?\)$/u.exec(value)?.groups ?? {}
  return name === undefined ? value : follow(vars[name] ?? otherwise ?? `nothing sets ${name}`, vars)
}
function colorOf(value: string, vars: Record<string, string>): string {
  const color = follow(value, vars)
  const mixed = /^color-mix\(in srgb, (?<ink>.+) (?<part>\d+)%, (?<other>var\(--[\w-]+\))\)$/u.exec(color)?.groups
  if (mixed) { return mix(colorOf(mixed.ink!, vars), Number(mixed.part) / 100, colorOf(mixed.other!, vars)) }
  expect(color).toMatch(/^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/u)
  return color.length === 4 ? color.replaceAll(/[0-9a-f]/gu, '$&$&') : color
}
// What is seen where a background is over a color: the background, or that color through it when it is a tint or none.
function shownOver(background: string, under: string, vars: Record<string, string>): string {
  const value = follow(background, vars)
  if (value === 'none' || value === 'transparent') { return under }
  const rgba = /^rgba?\((?<rgb>\d+,? \d+,? \d+)(?:,| \/) (?<part>[\d.]+)\)$/u.exec(value)?.groups
  if (rgba) { return mix(`#${rgba.rgb!.split(/,? /u).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`, Number(rgba.part), under) }
  const tint = /^color-mix\(in srgb, (?<color>.+) (?<part>\d+)%, transparent\)$/u.exec(value)?.groups
  return tint ? mix(colorOf(tint.color!, vars), Number(tint.part) / 100, under) : colorOf(value, vars)
}

// All that the page can be dressed in: a look, a company's color over the plain one, or none, as in the introduction.
// The companies are made up: one's color is too pale to read on the light side and too deep on the dark one, another's comes
// out just at the limit when it is made to read, another's reads on the page and not on a tint of itself, and the plain one's
// reads on both. The stark one is black on white and white on black: its soft color takes the most from gray words over it.
// With no company, the plain look wears the product's own colors in the same way.
const OWN = defaultBrand().theme
const COMPANIES = { edge: { dark: '#111111', light: '#00c2d1' }, faint: { dark: '#16306b', light: '#ffd400' }, own: { dark: OWN.dark!.accent!, light: OWN.light!.accent! }, plain: { dark: '#7fb2ff', light: '#1b53a6' }, stark: { dark: '#ffffff', light: '#000000' }, tinted: { dark: '#c07ca5', light: '#e30613' } } as const
const EVERY_LOOK = declared(['skins.css', ":root[data-skin]:not([data-skin='desktop'])[data-skin]"])
const PAPER = declared(['skins.css', ":root[data-skin='papel'][data-skin][data-skin][data-skin]"])
const NO_LOOK = { dark: declared(['styles.css', ":root[data-theme='dark']"]), light: declared(['styles.css', ':root']) }
// Of a value with one for each side, the one of this side.
const onSide = (value: string, side: Side): string => /^light-dark\((?<light>.+), (?<dark>[^,]+)\)$/u.exec(value)?.groups?.[side] ?? value
const inLook = (skin: Skin, side: Side): Record<string, string> => {
  const set = { ...NO_LOOK.light, ...NO_LOOK[side], ...EVERY_LOOK, ...declared(['skins.css', `.skin-tile[data-skin='${skin}']`]), ...(skin === 'papel' ? PAPER : {}) }
  return Object.fromEntries(Object.entries(set).map(([name, value]) => [name, onSide(value, side)]))
}
// What a company writes in over its color: brand.json is refused when that is under 3:1 (src/shared/brand.ts).
const lettersOver = (accent: string): string => contrast('#ffffff', accent) >= 3 ? '#ffffff' : '#111111'
const inCompany = (company: keyof typeof COMPANIES, side: Side): Record<string, string> => ({ ...inLook(DEFAULT_SKIN, side), ...brandVars({ [side]: { accent: COMPANIES[company][side], accentText: lettersOver(COMPANIES[company][side]) } }, side) })
// Leve and the introduction wear a company's color too, and keep a warning of their own.
const inCompanyWithNoLook = (company: keyof typeof COMPANIES, side: Side): Record<string, string> => ({ ...NO_LOOK.light, ...NO_LOOK[side], ...brandVars({ [side]: { accent: COMPANIES[company][side], accentText: lettersOver(COMPANIES[company][side]) } }, side) })
const ON_A_DARK_SYSTEM = declared(['styles.css', "  :root:not([data-theme='light'])"])
const DRESSED = [...(['light', 'dark'] as const).flatMap((side) => [
  ...SKINS.map((skin) => ({ look: true, of: `${skin} ${side}`, vars: inLook(skin, side) })),
  { look: true, of: `a faint company ${side}`, vars: inCompany('faint', side) },
  { look: true, of: `an edge company ${side}`, vars: inCompany('edge', side) },
  { look: true, of: `a plain company ${side}`, vars: inCompany('plain', side) },
  { look: true, of: `a tinted company ${side}`, vars: inCompany('tinted', side) },
  { look: false, of: `no look ${side}`, vars: { ...NO_LOOK.light, ...NO_LOOK[side] } },
  { look: false, of: `no look, in the color of another company, ${side}`, vars: inCompanyWithNoLook('faint', side) }
]), { look: false, of: 'no look on a dark system', vars: { ...NO_LOOK.light, ...ON_A_DARK_SYSTEM } }]

// Every rule of the pages, as it is written. leve.css is another face, with colors of its own.
const rulesOf = (face: 'app' | 'leve') => readdirSync(join(import.meta.dirname, '..', 'src/renderer/src')).filter((file) => file.endsWith('.css') && file.startsWith('leve') === (face === 'leve')).flatMap((file) => {
  const text = readFileSync(join(import.meta.dirname, '..', 'src/renderer/src', file), 'utf-8').replaceAll(/\/\*[\s\S]*?\*\//gu, '')
  return [...text.matchAll(/(?<selector>[^{};]+)\{(?<body>[^{}]*)\}/gu)].map(({ groups }) => ({
    of: groups!.selector!.trim().replaceAll(/\s+/gu, ' '),
    set: Object.fromEntries([...groups!.body!.matchAll(/(?<name>[\w-]+): (?<value>[^;]+?)(?: !important)?;/gu)].map((m) => [m.groups!.name!, m.groups!.value!])) as Record<string, string | undefined>
  }))
})
const RULES = rulesOf('app')
// The tones a company's color is read in (src/shared/brand.ts). In a look all of them are its accent.
const TEXT_TONE = /var\(--(?:toast|link)-ink\b/u
const ICON_TONE = 'var(--icon-ink, var(--accent))'
const TONE_ASK = declared(['styles.css', '.tone-ask'])['--tone']!
const WORN = [...DRESSED.filter(({ of }) => of.includes('company')), ...(['light', 'dark'] as const).flatMap((side) => [
  { look: true, of: `a stark company ${side}`, vars: inCompany('stark', side) },
  { look: true, of: `the product's own color ${side}`, vars: inCompany('own', side) },
  { look: false, of: `no look, in the product's own color, ${side}`, vars: inCompanyWithNoLook('own', side) }
])]
const COMPANY = WORN.filter(({ look }) => look)

// What draws a line: around something, beside it, under it, or a box so thin that it is one.
const LINE = /^(?:outline|border)(?:-|$)|^(?:box-shadow|stroke|fill|filter|text-decoration(?:-color)?|--focus-ring)$/u
const THIN = /^[1-3]px$/u
// A company's color as it came: its accent, which Leve has by another name, or its button's.
const BARE = /(?<!--icon-ink, )var\(--(?:accent|lv-go|primary)\)/u
// A line that is only an ornament may keep the company's color as it came:
const isOrnament = (of: string, { background }: (typeof RULES)[number]['set'], name: string): boolean =>
  // the edge of something filled with that same color, which has to go with the fill,
  (name !== 'background' && background !== undefined && BARE.test(background) && background.startsWith('var(')) ||
  // and what lights up under the pointer, which already shows where the person is.
  of.split(', ').every((one) => one.includes(':hover')) ||
  // The tile of a look wears the accent of that look, which the rings above are measured in, and never a company's.
  of === ".looks__side .skins__one[aria-checked='true'] .skin-tile"
// So may a softened one: it goes along with words, or with a background, that say the same.
const unsoftened = (value: string): string => value.replaceAll(/color-mix\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/gu, '')
// What a rule is about, without the state it is in: a box is made thin in one rule and painted in another.
const aboutOf = (of: string): string[] => of.split(', ').map((one) => one.replaceAll(/\.is-[\w-]+|:(?!:)[\w-]+(?:\([^)]*\))?/gu, '').replace(/^.* (?=\S*\.\S*$)/u, ''))
const linesOf = (rules: typeof RULES) => {
  const thin = new Set(rules.filter(({ set }) => [set.height, set.width].some((side) => THIN.test(side ?? ''))).flatMap(({ of }) => aboutOf(of)))
  return rules.flatMap(({ of, set }) => Object.entries(set).filter(([name]) => LINE.test(name) || (name === 'background' && aboutOf(of).some((one) => thin.has(one)))).map(([name, value]) => ({ name, of, set, value: value! })))
}
const DRAWN = linesOf([...RULES, ...rulesOf('leve')])

// The covers of the store with something to press on them: pale on both sides, and the one of ink, which is a plate.
const COVERS = [...readFileSync(join(import.meta.dirname, '..', 'src/renderer/src/store.css'), 'utf-8').matchAll(/^\.lj-t-(?<tint>\w+) \{ --g: (?<ground>[^;]+);/gmu)].map(({ groups }) => ({ ground: groups!.ground!, tint: groups!.tint! }))

// What is dark on both sides and has something to press on it.
const PLATES: Rule[] = [['styles.css', '.coach__card'], ['styles.css', '.lightbox'], ['calls.css', '.call-preview__picture']]

// Whether a part of a selector, a span or only classes, is about something with these classes.
const fits = (part: string, classes: string[]): boolean =>
  /^(?:span|(?:span)?(?:\.[\w-]+)+)$/u.test(part) && part.split('.').slice(1).every((name) => classes.includes(name))
// What a property of a span comes to, from its classes and those of what it is in: of the rules that are about it, the
// strongest, as the page picks. A rule for a state these classes don't name is left out.
function winner(property: string, own: string[], around: string[][], look: boolean): string {
  let [won, most] = ['none', -1]
  for (const { of, set } of RULES) {
    const value = set[property]
    for (const one of value === undefined ? [] : of.split(/, (?![^(]*\))/u)) {
      const parts = one.replaceAll(/:not\(\.[\w-]+\)/gu, '').replace(/^:root\[data-skin\] /u, '').split(/ (?:> )?/u)
      const weight = (one.match(/\.[\w-]+|\[|:root/gu) ?? []).length * 100 + (/(?:^| )span/u.test(one) ? 1 : 0)
      const ruled = fits(parts.at(-1)!, own) && parts.slice(0, -1).every((part) => around.some((classes) => fits(part, classes)))
      if (ruled && weight >= most && (look || !one.startsWith(':root'))) { [won, most] = [value!, weight] }
    }
  }
  return won
}

// The bar on the left has the page's names with colors of its own, given to it as they are on the page.
const inBar = (page: Record<string, string>): Record<string, string> => {
  const settled = Object.fromEntries(Object.entries(page).map(([name, value]) => [name, follow(value, page)]))
  return { ...settled, ...Object.fromEntries(Object.entries(declared(['styles.css', '.sidebar'])).map(([name, value]) => [name, follow(value, settled)])) }
}
// "Studying" and "In test", beside an agent's name in the bar: what is behind them, and their color there.
const LABEL = '.nav-item__studying'
const LABELS = DRESSED.filter(({ look }) => look).map(({ of, vars }) => {
  const bar = inBar(vars)
  const under = colorOf('var(--bar)', bar)
  const own = RULES.find((rule) => rule.of === `:root[data-skin='${of.split(' ')[0]}'] .nav-item.is-active ${LABEL}`)
  const { color } = RULES.find((rule) => rule.of === LABEL)!.set
  const rows = [['the bar', 'none', color!], ['the pointer', declared(['styles.css', '.nav-item:hover']).background!, color!], ['the agent that is open', declared(['styles.css', '.sidebar .nav-item.is-active']).background!, own?.set.color ?? color!]] as const
  return { of, rows: rows.map(([where, background, ink]) => ({ box: shownOver(background, under, bar), ink: colorOf(ink, bar), where })), was: colorOf('var(--toast-ink)', vars) }
})
// What shows through a color is a level off on some screens, as they round it.
const aLevelOff = (color: string): string[] => [-1, 0, 1].map((by) => color.replaceAll(/[0-9a-f]{2}/gu, (level) => Math.min(255, Math.max(0, Number.parseInt(level, 16) + by)).toString(16).padStart(2, '0')))
// The green of what went well and the red of what failed, where something is written in them, and all it can be over: the
// rule's own background, the one it gets under the pointer, and the soft color of the same hue, which may be another rule's.
const HUE = /var\(--(?<hue>ok|danger)\b/u
const POINTED = /:hover(?::not\(:focus-visible\))?$/u
// What a rule is for, without what the pointer and the keyboard do to it.
const atRest = (of: string): string[] => of.split(', ').map((one) => one.replaceAll(/:(?:hover|active|focus-visible|not\(:disabled\))/gu, ''))
const PAGE_BOXES = ['--panel', '--bg', '--field', '--bubble', '--ticket', '--ticket-pale', '--toast-bg']
const inPage = (vars: Record<string, string>): Record<string, string> => ({ ...declared(['skins.css', ':root']), ...vars })
const SAID_IN_A_HUE = RULES.flatMap(({ of, set: { background = 'none', color = '' } }) => {
  const hue = HUE.exec(color)?.groups?.hue
  const pointed = RULES.filter((rule) => rule.set.color === undefined && rule.of.split(', ').some((one) => POINTED.test(one) && of.split(', ').includes(one.replace(POINTED, '')))).flatMap(({ set }) => set.background ?? [])
  return hue === undefined ? [] : [...new Set(['none', background, `var(--${hue}-soft)`, ...pointed])].map((shade) => ({ color, of, shade }))
})
// White is white on both sides, and the page's own colors are pale on the dark one. So white goes only over a color that is
// deep on both, and what is drawn over the accent or a green is in the tone that turns with it: --accent-text, --panel, or
// --i-card where the introduction and the missions have colors of their own.
const WHITE = new Set(['#fff', 'var(--on-solid)'])
const TURNS = new Set(['var(--accent)', 'var(--i-ok)', 'var(--ok)'])
const rootOf = (side: Side): Record<string, string> => Object.fromEntries(RULES.filter(({ of }) => of === ':root' || (side === 'dark' && of === ":root[data-theme='dark']")).flatMap(({ set }) => Object.entries(set).map(([name, value]) => [name, value!])))
// What one rule draws over what another fills: [the mark, all that is behind it].
const DRAWN_APART: [mark: string, behind: string[]][] = [
  ['.bd-ck path', ['.bd-ck circle', '.bd-res.stopped .bd-ck circle']],
  ['.intro-check path', ['.intro-check circle']],
  ['.menu__item.is-danger:hover .icon', ['.menu__item.is-danger:hover']],
  ['.steps-list li.is-done .steps-list__check::after', ['.steps-list li.is-done .steps-list__check']]
]
// Where white is over what is not a color of the page, the same on both sides:
const WHITE_ELSEWHERE = new Set([
  // the color a person gave an agent or a sector,
  '.onb-template__icon', '.org-card__head', '.org-sector__mark', '.org-zone__name', '.screen__cursor svg', '.screen__name',
  // the color of a service, or of a subject of the settings,
  '.ai-accounts__mark', '.intro-mark', '.settings-tile', '.yt-card__glyph',
  // and a dark veil over a picture or a screen.
  '.composer__image-x', '.gallery__more', '.screen__status', '.workspace-manager__pic-edit', '.yt-card__title, .yt-card__fallback'
])
// What is written in color on a dark plate: the store's banner and the balloons of the tour.
const ON_A_PLATE: Rule[] = [['store.css', '.lj-t-ink .lj-cover__eyebrow'], ['styles.css', '.coach__kicker'], ['styles.css', '.coach__skip']]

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
    const weak = ['.wk-ro', '.pill-pick__btn'].flatMap((of) => {
      const { background, color } = declared(['styles.css', of])
      return DRESSED.map(({ of: who, vars }) => {
        const set = { ...vars, '--tone': TONE_ASK }
        return { got: contrast(colorOf(color!, set), shownOver(background!, colorOf('var(--panel)', set), set)), of: `${who}: ${of}` }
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
    const { color: label } = declared(['styles.css', '.wk-ro'])
    for (const side of ['light', 'dark'] as const) {
      for (const tone of ['var(--warn)', label!, TONE_ASK]) {
        expect(colorOf(tone, inCompanyWithNoLook('faint', side)), `${tone} with no look, ${side}`).toBe(NO_LOOK[side]['--warn'])
      }
      for (const skin of SKINS) {
        expect(colorOf('var(--warn)', inLook(skin, side)), `${skin} ${side}`).toBe(colors(skin, side).accent)
      }
      expect(colorOf('var(--warn)', inCompany('plain', side))).toBe(COMPANIES.plain[side])
    }
  })

  it("write and draw in a company's color only in the tones made to be read", () => {
    // Under the pointer, in the menu of the workspaces, these are over the color the company chose to be read with its own.
    const kept = ['.ws-menu__list .menu__item:hover .ws-menu__logo', '.ws-menu__list .menu__item:hover .ws-menu__box .icon']
    // An agent and a warning always have their own color, so what those fall back on is never seen.
    const bare = RULES.filter(({ set }) => /(?<!--(?:agent|icon-ink|link-ink|warn), )var\(--accent\)/u.test(set.color ?? '')).map(({ of }) => of)
    expect(bare, 'text is var(--toast-ink), or var(--link-ink, var(--toast-ink)) on the soft color, and an icon is var(--icon-ink, var(--accent))').toStrictEqual(kept)
    expect(readFileSync(join(import.meta.dirname, '..', 'src/renderer/src/components/Board.tsx'), 'utf-8'), 'the mark of what is being done').not.toMatch(/(?<!, )var\(--accent\)/u)
  })

  it("write in a company's color so that it reads, and draw its icons so that they show", () => {
    const seen = RULES.filter(({ set }) => set.color === ICON_TONE || TEXT_TONE.test(set.color ?? ''))
    expect(seen.filter(({ set }) => set.color === ICON_TONE).length).toBeGreaterThan(20)
    expect(seen.filter(({ set }) => set.color !== ICON_TONE).length).toBeGreaterThan(40)
    const weak = COMPANY.flatMap(({ of: who, vars }) => seen.flatMap(({ of, set: { background = 'none', color } }) => {
      const ink = colorOf(color!, vars)
      // What the pointer lights up is on a panel. The tones for the soft color are read on it too, whatever the rule paints.
      const boxes = background === 'var(--hover)' ? ['--panel'] : ['--panel', '--bg', '--field', '--bubble', '--ticket', '--ticket-pale']
      const shades = [background.startsWith('linear-gradient') ? 'none' : background, ...(/^var\(--(?:link|icon)-ink/u.test(color!) ? ['var(--accent-soft)'] : [])]
      return boxes.flatMap((box) => shades.map((shade) => ({ got: contrast(ink, shownOver(shade, colorOf(`var(${box})`, vars), vars)), least: color === ICON_TONE ? 3 : 4.5, of: `${who}: ${of}, ${shade} over ${box}` })))
    })).filter(({ got, least }) => !(got >= least))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it("say in a company's color what a person has to read, and what is over the background of another rule", () => {
    // [what is written, the rule with the background it is over]
    const said = [
      ['.question__label', '.question'],
      ['.org-card__state.is-live', '.org-card.is-over'],
      ['.notices__all, .notices__more', ':is(.notices__all, .notices__more):hover'],
      ...['.artifact-card__open', '.ask-strip__go', '.wiki-change__state--pending', '.wiki-diff__more'].map((of) => [of, '.artifact-card']),
      ...['.tag--agent', '.waiting-pill', '.step__decision.is-pending', ".select__option[aria-selected='true']"].map((of) => [of, of])
    ].map(([of, box]) => ({ background: RULES.find((rule) => rule.of === box && rule.set.background !== undefined)!.set.background!, color: RULES.find((rule) => rule.of === of && rule.set.color !== undefined)!.set.color!, of }))
    const weak = COMPANY.flatMap(({ of: who, vars }) => said.map(({ background, color, of }) => ({ got: contrast(colorOf(color, vars), shownOver(background, vars['--panel']!, vars)), of: `${who}: ${of}` }))).filter(({ got }) => !(got >= 4.5))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it("draw the line of the card a person is on, and the keyboard's, so that it shows in a company's color", () => {
    const boxes = [...new Set(BOARD.flatMap((box) => paintedWith(box, 'background')))]
    const lines = ['.bd :focus-visible', '.bd-card.focus:not('].map((of) => {
      const { outline, 'outline-color': color = outline!.replace('2px solid ', '') } = RULES.find((rule) => rule.of.startsWith(of) && rule.set.outline !== undefined)!.set
      return { color, of }
    })
    const weak = COMPANY.flatMap(({ of: who, vars }) => lines.flatMap(({ color, of }) => boxes.map((box) => ({ got: contrast(colorOf(color, vars), colorOf(`var(--${box})`, vars)), of: `${who}: ${of} over ${box}` })))).filter(({ got }) => !(got >= 3))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it("draw a line in a company's color only in the tone made to be seen", () => {
    expect(DRAWN.filter(({ value }) => value.includes(ICON_TONE)).length).toBeGreaterThan(120)
    const bare = DRAWN.filter(({ name, of, set, value }) => BARE.test(unsoftened(value)) && !isOrnament(of, set, name)).map(({ name, of }) => `${of}: ${name}`)
    expect(bare, 'a line that shows the keyboard, or that says something, is var(--icon-ink, var(--accent))').toStrictEqual([])
    // Softened, a line shows the keyboard only in a look: a company's color needs its tone there, or a line beside it that has it.
    const faint = DRAWN.filter(({ of, set, value }) => of.replaceAll(/:not\([^)]*\)/gu, '').includes(':focus') && BARE.test(value) && !BARE.test(unsoftened(value)) && !Object.values(set).some((one) => one!.includes('var(--icon-ink, '))).map(({ name, of }) => `${of}: ${name}`)
    expect(faint, 'so soft, a company\'s color does not show the keyboard').toStrictEqual([])
    const others: [of: string, name: string][] = [
      // Who is at work: the light that runs around their card on the board, and the bar that runs along it on the org chart.
      ['.bd-card.live::before', 'background'], ['.org-card__bar::after', 'background'],
      // The end of the line that says what time it is, in the week of the routines.
      ['.cal__now::before', 'background'],
      // In a look these show the keyboard softly. So soft, a company's color would not show it.
      ['.ask-review__row:focus-visible', 'box-shadow'], ['.sidebar-resize:focus-visible::after, .panel-resize:focus-visible::after', 'background']
    ]
    expect(others.filter(([of, name]) => RULES.find((rule) => rule.of === of)?.set[name]?.includes('var(--icon-ink, ') !== true).map(([of]) => of)).toStrictEqual([])
  })

  it("draw the keyboard's line, and those that say something, so that they show in a company's color on all they are over", () => {
    expect(COVERS.length).toBeGreaterThan(8)
    const weak = WORN.flatMap(({ look, of: who, vars: page }) => {
      const vars = inPage(page)
      const bar = inBar(vars)
      // The page, a window, a message and a card, with the soft color of what is chosen, or what the pointer lights up.
      const lit = look ? 'color-mix(in srgb, var(--text) 5%, transparent)' : 'var(--hover)'
      const onThePage = PAGE_BOXES.flatMap((box) => ['none', 'var(--accent-soft)', lit].map((shade) => ({ behind: shownOver(shade, colorOf(`var(${box})`, vars), vars), ink: colorOf(ICON_TONE, vars), where: `${shade} over ${box}` })))
      const inTheBar =['none', 'var(--bar-foot)', 'var(--bar-hover)', 'var(--bar-on)'].map((shade) => ({ behind: shownOver(shade, colorOf('var(--bar)', bar), bar), ink: colorOf(ICON_TONE, bar), where: `${shade} in the bar` }))
      // A plate is dark on both sides, and has a tone of its own.
      const plates = PLATES.map(([file, of]) => {
        const { '--icon-ink': own, background } = declared([file, of])
        return { behind: shownOver(background!, vars['--panel']!, vars), ink: colorOf(own ?? ICON_TONE, vars), where: of }
      })
      const covers = COVERS.map(({ ground, tint }) => {
        const { '--icon-ink': own } = declared(['store.css', tint === 'ink' ? '.lj-t-ink.lj-cover' : '.lj-cover'])
        return { behind: colorOf(ground, vars), ink: colorOf(own ?? ICON_TONE, vars), where: `the ${tint} cover` }
      })
      return [...onThePage, ...inTheBar, ...plates, ...covers].map(({ behind, ink, where }) => ({ got: contrast(ink, behind), of: `${who}: ${where}` }))
    }).filter(({ got }) => !(got >= 3))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it('say "Recommended" beside an option so that it reads there, chosen or not', () => {
    const label = ['tag', 'tag--agent', 'ask-option__tag']
    const places: { around: string[][]; label: string[]; of: string; onlyInALook?: boolean; option: string[] }[] = ['is-on', 'is-focus'].flatMap((state) => [
      { around: [['conversation'], ['ask', 'ask--steps'], ['ask-options']], label, of: `a question, ${state}`, option: ['ask-option', state] },
      { around: [['conversation'], ['ask', 'ticket'], ['ask-options']], label, of: `a request, ${state}`, onlyInALook: true, option: ['ask-option', state] },
      { around: [['wa-choices']], label: label.slice(0, 2), of: `WhatsApp, ${state}`, option: ['wa-choice', state] }
    ])
    const weak = WORN.flatMap(({ look, of: who, vars }) => places.filter(({ onlyInALook }) => look || onlyInALook !== true).map(({ around, label: own, of, option }) => {
      const row = shownOver(winner('background', option, around, look), colorOf('var(--panel)', vars), vars)
      const within = [...around, option]
      return { got: contrast(colorOf(winner('color', own, within, look), vars), shownOver(winner('background', own, within, look), row, vars)), of: `${who}: ${of}` }
    })).filter(({ got }) => !(got >= 4.5))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it('leave a look, and a company whose color already reads, in the color they had', () => {
    const tones = [...new Set(RULES.map(({ set }) => set.color ?? ''))].filter((color) => color === ICON_TONE || (TEXT_TONE.test(color) && color.startsWith('var(')))
    expect(tones.length).toBeGreaterThan(2)
    for (const side of ['light', 'dark'] as const) {
      for (const tone of tones) {
        for (const skin of SKINS) {
          expect(colorOf(tone, inLook(skin, side)), `${tone} in ${skin} ${side}`).toBe(colors(skin, side).accent)
        }
        expect(colorOf(tone, inCompany('plain', side)), `${tone} in a plain company ${side}`).toBe(COMPANIES.plain[side])
      }
    }
  })

  it('say that it went well and that it failed in a green and a red that read on everything they are over', () => {
    expect(new Set(SAID_IN_A_HUE.map(({ of }) => of)).size).toBeGreaterThan(120)
    // A look takes its dark side from either of these two: the one that is chosen, and the system's.
    const hues = ['--ok', '--ok-soft', '--danger', '--danger-soft']
    expect(hues.map((name) => ON_A_DARK_SYSTEM[name])).toStrictEqual(hues.map((name) => NO_LOOK.dark[name]))
    // Many rules, few ways to paint: each way is measured once, and named by the last rule that has it.
    const ways = [...new Map(SAID_IN_A_HUE.map((way) => [`${way.color} ${way.shade}`, way])).values()]
    const weak = DRESSED.map(({ of, vars }) => ({ of, vars: inPage(vars) })).flatMap(({ of: who, vars }) => ways.flatMap(({ color, of, shade }) => PAGE_BOXES.map((box) => ({ got: contrast(colorOf(color, vars), shownOver(shade, colorOf(`var(${box})`, vars), vars)), of: `${who}: ${of}, ${shade} over ${box}` })))).filter(({ got }) => !(got >= 4.5))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it('name what an agent may always do, and never, in a green and a red that read on a tint of themselves', () => {
    const { background, color } = declared(['styles.css', '.pill-pick__btn'])
    const weak = DRESSED.map(({ of, vars }) => ({ of, vars: inPage(vars) })).flatMap(({ of: who, vars }) => ['.tone-write', '.tone-never'].flatMap((of) => {
      const set = { ...vars, '--tone': RULES.find((rule) => rule.of === of)!.set['--tone']! }
      return ['--panel', '--bg', '--field'].map((box) => ({ got: contrast(colorOf(color!, set), shownOver(background!, colorOf(`var(${box})`, set), set)), of: `${who}: ${of} over ${box}` }))
    })).filter(({ got }) => !(got >= 4.5))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it('write in white only over the red that is made for it', () => {
    // The red that is read is a light one on the dark side, where white fades over it.
    const filled = RULES.filter(({ set }) => set.background === 'var(--danger-solid)' && set.color !== undefined)
    expect(filled.length).toBeGreaterThan(8)
    // Under the pointer and as it is pressed the white is still there, though the rule for that only changes what is behind.
    const white = new Set(filled.flatMap(({ of }) => atRest(of)))
    const faded = RULES.filter(({ of, set }) => {
      const behind = `${set.background ?? ''} ${set['background-color'] ?? ''}`
      return /var\(--danger\)/u.test(behind) && ((!behind.includes('transparent') && atRest(of).some((one) => white.has(one))) || ['#fff', 'var(--on-solid)'].includes(set.color ?? ''))
    })
    expect(faded.map(({ of }) => of)).toStrictEqual([])
    const weak = DRESSED.flatMap(({ of: who, vars }) => filled.map(({ of, set }) => ({ got: contrast(colorOf(set.color!, vars), colorOf(set.background!, vars)), of: `${who}: ${of}` }))).filter(({ got }) => !(got >= 4.5))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it('draw over the accent, a green and the red of white letters so that it shows, on both sides', () => {
    const inkOf = ({ border, color, stroke }: (typeof RULES)[number]['set']): string | undefined => color ?? stroke ?? border?.replace(/^\S+ solid /u, '')
    const fillOf = ({ background, 'background-color': color, fill }: (typeof RULES)[number]['set']): string => background ?? color ?? fill ?? 'none'
    const behindOf = (of: string): string => fillOf(RULES.find((rule) => rule.of === of && fillOf(rule.set) !== 'none')!.set)
    const inOne = RULES.filter(({ of, set: { color, stroke, ...set } }) => !WHITE_ELSEWHERE.has(of) && (TURNS.has(fillOf(set)) ? (color ?? stroke) !== undefined : WHITE.has(color ?? stroke ?? '') && fillOf(set).startsWith('var('))).map(({ of, set }) => ({ behind: fillOf(set), ink: inkOf(set)!, of }))
    const apart = DRAWN_APART.flatMap(([mark, behind]) => behind.map((of) => ({ behind: behindOf(of), ink: inkOf(RULES.find((rule) => rule.of === mark)!.set)!, of: mark })))
    const marks = [...inOne, ...apart]
    const named = new Set(marks.map(({ of }) => of))
    // What says that something is on, is done or is being shown.
    expect(['.access-box--on, .access-box--part', '.app-tile__check', '.call-switch.is-sharing', '.harness__check.is-on', '.member.is-on .member__check', '.mission.is-done .mission__check', '.screen__status--you'].filter((of) => !named.has(of))).toStrictEqual([])
    // White with nothing behind it in its own rule may be over anything, so it is named above with what it is over.
    expect(RULES.filter(({ of, set }) => WHITE.has(set.color ?? set.stroke ?? '') && !named.has(of) && !WHITE_ELSEWHERE.has(of)).map(({ of }) => of)).toStrictEqual([])
    expect(readFileSync(join(import.meta.dirname, '..', 'src/renderer/src/components/Board.tsx'), 'utf-8'), 'the mark of what is done').not.toMatch(/stroke="#fff"/u)
    const weak = [...DRESSED, ...WORN].flatMap(({ look, of: who, vars }) => {
      const set = { ...rootOf(who.includes('light') ? 'light' : 'dark'), ...inPage(vars) }
      // This one is read, and only in a look. A company's letters over its color are its own choice, from 3:1 up.
      return marks.map(({ behind, ink, of }) => ({ got: contrast(colorOf(ink, set), colorOf(behind, set)), least: look && of === '.screen__status--you' && !/company|product/u.test(who) ? 4.5 : 3, of: `${who}: ${of} over ${behind}` }))
    }).filter(({ got, least }) => !(got >= least))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it('keep whole the mark of an app that is already allowed, whose picture and name fade', () => {
    const faded = RULES.filter(({ of, set }) => of.includes('.app-tile') && set.opacity !== undefined).map(({ of }) => of)
    expect(faded).toStrictEqual(['.app-tile.is-given :is(.app-ic, .app-tile__name)'])
  })

  it('show in the bar, which is dark also on the light side, that an agent has just finished and that one is at its limit', () => {
    const dots = ['.working-dots.is-done i', '.pulse.is-done', '.dot--danger'].map((dot) => ({ color: (RULES.find(({ of }) => of.split(', ').includes(`.sidebar ${dot}`)) ?? RULES.find(({ of }) => of === dot))!.set.background!, dot }))
    const faint = DRESSED.flatMap(({ of: who, vars }) => {
      const bar = inBar(inPage(vars))
      const under = colorOf('var(--bar)', bar)
      const rows = [['the bar', 'none'], ['the foot of the bar', 'var(--bar-foot)'], ['the pointer', 'var(--bar-hover)'], ['the row that is open', 'var(--bar-on)']] as const
      return dots.flatMap(({ color, dot }) => rows.map(([where, shade]) => ({ got: contrast(colorOf(color, bar), shownOver(shade, under, bar)), of: `${who}: ${dot} over ${where}` })))
    }).filter(({ got }) => !(got >= 3))
    expect(faint.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it('say in the bar that a person is new, and thank for an answer, in a color that reads there', () => {
    const weak = DRESSED.flatMap(({ of: who, vars }) => {
      const bar = inBar(inPage(vars))
      const under = colorOf('var(--bar)', bar)
      return [['.person-item__new', 'the bar', 'none'], ['.person-item__new', 'the pointer', 'var(--bar-hover)'], ['.person-item__new', 'the person who is open', 'var(--bar-on)'], ['.survey--thanks', 'the bar', 'none']].map(([label, where, row]) => {
        const { background = 'none', color } = RULES.find(({ of }) => of === label)!.set
        const open = where === 'the person who is open' ? RULES.find(({ of }) => of === `:root[data-skin='${who.split(' ')[0]}'] .nav-item.is-active ${label}`) : undefined
        return { got: contrast(colorOf(open?.set.color ?? color!, bar), shownOver(background, shownOver(row!, under, bar), bar)), of: `${who}: ${label} over ${where}` }
      })
    }).filter(({ got }) => !(got >= 4.5))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it('say in the bar that an agent is studying or in test so that it reads, also under the pointer and when it is open', () => {
    const weak = LABELS.flatMap(({ of, rows }) => rows.map(({ box, ink, where }) => ({ got: Math.min(...(where === 'the pointer' ? aLevelOff(box) : [box]).map((behind) => contrast(ink, behind))), of: `${of}: over ${where}` }))).filter(({ got }) => !(got >= 4.5))
    expect(weak.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
  })

  it('leave those labels in the color they had where it already reads', () => {
    const kept = LABELS.flatMap(({ of, rows, was }) => {
      const read = rows.filter(({ box }) => contrast(was, box) >= 4.5)
      // A company's color is one for the whole bar, so it moves when it fades on any of the three.
      return of.includes('company') && read.length < rows.length ? [] : read.map(({ ink, where }) => ({ ink, of: `${of}: over ${where}`, was }))
    })
    expect(kept.length).toBeGreaterThan(30)
    expect(kept.filter(({ ink, was }) => ink !== was)).toStrictEqual([])
    const { color } = RULES.find(({ of }) => of === LABEL)!.set
    const bare = DRESSED.filter(({ look }) => !look).map(({ of, vars }) => ({ ink: colorOf(color!, { ...declared(['skins.css', ':root']), ...vars }), of, was: vars['--toast-ink'] }))
    expect(bare.filter(({ ink, was }) => ink !== was)).toStrictEqual([])
  })

  it('write over a dark plate so that it reads, in the color it had where it did', () => {
    const plate = declared(['styles.css', '.coach__card'])
    expect([plate.background, declared(['store.css', '.lj-t-ink'])['--g']]).toStrictEqual(['var(--ink)', 'var(--ink)'])
    const written = DRESSED.flatMap(({ look, of: who, vars }) => ON_A_PLATE.map((rule) => {
      const under = colorOf('var(--ink)', vars)
      const ink = colorOf(declared(rule).color!, vars)
      const was = look ? colorOf('var(--notice)', vars) : NO_LOOK.light['--ember']!
      return { got: contrast(ink, under), ink, of: `${who}: ${rule[1]}`, was, wasRead: contrast(was, under) >= 4.5 }
    }))
    expect(written.filter(({ got }) => !(got >= 4.5)).map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
    expect(written.filter(({ ink, was, wasRead }) => wasRead && ink !== was)).toStrictEqual([])
    expect(written.filter(({ wasRead }) => wasRead).length).toBeGreaterThan(60)
  })

  it('show the ring of the keyboard on the buttons of the tour, which are on a dark plate', () => {
    // The last rule for them, over the one they share with the missions and the introduction.
    const ring = RULES.findLast(({ of, set }) => of.split(', ').includes('.coach button:focus-visible') && (set['outline-color'] ?? set.outline) !== undefined)!.set
    const color = ring['outline-color'] ?? ring.outline!.replace('2px solid ', '')
    const orange = RULES.find(({ set }) => set['--i-accent'] !== undefined)!.set['--i-accent']!
    const faint = DRESSED.map(({ of, vars }) => ({ got: contrast(colorOf(color, { ...vars, '--i-accent': orange }), colorOf('var(--ink)', vars)), of })).filter(({ got }) => !(got >= 3))
    expect(faint.map(({ got, of }) => `${of} ${got.toFixed(2)}`)).toStrictEqual([])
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
