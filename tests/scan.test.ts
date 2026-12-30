import { expect, test } from 'vitest'
import { Engine } from '../src/engine/core.ts'
import { diff, loadFont, pageModel, read, writePpm } from './helpers.ts'

test('a picture-only page is flagged for OCR', () => {
  const e = new Engine(loadFont)
  e.open(read('public/samples/scanned-letter.pdf'))
  expect(e.extract(0).needsOcr).toBe(true)
  e.open(read('public/samples/proposal.pdf'))
  expect(e.extract(0).needsOcr).toBe(false)
})

test('ink is lifted off a scan without touching the rest', async () => {
  const e = new Engine(loadFont)
  e.open(read('tests/fixtures/ocr-layer.pdf'))
  const x = e.extract(0)
  expect(x.needsOcr).toBe(false)
  expect(x.lines.every((l) => l.kind === 'ocr')).toBe(true)
  const lines = x.lines.filter((l) => /rent|Property|Tenant|Flat|Helen/.test(l.runs.map((r) => r.text).join('')))
  const S = 200 / 72
  const before = e.render(0, S)
  const { bytes } = await e.export({ assets: {}, pages: [{ page: pageModel(0), removal: { lines, images: [] }, hidden: [] }] })
  const f = new Engine(loadFont)
  f.open(bytes)
  const after = f.render(0, S)
  writePpm('/tmp/s0.ppm', before); writePpm('/tmp/s1.ppm', after)
  const d = diff(before, after, lines.map((l) => [l.x * S - 20, (l.y - l.size * 1.3) * S - 8, (l.x + l.w) * S + 60, (l.y + l.size * 0.5) * S + 8]))
  console.log(d, lines.map((l) => [l.runs[0].text, l.size, l.angle]))
  expect(d.count).toBe(0)
})
