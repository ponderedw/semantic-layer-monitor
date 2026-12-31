/** `--playground`: a few made-up people instead of single sign-on, to try the monitor on one computer. */
import { randomBytes } from 'node:crypto'
import type { Claims } from './attributes.ts'

export interface Person { id: string; name: string; about: string; claims: Claims }

const person = (id: string, name: string, about: string, claims: Claims): Person =>
  ({ id, name, about, claims: { sub: id, name, email: `${id}@example.com`, ...claims } })

export const PEOPLE: Person[] = [
  person('ada', 'Ada', 'Admin', { groups: ['admin'] }),
  person('ben', 'Ben', 'Store manager, stores 1 and 2', { groups: ['store_manager'], store_ids: ['1', '2'] }),
  person('cleo', 'Cleo', 'Analyst', { groups: ['analyst'] }),
]

const LOCAL = ['localhost', '127.0.0.1']

/** The page asks its own server, under any local name and port: the browser may say 127.0.0.1 where APP_URL says localhost. */
export const isOwnLocalPage = (origin: string | undefined, host: string | undefined) =>
  origin !== undefined && origin === `http://${host}` && URL.canParse(origin) && LOCAL.includes(new URL(origin).hostname)

/** The Cube and LiteLLM settings stay. Everything about who may sign in is replaced. */
export function playgroundEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const appUrl = env.APP_URL || 'http://localhost:4100'
  // Anyone who opens the page can be the admin.
  if (!URL.canParse(appUrl) || !LOCAL.includes(new URL(appUrl).hostname)) {
    throw new Error('Configuration problem:\n  --playground has no real sign-in, so APP_URL must be on localhost or 127.0.0.1')
  }
  const kept = Object.entries(env).filter(([k]) => !/^(OIDC|SSO|OPA)_|^MONITOR_CONFIG$|_GROUPS$/.test(k))
  return {
    ...Object.fromEntries(kept),
    APP_URL: appUrl,
    // New at each start, so these sessions are worth nothing to a monitor with real sign-in.
    SESSION_SECRET: randomBytes(32).toString('hex'),
    // Required settings that nothing contacts here.
    OIDC_ISSUER: appUrl,
    OIDC_CLIENT_ID: 'playground',
    SSO_LABEL: 'the playground',
    ADMIN_GROUPS: 'admin',
    SECURITY_CONTEXT_MAP: 'store_ids[]=store_ids',
  }
}
