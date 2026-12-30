import { create } from 'zustand'
import { engine } from './engine/client.ts'
import type { Extract, ImageObj, Obj, PageModel, Removal, SrcLine, TextObj, TextStyle } from './engine/types.ts'
import { addDocFonts, clearDocFonts, ensure, ligatures, loadStrut, restyle } from './lib/fonts.ts'
import { fitLines, warmFit } from './lib/fit.ts'
import { OCR_SCALE, readPage } from './lib/ocr.ts'
import { groupLines, lineObj, newId, paragraphObj, type Block } from './lib/paragraph.ts'
import { layout, mapRange, textOf } from './lib/textbox.ts'

export type Tool = 'edit' | 'text' | 'image' | 'pen' | 'highlight' | 'cover'
export interface PageInfo extends Extract { blocks: Block[]; ocr: 'none' | 'queued' | 'reading' | 'done' | 'failed'; own: boolean }
export interface Asset { url: string; bytes?: Uint8Array<ArrayBuffer>; w: number; h: number }

interface State {
  stage: 'home' | 'opening' | 'editor'
  password: null | 'open' | 'owner' | 'wrong'
  name: string
  pages: PageModel[]
  info: Record<number, PageInfo>
  past: PageModel[][]
  future: PageModel[][]
  saved: PageModel[] | null
  tool: Tool
  unit: 'paragraph' | 'line'
  sel: { page: string; id: string } | null
  /** true while the caret is inside the selected text */
  typing: boolean
  range: [number, number]
  zoom: number
  current: number
  lang: string
  ocrNow: { page: number; p: number } | null
  toast: { text: string; kind: 'info' | 'error' } | null
  exporting: boolean
  draft: { text: TextStyle; align: TextObj['align']; pen: string; penW: number; marker: string }
}

const plainStyle: TextStyle = { font: 'lib:arimo', fallback: 'arimo', bold: false, italic: false, size: 12, color: '#14202b', ls: 0, ws: 0 }
export const useApp = create<State>(() => ({
  stage: 'home', password: null, name: '', pages: [], info: {}, past: [], future: [], saved: null, tool: 'edit', unit: 'paragraph', sel: null, typing: false, range: [0, 0],
  zoom: 1.25, current: 0, lang: 'eng', ocrNow: null, toast: null, exporting: false,
  draft: { text: plainStyle, align: 'left', pen: '#1f5fd0', penW: 2, marker: '#ffe45c' },
}))
const set = useApp.setState, get = useApp.getState
export const assets = new Map<string, Asset>()

let toastTimer = 0
export function toast(text: string, kind: 'info' | 'error' = 'info') {
  clearTimeout(toastTimer)
  set({ toast: { text, kind } })
  toastTimer = window.setTimeout(() => set({ toast: null }), kind === 'error' ? 7000 : 4000)
}

// ------------------------------------------------------------------ opening

let bytes: Uint8Array | null = null
export async function openFile(file: File | { name: string; bytes: Uint8Array }) {
  const { stage } = get()
  if (stage === 'editor' && dirty() && !confirm('Open another PDF? Edits you have not downloaded will be lost.')) return
  if (!/\.pdf$/i.test(file.name) && !(file instanceof File && file.type === 'application/pdf')) return toast('That file is not a PDF. Choose a file that ends in .pdf.', 'error')
  set({ stage: 'opening', name: file.name.replace(/\.pdf$/i, ''), password: null })
  try { bytes = file instanceof File ? new Uint8Array(await file.arrayBuffer()) : file.bytes } catch { set({ stage: 'home' }); return toast('The file could not be read from your device.', 'error') }
  await load('')
}
export async function load(pass: string) {
  try {
    const pages = await engine.open(bytes!, pass)
    await loadStrut()
    reset()
    set({ stage: 'editor', password: null, pages: pages.map((p, i) => ({ key: `p${i}`, src: i, w: p.w, h: p.h, rot: 0, objs: [] })) })
    set({ saved: get().pages })
    void loadLibDefault()
  } catch (e) {
    const m = (e as Error).message
    if (m === 'password:open') return set({ password: pass ? 'wrong' : 'open' })
    if (m === 'password:owner') return set({ password: pass ? 'wrong' : 'owner' })
    set({ stage: 'home', password: null })
    toast('This PDF could not be opened. The file may be damaged or incomplete.', 'error')
  }
}
const loadLibDefault = () => ensure([plainStyle])
function reset() {
  clearDocFonts()
  for (const a of assets.values()) URL.revokeObjectURL(a.url)
  assets.clear()
  reading.clear()
  pictures.clear()
  queue.length = 0
  session++
  set({ pages: [], info: {}, past: [], future: [], sel: null, typing: false, tool: 'edit', current: 0, ocrNow: null })
}
export function closeDoc() {
  if (dirty() && !confirm('Close this PDF? Edits you have not downloaded will be lost.')) return
  reset()
  set({ stage: 'home', saved: null })
}
export const dirty = () => get().stage === 'editor' && get().saved !== get().pages

// ------------------------------------------------------------------ reading pages

let session = 0
const reading = new Map<number, Promise<void>>()
export function readInfo(src: number): Promise<void> {
  if (!reading.has(src)) {
    const mine = session
    reading.set(src, engine.extract(src).then(async (x) => {
      for (const [cp, t] of x.ligatures) ligatures.set(cp, t)
      await addDocFonts(x.fonts)
      if (mine !== session) return
      set((s) => ({ info: { ...s.info, [src]: { ...x, blocks: groupLines(x.lines), ocr: x.needsOcr ? 'queued' : 'none', own: false } } }))
      if (x.lines.some((l) => l.kind === 'ocr')) void warmFit()
      if (x.needsOcr) runOcr(src)
    }).catch((e) => { console.error(e); if (mine === session) set((s) => ({ info: { ...s.info, [src]: { lines: [], images: [], fonts: [], ligatures: [], needsOcr: false, blocks: [], ocr: 'none', own: false } } })) }))
  }
  return reading.get(src)!
}

const queue: number[] = []
let busy = false
export function runOcr(src: number) {
  if (!queue.includes(src)) queue.push(src)
  set((s) => ({ info: { ...s.info, [src]: { ...s.info[src], ocr: 'queued' } } }))
  void pump()
}
async function pump() {
  if (busy) return
  busy = true
  while (queue.length) {
    // whatever the person is looking at goes first
    const here = get().pages[get().current]?.src
    const k = Math.max(0, queue.indexOf(here ?? -1))
    const src = queue.splice(k, 1)[0]
    const mine = session
    const put = (p: Partial<PageInfo>) => { if (mine === session) set((s) => ({ info: { ...s.info, [src]: { ...s.info[src], ...p } } })) }
    put({ ocr: 'reading' })
    set({ ocrNow: { page: src, p: 0 } })
    try {
      void warmFit()
      const img = await engine.render(src, OCR_SCALE)
      const lines = await readPage(img, OCR_SCALE, src, get().lang, (p) => { if (mine === session) set({ ocrNow: { page: src, p } }) })
      if (mine !== session) continue
      const keep = get().info[src].lines.filter((l) => l.kind === 'native')
      // on pages that also hold real text, only add what was missing
      const fresh = lines.filter((l) => !keep.some((q) => Math.abs(q.y - l.y) < q.size * 0.6 && Math.min(q.x + q.w, l.x + l.w) - Math.max(q.x, l.x) > Math.min(q.w, l.w) * 0.4))
      const all = [...keep, ...fresh]
      put({ lines: all, blocks: groupLines(all), ocr: 'done', own: true })
      if (!fresh.length && !keep.length) toast(`No readable text was found on page ${src + 1}. You can still add text and images.`)
    } catch (e) {
      console.error(e)
      put({ ocr: 'failed' })
      if (mine === session) toast('Text recognition could not finish. Check your connection, then choose Read again.', 'error')
    }
  }
  busy = false
  set({ ocrNow: null })
}
export function changeLang(lang: string) {
  set({ lang })
  for (const [k, v] of Object.entries(get().info)) if (v.ocr !== 'none') runOcr(+k)
}

// ------------------------------------------------------------------ editing

export function commit(fn: (pages: PageModel[]) => PageModel[], merge = false) {
  set((s) => {
    const pages = fn(s.pages)
    if (pages === s.pages) return s
    return merge ? { pages } : { pages, past: [...s.past.slice(-99), s.pages], future: [] }
  })
}
const onPage = (key: string, fn: (o: Obj[]) => Obj[]) => (pages: PageModel[]) => pages.map((p) => (p.key === key ? { ...p, objs: fn(p.objs) } : p))
export const addObj = (key: string, o: Obj, merge = false) => commit(onPage(key, (l) => [...l, o]), merge)
export const patchObj = (key: string, id: string, patch: Partial<Obj>, merge = false) => commit(onPage(key, (l) => l.map((o) => (o.id === id ? ({ ...o, ...patch } as Obj) : o))), merge)
export const findObj = (s: State): Obj | undefined => (s.sel ? s.pages.find((p) => p.key === s.sel!.page)?.objs.find((o) => o.id === s.sel!.id) : undefined)

/** Remember the state before a drag or a stretch of typing, so it undoes as one step. */
let mark: PageModel[] | null = null
export const begin = () => { mark = get().pages }
export function finish() {
  const m = mark
  mark = null
  if (opened) return // part of the edit in progress
  if (m && m !== get().pages) set((s) => ({ past: [...s.past.slice(-99), m], future: [] }))
}

export function undo() { finishTyping(); set((s) => { const p = s.past.at(-1); return p ? { pages: p, past: s.past.slice(0, -1), future: [s.pages, ...s.future], sel: null, typing: false } : s }) }
export function redo() { finishTyping(); set((s) => { const f = s.future[0]; return f ? { pages: f, future: s.future.slice(1), past: [...s.past, s.pages], sel: null, typing: false } : s }) }

/** What the text looked like when the caret went in, to tell a real edit from a visit. */
let opened: { page: string; id: string; was: string; fresh: boolean; before: PageModel[] } | null = null
const finger = (o: Obj) => (o.type === 'text' ? JSON.stringify([o.runs, o.x.toFixed(2), o.y.toFixed(2), o.w, o.align, o.lh]) : JSON.stringify(o))

export function startTyping(page: string, o: TextObj, fresh: boolean, before: PageModel[]) {
  opened = { page, id: o.id, was: finger(o), fresh, before }
  set({ sel: { page, id: o.id }, typing: true, range: [0, 0], tool: 'edit' })
}
export function finishTyping() {
  const op = opened
  opened = null
  if (!op) { if (get().typing) set({ typing: false }); return }
  const o = get().pages.find((p) => p.key === op.page)?.objs.find((q) => q.id === op.id)
  set({ typing: false })
  if (!o) return
  const empty = o.type === 'text' && !textOf(o.runs).trim()
  if (op.fresh && (finger(o) === op.was || (empty && !(o as TextObj).src))) {
    // nothing changed: put the original back exactly as it was
    set({ pages: op.before, sel: null })
    return
  }
  if (empty) {
    commit(onPage(op.page, (l) => ((o as TextObj).src ? l.map((q) => (q.id === o.id ? ({ ...o, gone: true } as Obj) : q)) : l.filter((q) => q.id !== o.id))), true)
    set({ sel: null })
  }
  if (get().pages !== op.before) set((s) => ({ past: [...s.past.slice(-99), op.before], future: [] }))
}
export function deselect() { finishTyping(); if (get().sel) set({ sel: null }) }

export async function editLines(page: PageModel, lines: SrcLine[]) {
  finishTyping()
  const mine = session
  let src = lines
  if (lines[0].kind === 'ocr') { try { src = await fitLines(page.src, lines, get().info[page.src].lines) } catch (e) { console.error(e) } }
  await ensure(src.flatMap((l) => l.runs.map((r) => r.style)))
  await document.fonts.ready
  if (mine !== session) return null
  let o = src.length > 1 ? paragraphObj(src) : null
  if (!o && src.length > 1) return null
  o ??= lineObj(src[0])
  const before = get().pages
  addObj(page.key, o, true)
  startTyping(page.key, o, true, before)
  return o
}

const pictures = new Map<string, Promise<ImageBitmap | null>>()
/** The PDF's own image as a bitmap. Asked for on hover, so it is ready by the time it is clicked. */
export function picture(src: number, path: string) {
  const k = `${session}|${src}|${path}`
  if (!pictures.has(k)) pictures.set(k, engine.image(src, path))
  return pictures.get(k)!
}
export async function liftImage(page: PageModel, path: string) {
  finishTyping()
  const im = get().info[page.src].images.find((q) => q.path === path)!
  if (!(await picture(page.src, path))) return
  const o: ImageObj = { id: newId(), type: 'image', frame: im.frame, crop: im.crop, opacity: im.opacity, src: { path } }
  const before = get().pages
  addObj(page.key, o, true)
  opened = { page: page.key, id: o.id, was: finger(o), fresh: true, before }
  set({ sel: { page: page.key, id: o.id }, typing: false, tool: 'edit' })
}

export async function addText(page: PageModel, x: number, y: number) {
  finishTyping()
  const { draft } = get()
  await ensure([draft.text])
  const lh = +(draft.text.size * 1.25).toFixed(2)
  const o: TextObj = { id: newId(), type: 'text', x, y: y + draft.text.size * 0.35, angle: 0, w: null, align: draft.align === 'justify' ? 'left' : draft.align, lh, indent: 0, runs: [{ text: '', style: draft.text }], frags: [], boxW: 0, boxH: lh }
  const before = get().pages
  addObj(page.key, o, true)
  startTyping(page.key, o, true, before)
}

export function setRuns(page: string, o: TextObj, patch: Partial<TextObj>, merge = true) {
  const next = { ...o, ...patch }
  const l = layout(next)
  patchObj(page, o.id, { ...patch, frags: l.frags, boxW: l.boxW, boxH: l.boxH }, merge)
}
export async function styleSelection(patch: Partial<TextStyle>) {
  const s = get()
  const o = findObj(s)
  if (o?.type !== 'text') { set({ draft: { ...s.draft, text: restyle(s.draft.text, patch) } }); return }
  const n = textOf(o.runs).length
  const [a, b] = s.typing && s.range[0] !== s.range[1] ? s.range : [0, n]
  const runs = n ? mapRange(o.runs, Math.min(a, b), Math.max(a, b), (q) => restyle(q, patch)) : [{ text: '', style: restyle(o.runs[0].style, patch) }]
  await ensure(runs.map((r) => r.style))
  const p: Partial<TextObj> = { runs }
  if (patch.size) {
    const old = Math.max(...o.runs.map((r) => r.style.size)), now = Math.max(...runs.map((r) => r.style.size))
    p.lh = +((o.lh * now) / old).toFixed(3)
  }
  setRuns(s.sel!.page, o, p, s.typing)
  if (!o.src) set((q) => ({ draft: { ...q.draft, text: { ...runs[0].style, ls: 0, ws: 0 } } }))
}
export function alignSelection(align: TextObj['align']) {
  const s = get(), o = findObj(s)
  if (o?.type !== 'text') return set({ draft: { ...s.draft, align } })
  setRuns(s.sel!.page, o, { align, w: o.w ?? Math.ceil(o.boxW + 0.5) }, s.typing)
}

export function removeSelected() {
  const s = get(), o = findObj(s)
  if (!s.sel || !o) return
  const key = s.sel.page
  const drop = onPage(key, (l) => ('src' in o && o.src ? l.map((q) => (q.id === o.id ? ({ ...q, gone: true } as Obj) : q)) : l.filter((q) => q.id !== o.id)))
  if (opened) {
    const { before } = opened
    opened = null
    commit(drop, true)
    set((q) => ({ past: [...q.past.slice(-99), before], future: [] }))
  } else commit(drop)
  set({ sel: null, typing: false })
}

const toPng = async (file: Blob): Promise<{ blob: Blob; w: number; h: number }> => {
  const b = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const k = Math.min(1, 5000 / Math.max(b.width, b.height))
  const c = document.createElement('canvas')
  c.width = Math.round(b.width * k); c.height = Math.round(b.height * k)
  c.getContext('2d')!.drawImage(b, 0, 0, c.width, c.height)
  const jpg = file.type === 'image/jpeg'
  return { blob: await new Promise<Blob>((ok, no) => c.toBlob((q) => (q ? ok(q) : no(new Error('image'))), jpg ? 'image/jpeg' : 'image/png', 0.95)), w: c.width, h: c.height }
}
export async function importImage(file: File): Promise<string | null> {
  try {
    let blob: Blob = file, w = 0, h = 0
    const raw = new Uint8Array(await file.arrayBuffer())
    const plainJpeg = raw[0] === 0xff && raw[1] === 0xd8 && !hasRotation(raw)
    const png = raw[0] === 0x89 && raw[1] === 0x50
    if (plainJpeg || png) { const b = await createImageBitmap(file); w = b.width; h = b.height } else ({ blob, w, h } = await toPng(file))
    const id = `a${assets.size}${newId()}`
    assets.set(id, { url: URL.createObjectURL(blob), bytes: new Uint8Array(await blob.arrayBuffer()), w, h })
    return id
  } catch { toast('That image could not be read. Try a PNG, JPG or WebP file.', 'error'); return null }
}
function hasRotation(b: Uint8Array): boolean {
  for (let i = 2; i < Math.min(b.length, 65536) - 10;) {
    if (b[i] !== 0xff) return false
    const len = (b[i + 2] << 8) | b[i + 3]
    if (b[i + 1] === 0xe1 && b[i + 4] === 0x45) {
      const t = i + 10, le = b[t] === 0x49
      const u16 = (o: number) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1])
      const ifd = t + (le ? b[t + 4] | (b[t + 5] << 8) : (b[t + 6] << 8) | b[t + 7])
      for (let k = 0; k < u16(ifd); k++) { const e = ifd + 2 + k * 12; if (u16(e) === 0x0112) return u16(e + 8) > 1 }
      return false
    }
    if (b[i + 1] === 0xda) return false
    i += 2 + len
  }
  return false
}
export async function addImage(file: File, at?: { page: string; x: number; y: number }) {
  const id = await importImage(file)
  if (!id) return
  finishTyping()
  const s = get(), a = assets.get(id)!
  const page = s.pages.find((p) => p.key === at?.page) ?? s.pages[s.current]
  const k = Math.min((page.w * 0.5) / a.w, (page.h * 0.4) / a.h, 0.75)
  const w = a.w * k, h = a.h * k
  const x = (at?.x ?? page.w / 2) - w / 2, y = (at?.y ?? page.h / 2) - h / 2
  const o: ImageObj = { id: newId(), type: 'image', frame: { x, y, w, h, angle: -(page.rot * Math.PI) / 180, flipX: false, flipY: false }, crop: null, asset: id }
  addObj(page.key, o)
  set({ sel: { page: page.key, id: o.id }, tool: 'edit' })
}
export async function replaceImage(file: File) {
  const s = get(), o = findObj(s)
  if (o?.type !== 'image') return
  const id = await importImage(file)
  if (!id) return
  const a = assets.get(id)!, f = o.frame
  // keep the slot, fit the new picture inside it without stretching
  const c = o.crop ?? [0, 0, 0, 0]
  const sw = f.w * (1 - c[0] - c[2]), sh = f.h * (1 - c[1] - c[3])
  const cx = f.x + f.w * c[0] + sw / 2, cy = f.y + f.h * c[1] + sh / 2
  const k = Math.min(sw / a.w, sh / a.h)
  patchObj(s.sel!.page, o.id, { asset: id, crop: null, opacity: 1, frame: { ...f, flipX: false, flipY: false, w: a.w * k, h: a.h * k, x: cx - (a.w * k) / 2, y: cy - (a.h * k) / 2 } })
}

// ------------------------------------------------------------------ pages

export const rotatePage = (key: string) => commit((p) => p.map((q) => (q.key === key ? { ...q, rot: ((q.rot + 90) % 360) as 0 } : q)))
export function deletePage(key: string) {
  if (get().pages.length < 2) return toast('A PDF needs at least one page.')
  finishTyping()
  commit((p) => p.filter((q) => q.key !== key))
  set((s) => ({ sel: null, current: Math.min(s.current, s.pages.length - 1) }))
}
export const movePage = (from: number, to: number) => commit((p) => { if (from === to) return p; const n = [...p]; n.splice(to, 0, ...n.splice(from, 1)); return n })

// ------------------------------------------------------------------ output

export function removalOf(objs: Obj[], info: PageInfo | undefined): Removal {
  const ids = new Set(objs.flatMap((o) => (o.type === 'text' ? (o.src?.lines ?? []) : [])))
  return { lines: ids.size && info ? info.lines.filter((l) => ids.has(l.id)) : [], images: objs.flatMap((o) => (o.type === 'image' && o.src ? [o.src.path] : [])) }
}
export async function buildPdf() {
  finishTyping()
  const s = get()
  const used: Record<string, Uint8Array<ArrayBuffer>> = {}
  for (const p of s.pages) for (const o of p.objs) if (o.type === 'image' && o.asset && !o.gone) used[o.asset] = assets.get(o.asset)!.bytes!
  return engine.export({
    assets: used,
    pages: s.pages.map((page) => {
      const info = s.info[page.src], removal = removalOf(page.objs, info)
      const gone = new Set(removal.lines.map((l) => l.id))
      return { page, removal, hidden: info?.own ? info.lines.filter((l) => l.kind === 'ocr' && !gone.has(l.id)) : [] }
    }),
  })
}
export async function download() {
  if (get().exporting) return
  set({ exporting: true })
  try {
    const { bytes, missing } = await buildPdf()
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${get().name || 'document'}-edited.pdf`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 30000)
    set((s) => ({ saved: s.pages }))
    if (missing.length) toast(`Downloaded, but these characters have no matching font and were left out: ${missing.slice(0, 8).join(' ')}`, 'error')
    else toast('Downloaded your edited PDF.')
  } catch (e) { console.error(e); toast('The PDF could not be created. Undo your last change and try again.', 'error') } finally { set({ exporting: false }) }
}
