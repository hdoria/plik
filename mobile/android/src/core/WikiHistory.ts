import type { WikiVersion } from './Models'

export async function wikiHistory(read: () => Promise<WikiVersion[]>): Promise<WikiVersion[] | null> {
  try {
    return [...(await read())].sort((a, b) => b.at - a.at)
  } catch {
    return null
  }
}
