import Tesseract from 'tesseract.js'
import type { SrcLine, TextStyle, Word } from '../engine/types.ts'

export const LANGS: [string, string][] = [
  ['eng', 'English'], ['spa', 'Spanish'], ['fra', 'French'], ['deu', 'German'], ['ita', 'Italian'], ['por', 'Portuguese'],
  ['nld', 'Dutch'], ['pol', 'Polish'], ['tur', 'Turkish'], ['swe', 'Swedish'], ['ces', 'Czech'], ['ron', 'Romanian'], ['ind', 'Indonesian'], ['vie', 'Vietnamese'], ['rus', 'Russian'], ['ukr', 'Ukrainian'], ['ell', 'Greek'],
]
export const OCR_SCALE = 300 / 72

let current: { lang: string; worker: Promise<Tesseract.Worker> } | null = null
let report: (p: number) => void = () => {}
function reader(lang: string) {
  if (current?.lang === lang) return current.worker
  current?.worker.then((w) => w.terminate()).catch(() => {})
  const worker = Tesseract.createWorker(lang, 1, {
    workerPath: '/ocr/worker.min.js', corePath: '/ocr', workerBlobURL: false,
    langPath: lang === 'eng' ? '/ocr' : `https://cdn.jsdelivr.net/npm/@tesseract.js-data/${lang}/4.0.0_best_int`,
    logger: (m) => { if (m.status === 'recognizing text') report(m.progress) },
  })
  current = { lang, worker }
  void worker.then((w) => w.setParameters({ tessedit_pageseg_mode: Tesseract.PSM.AUTO, user_defined_dpi: '300' })).catch(() => {})
  worker.catch(() => { if (current?.worker === worker) current = null })
  return worker
}

/** Table borders and rules confuse text recognition, so blank them on the copy that gets read. */
function dropRules(g: CanvasRenderingContext2D, W: number, H: number) {
  const im = g.getImageData(0, 0, W, H), d = im.data, n = W * H
  const lum = new Uint8Array(n), hist = new Uint32Array(256)
  for (let i = 0; i < n; i++) hist[(lum[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8)]++
  let bg = 0
  for (let v = 1; v < 256; v++) if (hist[v] > hist[bg]) bg = v
  const ink = (i: number) => Math.abs(lum[i] - bg) > 70
  const LONG = 100, THIN = 13
  const wipe = new Uint8Array(n)
  const scan = (outer: number, inner: number, at: (a: number, b: number) => number, cross: number) => {
    for (let a = 0; a < outer; a++) for (let b = 0; b < inner; b++) {
      if (!ink(at(a, b))) continue
      const s = b
      while (b < inner && ink(at(a, b))) b++
      if (b - s < LONG) continue
      for (let k = s; k < b; k++) {
        const i = at(a, k)
        let t = 1
        for (let j = i + cross; j < n && ink(j) && t <= THIN; j += cross) t++
        for (let j = i - cross; j >= 0 && ink(j) && t <= THIN; j -= cross) t++
        if (t <= THIN) for (let q = -2; q <= 2; q++) { const j = i + q * cross; if (j >= 0 && j < n) wipe[j] = 1 }
      }
    }
  }
  scan(H, W, (y, x) => y * W + x, W)
  scan(W, H, (x, y) => y * W + x, 1)
  for (let i = 0; i < n; i++) if (wipe[i]) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = bg
  g.putImageData(im, 0, 0)
}

const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1] ?? 0

/** Read one page image and return its lines in page coordinates (points). */
export async function readPage(img: ImageBitmap, scale: number, page: number, lang: string, onProgress: (p: number) => void): Promise<SrcLine[]> {
  const c = document.createElement('canvas')
  c.width = img.width; c.height = img.height
  const g = c.getContext('2d', { willReadFrequently: true })!
  g.drawImage(img, 0, 0)
  dropRules(g, c.width, c.height)
  const w = await reader(lang)
  report = onProgress
  const { data } = await w.recognize(c, {}, { blocks: true, text: false })
  c.width = 0
  const raw: { words: (Word & { conf: number })[]; angle: number; by: number; bx: number; block: number }[] = []
  ;(data.blocks ?? []).forEach((b, bi) => b.paragraphs.forEach((p, pi) => p.lines.forEach((l) => {
    const words = l.words.map((q) => ({ text: q.text.trim(), conf: q.confidence, x0: q.bbox.x0 / scale, y0: q.bbox.y0 / scale, x1: q.bbox.x1 / scale, y1: q.bbox.y1 / scale }))
      .filter((q) => q.text && q.conf > 25 && !/^[|[\]{}_—–=~\\/]+$/.test(q.text) && q.y1 - q.y0 > 1.5)
    if (!words.length) return
    const bl = l.baseline
    raw.push({ words, angle: bl.x1 - bl.x0 > 40 ? Math.atan2(bl.y1 - bl.y0, bl.x1 - bl.x0) : NaN, bx: bl.x0 / scale, by: bl.y0 / scale, block: bi * 1000 + pi })
  })))
  const tilt = median(raw.filter((r) => r.words.length > 3 && !Number.isNaN(r.angle)).map((r) => r.angle))
  const out: SrcLine[] = []
  for (const r of raw) {
    const angle = Number.isNaN(r.angle) || r.words.length < 4 || Math.abs(r.angle - tilt) > 0.02 ? tilt : r.angle
    const h = median(r.words.map((q) => q.y1 - q.y0))
    const parts: (typeof r.words)[] = [[r.words[0]]]
    r.words.slice(1).forEach((q, i) => (q.x0 - r.words[i].x1 > h * 2 ? parts.push([q]) : parts.at(-1)!.push(q)))
    parts.forEach((ws, k) => {
      const text = ws.map((q) => q.text).join(' ')
      const conf = ws.reduce((a, q) => a + q.conf * q.text.length, 0) / ws.reduce((a, q) => a + q.text.length, 0)
      if (conf < 40 || (text.length < 3 && conf < 70)) return
      const tall = /[A-Z0-9bdfhklt]/.test(text), low = /[gjpqy]/.test(text)
      const size = h / ((tall ? 0.7 : 0.48) + (low ? 0.2 : 0))
      const x = ws[0].x0, y = r.by + (x - r.bx) * Math.tan(Number.isNaN(r.angle) ? 0 : r.angle)
      const style: TextStyle = { font: 'lib:tinos', fallback: 'tinos', bold: false, italic: false, size: +size.toFixed(2), color: '#000000', ls: 0, ws: 0 }
      out.push({ id: `p${page}s${out.length}`, kind: 'ocr', x, y, w: (ws.at(-1)!.x1 - x) / Math.cos(angle), angle, size, asc: size * 0.95, desc: size * 0.3, block: r.block + (k ? 1e6 * k + out.length : 0), runs: [{ text, style }], words: ws.map(({ conf: _c, ...q }) => q) })
    })
  }
  return out
}
