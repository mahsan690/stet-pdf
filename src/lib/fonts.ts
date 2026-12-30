import catalog from './font-catalog.json'
import type { DocFont, TextStyle } from '../engine/types.ts'

export type Variant = 'r' | 'i' | 'b' | 'bi'
export const FAMILIES = catalog as { id: string; label: string; kind: string; styles: Variant[] }[]
export const docFonts = new Map<string, DocFont & { face: FontFace }>()

export const ligatures = new Map<number, string>()
/** Ligatures only exist in the font they came from; anywhere else they become plain letters. */
export const spell = (t: string, font = '') => {
  const has = docFonts.get(font)?.chars
  return /[\ue000-\uf8ff\ufb00-\ufb06]/.test(t) ? [...t].map((c) => { const cp = c.codePointAt(0)!; return has?.includes(cp) ? c : (ligatures.get(cp) ?? c) }).join('') : t
}

const loading = new Map<string, Promise<unknown>>()
const variantOf = (id: string, bold: boolean, italic: boolean): Variant => {
  const want = ((bold ? 'b' : '') + (italic ? 'i' : '') || 'r') as Variant
  const has = FAMILIES.find((f) => f.id === id)?.styles ?? ['r']
  return has.includes(want) ? want : bold && has.includes('b') ? 'b' : 'r'
}
export function loadLib(id: string, bold = false, italic = false): Promise<unknown> {
  const v = variantOf(id, bold, italic)
  const k = `${id}-${v}`
  if (!loading.has(k)) {
    const face = new FontFace(`lib-${id}`, `url(/fonts/${k}.ttf)`, { weight: v.includes('b') ? '700' : '400', style: v.includes('i') ? 'italic' : 'normal' })
    loading.set(k, face.load().then((f) => document.fonts.add(f)))
  }
  return loading.get(k)!
}
let strut: Promise<unknown> | null = null
export const loadStrut = () => (strut ??= new FontFace('StetStrut', 'url(/fonts/strut.otf)').load().then((f) => document.fonts.add(f)))

export async function addDocFonts(fonts: DocFont[]) {
  await Promise.all(fonts.map(async (f) => {
    const face = new FontFace(cssFamily(f.id), f.data, { weight: f.bold ? '700' : '400', style: f.italic ? 'italic' : 'normal' })
    try { await face.load() } catch { return }
    const old = docFonts.get(f.id)
    document.fonts.add(face)
    if (old) document.fonts.delete(old.face)
    docFonts.set(f.id, { ...f, face })
  }))
}
export function clearDocFonts() { for (const f of docFonts.values()) document.fonts.delete(f.face); docFonts.clear() }

export const cssFamily = (id: string) => (id.startsWith('doc:') ? `doc-${id.slice(4)}` : `lib-${id.slice(4)}`)
export const fontStack = (s: TextStyle) => `"${cssFamily(s.font)}", "lib-${s.fallback}", "lib-arimo", sans-serif`

/** Everything a style may need on screen: its own font and the family that fills in missing letters. */
export async function ensure(styles: TextStyle[]) {
  const jobs: Promise<unknown>[] = [loadStrut(), loadLib('arimo')]
  for (const s of styles) {
    if (s.font.startsWith('lib:')) jobs.push(loadLib(s.font.slice(4), s.bold, s.italic))
    jobs.push(loadLib(s.fallback, s.bold, s.italic))
  }
  await Promise.all(jobs.map((j) => j.catch(() => undefined)))
}

/** Bold/italic can only change by moving to a full family, since the PDF holds just the cut it used. */
export function restyle(s: TextStyle, patch: Partial<TextStyle>): TextStyle {
  const next = { ...s, ...patch }
  if (patch.size && next.k) next.k = (next.k * patch.size) / s.size
  if (patch.size && next.r) next.r = (next.r * patch.size) / s.size
  if (patch.font?.startsWith('lib:')) { next.fallback = patch.font.slice(4); next.ls = 0; next.ws = 0 }
  if (patch.font?.startsWith('doc:')) {
    const d = docFonts.get(patch.font)
    if (d) { next.bold = d.bold; next.italic = d.italic; next.fallback = d.fallback; next.ls = 0; next.ws = 0 }
  } else if (s.font.startsWith('doc:') && ((patch.bold !== undefined && patch.bold !== s.bold) || (patch.italic !== undefined && patch.italic !== s.italic))) {
    // prefer the document's own bold or italic when it has one
    const me = docFonts.get(s.font)
    const twin = [...docFonts.values()].find((d) => me && d.id !== me.id && d.label === me.label && d.bold === next.bold && d.italic === next.italic && d.chars.length > 80)
    next.font = twin ? twin.id : `lib:${s.fallback}`
    next.ls = 0
  }
  if (next.font !== s.font) delete next.k
  return next
}
