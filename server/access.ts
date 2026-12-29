/** Decides what Cube is told about a person: their sign-in attributes, then OPA's answer, then the Python file's. */
import { buildSecurityContext, isObject, RESERVED, toList, type Claims } from './attributes.ts'
import type { Config } from './config.ts'
import type { Hooks } from './hooks.ts'
import { askOpa } from './opa.ts'

export interface Access {
  /** What Cube receives. Without groups when access is denied. */
  context: Claims
  denied?: string
  opa?: { input: unknown; result: unknown }
}

const KEEP_MS = 5 * 60_000
const known = (v: unknown) => v !== undefined && v !== null && v !== ''

/** Attributes and groups may come from anywhere; who the person is only from the verified sign-in. */
function identify(person: Claims, attributes: Claims, groups: unknown): Claims {
  const out: Claims = {}
  for (const [k, v] of Object.entries(attributes)) if (!RESERVED.has(k) && known(v)) out[k] = v
  for (const k of ['sub', 'email', 'name']) if (known(person[k])) out[k] = person[k]
  out.groups = known(groups) ? toList(groups) : []
  return out
}

const expectObject = (v: unknown, what: string): Claims => {
  if (!isObject(v)) throw new Error(`${what} must be an object, not ${JSON.stringify(v)}`)
  return v
}

export function createAccess(config: Pick<Config, 'mapping' | 'opa'>, hooks: Hooks | null) {
  const kept = new Map<string, { until: number; access: Promise<Access> }>()

  async function decide(user: Claims): Promise<Access> {
    const nobody = identify(user, {}, [])
    let opa: Access['opa']
    if (config.opa) {
      const asked = hooks?.has('opa_input') ? await hooks.call('opa_input', user) : { value: { user } }
      if (asked.denied !== undefined) return { context: nobody, denied: asked.denied }
      opa = { input: asked.value, result: await askOpa(config.opa, config.opa.path, { input: asked.value }, 'The access policy service (OPA) did not answer, so your access is unknown. Try again in a few minutes.') }
      // OPA leaves `result` out when no rule matches, or the path is wrong.
      if (opa.result === undefined) return { context: nobody, opa, denied: `OPA has no answer at ${config.opa.path}.` }
    }
    if (hooks?.has('security_context')) {
      const answer = await hooks.call('security_context', user, opa?.result ?? null)
      if (answer.denied !== undefined) return { context: nobody, opa, denied: answer.denied }
      const value = expectObject(answer.value, 'security_context')
      return { context: identify(user, value, value.groups), opa }
    }
    if (!opa) return { context: identify(user, user, user.groups) }
    const { allow, groups, attributes, ...rest } = expectObject(opa.result, "OPA's result")
    if (allow === false) return { context: nobody, opa, denied: String(rest.comment || rest.reason || 'The access policy does not let you in.') }
    // With OPA in charge, groups from the sign-in no longer count.
    return { context: identify(user, { ...user, ...(attributes === undefined ? {} : expectObject(attributes, "OPA's attributes")) }, groups), opa }
  }

  const keyOf = (user: Claims) => JSON.stringify(user)
  /** Signing in always asks OPA again. */
  const fresh = (user: Claims) => { kept.delete(keyOf(user)); return { user } }

  return {
    /** Runs once, at sign-in. Attributes that were asked for but not sent stay as null, so people can see what is missing. */
    async userFrom(claims: Claims): Promise<{ user: Claims } | { denied: string }> {
      const person = buildSecurityContext(claims, config.mapping)
      if (!hooks?.has('user_attributes')) return fresh(person)
      const answer = await hooks.call('user_attributes', claims)
      if (answer.denied !== undefined) return { denied: answer.denied }
      const value = expectObject(answer.value, 'user_attributes')
      const missing = Object.fromEntries(Object.keys(value).filter(k => !RESERVED.has(k) && !known(value[k])).map(k => [k, null]))
      return fresh({ ...missing, ...identify(person, value, 'groups' in value ? value.groups : claims.groups) })
    },

    /** Asks again every few minutes, so a change in OPA reaches people who are already signed in. A refusal is not kept, so a fix works on reload. */
    accessOf(user: Claims): Promise<Access> {
      const key = keyOf(user)
      const now = Date.now()
      const hit = kept.get(key)
      if (hit && hit.until > now) return hit.access
      for (const [k, v] of kept) if (v.until <= now) kept.delete(k)
      const access = decide(user)
      kept.set(key, { until: now + KEEP_MS, access })
      const drop = () => { if (kept.get(key)?.access === access) kept.delete(key) }
      access.then(a => { if (a.denied !== undefined) drop() }, drop)
      return access
    },
  }
}
export type AccessControl = ReturnType<typeof createAccess>
