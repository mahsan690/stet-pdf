import { expect, test } from 'vitest'
import { Engine } from '../src/engine/core.ts'
import { diff, loadFont, pageModel, read, toObj } from './helpers.ts'

// Ligatures, kerning, superscripts, Type 1, TrueType and Type 3 fonts, tabs, rotation.
for (const name of ['office', 'latex', 'browser', 'variable-font', 'rotated'])
  test(`${name}: every line can be lifted out and set again in place`, async () => {
    const e = new Engine(loadFont)
    e.open(read(`tests/fixtures/${name}.pdf`))
    const x = e.extract(0)
    expect(x.lines.length).toBeGreaterThan(3)
    expect(x.lines.every((l) => l.runs.every((r) => r.style.font.startsWith('doc:')))).toBe(true)
    const a = e.render(0, 2)
    const { bytes, missing } = await e.export({ assets: {}, pages: [{ page: pageModel(0, x.lines.map((l) => toObj(e, l))), removal: { lines: x.lines, images: [] }, hidden: [] }] })
    expect(missing).toEqual([])
    const f = new Engine(loadFont)
    f.open(bytes)
    const b = f.render(0, 2)
    expect(diff(a, b).share).toBeLessThan(0.02)
    let far = 0
    for (let i = 0; i < a.data.length; i += 4) if (Math.abs(a.data[i] - b.data[i]) > 128) far++
    expect(far / (a.w * a.h)).toBeLessThan(0.001)
    // still searchable, ligatures spelled out
    const read1 = (q: Engine) => { const y = q.extract(0); const m = new Map(y.ligatures); return y.lines.map((l) => l.runs.map((r) => [...r.text].map((c) => m.get(c.codePointAt(0)!) ?? c).join('')).join('')).sort() }
    expect(read1(f)).toEqual(read1(e))
  })
