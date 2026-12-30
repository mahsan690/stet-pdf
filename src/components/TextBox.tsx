import { useEffect, useLayoutEffect, useRef } from 'react'
import type { Run, TextObj } from '../engine/types.ts'
import { ensure } from '../lib/fonts.ts'
import { baselineOffset, boxStyle, fill, offsetIn, setSelection, splice, textOf } from '../lib/textbox.ts'
import { deselect, setRuns, startTyping, styleSelection, undo, useApp } from '../store.ts'
import { useDrag, type Space } from './drag.ts'

const place = (o: TextObj) => {
  const off = baselineOffset(o.lh)
  return { left: o.x, top: o.y - off, transformOrigin: `0 ${off}px`, transform: o.angle ? `rotate(${o.angle}rad)` : undefined }
}

/** Text exactly as it will be written into the PDF. */
export function TextView({ o }: { o: TextObj }) {
  const el = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { Object.assign(el.current!.style, boxStyle(o)); fill(el.current!, o.runs) }, [o])
  return <div className="tb" ref={el} style={place(o)} />
}

let clickAt: [number, number] | null = null
export const caretFrom = (x: number, y: number) => { clickAt = [x, y] }

export function TextBox({ o, page, space }: { o: TextObj; page: string; space: Space }) {
  const el = useRef<HTMLDivElement>(null)
  const selected = useApp((s) => s.sel?.id === o.id)
  const typing = useApp((s) => s.typing && s.sel?.id === o.id)
  const tool = useApp((s) => s.tool)
  const live = useRef(o)
  live.current = o
  const caret = useRef<[number, number]>([0, 0])
  const undoStack = useRef<{ runs: Run[]; caret: [number, number] }[]>([])

  useLayoutEffect(() => {
    const d = el.current!
    Object.assign(d.style, boxStyle(o))
    fill(d, o.runs)
    if (typing && document.activeElement === d) setSelection(d, ...caret.current)
  }, [o.runs, o.w, o.align, o.lh, o.indent, typing])

  useEffect(() => {
    if (!typing) return
    const d = el.current!
    d.focus({ preventScroll: true })
    const n = textOf(live.current.runs).length
    let at = n
    if (clickAt) {
      const [x, y] = clickAt
      clickAt = null
      const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null }
      const p = doc.caretPositionFromPoint?.(x, y)
      const r = p ? { node: p.offsetNode, off: p.offset } : (() => { const q = document.caretRangeFromPoint?.(x, y); return q ? { node: q.startContainer, off: q.startOffset } : null })()
      if (r && d.contains(r.node)) at = offsetIn(d, r.node, r.off)
    }
    caret.current = [at, at]
    setSelection(d, at)
    undoStack.current = []

    const apply = (a: number, b: number, text: string) => {
      const cur = live.current
      undoStack.current.push({ runs: cur.runs, caret: caret.current })
      caret.current = [a + text.length, a + text.length]
      setRuns(page, cur, { runs: splice(cur.runs, a, b, text) })
      useApp.setState({ range: caret.current })
    }
    let comp: [number, number] | null = null
    const before = (e: InputEvent) => {
      if (e.isComposing || e.inputType === 'insertCompositionText') return
      e.preventDefault()
      if (e.inputType === 'historyUndo') return back()
      if (e.inputType === 'formatBold') return void styleSelection({ bold: !live.current.runs[0].style.bold })
      if (e.inputType === 'formatItalic') return void styleSelection({ italic: !live.current.runs[0].style.italic })
      const r = e.getTargetRanges()[0]
      let [a, b] = r ? [offsetIn(d, r.startContainer, r.startOffset), offsetIn(d, r.endContainer, r.endOffset)] : caret.current
      if (a > b) [a, b] = [b, a]
      let text = ''
      if (e.inputType.startsWith('insert')) {
        text = e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak' ? '\n' : (e.data ?? e.dataTransfer?.getData('text/plain') ?? '')
        text = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ')
      } else if (a === b) return
      apply(a, b, text)
    }
    const back = () => {
      const u = undoStack.current.pop()
      if (!u) { undo(); return }
      caret.current = u.caret
      setRuns(page, live.current, { runs: u.runs })
    }
    const compStart = () => { comp = [...caret.current].sort((x, y) => x - y) as [number, number] }
    const compEnd = (e: CompositionEvent) => { if (comp) { const [a, b] = comp; comp = null; apply(a, b, e.data) } }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); deselect() }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.stopPropagation(); back() }
      // at a wrapped line, End should stop before the space, not jump to the start of the next line
      if (e.key === 'End' && !e.ctrlKey && !e.shiftKey) setTimeout(() => { const at = caret.current[1], t = textOf(live.current.runs); if (at < t.length && t[at - 1] === ' ') { caret.current = [at - 1, at - 1]; setSelection(d, at - 1) } })
    }
    const selection = () => {
      if (comp) return
      const s = getSelection()
      if (!s?.anchorNode || !s.focusNode || !d.contains(s.anchorNode) || document.activeElement !== d) return
      const next: [number, number] = [offsetIn(d, s.anchorNode, s.anchorOffset), offsetIn(d, s.focusNode, s.focusOffset)]
      if (next[0] === caret.current[0] && next[1] === caret.current[1]) return
      caret.current = next
      useApp.setState({ range: next })
    }
    d.addEventListener('beforeinput', before)
    d.addEventListener('compositionstart', compStart)
    d.addEventListener('compositionend', compEnd)
    d.addEventListener('keydown', key)
    document.addEventListener('selectionchange', selection)
    return () => {
      d.removeEventListener('beforeinput', before)
      d.removeEventListener('compositionstart', compStart)
      d.removeEventListener('compositionend', compEnd)
      d.removeEventListener('keydown', key)
      document.removeEventListener('selectionchange', selection)
    }
  }, [typing, page])

  const move = useDrag(space, () => { const s = live.current; return (dx, dy) => setRuns(page, live.current, { x: s.x + dx, y: s.y + dy }) })
  const size = useDrag(space, () => {
    const s = live.current, w0 = s.w ?? s.boxW
    return (dx, dy) => setRuns(page, live.current, { w: Math.max(s.runs[0].style.size * 1.5, w0 + dx * Math.cos(s.angle) + dy * Math.sin(s.angle)) })
  })
  const p = place(o)
  const h = Math.max(o.boxH, o.lh)
  return (
    <>
      <div
        ref={el} className={`tb live ${typing ? 'typing' : ''}`} style={p}
        contentEditable={typing} suppressContentEditableWarning spellCheck={false} role="textbox" aria-multiline="true" aria-label="Text"
        onPointerDown={async (e) => {
          if (tool !== 'edit') return
          e.stopPropagation()
          if (typing) return
          caretFrom(e.clientX, e.clientY)
          deselect()
          await ensure(o.runs.map((r) => r.style))
          startTyping(page, live.current, false, useApp.getState().pages)
        }}
      />
      {selected && (
        <div className="frame" style={{ ...p, width: o.w ?? o.boxW, height: h }}>
          <i className="edge t" {...move} /><i className="edge b" {...move} /><i className="edge l" {...move} />
          <i className="grip" title="Drag to move" {...move} />
          <i className="edge r size" title="Drag to change the width" {...size} />
        </div>
      )}
    </>
  )
}
