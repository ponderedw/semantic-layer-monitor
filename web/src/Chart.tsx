import { useMemo, type ReactNode } from 'react'
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, LabelList, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import type { Member, QueryResult } from '../../shared/types.ts'
import { Notice } from './bits.tsx'
import { buildPanels, shapeOf, type ChartOptions, type ChartType, type Layout, type Order, type Panel } from './plot.ts'

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const short = (v: unknown) => compact.format(Number(v))
const full = (v: unknown) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 })
const percent = (v: unknown) => `${Math.round(Number(v) * 1000) / 10}%`
const clip = (s: unknown) => (String(s).length > 24 ? `${String(s).slice(0, 23)}…` : String(s))

const TYPES: [ChartType, string][] = [['line', 'Line'], ['area', 'Area'], ['columns', 'Columns'], ['bars', 'Bars'], ['pie', 'Pie']]
const LAYOUTS: [Layout, string][] = [['grouped', 'Side by side'], ['stacked', 'Stacked'], ['share', 'Stacked to 100%']]
const ORDERS: [Order, string][] = [['table', 'As in the table'], ['largest', 'Largest first'], ['smallest', 'Smallest first'], ['name', 'By name']]

function Pick<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string, boolean?][]; onChange: (v: T) => void }) {
  return <label>{label} <select value={value} onChange={e => onChange(e.target.value as T)}>
    {options.map(([v, name, off]) => <option key={v} value={v} disabled={off}>{name}</option>)}
  </select></label>
}
const Check = ({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) =>
  <label><input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />{label}</label>

function Toolbar({ result, options: o, setOptions }: { result: QueryResult; options: ChartOptions; setOptions: (o: ChartOptions) => void }) {
  const { measures, shown, keys, x, split, type, together } = shapeOf(result, o)
  const set = (patch: ChartOptions) => setOptions({ ...o, ...patch })
  const category = x!.type !== 'time' && type !== 'pie'
  return (
    <div className="chart-tools" role="group" aria-label="Chart options">
      <Pick label="Type" value={type} onChange={v => set({ type: v })}
        options={TYPES.map(([v, name]) => (v === 'pie' && split.length ? [v, 'Pie (one grouping)', true] : [v, name]))} />
      {keys.length > 1 && <Pick label="Along the axis" value={x!.name} onChange={v => set({ x: v })} options={keys.map(k => [k.name, k.title])} />}
      {split.length > 0 && type !== 'line' && <Pick label="Groups" value={o.layout ?? 'grouped'} onChange={v => set({ layout: v })}
        options={type === 'area' ? [['grouped', 'Overlaid'], LAYOUTS[1]!, LAYOUTS[2]!] : LAYOUTS} />}
      {category && <Pick label="Order" value={o.order ?? 'table'} onChange={v => set({ order: v })} options={ORDERS} />}
      {(category || type === 'bars') && <Pick label="Show" value={String(o.top ?? 40)} onChange={v => set({ top: Number(v) })}
        options={[10, 20, 40].map(n => [String(n), `up to ${n}`])} />}
      {(type === 'bars' || type === 'columns') && (!split.length || (o.layout ?? 'grouped') === 'grouped') &&
        <Check label="Values" checked={Boolean(o.labels)} onChange={v => set({ labels: v })} />}
      {type === 'line' && <Check label="Fit axis to data" checked={Boolean(o.fit)} onChange={v => set({ fit: v })} />}
      {measures.length > 1 && !split.length && type !== 'pie' && shown.length > 1 &&
        <Check label="One chart" checked={together} onChange={v => set({ together: v })} />}
      {Object.values(o).some(v => v !== undefined) && <button className="quiet" onClick={() => setOptions({})}>Reset</button>}
      {measures.length > 1 && <fieldset>
        <legend>Measures</legend>
        {measures.map(m => <label key={m.name}><input type="checkbox" checked={shown.includes(m)} disabled={shown.length === 1 && shown[0] === m}
          onChange={e => set({ hidden: measures.filter(n => (n === m ? !e.target.checked : !shown.includes(n))).map(n => n.name) })} />{m.title}</label>)}
      </fieldset>}
    </div>
  )
}

function Plot({ panel, options }: { panel: Panel; options: ChartOptions }) {
  const { type, layout, series, data } = panel
  const upright = type !== 'bars'
  const stacked = layout !== 'grouped'
  const tooltip = (cursor?: object) => <Tooltip cursor={cursor} formatter={v => full(v)} isAnimationActive={false} />
  const legend = series.length > 1 && <Legend verticalAlign="top" align="left" iconSize={10} wrapperStyle={{ paddingBottom: 14 }} itemSorter={null} formatter={t => <span className="legend">{t}</span>} />

  if (type === 'pie') {
    const total = data.reduce((sum, d) => sum + Number(d.s0), 0)
    return <div className="pie">
      <ResponsiveContainer width={260} height={260}>
        <PieChart>
          {tooltip()}
          <Pie data={data} dataKey="s0" nameKey="at" outerRadius="96%" startAngle={90} endAngle={-270} stroke="var(--paper)" strokeWidth={2} isAnimationActive={false} />
        </PieChart>
      </ResponsiveContainer>
      <ul>{data.map(d => <li key={d.at}><i style={{ background: String(d.fill) }} /><span>{d.at}</span><b>{percent(Number(d.s0) / total)}</b></li>)}</ul>
    </div>
  }

  const tick = layout === 'share' ? percent : short
  const slanted = type === 'columns' && data.reduce((n, d) => n + clip(d.at).length * 7 + 12, 0) > 780
  const longest = Math.max(0, ...data.map(d => clip(d.at).length))
  const grid = <CartesianGrid vertical={!upright} horizontal={upright} stroke="var(--line)" />
  const axes = upright ? <>
    <XAxis dataKey="at" tickLine={false} axisLine={{ stroke: 'var(--line-strong)' }} tickFormatter={clip}
      {...(slanted ? { angle: -40, textAnchor: 'end' as const, height: 24 + longest * 5, minTickGap: 0 } : { minTickGap: 24 })} />
    <YAxis tickLine={false} axisLine={false} tickFormatter={tick} width={52} domain={type === 'line' && options.fit ? ['auto', 'auto'] : undefined} />
  </> : <>
    <XAxis type="number" tickLine={false} axisLine={false} tickFormatter={tick} />
    <YAxis type="category" dataKey="at" tickLine={false} axisLine={{ stroke: 'var(--line-strong)' }} width={24 + 7 * longest} interval={0} tickFormatter={clip} />
  </>
  // Room for the first slanted label, which runs out to the left.
  const margin = { top: options.labels ? 20 : 8, right: options.labels ? 48 : 24, bottom: 4, left: slanted ? Math.max(0, longest * 5 - 52) : 0 }
  const line = { stroke: 'var(--line-strong)' }
  const frame = (height: number, chart: ReactNode) => <ResponsiveContainer width="100%" height={height}>{chart}</ResponsiveContainer>
  const height = 300 + (slanted ? longest * 5 : 0)
  const dot = data.length < 2 ? { r: 4 } : false
  const activeDot = { r: 5, stroke: '#fff', strokeWidth: 2 }

  if (type === 'line') return frame(height, <LineChart data={data} margin={margin}>{grid}{axes}{tooltip(line)}{legend}
    {series.map(s => <Line key={s.key} name={s.name} dataKey={s.key} stroke={s.color} strokeWidth={2} dot={dot} activeDot={activeDot} isAnimationActive={false} />)}
  </LineChart>)

  if (type === 'area') return frame(height, <AreaChart data={data} margin={margin} stackOffset={layout === 'share' ? 'expand' : 'none'}>{grid}{axes}{tooltip(line)}{legend}
    {series.map(s => <Area key={s.key} name={s.name} dataKey={s.key} stackId={stacked ? 'all' : undefined} fill={s.color} fillOpacity={stacked ? 0.75 : 0.1}
      stroke={s.color} strokeWidth={stacked ? 1 : 2} dot={dot} activeDot={activeDot} isAnimationActive={false} />)}
  </AreaChart>)

  const perBand = stacked ? 1 : series.length
  const thickness = Math.max(140, 50 + data.length * Math.max(30, perBand * 14))
  return frame(upright ? height : thickness, <BarChart data={data} layout={upright ? 'horizontal' : 'vertical'} barGap={2} margin={margin}
    stackOffset={layout === 'share' ? 'expand' : 'sign'}>{grid}{axes}{tooltip({ fill: 'var(--panel)' })}{legend}
    {series.map(s => <Bar key={s.key} name={s.name} dataKey={s.key} stackId={stacked ? 'all' : undefined} fill={s.color} maxBarSize={24}
      stroke={stacked ? 'var(--paper)' : undefined} strokeWidth={stacked ? 1 : 0} radius={stacked ? 0 : upright ? [4, 4, 0, 0] : [0, 4, 4, 0]} isAnimationActive={false}>
      {options.labels && !stacked && <LabelList dataKey={s.key} position={upright ? 'top' : 'right'} formatter={v => (v === null || v === undefined ? '' : short(v))} className="value-label" />}
    </Bar>)}
  </BarChart>)
}

/** One panel per measure unless asked otherwise: measures rarely share a scale, and two axes mislead. */
export function Chart({ result, index, options, setOptions }: {
  result: QueryResult; index: Map<string, Member>; options: ChartOptions; setOptions: (o: ChartOptions) => void
}) {
  const { measures, x } = useMemo(() => shapeOf(result, options), [result, options])
  const panels = useMemo(() => buildPanels(result, options, index), [result, options, index])
  if (!measures.length) return <Notice title="Nothing to plot">Add a measure to draw a chart.</Notice>
  if (!x) return <div className="figures">{measures.map(m => <div key={m.name}><strong>{full(result.rows[0]![m.name])}</strong><span>{m.title}</span></div>)}</div>
  return <>
    <Toolbar result={result} options={options} setOptions={setOptions} />
    <div className="charts">{panels.map(p => (
      <figure key={p.id}>
        <figcaption>{p.title}</figcaption>
        <Plot panel={p} options={options} />
        {p.notes.length > 0 && <p className="muted">{p.notes.join(' ')} The table has everything.</p>}
      </figure>
    ))}</div>
  </>
}
