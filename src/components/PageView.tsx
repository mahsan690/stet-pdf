import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { engine } from '../engine/client.ts'
import type { ImageObj, InkObj, Obj, PageModel, RectObj, TextObj } from '../engine/types.ts'
import { spell } from '../lib/fonts.ts'
import { inkPath } from '../lib/ink.ts'
import { newId, type Block } from '../lib/paragraph.ts'
import { textOf } from '../lib/textbox.ts'
import { addImage, addObj, addText, deselect, editLines, liftImage, picture, readInfo, removalOf, useApp } from '../store.ts'
import { useDrag, type Space } from './drag.ts'
import { ImageBox, ImageView } from './ImageBox.tsx'
import { caretFrom, TextBox, TextView } from './TextBox.tsx'

const srcKey = (o: Obj) => (o.type === 'text' ? o.src?.lines.join() : o.type === 'image' ? o.src?.path : undefined)
export const layerStyle = (p: PageModel, z: number) => ({
  width: p.w, height: p.h, transformOrigin: '0 0',
  transform: `${{ 0: '', 90: `translate(${p.h * z}px,0) rotate(90deg)`, 180: `translate(${p.w * z}px,${p.h * z}px) rotate(180deg)`, 270: `translate(0,${p.w * z}px) rotate(270deg)` }[p.rot]} scale(${z})`,
})
/** The drawn page sits outside the scaled layer, one canvas pixel per screen pixel. */
const baseStyle = (p: PageModel, z: number) => ({ transformOrigin: '0 0', transform: layerStyle(p, z).transform.replace(/ ?scale\(.*/, '') || undefined })
export const outer = (p: PageModel, z: number) => (p.rot % 180 ? { width: Math.round(p.h * z), height: Math.round(p.w * z) } : { width: Math.round(p.w * z), height: Math.round(p.h * z) })

/** The page as the PDF engine draws it, minus anything lifted out for editing. */
function useBase(p: PageModel, z: number, active: boolean, px: number) {
  const cv = useRef<HTMLCanvasElement>(null)
  const info = useApp((s) => s.info[p.src])
  const removal = useMemo(() => removalOf(p.objs, info), [p.objs, info])
  const key = `${removal.lines.map((l) => l.id).join()}|${removal.images.join()}`
  const [shown, setShown] = useState<Obj[]>([])
  const [drawn, setDrawn] = useState(false)
  const [, tick] = useState(0)
  const last = useRef({ key: '', scale: 0 })
  const scale = Math.min(z * px, 5200 / Math.max(p.w, p.h))
  const cssPx = scale / z
  useEffect(() => {
    if (!active) { last.current = { key: '', scale: 0 }; setDrawn(false); return }
    let on = true
    const go = async () => {
      const objs = p.objs.filter((o) => srcKey(o) !== undefined)
      const b = await engine.render(p.src, scale, removal)
      const c = cv.current
      if (!on || !c) return b.close()
      c.width = b.width; c.height = b.height
      c.style.width = `${b.width / cssPx}px`; c.style.height = `${b.height / cssPx}px`
      c.dataset.z = String(z)
      c.getContext('2d')!.drawImage(b, 0, 0)
      b.close()
      last.current = { key, scale }
      setShown(objs)
      setDrawn(true)
      tick((n) => n + 1)
    }
    // zooming redraws once the wheel settles; edits redraw at once
    const t = setTimeout(() => void go().catch(console.error), last.current.scale && last.current.scale !== scale ? 140 : 0)
    return () => { on = false; clearTimeout(t) }
  }, [active, scale, key, p.src])
  // until a new zoom level is drawn, stretch the old picture to fit
  const c = cv.current
  const from = c?.dataset.z ? +c.dataset.z : z
  const stretch = Math.abs(from - z) > 1e-6 ? z / from : 1
  const ghosts = shown.filter((o) => !('gone' in o && o.gone) && !p.objs.some((q) => srcKey(q) === srcKey(o)))
  return { cv, ghosts, info, drawn, stretch }
}

export function Shape({ o }: { o: InkObj | RectObj }) {
  if (o.type === 'ink') return <path d={inkPath(o.pts)} fill="none" stroke={o.color} strokeWidth={o.width} strokeLinecap="round" strokeLinejoin="round" />
  const [a, b, c, d] = o.rect
  return <rect x={a} y={b} width={c - a} height={d - b} fill={o.color} style={o.type === 'highlight' ? { mixBlendMode: 'multiply' } : undefined} />
}
export function Still({ o, src }: { o: Obj; src: number }) {
  if ('gone' in o && o.gone) return null
  if (o.type === 'text') return <TextView o={o} />
  if (o.type === 'image') return <ImageView o={o} src={src} />
  return <svg className="shapes" style={o.type === 'highlight' ? { mixBlendMode: 'multiply' } : undefined}><Shape o={o} /></svg>
}

function ShapeBox({ o, page, space }: { o: InkObj | RectObj; page: string; space: Space }) {
  const selected = useApp((s) => s.sel?.id === o.id)
  const tool = useApp((s) => s.tool)
  const live = useRef(o)
  live.current = o
  const put = (n: Partial<Obj>) => useApp.setState((s) => ({ pages: s.pages.map((p) => (p.key === page ? { ...p, objs: p.objs.map((q) => (q.id === o.id ? ({ ...q, ...n } as Obj) : q)) } : p)) }))
  const move = useDrag(space, () => {
    const s = live.current
    return (dx, dy) => put(s.type === 'ink' ? { pts: s.pts.map(([x, y]) => [x + dx, y + dy] as [number, number]) } : { rect: [s.rect[0] + dx, s.rect[1] + dy, s.rect[2] + dx, s.rect[3] + dy] })
  })
  const size = useDrag(space, () => { const s = live.current as RectObj; return (dx, dy) => put({ rect: [s.rect[0], s.rect[1], Math.max(s.rect[0] + 3, s.rect[2] + dx), Math.max(s.rect[1] + 3, s.rect[3] + dy)] }) })
  const r = o.type === 'ink' ? [Math.min(...o.pts.map((q) => q[0])), Math.min(...o.pts.map((q) => q[1])), Math.max(...o.pts.map((q) => q[0])), Math.max(...o.pts.map((q) => q[1]))] : o.rect
  const pad = o.type === 'ink' ? o.width / 2 + 2 : 0
  return <>
    {o.type !== 'highlight' && <Still o={o} src={0} />}
    {tool === 'edit' && <div className={`frame img ${selected ? 'on' : ''}`} style={{ left: r[0] - pad, top: r[1] - pad, width: r[2] - r[0] + pad * 2, height: r[3] - r[1] + pad * 2 }}
      role="button" tabIndex={0} aria-label={o.type === 'ink' ? 'Drawing' : o.type === 'highlight' ? 'Highlight' : 'Cover'}
      onPointerDown={(e) => { deselect(); useApp.setState({ sel: { page, id: o.id }, typing: false }); move.onPointerDown(e) }}>
      <i className="grab" />
      {selected && o.type !== 'ink' && <i className="knob" style={{ left: '100%', top: '100%', cursor: 'nwse-resize' }} {...size} />}
    </div>}
  </>
}

function Hot({ b, page }: { b: Block; page: PageModel }) {
  const [wait, setWait] = useState(false)
  const l0 = b.lines[0]
  const open = async (line?: number) => {
    setWait(true)
    const all = useApp.getState().unit === 'paragraph'
    let o = all ? await editLines(page, b.lines) : null
    if (!o) o = await editLines(page, [b.lines[line ?? 0]])
    setWait(false)
  }
  return (
    <div className={`hot ${wait ? 'wait' : ''}`} role="button" tabIndex={0} aria-label={`Edit text: ${spell(textOf(l0.runs)).slice(0, 60)}`} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void open() } }}>
      {b.lines.map((l, i) => (
        <span key={l.id} style={{ left: l.x, top: l.y - l.size * 0.95, width: l.w, height: l.size * 1.27, transformOrigin: `0 ${l.size * 0.95}px`, transform: l.angle ? `rotate(${l.angle}rad)` : undefined, '--s': `${l.size}px` } as React.CSSProperties}
          onPointerDown={(e) => { if (e.button) return; e.preventDefault(); e.stopPropagation(); caretFrom(e.clientX, e.clientY); void open(i) }} />
      ))}
    </div>
  )
}

/** Nudge the page onto whole screen pixels, so text is as crisp as the engine drew it at any zoom or display scale. */
function useSnap(root: React.RefObject<HTMLElement | null>, dep: string) {
  const [snap, setSnap] = useState([0, 0])
  useLayoutEffect(() => {
    const el = root.current!, desk = el.closest<HTMLElement>('.desk')!
    const fix = () => {
      const r = el.getBoundingClientRect(), d = window.devicePixelRatio || 1
      const x = r.left + desk.scrollLeft, y = r.top + desk.scrollTop
      const next = [Math.round(x * d) / d - x, Math.round(y * d) / d - y].map((v) => +v.toFixed(4))
      setSnap((s) => (s[0] === next[0] && s[1] === next[1] ? s : next))
    }
    fix()
    const ro = new ResizeObserver(fix)
    ro.observe(desk)
    ro.observe(desk.firstElementChild!)
    return () => ro.disconnect()
  }, [dep])
  return snap
}

export const PageView = memo(function PageView({ p, index, z }: { p: PageModel; index: number; z: number }) {
  const root = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(index < 2)
  const tool = useApp((s) => s.tool)
  const unit = useApp((s) => s.unit)
  const reading = useApp((s) => (s.ocrNow?.page === p.src ? s.ocrNow.p : null))
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setActive(e.isIntersecting), { rootMargin: '900px 0px' })
    io.observe(root.current!)
    return () => io.disconnect()
  }, [])
  useEffect(() => { if (active) void readInfo(p.src) }, [active, p.src])
  const { cv, ghosts, info, drawn, stretch } = useBase(p, z, active, window.devicePixelRatio || 1)
  const space = { z, rot: p.rot }

  const taken = useMemo(() => new Set(p.objs.flatMap((o) => (o.type === 'text' ? (o.src?.lines ?? []) : o.type === 'image' && o.src ? [`img${o.src.path}`] : []))), [p.objs])
  const blocks = useMemo(() => (info?.blocks ?? []).flatMap((b) => {
    const free = b.lines.filter((l) => !taken.has(l.id))
    if (unit === 'line' || free.length !== b.lines.length) return free.map((l) => ({ id: l.id, lines: [l] }))
    return [b]
  }), [info?.blocks, taken, unit])

  const [draft, setDraft] = useState<InkObj | RectObj | null>(null)
  const at = (e: { clientX: number; clientY: number }): [number, number] => {
    const b = root.current!.getBoundingClientRect()
    const r = (-p.rot * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r)
    const dx = e.clientX - b.left - b.width / 2, dy = e.clientY - b.top - b.height / 2
    return [(dx * c - dy * s) / z + p.w / 2, (dx * s + dy * c) / z + p.h / 2]
  }
  const down = (e: React.PointerEvent) => {
    if (e.button) return
    const { draft: d } = useApp.getState()
    const [x, y] = at(e)
    if (tool === 'edit' || tool === 'image') { deselect(); return }
    if (tool === 'text') { e.preventDefault(); void addText(p, x, y); return }
    e.preventDefault()
    let o: InkObj | RectObj = tool === 'pen' ? { id: newId(), type: 'ink', pts: [[x, y]], color: d.pen, width: d.penW } : { id: newId(), type: tool, rect: [x, y, x, y], color: tool === 'highlight' ? d.marker : '#ffffff' }
    const mv = (ev: PointerEvent) => {
      const [u, v] = at(ev)
      if (o.type === 'ink') { const l = o.pts.at(-1)!; if (Math.hypot(u - l[0], v - l[1]) < 0.8) return; o = { ...o, pts: [...o.pts, [u, v]] } }
      else o = { ...o, rect: [Math.min(x, u), Math.min(y, v), Math.max(x, u), Math.max(y, v)] }
      setDraft(o)
    }
    const up = () => {
      removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up)
      setDraft(null)
      if (o.type === 'ink' ? o.pts.length < 2 : o.rect[2] - o.rect[0] < 2 || o.rect[3] - o.rect[1] < 2) return
      if (o.type === 'cover') o = { ...o, color: paperAt(cv.current!, o.rect, p) }
      addObj(p.key, o)
    }
    addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up)
  }

  const size = outer(p, z)
  const snap = useSnap(root, `${size.width}x${size.height}`)
  const objs = p.objs.filter((o) => !('gone' in o && o.gone))
  const marks = [...objs, ...(draft ? [draft] : [])].filter((o) => o.type === 'highlight')
  return (
    <section
      className="page" ref={root} data-page={index} data-tool={tool} aria-label={`Page ${index + 1}`} style={{ ...size, '--u': `${1 / z}px` } as React.CSSProperties}
      onPointerDown={down}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
      onDrop={(e) => { const f = [...e.dataTransfer.files].find((q) => q.type.startsWith('image/')); if (f) { e.preventDefault(); e.stopPropagation(); const [x, y] = at(e); void addImage(f, { page: p.key, x, y }) } }}
    >
      {active && <div className="layer" style={{ ...baseStyle(p, z), left: snap[0], top: snap[1] }}><canvas ref={cv} className="base" style={{ transformOrigin: '0 0', transform: stretch === 1 ? undefined : `scale(${stretch})` }} /></div>}
      <div className="layer" style={{ ...layerStyle(p, z), left: snap[0], top: snap[1] }}>
        {active && <>
          {tool === 'edit' && drawn && info?.images.filter((im) => !taken.has(`img${im.path}`)).map((im) => {
            const c = im.crop ?? [0, 0, 0, 0], f = im.frame
            return <div key={im.path} className="hot-img" role="button" tabIndex={0} aria-label="Edit image" style={{ left: f.x, top: f.y, width: f.w, height: f.h, transform: `rotate(${f.angle}rad)`, clipPath: im.crop ? `inset(${c[1] * 100}% ${c[2] * 100}% ${c[3] * 100}% ${c[0] * 100}%)` : undefined }}
              onPointerEnter={() => void picture(p.src, im.path)} onPointerDown={(e) => { if (e.button) return; e.stopPropagation(); void liftImage(p, im.path) }} onKeyDown={(e) => { if (e.key === 'Enter') void liftImage(p, im.path) }} />
          })}
          {tool === 'edit' && drawn && blocks.map((b) => <Hot key={b.id} b={b} page={p} />)}
          {ghosts.map((o) => <Still key={`g${o.id}`} o={o} src={p.src} />)}
          {objs.map((o) => o.type === 'text' ? <TextBox key={o.id} o={o as TextObj} page={p.key} space={space} />
            : o.type === 'image' ? <ImageBox key={o.id} o={o as ImageObj} page={p.key} src={p.src} space={space} />
              : <ShapeBox key={o.id} o={o} page={p.key} space={space} />)}
          {draft && draft.type !== 'highlight' && <Still o={draft} src={p.src} />}
        </>}
      </div>
      {/* highlights blend with everything beneath them, so they need the whole page as a backdrop */}
      {active && marks.length > 0 && <div className="layer marker" style={{ ...layerStyle(p, z), left: snap[0], top: snap[1] }}>{marks.map((o) => <Still key={o.id} o={o} src={p.src} />)}</div>}
      {(info?.ocr === 'reading' || info?.ocr === 'queued') && (
        <div className="scan" role="status"><span>{info.ocr === 'queued' ? 'Scanned page, waiting to be read' : `Reading the text on this page${reading ? `, ${Math.round(reading * 100)}%` : ''}`}</span>{info.ocr === 'reading' && <b style={{ top: `${(reading ?? 0) * 100}%` }} />}</div>
      )}
    </section>
  )
})

/** Paper colour just outside a box, so a cover blends in. */
function paperAt(c: HTMLCanvasElement, r: [number, number, number, number], p: PageModel): string {
  const k = c.width / p.w, g = c.getContext('2d', { willReadFrequently: true })!
  const x0 = Math.max(0, Math.round(r[0] * k) - 3), y0 = Math.max(0, Math.round(r[1] * k) - 3), x1 = Math.min(c.width - 1, Math.round(r[2] * k) + 3), y1 = Math.min(c.height - 1, Math.round(r[3] * k) + 3)
  const ch: number[][] = [[], [], []]
  const eat = (x: number, y: number, w: number, h: number) => { const d = g.getImageData(x, y, Math.max(1, w), Math.max(1, h)).data; for (let i = 0; i < d.length; i += 4) for (let q = 0; q < 3; q++) ch[q].push(d[i + q]) }
  eat(x0, y0, x1 - x0, 1); eat(x0, y1, x1 - x0, 1); eat(x0, y0, 1, y1 - y0); eat(x1, y0, 1, y1 - y0)
  return '#' + ch.map((v) => v.sort((a, b) => a - b)[v.length >> 1].toString(16).padStart(2, '0')).join('')
}
