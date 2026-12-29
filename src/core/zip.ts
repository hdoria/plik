// Reads a .zip without a library: the central directory for the list, then only the entries asked for,
// stored or deflated. Nothing is written to disk (extractZip, below, is the one that does). Each entry has a cap, checked before inflating, so a
// small file that claims to unpack into gigabytes is refused. No ZIP64 (files over 4 GB), no encryption:
// an encrypted file is never read, only named in `locked`.
import { isUtf8 } from 'node:buffer'
import { closeSync, fstatSync, mkdirSync, openSync, readSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'
import { L } from '../shared/lang'

export interface ZipEntry {
  name: string
  size: number // uncompressed
  compressed: number
  crc: number
  method: number // 0 stored, 8 deflate
  offset: number // of its local header
  // A link or another non-regular file.
  special?: boolean
}

export interface Zip {
  entries: Map<string, ZipEntry>
  locked: ZipEntry[] // files protected by a password: listed, never in `entries`, never read
  // The entry's bytes; undefined when it isn't there. Throws over `max` bytes.
  read(name: string, max: number): Buffer | undefined
  close(): void
}

type At = (offset: number, length: number) => Buffer

const EOCD = 0x06054b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50
const MAX_ENTRIES = 100_000

const broken = (): Error => new Error(L('core.zip.thatZipFileIsCorruptedOr'))

const flagged = (flags: number, mask: number): boolean => (flags & mask) !== 0

// Many ZIP producers omit the UTF-8 flag. Prefer valid UTF-8, then the Western DOS
// code page used by Explorer. Apply the same decoding to both names before comparing.
const DOS_HIGH = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00AD±‗¾¶§÷¸°¨·¹³²■\u00A0'
function entryName(raw: Buffer, flags: number, attachment: boolean): string {
  if (!attachment) {
    return raw.toString(flagged(flags, 0x8_00) ? 'utf-8' : 'latin1')
  }
  if (flagged(flags, 0x8_00) || isUtf8(raw)) {
    return raw.toString('utf-8')
  }
  return Array.from(raw, (byte) => byte < 128 ? String.fromCodePoint(byte) : DOS_HIGH.charAt(byte - 128)).join('')
}

// A ZIP sent for reading is untrusted. A local header must describe the very
// entry selected from the directory, including the name that passed the path check.
function checkLocal(z: ZipEntry, head: Buffer, at: At): void {
  const flags = head.readUInt16LE(6)
  const local = entryName(at(z.offset + 30, head.readUInt16LE(26)), flags, true)
  if (z.special === true || local !== z.name || head.readUInt16LE(8) !== z.method) {
    throw broken()
  }
}

function checkDirectory(end: Buffer, e: number, offset: number, length: number, count: number, limit: number): void {
  if (count > limit) {
    throw new Error(L('core.wikiExtract.thisFileIsTooBigInsideTo'))
  }
  if (end.readUInt32LE(e + 4) !== 0 || end.readUInt16LE(e + 8) !== count || e + 22 + end.readUInt16LE(e + 20) !== end.length || offset !== length) {
    throw broken()
  }
}

const folder = (name: string, strict: boolean): boolean => name.endsWith('/') || (strict && name.endsWith('\\'))

function directory(at: At, dirOffset: number, dirSize: number, count: number, strict: boolean): Pick<Zip, 'entries' | 'locked'> {
  const dir = at(dirOffset, dirSize)
  const names = new Set<string>()
  const entries = new Map<string, ZipEntry>()
  const locked: ZipEntry[] = []
  let p = 0
  for (let i = 0; i < count; i++) {
    if (p + 46 > dir.length || dir.readUInt32LE(p) !== CENTRAL) throw broken()
    const flags = dir.readUInt16LE(p + 8)
    const method = dir.readUInt16LE(p + 10)
    const crc = dir.readUInt32LE(p + 16)
    const compressed = dir.readUInt32LE(p + 20)
    const usize = dir.readUInt32LE(p + 24)
    const nameLen = dir.readUInt16LE(p + 28)
    const extraLen = dir.readUInt16LE(p + 30)
    const commentLen = dir.readUInt16LE(p + 32)
    const offset = dir.readUInt32LE(p + 42)
    const rawName = dir.subarray(p + 46, p + 46 + nameLen)
    const name = entryName(rawName, flags, strict)
    const attributes = dir.readUInt32LE(p + 38)
    const type = attributes >>> 28
    const special = (type !== 0 && type !== 8) || flagged(attributes, 0x4_00)
    p += 46 + nameLen + extraLen + commentLen
    if (strict && (p > dir.length || nameLen === 0 || names.has(name))) {
      throw broken()
    }
    if (folder(name, strict)) continue
    let encrypted = flagged(flags, 0x41)
    if (strict) {
      names.add(name)
      if (offset + 30 <= dirOffset) {
        encrypted ||= flagged(at(offset + 6, 2).readUInt16LE(0), 0x41)
      }
    }
    const entry = { name, size: usize, compressed, crc, method, offset, ...(special && strict ? { special } : {}) }
    if (encrypted) locked.push(entry) // encrypted: never read
    else entries.set(name, entry)
  }
  if (strict && p !== dir.length) {
    throw broken()
  }
  return { entries, locked }
}

function open(size: number, at: At, close: () => void, attachmentLimit?: number): Zip {
  // The end record is in the last 22 bytes, or before a comment of up to 64 KB.
  const tail = Math.min(size, 22 + 0xffff)
  const end = at(size - tail, tail)
  let e = -1
  for (let i = end.length - 22; i >= 0; i--) if (end.readUInt32LE(i) === EOCD) { e = i; break }
  if (e < 0) throw broken()
  const count = end.readUInt16LE(e + 10)
  const dirSize = end.readUInt32LE(e + 12)
  const dirOffset = end.readUInt32LE(e + 16)
  if (count === 0xffff || dirOffset === 0xffffffff) throw new Error(L('core.zip.thatZipIsTooBigZip64AndTucano'))
  if (count > MAX_ENTRIES || dirOffset + dirSize > size) throw broken()
  const strict = attachmentLimit !== undefined
  if (strict) {
    checkDirectory(end, e, dirOffset + dirSize, size - tail + e, count, attachmentLimit)
  }
  const { entries, locked } = directory(at, dirOffset, dirSize, count, strict)
  return {
    entries,
    locked,
    read(name, max) {
      const z = entries.get(name)
      if (!z) return undefined
      if (z.size > max) throw new Error(L('core.zip.nameIsOverTheSizeTucanoReads', { name }))
      const head = at(z.offset, 30)
      if (head.length !== 30 || head.readUInt32LE(0) !== LOCAL) throw broken()
      const start = z.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
      if (start + z.compressed > (strict ? dirOffset : size)) throw broken()
      if (strict) {
        checkLocal(z, head, at)
      }
      if (z.method === 0 && z.compressed !== z.size) throw broken()
      if (z.method !== 0 && z.method !== 8) throw new Error(L('core.zip.nameUsesACompressionTucano', { name }))
      const raw = at(start, z.compressed)
      let data: Buffer
      try {
        data = z.method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(1, z.size) })
      } catch {
        throw broken()
      }
      if (data.length !== z.size || crc32(data) !== z.crc) throw broken()
      return data
    },
    close
  }
}

export function zipFromBuffer(buf: Buffer, attachmentLimit?: number): Zip {
  return open(buf.length, (o, n) => buf.subarray(o, o + n), () => {}, attachmentLimit)
}

// Reads only the parts it needs, so a big export (with the agents' files) isn't loaded whole.
export function zipFromFile(path: string): Zip {
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    const at: At = (o, n) => {
      const b = Buffer.alloc(n)
      let got = 0
      while (got < n) {
        const r = readSync(fd, b, got, n - got, o + got)
        if (r === 0) break
        got += r
      }
      return b.subarray(0, got)
    }
    return open(size, at, () => closeSync(fd))
  } catch (e) {
    closeSync(fd)
    throw e
  }
}

// A whole .zip into a folder (a vault sent from another computer): only plain relative paths
// (never absolute, never "..", never macOS's __MACOSX copies), each file and the total capped.
// A single folder at the top, as zipping a folder makes, becomes the root. Returns that root.
export function extractZip(zip: Zip, to: string, caps = { file: 50 * 1024 * 1024, total: 1024 * 1024 * 1024 }): string {
  let total = 0
  const tops = new Set<string>()
  for (const e of zip.entries.values()) {
    const name = e.name.replace(/\\/g, '/')
    if (name.endsWith('/') || name.startsWith('__MACOSX/') || /(^|\/)\.DS_Store$/.test(name)) continue
    const parts = name.split('/')
    if (isAbsolute(name) || /^[A-Za-z]:/.test(name) || parts.some((p) => p === '..' || p === '')) throw new Error(L('core.zip.zipHasAPathItCantName', { name }))
    total += e.size
    if (total > caps.total) throw new Error(L('core.zip.zipIsTooBigOver1GbUnpacked'))
    const data = zip.read(e.name, caps.file)
    if (!data) continue
    const file = join(to, ...parts)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
    tops.add(parts.length > 1 ? parts[0]! : '')
  }
  return tops.size === 1 && !tops.has('') ? join(to, [...tops][0]!) : to
}
