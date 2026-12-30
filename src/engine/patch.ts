import type { SrcLine } from './types.ts'

export interface Patch { x: number; y: number; w: number; h: number; pw: number; ph: number; rgb: Uint8Array; a: Uint8Array }

/**
 * Lifts the ink of one scanned line off the page. Only the pixels that belonged to letters are
 * repainted, from the paper around them, so texture, stains and neighbouring lines are untouched.
 */
export function liftInk(px: Uint8Array | Uint8ClampedArray, pw: number, ph: number, ox: number, oy: number, scale: number, line: SrcLine): Patch | null {
  const n = pw * ph
  const lum = new Uint8Array(n)
  const hist = new Uint32Array(256)
  for (let i = 0; i < n; i++) { const v = (px[i * 4] * 77 + px[i * 4 + 1] * 150 + px[i * 4 + 2] * 29) >> 8; lum[i] = v; hist[v]++ }
  // paper = the most common tone, slightly smoothed
  let bg = 255, best = -1
  for (let v = 0; v < 256; v++) { let s = 0; for (let k = -4; k <= 4; k++) s += hist[v + k] ?? 0; if (s > best) { best = s; bg = v } }
  const sorted = (() => { const d = new Uint32Array(256); for (let v = 0; v < 256; v++) d[Math.abs(v - bg)] += hist[v]; let c = 0; for (let v = 255; v >= 0; v--) { c += d[v]; if (c > n * 0.01) return v } return 0 })()
  if (sorted < 18) return null // nothing printed here
  const strong = Math.max(12, sorted * 0.42), weak = Math.max(7, sorted * 0.16)
  const dist = (i: number) => Math.abs(lum[i] - bg)

  const cos = Math.cos(line.angle), sin = Math.sin(line.angle)
  const inStrip = (i: number) => {
    const x = (i % pw) / scale + ox - line.x, y = ((i / pw) | 0) / scale + oy - line.y
    const u = x * cos + y * sin, v = -x * sin + y * cos
    return u > -line.size * 0.25 && u < line.w + line.size * 0.25 && v > -line.asc && v < line.desc
  }
  const inWord = (i: number) => {
    if (!line.words) return inStrip(i)
    const x = (i % pw) / scale + ox, y = ((i / pw) | 0) / scale + oy
    return line.words.some((w) => x >= w.x0 - 0.6 && x <= w.x1 + 0.6 && y >= w.y0 - 0.6 && y <= w.y1 + 0.6)
  }

  const inside = (i: number) => inStrip(i) || (!!line.words && inWord(i))

  const ink = new Uint8Array(n)
  for (let i = 0; i < n; i++) ink[i] = dist(i) > strong ? 1 : 0
  const mask = new Uint8Array(n)
  const label = new Int32Array(n)
  const stack: number[] = []
  let id = 0
  type Box = [number, number, number, number]
  const taken: Box[] = []
  const loose: { comp: number[]; box: Box }[] = []
  const S = line.size * scale
  for (let s = 0; s < n; s++) {
    if (!ink[s] || label[s]) continue
    id++
    label[s] = id
    stack.push(s)
    const comp: number[] = []
    let x0 = pw, x1 = 0, y0 = ph, y1 = 0, ins = 0
    while (stack.length) {
      const i = stack.pop()!
      comp.push(i)
      const x = i % pw, y = (i / pw) | 0
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y
      if (inside(i)) ins++
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy
        if (X < 0 || Y < 0 || X >= pw || Y >= ph) continue
        const j = Y * pw + X
        if (ink[j] && !label[j]) { label[j] = id; stack.push(j) }
      }
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1
    const isRule = w > S * 5 && h < S * 0.35
    if (isRule) continue
    if (ins >= comp.length * 0.5 && h < S * 1.9) { for (const i of comp) mask[i] = 1; taken.push([x0, x1, y0, y1]); continue }
    if (h < S * 1.5 && w < S * 2) { loose.push({ comp, box: [x0, x1, y0, y1] }); continue }
    if (!ins) continue
    // Letters touching a box or rule: take the letters, leave the long straight strokes.
    const run = (i: number, step: number, lim: number) => {
      let c = 1
      for (let j = i + step; j >= 0 && j < n && ink[j] && c < lim; j += step) { if (step === 1 && j % pw === 0) break; c++ }
      for (let j = i - step; j >= 0 && j < n && ink[j] && c < lim; j -= step) { if (step === 1 && j % pw === pw - 1) break; c++ }
      return c
    }
    const hl = Math.round(S * 2.5), vl = Math.round(S * 1.4)
    for (const i of comp) if (inWord(i) && run(i, 1, hl) < hl && run(i, pw, vl) < vl) mask[i] = 1
  }

  // OCR boxes are sometimes a letter short: take stragglers that sit right beside the line.
  for (let found = true; found;) {
    found = false
    for (let k = loose.length - 1; k >= 0; k--) {
      const [a0, a1, b0, b1] = loose[k].box
      if (!taken.some(([x0, x1, y0, y1]) => a0 - x1 < S * 0.3 && x0 - a1 < S * 0.3 && Math.min(b1, y1) - Math.max(b0, y0) > (b1 - b0 < S * 0.45 ? -S * 0.12 : Math.min(b1 - b0, y1 - y0) * 0.6))) continue
      for (const i of loose[k].comp) mask[i] = 1
      taken.push(loose[k].box)
      loose.splice(k, 1)
      found = true
    }
  }

  // grow over the soft edges and compression halo
  const grow = (from: Uint8Array, passes: number) => {
    let g = from
    for (let pass = 0; pass < passes; pass++) {
      const next = g.slice()
      for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
        const i = y * pw + x
        if (g[i] || (ink[i] && !mask[i])) continue
        const diag = pass % 2 === 1
        if ((x && g[i - 1]) || (x < pw - 1 && g[i + 1]) || (y && g[i - pw]) || (y < ph - 1 && g[i + pw]) ||
          (diag && ((x && y && g[i - pw - 1]) || (x < pw - 1 && y && g[i - pw + 1]) || (x && y < ph - 1 && g[i + pw - 1]) || (x < pw - 1 && y < ph - 1 && g[i + pw + 1])))) next[i] = 1
      }
      g = next
    }
    return g
  }
  const grown = grow(mask, Math.max(3, Math.round(scale * 0.8)))
  const allInk = grow(ink, Math.max(2, Math.round(scale * 0.6)))
  let any = 0
  for (let i = 0; i < n; i++) any += grown[i]
  if (!any) return null

  // repaint from clean paper nearby, widening the search until every pixel is filled
  const rgb = new Uint8Array(n * 3)
  const done = new Uint8Array(n)
  const W = pw + 1
  const iw = new Float64Array(W * (ph + 1)), ic = [0, 1, 2].map(() => new Float64Array(W * (ph + 1)))
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
    const i = y * pw + x, k = (y + 1) * W + x + 1
    const ok = !grown[i] && !allInk[i] && dist(i) <= weak * 1.5 ? 1 : 0
    iw[k] = ok + iw[k - 1] + iw[k - W] - iw[k - W - 1]
    for (let c = 0; c < 3; c++) ic[c][k] = ok * px[i * 4 + c] + ic[c][k - 1] + ic[c][k - W] - ic[c][k - W - 1]
  }
  // match the grain of the paper, so the repair does not look like a smooth smudge
  let gs = 0, gn = 0
  for (let i = 1; i < n; i++) if (i % pw && !allInk[i] && !allInk[i - 1] && !grown[i] && !grown[i - 1]) { const d = lum[i] - lum[i - 1]; if (Math.abs(d) < weak) { gs += d * d; gn++ } }
  const grain = gn ? Math.sqrt(gs / gn / 2) : 0
  let seed = 7
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  for (let rad = 3; rad < Math.max(pw, ph) * 2; rad = Math.ceil(rad * 1.8)) {
    let left = 0
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
      const i = y * pw + x
      if (!grown[i] || done[i]) continue
      const xa = Math.max(0, x - rad), xb = Math.min(pw, x + rad + 1), ya = Math.max(0, y - rad), yb = Math.min(ph, y + rad + 1)
      const sum = (t: Float64Array) => t[yb * W + xb] - t[ya * W + xb] - t[yb * W + xa] + t[ya * W + xa]
      const w = sum(iw)
      if (w < Math.min(60, rad * rad)) { left++; continue }
      const g = (rnd() + rnd() + rnd() - 1.5) * 2 * grain
      for (let c = 0; c < 3; c++) rgb[i * 3 + c] = Math.max(0, Math.min(255, Math.round(sum(ic[c]) / w + g)))
      done[i] = 1
    }
    if (!left) break
  }
  const a = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    if (done[i]) a[i] = 255
    else for (let c = 0; c < 3; c++) rgb[i * 3 + c] = bg
  }
  return { x: ox, y: oy, w: pw / scale, h: ph / scale, pw, ph, rgb, a }
}
