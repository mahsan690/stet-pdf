import type { Run, SrcLine, TextObj } from '../engine/types.ts'
import { layout, textOf, tidy } from './textbox.ts'

export interface Block { id: string; lines: SrcLine[] }

const str = (l: SrcLine) => textOf(l.runs)
/** The same lines measured along their own baseline, so a crooked scan groups like a straight page. */
function straighten(lines: SrcLine[], a: number, ox = 0, oy = 0): SrcLine[] {
  const c = Math.cos(a), s = Math.sin(a)
  return lines.map((l) => ({ ...l, angle: l.angle - a, x: (l.x - ox) * c + (l.y - oy) * s, y: -(l.x - ox) * s + (l.y - oy) * c }))
}
const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1] ?? 0
/** Lines that read as one paragraph: same block, size and spacing, and each line full before the next begins. */
export function groupLines(source: SrcLine[]): Block[] {
  const out: Block[] = []
  const tilt = median(source.filter((l) => Math.abs(l.angle) < 0.09).map((l) => l.angle))
  const lines = straighten(source, tilt)
  const original = new Map(source.map((l) => [l.id, l]))
  const right = (l: SrcLine) => l.x + l.w
  let cur: SrcLine[] = []
  const close = () => { if (cur.length) out.push({ id: cur[0].id, lines: cur.map((l) => original.get(l.id)!) }); cur = [] }
  for (const l of lines) {
    const p = cur.at(-1)
    if (p) {
      const lead = l.y - p.y
      const prev = cur.length > 1 ? p.y - cur[cur.length - 2].y : lead
      const near = (q: SrcLine) => q.kind === p.kind && Math.abs(q.x - p.x) < p.size * 3 && Math.abs(q.size - p.size) < p.size * 0.18 && Math.abs(q.y - p.y) < p.size * 24
      const edge = Math.max(...lines.filter(near).map(right))
      const firstWord = l.runs[0].text.split(' ')[0].length * l.size * 0.45
      const bullet = /^([•▪◦‣*–-]|\(?[0-9a-zA-Z]{1,2}[.)])\s/.test(str(l))
      const ok = l.kind === p.kind && p.w > p.size * 8 && (l.kind === 'ocr' || l.runs.some((r) => p.runs.some((q) => q.style.font === r.style.font))) && Math.abs(l.angle) < 0.03 && Math.abs(p.angle) < 0.03 &&
        Math.abs(l.size - p.size) < p.size * (l.kind === 'ocr' ? 0.18 : 0.04) && lead > p.size * 0.85 && lead < p.size * 2.3 &&
        Math.abs(lead - prev) < p.size * (l.kind === 'ocr' ? 0.18 : 0.08) &&
        (cur.length > 1 ? Math.abs(l.x - p.x) : p.x - l.x < p.size * 3 ? Math.max(0, l.x - p.x) : 99) < p.size * 0.35 &&
        right(p) + firstWord > edge - p.size * 0.5 && !bullet
      if (!ok) close()
    }
    cur.push(l)
  }
  close()
  return out
}

let serial = 0
export const newId = () => `o${Date.now().toString(36)}${(serial++).toString(36)}`

export function lineObj(l: SrcLine): TextObj {
  const lh = +(l.size * 1.25).toFixed(3)
  const o: TextObj = { id: newId(), type: 'text', x: l.x, y: l.y, angle: l.angle, w: null, align: 'left', lh, indent: 0, runs: tidy(l.runs), frags: [], boxW: 0, boxH: 0, src: { lines: [l.id] } }
  return { ...o, ...pick(layout(o)) }
}
const pick = (r: ReturnType<typeof layout>) => ({ frags: r.frags, boxW: r.boxW, boxH: r.boxH })

/**
 * Turn a paragraph into one reflowing box, but only if the browser breaks it into exactly the lines
 * the page has. Otherwise return null, and the caller edits line by line so nothing jumps.
 */
export function paragraphObj(source: SrcLine[]): TextObj | null {
  if (source.length < 2) return null
  const angle = median(source.map((l) => l.angle)), o0 = source[0]
  const lines = straighten(source, angle, o0.x, o0.y)
  const lh = (lines.at(-1)!.y - lines[0].y) / (lines.length - 1)
  const rest = lines.slice(1)
  const x = Math.min(...rest.map((l) => l.x)), indent = lines[0].x - x
  const rights = lines.map((l) => l.x + l.w), edge = Math.max(...rights)
  const runs: Run[] = []
  const breaks = [0]
  let n = 0
  lines.forEach((l, k) => {
    for (const r of l.runs) { runs.push({ text: r.text, style: { ...r.style } }); n += r.text.length }
    if (k < lines.length - 1) {
      const t = l.runs.at(-1)!
      const soft = /[A-Za-z]-$/.test(str(l))
      if (!soft && !t.text.endsWith(' ')) { runs.at(-1)!.text += ' '; n++ }
      breaks.push(n)
    }
  })
  const full = rights.slice(0, -1).every((r) => edge - r < lines[0].size * 0.12)
  const spaces = lines.map((l) => l.runs.find((r) => r.text.includes(' '))?.style.ws ?? 0)
  const varied = Math.max(...spaces.slice(0, -1)) - Math.min(...spaces.slice(0, -1)) > lines[0].size * 0.01
  const justify = full && (lines.length > 2 ? varied : Math.abs(spaces[0] - spaces[1]) > lines[0].size * 0.02)
  const last = spaces.at(-1)!
  const tries = justify ? [last, 0, Math.min(...spaces)] : [null]
  for (const ws of tries) for (const slack of [0.4, 1.5, lines[0].size * 0.5]) {
    const rs = tidy(runs.map((r) => ({ text: r.text, style: ws === null ? r.style : { ...r.style, ws, k: r.text.trim() ? r.style.k : 0 } })))
    const o: TextObj = { id: newId(), type: 'text', x: o0.x + x * Math.cos(angle), y: o0.y + x * Math.sin(angle), angle, w: edge - x + (justify ? 0.05 : slack), align: justify ? 'justify' : 'left', lh, indent, runs: rs, frags: [], boxW: 0, boxH: 0, src: { lines: lines.map((l) => l.id) } }
    const r = layout(o)
    if (r.lines.length === breaks.length && r.lines.every((b, k) => b === breaks[k])) return { ...o, ...pick(r) }
  }
  return null
}
