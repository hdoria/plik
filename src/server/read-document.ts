// One file or link. The server uses the public page reader's guarded fetch.
import { DestinationError, safeFetch } from '../core/safe-fetch'
import { extractFile, extractPublicPage, extractZipAttachment } from '../core/wiki-extract'
import { L, langOf, setLang } from '../shared/lang'
import type { ReadRequest } from './document-reader'
import { readOne } from './reader-process'
import { publicAddress } from '../shared/public-address'

const isAsked = (request: unknown): request is ReadRequest => typeof request === 'object' && request !== null && ('url' in request || 'name' in request)

// `turn`: waited for between downloading a page and opening it.
export async function read(request: ReadRequest, turn?: (listing?: string) => Promise<void>): Promise<unknown> {
  if ('url' in request) {
    const { url, destinations } = request
    const led = new Set<string>()
    const went = ({ origin }: URL): void => {
      led.add(origin)
    }
    try {
      // The same addresses a connector may reach.
      const page = await extractPublicPage(url, safeFetch({ blocked: (ip) => !publicAddress(ip), standardPortsOnly: true, destinations, went }), turn)
      return { ...page, led: [...led] }
    } catch (error) {
      if (error instanceof DestinationError) {
        return { blocked: error.place }
      }
      throw error
    }
  }
  const { name, data } = request
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  if (request.zipAttachment === true && name === 'file.zip') {
    try {
      return await extractZipAttachment(bytes, turn)
    } catch (error) {
      const size = [L('core.wikiExtract.thisFileIsTooBigInsideTo'), L('core.zip.thatZipIsTooBigZip64AndTucano')]
      return error instanceof Error && size.includes(error.message) ? error.message : L('core.zip.thatZipFileIsCorruptedOr')
    }
  }
  return extractFile(name, bytes)
}

// The server's language, for what the reader writes by itself: a page's number, a sheet's days, that a text was cut.
setLang(langOf(process.env.TUCANO_LOCALE))
// Only document-reader.ts starts this file, and says what to read.
void readOne(async (request, turn) => isAsked(request) ? await read(request, turn) : undefined)
