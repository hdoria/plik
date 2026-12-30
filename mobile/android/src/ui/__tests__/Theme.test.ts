import { readFileSync } from 'node:fs'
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

// The iPhone's screens have no tests, so its colors come from its source, and from both sources how much of its own
// color a tag has under its text.
const source = (file: string) => readFileSync(new URL(`../../../../${file}`, import.meta.url), 'utf-8')

const iphone: Record<'light' | 'dark', Record<string, string>> = { light: {}, dark: {} }
for (const [, name, light, dark] of source('ios/Tucano/Theme.swift').matchAll(/ static let (\w+) = dynamic\(light: 0x(\w{6}), dark: 0x(\w{6})\)/g)) {
  const key = name === 'paper' ? 'bg' : name
  iphone.light[key] = `#${light.toLowerCase()}`
  iphone.dark[key] = `#${dark.toLowerCase()}`
}

const phones = {
  Android: { colors: Theme, tag: /function Pill\([\s\S]*?backgroundColor: alpha\(c, ([\d.]+)\)/.exec(source('android/src/ui/Design.tsx')) },
  iPhone: { colors: iphone, tag: /struct Pill: View \{[\s\S]*?\.background\(color\.opacity\(([\d.]+)\)/.exec(source('ios/Tucano/Components.swift')) },
}

test.each([
  ['Android', 'light'], ['Android', 'dark'], ['iPhone', 'light'], ['iPhone', 'dark'],
] as const)('on %s, a notice in amber or green reads on the %s palette, and inside a tag', (phone, mode) => {
  const palette = phones[phone].colors[mode] as Record<string, string>
  const tint = Number(phones[phone].tag?.[1])
  expect(tint, 'how much of its color a tag has').toBeGreaterThan(0)
  const read = ['warn', 'good'].flatMap(color => ['bg', 'panel', 'raised'].flatMap(surface => [
    { text: `${color} on ${surface}`, contrast: contrast(palette[color], palette[surface]) },
    { text: `${color} in a tag on ${surface}`, contrast: contrast(palette[color], lerp(palette[surface], palette[color], tint)) },
  ]))
  expect(read.filter(x => !(x.contrast >= 4.5))).toEqual([])
})

test.each(['light', 'dark'] as const)('the %s palette is the same on both phones', mode => {
  const android = Object.entries(Theme[mode]).filter(([, value]) => typeof value === 'string')
  expect(iphone[mode]).toEqual(Object.fromEntries(android))
})
