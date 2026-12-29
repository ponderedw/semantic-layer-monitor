import dagre from '@dagrejs/dagre'
import {
  Background, Controls, Handle, Position, ReactFlow, ReactFlowProvider, useNodesInitialized, useNodesState, useReactFlow, type Edge, type Node, type NodeProps,
} from '@xyflow/react'
import { memo, useEffect, useMemo, useState } from 'react'
import type { CubeInfo, Link, Me, Model } from '../../shared/types.ts'
import { Glyph } from './bits.tsx'
import { useDivider } from './Divider.tsx'
import { Source } from './Source.tsx'

const WIDTH = 290, HEAD = 40, ROW = 26, FOOT = 26
interface Column { name: string; primary: boolean }
type CubeNode = Node<{ cube: CubeInfo; columns: Column[]; dim: boolean; active: boolean }, 'cube'>

const CubeCard = memo(({ data }: NodeProps<CubeNode>) => {
  const { cube, columns, dim, active } = data
  const ends = (id: string) => (['source', 'target'] as const).flatMap(type => [Position.Left, Position.Right].map(p =>
    <Handle key={type + p} type={type} position={p} id={`${id}:${p}`} isConnectable={false} />))
  return (
    <div className={`card ${cube.type}`} data-dim={dim || undefined} data-active={active || undefined}>
      <div className="card-head" title={cube.name}>{cube.name}{ends('')}</div>
      {columns.map(c => <div className="card-row" key={c.name} title={c.name}><span>{c.name}</span>{c.primary && <small>key</small>}{ends(c.name)}</div>)}
      <div className="card-foot">{cube.members.length} {cube.members.length === 1 ? 'member' : 'members'}</div>
    </div>
  )
})
const nodeTypes = { cube: CubeCard }

/** Only key columns are drawn: the primary key, then every column a join uses. */
function columnsOf(cube: CubeInfo, links: Link[]): Column[] {
  const primary = cube.members.filter(m => m.primaryKey).map(m => m.short)
  const used = links.flatMap(l => l.columns.flatMap(c => [...(l.from === cube.name ? [c.from] : []), ...(l.to === cube.name ? [c.to] : [])]))
  return [...new Set([...primary, ...used])].map(name => ({ name, primary: primary.includes(name) }))
}

function layout(cubes: CubeInfo[], links: Link[]): CubeNode[] {
  const g = new dagre.graphlib.Graph().setGraph({ rankdir: 'LR', ranksep: 130, nodesep: 36 }).setDefaultEdgeLabel(() => ({}))
  const linked = new Set(links.flatMap(l => [l.from, l.to]))
  const columns = new Map(cubes.map(c => [c.name, columnsOf(c, links)]))
  const height = (c: CubeInfo) => HEAD + ROW * columns.get(c.name)!.length + FOOT
  for (const c of cubes) if (linked.has(c.name)) g.setNode(c.name, { width: WIDTH, height: height(c) })
  for (const l of links) g.setEdge(l.from, l.to)
  dagre.layout(g)
  let bottom = 0
  const at = new Map<string, { x: number; y: number }>()
  for (const c of cubes) {
    if (!linked.has(c.name)) continue
    const n = g.node(c.name)!
    at.set(c.name, { x: n.x! - WIDTH / 2, y: n.y! - n.height / 2 })
    bottom = Math.max(bottom, n.y! + n.height / 2)
  }
  // Cubes without a join sit in rows underneath, not in one tall column.
  const alone = cubes.filter(c => !linked.has(c.name))
  const perRow = Math.max(4, Math.ceil(Math.sqrt(alone.length)))
  alone.forEach((c, i) => at.set(c.name, { x: (i % perRow) * (WIDTH + 30), y: bottom + (linked.size ? 70 : 0) + Math.floor(i / perRow) * 120 }))
  return cubes.map(cube => ({ id: cube.name, type: 'cube', position: at.get(cube.name)!, data: { cube, columns: columns.get(cube.name)!, dim: false, active: false } }))
}

/** Crow's foot for "many", a bar for "one", as in any ER diagram. */
const Markers = () => (
  <svg className="markers" aria-hidden="true"><defs>
    {['', '-active'].map(s => [
      <marker key={`many${s}`} id={`many${s}`} viewBox="0 0 14 14" refX="14" refY="7" markerWidth="14" markerHeight="14" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
        <path d="M2 7 14 1M2 7h12M2 7l12 6" /></marker>,
      <marker key={`one${s}`} id={`one${s}`} viewBox="0 0 14 14" refX="14" refY="7" markerWidth="14" markerHeight="14" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
        <path d="M0 7h14M7 1.500v11" /></marker>,
    ])}
  </defs></svg>
)

const WORDS = { many_to_one: 'many to one', one_to_many: 'one to many', one_to_one: 'one to one' }

function Canvas({ model, me, selected, setSelected, onExplore }: { model: Model; me: Me; selected?: string; setSelected: (c?: string) => void; onExplore: () => void }) {
  const hasViews = model.cubes.some(c => c.type === 'view')
  const [views, setViews] = useState(false)
  const [source, setSource] = useState(false)
  const flow = useReactFlow()
  const cubes = useMemo(() => model.cubes.filter(c => views || c.type === 'cube'), [model, views])
  const links = useMemo(() => { const shown = new Set(cubes.map(c => c.name)); return model.links.filter(l => shown.has(l.from) && shown.has(l.to)) }, [model, cubes])
  const [nodes, setNodes, onNodesChange] = useNodesState<CubeNode>([])
  useEffect(() => setNodes(layout(cubes, links)), [cubes, links, setNodes])
  // Fitting needs measured cards, so wait for them on load and whenever the set of cards changes.
  const measured = useNodesInitialized()
  const count = nodes.length
  useEffect(() => { if (measured && count) void flow.fitView({ padding: '40px', maxZoom: 1.1 }) }, [measured, count, flow])

  const current = cubes.find(c => c.name === selected)
  const near = useMemo(() => current && new Set([current.name, ...links.flatMap(l => (l.from === current.name ? [l.to] : l.to === current.name ? [l.from] : []))]), [current, links])
  const drawn = useMemo(() => nodes.map(n => ({ ...n, data: { ...n.data, dim: Boolean(near && !near.has(n.id)), active: n.id === current?.name } })), [nodes, near, current])

  const edges = useMemo((): Edge[] => {
    const x = Object.fromEntries(nodes.map(n => [n.id, n.position.x]))
    return links.flatMap(l => {
      const self = l.from === l.to
      const rightward = (x[l.to] ?? 0) > (x[l.from] ?? 0)
      const [out, into] = self ? [Position.Right, Position.Right] : rightward ? [Position.Right, Position.Left] : [Position.Left, Position.Right]
      const active = Boolean(current && (l.from === current.name || l.to === current.name))
      const mark = (many: boolean) => `${many ? 'many' : 'one'}${active ? '-active' : ''}`
      const pairs = l.columns.length ? l.columns : [{ from: '', to: '' }]
      return pairs.map((c, i): Edge => ({
        id: `${l.id}:${i}`, source: l.from, target: l.to, sourceHandle: `${c.from}:${out}`, targetHandle: `${c.to}:${into}`,
        className: `${l.kind}${active ? ' active' : ''}${current && !active ? ' dim' : ''}`,
        ...(l.relationship ? { markerStart: mark(l.relationship === 'many_to_one'), markerEnd: mark(l.relationship === 'one_to_many') } : {}),
        focusable: false,
      }))
    })
  }, [links, nodes, current])

  const joins = links.filter(l => l.kind === 'join')
  const listed = current ? links.filter(l => l.from === current.name || l.to === current.name) : joins
  const { divider, style } = useDivider('keys', 'right', 340, 'Width of the key panel')
  return (
    <div className="map" style={style}>
      <div className="canvas">
        <Markers />
        <ReactFlow nodes={drawn} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange}
          onNodeClick={(_, n) => setSelected(n.id)} onPaneClick={() => setSelected(undefined)}
          nodesConnectable={false} deleteKeyCode={null} minZoom={0.1}>
          <Background color="var(--line-strong)" gap={22} size={1} />
          <Controls showInteractive={false} />
        </ReactFlow>
        <div className="map-tools">
          {hasViews && <label><input type="checkbox" checked={views} onChange={e => setViews(e.target.checked)} /> Show views</label>}
        </div>
      </div>
      {divider}
      <aside className="panel" aria-label="Keys">
        {current ? <>
          <h2>{current.name}</h2>
          {current.description && <p>{current.description}</p>}
          <div className="row">
            <button onClick={onExplore}>Explore</button>
            {me.canViewSource && <button aria-pressed={source} onClick={() => setSource(!source)}>{source ? 'Hide source' : 'Show source'}</button>}
            <button className="quiet" onClick={() => setSelected(undefined)}>All keys</button>
          </div>
        </> : <><h2>Keys</h2><p>{joins.length ? `${joins.length} ${joins.length === 1 ? 'join connects' : 'joins connect'} ${new Set(joins.flatMap(l => [l.from, l.to])).size} of ${cubes.filter(c => c.type === 'cube').length} cubes. Pick one to follow its links.` : 'This model declares no joins. Add them under “joins” in a cube to connect it here.'}</p></>}
        {current && source ? <Source model={model} me={me} cube={current.name} /> : <>
          {listed.length > 0 && <ul className="keys">{listed.map(l => (
            <li key={l.id}>
              {l.kind === 'view' ? <span>{l.from} exposes members of {l.to}</span>
                : l.columns.length ? l.columns.map(c => <span key={c.from + c.to}><b>{l.from}</b>.{c.from} = <b>{l.to}</b>.{c.to}</span>)
                : <span><b>{l.from}</b> to <b>{l.to}</b>{l.sql ? <code>{l.sql}</code> : ', on a custom condition'}</span>}
              {l.relationship && <small>{WORDS[l.relationship]}</small>}
            </li>
          ))}</ul>}
          {current && !listed.length && <p className="muted">Nothing joins to this {current.type}.</p>}
          {current && <><h3>Members</h3><ul className="members">{current.members.map(m => <li key={m.name} title={m.description}><Glyph member={m} />{m.short}</li>)}</ul></>}
        </>}
      </aside>
    </div>
  )
}

export const KeyMap = (props: Parameters<typeof Canvas>[0]) => <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>
