import type { ExportJob, Extract, Rect, Removal } from './types.ts'

let worker: Worker | null = null
let seq = 0
// The worker compiles the engine before it can listen, so hold calls until it says it is ready.
let ready: () => void
const started = new Promise<void>((ok) => { ready = ok })
const waiting = new Map<number, { ok: (v: never) => void; no: (e: Error) => void }>()

function boot() {
  if (worker) return worker
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (ev) => {
    const { id, out, err } = ev.data
    if (id === -1) return ready()
    const w = waiting.get(id)
    waiting.delete(id)
    if (err) w?.no(new Error(err)); else w?.ok(out as never)
  }
  worker.onerror = (e) => { for (const w of waiting.values()) w.no(new Error(e.message || 'The PDF engine stopped')); waiting.clear() }
  return worker
}
function call<T>(op: string, args: unknown[], move: Transferable[] = []): Promise<T> {
  return new Promise((ok, no) => {
    const id = ++seq
    waiting.set(id, { ok: ok as never, no })
    const w = boot()
    void started.then(() => w.postMessage({ id, op, args }, move))
  })
}

export const engine = {
  warm: boot,
  open: (bytes: Uint8Array, pass = '') => call<{ w: number; h: number }[]>('open', [bytes, pass]),
  render: (page: number, scale: number, removal?: Removal, area?: Rect) => call<ImageBitmap>('render', [page, scale, removal, area]),
  extract: (page: number) => call<Extract>('extract', [page]),
  image: (page: number, path: string) => call<ImageBitmap | null>('image', [page, path]),
  export: (job: ExportJob) => call<{ bytes: Uint8Array<ArrayBuffer>; missing: string[] }>('export', [job]),
}
