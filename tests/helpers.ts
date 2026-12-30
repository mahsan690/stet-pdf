import fs from 'node:fs'
import { Engine } from '../src/engine/core.ts'
import type { ExportPage, Frag, PageModel, SrcLine, TextObj } from '../src/engine/types.ts'

export const loadFont = async (id: string, v: string) => new Uint8Array(fs.readFileSync(`public/fonts/${id}-${v}.ttf`))
export const read = (f: string) => new Uint8Array(fs.readFileSync(f))

/** Lay a source line out the way the browser does: natural advances plus spacing. */
export function toObj(e: Engine, l: SrcLine, edit: (s: string) => string = (s) => s): TextObj {
  const frags: Frag[] = []
  let x = 0
  const runs = l.runs.map((r) => ({ ...r, text: edit(r.text) }))
  for (const r of runs) {
    const f = e.fonts.entries.find((q) => q.id === r.style.font)!
    frags.push({ text: r.text, x, y: -(r.style.r ?? 0), style: r.style })
    for (const c of r.text) x += e.fonts.advance(f, c.codePointAt(0)!) * r.style.size + r.style.ls + (r.style.k ?? 0) + (c === ' ' ? r.style.ws : 0)
  }
  return { id: l.id, type: 'text', x: l.x, y: l.y, angle: l.angle, w: null, align: 'left', lh: l.size * 1.2, indent: 0, runs, frags, boxW: x, boxH: l.size * 1.2, src: { lines: [l.id] } }
}
export const pageModel = (src: number, objs: PageModel['objs'] = []): PageModel => ({ key: `p${src}`, src, w: 0, h: 0, rot: 0, objs })
export const plain = (src: number): ExportPage => ({ page: pageModel(src), removal: { lines: [], images: [] }, hidden: [] })

export function diff(a: { data: Uint8ClampedArray; w: number; h: number }, b: typeof a, skip: [number, number, number, number][] = []) {
  let max = 0, count = 0
  if (a.w !== b.w || a.h !== b.h) throw new Error('size changed')
  for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
    if (skip.some((r) => x >= r[0] && x < r[2] && y >= r[1] && y < r[3])) continue
    const i = (y * a.w + x) * 4
    const d = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]))
    if (d) count++
    if (d > max) max = d
  }
  return { max, count, share: count / (a.w * a.h) }
}
export function writePpm(f: string, a: { data: Uint8ClampedArray; w: number; h: number }) {
  const b = Buffer.alloc(a.w * a.h * 3)
  for (let i = 0; i < a.w * a.h; i++) { b[i * 3] = a.data[i * 4]; b[i * 3 + 1] = a.data[i * 4 + 1]; b[i * 3 + 2] = a.data[i * 4 + 2] }
  fs.writeFileSync(f, Buffer.concat([Buffer.from(`P6 ${a.w} ${a.h} 255\n`), b]))
}
