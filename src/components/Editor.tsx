import { useCallback, useEffect, useRef, useState } from 'react'
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, Download, Eraser, Highlighter, ImagePlus, Italic, Minus, MousePointer2, PanelLeft, PenLine, Plus, Redo2, RefreshCw, RotateCw, ScanText, Trash2, Type, Undo2, X } from 'lucide-react'
import { docFonts, FAMILIES } from '../lib/fonts.ts'
import { LANGS } from '../lib/ocr.ts'
import { styleAt } from '../lib/textbox.ts'
import { addImage, alignSelection, changeLang, closeDoc, deletePage, deselect, download, findObj, finishTyping, movePage, patchObj, redo, removeSelected, replaceImage, rotatePage, runOcr, setRuns, styleSelection, undo, useApp, type Tool } from '../store.ts'
import type { ImageObj, PageModel, TextObj } from '../engine/types.ts'
import { Mark } from './Logo.tsx'
import { layerStyle, outer, PageView, Still } from './PageView.tsx'
import { engine } from '../engine/client.ts'

const TOOLS: { id: Tool; label: string; key: string; Icon: typeof Type }[] = [
  { id: 'edit', label: 'Edit', key: 'V', Icon: MousePointer2 }, { id: 'text', label: 'Text', key: 'T', Icon: Type }, { id: 'image', label: 'Image', key: 'I', Icon: ImagePlus },
  { id: 'pen', label: 'Draw', key: 'P', Icon: PenLine }, { id: 'highlight', label: 'Highlight', key: 'H', Icon: Highlighter }, { id: 'cover', label: 'Cover', key: 'C', Icon: Eraser },
]
const HINT: Record<Tool, string> = {
  edit: 'Click any text or picture to change it.', text: 'Click where the new text should start.', image: 'Choose a picture to place on the page.',
  pen: 'Draw or sign on the page.', highlight: 'Drag across what you want to mark.', cover: 'Drag over an area to blank it out. Digital text underneath is removed; scans and pictures are only covered.',
}
const keep = (e: React.MouseEvent) => e.preventDefault() // leave the caret where it is
const NATURAL = 96 / 72

function Tip({ label, onClick, disabled, on, children }: { label: string; onClick: () => void; disabled?: boolean; on?: boolean; children: React.ReactNode }) {
  return <button type="button" className={`icon ${on ? 'on' : ''}`} aria-label={label} title={label} aria-pressed={on} disabled={disabled} onMouseDown={keep} onClick={onClick}>{children}</button>
}

function SizeBox({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [text, setText] = useState<string | null>(null)
  const put = (v: number) => { if (v >= 1 && v <= 400) onChange(+v.toFixed(2)) }
  return (
    <span className="size-box">
      <button type="button" aria-label="Smaller" title="Smaller" onMouseDown={keep} onClick={() => put(Math.ceil(value) - 1)}><Minus size={14} /></button>
      <input aria-label="Text size" inputMode="decimal" value={text ?? String(+value.toFixed(1))} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)}
        onBlur={() => { if (text) put(parseFloat(text)); setText(null) }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
      <button type="button" aria-label="Larger" title="Larger" onMouseDown={keep} onClick={() => put(Math.floor(value) + 1)}><Plus size={14} /></button>
    </span>
  )
}

function TextControls({ o }: { o: TextObj | null }) {
  const draft = useApp((s) => s.draft)
  const at = useApp((s) => (s.typing ? Math.max(...s.range) : 0))
  const st = o ? styleAt(o.runs, at) : draft.text
  const align = o?.align ?? draft.align
  const mine = [...docFonts.values()]
  const seen = new Set<string>()
  const list = mine.filter((f) => { const k = `${f.label}${f.bold}${f.italic}`; if (seen.has(k) && f.id !== st.font) return false; seen.add(k); return true })
  return <>
    <select className="font" aria-label="Font" value={st.font} onChange={(e) => void styleSelection({ font: e.target.value })}>
      {list.length > 0 && <optgroup label="In this PDF">{list.map((f) => <option key={f.id} value={f.id}>{f.label}{f.bold ? ' Bold' : ''}{f.italic ? ' Italic' : ''}</option>)}</optgroup>}
      <optgroup label="More fonts">{FAMILIES.map((f) => <option key={f.id} value={`lib:${f.id}`}>{f.label}</option>)}</optgroup>
    </select>
    <SizeBox value={st.size} onChange={(size) => void styleSelection({ size })} />
    <span className="set">
      <Tip label="Bold" on={st.bold} onClick={() => void styleSelection({ bold: !st.bold })}><Bold size={17} /></Tip>
      <Tip label="Italic" on={st.italic} onClick={() => void styleSelection({ italic: !st.italic })}><Italic size={17} /></Tip>
    </span>
    <Swatch label="Text colour" value={st.color} onChange={(color) => void styleSelection({ color })} />
    <span className="set">
      {([['left', AlignLeft], ['center', AlignCenter], ['right', AlignRight], ['justify', AlignJustify]] as const).map(([a, Icon]) =>
        <Tip key={a} label={a === 'justify' ? 'Justify' : `Align ${a}`} on={align === a} onClick={() => alignSelection(a)}><Icon size={17} /></Tip>)}
    </span>
    {o && o.w !== null && <label className="lead">Line spacing
      <input type="number" min={0.8} max={4} step={0.05} value={+(o.lh / Math.max(...o.runs.map((r) => r.style.size))).toFixed(2)}
        onChange={(e) => { const v = +e.target.value, s = useApp.getState(); if (v >= 0.8 && v <= 4 && s.sel) setRuns(s.sel.page, o, { lh: +(v * Math.max(...o.runs.map((r) => r.style.size))).toFixed(3) }, s.typing) }} /></label>}
  </>
}
const Swatch = ({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) => (
  <label className="swatch" title={label}><i style={{ background: value }} /><input type="color" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} /></label>
)

function ImageControls({ o }: { o: ImageObj }) {
  const pick = useRef<HTMLInputElement>(null)
  return <>
    <button type="button" className="btn" onClick={() => pick.current?.click()}><RefreshCw size={15} />Replace image</button>
    <input ref={pick} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void replaceImage(f) }} />
    <label className="slide">Opacity<input type="range" min={5} max={100} value={Math.round((o.opacity ?? 1) * 100)} onChange={(e) => patchObj(useApp.getState().sel!.page, o.id, { opacity: +e.target.value / 100 })} /></label>
  </>
}

function PageState() {
  const p = useApp((s) => s.pages[s.current])
  const info = useApp((s) => (p ? s.info[p.src] : undefined))
  const lang = useApp((s) => s.lang)
  const unit = useApp((s) => s.unit)
  if (!p || !info) return null
  const ocr = info.ocr !== 'none'
  const hasText = info.lines.length > 0
  return (
    <div className="page-state">
      {hasText && <span className="seg" role="group" aria-label="Click selects">
        <button type="button" aria-pressed={unit === 'paragraph'} onClick={() => useApp.setState({ unit: 'paragraph' })}>Paragraph</button>
        <button type="button" aria-pressed={unit === 'line'} onClick={() => useApp.setState({ unit: 'line' })}>Line</button>
      </span>}
      {ocr && <label className="lang"><ScanText size={16} />Scan language
        <select value={lang} onChange={(e) => changeLang(e.target.value)}>{LANGS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>}
      {!ocr && <button type="button" className="btn ghost" title="Use this if a picture on the page contains text" onClick={() => runOcr(p.src)}><ScanText size={16} />Read text in pictures</button>}
      {info.ocr === 'failed' && <button type="button" className="btn" onClick={() => runOcr(p.src)}><RefreshCw size={15} />Read again</button>}
    </div>
  )
}

function Bar() {
  const o = useApp((s) => findObj(s))
  const tool = useApp((s) => s.tool)
  const draft = useApp((s) => s.draft)
  const patch = (d: Partial<typeof draft>) => useApp.setState((s) => ({ draft: { ...s.draft, ...d } }))
  let body: React.ReactNode
  if (o) {
    body = <>
      {o.type === 'text' && <TextControls o={o} />}
      {o.type === 'image' && <ImageControls o={o} />}
      {(o.type === 'ink' || o.type === 'highlight' || o.type === 'cover') && <Swatch label="Colour" value={o.color} onChange={(color) => patchObj(useApp.getState().sel!.page, o.id, { color })} />}
      <button type="button" className="btn danger" onMouseDown={keep} onClick={removeSelected}><Trash2 size={15} />Delete</button>
    </>
  } else {
    body = <>
      {tool === 'text' && <TextControls o={null} />}
      {tool === 'pen' && <><Swatch label="Pen colour" value={draft.pen} onChange={(pen) => patch({ pen })} /><label className="slide">Thickness<input type="range" min={0.5} max={10} step={0.5} value={draft.penW} onChange={(e) => patch({ penW: +e.target.value })} /></label></>}
      {tool === 'highlight' && <span className="set">{['#ffe45c', '#a8ecb0', '#a9d5ff', '#ffc2d4'].map((c) => <button key={c} type="button" className={`dot ${draft.marker === c ? 'on' : ''}`} style={{ background: c }} aria-label={`Highlight colour ${c}`} aria-pressed={draft.marker === c} onClick={() => patch({ marker: c })} />)}</span>}
      <p className="hint">{HINT[tool]}</p>
      {tool === 'edit' && <PageState />}
    </>
  }
  return <div className="bar" role="toolbar" aria-label="Options">{body}</div>
}

function Thumb({ p, i, z }: { p: PageModel; i: number; z: number }) {
  const cv = useRef<HTMLCanvasElement>(null), box = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(false)
  const gone = useApp((s) => s.info[p.src])
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); io.disconnect() } }, { rootMargin: '300px' })
    io.observe(box.current!)
    return () => io.disconnect()
  }, [])
  const ids = p.objs.flatMap((o) => (o.type === 'text' ? (o.src?.lines ?? []) : []))
  const images = p.objs.flatMap((o) => (o.type === 'image' && o.src ? [o.src.path] : []))
  const key = ids.join() + '|' + images.join()
  useEffect(() => {
    if (!seen) return
    let on = true
    const t = setTimeout(async () => {
      const k = z * (window.devicePixelRatio || 1)
      const b = await engine.render(p.src, k, { lines: gone?.lines.filter((l) => ids.includes(l.id)) ?? [], images }).catch(() => null)
      const c = cv.current
      if (!on || !c || !b) return
      c.width = b.width; c.height = b.height
      c.getContext('2d')!.drawImage(b, 0, 0)
      b.close()
    }, key === '|' ? 60 : 500)
    return () => { on = false; clearTimeout(t) }
  }, [seen, key, z, p.src])
  return <div ref={box} className="thumb-in" style={outer(p, z)}><div className="layer" style={layerStyle(p, z)}><canvas ref={cv} className="base" style={{ width: p.w, height: p.h }} />{seen && p.objs.map((o) => <Still key={o.id} o={o} src={p.src} />)}</div></div>
}

function Rail({ go }: { go: (i: number) => void }) {
  const pages = useApp((s) => s.pages), current = useApp((s) => s.current)
  const drag = useRef(-1)
  const [over, setOver] = useState(-1)
  return (
    <nav className="rail" aria-label="Pages">
      <ol>
        {pages.map((p, i) => {
          const z = 116 / (p.rot % 180 ? p.h : p.w)
          return (
            <li key={p.key} className={`${i === current ? 'on' : ''} ${over === i ? 'over' : ''}`} draggable
              onDragStart={(e) => { drag.current = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', '') }}
              onDragOver={(e) => { if (drag.current >= 0) { e.preventDefault(); setOver(i) } }} onDragEnd={() => { drag.current = -1; setOver(-1) }}
              onDrop={(e) => { e.preventDefault(); if (drag.current >= 0) movePage(drag.current, i); drag.current = -1; setOver(-1) }}>
              <button type="button" className="thumb" aria-label={`Go to page ${i + 1}`} aria-current={i === current} onClick={() => go(i)}><Thumb p={p} i={i} z={z} /></button>
              <div className="thumb-row"><span>{i + 1}</span>
                <Tip label={`Rotate page ${i + 1}`} onClick={() => rotatePage(p.key)}><RotateCw size={15} /></Tip>
                <Tip label={`Delete page ${i + 1}`} onClick={() => deletePage(p.key)}><Trash2 size={15} /></Tip></div>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

export function Editor() {
  const s = useApp()
  const desk = useRef<HTMLDivElement>(null)
  const pick = useRef<HTMLInputElement>(null)
  const [rail, setRail] = useState(window.innerWidth > 900)

  const fit = useCallback(() => {
    const p = useApp.getState().pages[useApp.getState().current]
    if (!p || !desk.current) return
    const room = desk.current.clientWidth - (window.innerWidth < 700 ? 20 : 88)
    useApp.setState({ zoom: Math.max(0.3, Math.min(room / (p.rot % 180 ? p.h : p.w), 1.9)) })
  }, [])
  useEffect(() => { fit() }, [fit])

  /** Zoom around the middle of the window so the place you are looking at stays put. */
  const zoomTo = useCallback((z: number) => {
    const d = desk.current!, old = useApp.getState().zoom
    const next = Math.max(0.25, Math.min(6, z))
    const cx = d.scrollLeft + d.clientWidth / 2, cy = d.scrollTop + d.clientHeight / 2
    useApp.setState({ zoom: next })
    requestAnimationFrame(() => { d.scrollLeft = (cx * next) / old - d.clientWidth / 2; d.scrollTop = (cy * next) / old - d.clientHeight / 2 })
  }, [])

  const choose = useCallback((t: Tool) => {
    deselect()
    if (t === 'image') { useApp.setState({ tool: 'edit' }); pick.current?.click() } else useApp.setState({ tool: t })
  }, [])

  useEffect(() => {
    const d = desk.current!
    const key = (e: KeyboardEvent) => {
      const st = useApp.getState(), k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey
      if (mod && k === 's') { e.preventDefault(); void download(); return }
      if (mod && (k === '=' || k === '+')) { e.preventDefault(); zoomTo(st.zoom * 1.2); return }
      if (mod && k === '-') { e.preventDefault(); zoomTo(st.zoom / 1.2); return }
      if (mod && k === '0') { e.preventDefault(); fit(); return }
      const el = e.target as HTMLElement
      if (el.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) return
      if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return }
      if (mod && k === 'y') { e.preventDefault(); redo(); return }
      if (mod || e.altKey) return
      const o = findObj(st)
      if (k === 'escape') { if (o) deselect(); else useApp.setState({ tool: 'edit' }); return }
      if (o && !st.typing && (k === 'delete' || k === 'backspace')) { e.preventDefault(); removeSelected(); return }
      if (o && !st.typing && k.startsWith('arrow')) {
        e.preventDefault()
        const n = e.shiftKey ? 10 : 1, dx = k === 'arrowleft' ? -n : k === 'arrowright' ? n : 0, dy = k === 'arrowup' ? -n : k === 'arrowdown' ? n : 0
        if (o.type === 'image') patchObj(st.sel!.page, o.id, { frame: { ...o.frame, x: o.frame.x + dx, y: o.frame.y + dy } })
        else if (o.type === 'ink') patchObj(st.sel!.page, o.id, { pts: o.pts.map(([x, y]) => [x + dx, y + dy] as [number, number]) })
        else if (o.type !== 'text') patchObj(st.sel!.page, o.id, { rect: [o.rect[0] + dx, o.rect[1] + dy, o.rect[2] + dx, o.rect[3] + dy] })
        return
      }
      const t = TOOLS.find((q) => q.key.toLowerCase() === k)
      if (t && el.getAttribute('role') !== 'button') choose(t.id)
    }
    const wheel = (e: WheelEvent) => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoomTo(useApp.getState().zoom * Math.exp(-e.deltaY * 0.0022)) } }
    const paste = (e: ClipboardEvent) => { const f = [...(e.clipboardData?.files ?? [])].find((q) => q.type.startsWith('image/')); if (f) { e.preventDefault(); e.stopPropagation(); void addImage(f) } }
    const leave = (e: BeforeUnloadEvent) => { const st = useApp.getState(); if (st.saved !== st.pages) e.preventDefault() }
    addEventListener('keydown', key)
    d.addEventListener('wheel', wheel, { passive: false })
    addEventListener('paste', paste, true)
    addEventListener('beforeunload', leave)
    return () => { removeEventListener('keydown', key); d.removeEventListener('wheel', wheel); removeEventListener('paste', paste, true); removeEventListener('beforeunload', leave) }
  }, [zoomTo, fit, choose])

  const onScroll = () => {
    const d = desk.current!, mid = d.getBoundingClientRect().top + d.clientHeight * 0.4
    let cur = 0
    d.querySelectorAll<HTMLElement>('.page').forEach((el, i) => { if (el.getBoundingClientRect().top <= mid) cur = i })
    if (cur !== useApp.getState().current) useApp.setState({ current: cur })
  }
  const go = (i: number) => { desk.current?.querySelectorAll('.page')[i]?.scrollIntoView({ block: 'start' }); useApp.setState({ current: i }); if (window.innerWidth < 900) setRail(false) }
  const waiting = Object.values(s.info).filter((x) => x.ocr === 'queued' || x.ocr === 'reading').length

  return (
    <div className="editor">
      <header className="top">
        <div className="top-l">
          <button type="button" className="home-link" onClick={closeDoc} aria-label="Close this PDF and go to the start page" title="Close this PDF"><Mark size={28} /></button>
          <Tip label={rail ? 'Hide pages' : 'Show pages'} on={rail} onClick={() => setRail(!rail)}><PanelLeft size={18} /></Tip>
          <input className="name" aria-label="File name" value={s.name} onChange={(e) => useApp.setState({ name: e.target.value })} spellCheck={false} />
        </div>
        <div className="tools" role="group" aria-label="Tools">
          {TOOLS.map(({ id, label, key, Icon }) => (
            <button key={id} type="button" className={s.tool === id ? 'on' : ''} aria-pressed={s.tool === id} title={`${label} (${key})`} onClick={() => choose(id)}><Icon size={18} /><span>{label}</span></button>
          ))}
        </div>
        <div className="top-r">
          <Tip label="Undo (Ctrl+Z)" disabled={!s.past.length && !s.typing} onClick={undo}><Undo2 size={18} /></Tip>
          <Tip label="Redo (Ctrl+Y)" disabled={!s.future.length} onClick={redo}><Redo2 size={18} /></Tip>
          <button type="button" className="btn primary" onClick={() => void download()} disabled={s.exporting}><Download size={17} /><span>{s.exporting ? 'Preparing…' : 'Download'}</span></button>
        </div>
      </header>
      <Bar />
      <div className="work">
        {rail && <Rail go={go} />}
        <main className="desk" ref={desk} onScroll={onScroll} onPointerDown={(e) => { if (e.target === e.currentTarget || (e.target as HTMLElement).className === 'stack') deselect() }}>
          <div className="stack">{s.pages.map((p, i) => <PageView key={p.key} p={p} index={i} z={s.zoom} />)}</div>
        </main>
        <div className="zoom">
          <Tip label="Zoom out" onClick={() => zoomTo(s.zoom / 1.2)}><Minus size={16} /></Tip>
          <button type="button" className="zoom-n" title="Fit to width" onClick={fit}>{Math.round((s.zoom / NATURAL) * 100)}%</button>
          <Tip label="Zoom in" onClick={() => zoomTo(s.zoom * 1.2)}><Plus size={16} /></Tip>
          <span className="count">Page {s.current + 1} of {s.pages.length}</span>
          {waiting > 1 && <span className="count" role="status">{waiting} scanned pages left to read</span>}
        </div>
      </div>
      <input ref={pick} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { finishTyping(); void addImage(f) } }} />
    </div>
  )
}

export function Toast() {
  const t = useApp((s) => s.toast)
  return <div className="toasts" aria-live="polite">{t && <div className={`toast ${t.kind}`}><span>{t.text}</span><button type="button" aria-label="Dismiss" onClick={() => useApp.setState({ toast: null })}><X size={16} /></button></div>}</div>
}
