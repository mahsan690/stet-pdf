import * as mupdf from 'mupdf'
import opentype from 'opentype.js'
import { apply, mul, readOps } from './content.ts'
import type { DocFont, Matrix } from './types.ts'

const UPM = 4096

type Cmd =
  | { type: 'M' | 'L'; x: number; y: number }
  | { type: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { type: 'Z' }

/** MuPDF writes glyph outlines as absolute SVG path data in em units, y up. */
function parsePath(d: string): Cmd[] {
  const out: Cmd[] = []
  let x = 0, y = 0
  for (const seg of d.match(/[A-Za-z][^A-Za-z]*/g) ?? []) {
    const c = seg[0]
    const v = (seg.slice(1).match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? []).map(Number)
    if (c === 'Z' || c === 'z') { out.push({ type: 'Z' }); continue }
    if (c === 'M' || c === 'L') for (let i = 0; i + 1 < v.length; i += 2) out.push({ type: i ? 'L' : c, x: (x = v[i]), y: (y = v[i + 1]) })
    if (c === 'H') for (const n of v) out.push({ type: 'L', x: (x = n), y })
    if (c === 'V') for (const n of v) out.push({ type: 'L', x, y: (y = n) })
    if (c === 'C') for (let i = 0; i + 5 < v.length; i += 6) out.push({ type: 'C', x1: v[i], y1: v[i + 1], x2: v[i + 2], y2: v[i + 3], x: (x = v[i + 4]), y: (y = v[i + 5]) })
    if (c === 'Q') for (let i = 0; i + 3 < v.length; i += 4) {
      const [qx, qy, ex, ey] = [v[i], v[i + 1], v[i + 2], v[i + 3]]
      out.push({ type: 'C', x1: x + (2 / 3) * (qx - x), y1: y + (2 / 3) * (qy - y), x2: ex + (2 / 3) * (qx - ex), y2: ey + (2 / 3) * (qy - ey), x: ex, y: ey })
      x = ex; y = ey
    }
  }
  return out
}

/** Outlines for a set of glyph ids of one font. */
export function outlines(font: mupdf.Font, gids: number[]): Map<number, string> {
  const res = new Map<number, string>()
  if (!gids.length) return res
  const text = new mupdf.Text()
  gids.forEach((g, i) => text.showGlyph(font, [10, 0, 0, -10, 12 * i, 20], g, 65 + (i % 20), 0))
  const buf = new mupdf.Buffer()
  const writer = new mupdf.DocumentWriter(buf, 'svg', 'text=path')
  const dev = writer.beginPage([0, 0, 12 * gids.length + 20, 40])
  dev.fillText(text, [1, 0, 0, 1, 0, 0], mupdf.ColorSpace.DeviceRGB, [0, 0, 0], 1)
  writer.endPage()
  writer.close()
  for (const m of buf.asString().matchAll(/<path id="font_\d+_(\d+)" d="([^"]*)"/g)) res.set(+m[1], m[2])
  return res
}

/**
 * Type 3 glyphs are little drawings instead of a font file; Chrome writes these for variable fonts.
 * Read the drawing itself and return it as an outline in em units.
 */
function drawnOutlines(ref: mupdf.PDFObject, gids: number[]): Map<number, string> {
  const res = new Map<number, string>()
  const fm = ref.get('FontMatrix'), diff = ref.get('Encoding', 'Differences')
  if (!fm.isArray() || !diff.isArray()) return res
  const base = [0, 1, 2, 3, 4, 5].map((k) => fm.get(k).asNumber()) as Matrix
  const names = new Map<number, string>()
  for (let k = 0, code = 0; k < diff.length; k++) { const v = diff.get(k); if (v.isNumber()) code = v.asNumber(); else names.set(code++, v.asName()) }
  for (const gid of gids) {
    const proc = ref.get('CharProcs', names.get(gid) ?? '')
    if (!proc.isStream()) continue
    let m = base, d = '', path = '', plain = true
    const stack: Matrix[] = []
    let cur: [number, number] = [0, 0]
    const pt = (x: number, y: number) => apply(m, x, y).map((v) => v.toFixed(6)).join(' ')
    for (const { op, args } of readOps(new Uint8Array(proc.readStream().asUint8Array()))) {
      const a = args.map(Number)
      if (op === 'q') stack.push(m)
      else if (op === 'Q') m = stack.pop() ?? m
      else if (op === 'cm') m = mul(a.slice(-6) as Matrix, m)
      else if (op === 'm' || op === 'l') { path += `${op === 'm' ? 'M' : 'L'}${pt(a[0], a[1])}`; cur = [a[0], a[1]] }
      else if (op === 'c') { path += `C${pt(a[0], a[1])} ${pt(a[2], a[3])} ${pt(a[4], a[5])}`; cur = [a[4], a[5]] }
      else if (op === 'v') { path += `C${pt(...cur)} ${pt(a[0], a[1])} ${pt(a[2], a[3])}`; cur = [a[2], a[3]] }
      else if (op === 'y') { path += `C${pt(a[0], a[1])} ${pt(a[2], a[3])} ${pt(a[2], a[3])}`; cur = [a[2], a[3]] }
      else if (op === 'h') path += 'Z'
      else if (op === 're') path += `M${pt(a[0], a[1])}L${pt(a[0] + a[2], a[1])}L${pt(a[0] + a[2], a[1] + a[3])}L${pt(a[0], a[1] + a[3])}Z`
      else if (op === 'f' || op === 'F' || op === 'f*') { d += path + (path && !path.endsWith('Z') ? 'Z' : ''); path = '' }
      else if (op === 'n') path = ''
      else if (/^(S|s|B|B\*|b|b\*|Do|BI|EI|sh|Tj|TJ)$/.test(op)) plain = false
    }
    if (plain) res.set(gid, d)
  }
  return res
}

const NAME_MAP: [RegExp, string][] = [
  [/calibri|carlito/i, 'carlito'], [/cambria|caladea/i, 'caladea'], [/georgia|gelasio/i, 'gelasio'],
  [/garamond/i, 'eb-garamond'], [/merriweather/i, 'merriweather'], [/pt.?serif/i, 'pt-serif'],
  [/montserrat|gotham/i, 'montserrat'], [/poppins/i, 'poppins'], [/raleway/i, 'raleway'], [/nunito/i, 'nunito'],
  [/source.?sans/i, 'source-sans-3'], [/\blato|lato-/i, 'lato'], [/roboto/i, 'roboto'], [/\binter\b|inter-|sf.?pro|sfui/i, 'inter'],
  [/open.?sans|segoe|noto.?sans|verdana|tahoma|dejavu.?sans|trebuchet|frutiger|myriad/i, 'open-sans'],
  [/courier|consol|mono|menlo|cousine|typewriter|cmtt/i, 'cousine'],
  [/times|liberation.?serif|nimbus.?rom|tinos|cmr|cmb|roman|serif|palatino|bookman|century|minion|baskerville/i, 'tinos'],
  [/arial|helvet|liberation|nimbus|arimo|sans/i, 'arimo'],
]
export function matchFamily(name: string, serif: boolean, mono: boolean): string {
  const n = name.replace(/^[A-Z]{6}\+/, '')
  if (/sans/i.test(n) && !/open|noto|source|dejavu|mono/i.test(n)) return 'arimo'
  for (const [re, id] of NAME_MAP) if (re.test(n)) return id
  return mono ? 'cousine' : serif ? 'tinos' : 'arimo'
}

const prettyName = (n: string) =>
  n.replace(/^[A-Z]{6}\+/, '').replace(/[-,_]?(Regular|Roman|MT|PSMT|PS|Bold|Italic|Oblique|BoldItalic|BoldOblique)+$/gi, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_,]/g, ' ').trim() || 'Embedded font'

interface Glyph { d: string; adv: number }
interface Entry { id: string; name: string; hs: number; skew: number; bold: boolean; italic: boolean; fallback: string; glyphs: Map<number, Glyph>; dirty: boolean; trusted: boolean | null; guessedSpace?: boolean; data?: Uint8Array<ArrayBuffer> }

/**
 * Rebuilds the fonts used inside a PDF as small, clean OpenType files.
 * The same file is shown on screen while editing and embedded on export, so both match exactly.
 */
export class FontRegistry {
  entries: Entry[] = []
  /** Glyphs that stand for several letters, or a second shape of one letter: our code point -> its text. */
  joined = new Map<number, string>([[0xfb00, 'ff'], [0xfb01, 'fi'], [0xfb02, 'fl'], [0xfb03, 'ffi'], [0xfb04, 'ffl']])
  private codes = new Map<string, number>()

  /** One character that names this glyph within its font. */
  codeFor(used: Map<number, number>, font: string, text: string, gid: number): string {
    const free = (cp: number) => { const g = used.get(cp); return g === undefined || g === gid }
    if ([...text].length === 1 && free(text.codePointAt(0)!)) return text
    for (const [cp, t] of this.joined) if (cp >= 0xfb00 && t === text && free(cp)) return String.fromCodePoint(cp)
    const k = `${font}|${text}|${gid}`
    let cp = this.codes.get(k)
    if (cp === undefined) { cp = Math.min(0xf8ff, 0xe000 + this.codes.size); this.codes.set(k, cp); this.joined.set(cp, text) }
    return String.fromCodePoint(cp)
  }

  /** Register the glyphs one page uses. Returns a lookup from (font pointer, variant) to our font id. */
  add(doc: mupdf.PDFDocument, font: mupdf.Font, hs: number, skew: number, used: Map<number, number>): Entry | null {
    const gids = [...new Set(used.values())]
    const t3 = /^Type3 \((\d+) /.exec(font.getName())
    const ref = t3 ? doc.newIndirect(+t3[1]) : null
    const paths = ref ? drawnOutlines(ref, gids) : outlines(font, gids)
    if (![...paths.values()].some((d) => d.length > 3)) return null // e.g. Type 3 fonts
    let name = font.getName()
    if (ref) { const n = ref.get('FontDescriptor', 'FontName'); name = n.isName() ? n.asName() : ref.get('Name').isName() ? ref.get('Name').asName() : 'Drawn font' }
    const fresh = new Map<number, Glyph>()
    for (const [cp, gid] of used) fresh.set(cp, { d: paths.get(gid) ?? '', adv: font.advanceGlyph(gid, 0) })

    let e = this.entries.find((x) => x.name === name && x.hs === hs && x.skew === skew &&
      [...fresh].every(([cp, g]) => { if (cp === 32) return true; const o = x.glyphs.get(cp); return !o || (o.d === g.d && Math.abs(o.adv - g.adv) < 1e-3) }))
    if (!e) {
      const bold = font.isBold() || /bold|black|heavy|semibold|demi/i.test(name)
      e = { id: `doc:${this.entries.length}`, name, hs, skew, bold, italic: font.isItalic() || /italic|oblique/i.test(name),
        fallback: matchFamily(name, font.isSerif(), font.isMono()), glyphs: new Map(), dirty: true, trusted: null }
      this.entries.push(e)
    }
    if (e.guessedSpace && fresh.has(32)) { e.glyphs.delete(32); e.glyphs.delete(160); e.guessedSpace = false }
    for (const [cp, g] of fresh) if (!e.glyphs.has(cp)) { e.glyphs.set(cp, g); e.dirty = true }

    // When the font's own character map agrees with what the page shows, borrow the rest of its alphabet too.
    if (!ref && e.trusted === null && used.size >= 4) {
      const known = [...used].filter(([cp]) => cp > 32 && cp < 0xe000)
      e.trusted = known.length > 3 && known.every(([cp, gid]) => font.encodeCharacter(cp) === gid)
      if (e.trusted) {
        const extra = new Map<number, number>()
        const want = [...Array(95).keys()].map((i) => i + 32).concat([...Array(96).keys()].map((i) => i + 160), [0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2026, 0x20ac])
        for (const cp of want) { const g = font.encodeCharacter(cp); if (g > 0 && !e.glyphs.has(cp)) extra.set(cp, g) }
        const op = outlines(font, [...new Set(extra.values())])
        for (const [cp, g] of extra) { const d = op.get(g); if (d && d.length > 3) { e.glyphs.set(cp, { d, adv: font.advanceGlyph(g, 0) }); e.dirty = true } }
      }
    }
    if (!e.glyphs.has(32)) {
      const g = ref ? 0 : font.encodeCharacter(32)
      const adv = g > 0 ? font.advanceGlyph(g, 0) : 0
      e.guessedSpace = true
      e.glyphs.set(32, { d: '', adv: adv > 0.1 && adv < 0.8 ? adv : font.isMono() ? 0.6 : 0.26 })
      e.dirty = true
    }
    return e
  }

  advance(e: Entry, cp: number) { return (e.glyphs.get(cp)?.adv ?? 0) * e.hs }

  /** Fonts that changed since last asked. */
  flush(): DocFont[] {
    const out: DocFont[] = []
    for (const e of this.entries) {
      if (!e.dirty) continue
      e.dirty = false
      e.data = this.build(e)
      out.push({ id: e.id, name: e.name, label: prettyName(e.name), bold: e.bold, italic: e.italic, fallback: e.fallback, data: e.data, chars: [...e.glyphs.keys()] })
    }
    return out
  }

  private build(e: Entry): Uint8Array<ArrayBuffer> {
    const glyphs = [new opentype.Glyph({ name: '.notdef', unicode: 0, advanceWidth: UPM / 2, path: new opentype.Path() })]
    const cps = [...e.glyphs.keys()].filter((c) => c >= 32).sort((a, b) => a - b)
    if (!e.glyphs.has(160)) { e.glyphs.set(160, e.glyphs.get(32)!); cps.push(160) }
    for (const cp of cps) {
      const g = e.glyphs.get(cp)!
      const path = new opentype.Path()
      const X = (x: number, y: number) => Math.round((x * e.hs + y * e.skew) * UPM), Y = (y: number) => Math.round(y * UPM)
      for (const c of parsePath(g.d)) {
        if (c.type === 'M') path.moveTo(X(c.x, c.y), Y(c.y))
        else if (c.type === 'L') path.lineTo(X(c.x, c.y), Y(c.y))
        else if (c.type === 'C') path.curveTo(X(c.x1, c.y1), Y(c.y1), X(c.x2, c.y2), Y(c.y2), X(c.x, c.y), Y(c.y))
        else path.close()
      }
      glyphs.push(new opentype.Glyph({ name: 'u' + cp.toString(16).toUpperCase().padStart(4, '0'), unicode: cp, advanceWidth: Math.max(0, Math.round(g.adv * e.hs * UPM)), path }))
    }
    const safe = 'Stet' + e.id.replace(/\W/g, '')
    const font = new opentype.Font({ familyName: safe, styleName: 'Regular', unitsPerEm: UPM, ascender: Math.round(UPM * 0.8), descender: -Math.round(UPM * 0.2), glyphs })
    return new Uint8Array(font.toArrayBuffer())
  }
}
