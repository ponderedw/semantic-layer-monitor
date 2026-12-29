import { useEffect, useRef, useState } from 'react'
import type { Me } from '../../shared/types.ts'
import { api } from './api.ts'
import { Notice } from './bits.tsx'

/** For admins: assume someone at the sign-in provider, by their ID there, then see the monitor as them. */
export function ViewAs({ label, url, hint }: { label: string; url: string; hint: string }) {
  // Set when the provider sent the admin back without the person they asked for.
  const [back] = useState(() => {
    const params = new URLSearchParams(location.search)
    return { problem: params.has('viewas') ? `${label} signed you in as yourself, not as this person. Do step 1 first, then continue.` : '', id: params.get('id') ?? '' }
  })
  const [open, setOpen] = useState(back.problem !== '')
  const [id, setId] = useState(back.id)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close) }
  }, [open])
  const person = encodeURIComponent(id.trim())

  return (
    <div className="access view-as" ref={box}>
      <button aria-expanded={open} onClick={() => setOpen(!open)}>View as…</button>
      {open && (
        <div className="popover">
          <h2>View as someone else</h2>
          <p>You are signed out, then signed in as this person, and see exactly what they see.</p>
          {back.problem && <Notice tone="error" title={back.problem} />}
          <label>{label} ID<input autoFocus value={id} onChange={e => setId(e.target.value)} /></label>
          {person && <ol>
            <li>
              <a href={url.replaceAll('{id}', person)} target="_blank" rel="noreferrer">Open this person in {label}</a>
              <p>{hint} Then come back to this tab.</p>
            </li>
            <li><a className="button primary" href={`/auth/login?viewAs=${person}`}>Continue as this person</a></li>
          </ol>}
        </div>
      )}
    </div>
  )
}

/** Stays on every page for as long as an admin is signed in as someone else. */
export function ViewingAs({ me }: { me: Me }) {
  const admin = me.viewingAs!
  // Signs out here, then in again. Only the admin's own account may come back.
  const quit = async () => { await api.signOut(); location.assign(`/auth/login?only=${encodeURIComponent(admin.sub)}`) }
  return (
    <div className="viewing-as" role="status">
      <p>
        <strong>Viewing as {me.user.name ?? me.user.email ?? `${me.provider} ID ${me.user.sub}`}</strong><br />
        To go back to {admin.name}, open {me.provider}. {me.revertHint} Then quit.
      </p>
      <button onClick={() => void quit()}>Quit view as</button>
    </div>
  )
}
