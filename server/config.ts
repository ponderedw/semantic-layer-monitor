import { z } from 'zod'
import { parseMapping } from './attributes.ts'

const list = z.string().default('').transform(s => s.split(/[;,]/).map(x => x.trim()).filter(Boolean))
const optional = z.string().trim().optional().transform(v => v || undefined)

const schema = z.object({
  PORT: z.coerce.number().default(4100),
  APP_URL: z.url().default('http://localhost:4100'),
  SESSION_SECRET: z.string({ error: 'is required' }).min(32, 'must be at least 32 characters'),
  SESSION_HOURS: z.coerce.number().positive().default(8),

  CUBE_API_URL: z.url({ error: 'is required, for example https://cube.example.com' }),
  CUBE_API_SECRET: optional,
  CUBE_API_TOKEN: optional,
  CUBE_JWT_ISSUER: optional,
  CUBE_JWT_AUDIENCE: optional,
  CUBE_MODEL_PATH: optional,

  OIDC_ISSUER: z.url({ error: 'is required, for example https://id.example.com' }),
  OIDC_CLIENT_ID: z.string({ error: 'is required' }).min(1, 'is required'),
  OIDC_CLIENT_SECRET: optional,
  OIDC_SCOPES: optional,
  OIDC_TOKEN_AUTH: z.enum(['post', 'basic', 'none']).optional(),
  SSO_LABEL: optional,
  SSO_ASSUME_URL: optional,
  SSO_ASSUME_HINT: optional,
  SSO_REVERT_HINT: optional,
  ALLOWED_GROUPS: list,
  MODEL_SOURCE_GROUPS: list,
  ADMIN_GROUPS: list,
  SECURITY_CONTEXT_MAP: optional,

  OPA_URL: optional,
  OPA_TOKEN: optional,
  OPA_PATH: optional,
  OPA_OVERVIEW_PATH: optional,

  LITELLM_URL: optional,
  LITELLM_TOKEN: optional,
  LITELLM_MODEL: optional,
  LITELLM_CUBE_SERVER: z.string().regex(/^\w*$/, 'may only have letters, digits and _').default('cube'),
  LITELLM_CUBE_TOKEN_HEADER: z.string().trim().toLowerCase().regex(/^[a-z0-9-]*$/, 'must be a header name').optional().transform(v => v || undefined),
  LITELLM_MCP_SERVERS: list,
})

const dataPath = (v: string) => v.replace(/^\/*(v1\/data\/)?/, '')

export type Config = ReturnType<typeof loadConfig>

export function loadConfig(env: Record<string, string | undefined>) {
  const parsed = schema.safeParse(env)
  if (!parsed.success) {
    throw new Error('Configuration problem:\n' +
      parsed.error.issues.map(i => `  ${i.path.join('.')} ${i.message}`).join('\n'))
  }
  const e = parsed.data
  if (!e.CUBE_API_SECRET && !e.CUBE_API_TOKEN) {
    throw new Error('Configuration problem:\n  Set CUBE_API_SECRET (per-person row-level security) or CUBE_API_TOKEN (one shared identity)')
  }

  if (Boolean(e.OPA_URL) !== Boolean(e.OPA_PATH)) {
    throw new Error('Configuration problem:\n  OPA needs OPA_URL and OPA_PATH together')
  }

  const assumeUrl = e.SSO_ASSUME_URL
  if (assumeUrl && !(/^https?:\/\//.test(assumeUrl) && assumeUrl.includes('{id}'))) {
    throw new Error('Configuration problem:\n  SSO_ASSUME_URL must be a web address with {id} in it')
  }

  const gateway = [e.LITELLM_URL, e.LITELLM_TOKEN, e.LITELLM_MODEL]
  if (gateway.some(Boolean) && !gateway.every(Boolean)) {
    throw new Error('Configuration problem:\n  The assistant needs LITELLM_URL, LITELLM_TOKEN and LITELLM_MODEL together')
  }

  if (e.LITELLM_CUBE_TOKEN_HEADER && !(e.LITELLM_CUBE_SERVER && e.CUBE_API_SECRET)) {
    throw new Error('Configuration problem:\n  LITELLM_CUBE_TOKEN_HEADER needs LITELLM_CUBE_SERVER, and CUBE_API_SECRET to sign the token')
  }
  if (e.LITELLM_CUBE_TOKEN_HEADER === 'authorization') {
    throw new Error('Configuration problem:\n  LITELLM_CUBE_TOKEN_HEADER cannot be authorization, which LiteLLM uses itself')
  }

  const origin = e.CUBE_API_URL.replace(/\/+$/, '').replace(/\/cubejs-api(\/v1)?$/, '')
  return {
    port: e.PORT,
    appUrl: e.APP_URL.replace(/\/+$/, ''),
    session: { secret: e.SESSION_SECRET, seconds: Math.round(e.SESSION_HOURS * 3600) },
    cube: {
      origin,
      secret: e.CUBE_API_SECRET,
      token: e.CUBE_API_TOKEN,
      issuer: e.CUBE_JWT_ISSUER,
      audience: e.CUBE_JWT_AUDIENCE,
      modelPath: e.CUBE_MODEL_PATH,
    },
    sso: {
      label: e.SSO_LABEL ?? 'single sign-on',
      issuer: e.OIDC_ISSUER,
      clientId: e.OIDC_CLIENT_ID,
      clientSecret: e.OIDC_CLIENT_SECRET,
      // A client that signs in with PKCE alone has no secret.
      tokenAuth: e.OIDC_CLIENT_SECRET ? e.OIDC_TOKEN_AUTH ?? 'post' : 'none',
      scopes: e.OIDC_SCOPES ?? 'openid profile email',
      allowedGroups: e.ALLOWED_GROUPS,
      // With one shared Cube token everyone sees the same, so there is nobody else to be.
      assumeUrl: e.CUBE_API_SECRET ? assumeUrl : undefined,
      // What to do at the provider, in the words of its own buttons.
      assumeHint: e.SSO_ASSUME_HINT ?? 'Assume this person there.',
      revertHint: e.SSO_REVERT_HINT ?? 'Go back to your own account there.',
    },
    sourceGroups: e.MODEL_SOURCE_GROUPS,
    adminGroups: e.ADMIN_GROUPS,
    mapping: e.SECURITY_CONTEXT_MAP ? parseMapping(e.SECURITY_CONTEXT_MAP) : null,
    opa: e.OPA_URL ? { url: e.OPA_URL.replace(/\/+$/, ''), token: e.OPA_TOKEN, path: dataPath(e.OPA_PATH!), overviewPath: e.OPA_OVERVIEW_PATH && dataPath(e.OPA_OVERVIEW_PATH) } : null,
    litellm: e.LITELLM_URL ? {
      url: e.LITELLM_URL.replace(/\/+$/, '').replace(/\/v1$/, ''),
      apiKey: e.LITELLM_TOKEN!,
      model: e.LITELLM_MODEL!,
      cubeServer: e.LITELLM_CUBE_SERVER,
      cubeTokenHeader: e.LITELLM_CUBE_TOKEN_HEADER,
      servers: [...new Set([e.LITELLM_CUBE_SERVER, ...e.LITELLM_MCP_SERVERS])].filter(Boolean),
    } : null,
  }
}
