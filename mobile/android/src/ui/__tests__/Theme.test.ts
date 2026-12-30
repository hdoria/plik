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
    // The system fills `.bordered` and doesn't say with how much: a guess on the high side. Its red there is the system's too.
    button: 0.18,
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

// The brand's orange is for what isn't read: icons, dots, fills. Words take `actionText`.
test.each([
  ['Android', 'android/src', /\bcolor: ?T\.accent\b|<Pill\b[^>]*T\.accent\b|\binline\([^)]*T\.accent\b|\blinks \?\? T\.accent\b/g],
  ['iPhone', 'ios/Tucano', /\.tint\([^)]*Theme\.accent\b|\bPill\(.*Theme\.accent\b|\blinks: Color = Theme\.accent\b|\b(?:Text|Label)\(.*(?:\n\s*\..*)*?\s*\.foregroundStyle\([^)]*Theme\.accent\b/g],
])('on %s, no words are in the orange of icons and fills', (_phone, folder, words) => {
  const files = readdirSync(new URL(`../../../../${folder}`, import.meta.url), { recursive: true, encoding: 'utf-8' })
    .filter(file => /\.(tsx|swift)$/.test(file) && !file.includes('__'))
  expect(files.length).toBeGreaterThan(20)
  expect(files.flatMap(file => [...source(`${folder}/${file}`).matchAll(words)].map(found => `${file}: ${found[0].slice(-80)}`))).toEqual([])
})
