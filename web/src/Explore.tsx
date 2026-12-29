import { DndContext, DragOverlay, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import type { CubeFilter, CubeInfo, CubeQuery, Me, Member, Model, QueryResult } from '../../shared/types.ts'
import { api } from './api.ts'
import { Code, Glyph, Notice } from './bits.tsx'
import { Chart } from './Chart.tsx'
import { Details } from './Details.tsx'
import { useDivider } from './Divider.tsx'
import type { ChartOptions } from './plot.ts'
import {
  accepts, add, DATE_RANGES, GRANULARITIES, hiddenSorts, homeShelf, isRunnable, joinAdvice, memberIndex, membersOf, moveBefore,
  needsValue, operatorsFor, reachable, remove, toRequest, type Shelf,
} from './query.ts'
import { Source } from './Source.tsx'

type SetQuery = Dispatch<SetStateAction<CubeQuery>>
type Tab = 'table' | 'chart' | 'sql' | 'json' | 'source'

function TreeMember({ member, used, onPick }: { member: Member; used: boolean; onPick: () => void }) {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: `tree:${member.name}`, data: { member } })
  return (
    <li>
      <button ref={setNodeRef} {...listeners} className="member" data-dragging={isDragging || undefined} aria-pressed={used}
        title={[member.title, member.description].filter(Boolean).join('\n')} onClick={onPick}>
        <Glyph member={member} /><span>{member.short}</span>{member.primaryKey && <small>key</small>}
      </button>
    </li>
  )
}

function Tree({ model, query, selected, onSelect, onPick, onAbout }: {
  model: Model; query: CubeQuery; selected?: string; onSelect: (cube: string) => void; onPick: (m: Member) => void; onAbout: (cube: string) => void
}) {
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const used = useMemo(() => new Set(membersOf(query)), [query])
  const joined = useMemo(() => reachable(model, query), [model, query])
  const term = search.trim().toLowerCase()
  const hit = (m: Member) => `${m.name} ${m.title}`.toLowerCase().includes(term)

  const section = (type: CubeInfo['type'], title: string) => {
    const cubes = model.cubes.filter(c => c.type === type && (!term || c.name.toLowerCase().includes(term) || c.members.some(hit)))
    if (!cubes.length) return null
    return (
      <section>
        <h2>{title} <span>{cubes.length}</span></h2>
        <ul>
          {cubes.map(c => {
            const nameHit = c.name.toLowerCase().includes(term)
            const members = term && !nameHit ? c.members.filter(hit) : c.members
            const expanded = open.has(c.name) || (term !== '' && !nameHit)
            const apart = joined !== null && !joined.has(c.name)
            return (
              <li key={c.name} className="cube" data-apart={apart || undefined}>
                <div className="cube-row"><button className="cube-name" aria-expanded={expanded} title={c.description}
                  onClick={() => {
                    onSelect(c.name)
                    setOpen(s => { const n = new Set(s); if (!n.delete(c.name)) n.add(c.name); return n })
                  }}>
                  <span>{c.name}</span>{apart && <small>not joined</small>}
                </button>
                <button className="about-open" aria-label={`About ${c.name}`} title={`About ${c.name}`} onClick={() => onAbout(c.name)}>
                  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M8 7.3v3.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /><circle cx="8" cy="5" r=".95" fill="currentColor" /></svg>
                </button></div>
                {expanded && <ul>{members.map(m => <TreeMember key={m.name} member={m} used={used.has(m.name)} onPick={() => onPick(m)} />)}</ul>}
              </li>
            )
          })}
        </ul>
      </section>
    )
  }
  const cubes = section('cube', 'Cubes')
  const views = section('view', 'Views')
  return (
    <aside className="tree" aria-label="Data model">
      <input type="search" placeholder="Search cubes and members" aria-label="Search cubes and members" value={search} onChange={e => setSearch(e.target.value)} />
      <div className="scroll" data-selected={selected}>
        {cubes}{views}
        {!term && !views && <p className="muted no-views">No views. Cube reports none for your account.</p>}
        {!cubes && !views && <p className="muted">Nothing matches “{search}”.</p>}
      </div>
    </aside>
  )
}

function Shelf({ id, label, hint, dragging, children }: { id: Shelf; label: string; hint: string; dragging: Member | null; children: ReactNode[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: `shelf:${id}`, data: { shelf: id } })
  const state = dragging && (accepts(id, dragging) ? (isOver ? 'over' : 'ready') : 'no')
  return (
    <div className="shelf" ref={setNodeRef} data-drop={state || undefined} role="group" aria-label={label}>
      <span className="shelf-label">{label}</span>
      <div className="chips">{children.length ? children : <span className="hint">{hint}</span>}</div>
    </div>
  )
}

function Chip({ name, member, shelf, onRemove, children }: { name: string; member?: Member; shelf: Shelf; onRemove: () => void; children?: ReactNode }) {
  const drag = useDraggable({ id: `chip:${shelf}:${name}`, data: { member, chip: name }, disabled: !member })
  const drop = useDroppable({ id: `onto:${shelf}:${name}`, data: { shelf, chip: name } })
  return (
    <span className={`chip ${member?.kind ?? 'unknown'}`} ref={drop.setNodeRef}>
      <span className="grip" ref={drag.setNodeRef} {...drag.listeners} title={member ? member.title : 'Not in the model you can see'}>
        {member && <Glyph member={member} />}{name}
      </span>
      {children}
      <button className="x" aria-label={`Remove ${name}`} onClick={onRemove}>×</button>
    </span>
  )
}

/** Values are typed as text and committed on Enter or blur, separated by commas. */
function ValuesInput({ filter, member, onChange }: { filter: CubeFilter; member?: Member; onChange: (values: string[]) => void }) {
  const joined = filter.values?.join(', ') ?? ''
  const [text, setText] = useState(joined)
  useEffect(() => setText(joined), [joined])
  if (member?.kind === 'time') {
    const set = (i: number, v: string) => { const n = [...filter.values ?? []]; n[i] = v; onChange(n.filter(Boolean)) }
    return <>{(filter.operator === 'inDateRange' ? [0, 1] : [0]).map(i =>
      <input key={i} type="date" aria-label={i ? 'End date' : 'Date'} value={filter.values?.[i] ?? ''} onChange={e => set(i, e.target.value)} />)}</>
  }
  const commit = () => onChange(text.split(',').map(s => s.trim()).filter(Boolean))
  return <input aria-label={`Value for ${filter.member}`} placeholder="value, value" value={text} size={Math.max(10, text.length)}
    onChange={e => setText(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') commit() }} />
}

function Shelves({ query, setQuery, index, dragging }: { query: CubeQuery; setQuery: SetQuery; index: Map<string, Member>; dragging: Member | null }) {
  const setTime = (dimension: string, patch: object) => setQuery(q => ({
    ...q, timeDimensions: q.timeDimensions?.map(t => (t.dimension === dimension ? { ...t, ...patch } : t)),
  }))
  const setFilter = (i: number, patch: CubeFilter | null) => setQuery(q => ({
    ...q, filters: patch ? q.filters?.map((f, j) => (j === i ? { ...f, ...patch } : f)) : q.filters?.filter((_, j) => j !== i),
  }))
  const chip = (name: string, shelf: Shelf, extra?: ReactNode) =>
    <Chip key={name} name={name} shelf={shelf} member={index.get(name)} onRemove={() => setQuery(q => remove(q, name))}>{extra}</Chip>

  return (
    <div className="shelves">
      <Shelf id="measures" label="Measure" hint="Drag measures here, or click them in the list" dragging={dragging}>
        {(query.measures ?? []).map(m => chip(m, 'measures'))}
      </Shelf>
      <Shelf id="group" label="Group by" hint="Drag dimensions here" dragging={dragging}>
        {[
          ...(query.timeDimensions ?? []).map(t => {
            const custom = index.get(t.dimension)?.granularities ?? []
            const range = typeof t.dateRange === 'string' ? t.dateRange : t.dateRange?.join(' to ') ?? ''
            return chip(t.dimension, 'group', <>
              <select aria-label={`Granularity of ${t.dimension}`} value={t.granularity ?? ''} onChange={e => setTime(t.dimension, { granularity: e.target.value || undefined })}>
                {[...new Set([...GRANULARITIES, ...custom])].map(g => <option key={g} value={g}>by {g}</option>)}
                <option value="">not grouped</option>
              </select>
              <select aria-label={`Date range of ${t.dimension}`} value={range} onChange={e => setTime(t.dimension, { dateRange: e.target.value || undefined })}>
                <option value="">all dates</option>
                {/* A range set elsewhere, such as by the assistant, stays selectable. */}
                {[...new Set([...(range ? [range] : []), ...DATE_RANGES.map(r => r.toLowerCase())])].map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </>)
          }),
          ...(query.dimensions ?? []).map(d => chip(d, 'group')),
        ]}
      </Shelf>
      <Shelf id="filters" label="Filter" hint="Drag any member here to filter by it" dragging={dragging}>
        {[
          ...(query.segments ?? []).map(s => chip(s, 'filters')),
          ...(query.filters ?? []).map((f, i) => {
            if (!f.member) return <span key={i} className="chip unknown">combined filter<button className="x" aria-label="Remove combined filter" onClick={() => setFilter(i, null)}>×</button></span>
            const member = index.get(f.member)
            return (
              <Chip key={`${f.member}:${i}`} name={f.member} shelf="filters" member={member} onRemove={() => setFilter(i, null)}>
                <select aria-label={`Condition for ${f.member}`} value={f.operator} onChange={e => setFilter(i, { operator: e.target.value })}>
                  {operatorsFor(member).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
                {needsValue(f.operator) && <ValuesInput filter={f} member={member} onChange={values => setFilter(i, { values })} />}
              </Chip>
            )
          }),
        ]}
      </Shelf>
    </div>
  )
}

export function formatValue(v: unknown, numeric: boolean, type: string): string {
  if (v === null || v === undefined) return '–'
  if (numeric && v !== '' && Number.isFinite(Number(v))) return Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 })
  if (type === 'time') return String(v).replace(/T00:00:00(\.0+)?$/, '').replace('T', ' ').replace(/\.0+$/, '')
  return String(v)
}

function Table({ result, query, onSort }: { result: QueryResult; query: CubeQuery; onSort: (member: string) => void }) {
  const [shown, setShown] = useState(200)
  const sort = query.order?.[0]
  // The table may be older than the query: its removed columns cannot be sorted.
  const picked = new Set(membersOf({ ...query, segments: [], filters: [] }))
  // Time columns are named `Cube.day.month`; Cube sorts by `Cube.day`.
  const sortKey = (name: string) => name.split('.').slice(0, 2).join('.')
  return (
    <div className="table-wrap" tabIndex={0} role="region" aria-label="Results">
      <table>
        <thead><tr>{result.columns.map(c => {
          const dir = sort?.[0] === sortKey(c.name) ? sort[1] : null
          return (
            <th key={c.name} className={c.numeric ? 'num' : ''} aria-sort={dir ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
              <button title={c.name} disabled={!picked.has(sortKey(c.name))} onClick={() => onSort(sortKey(c.name))}>{c.title}{dir && (dir === 'asc' ? ' ↑' : ' ↓')}</button>
            </th>
          )
        })}</tr></thead>
        <tbody>{result.rows.slice(0, shown).map((r, i) => (
          <tr key={i}>{result.columns.map(c => <td key={c.name} className={c.numeric ? 'num' : ''}>{formatValue(r[c.name], c.numeric, c.type)}</td>)}</tr>
        ))}</tbody>
      </table>
      {result.rows.length > shown && <button onClick={() => setShown(s => s + 500)}>Show more of {result.rows.length.toLocaleString()} rows</button>}
    </div>
  )
}

/** `key` is the request a result or an error belongs to. */
interface Run { state: 'idle' | 'running' | 'done' | 'error'; key?: string; result?: QueryResult; error?: string; ms?: number }

function QueryError({ title, error, model, query }: { title: string; error: string; model: Model; query: CubeQuery }) {
  return <Notice tone="error" title={title}>{joinAdvice(model, query, error) ?? error}</Notice>
}

function SqlView({ request, me, model }: { request: CubeQuery; me: Me; model: Model }) {
  const [state, setState] = useState<{ key?: string; sql?: string; params?: unknown[]; error?: string }>({})
  const key = JSON.stringify(request)
  useEffect(() => {
    if (!me.canViewSource) return
    const abort = new AbortController()
    api.sql(JSON.parse(key), abort.signal).then(r => setState({ key, ...r }), err => { if (!abort.signal.aborted) setState({ key, error: err.message }) })
    return () => abort.abort()
  }, [key, me.canViewSource])
  if (!me.canViewSource) return <Notice title="Your groups do not include access to generated SQL" />
  if (state.error && state.key === key) return <QueryError title="Cube could not generate SQL" error={state.error} model={model} query={request} />
  if (!state.sql || state.key !== key) return <p className="muted">Generating SQL…</p>
  return <><Code text={state.sql} />{Boolean(state.params?.length) && <p className="muted">Values: {state.params!.map(p => JSON.stringify(p)).join(', ')}. Any you did not enter come from row-level rules.</p>}</>
}

export function Explore({ model, me, query, setQuery, selected, setSelected, runToken }: {
  model: Model; me: Me; query: CubeQuery; setQuery: SetQuery
  selected?: string; setSelected: (cube: string) => void; runToken: number
}) {
  const index = useMemo(() => memberIndex(model), [model])
  const [dragging, setDragging] = useState<Member | null>(null)
  const { divider, style } = useDivider('list', 'left', 288, 'Width of the cube list')
  const [about, setAbout] = useState<string>()
  const aboutCube = model.cubes.find(c => c.name === about)
  const [chart, setChart] = useState<ChartOptions>({})
  const [tab, setTab] = useState<Tab>('table')
  const [run, setRun] = useState<Run>({ state: 'idle' })
  const abort = useRef<AbortController>(null)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  const request = useMemo(() => toRequest(query, model), [query, model])
  const runnable = isRunnable(query)

  const execute = async (q: CubeQuery) => {
    if (!isRunnable(q)) return
    abort.current?.abort()
    const mine = abort.current = new AbortController()
    const body = toRequest(q, model)
    const started = performance.now()
    setRun(r => ({ ...r, state: 'running', error: undefined }))
    try {
      const result = await api.query(body, mine.signal)
      if (!mine.signal.aborted) setRun({ state: 'done', key: JSON.stringify(body), result, ms: performance.now() - started })
    } catch (err) {
      if (!mine.signal.aborted) setRun({ state: 'error', key: JSON.stringify(body), error: (err as Error).message })
    }
  }
  const latest = useRef(() => {})
  latest.current = () => void execute(query)
  // Run a query that came with the address, or from the map or the assistant.
  useEffect(() => { latest.current() }, [runToken])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && location.pathname === '/') latest.current() }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [])

  const cancel = () => { abort.current?.abort(); setRun(r => (r.result ? { ...r, state: 'done' } : { state: 'idle' })) }

  const drop = (e: DragEndEvent) => {
    setDragging(null)
    const from = e.active.data.current as { member: Member; chip?: string }
    const to = e.over?.data.current as { shelf: Shelf; chip?: string } | undefined
    if (!to) return
    setQuery(q => {
      const next = add(q, to.shelf, from.member)
      if (!to.chip) return next
      return { ...next, measures: moveBefore(next.measures, from.member.name, to.chip), dimensions: moveBefore(next.dimensions, from.member.name, to.chip) }
    })
  }
  const pick = (m: Member) => setQuery(q => (membersOf({ ...q, filters: [] }).includes(m.name) ? remove(q, m.name) : add(q, homeShelf(m), m)))
  const sort = (member: string) => {
    const next: CubeQuery = { ...query, order: [[member, query.order?.[0]?.[0] === member && query.order[0][1] === 'desc' ? 'asc' : 'desc']] }
    setQuery(next)
    void execute(next)
  }

  const stale = run.key !== undefined && run.key !== JSON.stringify(request)
  const TABS: [Tab, string][] = [['table', 'Table'], ['chart', 'Chart'], ['sql', 'SQL'], ['json', 'Query'], ['source', 'Source']]
  const needsRun = tab === 'table' || tab === 'chart'

  return (
    // The pointer decides the target, and a chip wins over the shelf around it.
    <DndContext sensors={sensors}
      collisionDetection={args => pointerWithin(args).sort((a, b) => Number(String(b.id).startsWith('onto:')) - Number(String(a.id).startsWith('onto:')))}
      onDragStart={e => setDragging(e.active.data.current!.member)} onDragCancel={() => setDragging(null)} onDragEnd={drop}>
      <div className="explore" style={style}>
        <Tree model={model} query={query} selected={selected} onSelect={setSelected} onPick={pick} onAbout={setAbout} />
        {divider}
        <main>
          <Shelves query={query} setQuery={setQuery} index={index} dragging={dragging} />
          <div className="bar">
            {run.state === 'running'
              ? <button onClick={cancel}>Stop</button>
              : <button className="primary" disabled={!runnable} onClick={() => void execute(query)} title="Ctrl or ⌘ + Enter">Run query</button>}
            <label>Up to <select value={query.limit ?? 1000} onChange={e => setQuery(q => ({ ...q, limit: Number(e.target.value) }))}>
              {[...new Set([query.limit ?? 1000, 100, 1000, 5000, 10000])].sort((a, b) => a - b).map(n => <option key={n} value={n}>{n.toLocaleString()}</option>)}
            </select> rows</label>
            {membersOf(query).length > 0 && <button className="quiet" onClick={() => { cancel(); setQuery({}); setRun({ state: 'idle' }) }}>Clear</button>}
            {hiddenSorts(request).map(([m, dir]) => (
              <span key={m} className="chip unknown">sorted by {m}, {dir === 'asc' ? 'lowest' : 'highest'} first
                <button className="x" aria-label={`Remove sort by ${m}`} onClick={() => setQuery(q => ({ ...q, order: q.order?.filter(([o]) => o !== m) }))}>×</button>
              </span>
            ))}
            <span className="status" role="status">
              {run.state === 'running' ? 'Running…' : stale ? 'Changed since the last run' : run.state === 'done' && run.result && (
                `${run.result.rows.length.toLocaleString()} ${run.result.rows.length === 1 ? 'row' : 'rows'}${run.result.truncated ? ' (limit reached)' : ''} in ${run.ms! < 1000 ? `${Math.round(run.ms!)} ms` : `${(run.ms! / 1000).toFixed(1)} s`}`)}
            </span>
          </div>
          <div className="tabs" role="tablist">
            {TABS.map(([id, name]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{name}</button>)}
          </div>
          <div className="result" role="tabpanel" data-stale={(needsRun && stale) || undefined}>
            {tab === 'source' ? <Source model={model} me={me} cube={selected} />
              : tab === 'json' ? <Code text={JSON.stringify(request, null, 2)} />
              : tab === 'sql' ? (runnable ? <SqlView request={request} me={me} model={model} /> : <p className="muted">Add a measure or dimension to see its SQL.</p>)
              : run.state === 'error' ? <QueryError title="The query failed" error={run.error!} model={model} query={JSON.parse(run.key!)} />
              : !run.result ? <p className="muted">{run.state === 'running' ? 'Waiting for Cube…' : 'Pick a measure and something to group it by, then run the query.'}</p>
              : !run.result.rows.length ? <Notice title="No rows">Nothing matches these filters within the rows you can see.</Notice>
              : tab === 'chart' ? <Chart result={run.result} index={index} options={chart} setOptions={setChart} />
              : <Table key={run.key} result={run.result} query={query} onSort={sort} />}
          </div>
        </main>
      </div>
      <DragOverlay dropAnimation={null}>{dragging && <span className={`chip ${dragging.kind} lifted`}><Glyph member={dragging} />{dragging.name}</span>}</DragOverlay>
      {aboutCube && <Details model={model} cube={aboutCube} onOpen={setAbout} onClose={() => setAbout(undefined)} />}
    </DndContext>
  )
}
