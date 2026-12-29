import { z } from 'zod'
import type { OverviewSection } from '../shared/types.ts'
import type { Config } from './config.ts'
import { CubeError } from './cube.ts'
import type { Hooks } from './hooks.ts'

/** Undefined when no rule matches, or the path is wrong. */
export async function askOpa(opa: NonNullable<Config['opa']>, path: string, body: object, problem: string): Promise<unknown> {
  try {
    const res = await fetch(`${opa.url}/v1/data/${path}`, {
      method: 'POST', signal: AbortSignal.timeout(10_000),
      headers: { 'content-type': 'application/json', ...(opa.token ? { authorization: `Bearer ${opa.token}` } : {}) },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw new Error(`OPA answered with status ${res.status}`)
    return ((await res.json()) as { result?: unknown }).result
  } catch (err) {
    console.error('OPA request failed:', err)
    throw new CubeError(502, problem)
  }
}

const cell = z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.union([z.string(), z.number()]))])
const sections = z.array(z.object({
  title: z.string(), note: z.string().optional(), columns: z.array(z.string()).min(1), rows: z.array(z.array(cell)),
}))

async function overviewOf(opa: NonNullable<Config['opa']>): Promise<unknown> {
  const found = await askOpa(opa, opa.overviewPath!, {}, 'OPA did not answer. Try again in a few minutes.')
  if (found === undefined) throw new CubeError(502, `OPA has nothing at ${opa.overviewPath}.`)
  return found
}

/** The groups that access policies are written for: defined in OPA only. Empty when the Python file does not say where. */
export async function readGroups(config: Pick<Config, 'opa'>, hooks: Hooks | null): Promise<string[]> {
  if (!config.opa?.overviewPath || !hooks?.has('cube_groups')) return []
  const answer = await hooks.call('cube_groups', await overviewOf(config.opa))
  if (answer.denied !== undefined) throw new CubeError(403, answer.denied)
  return z.array(z.string()).parse(answer.value)
}

/** Values to suggest for the sign-in attributes, such as the roles that OPA has rules for. */
export async function readAttributeValues(config: Pick<Config, 'opa'>, hooks: Hooks | null): Promise<Record<string, string[]>> {
  if (!config.opa?.overviewPath || !hooks?.has('attribute_values')) return {}
  const answer = await hooks.call('attribute_values', await overviewOf(config.opa))
  if (answer.denied !== undefined) throw new CubeError(403, answer.denied)
  return z.record(z.string(), z.array(z.string())).parse(answer.value)
}

/** What is defined in OPA, as tables. Read each time, so it is never out of date. */
export async function readOverview(config: Pick<Config, 'opa'>, hooks: Hooks | null): Promise<OverviewSection[]> {
  const found = await overviewOf(config.opa!)
  const answer = hooks?.has('security_overview') ? await hooks.call('security_overview', found) : { value: found }
  if (answer.denied !== undefined) throw new CubeError(403, answer.denied)
  const parsed = sections.safeParse(answer.value)
  if (!parsed.success) {
    console.error('The security overview has the wrong shape:', parsed.error.issues.slice(0, 5))
    throw new CubeError(502, 'The answer from OPA is not a list of tables. Reshape it with security_overview in the Python file.')
  }
  return parsed.data
}
