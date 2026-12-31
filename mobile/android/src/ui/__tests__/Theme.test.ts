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

// `actionText` too: it's what an iPhone screen's `.tint` fills a button with.
test('white words read on the red and on the oranges of the light palette', () => {
  const read = (['danger', 'action', 'actionText'] as const).map(fill => ({ fill, contrast: contrast('#ffffff', Theme.light[fill]) }))
  expect(read.filter(x => x.contrast < 4.5)).toEqual([])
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
  // `.tint` colors words on the light paper, and fills under white letters in the dark.
  expect(iphone[mode]).toEqual({ ...android, tint: mode === 'light' ? android.actionText : android.accent })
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

interface Written { what: string; fill: string }
const found = (folder: string, way: RegExp): Written[] =>
  screens(folder).flatMap(({ text }) => [...text.matchAll(way)].map(({ groups }) => ({ what: groups?.what ?? 'day', fill: groups?.fill ?? '' })))

// What each app writes in white on one of its colors. On the iPhone a swipe's word is the system's, and no color can be asked
// for it, so it's the button that has to be deep. A button without a color of its own gets the system's red or gray: no `fill`.
const inWhite = {
  Android: {
    swipes: found('android/src/screens', /(?:new YouSwipe\(|\btitle: )t\('(?<what>[^']+)'\), (?:icon: )?[\w.]+, (?:color: )?T\.(?<fill>\w+), (?:run:|\(\) =>)/g),
    marks: found('android/src/screens', /backgroundColor: T\.(?<fill>\w+),[^\n]*\n(?:\s*>\n)?\s*<Icon name=\{Icons\.(?<what>\w+)\}[^\n]* color="#ffffff"/g),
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
    marks: found('ios/Tucano', /Image\(systemName: "(?<what>[\w.]+)"\)[^\n]*\.foregroundStyle\(\.white\)\s*\.frame\([^)]*\)\.background\(Theme\.(?<fill>\w+), in: Circle\(\)\)/g),
    day: found('ios/Tucano', /\.foregroundStyle\(on \? \.white : [^\n]*\n\s*\.background\(on \? Theme\.(?<fill>\w+) :/g),
    dragging: 1,
  },
}

test.each([
  ['Android', 'light'], ['Android', 'dark'], ['iPhone', 'light'], ['iPhone', 'dark'],
] as const)('on %s, what is white on a color of the %s palette reads: a swipe, a mark, the chosen day', (phone, mode) => {
  const { swipes, marks, day, dragging } = inWhite[phone]
  const palette = phones[phone].colors[mode] as Record<string, string>
  const read = ({ what, fill }: Written, least: number, under = palette[fill]) => ({ what, fill, least, contrast: under ? contrast('#ffffff', under) : 0 })
  expect(swipes.length, 'swipes seen').toBeGreaterThan(5)
  expect(marks.length, 'marks seen').toBeGreaterThan(2)
  expect(day, 'the day of a routine').toHaveLength(1)
  expect(dragging, 'how much of its color a swipe has on the way').toBeGreaterThan(0)
  const all = [
    ...[...swipes, ...day].map(one => read(one, 4.5)),
    ...swipes.flatMap(one => ['panel', 'bg'].map(s => read(one, 4.5, palette[one.fill] && lerp(palette[s], palette[one.fill], dragging)))),
    ...marks.map(one => read(one, 3)),
  ]
  expect(all.filter(x => !(x.contrast >= x.least))).toEqual([])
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
