import { expect, test } from 'vitest'
import { Engine } from '../src/engine/core.ts'
import { diff, loadFont, pageModel, plain, read, toObj, writePpm } from './helpers.ts'

const S = 3
const PDF = 'tests/fixtures/digital.pdf'

test('removing and rewriting every line reproduces the page', async () => {
  const e = new Engine(loadFont)
  e.open(read(PDF))
  const x = e.extract(0)
  const before = e.render(0, S)
  const { bytes } = await e.export({ assets: {}, pages: [{ page: pageModel(0, x.lines.map((l) => toObj(e, l))), removal: { lines: x.lines, images: [] }, hidden: [] }, plain(1)] })
  const f = new Engine(loadFont)
  f.open(bytes)
  const after = f.render(0, S)
  writePpm('/tmp/before.ppm', before); writePpm('/tmp/after.ppm', after)
  const d = diff(before, after)
  console.log(d, bytes.length)
  expect(d.max).toBeLessThan(110) // quarter-pixel antialiasing only
  expect(d.share).toBeLessThan(0.005)
  expect(f.extract(0).lines.map((l) => l.runs.map((r) => r.text).join('')).sort()).toEqual(x.lines.map((l) => l.runs.map((r) => r.text).join('')).sort())
})

test('editing one line leaves every other pixel identical', async () => {
  const e = new Engine(loadFont)
  e.open(read(PDF))
  const x = e.extract(0)
  const l = x.lines.find((q) => q.runs[0].text.startsWith('year'))!
  const before = e.render(0, S)
  const { bytes } = await e.export({ assets: {}, pages: [{ page: pageModel(0, [toObj(e, l, (s) => s.replace('two', 'zwölf Ω'))]), removal: { lines: [l], images: [] }, hidden: [] }, plain(1)] })
  const f = new Engine(loadFont)
  f.open(bytes)
  const after = f.render(0, S)
  writePpm('/tmp/edited.ppm', after)
  const d = diff(before, after, [[0, Math.floor((l.y - 10.5) * S), before.w, Math.ceil((l.y + 4) * S)]])
  console.log(d)
  expect(d.count).toBe(0)
  expect(f.extract(0).lines.some((q) => q.runs.map((r) => r.text).join('').includes('zwölf Ω'))).toBe(true)
  expect(diff(e.render(1, S), f.render(1, S)).count).toBe(0)
})

test('pictures can be lifted out and moved without loss', async () => {
  const e = new Engine(loadFont)
  e.open(read(PDF))
  const x = e.extract(0)
  const before = e.render(0, S)
  const { bytes } = await e.export({ assets: {}, pages: [{ page: pageModel(0, x.images.map((im) => ({ id: im.path, type: 'image', frame: im.frame, crop: im.crop, src: { path: im.path } }))), removal: { lines: [], images: x.images.map((q) => q.path) }, hidden: [] }, plain(1)] })
  const f = new Engine(loadFont)
  f.open(bytes)
  const d = diff(before, f.render(0, S))
  console.log(d)
  expect(d.max).toBeLessThan(3)
  const bm = e.imageBitmap(0, '1')!
  expect([bm.w, bm.h, bm.data[3], bm.data[(100 * 200 + 100) * 4 + 3]]).toEqual([200, 200, 0, 200])
})
