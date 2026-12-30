export type Seg = ['M' | 'L', number, number] | ['Q', number, number, number, number]

/** Smooth a freehand stroke: curves through the midpoints of the recorded points. */
export function inkSegments(p: [number, number][]): Seg[] {
  if (!p.length) return []
  if (p.length === 1) return [['M', p[0][0], p[0][1]], ['L', p[0][0] + 0.01, p[0][1]]]
  const out: Seg[] = [['M', p[0][0], p[0][1]]]
  for (let i = 1; i < p.length - 1; i++) out.push(['Q', p[i][0], p[i][1], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2])
  const l = p[p.length - 1]
  out.push(['L', l[0], l[1]])
  return out
}
export const inkPath = (p: [number, number][]) => inkSegments(p).map((s) => s[0] + s.slice(1).map((v) => (v as number).toFixed(2)).join(' ')).join('')
