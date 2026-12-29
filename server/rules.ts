import type { CubeAccess, CubeRules } from '../shared/types.ts'
import { RESERVED, type Claims } from './attributes.ts'
import { CubeError, type CubeClient } from './cube.ts'
import { visible } from './model.ts'
import { cubeAccess } from './security.ts'

const members = (info: any): any[] => [...(info?.measures ?? []), ...(info?.dimensions ?? []), ...(info?.segments ?? [])].filter(visible)

const UNKNOWN = '{an attribute that is not sent}'

/** Without quotes a placeholder does not look like a real value. An attribute without one reaches Cube as `undefined`, or not at all. */
export function readable({ rows, detail }: Pick<CubeAccess, 'rows' | 'detail'>): Pick<CubeAccess, 'rows' | 'detail'> {
  const member = rows === 'refused' && /no value for the rule that limits rows by ([\w.]+\w)/.exec(detail ?? '')?.[1]
  if (member) return { rows: 'filtered', detail: `${member} = ${UNKNOWN}` }
  return { rows, detail: detail?.replace(/'(\{\w+\})'/g, '$1').replaceAll("'undefined'", UNKNOWN) }
}

/**
 * The security of one cube, as Cube itself applies it. Its API does not list access policies, so this asks
 * what someone with only that group would get. Each attribute has its own name as its value, and so
 * shows up in the filter that uses it. Cube only writes SQL for this: it reads no data.
 */
export async function cubeRules(cube: CubeClient, name: string, groups: string[], attributes: string[]): Promise<CubeRules['groups']> {
  const placeholders = Object.fromEntries(attributes.filter(a => !RESERVED.has(a)).map(a => [a, [`{${a}}`]]))
  const asked = await Promise.all([...groups, null].map(async group => {
    const context: Claims = { ...placeholders, sub: 'security-rules', groups: group === null ? [] : [group] }
    const info = (await cube.meta(context, { recent: true, brief: true })).cubes.filter(visible).find((c: any) => c.name === name)
    if (!info || !members(info).length) return { group, info, rows: 'refused' as const, detail: undefined }
    const [access] = await cubeAccess(cube, context, [info], true)
    return { group, info, ...readable(access!) }
  }))
  const all = new Set(asked.flatMap(a => members(a.info).map(m => m.name as string)))
  if (!all.size) throw new CubeError(404, 'Cube shows this one to none of the known groups.')
  return asked.map(({ group, info, rows, detail }) => {
    const seen = new Set(members(info).map(m => m.name))
    return { group, rows, detail, hidden: rows === 'refused' ? [] : [...all].filter(m => !seen.has(m)).map(m => m.slice(name.length + 1)) }
  })
}
