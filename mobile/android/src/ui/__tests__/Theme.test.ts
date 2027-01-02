import { readdirSync, readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { lerp, Theme } from '../Theme'

vi.mock('react-native', () => ({}))
vi.mock('expo-font', () => ({}))
vi.mock('../IconFont', () => ({ MaterialIconsRound: { font: {} } }))
vi.mock('@expo-google-fonts/nunito', () => ({
  Nunito_400Regular: 0, Nunito_500Medium: 0, Nunito_600SemiBold: 0,
  Nunito_700Bold: 0, Nunito_800ExtraBold: 0, Nunito_900Black: 0,
}))

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(one: string, other: string) {
  const [dim, bright] = [luminance(one), luminance(other)].sort((a, b) => a - b)
  return (bright + 0.05) / (dim + 0.05)
}

test.each(['light', 'dark'] as const)('small hints stay readable in the %s palette', mode => {
  const palette = Theme[mode]
  for (const surface of ['bg', 'panel', 'raised', 'chip', 'sunk'] as const) {
    expect(contrast(palette.text3, palette[surface]), surface).toBeGreaterThanOrEqual(4.5)
  }
})

// Nothing here runs the iPhone's app, so its colors come from its source, and from both sources how much of its own color
// a tag or a small button has under its text.
const source = (file: string) => readFileSync(new URL(`../../../../${file}`, import.meta.url), 'utf-8')

const iphone: Record<'light' | 'dark', Record<string, string>> = { light: {}, dark: {} }
for (const [, name, light, dark] of source('ios/Tucano/Theme.swift').matchAll(/ static let (\w+) = dynamic\(light: 0x(\w{6}), dark: 0x(\w{6})\)/g)) {
  const key = name === 'paper' ? 'bg' : name
  iphone.light[key] = `#${light.toLowerCase()}`
  iphone.dark[key] = `#${dark.toLowerCase()}`
}

const share = (found: RegExpExecArray | null) => Number(found?.[1])
const phones = {
  Android: {
    colors: Theme,
    tag: share(/function Pill\([\s\S]*?backgroundColor: alpha\(c, ([\d.]+)\)/.exec(source('android/src/ui/Design.tsx'))),
    button: share(/function SmallBordered\([\s\S]*?backgroundColor: alpha\(tint, ([\d.]+)\)/.exec(source('android/src/screens/Home.tsx'))),
    onButtons: ['danger', 'actionText'],
  },
  iPhone: {
    colors: iphone,
    tag: share(/struct Pill: View \{[\s\S]*?\.background\(color\.opacity\(([\d.]+)\)/.exec(source('ios/Tucano/Components.swift'))),
    // The system fills `.bordered` and doesn't say with how much of its color: a guess on the high side. A red one is on its red.
    button: 0.2,
    onButtons: ['actionText'],
  },
}

test.each([
  ['Android', 'light'], ['Android', 'dark'], ['iPhone', 'light'], ['iPhone', 'dark'],
] as const)('on %s, words in amber, green, red or orange read on the %s palette, in a tag and on a small button', (phone, mode) => {
  const { colors, tag, button, onButtons } = phones[phone]
  const palette = colors[mode] as Record<string, string>
  expect(tag, 'how much of its color a tag has').toBeGreaterThan(0)
  expect(button, 'how much of its color a small button has').toBeGreaterThan(0)
  const on = (color: string, surface: string, of = 0) => ({
    text: `${color} on ${surface}, over ${of} of itself`,
    contrast: contrast(palette[color], lerp(palette[surface], palette[color], of)),
  })
  const read = [
    ...['warn', 'good', 'danger', 'actionText'].flatMap(color => ['bg', 'panel', 'raised'].flatMap(s => [on(color, s), on(color, s, tag)])),
    ...['danger', 'actionText'].flatMap(color => ['chip', 'sunk', 'accentSoft'].map(s => on(color, s))),
    ...onButtons.flatMap(color => ['bg', 'panel'].map(s => on(color, s, button))),
  ]
  expect(read.filter(x => !(x.contrast >= 4.5))).toEqual([])
})

function hue(hex: string) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
  return (Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180) / Math.PI
}

test.each(['light', 'dark'] as const)('red, orange and amber stay apart in the %s palette', mode => {
  const { danger, actionText, warn } = Theme[mode]
  expect(hue(actionText) - hue(danger), 'from the red to the orange').toBeGreaterThanOrEqual(20)
  expect(hue(warn) - hue(actionText), 'from the orange to the amber').toBeGreaterThanOrEqual(13)
})

test.each(['light', 'dark'] as const)('the %s palette is the same on both phones', mode => {
  const android = Object.fromEntries(Object.entries(Theme[mode]).filter(([, value]) => typeof value === 'string'))
  // A screen's `.tint` colors its words, and its filled buttons take a deep shade of it.
  const tints = mode === 'light' ? { tint: android.actionText, tintFill: android.actionText } : { tint: android.accent, tintFill: android.actionFill }
  expect(iphone[mode]).toEqual({ ...android, ...tints })
})

function screens(folder: string) {
  const files = readdirSync(new URL(`../../../../${folder}`, import.meta.url), { recursive: true, encoding: 'utf-8' })
    .filter(file => /\.(tsx|swift)$/.test(file) && !file.includes('__'))
  expect(files.length).toBeGreaterThan(20)
  return files.map(file => ({ file, text: source(`${folder}/${file}`) }))
}

/** From the first brace at or after `at` to the one that closes it. */
function block(text: string, at: number) {
  const start = text.indexOf('{', at)
  let end = start
  for (let open = 0; end < text.length; end++) {
    if (text[end] === '{') open++
    else if (text[end] === '}' && --open === 0) break
  }
  return text.slice(start, end + 1)
}

interface Written { what: string; fill: string; ink?: string; box?: string }
const found = (folder: string, way: RegExp): Written[] =>
  screens(folder).flatMap(({ file, text }) => [...text.matchAll(way)].map(({ groups }) => ({ what: groups?.what ?? file, fill: groups?.fill ?? '', ink: groups?.ink, box: groups?.box })))

/** A sign on a round color, or on one of two: another while it listens. When only what listens is in white, only that color counts. */
const signs = (folder: string, way: RegExp): Written[] =>
  screens(folder).flatMap(({ file, text }) => [...text.matchAll(way)].flatMap(({ groups }) => {
    const fills = [...groups!.fill.matchAll(/\b(?:T|Theme)\.(\w+)/g)].map(([, fill]) => ({ what: file, fill }))
    return groups!.ink.includes('listening') ? fills.slice(0, 1) : fills
  }))

// What each app writes in white on one of its colors. On the iPhone a swipe's word is the system's, and no color can be asked
// for it, so it's the button that has to be deep. A button without a color of its own gets the system's red or gray: no `fill`.
const inWhite = {
  Android: {
    swipes: found('android/src/screens', /(?:new YouSwipe\(|\btitle: )t\('(?<what>[^']+)'\), (?:icon: )?[\w.]+, (?:color: )?T\.(?<fill>\w+), (?:run:|\(\) =>)/g),
    marks: signs('android/src', /backgroundColor: (?<fill>(?:(?:dictation\.)?listening \? T\.\w+ : )?T\.\w+)\b(?!\()[^<]*>\s*(?:<Animated\.View [^>]*>\s*)?(?:\{\w+ \? (?:<\w+[^>]*\/> : )?)?<Icon name=[^\n]*? color=(?<ink>"#ffffff"|\{WHITE\}|\{listening \? '#ffffff')/g),
    buttons: [
      ...found('android/src', /\b(?:color|fill)=\{T\.(?<fill>\w+)\}\s+text=(?:"#ffffff"|\{WHITE\})/g),
      ...found('android/src', /const fill = (?:color \?\?|prominent \?) T\.(?<fill>\w+)/g),
      ...found('android/src', /<BigButton\b(?![^>]*\stext=)[^>]*\scolor=\{T\.(?<fill>\w+)\}/g),
    ],
    counts: found('android/src', /backgroundColor: T\.(?<fill>\w+),[^<]*>\s*<Text [^\n]*color: '#ffffff'/gi),
    mine: found('android/src', /color="#ffffff"\s+links="#ffffff"\s+quiet="#ffffff"\s+(?:boxes=\{T\.(?<box>\w+)\}\s+)?style=\{\[\{ backgroundColor: T\.(?<fill>\w+),/g),
    day: found('android/src/screens', /backgroundColor: on \? T\.(?<fill>\w+) : T\.bg\b[^\n]*\n\s*>\n\s*<Text [^\n]*color: on \? '#ffffff'/g),
    // Before it's far enough to count, the row's color lets the paper through: this is how much of it stays.
    dragging: share(/backgroundColor: past \? shown\.color : alpha\(shown\.color, ([\d.]+)\)/.exec(source('android/src/screens/YouForms.tsx'))),
  },
  iPhone: {
    // `onDelete` makes the system's own red button, and takes no color.
    swipes: [...found('ios/Tucano', /\.(?<what>onDelete)\b/g), ...screens('ios/Tucano').flatMap(({ text }) => [...text.matchAll(/\.swipeActions\b/g)].flatMap(({ index }) => {
      const here = block(text, index)
      const elsewhere = /^\{ ([a-z]\w*)\(/.exec(here)
      const buttons = elsewhere ? block(text, text.indexOf(`func ${elsewhere[1]}(`)) : here
      return [...buttons.matchAll(/\bButton\("(?<what>[^"]+)"(?<rest>[^\n]*)/g)]
        .map(({ groups }) => ({ what: groups!.what, fill: /\.tint\(Theme\.(\w+)\)/.exec(groups!.rest)?.[1] ?? '' }))
    }))],
    marks: signs('ios/Tucano', /\.foregroundStyle\((?<ink>\.white|dictation\.listening \? \.white : Theme\.text)\)\s*\.frame\([^)]*\)\s*\.background\((?<fill>[^\n]*?), in: Circle\(\)\)/g),
    buttons: [
      ...found('ios/Tucano', /SoftButtonStyle\(color: Theme\.(?<fill>\w+), text: \.white\)/g),
      ...found('ios/Tucano', /var color: Color = Theme\.(?<fill>\w+)\n\s*var text: Color = \.white/g),
      ...found('ios/Tucano', /BigButtonStyle\(color: Theme\.(?<fill>\w+)\)/g),
      // The system fills these with the `.tint` they get, and writes in white unless the words have a color of their own.
      ...found('ios/Tucano', /(?:\.foregroundStyle\([^\n]*\bTheme\.(?<ink>\w+)\) \}\s*)?\.buttonStyle\(\.borderedProminent\)(?:\.tint\(Theme\.(?<fill>\w+)\))?/g),
    ],
    counts: found('ios/Tucano', /\bText\([^\n]*\.foregroundStyle\(\.white\)[^\n]*\n[^\n]*\n\s*\.background\(Theme\.(?<fill>\w+), in: Capsule\(\)\)/g),
    mine: found('ios/Tucano', /MarkdownView\(text: text, links: \.white, quiet: \.white(?:, boxes: Theme\.(?<box>\w+))?\)\s*\.foregroundStyle\(\.white\)\s*\.padding[^\n]*\s*\.background\(Theme\.(?<fill>\w+), in: Bubble\(mine: true/g),
    day: found('ios/Tucano', /\.foregroundStyle\(on \? \.white : [^\n]*\n\s*\.background\(on \? Theme\.(?<fill>\w+) :/g),
    dragging: 1,
  },
}

test.each([
  ['Android', 'light'], ['Android', 'dark'], ['iPhone', 'light'], ['iPhone', 'dark'],
] as const)('on %s, what is white on a color of the %s palette reads: a button, your message, a count, a swipe, a mark, the chosen day', (phone, mode) => {
  const { swipes, marks, buttons, counts, mine, day, dragging } = inWhite[phone]
  const palette = phones[phone].colors[mode] as Record<string, string>
  const read = ({ what, fill, ink }: Written, least: number, under = palette[fill]) =>
    ({ what, fill, least, contrast: under ? contrast(ink ? palette[ink] : '#ffffff', under) : 0 })
  expect(swipes.length, 'swipes seen').toBeGreaterThan(5)
  expect(marks.length, 'marks seen').toBeGreaterThan(10)
  expect(buttons.length, 'filled buttons seen').toBeGreaterThan(8)
  expect(counts, 'what waits in Today, and what wasn\'t read in a conversation').toHaveLength(2)
  expect(mine, 'the message of who writes, all of it in white').toHaveLength(1)
  expect(day, 'the day of a routine').toHaveLength(1)
  expect(dragging, 'how much of its color a swipe has on the way').toBeGreaterThan(0)
  const all = [
    ...[...swipes, ...day, ...buttons, ...counts, ...mine].map(one => read(one, 4.5)),
    ...swipes.flatMap(one => ['panel', 'bg'].map(s => read(one, 4.5, palette[one.fill] && lerp(palette[s], palette[one.fill], dragging)))),
    ...marks.map(one => read(one, 3)),
  ]
  expect(all.filter(x => !(x.contrast >= x.least))).toEqual([])
})

// Code and tables have a box under them. In a reply it's of the paper's or the panel's color, where white words don't read in the light.
test.each([
  ['Android', 'light'], ['Android', 'dark'], ['iPhone', 'light'], ['iPhone', 'dark'],
] as const)('on %s, code and tables in your message read on the %s palette, in a box seen on its orange', (phone, mode) => {
  const palette = phones[phone].colors[mode] as Record<string, string>
  const [{ fill, box }] = inWhite[phone].mine
  expect(box, 'a box of its own').toBeDefined()
  expect(contrast('#ffffff', palette[box!]), 'the words').toBeGreaterThanOrEqual(4.5)
  expect(contrast(palette[box!], palette[fill]), 'the box').toBeGreaterThanOrEqual(1.5)
})

// A quote and a list's marks are softer than the rest of a reply. In your own message they would be lost on its orange, and so
// would the line under a table's head on its box.
test.each([
  ['Android', source('android/src/screens/TalkText.tsx'), [/const q = quiet \?\? /, /const m = quiet \?\? /, /color: m \}\]\}>\{block\.number/, /color: q, /,
    /const b = boxes \?\? alpha\(T\.bg, 0\.6\);/, /case 'code':(?:(?!\bcase )[\s\S])*backgroundColor: b, /, /case 'table':(?:(?!\bcase )[\s\S])*backgroundColor: b, /,
    /fontFamily: mono, color: c, /, /color: c, width: 140 /,
    /const line = quiet \?\? T\.border;/, /case 'table':(?:(?!\bcase )[\s\S])*ri === 0 \? <View style=\{\{[^}]*backgroundColor: line /,
  ]],
  ['iPhone', source('ios/Tucano/Components.swift'), [/"•"\)\.foregroundStyle\(quiet \?\? /, /case \.quote[^\n]*\n[^\n]*\.foregroundStyle\(quiet \?\? /,
    /case \.code(?:(?!\bcase )[\s\S])*\.background\(boxes \?\? Theme\.bg, /, /case \.table(?:(?!\bcase )[\s\S])*\.background\(boxes \?\? Theme\.bg, /,
    /case \.table(?:(?!\bcase )[\s\S])*i == 0 \{ Divider\(\)\.overlay\(quiet \?\? Color\.clear\) \}/,
    /case \.rule:\s*Divider\(\)\.overlay\(quiet \?\? Color\.clear\)/, /\bvar quiet: Color\?\n/,
    // The words have no color of their own: they take the bubble's.
    /Text\(t\)\.textStyle\(style\.plus\(-3\), design: \.monospaced\)\.padding\(12\)/, /inline\(cell\)\.textStyle\([^\n]*\.regular\) \} \}/,
  ]],
] as const)('on %s, a quote, the marks of a list, code and tables take the colors their bubble asks for, and in a reply the usual ones', (_phone, text, ways) => {
  expect(ways.filter(way => !way.test(text))).toEqual([])
})

// The iPhone's system draws a line across a message, in a gray that lets what is under it through: lost on the orange.
test.each([
  ['Android', 'light'], ['Android', 'dark'], ['iPhone', 'light'], ['iPhone', 'dark'],
] as const)('on %s, a line across your message is seen on its orange in the %s palette', (phone, mode) => {
  const palette = phones[phone].colors[mode] as Record<string, string>
  const [{ fill }] = inWhite[phone].mine
  const systems = mode === 'light' ? lerp(palette[fill], '#3c3c43', 0.29) : lerp(palette[fill], '#545458', 0.6)
  const line = {
    Android: palette[/case 'rule':\s*return <View [^>]*backgroundColor: T\.(\w+) /.exec(source('android/src/screens/TalkText.tsx'))?.[1] ?? ''],
    iPhone: /case \.rule:\s*Divider\(\)\.overlay\(quiet \?\? /.test(source('ios/Tucano/Components.swift')) ? '#ffffff' : systems,
  }[phone]
  expect(contrast(line, palette[fill])).toBeGreaterThanOrEqual(3)
})

// What is white in your message would be lost on the paper of a reply, of someone else's message or of the wiki.
test('on iPhone, only your own message asks for its soft parts in white', () => {
  expect(found('ios/Tucano', /\bMarkdownView\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*?\bquiet: (?<fill>[\w.]+)/g)).toEqual([expect.objectContaining({ what: 'Chat.swift', fill: '.white' })])
})

const agents = ['sky', 'indigo', 'violet', 'rose', 'amber', 'green', 'teal', 'graphite']
test('a done sign reads on any color of an agent, and stays white where white reads', () => {
  const steps = [0, 51, 102, 153, 204, 255].map(x => x.toString(16).padStart(2, '0'))
  const own = steps.flatMap(r => steps.flatMap(g => steps.map(b => `#${r}${g}${b}`)))
  const read = [...agents.map(name => Theme.agent(name)), ...own].map(on => ({ on, ink: Theme.ink(on), contrast: contrast(Theme.ink(on), on) }))
  expect(read.filter(x => x.contrast < 3)).toEqual([])
  expect(agents.filter(name => Theme.ink(Theme.agent(name)) !== '#ffffff')).toEqual(['sky', 'amber'])

  // The iPhone's rule is `whiteReads`, tested in its Core.
  expect(source('ios/Tucano/Theme.swift')).toContain(`return whiteReads(on: v) ? .white : Color(hex: 0x${Theme.light.text.slice(1).toUpperCase()})`)
  const done = [
    ...found('android/src', /backgroundColor: T\.(?<fill>agent\(plan\.color\)),[^<]*>\s*<Icon name=\{Icons\.Check\}[^\n]* color=\{T\.inkOn\(T\.agent\(plan\.color\)\)\}/g),
    ...found('ios/Tucano', /"checkmark"\)[^\n]*\.foregroundStyle\(Theme\.ink\(on: Theme\.hex\(plan\.color\)\)\)\s*\.frame\([^)]*\)\.background\(Theme\.(?<fill>agent\(plan\.color\)), in: Circle\(\)\)/g),
  ]
  expect(done.map(({ what }) => what).sort()).toEqual(['FirstAgent.swift', 'screens/StartFirstAgent.tsx'])
})

test('a swipe has the same color on both phones', () => {
  const each = (swipes: Written[]) => [...new Set(swipes.map(({ what, fill }) => `${what}: ${fill}`))].sort()
  expect(each(inWhite.iPhone.swipes)).toEqual(each(inWhite.Android.swipes))
})

// The brand's orange is for what isn't read: icons, dots, fills. Words take `actionText`. These are the ways a color gets to
// words: their style, the piece that writes them and its default, a link, a function that gives the color of a tag.
test.each([
  ['Android', 'android/src', [
    /\bcolor: ?[^,}\n]*T\.accent\b/g, /<\w*(?:Pill|Button|Bordered|Action|Text)\b[^>]*T\.accent\b/g,
    /\binline\([^)]*T\.accent\b/g, /\b(?:color|tint|links) \?\? T\.accent\b/g, /(?:return|:) T\.accent;/g,
    /\b(?:trailing|access)Color=\{[^}]*T\.accent\b/g,
  ]],
  ['iPhone', 'ios/Tucano', [
    /\.tint\([^)]*Theme\.accent\b/g, /\bPill\(.*Theme\.accent\b/g, /\blinks: Color = Theme\.accent\b/g, /\?\? Theme\.accent\b|: Theme\.accent \}/g,
    /\b(?:Text|Label|Button)\(.*(?:\n\s*\..*)*?\s*\.foregroundStyle\([^)]*(?:Theme\.accent|\.red|\.orange)\b/g,
    /\b(?:text|color): Theme\.accent\b/g,
  ]],
])('on %s, no words are in the orange of icons and fills', (_phone, folder, ways) => {
  const written = screens(folder).flatMap(({ file, text }) => ways.flatMap(way => [...text.matchAll(way)].map(found => `${file}: ${found[0].slice(-80)}`)))
  expect(written).toEqual([])
})

// In a menu, a question or a swipe the system draws the whole button, and one with an icon is of a menu or a swipe. On the
// screen itself the system's red is pale on the light paper. Only a button that says its words in the call is seen here.
test('on iPhone, a button on the screen that erases is a `DangerButton`', () => {
  const systems = /confirmationDialog|\.alert\(|swipeActions|contextMenu|\bMenu\b/
  const pale = screens('ios/Tucano').flatMap(({ file, text }) => {
    const lines = text.split('\n')
    return lines.flatMap((line, at) => {
      if (!/\bButton\("(?:[^"\\]|\\.)*", role: \.destructive/.test(line)) return []
      const around = [line]
      let depth = line.search(/\S/)
      for (let i = at; i >= 0 && depth > 4; i--) {
        const here = lines[i].search(/\S/)
        if (here < 0 || here >= depth) continue
        depth = here
        around.push(lines[i])
      }
      return systems.test(around.join('\n')) ? [] : [`${file}:${at + 1}`]
    })
  })
  expect(pale).toEqual([])
})
