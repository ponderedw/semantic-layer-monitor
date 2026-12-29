/**
 * The Cube tools as an MCP server, for LiteLLM to register. Each call carries a
 * short-lived token that names a person, so their row-level security holds even
 * though the call arrives through a shared gateway.
 */
import { createHmac } from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { Router, json } from 'express'
import { jwtVerify, SignJWT } from 'jose'
import { z } from 'zod'
import type { CubeQuery, Model } from '../shared/types.ts'
import type { Claims } from './attributes.ts'
import type { Config } from './config.ts'
import { CubeError, type CubeClient } from './cube.ts'
import { chatQuerySchema, querySchema } from './query.ts'

const AUDIENCE = 'semantic-layer-monitor/mcp'

export function createIdentity(config: Config) {
  // A key of its own: these tokens pass through the gateway and must be useless elsewhere.
  const key = createHmac('sha256', config.session.secret).update(AUDIENCE).digest()
  return {
    issue: (context: Claims) =>
      new SignJWT({ context }).setProtectedHeader({ alg: 'HS256' }).setAudience(AUDIENCE).setExpirationTime('15m').sign(key),
    read: async (token: string) =>
      (await jwtVerify(token, key, { audience: AUDIENCE, algorithms: ['HS256'], requiredClaims: ['exp'] })).payload.context as Claims,
  }
}
export type Identity = ReturnType<typeof createIdentity>

/** The assistant writes sorting as objects, since tuples are awkward in a tool schema. */
export function toCubeQuery({ order, ...rest }: z.infer<typeof chatQuerySchema>): CubeQuery {
  return { ...rest, ...(order ? { order: order.map(o => [o.member, o.direction]) } : {}) }
}

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }] })
const failure = (err: unknown) => {
  if (!(err instanceof CubeError || err instanceof z.ZodError)) console.error('MCP tool failed:', err)
  return { ...text(err instanceof CubeError ? err.message : 'The call could not be completed.'), isError: true }
}

/** Makes a server with the Cube tools for one person. Without a person it only lists them. */
export function createCubeTools({ cube, loadModel }: { cube: CubeClient; loadModel: (context: Claims) => Promise<Model> }) {
  return function serverFor(context: Claims | null, { queries = true } = {}) {
    const server = new McpServer({ name: 'semantic-layer-monitor', version: '0.1.0' })
    const person = () => {
      if (!context) throw new CubeError(401, 'This call does not say who it is for. LiteLLM must pass on the authorization header the monitor sends.')
      return context
    }
    server.registerTool('describe_cubes', {
      description: 'Titles, types, descriptions and joins for the named Cube cubes or views.',
      inputSchema: { names: z.array(z.string()).min(1).max(10) },
      annotations: { readOnlyHint: true },
    }, async ({ names }) => {
      try {
        const model = await loadModel(person())
        return text(names.map(name => {
          const found = model.cubes.find(c => c.name === name)
          if (!found) return { name, error: 'Not in the data model' }
          return {
            name, type: found.type, description: found.description,
            members: found.members.map(({ short, title, kind, type, aggType, description }) => ({ name: short, title, kind, type, aggType, description })),
            joins: model.links.filter(l => l.kind === 'join' && (l.from === name || l.to === name))
              .map(({ from, to, relationship }) => ({ from, to, relationship })),
          }
        }))
      } catch (err) { return failure(err) }
    })
    if (queries) server.registerTool('run_query', {
      description: 'Run a Cube query and get its rows. Use a timeDimensions granularity for trends, and order with limit for rankings.',
      inputSchema: chatQuerySchema.shape,
      annotations: { readOnlyHint: true },
    }, async (input, { signal }) => {
      try {
        const { rows, truncated } = await cube.load(person(), querySchema.parse(toCubeQuery(input)), signal)
        return text({ rows, truncated })
      } catch (err) { return failure(err) }
    })
    return server
  }
}
export type CubeTools = ReturnType<typeof createCubeTools>

export function createMcpRouter(identity: Identity, serverFor: CubeTools) {
  const router = Router()
  router.post('/mcp', json({ limit: '256kb' }), async (req, res) => {
    const token = /^Bearer (.+)$/i.exec(req.get('authorization') ?? '')?.[1]
    let context: Claims | null = null
    if (token) {
      try { context = await identity.read(token) } catch {
        res.status(401).json({ error: 'The identity token is invalid or has expired.' })
        return
      }
    }
    // Without a token a gateway can still list the tools, which say nothing about the data.
    const server = serverFor(context)
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => { void transport.close(); void server.close() })
    await server.connect(transport)
    await transport.handleRequest(req, res, req.body)
  })
  router.all('/mcp', (_req, res) => { res.status(405).set('allow', 'POST').end() })
  return router
}
