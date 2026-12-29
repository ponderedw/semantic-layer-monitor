import { useEffect, useState } from 'react'
import type { Overview, OverviewSection } from '../../shared/types.ts'
import { api } from './api.ts'
import { Notice } from './bits.tsx'

type Cell = OverviewSection['rows'][number][number]
const show = (v: Cell | undefined) => (Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v ?? ''))
const None = () => <span className="muted">none</span>

function Table({ section: { title, note, columns, rows }, find }: { section: OverviewSection; find: string }) {
  const found = find ? rows.filter(r => r.some(c => show(c).toLowerCase().includes(find))) : rows
  if (find && !found.length) return null
  return (
    <section>
      <h2>{title}{rows.length > 0 && <span className="muted count">{find ? `${found.length} of ${rows.length}` : rows.length}</span>}</h2>
      {note && <p className="muted">{note}</p>}
      {!rows.length ? <p>Nothing is defined.</p> : (
        <div className="table-wrap"><table>
          <thead><tr>{columns.map(c => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>{found.map((r, i) => (
            <tr key={i}>
              <th scope="row">{show(r[0])}</th>
              {columns.slice(1).map((c, j) => <td key={c}>{show(r[j + 1]) || <None />}</td>)}
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </section>
  )
}

/** For admins: what is defined in OPA, for everyone. */
export function Security() {
  const [overview, setOverview] = useState<Overview>()
  const [error, setError] = useState('')
  const [text, setText] = useState('')
  useEffect(() => { api.security().then(setOverview, err => setError(err.message)) }, [])
  if (error) return <div className="security"><Notice tone="error" title="The access rules did not load">{error}</Notice></div>
  if (!overview) return <div className="security"><p className="muted">Asking OPA what is defined…</p></div>
  const find = text.trim().toLowerCase()
  const any = !find || overview.sections.some(s => s.rows.some(r => r.some(c => show(c).toLowerCase().includes(find))))
  return (
    <div className="security overview">
      <h1>Access rules in OPA</h1>
      <p className="muted">Read from <code>{overview.path}</code> when you opened this page. To change something, edit it in OPA.</p>
      <label className="find">Find <input type="search" value={text} onChange={e => setText(e.target.value)} placeholder="Role, group…" /></label>
      {any ? overview.sections.map(s => <Table key={s.title} section={s} find={find} />) : <p>No rule contains “{text.trim()}”.</p>}
    </div>
  )
}
