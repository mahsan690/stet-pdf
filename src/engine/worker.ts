import { Engine, PasswordError } from './core.ts'

const base = new URL('/', self.location.origin)
const cache = new Map<string, Promise<Uint8Array<ArrayBuffer>>>()
const engine = new Engine((id, v) => {
  const k = `${id}-${v}`
  if (!cache.has(k)) cache.set(k, fetch(new URL(`fonts/${k}.ttf`, base)).then(async (r) => {
    if (!r.ok) throw new Error(`font ${k} did not load`)
    return new Uint8Array(await r.arrayBuffer())
  }))
  return cache.get(k)!
})

type Req = { id: number; op: 'open' | 'render' | 'extract' | 'image' | 'export'; args: unknown[] }
self.onmessage = async (ev: MessageEvent<Req>) => {
  const { id, op, args } = ev.data
  try {
    let out: unknown
    const move: Transferable[] = []
    if (op === 'open') out = engine.open(args[0] as Uint8Array, args[1] as string)
    else if (op === 'extract') out = engine.extract(args[0] as number)
    else if (op === 'export') { const r = await engine.export(args[0] as never); move.push(r.bytes.buffer); out = r }
    else {
      const r = op === 'render' ? engine.render(...(args as Parameters<Engine['render']>)) : engine.imageBitmap(args[0] as number, args[1] as string)
      if (r) { const bmp = await createImageBitmap(new ImageData(r.data, r.w, r.h)); move.push(bmp); out = bmp } else out = null
    }
    self.postMessage({ id, out }, { transfer: move })
  } catch (e) {
    self.postMessage({ id, err: e instanceof PasswordError ? `password:${e.kind}` : String((e as Error)?.message ?? e) })
  }
}
self.postMessage({ id: -1 })
