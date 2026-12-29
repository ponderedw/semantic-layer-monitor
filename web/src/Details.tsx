import { useEffect, useRef, useState } from 'react'
import type { CubeInfo, CubeRules, Member, Model } from '../../shared/types.ts'
import { api } from './api.ts'
import { Glyph } from './bits.tsx'
import { ROWS } from './MySecurity.tsx'

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
/** countDistinct and many_to_one, as words. */
const words = (s: string) => s.replace(/([A-Z])/g, ' $1').replaceAll('_', ' ').toLowerCase()

function MemberRow({ member: m }: { member: Member }) {
  const facts = [m.kind === 'segment' ? '' : words(m.aggType ?? m.type), m.format, m.primaryKey && 'primary key'].filter(Boolean).join(', ')
  return (
    <li>
      <div className="about-name"><Glyph member={m} /><strong>{m.short}</strong><span>{facts}</span></div>
      {plain(m.title) !== plain(m.short) && <p>Shown as “{m.title}”</p>}
      {m.description && <p className="about-text">{m.description.trim()}</p>}
      {m.source && <p>From {m.source}</p>}
      {m.sql && <code>{m.sql}</code>}
      {m.filters?.map(f => <code key={f}><span>only where </span>{f}</code>)}
      {Boolean(m.granularities?.length) && <p>Custom granularities: {m.granularities!.join(', ')}</p>}
    </li>
  )
}

function SecurityRules({ cube }: { cube: string }) {
  const [found, setFound] = useState<{ cube: string; rules?: CubeRules; error?: string }>()
  useEffect(() => {
    let current = true
    api.cubeRules(cube).then(rules => { if (current) setFound({ cube, rules }) }, err => { if (current) setFound({ cube, error: err.message }) })
    return () => { current = false }
  }, [cube])
  const { rules, error } = found?.cube === cube ? found : {}
  const open = rules?.groups.length && rules.groups.every(g => g.rows === 'all' && !g.hidden.length)
  const uses = rules?.groups.some(g => /\{\w+\}/.test(g.detail ?? ''))
  return (
    <section className="rules">
      <h3>Security rules</h3>
      {error && <p>{error}</p>}
      {!rules && !error && <p>Asking Cube…</p>}
      {rules && <>
        {!rules.groups.length ? <p>You need access to the model source to see the rules, and the monitor needs CUBE_API_SECRET.</p> : open ? <p>Cube has no rules here: it gives every row to everyone, even without a group.</p> : <>
          <ul>{rules.groups.map(g => (
            <li key={g.group ?? ''}>
              <div className="about-name"><strong>{g.group ?? 'Without a group'}</strong><span className={`rows ${g.rows}`}>{ROWS[g.rows]}</span></div>
              {g.detail && <code><span>only where </span>{g.detail}</code>}
              {g.hidden.length > 0 && <p>Hidden: {g.hidden.join(', ')}</p>}
            </li>
          ))}</ul>
          {uses && <p>A name in braces, such as {'{location}'}, stands for that attribute of the person.</p>}
        </>}
      </>}
    </section>
  )
}

/** Everything Cube reports about one cube or view, in a panel over the page. */
export function Details({ model, cube, onOpen, onClose }: { model: Model; cube: CubeInfo; onOpen: (cube: string) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [search, setSearch] = useState('')
  useEffect(() => { dialog.current!.showModal() }, [])
  useEffect(() => { setSearch(''); dialog.current!.scrollTop = 0 }, [cube.name])

  const term = search.trim().toLowerCase()
  const shown = cube.members.filter(m => `${m.short} ${m.title} ${m.description ?? ''}`.toLowerCase().includes(term))
  const groups: [string, Member[]][] = [
    ['Measures', shown.filter(m => m.kind === 'measure')],
    ['Dimensions', shown.filter(m => m.kind === 'dimension')],
    ['Time dimensions', shown.filter(m => m.kind === 'time')],
    ['Segments', shown.filter(m => m.kind === 'segment')],
  ]
  const links = model.links.filter(l => l.from === cube.name || l.to === cube.name)
  const joins = links.filter(l => l.kind === 'join')
  const views = links.filter(l => l.kind === 'view')
  const open = (name: string) => <button className="link" onClick={() => onOpen(name)}>{name}</button>

  return (
    // A click that lands on the dialog itself is on the backdrop: its content fills it.
    <dialog ref={dialog} className="about" aria-labelledby="about-title" onClose={onClose} onClick={e => { if (e.target === dialog.current) dialog.current.close() }}>
      <div className="about-body">
        <header>
          <div>
            <h2 id="about-title">{cube.name}</h2>
            <p>{cube.type === 'view' ? 'View' : 'Cube'}{plain(cube.title) !== plain(cube.name) && `, shown as “${cube.title}”`}{cube.fileName && ` in ${cube.fileName}`}</p>
          </div>
          <button onClick={() => dialog.current!.close()}>Close</button>
        </header>
        {cube.description && <p className="about-text">{cube.description.trim()}</p>}
        {cube.sql && <code>{cube.sql}</code>}

        <SecurityRules cube={cube.name} />

        {joins.length > 0 && <section>
          <h3>Joins</h3>
          <ul>{joins.map(l => (
            <li key={l.id}>
              <div className="about-name">{l.from === cube.name ? <>To {open(l.to)}</> : <>From {open(l.from)}</>}<span>{l.relationship && words(l.relationship)}</span></div>
              {l.columns.length ? l.columns.map(c => <code key={c.from + c.to}>{l.from}.{c.from} = {l.to}.{c.to}</code>) : l.sql && <code>{l.sql}</code>}
            </li>
          ))}</ul>
        </section>}
        {views.length > 0 && <section>
          <h3>{cube.type === 'view' ? 'Built from' : 'Used in views'}</h3>
          <ul className="about-links">{views.map(l => <li key={l.id}>{open(cube.type === 'view' ? l.to : l.from)}</li>)}</ul>
        </section>}

        <input type="search" placeholder={`Search ${cube.members.length} members`} aria-label={`Search members of ${cube.name}`} value={search} onChange={e => setSearch(e.target.value)} />
        {groups.map(([title, members]) => members.length > 0 && (
          <section key={title}>
            <h3>{title} <span>{members.length}</span></h3>
            <ul>{members.map(m => <MemberRow key={m.name} member={m} />)}</ul>
          </section>
        ))}
        {!shown.length && <p>{term ? `Nothing matches “${search}”.` : 'No members you can see.'}</p>}
      </div>
    </dialog>
  )
}
