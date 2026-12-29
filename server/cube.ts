import { SignJWT } from 'jose'
import type { CubeQuery, QueryResult } from '../shared/types.ts'
import { toCubeClaims, type Claims } from './attributes.ts'
import type { Config } from './config.ts'

export class CubeError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

/**
 * A row-level rule that reads an attribute the person does not have reaches Cube as a
 * filter without values, and Cube names a filter they never added. Say what is wrong instead.
 */
export function explain(message: string, query: CubeQuery): string {
  const member = /^Values required for filter: .*"member":"([^"]+)"/.exec(message)?.[1]
  if (!member || JSON.stringify(query.filters ?? []).includes(`"${member}"`)) return message
  return `Your account has no value for the rule that limits rows by ${member}, so Cube refused the query. ` +
    'Ask an administrator to set it on your sign-in account, then sign in again. Your name at the top right shows what Cube received.'
}

const QUERY_TIMEOUT_MS = 180_000
const KEEP_META_MS = 5 * 60_000

export type CubeClient = ReturnType<typeof createCubeClient>

export function createCubeClient({ cube }: Config) {
  const key = cube.secret ? new TextEncoder().encode(cube.secret) : undefined

  /** With the API secret, every request carries this person's own attributes. */
  async function token(context: Claims, lifetime = '5m'): Promise<string> {
    if (!key) return cube.token!
    const jwt = new SignJWT(toCubeClaims(context)).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime(lifetime)
    if (cube.issuer) jwt.setIssuer(cube.issuer)
    if (cube.audience) jwt.setAudience(cube.audience)
    return jwt.sign(key)
  }

  async function call(context: Claims, path: string, body?: unknown, signal?: AbortSignal): Promise<any> {
    const deadline = Date.now() + QUERY_TIMEOUT_MS
    for (;;) {
      let res: globalThis.Response
      try {
        res = await fetch(`${cube.origin}/cubejs-api/v1${path}`, {
          method: body ? 'POST' : 'GET',
          headers: { authorization: await token(context), ...(body ? { 'content-type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]),
        })
      } catch (err) {
        if (signal?.aborted) throw err
        console.error('Cube request failed:', err)
        throw new CubeError(502, 'Cube is not responding. Check CUBE_API_URL and that Cube is running.')
      }
      const json: any = await res.json().catch(() => null)
      // Cube long-polls: it answers 200 with this error until the result is ready.
      if (json?.error === 'Continue wait') {
        if (Date.now() > deadline) throw new CubeError(504, 'The query is still running after 3 minutes. Narrow it with a filter or date range.')
        continue
      }
      if (!res.ok || json?.error) {
        const message = String(json?.error ?? `Cube answered with status ${res.status}`).replace(/^(Error: )+/, '')
        if (res.status === 403) throw new CubeError(502, `Cube rejected the monitor's token: ${message}`)
        throw new CubeError(res.status >= 400 && res.status < 500 ? 400 : 502, message)
      }
      if (json === null) throw new CubeError(502, 'Cube sent a reply that is not JSON. Check CUBE_API_URL.')
      return json
    }
  }

  const keptMeta = new Map<string, { until: number; meta: Promise<any> }>()
  function meta(context: Claims, { recent = false, brief = false } = {}): Promise<any> {
    const key = JSON.stringify([brief, context])
    const now = Date.now()
    const hit = keptMeta.get(key)
    if (recent && hit && hit.until > now) return hit.meta
    for (const [k, v] of keptMeta) if (v.until <= now) keptMeta.delete(k)
    const meta = call(context, brief ? '/meta' : '/meta?extended=true')
    keptMeta.set(key, { until: now + KEEP_META_MS, meta })
    meta.catch(() => { if (keptMeta.get(key)?.meta === meta) keptMeta.delete(key) })
    return meta
  }

  const run = (context: Claims, path: string, query: CubeQuery, signal?: AbortSignal) =>
    call(context, path, { query }, signal).catch(err => {
      throw err instanceof CubeError ? new CubeError(err.status, explain(err.message, query)) : err
    })

  return {
    /** For another program that queries Cube as this person. */
    token,

    /**
     * The model as this person sees it, which can take Cube seconds. `recent` accepts an answer of up to
     * 5 minutes old. `brief` leaves out SQL and files, and is faster.
     */
    meta,

    async load(context: Claims, query: CubeQuery, signal?: AbortSignal): Promise<QueryResult> {
      const r = await run(context, '/load', query, signal)
      const a = r.annotation ?? {}
      const numeric = new Set(Object.keys(a.measures ?? {}))
      const info = { ...a.dimensions, ...a.timeDimensions, ...a.measures }
      // With a granularity Cube returns both `X.day` and `X.day.week`; keep the grouped one.
      const requested = [
        ...(query.timeDimensions ?? []).filter(t => t.granularity).map(t => `${t.dimension}.${t.granularity}`),
        ...(query.dimensions ?? []), ...(query.measures ?? []),
      ]
      return {
        rows: r.data,
        columns: [...new Set(requested)].map(name => ({
          name,
          title: info[name]?.shortTitle ?? info[name]?.title ?? name,
          type: info[name]?.type ?? 'string',
          numeric: numeric.has(name) || info[name]?.type === 'number',
        })),
        lastRefreshTime: r.lastRefreshTime,
        truncated: query.limit !== undefined && r.data.length >= query.limit,
      }
    },

    async sql(context: Claims, query: CubeQuery): Promise<{ sql: string; params: unknown[] }> {
      const r = await run(context, '/sql', query)
      const [sql, params] = r.sql.sql
      return { sql, params }
    },

    /** Playground's file list. Exists only while Cube runs with CUBEJS_DEV_MODE=true. */
    async playgroundFiles(): Promise<{ fileName: string; content: string }[] | null> {
      const res = await fetch(`${cube.origin}/playground/files`, { signal: AbortSignal.timeout(15_000) }).catch(() => null)
      if (!res?.ok || !res.headers.get('content-type')?.includes('json')) return null
      return ((await res.json()) as any).files ?? null
    },
  }
}
