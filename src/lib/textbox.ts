import type { Frag, Run, TextObj, TextStyle } from '../engine/types.ts'
import { fontStack, spell } from './fonts.ts'

export const sameStyle = (a: TextStyle, b: TextStyle) =>
  a.font === b.font && a.fallback === b.fallback && a.bold === b.bold && a.italic === b.italic && a.size === b.size && a.color === b.color && a.ls === b.ls && a.ws === b.ws && (a.k ?? 0) === (b.k ?? 0) && (a.r ?? 0) === (b.r ?? 0) && a.o === b.o
export function tidy(runs: Run[]): Run[] {
  const out: Run[] = []
  for (const r of runs) {
    if (!r.text) continue
    const p = out.at(-1)
    if (p && sameStyle(p.style, r.style)) p.text += r.text
    else out.push({ text: r.text, style: r.style })
  }
  return out.length ? out : runs.length ? [{ text: '', style: runs[0].style }] : runs
}
export const textOf = (runs: Run[]) => runs.map((r) => r.text).join('')

export function styleAt(runs: Run[], at: number): TextStyle {
  let o = 0
  for (const r of runs) { o += r.text.length; if (at <= o && r.text) return r.style }
  return runs.at(-1)!.style
}
export function splice(runs: Run[], a: number, b: number, text: string): Run[] {
  const { k: _k, ...style } = a === b ? styleAt(runs, a) : styleAt(runs, a + 1)
  const out: Run[] = []
  let o = 0, put = false
  for (const r of runs) {
    const s = o, e = o + r.text.length
    const head = r.text.slice(0, Math.max(0, a - s)), tail = r.text.slice(Math.max(0, b - s))
    if (s < a) out.push({ text: head, style: r.style })
    if (!put && e >= a) { out.push({ text, style }); put = true }
    if (e > b) out.push({ text: s >= b ? r.text : tail, style: r.style })
    o = e
  }
  if (!put) out.push({ text, style })
  return tidy(out.length ? out : [{ text, style }])
}
export function mapRange(runs: Run[], a: number, b: number, fn: (s: TextStyle) => TextStyle): Run[] {
  const out: Run[] = []
  let o = 0
  for (const r of runs) {
    const s = o, e = o + r.text.length
    const x = Math.min(e, Math.max(s, a)) - s, y = Math.min(e, Math.max(s, b)) - s
    out.push({ text: r.text.slice(0, x), style: r.style }, ((st) => ({ text: spell(r.text.slice(x, y), st.font), style: st }))(fn(r.style)), { text: r.text.slice(y), style: r.style })
    o = e
  }
  return tidy(out)
}

const STRUT = 10
const offsets = new Map<number, number>()
/** Distance from the top of a line to its baseline, as this browser really lays it out. */
export function baselineOffset(lh: number): number {
  const k = Math.round(lh * 64)
  let v = offsets.get(k)
  if (v === undefined) {
    const d = document.createElement('div')
    d.style.cssText = `position:absolute;left:0;top:0;visibility:hidden;white-space:pre;font:${STRUT}px StetStrut;line-height:${lh}px`
    d.innerHTML = ' <span style="display:inline-block;width:0;height:0"></span>'
    document.body.append(d)
    v = d.lastElementChild!.getBoundingClientRect().bottom - d.getBoundingClientRect().top
    d.remove()
    offsets.set(k, v)
  }
  return v
}

export function boxStyle(o: Pick<TextObj, 'w' | 'align' | 'lh' | 'indent'>): Partial<CSSStyleDeclaration> {
  return {
    font: `${STRUT}px StetStrut`, lineHeight: `${o.lh}px`, textAlign: o.align, textIndent: `${o.indent}px`,
    whiteSpace: o.w === null ? 'pre' : 'pre-wrap', width: o.w === null ? 'max-content' : `${o.w}px`, overflowWrap: 'break-word', tabSize: '4',
  }
}
export function spanCss(s: TextStyle): string {
  return `font-family:${fontStack(s).replace(/"/g, "'")};font-size:${s.size}px;font-weight:${s.bold ? 700 : 400};font-style:${s.italic ? 'italic' : 'normal'};color:${s.color};letter-spacing:${s.ls + (s.k ?? 0)}px;word-spacing:${s.ws}px;line-height:0${s.o !== undefined ? `;opacity:${s.o}` : ''}${s.r ? `;position:relative;top:${-s.r}px` : ''}`
}
export function fill(el: HTMLElement, runs: Run[]) {
  el.textContent = ''
  const text = textOf(runs)
  for (const r of runs) {
    const s = document.createElement('span')
    s.style.cssText = spanCss(r.style)
    s.textContent = r.text || (text ? '' : '\u200b')
    if (s.textContent) el.append(s)
  }
  if (text.endsWith('\n')) { const s = document.createElement('span'); s.style.cssText = spanCss(runs.at(-1)!.style); s.textContent = '\u200b'; el.append(s) }
}

let host: HTMLDivElement | null = null
export interface Layout { frags: Frag[]; boxW: number; boxH: number; lines: number[] }
/** Lay text out off screen at one pixel per point and read back where every word landed. */
export function layout(o: Pick<TextObj, 'w' | 'align' | 'lh' | 'indent' | 'runs'>): Layout {
  host ??= (() => { const h = document.createElement('div'); h.className = 'measure'; h.setAttribute('aria-hidden', 'true'); document.body.append(h); return h })()
  const el = document.createElement('div')
  el.className = 'tb'
  Object.assign(el.style, boxStyle(o))
  fill(el, o.runs)
  host.append(el)
  const box = el.getBoundingClientRect()
  const frags: Frag[] = []
  const lines: number[] = []
  const range = document.createRange()
  let ri = 0, pos = 0
  const runs = o.runs.filter((r) => r.text)
  for (const span of el.children) {
    const node = span.firstChild as Text | null
    const run = runs[ri++]
    if (!node || !run) break
    const up = run.style.r ?? 0
    const re = /[^\s]+[ \u00a0]?/g
    for (let m = re.exec(run.text); m; m = re.exec(run.text)) {
      // a long word can break across lines, so read it piece by piece
      let a = m.index
      const end = m.index + m[0].length, solid = m.index + m[0].trimEnd().length
      while (a < solid) {
        range.setStart(node, a); range.setEnd(node, a + 1)
        const r0 = range.getBoundingClientRect()
        const rowOf = (r: DOMRect) => Math.max(0, Math.floor((r.top + r.height / 2 + up - box.top) / o.lh))
        const row = rowOf(r0)
        let b = solid
        range.setEnd(node, solid)
        if (range.getClientRects().length > 1) {
          for (b = a + 1; b < solid; b++) { range.setStart(node, b); range.setEnd(node, b + 1); const r = range.getBoundingClientRect(); if (rowOf(r) !== row) break }
        }
        frags.push({ text: run.text.slice(a, b === solid ? end : b), x: r0.left - box.left, y: row * o.lh - up, style: run.style })
        while (lines.length <= row) lines.push(pos + a)
        a = b
      }
    }
    pos += run.text.length
  }
  const res = { frags, boxW: box.width, boxH: box.height, lines }
  el.remove()
  return res
}

/** Text offset <-> DOM position inside an editable box. */
export function offsetIn(root: HTMLElement, node: Node, off: number): number {
  const clean = (s: string) => s.replace(/\u200b/g, '').length
  let n = 0
  if (node === root) { for (let i = 0; i < off; i++) n += clean(root.childNodes[i]?.textContent ?? ''); return n }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    if (t === node) return n + clean((t.textContent ?? '').slice(0, off))
    if (node.nodeType === 1 && node.contains(t)) { if (off === 0) return n }
    n += clean(t.textContent ?? '')
  }
  return n
}
export function setSelection(root: HTMLElement, a: number, b = a) {
  const find = (at: number): [Node, number] => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let n = 0, last: [Node, number] = [root, 0]
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const s = t.textContent ?? ''
      if (s === '\u200b') { if (at >= n) last = [t, 1]; continue }
      if (at <= n + s.length && !(at === n + s.length && s.endsWith('\n'))) return [t, at - n]
      n += s.length
      last = [t, s.length]
    }
    return last
  }
  const sel = getSelection()
  if (!sel) return
  const [n0, o0] = find(a), [n1, o1] = a === b ? [n0, o0] : find(b)
  sel.setBaseAndExtent(n0, o0, n1, o1)
}
