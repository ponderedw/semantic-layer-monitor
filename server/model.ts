import type { CubeInfo, Link, Member, MemberKind, Model, Relationship } from '../shared/types.ts'

export const RELATIONSHIPS: Record<string, Relationship> = {
  belongsTo: 'many_to_one', many_to_one: 'many_to_one', manyToOne: 'many_to_one',
  hasMany: 'one_to_many', one_to_many: 'one_to_many', oneToMany: 'one_to_many',
  hasOne: 'one_to_one', one_to_one: 'one_to_one', oneToOne: 'one_to_one',
}

/** Cube returns SQL as the text of a template literal: `` `${CUBE}.x` ``. */
export const unquote = (sql?: string) => sql?.replace(/^`([\s\S]*)`$/, '$1')

// {CUBE}.col, ${CUBE.col}, ${Other}."col"
const REF = String.raw`\$?\{\s*(\w+)(?:\.(\w+))?\s*\}(?:\s*\.\s*["'\x60]?(\w+)["'\x60]?)?`
const EQUALITY = new RegExp(`${REF}\\s*=\\s*${REF}`, 'g')

/** Reads the key columns out of a join condition, whichever way round it is written. */
export function joinColumns(sql: string, from: string, to: string): Link['columns'] {
  const pairs: Link['columns'] = []
  for (const m of sql.matchAll(EQUALITY)) {
    const cubeOf = (name: string) => (name === 'CUBE' || name === from ? from : name)
    const [a, b] = [{ cube: cubeOf(m[1]!), col: m[2] ?? m[3] }, { cube: cubeOf(m[4]!), col: m[5] ?? m[6] }]
    if (!a.col || !b.col) continue
    if (a.cube === from && b.cube === to) pairs.push({ from: a.col, to: b.col })
    else if (a.cube === to && b.cube === from) pairs.push({ from: b.col, to: a.col })
  }
  return pairs
}

/** Named and custom formats arrive as objects. */
export const formatOf = (f: any): string | undefined => (typeof f === 'object' && f ? f.alias ?? f.value : f)

export const visible = (x: any) => x.isVisible !== false && x.public !== false

export function toModel(meta: any, canViewSource: boolean): Model {
  const cubes: CubeInfo[] = meta.cubes.filter(visible).map((c: any): CubeInfo => {
    const member = (kind: MemberKind) => (m: any): Member => ({
      name: m.name,
      short: m.name.slice(c.name.length + 1),
      title: m.shortTitle ?? m.title ?? m.name,
      kind: kind === 'dimension' && m.type === 'time' ? 'time' : kind,
      type: m.type ?? 'boolean',
      aggType: m.aggType,
      description: m.description,
      primaryKey: m.primaryKey || undefined,
      granularities: m.granularities?.map((g: any) => g.name),
      source: m.aliasMember,
      format: formatOf(m.format),
      sql: canViewSource ? unquote(m.sql) : undefined,
      filters: canViewSource && m.filters?.length ? m.filters.map((f: any) => unquote(f.sql)) : undefined,
    })
    return {
      name: c.name, title: c.title ?? c.name, description: c.description,
      type: c.type === 'view' ? 'view' : 'cube',
      fileName: canViewSource ? c.fileName : undefined,
      sql: canViewSource ? unquote(c.sql) : undefined,
      members: [
        ...(c.measures ?? []).filter(visible).map(member('measure')),
        ...(c.dimensions ?? []).filter(visible).map(member('dimension')),
        ...(c.segments ?? []).filter(visible).map(member('segment')),
      ],
    }
  })

  const names = new Set(cubes.map(c => c.name))
  const links: Link[] = []
  for (const c of meta.cubes) {
    if (!names.has(c.name)) continue
    for (const j of c.joins ?? []) {
      // A join to a cube this person cannot see stays out of their map.
      if (!names.has(j.name)) continue
      const sql = unquote(j.sql) ?? ''
      links.push({
        id: `join:${c.name}:${j.name}`, kind: 'join', from: c.name, to: j.name,
        relationship: RELATIONSHIPS[j.relationship], columns: joinColumns(sql, c.name, j.name),
        sql: canViewSource ? sql : undefined,
      })
    }
  }
  for (const c of cubes) {
    if (c.type !== 'view') continue
    const sources = new Set(c.members.flatMap(m => m.source ? [m.source.split('.')[0]!] : []))
    for (const to of sources) {
      if (names.has(to)) links.push({ id: `view:${c.name}:${to}`, kind: 'view', from: c.name, to, columns: [] })
    }
  }
  return { cubes, links }
}
