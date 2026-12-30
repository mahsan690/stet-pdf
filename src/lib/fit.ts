import { engine } from '../engine/client.ts'
import type { Rect, SrcLine, TextStyle } from '../engine/types.ts'
import { loadLib } from './fonts.ts'
import { textOf } from './textbox.ts'

const FAMILIES = ['tinos', 'arimo', 'carlito', 'cousine', 'gelasio']
const CUTS: [boolean, boolean][] = [[false, false], [true, false], [false, true]]
/** Fetch the comparison fonts early, while OCR is still running. */
export const warmFit = () => Promise.all(FAMILIES.flatMap((f) => CUTS.map(([b, i]) => loadLib(f, b, i).catch(() => undefined))))

const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1] ?? 0
interface Ink { text: string; line: number; l: number; r: number; t: number; b: number }

/**
 * Work out how scanned lines were set: which typeface, weight, size and colour, and exactly where
 * they sit. Each candidate is drawn and compared with the scan.
 */
export async function fitLines(page: number, lines: SrcLine[]): Promise<SrcLine[]> {
  const ws = lines.flatMap((l) => l.words ?? [])
  if (!ws.length) return lines
  const pad = 3
  const area: Rect = [Math.min(...ws.map((w) => w.x0)) - pad, Math.min(...ws.map((w) => w.y0)) - pad, Math.max(...ws.map((w) => w.x1)) + pad * 3, Math.max(...ws.map((w) => w.y1)) + pad]
  area[0] = Math.max(0, area[0]); area[1] = Math.max(0, area[1])
  const k = Math.min(400 / 72, 4000 / (area[2] - area[0]))
  const [bmp] = await Promise.all([engine.render(page, k, undefined, area), warmFit()])
  const c = document.createElement('canvas')
  c.width = bmp.width; c.height = bmp.height
  const g = c.getContext('2d', { willReadFrequently: true })!
  g.drawImage(bmp, 0, 0)
  const W = c.width, H = c.height, px = g.getImageData(0, 0, W, H).data
  const ox = Math.floor(area[0] * k) / k, oy = Math.floor(area[1] * k) / k

  const lum = new Uint8Array(W * H), hist = new Uint32Array(256)
  for (let i = 0; i < lum.length; i++) hist[(lum[i] = (px[i * 4] * 77 + px[i * 4 + 1] * 150 + px[i * 4 + 2] * 29) >> 8)]++
  let bg = 0
  for (let v = 1; v < 256; v++) if (hist[v] > hist[bg]) bg = v
  let far = 0
  for (let v = 0, n = 0; v < 256; v++) { n = 0; for (let q = 0; q < 256; q++) if (Math.abs(q - bg) >= v) n += hist[q]; if (n > lum.length * 0.012) far = v }
  const contrast = Math.max(30, far)
  const cov = (i: number) => Math.min(1, Math.max(0, (Math.abs(lum[i] - bg) - contrast * 0.12) / (contrast * 0.8)))

  // tight ink box for every word
  const inks: Ink[] = []
  lines.forEach((l, li) => l.words?.forEach((w) => {
    let x0 = Math.max(0, Math.floor((w.x0 - ox) * k) - 2), x1 = Math.min(W, Math.ceil((w.x1 - ox) * k) + 2), y0 = Math.max(0, Math.floor((w.y0 - oy) * k) - 2), y1 = Math.min(H, Math.ceil((w.y1 - oy) * k) + 2)
    const row = (y: number) => { let s = 0; for (let x = x0; x < x1; x++) if (cov(y * W + x) > 0.45) s++; return s }
    const col = (x: number) => { let s = 0; for (let y = y0; y < y1; y++) if (cov(y * W + x) > 0.45) s++; return s }
    while (y0 < y1 && row(y0) < 1) y0++
    while (y1 > y0 && row(y1 - 1) < 1) y1--
    while (x0 < x1 && col(x0) < 1) x0++
    while (x1 > x0 && col(x1 - 1) < 1) x1--
    if (x1 - x0 > 1 && y1 - y0 > 2) inks.push({ text: w.text, line: li, l: x0, r: x1, t: y0, b: y1 })
  }))
  if (!inks.length) return lines

  const test = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  test.fontKerning = 'none'
  const m100 = (font: string, t: string) => {
    test.font = font.replace('$', '200')
    const m = test.measureText(t)
    return { l: -m.actualBoundingBoxLeft / 200, r: m.actualBoundingBoxRight / 200, a: m.actualBoundingBoxAscent / 200, d: m.actualBoundingBoxDescent / 200, adv: m.width / 200 }
  }
  const probe = [...inks].filter((q) => /[\p{L}\p{N}]{2}/u.test(q.text)).sort((a, b) => b.r - b.l - (a.r - a.l)).slice(0, 14)
  const use = probe.length ? probe : inks.slice(0, 6)
  let best = { score: -9, fam: 'tinos', bold: false, italic: false, size: lines[0].size * k, css: '' }
  for (const fam of FAMILIES) for (const [bold, italic] of CUTS) {
    const css = `${italic ? 'italic ' : ''}${bold ? 700 : 400} $px "lib-${fam}"`
    const ms = use.map((q) => m100(css, q.text))
    const size = median(use.map((q, i) => (q.r - q.l) / (ms[i].r - ms[i].l || 1)))
    const eh = median(use.map((q, i) => Math.abs((ms[i].a + ms[i].d) * size - (q.b - q.t)) / (q.b - q.t)))
    const ew = median(use.map((q, i) => Math.abs((ms[i].r - ms[i].l) * size - (q.r - q.l)) / (q.r - q.l)))
    let hit = 0, tot = 0
    use.slice(0, 7).forEach((q, i) => {
      const w = q.r - q.l, h = q.b - q.t
      test.canvas.width = w; test.canvas.height = h
      test.fontKerning = 'none'
      test.font = css.replace('$', String(size))
      test.fillText(q.text, -ms[i].l * size, ms[i].a * size)
      const d = test.getImageData(0, 0, w, h).data
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const a = d[(y * w + x) * 4 + 3] / 255, b = cov((y + q.t) * W + x + q.l); hit += Math.min(a, b); tot += Math.max(a, b) }
    })
    const score = hit / (tot || 1) - eh * 1.2 - ew * 1.5
    if (score > best.score) best = { score, fam, bold, italic, size, css }
  }

  let size = best.size / k
  const snap = Math.round(size * 2) / 2
  if (Math.abs(snap - size) / size < 0.025) size = snap
  size = +size.toFixed(2)
  const S = size * k

  // ink colour from the solid core of the strokes
  const cols: number[][] = [[], [], []]
  for (const q of use) for (let y = q.t; y < q.b; y++) for (let x = q.l; x < q.r; x++) { const i = y * W + x; if (cov(i) > 0.92) for (let ch = 0; ch < 3; ch++) cols[ch].push(px[i * 4 + ch]) }
  const color = cols[0].length > 8 ? '#' + cols.map((v) => median(v).toString(16).padStart(2, '0')).join('') : '#000000'

  return lines.map((l, li) => {
    const mine = inks.filter((q) => q.line === li)
    const style: TextStyle = { font: `lib:${best.fam}`, fallback: best.fam, bold: best.bold, italic: best.italic, size, color, ls: 0, ws: 0 }
    const text = textOf(l.runs)
    if (!mine.length) return { ...l, runs: [{ text, style }] }
    const cos = Math.cos(l.angle), tan = Math.tan(l.angle)
    const f = mine[0], z = mine.at(-1)!
    const mf = m100(best.css, f.text), mt = m100(best.css, text)
    const x = f.l / k + ox - mf.l * size
    const want = (z.r - f.l) / k / cos, have = (mt.r - mt.l) * size
    const spaces = (text.match(/ /g) ?? []).length
    const lim = (v: number, a: number) => Math.max(-a, Math.min(a, v))
    if (spaces) style.ws = +lim((want - have) / spaces, size * 0.35).toFixed(4)
    else if (text.length > 1) style.ls = +lim((want - have) / (text.length - 1), size * 0.06).toFixed(4)
    const y = median(mine.map((q) => { const m = m100(best.css, q.text); return (q.b - m.d * S) / k + oy - (q.l / k + ox - x) * tan }))
    return { ...l, x, y, w: want, size, asc: Math.max(l.asc, size * 0.95), desc: Math.max(l.desc, size * 0.3), runs: [{ text, style }] }
  })
}
