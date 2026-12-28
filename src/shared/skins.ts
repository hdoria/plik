// The looks Completo can wear: each has its colors, light and dark (renderer/src/skins.css), and, but for
// 'papel', a drawing over the sidebar (renderer/src/components/Landscape.tsx).
export const SKINS = ['plik', 'mata', 'praia', 'ipe', 'sertao', 'serra', 'cidade', 'olinda', 'papel', 'delta', 'popcode'] as const
export type Skin = (typeof SKINS)[number]
export const isSkin = (value: unknown): value is Skin => SKINS.some((skin) => skin === value)

// What a new install starts in, and what one from before the looks existed keeps until the person picks.
export const NEW_INSTALL_SKIN: Skin = 'plik'
export const DEFAULT_SKIN: Skin = 'papel'

export const THEMES = ['system', 'light', 'dark'] as const
export type Theme = (typeof THEMES)[number]
export const isTheme = (value: unknown): value is Theme => THEMES.some((theme) => theme === value)
