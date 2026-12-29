import type { Member, QueryResult } from '../../shared/types.ts'

export type ChartType = 'line' | 'area' | 'columns' | 'bars' | 'pie'
export type Layout = 'grouped' | 'stacked' | 'share'
export type Order = 'table' | 'largest' | 'smallest' | 'name'

/** What the person picked. Anything left out follows the data. */
export interface ChartOptions {
  type?: ChartType
  x?: string
  layout?: Layout
  order?: Order
  top?: number
  hidden?: string[]
  together?: boolean
  labels?: boolean
  fit?: boolean
}

export interface Series { key: string; name: string; color: string }
export interface Panel {
  id: string
  title: string
  type: ChartType
  layout: Layout
  series: Series[]
  data: ({ at: string } & Record<string, string | number | null>)[]
  notes: string[]
}

type Column = QueryResult['columns'][number]
export const MAX_SERIES = 8
const MAX_SLICES = 6
const OTHER = 'var(--series-other)'
const color = (i: number) => `var(--series-${i + 1})`

const text = (v: unknown, type: string) =>
  v === null || v === undefined || v === '' ? '(empty)' : type === 'time' ? String(v).slice(0, 10) : String(v)

/** Splits the columns into what is measured and what it is grouped by. */
export function shapeOf(result: QueryResult, o: ChartOptions) {
  const measures = result.columns.filter(c => c.numeric && c.type === 'number' && result.rows.some(r => r[c.name] !== null))
  const keys = result.columns.filter(c => !measures.includes(c))
  const x = keys.find(k => k.name === o.x) ?? keys.find(k => k.type === 'time') ?? keys[0]
  const split = keys.filter(k => k !== x)
  const hidden = measures.filter(m => o.hidden?.includes(m.name))
  // Hiding everything would leave an empty page, so then nothing is hidden.
  const shown = hidden.length === measures.length ? measures : measures.filter(m => !hidden.includes(m))
  const type: ChartType = o.type === 'pie' && split.length ? 'bars' : o.type ?? (x?.type === 'time' ? 'line' : 'bars')
  return { measures, shown, keys, x, split, type, together: Boolean(o.together) && !split.length && shown.length > 1 && type !== 'pie' }
}

/** Parts of a sum or a count add up to a whole. Averages, ratios and distinct counts do not. */
const addsUp = (m?: Member) => m?.aggType === 'sum' || m?.aggType === 'count'

export function buildPanels(result: QueryResult, o: ChartOptions, index: Map<string, Member>): Panel[] {
  const { measures, shown, x, split, type: wanted, together } = shapeOf(result, o)
  if (!x) return []
  const isTime = x.type === 'time'
  const splitTitle = split.map(k => k.title).join(' and ')

  const panel = (group: Column[]): Panel => {
    const notes: string[] = []
    const additive = group.every(m => addsUp(index.get(m.name)))
    const negative = result.rows.some(r => group.some(m => Number(r[m.name]) < 0))
    const names = group.map(m => m.title).join(', ')
    let type = wanted
    let layout: Layout = split.length && type !== 'line' && type !== 'pie' ? o.layout ?? 'grouped' : 'grouped'
    if (type === 'pie' || layout !== 'grouped') {
      const what = type === 'pie' ? 'a pie' : 'a stack'
      const why = !additive ? `${names} does not add up across groups, so it is not drawn as ${what}.`
        : negative && layout !== 'stacked' ? `${names} has negative values, so it is not drawn as shares.` : ''
      if (why) { notes.push(why); if (type === 'pie') type = 'bars'; layout = 'grouped' }
      else if (result.truncated && layout !== 'stacked') notes.push('The query reached its row limit, so shares are of the rows returned.')
    }

    // Series are ranked by size over the whole result, and keep that color.
    const nameOf = (r: QueryResult['rows'][number]) => split.map(k => text(r[k.name], k.type)).join(', ')
    const totals = new Map<string, number>()
    if (split.length) for (const r of result.rows) totals.set(nameOf(r), (totals.get(nameOf(r)) ?? 0) + Math.abs(Number(r[group[0]!.name] ?? 0)))
    const ranked = [...totals].sort((a, b) => b[1] - a[1]).map(([s]) => s)
    const kept = new Map(ranked.slice(0, MAX_SERIES).map((s, i) => [s, i]))
    const rest = ranked.length - kept.size
    const series: Series[] = !split.length
      // A measure keeps its color when another one is hidden.
      ? group.map((m, i) => ({ key: `s${i}`, name: m.title, color: color(together ? measures.indexOf(m) % MAX_SERIES : 0) }))
      : [...kept].map(([name, i]) => ({ key: `s${i}`, name, color: color(i) }))
    if (rest && additive) series.push({ key: 'other', name: `Other (${rest})`, color: OTHER })
    else if (rest) notes.push(`Showing the ${MAX_SERIES} largest of ${ranked.length} ${splitTitle} values.`)

    const points = new Map<string, Panel['data'][number]>()
    for (const r of result.rows) {
      const at = text(r[x.name], x.type)
      if (!points.has(at)) points.set(at, { at })
      const p = points.get(at)!
      group.forEach((m, i) => {
        const v = r[m.name]
        if (!split.length) { p[`s${i}`] = v === null ? null : Number(v); return }
        const at = kept.get(nameOf(r))
        if (at !== undefined) p[`s${at}`] = v === null ? null : Number(v)
        else if (additive) p.other = Number(p.other ?? 0) + Number(v ?? 0)
      })
    }

    let data = [...points.values()]
    const size = (p: Panel['data'][number]) => series.reduce((sum, s) => sum + Number(p[s.key] ?? 0), 0)
    if (type === 'pie') {
      data = data.filter(p => size(p) > 0).sort((a, b) => size(b) - size(a))
      const tail = data.slice(MAX_SLICES)
      data = data.slice(0, MAX_SLICES).map((p, i) => ({ ...p, fill: color(i) }))
      if (tail.length) data.push({ at: `Other (${tail.length})`, s0: tail.reduce((sum, p) => sum + size(p), 0), fill: OTHER })
    } else {
      if (isTime) data.sort((a, b) => a.at.localeCompare(b.at))
      else if (o.order === 'name') data.sort((a, b) => a.at.localeCompare(b.at, undefined, { numeric: true }))
      else if (o.order === 'largest') data.sort((a, b) => size(b) - size(a))
      else if (o.order === 'smallest') data.sort((a, b) => size(a) - size(b))
      const top = o.top ?? 40
      if (data.length > top && (!isTime || type === 'bars')) {
        notes.push(`Showing the ${isTime ? 'latest' : 'first'} ${top} of ${data.length} ${x.title} values.`)
        data = isTime ? data.slice(-top) : data.slice(0, top)
      }
    }
    return { id: group.map(m => m.name).join(), title: `${names} by ${x.title}${split.length ? ` and ${splitTitle}` : ''}`, type, layout, series, data, notes }
  }
  return together ? [panel(shown)] : shown.map(m => panel([m]))
}
