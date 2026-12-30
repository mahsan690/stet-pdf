import { useState } from 'react'
import { load, useApp } from '../store.ts'

export function Password() {
  const kind = useApp((s) => s.password)
  const [v, setV] = useState('')
  if (!kind) return null
  return (
    <div className="veil">
      <form className="dialog" role="dialog" aria-modal="true" aria-labelledby="pw" onSubmit={(e) => { e.preventDefault(); void load(v) }}>
        <h2 id="pw">{kind === 'owner' ? 'Editing is locked on this PDF' : 'This PDF has a password'}</h2>
        <p>{kind === 'wrong' ? 'That password did not work. Check it and try again.' : kind === 'owner' ? 'Its author restricted changes. Enter the owner password to edit it.' : 'Enter the password to open it. It stays on this device.'}</p>
        <input type="password" aria-label="PDF password" autoFocus value={v} onChange={(e) => setV(e.target.value)} />
        <div className="dialog-row"><button type="button" className="btn" onClick={() => useApp.setState({ stage: 'home', password: null })}>Cancel</button><button className="btn primary" disabled={!v}>Open PDF</button></div>
      </form>
    </div>
  )
}
