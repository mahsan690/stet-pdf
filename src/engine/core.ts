import * as mupdf from 'mupdf'
import { apply, bboxOf, cropOf, frameOf, intersect, invert, mul, readOps } from './content.ts'
import { FontRegistry } from './fonts.ts'
import { liftInk, type Patch } from './patch.ts'
import { inkSegments } from '../lib/ink.ts'
import type { Crop, ExportJob, Extract, Frag, ImageObj, Matrix, Obj, PageModel, Rect, RectObj, Removal, Run, SrcImage, SrcLine, TextObj, TextStyle, Word } from './types.ts'

export type FontLoader = (id: string, variant: 'r' | 'i' | 'b' | 'bi') => Promise<Uint8Array<ArrayBuffer>>
export interface Raster { data: Uint8ClampedArray<ArrayBuffer>; w: number; h: number }

const num = (v: number) => (Math.abs(v) < 1e-5 ? '0' : String(+v.toFixed(5)))
const cm = (m: Matrix) => m.map(num).join(' ') + ' cm\n'
const rgbOps = (hex: string) => [1, 3, 5].map((i) => num(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ')
const toHex = (c: number[]) => {
  const rgb = c.length === 1 ? [c[0], c[0], c[0]] : c.length === 4 ? [0, 1, 2].map((i) => (1 - c[i]) * (1 - c[3])) : c
  return '#' + rgb.slice(0, 3).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')
}
const enc = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255)
const isRtl = (s: string) => /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/.test(s)

interface Found { path: string; m: Matrix; clip: Rect | null; alpha: number; ref: mupdf.PDFObject; stencil: boolean }
interface GlyphHit { font: mupdf.Font; gid: number; m: Matrix; hidden: boolean; text: string; alpha: number }

export class PasswordError extends Error {
  kind: 'open' | 'owner'
  constructor(kind: 'open' | 'owner') { super('password'); this.kind = kind }
}

export class Engine {
  private buf!: mupdf.Buffer
  private pass = ''
  private doc!: mupdf.PDFDocument
  private patches = new Map<string, Patch | null>()
  private loadFont: FontLoader
  fonts = new FontRegistry()

  constructor(loadFont: FontLoader) { this.loadFont = loadFont }

  open(bytes: Uint8Array, pass = '') {
    this.buf = new mupdf.Buffer(bytes)
    this.pass = pass
    this.doc = this.fresh()
    if (!this.doc.hasPermission('edit')) throw new PasswordError('owner')
    this.fonts = new FontRegistry()
    this.patches.clear()
    const pages = []
    for (let i = 0; i < this.doc.countPages(); i++) {
      const b = this.doc.loadPage(i).getBounds()
      pages.push({ w: b[2] - b[0], h: b[3] - b[1] })
    }
    return pages
  }

  private fresh(): mupdf.PDFDocument {
    const d = mupdf.Document.openDocument(this.buf, 'application/pdf')
    if (!(d instanceof mupdf.PDFDocument)) throw new Error('not a pdf')
    if (d.needsPassword() && !d.authenticatePassword(this.pass)) throw new PasswordError('open')
    if (this.pass) d.authenticatePassword(this.pass)
    return d
  }

  // ---------------------------------------------------------------- rendering

  private raster(page: mupdf.PDFPage, scale: number, area?: Rect): Raster & { x: number; y: number } {
    const b = area ?? (page.getBounds() as Rect)
    const x = Math.floor(b[0] * scale), y = Math.floor(b[1] * scale)
    const box: Rect = [x, y, Math.max(x + 1, area ? Math.ceil(b[2] * scale) : x + Math.round((b[2] - b[0]) * scale)), Math.max(y + 1, area ? Math.ceil(b[3] * scale) : y + Math.round((b[3] - b[1]) * scale))]
    const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, box, true)
    pix.clear(255)
    const dev = new mupdf.DrawDevice([1, 0, 0, 1, 0, 0], pix)
    page.run(dev, [scale, 0, 0, scale, 0, 0])
    dev.close()
    const data = new Uint8ClampedArray(pix.getPixels())
    const out = { data, w: pix.getWidth(), h: pix.getHeight(), x, y }
    dev.destroy()
    pix.destroy()
    return out
  }

  render(i: number, scale: number, removal?: Removal, area?: Rect): Raster {
    const touched = removal && (removal.lines.length || removal.images.length)
    const doc = touched ? this.fresh() : this.doc
    if (touched) this.applyRemoval(doc, i, removal)
    const page = doc.loadPage(i)
    const r = this.raster(page, scale, area)
    page.destroy()
    if (touched) doc.destroy()
    return r
  }

  /** The image on its own, with its transparency, for dragging around. */
  imageBitmap(i: number, path: string, maxPx = 2200): Raster | null {
    const f = this.findImages(this.doc, i).find((x) => x.path === path)
    if (!f) return null
    const pw = f.ref.get('Width').asNumber(), ph = f.ref.get('Height').asNumber()
    const k = Math.min(1, maxPx / Math.max(pw, ph))
    const w = Math.max(1, Math.round(pw * k)), h = Math.max(1, Math.round(ph * k))
    const tmp = new mupdf.PDFDocument()
    const obj = tmp.addPage([0, 0, w, h], 0, { XObject: { Im: tmp.graftObject(f.ref) } }, `q ${w} 0 0 ${h} 0 0 cm /Im Do Q`)
    tmp.insertPage(-1, obj)
    const pix = tmp.loadPage(0).toPixmap([1, 0, 0, 1, 0, 0], mupdf.ColorSpace.DeviceRGB, true, false)
    const src = pix.getPixels()
    const data = new Uint8ClampedArray(src.length)
    for (let p = 0; p < src.length; p += 4) { // un-premultiply
      const a = src[p + 3]
      data[p + 3] = a
      if (a) for (let c = 0; c < 3; c++) data[p + c] = (src[p + c] * 255) / a
    }
    const out = { data, w: pix.getWidth(), h: pix.getHeight() }
    pix.destroy()
    tmp.destroy()
    return out
  }

  // ---------------------------------------------------------------- reading a page

  private contentBytes(page: mupdf.PDFObject): Uint8Array {
    const c = page.get('Contents')
    if (c.isArray()) {
      const parts: Uint8Array[] = []
      for (let k = 0; k < c.length; k++) { const s = c.get(k); if (s.isStream()) parts.push(new Uint8Array(s.readStream().asUint8Array()), Uint8Array.of(10)) }
      const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0))
      let o = 0
      for (const p of parts) { out.set(p, o); o += p.length }
      return out
    }
    return c.isStream() ? new Uint8Array(c.readStream().asUint8Array()) : new Uint8Array()
  }

  private findImages(doc: mupdf.PDFDocument, i: number): Found[] {
    const page = doc.loadPage(i)
    const po = page.getObject()
    const out: Found[] = []
    const walk = (bytes: Uint8Array, res: mupdf.PDFObject, m0: Matrix, prefix: string, clip0: Rect | null, a0: number, depth: number) => {
      let st = { m: m0, clip: clip0, a: a0 }
      const stack: (typeof st)[] = []
      let pts: [number, number][] = [], pending = false, count = 0
      for (const { op, args } of readOps(bytes)) {
        const v = () => args.map(Number)
        const add = (x: number, y: number) => pts.push(apply(st.m, x, y))
        switch (op) {
          case 'q': stack.push({ ...st }); break
          case 'Q': st = stack.pop() ?? st; break
          case 'cm': if (args.length >= 6) st.m = mul(v().slice(-6) as Matrix, st.m); break
          case 'gs': {
            const ca = res.get('ExtGState', (args[0] ?? '/').slice(1), 'ca')
            if (ca.isNumber()) st.a = ca.asNumber()
            break
          }
          case 're': { const [x, y, w, h] = v(); add(x, y); add(x + w, y); add(x + w, y + h); add(x, y + h); break }
          case 'm': case 'l': { const [x, y] = v(); add(x, y); break }
          case 'c': { const a = v(); add(a[0], a[1]); add(a[2], a[3]); add(a[4], a[5]); break }
          case 'v': case 'y': { const a = v(); add(a[0], a[1]); add(a[2], a[3]); break }
          case 'W': case 'W*': pending = true; break
          case 'n': case 'f': case 'F': case 'f*': case 'S': case 's': case 'B': case 'B*': case 'b': case 'b*':
            if (pending && pts.length) {
              const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1])
              st.clip = intersect(st.clip, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])
            }
            pending = false
            pts = []
            break
          case 'Do': {
            const path = prefix + count++
            const x = res.get('XObject', (args[0] ?? '/').slice(1))
            if (!x.isStream()) break
            const sub = x.get('Subtype').asName()
            if (sub === 'Image') out.push({ path, m: st.m, clip: st.clip, alpha: st.a, ref: x, stencil: x.get('ImageMask').isBoolean() && x.get('ImageMask').asBoolean() })
            else if (sub === 'Form' && depth < 6) {
              const fm = x.get('Matrix')
              const m = fm.isArray() ? mul([0, 1, 2, 3, 4, 5].map((k) => fm.get(k).asNumber()) as Matrix, st.m) : st.m
              const bb = x.get('BBox')
              const clip = bb.isArray() ? intersect(st.clip, bboxOf(m, [0, 1, 2, 3].map((k) => bb.get(k).asNumber()) as Rect)) : st.clip
              const r = x.get('Resources')
              walk(new Uint8Array(x.readStream().asUint8Array()), r.isDictionary() ? r : res, m, path + '/', clip, st.a, depth + 1)
            }
          }
        }
      }
    }
    try { walk(this.contentBytes(po), po.getInheritable('Resources'), page.getTransform() as Matrix, '', null, 1, 0) } catch { /* unreadable content: no editable images */ }
    return out
  }

  extract(i: number): Extract {
    const page = this.doc.loadPage(i)
    const bounds = page.getBounds()
    const PW = bounds[2] - bounds[0], PH = bounds[3] - bounds[1]

    // 1. Every glyph as drawn, with its exact font, glyph id and matrix.
    const hits = new Map<string, GlyphHit>()
    const all: GlyphHit[] = []
    const key = (x: number, y: number) => `${Math.round(x * 25)},${Math.round(y * 25)}`
    let vectors = 0
    const collect = (hidden: boolean) => (text: mupdf.Text, a: unknown, b?: unknown, ...more: unknown[]) => {
      const alpha = hidden ? 1 : ((more.at(-1) as number | undefined) ?? 1)
      const ctm = (Array.isArray(a) ? a : b) as Matrix
      let prev: GlyphHit | null = null
      text.walk({
        showGlyph(font, trm, gid, ucs) {
          const ch = ucs > 0 ? String.fromCodePoint(ucs) : ''
          // a ligature is one glyph followed by the rest of its letters without a glyph of their own
          if (gid < 0) { if (prev) prev.text += ch; return }
          const g = { font, gid, m: mul(trm as Matrix, ctm), hidden, text: ch, alpha }
          prev = g
          all.push(g)
          hits.set(key(g.m[4], g.m[5]), g)
        },
      })
    }
    const shown = collect(false), ignored = collect(true)
    const dev = new mupdf.Device({
      fillText: shown, strokeText: shown, clipText: ignored, clipStrokeText: ignored, ignoreText: ignored,
      fillPath() { vectors++ },
      fillImage(_img: mupdf.Image, ctm: Matrix) {
        // text painted underneath a page-size picture is an OCR layer, not visible print
        const b = bboxOf(ctm, [0, 0, 1, 1])
        if ((b[2] - b[0]) * (b[3] - b[1]) < PW * PH * 0.5) return
        for (const g of all) if (g.m[4] >= b[0] && g.m[4] <= b[2] && g.m[5] >= b[1] && g.m[5] <= b[3]) g.hidden = true
      },
    } as unknown as ConstructorParameters<typeof mupdf.Device>[0])
    try { page.runPageContents(dev, [1, 0, 0, 1, 0, 0]); dev.close() } catch { /* keep whatever was read */ }
    const hitAt = (x: number, y: number) => {
      const kx = Math.round(x * 25), ky = Math.round(y * 25)
      for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) { const h = hits.get(`${kx + dx},${ky + dy}`); if (h) return h }
      return undefined
    }

    // 2. Reading order and line structure.
    interface Ch { c: string; x: number; y: number; font: mupdf.Font; size: number; hs: number; skew: number; color: string; hit?: GlyphHit; quad: number[]; adv: number }
    const raw: { chars: Ch[]; angle: number; block: number }[] = []
    let block = -1
    let owed = '' // letters still to come from a ligature already taken as one glyph
    let cur: (typeof raw)[number] | null = null
    page.toStructuredText('preserve-ligatures,preserve-whitespace').walk({
      beginTextBlock() { block++ },
      beginLine(_b, wmode, dir) { owed = ''; cur = wmode ? null : { chars: [], angle: Math.atan2(dir[1], dir[0]), block } },
      onChar(c, o, font, size, quad, color) {
        if (!cur) return
        if (owed && c === owed[0]) { owed = owed.slice(1); return }
        owed = ''
        const hit = hitAt(o[0], o[1])
        if (hit && [...hit.text].length > 1 && hit.text.startsWith(c)) { owed = hit.text.slice(c.length); c = hit.text }
        let s = size, hs = 1, skew = 0
        if (hit) {
          const [a, b, cc, d] = hit.m
          const hx = Math.hypot(a, b), det = Math.abs(a * d - b * cc)
          s = det / hx || size
          hs = +(hx / s).toFixed(2)
          skew = +((a * cc + b * d) / hx / s).toFixed(2)
          if (Math.abs(hs - 1) < 0.015) hs = 1
          if (Math.abs(skew) < 0.02) skew = 0
        }
        cur.chars.push({ c, x: o[0], y: o[1], font: hit?.font ?? font, size: s, hs, skew, color: toHex(color as number[]), hit, quad: quad as number[], adv: 0 })
      },
      endLine() { if (cur?.chars.length) raw.push(cur); cur = null },
    })

    // 3. Rebuild the fonts this page uses.
    const variants = new Map<string, { font: mupdf.Font; hs: number; skew: number; used: Map<number, number> }>()
    const vkey = (c: Ch) => `${c.font.pointer}|${c.hs}|${c.skew}`
    let visible = 0, hidden = 0, garbage = 0
    for (const l of raw) for (const c of l.chars) {
      const cp = c.c.codePointAt(0)!
      if (!c.c.trim()) { if (c.hit && !c.hit.hidden) variants.get(vkey(c))?.used.set(32, c.hit.gid); continue }
      if (cp === 0xfffd || (cp >= 0xe000 && cp < 0xf900)) garbage++
      if (c.hit?.hidden) { hidden++; continue }
      visible++
      if (!c.hit) continue
      let v = variants.get(vkey(c))
      if (!v) variants.set(vkey(c), (v = { font: c.font, hs: c.hs, skew: c.skew, used: new Map() }))
      c.c = this.fonts.codeFor(v.used, c.font.getName(), c.c, c.hit.gid)
      v.used.set(c.c.codePointAt(0)!, c.hit.gid)
    }
    const entries = new Map([...variants].map(([k, v]) => [k, this.fonts.add(this.doc, v.font, v.hs, v.skew, v.used)]))

    // 4. Lines, split where a wide gap means a new column.
    const lines: SrcLine[] = []
    for (const l of raw) {
      const cos = Math.cos(l.angle), sin = Math.sin(l.angle)
      const parts: Ch[][] = [[]]
      for (const c of l.chars) {
        const e = entries.get(vkey(c))
        // an invisible layer uses a dummy font, so trust the box each letter was given
        if (c.hit?.hidden) { c.adv = Math.hypot(c.quad[2] - c.quad[0], c.quad[3] - c.quad[1]); continue }
        c.adv = (e ? this.fonts.advance(e, c.c.codePointAt(0)!) : c.font.advanceGlyph(c.hit?.gid ?? Math.max(0, c.font.encodeCharacter(c.c)), 0) * c.hs) * c.size
      }
      const along = (c: Ch) => c.x * cos + c.y * sin
      // the usual word gap on this line; anything much wider is a tab, so the text after it stands alone
      const gaps: number[] = []
      l.chars.forEach((c, k) => { const p = l.chars[k - 1], n = l.chars[k + 1]; if (p?.c.trim() && n?.c.trim() && !c.c.trim()) gaps.push(along(n) - along(p) - p.adv) })
      const usual = gaps.length > 2 ? [...gaps].sort((a, b) => a - b)[gaps.length >> 1] : 0.28 * (l.chars[0]?.size ?? 0)
      let ink: Ch | null = null
      l.chars.forEach((c, k) => {
        const p = l.chars[k - 1]
        if (c.c.trim()) {
          const gap = ink ? along(c) - along(ink) - ink.adv : 0
          ink = c
          if (p && !p.c.trim() && gap > usual + 0.4 * c.size && gap > 0.6 * c.size) { parts.push([c]); return }
        }
        if (p) {
          const du = (c.x - p.x) * cos + (c.y - p.y) * sin, dv = -(c.x - p.x) * sin + (c.y - p.y) * cos
          if (du - p.adv > 2.2 * c.size || du < -1.5 * c.size || Math.abs(dv) > c.size * 0.6 || !!c.hit?.hidden !== !!p.hit?.hidden && c.c.trim() && p.c.trim()) parts.push([])
        }
        parts.at(-1)!.push(c)
      })
      for (let chars of parts) {
        while (chars.length && !chars[0].c.trim()) chars = chars.slice(1)
        while (chars.length && !chars.at(-1)!.c.trim()) chars = chars.slice(0, -1)
        const str = chars.map((c) => c.c).join('')
        // unmapped symbols and scripts that need shaping are shown but cannot be retyped
        if (!chars.length || isRtl(str) || str.includes('\ufffd')) continue
        const first = chars[0], last = chars.at(-1)!
        const u = (c: Ch) => (c.x - first.x) * cos + (c.y - first.y) * sin
        // Superscripts and subscripts sit off the baseline that most of the line shares.
        const v = (c: Ch) => -(c.x - first.x) * sin + (c.y - first.y) * cos
        const big = Math.max(...chars.map((c) => c.size))
        const levels = chars.filter((c) => c.c.trim() && c.size > big * 0.8).map(v).sort((a, b) => a - b)
        const base = levels[levels.length >> 1] ?? 0
        const rise = (c: Ch) => { const r = base - v(c); return Math.abs(r) > 0.03 * big ? +r.toFixed(3) : 0 }
        const isHidden = chars.filter((c) => c.hit?.hidden).length > chars.length / 2
        const runs: Run[] = []
        let from = 0
        const same = (a: Ch, b: Ch) => !b.c.trim() || ((vkey(a) === vkey(b) || (!!entries.get(vkey(a)) && entries.get(vkey(a)) === entries.get(vkey(b)))) && a.color === b.color && a.hit?.alpha === b.hit?.alpha && Math.abs(a.size - b.size) < 0.05 && Math.abs(rise(a) - rise(b)) < 0.02 * big)
        for (let k = 1; k <= chars.length; k++) {
          const ref = chars.slice(from, k).find((c) => c.c.trim()) ?? chars[from]
          if (k < chars.length && same(ref, chars[k])) continue
          const seg = chars.slice(from, k)
          const e = entries.get(vkey(ref)) ?? null
          const spaceAdv = e ? this.fonts.advance(e, 32) * ref.size : 0
          // Extra space after each letter and in each word gap. The common part becomes the run's spacing,
          // and pairs that were kerned keep their own nudge (k), so every letter stays where it was.
          const rest = (v: number[]) => { const m = [...v].sort((x, y) => x - y)[v.length >> 1] ?? 0; const near = v.filter((x) => Math.abs(x - m) < 0.012 * ref.size); return near.length ? near.reduce((x, y) => x + y, 0) / near.length : m }
          const extra: number[] = seg.map(() => NaN)
          const tight: number[] = [], wide: number[] = []
          for (let q = from; q < k; q++) {
            const c = chars[q], n = chars[q + 1]
            if (!n) break
            if (c.c.trim() && n.c.trim()) tight.push((extra[q - from] = u(n) - u(c) - c.adv))
          }
          const ls = rest(tight)
          for (let q = from; q < k; q++) {
            if (chars[q].c.trim()) continue
            let z = q
            while (z < chars.length && !chars[z].c.trim()) z++
            const before = chars[q - 1], after = chars[z]
            if (before && after) wide.push((extra[q - from] = (u(after) - u(before) - before.adv - ls * (q > from ? 1 : 0)) / (z - q) - (spaceAdv || chars[q].adv)))
            q = z - 1
          }
          const wsAll = rest(wide)
          const clean = (x: number) => (Math.abs(x) < 0.00005 * ref.size ? 0 : +x.toFixed(5))
          const ws = wide.length ? clean(wsAll - ls) : 0
          const f = this.fonts.entries.find((x) => x === e)
          const bold = f?.bold ?? ref.font.isBold(), italic = f?.italic ?? ref.font.isItalic()
          const style: TextStyle = { font: '', fallback: '', bold, italic, size: +ref.size.toFixed(3), color: ref.color, ls: clean(ls), ws }
          if (rise(ref)) style.r = rise(ref)
          if (ref.hit && !ref.hit.hidden && ref.hit.alpha < 0.995) style.o = +ref.hit.alpha.toFixed(3)
          if (e) { style.font = e.id; style.fallback = e.fallback } else { style.fallback = ref.font.isMono() ? 'cousine' : ref.font.isSerif() ? 'tinos' : 'arimo'; style.font = 'lib:' + style.fallback; style.ls = 0; style.ws = 0 }
          seg.forEach((c, q) => {
            const t = /\s/.test(c.c) ? ' ' : c.c
            const off = Number.isNaN(extra[q]) || !e ? 0 : extra[q] - (t === ' ' ? wsAll : ls)
            const kern = Math.abs(off) > (t === ' ' ? 0.02 : 0.012) * ref.size ? +off.toFixed(4) : 0
            const p = q ? runs.at(-1)! : null
            if (p && (p.style.k ?? 0) === kern) p.text += t
            else runs.push({ text: t, style: kern ? { ...style, k: kern } : style })
          })
          from = k
        }
        const size = Math.max(...runs.map((r) => r.style.size))
        const line: SrcLine = {
          id: `p${i}l${lines.length}`, kind: isHidden ? 'ocr' : 'native', x: first.x - base * sin, y: first.y + base * cos, w: u(last) + (last.adv || last.size * 0.5), angle: l.angle,
          size, asc: size * 0.9, desc: size * 0.28, block: l.block, runs,
        }
        if (isHidden) {
          const words: Word[] = []
          let w: Word | null = null
          for (const c of chars) {
            if (!c.c.trim()) { w = null; continue }
            const xs = [c.quad[0], c.quad[2], c.quad[4], c.quad[6]], ys = [c.quad[1], c.quad[3], c.quad[5], c.quad[7]]
            const b = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
            if (!w) words.push((w = { text: c.c, x0: b[0], y0: b[1], x1: b[2], y1: b[3] }))
            else { w.text += c.c; w.x0 = Math.min(w.x0, b[0]); w.y0 = Math.min(w.y0, b[1]); w.x1 = Math.max(w.x1, b[2]); w.y1 = Math.max(w.y1, b[3]) }
          }
          line.words = words
          line.w = Math.max(line.w, Math.max(...words.map((q) => (q.x1 - line.x) * cos)))
        }
        // OCR tools often store each word on its own; put neighbours on the same baseline back together
        const p = lines.at(-1)
        if (isHidden && p?.kind === 'ocr') {
          const du = (line.x - p.x) * cos + (line.y - p.y) * sin, dv = -(line.x - p.x) * sin + (line.y - p.y) * cos
          const gap = du - p.w, z = Math.max(p.size, line.size)
          if (Math.abs(dv) < z * 0.35 && gap > -z * 0.3 && gap < z * 1.1 && Math.min(p.size, line.size) > z * 0.6) {
            p.runs = [{ text: [...p.runs, { text: ' ' }, ...line.runs].map((r) => r.text).join('').replace(/ +/g, ' '), style: p.runs[0].style }]
            p.words = [...p.words!, ...line.words!]
            p.w = du + line.w
            continue
          }
        }
        lines.push(line)
      }
    }

    // 5. Pictures
    const found = this.findImages(this.doc, i)
    let cover = 0
    const images: SrcImage[] = []
    for (const f of found) {
      const b = intersect([0, 0, PW, PH], bboxOf(f.m, [0, 0, 1, 1]))
      const area = (Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1])) / (PW * PH)
      cover += area
      if (f.stencil || area > 0.85 || area <= 0) continue
      images.push({ path: f.path, frame: frameOf(f.m), crop: cropOf(f.m, f.clip), opacity: f.alpha, pxW: f.ref.get('Width').asNumber(), pxH: f.ref.get('Height').asNumber() })
    }

    const readable = visible + hidden - garbage
    const needsOcr = readable < 12 && (cover > 0.3 || garbage > 20 || vectors > 400)
    return { lines: needsOcr ? [] : lines, images: needsOcr ? [] : images, fonts: this.fonts.flush(), ligatures: [...this.fonts.joined], needsOcr }
  }

  // ---------------------------------------------------------------- taking things out

  private patchFor(i: number, line: SrcLine): Patch | null {
    const k = `${i}|${line.id}|${line.x.toFixed(2)}|${line.size}`
    if (this.patches.has(k)) return this.patches.get(k)!
    const page = this.doc.loadPage(i)
    const b = page.getBounds()
    const cos = Math.cos(line.angle), sin = Math.sin(line.angle)
    const pad = line.size * 0.7
    const corners = ([[-pad, -line.asc - pad], [line.w + pad, -line.asc - pad], [-pad, line.desc + pad], [line.w + pad, line.desc + pad]] as const).map(([u, v]) => [line.x + u * cos - v * sin, line.y + u * sin + v * cos])
    const area: Rect = [
      Math.max(b[0], Math.min(...corners.map((c) => c[0]))), Math.max(b[1], Math.min(...corners.map((c) => c[1]))),
      Math.min(b[2], Math.max(...corners.map((c) => c[0]))), Math.min(b[3], Math.max(...corners.map((c) => c[1]))),
    ]
    const native = Math.max(0, ...this.findImages(this.doc, i).map((f) => f.ref.get('Width').asNumber() / (Math.hypot(f.m[0], f.m[1]) || 1)))
    const scale = Math.min(8.4, Math.max(300 / 72, native))
    const r = this.raster(page, scale, area)
    const p = liftInk(r.data, r.w, r.h, r.x / scale, r.y / scale, scale, line)
    this.patches.set(k, p)
    return p
  }

  private ownResources(doc: mupdf.PDFDocument, holder: mupdf.PDFObject): mupdf.PDFObject {
    const src = holder.getInheritable('Resources')
    const res = doc.newDictionary()
    if (src.isDictionary()) src.forEach((v, k) => { res.put(k, v) })
    for (const k of ['XObject', 'Font', 'ExtGState']) {
      const d = doc.newDictionary()
      const o = res.get(k)
      if (o.isDictionary()) o.forEach((v, n) => { d.put(n, v) })
      res.put(k, d)
    }
    holder.put('Resources', res)
    return holder.get('Resources')
  }

  /** Drop chosen image draws from the page, leaving every other instruction byte for byte as it was. */
  private dropImages(doc: mupdf.PDFDocument, po: mupdf.PDFObject, targets: Set<string>) {
    const rewrite = (bytes: Uint8Array, res: mupdf.PDFObject, prefix: string): Uint8Array => {
      const out = bytes.slice()
      const extra: [Uint8Array, number, number][] = []
      let count = 0
      for (const { op, args, start, end } of readOps(bytes)) {
        if (op !== 'Do') continue
        const path = prefix + count++
        if (targets.has(path)) { out.fill(32, start, end); continue }
        if (![...targets].some((t) => t.startsWith(path + '/'))) continue
        const form = res.get('XObject', args[0].slice(1))
        const copy = doc.newDictionary()
        form.forEach((v, k) => { if (!['Length', 'Filter', 'DecodeParms'].includes(String(k))) copy.put(k, v) })
        const clone = doc.addStream(new Uint8Array(1), copy)
        if (!clone.get('Resources').isDictionary()) clone.put('Resources', res)
        const r = this.ownResources(doc, clone)
        clone.writeStream(rewrite(new Uint8Array(form.readStream().asUint8Array()), r, path + '/'))
        const name = `StF${path.replace(/\W/g, '_')}`
        res.get('XObject').put(name, clone)
        extra.push([enc(`/${name} Do`), start, end])
      }
      if (!extra.length) return out
      const parts: Uint8Array[] = []
      let pos = 0
      for (const [b, s, e] of extra) { parts.push(out.subarray(pos, s), b, enc(' ')); pos = e }
      parts.push(out.subarray(pos))
      const joined = new Uint8Array(parts.reduce((a, p) => a + p.length, 0))
      let o = 0
      for (const p of parts) { joined.set(p, o); o += p.length }
      return joined
    }
    const res = this.ownResources(doc, po)
    po.put('Contents', doc.addStream(rewrite(this.contentBytes(po), res, ''), {}))
  }

  private redact(doc: mupdf.PDFDocument, i: number, quads: number[][]) {
    if (!quads.length) return
    // Annotations are set aside so links, form fields and comments on the page survive untouched.
    const po = doc.findPage(i)
    const annots = po.get('Annots')
    const keep = !annots.isNull()
    if (keep) po.delete('Annots')
    const page = doc.loadPage(i)
    for (const q of quads) {
      const a = page.createAnnotation('Redact')
      a.setQuadPoints([q as mupdf.Quad])
    }
    page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_NONE, mupdf.PDFPage.REDACT_LINE_ART_NONE, mupdf.PDFPage.REDACT_TEXT_REMOVE)
    page.destroy()
    if (keep) po.put('Annots', annots)
    else po.delete('Annots')
  }

  private applyRemoval(doc: mupdf.PDFDocument, i: number, removal: Removal) {
    const po = doc.findPage(i)
    if (removal.images.length) this.dropImages(doc, po, new Set(removal.images))
    // A hairline through the middle of the letters is enough to select them and never reaches the lines above or below.
    this.redact(doc, i, removal.lines.flatMap((l) => {
      const c = Math.cos(l.angle), s = Math.sin(l.angle)
      const at = (u: number, v: number) => [l.x + u * c - v * s, l.y + u * s + v * c]
      const e = l.size * 0.12
      const levels = new Map(l.runs.map((r) => [`${r.style.r ?? 0}|${r.style.size}`, r.style]))
      return [...levels.values()].map((t) => {
        const hi = -(t.r ?? 0) - t.size * 0.34, lo = -(t.r ?? 0) - t.size * 0.28
        return [...at(-e, hi), ...at(l.w + e, hi), ...at(-e, lo), ...at(l.w + e, lo)]
      })
    }))
    const patches = removal.lines.filter((l) => l.kind === 'ocr').map((l) => this.patchFor(i, l)).filter((p) => p !== null)
    if (!patches.length) return
    let ops = ''
    const res: Record<string, mupdf.PDFObject> = {}
    patches.forEach((p, k) => {
      const sm = doc.addStream(p.a, { Type: 'XObject', Subtype: 'Image', Width: p.pw, Height: p.ph, ColorSpace: 'DeviceGray', BitsPerComponent: 8 })
      const im = doc.addStream(p.rgb, { Type: 'XObject', Subtype: 'Image', Width: p.pw, Height: p.ph, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 })
      im.put('SMask', sm)
      res[`StP${k}`] = im
      ops += `q ${cm([p.w, 0, 0, -p.h, p.x, p.y + p.h])}/StP${k} Do Q\n`
    })
    this.append(doc, i, ops, { XObject: res })
  }

  // ---------------------------------------------------------------- putting things in

  /** Append drawing instructions, written in page space (points, y down), on top of a page. */
  private append(doc: mupdf.PDFDocument, i: number, ops: string, add: Record<string, Record<string, mupdf.PDFObject>>) {
    const page = doc.loadPage(i)
    const inv = invert(page.getTransform() as Matrix)
    page.destroy()
    const po = doc.findPage(i)
    const res = this.ownResources(doc, po)
    for (const [k, d] of Object.entries(add)) for (const [n, v] of Object.entries(d)) res.get(k).put(n, v)
    // Balance the original's q/Q so nothing leaks from it into what we add.
    let d = 0, min = 0
    for (const { op } of readOps(this.contentBytes(po))) { if (op === 'q') d++; else if (op === 'Q') { d--; min = Math.min(min, d) } }
    const open = 1 - min
    const old = po.get('Contents')
    const arr = doc.newArray()
    arr.push(doc.addStream('q\n'.repeat(open), {}))
    if (old.isArray()) for (let k = 0; k < old.length; k++) arr.push(old.get(k))
    else if (!old.isNull()) arr.push(old)
    arr.push(doc.addStream('\n' + 'Q\n'.repeat(Math.max(0, open + d)) + 'q ' + cm(inv) + ops + 'Q\n', {}))
    po.put('Contents', arr)
  }

  async export(job: ExportJob): Promise<{ bytes: Uint8Array<ArrayBuffer>; missing: string[] }> {
    const doc = this.fresh()
    const missing = new Set<string>()
    interface F { name: string; font: mupdf.Font; chars: Set<number> | null; lib: boolean; gids: Map<number, number> }
    const fonts = new Map<string, F>()
    const getFont = async (id: string, bold: boolean, italic: boolean): Promise<F> => {
      const v = (bold ? 'b' : '') + (italic ? 'i' : '') || 'r'
      const k = id.startsWith('doc:') ? id : `${id}/${v}`
      let f = fonts.get(k)
      if (!f) {
        if (id.startsWith('doc:')) {
          const e = this.fonts.entries.find((x) => x.id === id)!
          f = { name: `StF${fonts.size}`, font: new mupdf.Font(e.name.replace(/^[A-Z]{6}\+/, '') || 'Embedded', e.data!), chars: new Set(e.glyphs.keys()), lib: false, gids: new Map() }
        } else f = { name: `StF${fonts.size}`, font: new mupdf.Font(id.slice(4).replace(/(^|-)(\w)/g, (_, _d, c: string) => c.toUpperCase()) + { r: '-Regular', b: '-Bold', i: '-Italic', bi: '-BoldItalic' }[v as 'r'], await this.loadFont(id.slice(4), v as 'r')), chars: null, lib: true, gids: new Map() }
        fonts.set(k, f)
      }
      return f
    }
    const glyph = (f: F, cp: number) => {
      if (f.chars && !f.chars.has(cp)) return 0
      const g = f.font.encodeCharacter(cp)
      if (g > 0) f.gids.set(cp, g)
      return g
    }

    const alphas = new Set<number>()
    const showFrag = async (fr: Frag, used: Set<string>): Promise<string> => {
      const s = fr.style
      let x = fr.x, out = '', run = '', runX = x, runF: F | null = null
      const flush = () => { if (runF && run) { used.add(runF.name); out += `/${runF.name} ${num(s.size)} Tf ${num(s.ls + (s.k ?? 0))} Tc 1 0 0 -1 ${num(runX)} ${num(fr.y)} Tm <${run}> Tj\n` } run = '' }
      const own = await getFont(s.font, s.bold, s.italic)
      const has = (ch: string) => !own.chars || own.chars.has(ch.codePointAt(0)!)
      const letters = [...fr.text].flatMap((ch) => (has(ch) && !own.lib ? [ch] : [...(this.fonts.joined.get(ch.codePointAt(0)!) ?? ch)]))
      for (const ch of letters) {
        const cp = ch.codePointAt(0)!
        if (cp === 0x200b || cp < 32) continue
        let f = own, g = glyph(own, cp)
        if (!g) for (const alt of [s.fallback, 'arimo', 'inter']) { f = await getFont('lib:' + alt, s.bold, s.italic); g = glyph(f, cp); if (g) break }
        if (!g) { missing.add(ch); continue }
        if (f !== runF) { flush(); runF = f; runX = x }
        run += g.toString(16).padStart(4, '0')
        x += f.font.advanceGlyph(g, 0) * s.size + s.ls + (s.k ?? 0) + (cp === 32 ? s.ws : 0)
        if (cp === 32 && s.ws) { flush(); runX = x }
      }
      flush()
      if (!out) return ''
      const fade = s.o === undefined ? 0 : Math.round(s.o * 100)
      if (fade) alphas.add(fade)
      return `${rgbOps(s.color)} rg\n${fade ? `/StO${fade} gs\n${out}/StO100 gs\n` : out}`
    }

    const work: { src: number; ops: string; xobj: Record<string, mupdf.PDFObject>; gs: Record<string, mupdf.PDFObject>; fonts: Set<string> }[] = []
    let serial = 0
    for (const { page, removal, hidden } of job.pages) {
      const i = page.src
      const refs = new Map(this.findImages(doc, i).map((f) => [f.path, f.ref]))
      const covers = page.objs.filter((o): o is RectObj => o.type === 'cover')
      if (removal.lines.length || removal.images.length) this.applyRemoval(doc, i, removal)
      if (covers.length) this.redact(doc, i, covers.map((o) => { const [a, b, c, d] = o.rect; return [a, b, c, b, a, d, c, d] }))
      const w = { src: i, ops: '', xobj: {} as Record<string, mupdf.PDFObject>, gs: {} as Record<string, mupdf.PDFObject>, fonts: new Set<string>() }

      // Searchable layer over scanned pages, for lines that were left alone.
      if (hidden.length) {
        const f = await getFont('lib:arimo', false, false)
        let t = ''
        for (const l of hidden) for (const wd of l.words ?? []) {
          let hex = '', adv = 0
          for (const ch of wd.text + ' ') { const g = glyph(f, ch.codePointAt(0)!); if (g) { hex += g.toString(16).padStart(4, '0'); if (ch !== ' ') adv += f.font.advanceGlyph(g, 0) } }
          if (!adv) continue
          const c = Math.cos(l.angle), s = Math.sin(l.angle), u = (wd.x0 - l.x) / (c || 1)
          t += `${num(((wd.x1 - wd.x0) / (c || 1) / (adv * l.size)) * 100)} Tz ${num(c)} ${num(s)} ${num(s)} ${num(-c)} ${num(l.x + u * c)} ${num(l.y + u * s)} Tm /${f.name} ${num(l.size)} Tf <${hex}> Tj\n`
        }
        if (t) { w.ops += `BT 3 Tr\n${t}ET\n`; w.fonts.add(f.name) }
      }

      for (const o of page.objs) {
        if (('gone' in o && o.gone)) continue
        w.ops += await this.objOps(o, doc, job, refs, w, () => serial++, showFrag)
      }
      if (alphas.size) for (const a of [...alphas, 100]) w.gs[`StO${a}`] = doc.addObject({ Type: 'ExtGState', ca: a / 100 })
      alphas.clear()
      work.push(w)
    }

    const fontObjs = this.embedFonts(doc, [...fonts.values()])
    for (const w of work) {
      if (!w.ops) continue
      this.append(doc, w.src, w.ops, { XObject: w.xobj, ExtGState: w.gs, Font: Object.fromEntries([...w.fonts].map((n) => [n, fontObjs.get(n)!])) })
    }
    for (const { page } of job.pages) {
      if (!page.rot) continue
      const po = doc.findPage(page.src)
      const r = po.getInheritable('Rotate')
      po.put('Rotate', ((r.isNumber() ? r.asNumber() : 0) + page.rot) % 360)
    }
    const order = job.pages.map((p) => p.page.src)
    if (order.length !== doc.countPages() || order.some((v, k) => v !== k)) doc.rearrangePages(order)
    const out = doc.saveToBuffer('garbage=1,compress=yes')
    const bytes = new Uint8Array(out.asUint8Array())
    out.destroy()
    doc.destroy()
    return { bytes, missing: [...missing] }
  }

  private async objOps(o: Obj, doc: mupdf.PDFDocument, job: ExportJob, refs: Map<string, mupdf.PDFObject>, w: { xobj: Record<string, mupdf.PDFObject>; gs: Record<string, mupdf.PDFObject>; fonts: Set<string> }, next: () => number, showFrag: (f: Frag, used: Set<string>) => Promise<string>): Promise<string> {
    if (o.type === 'text') {
      let t = ''
      for (const f of o.frags) t += await showFrag(f, w.fonts)
      if (!t) return ''
      const c = Math.cos(o.angle), s = Math.sin(o.angle)
      return `q ${cm([c, s, -s, c, o.x, o.y])}BT\n${t}ET Q\n`
    }
    if (o.type === 'image') {
      let ref = o.asset ? undefined : refs.get(o.src?.path ?? '')
      if (o.asset) {
        const img = new mupdf.Image(job.assets[o.asset])
        ref = doc.addImage(img)
      }
      if (!ref) return ''
      const n = next()
      w.xobj[`StI${n}`] = ref
      const { x, y, w: W, h: H, angle, flipX, flipY } = o.frame
      const c = Math.cos(angle), s = Math.sin(angle)
      let ops = `q ${cm([c, s, -s, c, x + W / 2, y + H / 2])}`
      if (o.opacity !== undefined && o.opacity < 1) { w.gs[`StA${n}`] = doc.addObject({ Type: 'ExtGState', ca: o.opacity }); ops += `/StA${n} gs ` }
      if (o.crop) { const [l, t, r, b] = o.crop; ops += `${num(-W / 2 + l * W)} ${num(-H / 2 + t * H)} ${num(W * (1 - l - r))} ${num(H * (1 - t - b))} re W n ` }
      const sx = flipX ? -1 : 1, sy = flipY ? -1 : 1
      return ops + cm([W * sx, 0, 0, -H * sy, (-W / 2) * sx, (H / 2) * sy]) + `/StI${n} Do Q\n`
    }
    if (o.type === 'ink') {
      const seg = inkSegments(o.pts)
      if (!seg.length) return ''
      let p = ''
      let cx = 0, cy = 0
      for (const s of seg) {
        if (s[0] === 'M') { p += `${num(s[1])} ${num(s[2])} m `; cx = s[1]; cy = s[2] }
        else if (s[0] === 'L') { p += `${num(s[1])} ${num(s[2])} l `; cx = s[1]; cy = s[2] }
        else {
          const [, qx, qy, ex, ey] = s as ['Q', number, number, number, number]
          p += [cx + (2 / 3) * (qx - cx), cy + (2 / 3) * (qy - cy), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey].map(num).join(' ') + ' c '
          cx = ex; cy = ey
        }
      }
      return `q ${rgbOps(o.color)} RG ${num(o.width)} w 1 J 1 j ${p}S Q\n`
    }
    const [a, b, c, d] = o.rect
    const box = `${rgbOps(o.color)} rg ${num(a)} ${num(b)} ${num(c - a)} ${num(d - b)} re f`
    if (o.type === 'cover') return `q ${box} Q\n`
    w.gs.StMul = w.gs.StMul ?? doc.addObject({ Type: 'ExtGState', BM: 'Multiply' })
    return `q /StMul gs ${box} Q\n`
  }

  private embedFonts(doc: mupdf.PDFDocument, fonts: { name: string; font: mupdf.Font; lib: boolean; gids: Map<number, number> }[]) {
    const out = new Map<string, mupdf.PDFObject>()
    // Whole-number widths would let long lines drift by a fraction of a point, so write the real ones.
    const exactWidths = (ref: mupdf.PDFObject, f: { font: mupdf.Font; gids: Map<number, number> }) => {
      const w: (number | number[])[] = []
      for (const g of [...new Set(f.gids.values())].sort((a, b) => a - b)) w.push(g, [+(f.font.advanceGlyph(g, 0) * 1000).toFixed(4)])
      const df = ref.get('DescendantFonts', 0)
      if (df.isDictionary()) df.put('W', w)
      // say what each glyph reads as, ligatures included, so search and copy work
      const hex = (t: string) => [...Array(t.length).keys()].map((k) => t.charCodeAt(k).toString(16).padStart(4, '0')).join('')
      const rows = [...f.gids].map(([cp, g]) => `<${g.toString(16).padStart(4, '0')}> <${hex(this.fonts.joined.get(cp) ?? String.fromCodePoint(cp))}>`)
      let cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Stet def /CMapType 2 def\n1 begincodespacerange <0000> <ffff> endcodespacerange\n'
      for (let k = 0; k < rows.length; k += 100) cmap += `${Math.min(100, rows.length - k)} beginbfchar\n${rows.slice(k, k + 100).join('\n')}\nendbfchar\n`
      ref.put('ToUnicode', doc.addStream(cmap + 'endcmap CMapName currentdict /CMap defineresource pop end end', {}))
      return ref
    }
    for (const f of fonts) {
      if (!f.gids.size) continue
      if (!f.lib) { out.set(f.name, exactWidths(doc.addFont(f.font), f)); continue }
      // Subset the full family in a scratch file so only the letters in use are embedded.
      const tmp = new mupdf.PDFDocument()
      const ref = tmp.addFont(f.font)
      const hex = [...new Set(f.gids.values())].map((g) => g.toString(16).padStart(4, '0')).join('')
      tmp.insertPage(-1, tmp.addPage([0, 0, 100, 100], 0, { Font: { F: ref } }, `BT /F 10 Tf <${hex}> Tj ET`))
      try { tmp.subsetFonts() } catch { /* embed in full instead */ }
      out.set(f.name, exactWidths(doc.graftObject(tmp.loadPage(0).getObject().get('Resources', 'Font', 'F')), f))
    }
    return out
  }
}

export type { Crop, ImageObj, PageModel, TextObj }
