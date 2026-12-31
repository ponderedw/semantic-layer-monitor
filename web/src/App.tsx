import { useCallback, useEffect, useRef, useState } from 'react'
import type { CubeQuery, Me, Model, SignInOptions } from '../../shared/types.ts'
import { api, ApiError, whenSignedOut } from './api.ts'
import { Ask } from './Ask.tsx'
import { Notice } from './bits.tsx'
import { Explore } from './Explore.tsx'
import { KeyMap } from './KeyMap.tsx'
import { MySecurity } from './MySecurity.tsx'
import { parseQueryParam } from './query.ts'
import { Security } from './Security.tsx'
import { ViewAs, ViewingAs } from './ViewAs.tsx'

type Page = '/' | '/map' | '/my-security' | '/security' | '/ask'
const PAGES: [Page, string][] = [['/', 'Explore'], ['/map', 'Key map'], ['/my-security', 'My Security'], ['/security', 'Security'], ['/ask', 'Ask']]
const pageOf = (path: string): Page => PAGES.find(([p]) => p === path)?.[0] ?? '/'

const SIGN_IN_PROBLEMS: Record<string, string> = {
  failed: 'Sign-in did not complete. Try again.',
  forbidden: 'Your account is not in a group that can use this monitor. Ask an administrator to add you.',
  no_app: 'Your account is not assigned to this monitor. Ask an administrator to give you access to it.',
  unavailable: 'The sign-in service is not responding. Try again in a few minutes.',
  still_assumed: 'You are signed out here, but the sign-in service still has you as the other person. {revert} Then sign in.',
  wrong_person: 'The sign-in service has you as a different person than the one you entered. {revert} Then sign in and start again.',
  too_large: 'Your account has more groups and attributes than a session can hold. Ask an administrator to send fewer.',
}

function SignIn() {
  const [{ label, revertHint, people }, setOptions] = useState<SignInOptions>({ label: '', revertHint: '' })
  const [failed, setFailed] = useState('')
  useEffect(() => { api.signInOptions().then(setOptions, () => {}) }, [])
  const params = new URLSearchParams(location.search)
  const problem = SIGN_IN_PROBLEMS[params.get('signin') ?? '']?.replace('{revert}', revertHint)
  const only = params.get('only')
  params.delete('signin')
  params.delete('only')
  const back = location.pathname + (params.size ? `?${params}` : '')
  const signInAs = (id: string) => api.signInAs(id).then(() => location.assign(back), err => setFailed(err.message))
  return (
    <main className="sign-in">
      <img src="/icon.svg" alt="" width="44" height="44" />
      <h1>Semantic layer monitor</h1>
      <p>Browse the Cube data model, build queries and see how its tables connect. You see the data your account is allowed to see.</p>
      {problem && <Notice tone="error" title={problem} />}
      {failed && <Notice tone="error" title={failed} />}
      {people ? (
        <ul className="people" aria-label="Choose who to be">
          {people.map(p => <li key={p.id}><button onClick={() => signInAs(p.id)}><strong>{p.name}</strong><span>{p.about}</span></button></li>)}
        </ul>
      ) : <a className="button primary" href={`/auth/login?${new URLSearchParams({ returnTo: back, ...(only ? { only } : {}) })}`}>Sign in{label && ` with ${label}`}</a>}
    </main>
  )
}

function Access({ me }: { me: Me }) {
  const [open, setOpen] = useState(false)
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
  const show = (v: unknown) => (Array.isArray(v) ? v.join(', ') || 'none' : typeof v === 'object' ? JSON.stringify(v) : String(v))
  return (
    <div className="access" ref={box}>
      <button aria-expanded={open} onClick={() => setOpen(!open)}>{me.user.name ?? me.user.email ?? me.user.sub}</button>
      {open && (
        <div className="popover">
          {me.securityContext ? <>
            <h2>What Cube knows about you</h2>
            <p>Sent with every query. Row-level rules use these values.</p>
            <dl>{Object.entries(me.securityContext).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{show(v)}</dd></div>)}</dl>
          </> : <>
            <h2>Shared access</h2>
            <p>This monitor uses one Cube token for everyone, so you see the same rows as other people here.</p>
          </>}
          <button onClick={async () => { await api.signOut(); location.assign('/') }}>Sign out</button>
        </div>
      )}
    </div>
  )
}

export function App() {
  const [me, setMe] = useState<Me | null>()
  const [model, setModel] = useState<Model>()
  const [problem, setProblem] = useState('')
  const [page, setPage] = useState(() => pageOf(location.pathname))
  const [query, setQuery] = useState(() => parseQueryParam(new URLSearchParams(location.search).get('q')))
  const [selected, setSelected] = useState<string>()
  // Bumped when a query arrives from elsewhere and should run right away.
  const [runToken, setRunToken] = useState(0)

  const load = useCallback(() => {
    setProblem('')
    api.me().then(m => {
      setMe(m)
      return m.denied === undefined ? api.model().then(setModel) : undefined
    }).catch(err => {
      if (err instanceof ApiError && err.status === 401) setMe(null)
      else setProblem(err.message)
    })
  }, [])
  useEffect(() => { whenSignedOut(() => setMe(null)); load() }, [load])

  useEffect(() => {
    const back = () => {
      setPage(pageOf(location.pathname))
      const q = new URLSearchParams(location.search).get('q')
      if (q) setQuery(parseQueryParam(q))
    }
    addEventListener('popstate', back)
    return () => removeEventListener('popstate', back)
  }, [])

  const go = (to: Page) => { history.pushState(null, '', to); setPage(to) }
  // Keep the query in the address so it can be shared, and survives signing in.
  useEffect(() => {
    if (!me || page !== '/') return
    const empty = !Object.values(query).some(v => (Array.isArray(v) ? v.length : v))
    history.replaceState(null, '', empty ? '/' : `/?q=${encodeURIComponent(JSON.stringify(query))}`)
  }, [me, page, query])

  const openQuery = (q: CubeQuery) => { setQuery(q); setRunToken(t => t + 1); go('/') }

  if (me === null) return <SignIn />
  return (
    <div className="app">
      <header>
        <img src="/icon.svg" alt="" width="26" height="26" />
        <span className="wordmark">Semantic layer monitor</span>
        <nav aria-label="Main">
          {me?.denied === undefined && PAGES.filter(([p]) => p !== '/security' || me?.canViewSecurity).map(([path, name]) => (
            <a key={path} href={path} aria-current={page === path ? 'page' : undefined}
              onClick={e => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); go(path) }}>{name}</a>
          ))}
        </nav>
        <div className="account">{me?.viewAsUrl && !me.viewingAs && <ViewAs label={me.provider} url={me.viewAsUrl} hint={me.assumeHint} />}{me && <Access me={me} />}</div>
      </header>
      {me?.viewingAs && <ViewingAs me={me} />}
      {problem ? <div className="center"><Notice tone="error" title="The data model did not load">{problem}</Notice><button onClick={load}>Try again</button></div>
        : me?.refusedAtSignIn ? <div className="center"><Notice tone="error" title="You do not have permission to use this monitor">{me.denied}</Notice></div>
        : me?.denied !== undefined ? <div className="page"><MySecurity /></div>
        : me && !model && page === '/my-security' ? <div className="page"><MySecurity /></div>
        : !me || !model ? <div className="center"><p className="muted">Loading the data model…</p></div>
        : !model.cubes.length ? <div className="center"><Notice title="No cubes to show">Either the model is empty, or its access policies give your groups nothing. Your name at the top right shows the groups Cube received.</Notice></div>
        : <>
          {/* Pages stay mounted so results and a running conversation survive switching. */}
          <div className="page" hidden={page !== '/'}><Explore {...{ model, me, query, setQuery, selected, setSelected, runToken }} /></div>
          {page === '/map' && <div className="page"><KeyMap model={model} me={me} selected={selected} setSelected={setSelected} onExplore={() => go('/')} /></div>}
          {page === '/my-security' && <div className="page"><MySecurity /></div>}
          {page === '/security' && <div className="page"><Security /></div>}
          <div className="page" hidden={page !== '/ask'}><Ask model={model} me={me} openQuery={openQuery} /></div>
        </>}
    </div>
  )
}
