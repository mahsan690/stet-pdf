import type { Crop, Frame, Matrix, Rect } from './types.ts'

/** A small PDF content-stream reader. It only understands enough to find where images are drawn. */
export interface Op { op: string; args: string[]; start: number; end: number }

const WS = new Set([0, 9, 10, 12, 13, 32])
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37])

export function* readOps(b: Uint8Array): Generator<Op> {
  let i = 0
  const n = b.length
  let args: string[] = []
  let start = -1
  const str = (a: number, z: number) => {
    let s = ''
    for (let k = a; k < z; k++) s += String.fromCharCode(b[k])
    return s
  }
  while (i < n) {
    const c = b[i]
    if (WS.has(c)) { i++; continue }
    if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue }
    const t0 = i
    if (start < 0) start = i
    if (c === 40) {
      let d = 0
      do {
        if (b[i] === 92) i++
        else if (b[i] === 40) d++
        else if (b[i] === 41) d--
        i++
      } while (i < n && d > 0)
      args.push('()')
      continue
    }
    if (c === 60 && b[i + 1] !== 60) { while (i < n && b[i] !== 62) i++; i++; args.push('<>'); continue }
    if (c === 60 || (c === 62 && b[i + 1] === 62)) { i += 2; args.push(c === 60 ? '<<' : '>>'); continue }
    if (c === 47) {
      i++
      while (i < n && !WS.has(b[i]) && !DELIM.has(b[i])) i++
      args.push(str(t0, i).replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))))
      continue
    }
    if (DELIM.has(c)) { i++; args.push(String.fromCharCode(c)); continue }
    while (i < n && !WS.has(b[i]) && !DELIM.has(b[i])) i++
    const tok = str(t0, i)
    if (/^[+-]?[\d.]/.test(tok) || tok === 'true' || tok === 'false' || tok === 'null' || /^-/.test(tok)) { args.push(tok); continue }
    if (tok === 'BI') {
      // skip an inline image: find ID, then EI surrounded by white space
      while (i < n && !(b[i] === 73 && b[i + 1] === 68 && WS.has(b[i + 2]))) i++
      i += 3
      while (i < n && !(b[i] === 69 && b[i + 1] === 73 && WS.has(b[i - 1]) && (i + 2 >= n || WS.has(b[i + 2])))) i++
      i += 2
    }
    yield { op: tok, args, start, end: i }
    args = []
    start = -1
  }
}

/** a, then b (row-vector convention, as in PDF) */
export const mul = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
]
export const invert = (m: Matrix): Matrix => {
  const d = m[0] * m[3] - m[1] * m[2] || 1e-9
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d]
}
export const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
export const bboxOf = (m: Matrix, r: Rect): Rect => {
  const p = [apply(m, r[0], r[1]), apply(m, r[2], r[1]), apply(m, r[0], r[3]), apply(m, r[2], r[3])]
  const xs = p.map((q) => q[0]), ys = p.map((q) => q[1])
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}
export const intersect = (a: Rect | null, b: Rect): Rect => a ? [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])] : b

/** Unit-square image matrix (y-down page space) to a frame people can drag. */
export function frameOf(m: Matrix): Frame {
  // PDF images are drawn with their top row at y = 1
  const ox = m[4] + m[2], oy = m[5] + m[3]
  const ux = m[0], uy = m[1], vx = -m[2], vy = -m[3]
  let w = Math.hypot(ux, uy)
  let angle = Math.atan2(uy, ux)
  const det = ux * vy - uy * vx
  let h = Math.abs(det) / (w || 1)
  let flipX = false, flipY = det < 0
  if (Math.abs(Math.abs(angle) - Math.PI) < 1e-3) { angle = 0; flipX = true; flipY = !flipY }
  const cx = ox + (ux + vx) / 2, cy = oy + (uy + vy) / 2
  w = Math.max(w, 0.1); h = Math.max(h, 0.1)
  const r = (v: number) => +v.toFixed(3)
  return { x: r(cx - w / 2), y: r(cy - h / 2), w: r(w), h: r(h), angle, flipX, flipY }
}

export function cropOf(m: Matrix, clip: Rect | null): Crop | null {
  if (!clip) return null
  const axis = Math.abs(m[1]) + Math.abs(m[2]) < 0.01 * (Math.abs(m[0]) + Math.abs(m[3]))
  if (!axis) return null
  const b = bboxOf(m, [0, 0, 1, 1])
  const w = b[2] - b[0], h = b[3] - b[1]
  if (w <= 0 || h <= 0) return null
  const c: Crop = [(clip[0] - b[0]) / w, (clip[1] - b[1]) / h, (b[2] - clip[2]) / w, (b[3] - clip[3]) / h]
  const out = c.map((v) => Math.min(1, Math.max(0, v))) as Crop
  if (out.every((v) => v < 0.004) || out[0] + out[2] >= 0.99 || out[1] + out[3] >= 0.99) return null
  return out
}
