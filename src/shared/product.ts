// The product's own manifest (config/product.json): the name people see when no server says
// otherwise, its icons and the project it builds on. Renaming the product is one edit there.
// Nothing technical comes from here: the app's id, its data folder, its keychain entry and its link
// scheme are config/identity.json's (identity.ts), and with the cookie and the update channel they
// stay as they are whatever the name says.
import manifest from '../../config/product.json' with { type: 'json' }
import { safeOrigin } from './server-address'

export interface ProductManifest {
  displayName: string
  shortName: string
  // The server the desktop app opens on (https://popos.example.com); empty, and the app asks for one. A build for
  // one company sets it here or with POPOS_SERVER (docs/desktop-client.md).
  server: string
  // Paths from the repository's root. `web` and `favicon` live in src/renderer/public, so the web
  // build carries them under their own file name.
  icons: { app: string; web: string; favicon: string }
  basedOn: { name: string; license: string; url: string }
  // Who publishes the phone apps, for the people of a server that gives no contact or privacy policy of its own
  // (docs/branding.md#who-answers). Empty, and the app sends them nowhere. answerHours: within how many hours it promises
  // an answer, or 0 for no promise.
  publisher: { supportUrl: string; supportEmail: string; privacyUrl: string; answerHours: number }
}

export class ProductManifestError extends Error {
  constructor(readonly problems: string[]) {
    super(`config/product.json: ${problems.join('; ')}`)
  }
}

// Drawn as nothing, though Unicode counts some of these as letters or accents (U+3164, U+034F). The ones
// by number are in no class of it: three that only tell how to draw the ones beside them, and two blanks.
const HIDDEN = /[\u2D7F\u{1107F}\u{16FE4}\p{Default_Ignorable_Code_Point}\u{13441}\u{13442}]/gu

// A name a person reads: letters, digits, spaces and plain punctuation, nothing that draws markup,
// changes a line's direction or hides itself. The whole rule is in this one expression, for the `u`
// flag: src/server/web-shim.ts writes it into the page.
export const DISPLAY_NAME = new RegExp(String.raw`^(?!.*${HIDDEN.source})[\p{L}\p{N}][\p{L}\p{M}\p{N} .,&'’()+!·_-]*$`, 'u')

export function displayNameProblem(value: unknown, field: string, max: number): string | undefined {
  if (typeof value !== 'string') return `${field} must be text`
  // First, and by number: whoever wrote the name sees nothing wrong with it, nor with its length.
  const hidden = [...new Set(value.match(HIDDEN))].map((sign) => `U+${Number(sign.codePointAt(0)).toString(16).toUpperCase().padStart(4, '0')}`)
  if (hidden.length > 0) {
    return `${field} has hidden characters (${hidden.join(', ')}): write it again without them`
  }
  if (value !== value.trim()) return `${field} has spaces at its ends`
  if (!value) return `${field} is empty`
  if ([...value].length > max) return `${field} is longer than ${max} characters`
  if (!DISPLAY_NAME.test(value)) return `${field} has characters outside letters, digits, spaces and . , & ' ( ) + ! · _ -`
  return undefined
}

const PUBLIC_ICON = /^src\/renderer\/public\/[a-z0-9-]+\.png$/
const ICON = /^[a-z0-9_./-]+\.(png|icns)$/

// The addresses a publisher or a company gives for people to reach it: a page and an e-mail. A server checks those of its
// brand by the same rules (brand.ts), and the phone apps repeat them for what a server says (mobile/contact-cases.json).
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/u
export const safeEmail = (value: unknown): string | undefined => (typeof value === 'string' && value.length <= 254 && EMAIL.test(value) ? value : undefined)

// An https address with no credentials in it, at most 300 characters.
export function safeHttps(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 300 || /[\s"'<>\\`]/u.test(value)) {
    return undefined
  }
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.username === '' && url.password === '' && url.hostname !== '' ? url.href : undefined
  } catch {
    return undefined
  }
}

const MOST_HOURS = 720
const isPromise = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MOST_HOURS
const PUBLISHER_FIELDS = new Set(['supportUrl', 'supportEmail', 'privacyUrl', 'answerHours'])

// The phone apps read the address as it is written here, and take only one that needs no tidying.
function publisherPage(field: string, value: unknown, problems: string[]): string {
  const url = value === '' ? '' : safeHttps(value)
  if (url === undefined) {
    problems.push(`publisher.${field} must be empty or an https address without a user or password`)
  } else if (url !== value) {
    problems.push(`publisher.${field} must be written as ${url}`)
  }
  return url ?? ''
}

function parsePublisher(raw: unknown, problems: string[]): ProductManifest['publisher'] {
  const given: { supportUrl?: unknown; supportEmail?: unknown; privacyUrl?: unknown; answerHours?: unknown } = typeof raw === 'object' && raw !== null ? raw : {}
  const { supportEmail = '', answerHours = 0 } = given
  for (const key of Object.keys(given)) {
    if (!PUBLISHER_FIELDS.has(key)) {
      problems.push(`publisher.${key} is not a field of the product manifest`)
    }
  }
  const supportUrl = publisherPage('supportUrl', given.supportUrl ?? '', problems)
  const privacyUrl = publisherPage('privacyUrl', given.privacyUrl ?? '', problems)
  const email = supportEmail === '' ? '' : safeEmail(supportEmail)
  if (email === undefined) {
    problems.push('publisher.supportEmail must be empty or an e-mail address')
  }
  const hours = isPromise(answerHours) ? answerHours : undefined
  if (hours === undefined) {
    problems.push(`publisher.answerHours must be a whole number of hours, up to ${MOST_HOURS}, or 0 for no promise`)
  } else if (hours > 0 && supportUrl === '' && email === '') {
    problems.push('publisher.answerHours promises an answer, so it needs supportEmail or supportUrl')
  }
  return { supportUrl, supportEmail: email ?? '', privacyUrl, answerHours: hours ?? 0 }
}

export function parseProduct(raw: unknown): ProductManifest {
  const problems: string[] = []
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const known = new Set(['displayName', 'shortName', 'server', 'icons', 'basedOn', 'publisher'])
  for (const key of Object.keys(o)) if (!known.has(key)) problems.push(`${key} is not a field of the product manifest`)
  const name = displayNameProblem(o['displayName'], 'displayName', 40)
  if (name) problems.push(name)
  const short = displayNameProblem(o['shortName'], 'shortName', 12)
  if (short) problems.push(short)
  const { server = '' } = o
  const isAddress = typeof server === 'string' && (server === '' || safeOrigin(server) === server)
  if (!isAddress) {
    problems.push('server must be empty or an address like https://popos.example.com, with nothing after it')
  }
  const icons = (o['icons'] ?? {}) as Record<string, unknown>
  for (const key of ['app', 'web', 'favicon'] as const) {
    const path = icons[key]
    if (typeof path !== 'string' || !ICON.test(path) || path.includes('..')) problems.push(`icons.${key} must be a .png or .icns path in the repository`)
    else if (key !== 'app' && !PUBLIC_ICON.test(path)) problems.push(`icons.${key} must be a .png in src/renderer/public`)
  }
  const based = (o['basedOn'] ?? {}) as Record<string, unknown>
  if (typeof based['name'] !== 'string' || !based['name'] || typeof based['license'] !== 'string' || !based['license'] || typeof based['url'] !== 'string' || !/^https:\/\/[^\s"<>]+$/.test(based['url']))
    problems.push('basedOn needs the name, license and https address of the project this builds on')
  const { publisher: given } = o
  const publisher = parsePublisher(given, problems)
  if (problems.length) throw new ProductManifestError(problems)
  return {
    displayName: o['displayName'] as string,
    shortName: o['shortName'] as string,
    server: typeof server === 'string' ? server : '',
    icons: { app: icons['app'] as string, web: icons['web'] as string, favicon: icons['favicon'] as string },
    basedOn: { name: based['name'] as string, license: based['license'] as string, url: based['url'] as string },
    publisher
  }
}

export const PRODUCT: ProductManifest = parseProduct(manifest)

// The file name a public icon is served under by the web build (src/renderer/public/x.png → x.png).
export const publicIconName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
