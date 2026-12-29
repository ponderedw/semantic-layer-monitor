import type { CubeFilter, CubeQuery, Member, Model } from '../../shared/types.ts'

export type Shelf = 'measures' | 'group' | 'filters'

export const GRANULARITIES = ['day', 'week', 'month', 'quarter', 'year']
export const DATE_RANGES = ['Today', 'Yesterday', 'Last 7 days', 'Last 30 days', 'This month', 'Last month', 'This quarter', 'This year', 'Last year']

export const OPERATORS: Record<'text' | 'number' | 'time', [string, string][]> = {
  text: [['equals', 'is'], ['notEquals', 'is not'], ['contains', 'contains'], ['notContains', 'does not contain'], ['set', 'has a value'], ['notSet', 'is empty']],
  number: [['equals', '='], ['notEquals', '≠'], ['gt', '>'], ['gte', '≥'], ['lt', '<'], ['lte', '≤'], ['set', 'has a value'], ['notSet', 'is empty']],
  time: [['inDateRange', 'in range'], ['beforeDate', 'before'], ['afterDate', 'after'], ['set', 'has a value'], ['notSet', 'is empty']],
}
export const operatorsFor = (m?: Member) => OPERATORS[m?.kind === 'time' ? 'time' : m?.type === 'number' ? 'number' : 'text']
export const needsValue = (operator?: string) => operator !== 'set' && operator !== 'notSet'

export const memberIndex = (model: Model) => new Map(model.cubes.flatMap(c => c.members.map(m => [m.name, m] as const)))

/** Where a member goes when it is clicked rather than dragged. */
export const homeShelf = (m: Member): Shelf => (m.kind === 'measure' ? 'measures' : m.kind === 'segment' ? 'filters' : 'group')

export function accepts(shelf: Shelf, m: Member): boolean {
  if (shelf === 'measures') return m.kind === 'measure'
  if (shelf === 'group') return m.kind === 'dimension' || m.kind === 'time'
  return true
}

export function add(q: CubeQuery, shelf: Shelf, m: Member): CubeQuery {
  if (!accepts(shelf, m)) return q
  if (shelf === 'measures') return q.measures?.includes(m.name) ? q : { ...q, measures: [...q.measures ?? [], m.name] }
  if (shelf === 'filters') {
    if (m.kind === 'segment') return q.segments?.includes(m.name) ? q : { ...q, segments: [...q.segments ?? [], m.name] }
    return { ...q, filters: [...q.filters ?? [], { member: m.name, operator: operatorsFor(m)[0]![0], values: [] }] }
  }
  if (m.kind === 'time') {
    if (q.timeDimensions?.some(t => t.dimension === m.name)) return q
    return { ...q, timeDimensions: [...q.timeDimensions ?? [], { dimension: m.name, granularity: 'month' }] }
  }
  return q.dimensions?.includes(m.name) ? q : { ...q, dimensions: [...q.dimensions ?? [], m.name] }
}

/** Takes a member off the measure and grouping shelves. Filters are removed one by one. */
export function remove(q: CubeQuery, name: string): CubeQuery {
  return {
    ...q,
    measures: q.measures?.filter(x => x !== name),
    dimensions: q.dimensions?.filter(x => x !== name),
    segments: q.segments?.filter(x => x !== name),
    timeDimensions: q.timeDimensions?.filter(t => t.dimension !== name),
    order: q.order?.filter(([m]) => m !== name),
  }
}

export function moveBefore(list: string[] | undefined, name: string, before: string): string[] | undefined {
  if (!list?.includes(name) || !list.includes(before) || name === before) return list
  const forward = list.indexOf(name) < list.indexOf(before)
  const rest = list.filter(x => x !== name)
  rest.splice(rest.indexOf(before) + (forward ? 1 : 0), 0, name)
  return rest
}

const complete = (f: CubeFilter) => Boolean(f.and || f.or || !needsValue(f.operator) || f.values?.length)

/**
 * What is sent to Cube: empty parts and half-written filters are left out, and so is a sort
 * by a cube that nothing joins to the query, which Cube would refuse.
 */
export function toRequest(q: CubeQuery, model: Model): CubeQuery {
  const out: CubeQuery = { limit: q.limit ?? 1000 }
  if (q.measures?.length) out.measures = q.measures
  if (q.dimensions?.length) out.dimensions = q.dimensions
  if (q.segments?.length) out.segments = q.segments
  if (q.timeDimensions?.length) out.timeDimensions = q.timeDimensions
  const joined = reachable(model, q)
  const order = q.order?.filter(([m]) => joined?.has(m.split('.')[0]!))
  if (order?.length) out.order = order
  const filters = q.filters?.filter(complete).map(f => (f.member && !needsValue(f.operator) ? { member: f.member, operator: f.operator } : f))
  if (filters?.length) out.filters = filters
  return out
}

/** Sorts the table cannot show, because their member is not one of its columns. */
export const hiddenSorts = (q: CubeQuery) => (q.order ?? []).filter(([m]) => !membersOf({ ...q, segments: [], filters: [] }).includes(m))

export const isRunnable = (q: CubeQuery) =>
  Boolean(q.measures?.length || q.dimensions?.length || q.timeDimensions?.some(t => t.granularity))

export function membersOf(q: CubeQuery): string[] {
  const inFilter = (f: CubeFilter): string[] => [...(f.member ? [f.member] : []), ...(f.and ?? []).flatMap(inFilter), ...(f.or ?? []).flatMap(inFilter)]
  return [...q.measures ?? [], ...q.dimensions ?? [], ...q.segments ?? [], ...(q.timeDimensions ?? []).map(t => t.dimension), ...(q.filters ?? []).flatMap(inFilter)]
}

/** Cubes that can be combined with the current query, or null when nothing is picked yet. */
export function reachable(model: Model, q: CubeQuery): Set<string> | null {
  const start = new Set(membersOf(q).map(m => m.split('.')[0]!))
  if (!start.size) return null
  const seen = new Set(start)
  const queue = [...start]
  while (queue.length) {
    const at = queue.pop()!
    for (const l of model.links) {
      if (l.kind !== 'join') continue
      const next = l.from === at ? l.to : l.to === at ? l.from : null
      if (next && !seen.has(next)) { seen.add(next); queue.push(next) }
    }
  }
  return seen
}

/**
 * Joins have a direction, so two cubes can both be joined from a third and still not reach
 * each other. Finds the nearest cubes that reach everything in the query.
 */
export function bridges(model: Model, cubes: string[]): string[] {
  let best = Infinity
  let found: string[] = []
  for (const { name } of model.cubes) {
    const distance = new Map([[name, 0]])
    // A Map visits entries added while it is being walked.
    for (const [at, d] of distance) {
      for (const l of model.links) if (l.kind === 'join' && l.from === at && !distance.has(l.to)) distance.set(l.to, d + 1)
    }
    const total = cubes.reduce((sum, c) => sum + (distance.get(c) ?? Infinity), 0)
    if (total === Infinity || total > best) continue
    found = total < best ? [name] : [...found, name]
    best = total
  }
  return found
}

/** Says how to connect the cubes when Cube finds no join path between them. */
export function joinAdvice(model: Model, q: CubeQuery, error: string): string | null {
  if (!error.includes("Can't find join path")) return null
  const cubes = [...new Set([...membersOf(q), ...(q.order ?? []).map(([m]) => m)].map(m => m.split('.')[0]!))]
  if (cubes.length < 2) return null
  const names = new Intl.ListFormat('en').format(cubes)
  const via = bridges(model, cubes).filter(c => !cubes.includes(c))
  if (!via.length) return `No joins you can see connect ${names}. Query them separately, or add a join to the model.`
  const from = new Intl.ListFormat('en', { type: 'disjunction' }).format(via)
  return `${names} are not joined to each other, but ${from} joins to ${cubes.length === 2 ? 'both' : 'all of them'}. Add a measure from ${from} to connect them.`
}

export function parseQueryParam(raw: string | null): CubeQuery {
  try {
    const q = JSON.parse(raw ?? '{}')
    return q && typeof q === 'object' && !Array.isArray(q) ? q : {}
  } catch { return {} }
}
