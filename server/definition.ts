import { stringify } from 'yaml'
import { formatOf, RELATIONSHIPS, unquote, visible } from './model.ts'

const snake = (s?: string) => s?.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`)
/** YAML models write references as {CUBE}, where Cube reports ${CUBE}. */
const sqlOf = (sql?: string) => unquote(sql)?.replaceAll('${', '{')
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
/** Cube makes a title from the name when the model has none; only a different one was written by hand. */
const titleOf = (title: string | undefined, name: string) => (title && plain(title) !== plain(name) ? title : undefined)
const some = <T,>(list?: T[]) => (list?.length ? list : undefined)
const shown = (list?: any[]) => (list ?? []).filter(visible)

function viewSources(view: any) {
  const byCube = new Map<string, unknown[]>()
  for (const m of [...shown(view.measures), ...shown(view.dimensions), ...shown(view.segments)]) {
    const [cube, source] = String(m.aliasMember ?? '').split('.')
    if (!cube || !source) continue
    const short = m.name.slice(view.name.length + 1)
    byCube.set(cube, [...(byCube.get(cube) ?? []), short === source ? source : { name: source, alias: short }])
  }
  return some([...byCube].map(([cube, includes]) => ({ join_path: cube, includes })))
}

/**
 * Writes a cube or view back as YAML from Cube's extended metadata, for when its file
 * is out of reach. `names` are the cubes this person can see; joins to others stay out.
 */
export function rebuildDefinition(c: any, names: Set<string>): string {
  const short = (m: any) => m.name.slice(c.name.length + 1)
  const common = (m: any) => ({
    title: titleOf(m.shortTitle, short(m)), description: m.description?.trim(), format: formatOf(m.format), currency: m.currency, meta: m.meta,
  })
  const head = { name: c.name, title: titleOf(c.title, c.name), description: c.description?.trim(), meta: c.meta }
  const missing = ['comments', 'access policies', 'hidden members']

  if (c.type === 'view') {
    missing.push('full join paths')
    return write(missing, { views: [{ ...head, cubes: viewSources(c) }] })
  }
  if (!c.sql) missing.push(c.extends ? 'inherited SQL' : 'sql_table')
  return write(missing, { cubes: [{
    ...head,
    extends: sqlOf(c.extends),
    sql: sqlOf(c.sql),
    joins: some((c.joins ?? []).filter((j: any) => names.has(j.name)).map((j: any) => ({
      name: j.name, relationship: RELATIONSHIPS[j.relationship] ?? j.relationship, sql: sqlOf(j.sql),
    }))),
    dimensions: some(shown(c.dimensions).map(d => ({
      name: short(d), sql: sqlOf(d.sql), type: d.type, primary_key: d.primaryKey || undefined, ...common(d),
      case: d.case && {
        when: d.case.when.map((w: any) => ({ sql: sqlOf(w.sql), label: sqlOf(w.label) })),
        else: d.case.else && { label: d.case.else.label },
      },
      granularities: some(d.granularities?.map((g: any) => ({ name: g.name, interval: g.interval, offset: g.offset, origin: g.origin }))),
    }))),
    measures: some(shown(c.measures).map(m => ({
      name: short(m), sql: sqlOf(m.sql), type: snake(m.aggType) ?? m.type, ...common(m),
      filters: some(m.filters?.map((f: any) => ({ sql: sqlOf(f.sql) }))),
      drill_members: some(m.drillMembers?.map((d: string) => (d.startsWith(`${c.name}.`) ? d.slice(c.name.length + 1) : d))),
    }))),
    segments: some(shown(c.segments).map(s => ({ name: short(s), sql: sqlOf(s.sql), title: titleOf(s.shortTitle, short(s)), description: s.description?.trim() }))),
    pre_aggregations: some(c.preAggregations?.map((p: any) => ({
      name: p.name, type: snake(p.type), granularity: p.granularity,
      measures: sqlOf(p.measureReferences), dimensions: sqlOf(p.dimensionReferences), time_dimension: sqlOf(p.timeDimensionReference),
    }))),
  }] })
}

// The heading stays with the text when someone copies it out.
const write = (missing: string[], doc: unknown) =>
  `# Rebuilt from Cube's API, not the original file.\n# Not included: ${missing.join(', ')}.\n${stringify(JSON.parse(JSON.stringify(doc)), { lineWidth: 0 })}`
