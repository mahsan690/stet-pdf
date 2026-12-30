import { useRef, useState } from 'react'
import { openFile, toast, useApp } from '../store.ts'
import { Wordmark } from './Logo.tsx'

export const REPO = 'https://github.com/mahsan690/stet-pdf'

async function sample(file: string, name: string) {
  try {
    const r = await fetch(`/samples/${file}`)
    if (!r.ok) throw new Error()
    await openFile({ name, bytes: new Uint8Array(await r.arrayBuffer()) })
  } catch { toast('The sample could not be loaded. Check your connection and try again.', 'error') }
}

const touch = typeof matchMedia !== 'undefined' && matchMedia('(hover: none)').matches

export function Home() {
  const pick = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const opening = useApp((s) => s.stage === 'opening' && !s.password)
  return (
    <div
      className="home"
      onDragOver={(e) => { e.preventDefault(); setOver(true) }}
      onDragLeave={(e) => { if (!e.relatedTarget) setOver(false) }}
      onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) void openFile(f) }}
    >
      <header className="home-top">
        <Wordmark />
        <a href={REPO} target="_blank" rel="noreferrer">Source code</a>
      </header>
      <main className="home-main">
        <section className="pitch">
          <h1>Change the words. <span className="stand">Everything else stays.</span></h1>
          <p>Stet edits the actual text and images in a PDF, in the document’s own fonts. Scanned pages are read with OCR first, then edited the same way.</p>
          <p className="quiet">Your file never leaves this device. All the work happens in your browser.</p>
        </section>
        <section className={`sheet ${over ? 'over' : ''}`} aria-label="Open a PDF">
          <div className="sheet-in">
            {opening ? <p className="sheet-say" role="status">Opening your PDF…</p> : <>
              <p className="sheet-say">{over ? 'Let go to open it' : touch ? 'Open a PDF' : 'Drop a PDF here'}</p>
              <button className="btn primary big" onClick={() => pick.current?.click()}>Choose a PDF</button>
              <input ref={pick} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void openFile(f) }} />
            </>}
          </div>
          <div className="samples">
            <span>Or try one of these</span>
            <div>
              <button onClick={() => sample('proposal.pdf', 'Harbour Walk proposal.pdf')} disabled={opening}><img src="/samples/proposal.webp" alt="" width="66" height="93" /><span>Digital proposal</span></button>
              <button onClick={() => sample('scanned-letter.pdf', 'Scanned letter.pdf')} disabled={opening}><img src="/samples/scanned-letter.webp" alt="" width="66" height="93" /><span>Scanned letter</span></button>
            </div>
          </div>
        </section>
      </main>
      <section className="marks" aria-label="What Stet does">
        <dl>
          <div><dt><Sign d="M6 20h36" /><Dots />Let it stand</dt><dd>Text you do not edit keeps its exact position, font and spacing.</dd></div>
          <div><dt><Sign d="M8 30 24 8l16 22" />Insert</dt><dd>Add text, pictures, highlights and a drawn signature.</dd></div>
          <div><dt><Sign d="M4 18h28c10 0 12-12 4-12s-8 14-2 22" />Delete</dt><dd>Removed text and images are taken out of the file, not covered up.</dd></div>
          <div><dt><Sign d="M4 22C10 6 18 6 24 18s14 12 20-4" />Move</dt><dd>Drag any line or picture, and reorder, rotate or remove pages.</dd></div>
        </dl>
      </section>
    </div>
  )
}
const Sign = ({ d }: { d: string }) => <svg className="sign" viewBox="0 0 48 36" aria-hidden="true"><path d={d} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg>
const Dots = () => <svg className="sign dots" viewBox="0 0 48 36" aria-hidden="true"><g fill="currentColor"><circle cx="9" cy="30" r="2.600" /><circle cx="19" cy="30" r="2.600" /><circle cx="29" cy="30" r="2.600" /><circle cx="39" cy="30" r="2.600" /></g></svg>
