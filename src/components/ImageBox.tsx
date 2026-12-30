import { useEffect, useRef, type CSSProperties } from 'react'
import type { Frame, ImageObj } from '../engine/types.ts'
import { assets, deselect, patchObj, picture, useApp } from '../store.ts'
import { useDrag, type Space } from './drag.ts'

const pct = (v: number) => `${(v * 100).toFixed(3)}%`
export function ImageView({ o, src }: { o: ImageObj; src: number }) {
  const cv = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (o.asset || !o.src) return
    let on = true
    void picture(src, o.src.path).then((b) => {
      const c = cv.current
      if (!on || !b || !c) return
      c.width = b.width; c.height = b.height
      c.getContext('2d')!.drawImage(b, 0, 0)
    })
    return () => { on = false }
  }, [o.asset, o.src?.path, src])
  const f = o.frame, c = o.crop
  const css: CSSProperties = {
    position: 'absolute', left: f.x, top: f.y, width: f.w, height: f.h, opacity: o.opacity ?? 1, display: 'block', pointerEvents: 'none',
    transform: `rotate(${f.angle}rad) scale(${f.flipX ? -1 : 1}, ${f.flipY ? -1 : 1})`, clipPath: c ? `inset(${pct(c[1])} ${pct(c[2])} ${pct(c[3])} ${pct(c[0])})` : undefined,
  }
  return o.asset ? <img src={assets.get(o.asset)?.url} style={css} alt="" draggable={false} /> : <canvas ref={cv} style={css} />
}

const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const
const SIDES = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const

export function ImageBox({ o, page, src, space }: { o: ImageObj; page: string; src: number; space: Space }) {
  const selected = useApp((s) => s.sel?.id === o.id)
  const tool = useApp((s) => s.tool)
  const live = useRef(o)
  live.current = o
  const put = (frame: Frame) => patchObj(page, o.id, { frame }, true)
  const move = useDrag(space, () => {
    const f = live.current.frame
    useApp.setState({ sel: { page, id: o.id }, typing: false })
    return (dx, dy) => put({ ...f, x: f.x + dx, y: f.y + dy })
  })
  const resize = (hx: number, hy: number) => ({
    ...useDrag(space, () => {
      const f = live.current.frame, c = Math.cos(f.angle), s = Math.sin(f.angle)
      return (dx, dy, e) => {
        const u = dx * c + dy * s, v = -dx * s + dy * c
        let w = Math.max(6, f.w + u * hx), h = Math.max(6, f.h + v * hy)
        if (hx && hy && !e.shiftKey) { const k = Math.max(w / f.w, h / f.h); w = f.w * k; h = f.h * k }
        // keep the opposite corner still
        const ddx = ((w - f.w) / 2) * hx, ddy = ((h - f.h) / 2) * hy
        const cx = f.x + f.w / 2 + ddx * c - ddy * s, cy = f.y + f.h / 2 + ddx * s + ddy * c
        put({ ...f, w, h, x: cx - w / 2, y: cy - h / 2 })
      }
    }),
  })
  const turn = useDrag(space, () => {
    const f = live.current.frame
    const a0 = Math.atan2(-f.h / 2, 0)
    return (dx, dy, e) => {
      const c = Math.cos(f.angle), s = Math.sin(f.angle)
      const px = (f.h / 2) * s + dx, py = -(f.h / 2) * c + dy
      let a = Math.atan2(py, px) - a0
      const snap = e.shiftKey ? Math.PI / 12 : Math.PI / 2
      const near = Math.round(a / snap) * snap
      if (e.shiftKey || Math.abs(a - near) < 0.05) a = near
      put({ ...f, angle: a })
    }
  })
  const f = o.frame
  const cr = o.crop ?? [0, 0, 0, 0]
  const box: CSSProperties = { left: f.x, top: f.y, width: f.w, height: f.h, transform: `rotate(${f.angle}rad)` }
  return (
    <>
      <ImageView o={o} src={src} />
      <div
        className={`frame img ${selected ? 'on' : ''}`} style={box} data-tool={tool} role="button" tabIndex={0} aria-label="Image"
        {...(tool === 'edit' ? { onPointerDown: (e: React.PointerEvent) => { if (!selected) { deselect(); useApp.setState({ sel: { page, id: o.id }, typing: false }) } move.onPointerDown(e) } } : {})}
        onKeyDown={(e) => { if (e.key === 'Enter') useApp.setState({ sel: { page, id: o.id }, typing: false }) }}
      >
        <i className="grab" style={{ left: pct(cr[0]), top: pct(cr[1]), right: pct(cr[2]), bottom: pct(cr[3]) }} />
        {selected && <>
          {CORNERS.map(([x, y]) => <i key={`${x}${y}`} className="knob" style={{ left: x < 0 ? 0 : '100%', top: y < 0 ? 0 : '100%', cursor: x * y > 0 ? 'nwse-resize' : 'nesw-resize' }} {...resize(x, y)} />)}
          {SIDES.map(([x, y]) => <i key={`s${x}${y}`} className="knob side" style={{ left: `${50 + x * 50}%`, top: `${50 + y * 50}%`, cursor: x ? 'ew-resize' : 'ns-resize' }} {...resize(x, y)} />)}
          <i className="turn" title="Drag to rotate" {...turn} />
        </>}
      </div>
    </>
  )
}
