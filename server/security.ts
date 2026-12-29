import type { CubeAccess } from '../shared/types.ts'
import type { Claims } from './attributes.ts'
import type { CubeClient } from './cube.ts'
import { visible } from './model.ts'

/** The outermost WHERE of a query: Cube puts its row filters there, while a cube's own SQL sits in brackets. */
export function rowFilter(sql: string): string | null {
  let depth = 0
  let from = -1
  for (const m of sql.matchAll(/'(?:[^']|'')*'|"[^"]*"|`[^`]*`|[()]|\bWHERE\b|\b(?:GROUP BY|HAVING|ORDER BY|LIMIT)\b/gi)) {
    if (m[0] === '(') depth++
    else if (m[0] === ')') depth--
    else if (depth || /^['"`]/.test(m[0])) continue
    else if (/^where$/i.test(m[0])) from = m.index + m[0].length
    else if (from >= 0) return sql.slice(from, m.index).trim()
  }
  return from >= 0 ? sql.slice(from).trim() : null
}

/** Puts the values back into $1 or ? placeholders. For reading, never for running. */
export function withValues(clause: string, params: unknown[]): string {
  let next = 0
  return clause.replace(/\$(\d+)|\?/g, (all, n) => {
    const v = params[n ? Number(n) - 1 : next++]
    return v === undefined ? all : typeof v === 'number' ? String(v) : `'${String(v)}'`
  })
}

/** Asks Cube for the SQL of a small query on each cube, and reads which rows it would leave out for this person. */
export async function cubeAccess(cube: CubeClient, context: Claims, cubes: any[], showSql: boolean): Promise<CubeAccess[]> {
  return Promise.all(cubes.filter(visible).map(async (c): Promise<CubeAccess> => {
    const base = { name: c.name, type: c.type === 'view' ? 'view' as const : 'cube' as const }
    const dimension = (c.dimensions ?? []).find((d: any) => visible(d) && d.type !== 'time') ?? (c.dimensions ?? []).find(visible)
    const measure = (c.measures ?? []).find(visible)
    if (!dimension && !measure) return { ...base, rows: 'unknown', detail: 'It has no members you can query.' }
    try {
      const { sql, params } = await cube.sql(context, dimension ? { dimensions: [dimension.name], limit: 1 } : { measures: [measure.name], limit: 1 })
      const filter = rowFilter(sql)
      // How Cube says that no policy lets this person in.
      if (filter && /^\(*\s*1 = 0\s*\)*$/.test(filter)) return { ...base, rows: 'none' }
      return filter ? { ...base, rows: 'filtered', detail: showSql ? withValues(filter, params) : undefined } : { ...base, rows: 'all' }
    } catch (err) {
      return { ...base, rows: 'refused', detail: (err as Error).message }
    }
  }))
}
