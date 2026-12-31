import path from 'node:path'
import express, { type NextFunction, type Request, type Response } from 'express'
import helmet from 'helmet'
import { z } from 'zod'
import type { ChatEvent, ChatOptions, CubeRules, Me, MySecurity, Overview, SignInOptions, Sources } from '../shared/types.ts'
import { createAccess } from './access.ts'
import { editableAttributes, withAttributes, type Claims } from './attributes.ts'
import { createAuth, inGroups, isAdmin } from './auth.ts'
import { createChat } from './chat.ts'
import type { Config } from './config.ts'
import { createCubeClient, CubeError } from './cube.ts'
import { rebuildDefinition } from './definition.ts'
import { readSource } from './files.ts'
import type { Hooks } from './hooks.ts'
import { createCubeTools, createIdentity, createMcpRouter } from './mcp.ts'
import { toModel, visible } from './model.ts'
import { createModels } from './models.ts'
import { readAttributeValues, readGroups, readOverview } from './opa.ts'
import { isOwnLocalPage, type Person } from './playground.ts'
import { querySchema } from './query.ts'
import { cubeRules } from './rules.ts'

export function createApp(config: Config, webRoot?: string, hooks: Hooks | null = null, people?: Person[]) {
  const cube = createCubeClient(config)
  const identity = createIdentity(config)
  const control = createAccess(config, hooks)
  const auth = createAuth(config, control, people)
  const canViewSource = (context: Claims) => inGroups(context, config.sourceGroups)
  const loadModel = async (context: Claims) => toModel(await cube.meta(context), canViewSource(context))

  const cubeTools = createCubeTools({ cube, loadModel })
  const models = config.litellm ? createModels(config.litellm) : null
  const chat = config.litellm ? createChat(config.litellm, identity, cube, cubeTools, models!) : null

  const app = express()
  app.disable('x-powered-by')
  const secure = config.appUrl.startsWith('https:')
  app.use(helmet({
    // React Flow and Recharts position elements with inline styles.
    contentSecurityPolicy: { directives: { 'style-src': ["'self'", "'unsafe-inline'"], 'upgrade-insecure-requests': secure ? [] : null } },
    strictTransportSecurity: secure,
  }))

  app.get('/healthz', (_req, res) => { res.json({ ok: true }) })
  app.get('/api/sign-in', (_req, res) => { res.json({ label: config.sso.label, revertHint: config.sso.revertHint, people: people?.map(({ id, name, about }) => ({ id, name, about })) } satisfies SignInOptions) })

  // Called by LiteLLM, not by browsers: it checks its own token and takes no cookies.
  if (chat) app.use(createMcpRouter(identity, cubeTools))

  // SameSite=Lax cookies already stop most cross-site posts; this covers sibling subdomains.
  app.use((req, res, next) => {
    const origin = req.get('origin')
    if (req.method !== 'GET' && req.method !== 'HEAD' && origin !== new URL(config.appUrl).origin && !(people && isOwnLocalPage(origin, req.get('host')))) {
      res.status(403).json({ error: 'This request came from another site. Check that APP_URL matches the address in your browser.' })
      return
    }
    next()
  })

  app.use(auth.router)
  app.use('/api', auth.requireUser, (_req, res, next) => { res.set('cache-control', 'no-store'); next() }, express.json({ limit: '256kb' }))

  app.get('/api/me', (_req, res) => {
    const { context } = res.locals
    const me: Me = {
      user: { sub: String(context.sub), email: context.email as string, name: context.name as string },
      identity: config.cube.secret ? 'user' : 'shared',
      securityContext: config.cube.secret ? context : null,
      canViewSource: canViewSource(context),
      canViewSecurity: Boolean(config.opa?.overviewPath) && isAdmin(config, context),
      denied: res.locals.access.denied,
      refusedAtSignIn: res.locals.refusedAtSignIn,
      chat: chat !== null,
      provider: config.sso.label,
      viewAsUrl: !res.locals.viewedBy && res.locals.access.denied === undefined && isAdmin(config, context) ? config.sso.assumeUrl : undefined,
      assumeHint: config.sso.assumeHint,
      revertHint: config.sso.revertHint,
      viewingAs: res.locals.viewedBy,
    }
    res.json(me)
  })

  // Without asking Cube, which can take seconds.
  app.get('/api/my-security', (_req, res) => {
    const { user, access, context } = res.locals
    res.json({
      provider: config.sso.label, user, opa: access.opa ?? null, denied: access.denied,
      context: access.denied === undefined && config.cube.secret ? context : null,
    } satisfies MySecurity)
  })

  app.get('/api/cubes/:name/security', async (req, res) => {
    const { context, user } = res.locals
    const info = (await cube.meta(context, { recent: true })).cubes.filter(visible).find((c: any) => c.name === req.params.name)
    if (!info) throw new CubeError(404, 'Cube does not show you a cube with this name.')
    // Rules follow the source permission. With one shared token there are no groups to ask about.
    const groups = canViewSource(context) && config.cube.secret
      ? await cubeRules(cube, info.name, [...new Set([...await readGroups(config, hooks), ...context.groups as string[]])], [...new Set([...Object.keys(user), ...Object.keys(context), ...(config.mapping ?? []).map(m => m.key)])])
      : []
    res.json({ groups } satisfies CubeRules)
  })

  app.get('/api/security', async (_req, res) => {
    if (!isAdmin(config, res.locals.context)) throw new CubeError(403, 'Only admins can see this page.')
    if (!config.opa?.overviewPath) throw new CubeError(404, 'Set OPA_OVERVIEW_PATH to show what is defined in OPA.')
    res.json({ path: config.opa.overviewPath, sections: await readOverview(config, hooks) } satisfies Overview)
  })

  app.get('/api/model', async (_req, res) => { res.json(await loadModel(res.locals.context)) })

  app.get('/api/files', async (_req, res) => {
    const { context } = res.locals
    if (!canViewSource(context)) throw new CubeError(403, 'Your groups do not include access to model source.')
    const cubes: any[] = (await cube.meta(context)).cubes.filter(visible)
    const files = await readSource(cube, config.cube.modelPath, new Set(cubes.flatMap(c => c.fileName ?? [])))
    const found = new Set(files.map(f => f.fileName))
    const names = new Set<string>(cubes.map(c => c.name))
    const rebuilt = Object.fromEntries(cubes.filter(c => !found.has(c.fileName)).map(c => [c.name, rebuildDefinition(c, names)]))
    res.json({ files, rebuilt } satisfies Sources)
  })

  app.post('/api/query', async (req, res) => {
    const gone = new AbortController()
    res.on('close', () => gone.abort())
    res.json(await cube.load(res.locals.context, querySchema.parse(req.body), gone.signal))
  })

  app.post('/api/sql', async (req, res) => {
    // Generated SQL shows table names and policy filters, so it follows the source permission.
    if (!canViewSource(res.locals.context)) throw new CubeError(403, 'Your groups do not include access to generated SQL.')
    res.json(await cube.sql(res.locals.context, querySchema.parse(req.body)))
  })

  // The mapping says nothing when the Python file picks the attributes.
  const mapping = hooks?.has('user_attributes') ? null : config.mapping
  const editable = (user: Claims) => editableAttributes(user, mapping, !config.opa)
  // With one shared token Cube is told nothing about a person, so there is nothing to try.
  const canTry = (context: Claims) => Boolean(chat && config.cube.secret) && isAdmin(config, context)

  /** What Cube would be told if the sign-in had sent these values. OPA and the Python file decide, as at a real sign-in. */
  async function tryAttributes({ user, context }: { user: Claims; context: Claims }, edits: Record<string, string>) {
    if (!canTry(context)) throw new CubeError(403, 'Only admins can try other attributes.')
    const known = new Set(editable(user).map(a => a.name))
    const strange = Object.keys(edits).filter(k => !known.has(k))
    if (strange.length) throw new CubeError(400, `These attributes cannot be changed: ${strange.join(', ')}.`)
    const tried = withAttributes(user, edits, mapping)
    const access = await auth.check(tried)
    if (access.denied !== undefined) throw new CubeError(403, access.denied)
    return { tried, context: access.context }
  }

  app.get('/api/chat/options', async (_req, res) => {
    if (!models) throw new CubeError(404, 'The assistant is off.')
    const { user, context } = res.locals
    const values = canTry(context) ? await readAttributeValues(config, hooks).catch(err => {
      console.error('Reading attribute values failed:', err)
      return {} as Record<string, string[]>
    }) : {}
    res.json({
      models: await models.list(), defaultModel: config.litellm!.model,
      attributes: canTry(context) ? editable(user).map(a => ({ ...a, suggestions: values[a.name] ?? [] })) : null,
    } satisfies ChatOptions)
  })

  const attributes = z.record(z.string(), z.string().max(2000))
  app.post('/api/chat/access', async (req, res) => {
    res.json({ context: (await tryAttributes(res.locals, z.strictObject({ attributes }).parse(req.body).attributes)).context })
  })

  const chatBody = z.strictObject({ id: z.uuid().optional(), text: z.string().trim().min(1).max(8000), model: z.string().max(200).optional(), attributes: attributes.optional() })
  app.post('/api/chat', async (req, res) => {
    if (!chat) throw new CubeError(404, 'The assistant is off. Set LITELLM_URL, LITELLM_TOKEN and LITELLM_MODEL to turn it on.')
    const { id, text, model = config.litellm!.model, attributes: edits } = chatBody.parse(req.body)
    if (!(await models!.all()).has(model)) throw new CubeError(400, `LiteLLM does not offer a chat model named “${model}”.`)
    const attempt = edits && await tryAttributes(res.locals, edits)
    const context = attempt?.context ?? res.locals.context
    // A conversation holds what its attributes let the assistant see, so it cannot go on under others.
    const owner = JSON.stringify(attempt ? [context.sub, attempt.tried] : [context.sub])
    const gone = new AbortController()
    res.on('close', () => gone.abort())
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-accel-buffering': 'no' })
    const send = (e: ChatEvent) => { if (!res.writableEnded && !gone.signal.aborted) res.write(`data: ${JSON.stringify(e)}\n\n`) }
    try {
      await chat({ owner, context, id, text, model, send, signal: gone.signal, loadModel: () => loadModel(context) })
    } catch (err) {
      console.error('Chat failed:', err)
      send({ type: 'error', message: err instanceof CubeError ? err.message : 'The assistant stopped unexpectedly. Ask again.' })
    }
    res.end()
  })

  app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found' }) })

  if (webRoot) {
    app.use(express.static(webRoot))
    app.get('/{*any}', (_req, res) => { res.sendFile(path.join(webRoot, 'index.html')) })
  }

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err)
    if (err instanceof CubeError) return void res.status(err.status).json({ error: err.message })
    if (err instanceof z.ZodError) return void res.status(400).json({ error: `Invalid request: ${err.issues.map(i => `${i.path.join('.')} ${i.message}`).join('; ')}` })
    const status = (err as { status?: number }).status
    if (status && status < 500) return void res.status(status).json({ error: 'Invalid request.' })
    if (res.destroyed) return
    console.error(err)
    res.status(500).json({ error: 'Something went wrong in the monitor. Its log has the details.' })
  })
  return app
}
