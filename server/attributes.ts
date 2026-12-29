/** Turns SSO claims into the security context that Cube's access policies read. */

export type Claims = Record<string, unknown>

export interface Mapping { key: string; path: string[]; list: boolean }

/** Set by us from verified claims, or meaningful to JWT/Cube. Attributes can never overwrite them. */
export const RESERVED = new Set([
  'iss', 'aud', 'exp', 'iat', 'nbf', 'jti', 'sub', 'email', 'name', 'groups', 'scope', 'cubeCloud',
  '__proto__', 'constructor', 'prototype',
])

/** `school_ids[]=params.school_ids, region=params.region` */
export function parseMapping(spec: string): Mapping[] {
  return spec.split(',').map(s => s.trim()).filter(Boolean).map(entry => {
    const m = /^([A-Za-z_]\w*)(\[\])?\s*=\s*([\w.:/-]+)$/.exec(entry)
    if (!m) throw new Error(`SECURITY_CONTEXT_MAP: cannot read "${entry}". Expected key=claim.path or key[]=claim.path`)
    const key = m[1]!
    if (RESERVED.has(key)) throw new Error(`SECURITY_CONTEXT_MAP: "${key}" is reserved`)
    return { key, list: Boolean(m[2]), path: m[3]!.split('.') }
  })
}

export const isObject = (v: unknown): v is Claims => typeof v === 'object' && v !== null && !Array.isArray(v)

function read(claims: Claims, path: string[]): unknown {
  // A claim name may itself contain dots (`https://acme.com/region`), so try it whole first.
  const whole = path.join('.')
  if (Object.hasOwn(claims, whole)) return claims[whole]
  let v: unknown = claims
  for (const p of path) {
    if (!isObject(v) || !Object.hasOwn(v, p)) return undefined
    v = v[p]
  }
  return v
}

/** Some providers send several values as one semicolon-delimited string. */
export const toList = (v: unknown): string[] =>
  (Array.isArray(v) ? v : String(v).split(/[;,]/)).map(x => String(x).trim()).filter(Boolean)

export function buildSecurityContext(claims: Claims, mapping: Mapping[] | null): Claims {
  // Without a mapping only the identity and groups count.
  const attributes: Claims = {}
  if (mapping) {
    for (const { key, path, list } of mapping) {
      const v = read(claims, path)
      if (v === undefined || v === null || v === '') continue
      attributes[key] = list ? toList(v) : v
    }
  }
  const groups = claims.groups === undefined || claims.groups === null ? [] : toList(claims.groups)
  return {
    ...attributes,
    sub: String(claims.sub),
    ...(claims.email ? { email: String(claims.email) } : {}),
    ...(claims.name ? { name: String(claims.name) } : {}),
    groups,
  }
}

const asText = (v: unknown) => (v === undefined || v === null ? '' : Array.isArray(v) ? v.join('; ') : typeof v === 'object' ? JSON.stringify(v) : String(v))

/** The sign-in attributes an admin can change to try the assistant. Groups only where the sign-in decides them, not OPA. */
export function editableAttributes(user: Claims, mapping: Mapping[] | null, groupsToo: boolean): { name: string; value: string }[] {
  const names = new Set([...Object.keys(user).filter(k => !RESERVED.has(k)), ...(mapping ?? []).map(m => m.key), ...(groupsToo ? ['groups'] : [])])
  return [...names].map(name => ({ name, value: asText(user[name]) }))
}

/** The person as if the sign-in had sent other values. Who they are stays the same. Empty means not sent. */
export function withAttributes(user: Claims, edits: Record<string, string>, mapping: Mapping[] | null): Claims {
  const changed = Object.entries(edits).map(([name, text]) => {
    const now = user[name], value = text.trim()
    if (name === 'groups') return [name, toList(value)]
    if (value === asText(now)) return [name, now]
    if (!value) return [name, null]
    if (Array.isArray(now) || mapping?.some(m => m.key === name && m.list)) return [name, toList(value)]
    if (typeof now === 'number' && Number.isFinite(Number(value))) return [name, Number(value)]
    if (typeof now === 'boolean' && /^(true|false)$/.test(value)) return [name, value === 'true']
    return [name, value]
  })
  return { ...user, ...Object.fromEntries(changed) }
}

/**
 * Cube reads `userAttributes.x` in a policy from `cubeCloud.userAttributes`, and
 * `securityContext.x` from the top level. Send both so either style works.
 */
export function toCubeClaims(context: Claims): Claims {
  const { groups, ...userAttributes } = context
  return { ...context, cubeCloud: { groups, userAttributes } }
}
