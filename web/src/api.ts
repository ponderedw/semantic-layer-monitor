import type { ChatEvent, ChatOptions, CubeQuery, CubeRules, Me, Model, MySecurity, Overview, QueryResult, SignInOptions, Sources } from '../../shared/types.ts'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) { super(message); this.status = status }
}

let onSignedOut = () => {}
export const whenSignedOut = (fn: () => void) => { onSignedOut = fn }

async function request(path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  }).catch(err => {
    if (signal?.aborted) throw err
    throw new ApiError(0, 'The monitor is not responding. Check your connection and try again.')
  })
  if (res.ok) return res
  const json = await res.json().catch(() => null)
  if (res.status === 401 && path !== '/api/me') onSignedOut()
  throw new ApiError(res.status, json?.error ?? `The monitor answered with status ${res.status}.`)
}
const get = async <T,>(path: string) => (await request(path)).json() as Promise<T>

export const api = {
  signInOptions: () => get<SignInOptions>('/api/sign-in'),
  signInAs: (person: string) => request(`/auth/playground/${encodeURIComponent(person)}`, {}),
  me: () => get<Me>('/api/me'),
  model: () => get<Model>('/api/model'),
  mySecurity: () => get<MySecurity>('/api/my-security'),
  security: () => get<Overview>('/api/security'),
  cubeRules: (cube: string) => get<CubeRules>(`/api/cubes/${encodeURIComponent(cube)}/security`),
  files: () => get<Sources>('/api/files'),
  query: async (q: CubeQuery, signal: AbortSignal) => (await request('/api/query', q, signal)).json() as Promise<QueryResult>,
  sql: async (q: CubeQuery, signal: AbortSignal) => (await request('/api/sql', q, signal)).json() as Promise<{ sql: string; params: unknown[] }>,
  chatOptions: () => get<ChatOptions>('/api/chat/options'),
  tryAccess: async (attributes: Record<string, string>) => (await request('/api/chat/access', { attributes })).json() as Promise<{ context: Record<string, unknown> }>,
  signOut: () => fetch('/auth/logout', { method: 'POST' }),

  async chat(body: { id?: string; text: string; model?: string; attributes?: Record<string, string> }, onEvent: (e: ChatEvent) => void, signal: AbortSignal) {
    const res = await request('/api/chat', body, signal)
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      buffer += value
      const parts = buffer.split('\n\n')
      buffer = parts.pop()!
      for (const p of parts) onEvent(JSON.parse(p.slice('data: '.length)))
    }
  },
}
