import type { PointerEvent } from 'react'
import { begin, finish } from '../store.ts'

/** How page points map to the screen. */
export interface Space { z: number; rot: number }
export const toPage = (s: Space, dx: number, dy: number): [number, number] => {
  const r = (-s.rot * Math.PI) / 180, c = Math.cos(r), q = Math.sin(r)
  return [(dx * c - dy * q) / s.z, (dx * q + dy * c) / s.z]
}
export function useDrag(space: Space, start: (e: PointerEvent) => (dx: number, dy: number, e: globalThis.PointerEvent) => void, after?: () => void) {
  return {
    onPointerDown(e: PointerEvent) {
      if (e.button) return
      e.preventDefault()
      e.stopPropagation()
      const x = e.clientX, y = e.clientY
      let moved = false, frame = 0
      let step: ReturnType<typeof start> | null = null
      let last: globalThis.PointerEvent | null = null
      const run = () => { frame = 0; if (last && step) step(...toPage(space, last.clientX - x, last.clientY - y), last) }
      const move = (ev: globalThis.PointerEvent) => {
        if (!moved && Math.hypot(ev.clientX - x, ev.clientY - y) < 3) return
        if (!moved) { moved = true; begin(); step = start(e) }
        last = ev
        frame ||= requestAnimationFrame(run)
      }
      const up = () => {
        removeEventListener('pointermove', move)
        removeEventListener('pointerup', up)
        removeEventListener('pointercancel', up)
        if (frame) { cancelAnimationFrame(frame); run() }
        if (moved) finish()
        after?.()
      }
      addEventListener('pointermove', move)
      addEventListener('pointerup', up)
      addEventListener('pointercancel', up)
    },
  }
}
