import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { createAccess } from './access.ts'
import { createApp } from './app.ts'
import { buildSecurityContext, editableAttributes, parseMapping, toCubeClaims, withAttributes } from './attributes.ts'
import { safeReturnTo } from './auth.ts'
import { countRows, withoutThinking } from './chat.ts'
import { loadConfig } from './config.ts'
import { explain } from './cube.ts'
import { rebuildDefinition } from './definition.ts'
import { createIdentity } from './mcp.ts'
import { toEnv, type Hooks } from './hooks.ts'
import { joinColumns, toModel } from './model.ts'
import { costOf, readModels } from './models.ts'
import { isOwnLocalPage, PEOPLE, playgroundEnv } from './playground.ts'
import { querySchema } from './query.ts'
import { readable } from './rules.ts'
import { rowFilter, withValues } from './security.ts'

const env = {
  SESSION_SECRET: 'x'.repeat(32), CUBE_API_URL: 'https://cube.example.com/cubejs-api/v1/', CUBE_API_SECRET: 's',
  OIDC_ISSUER: 'https://id.example.com', OIDC_CLIENT_ID: 'id',
}

describe('security context', () => {
  const claims = { sub: 'u1', email: 'a@b.c', groups: ['staff'], params: { school_ids: '1;2', region: 'North', groups: 'district_admin', sub: 'x' } }

  it('maps attributes and splits lists', () => {
    expect(buildSecurityContext(claims, parseMapping('school_ids[]=params.school_ids, area=params.region')))
      .toEqual({ school_ids: ['1', '2'], area: 'North', sub: 'u1', email: 'a@b.c', groups: ['staff'] })
  })
  it('takes only identity and groups without a mapping', () => {
    expect(buildSecurityContext(claims, null)).toEqual({ sub: 'u1', email: 'a@b.c', groups: ['staff'] })
  })
  it('leaves out missing attributes instead of sending empty ones', () => {
    expect(buildSecurityContext({ sub: 'u1', params: { a: '' } }, parseMapping('a=params.a,b=params.b'))).toEqual({ sub: 'u1', groups: [] })
  })
  it('rejects a mapping onto a reserved key', () => {
    expect(() => parseMapping('groups=params.g')).toThrow(/reserved/)
  })
  it('supports userAttributes in policies', () => {
    expect(toCubeClaims({ sub: 'u1', groups: ['g'], region: 'N' }).cubeCloud).toEqual({ groups: ['g'], userAttributes: { sub: 'u1', region: 'N' } })
  })
})

describe('config', () => {
  it('derives the Cube origin, and asks the provider for the standard scopes', () => {
    const c = loadConfig(env)
    expect(c.sso).toMatchObject({ issuer: 'https://id.example.com', scopes: 'openid profile email', label: 'single sign-on' })
    expect(c.cube.origin).toBe('https://cube.example.com')
  })
  it('names what is missing', () => {
    expect(() => loadConfig({})).toThrow(/CUBE_API_URL is required/)
    expect(() => loadConfig({ ...env, CUBE_API_SECRET: '' })).toThrow(/CUBE_API_SECRET/)
  })
})

it('only returns to paths on this site', () => {
  expect(safeReturnTo('/map?a=1')).toBe('/map?a=1')
  for (const bad of ['//evil.com', '/\\evil.com', 'https://evil.com', undefined, ['/a']]) expect(safeReturnTo(bad)).toBe('/')
})

describe('join columns', () => {
  it.each([
    ['${CUBE}.student_id = ${Students.id}', [{ from: 'student_id', to: 'id' }]],
    ['{CUBE}.student_id = {Students}.id', [{ from: 'student_id', to: 'id' }]],
    ['${Students.id} = ${CUBE.student_id}', [{ from: 'student_id', to: 'id' }]],
    ['${Grades}."student_id" = ${Students}."id" AND ${CUBE}.yr = ${Students}.yr', [{ from: 'student_id', to: 'id' }, { from: 'yr', to: 'yr' }]],
    ['LOWER(${CUBE}.a) = LOWER(${Students}.b)', []],
  ])('%s', (sql, expected) => expect(joinColumns(sql, 'Grades', 'Students')).toEqual(expected))
})

it('hides joins to cubes the person cannot see, and SQL without source access', () => {
  const cube = (name: string, extra = {}) => ({ name, type: 'cube', isVisible: true, measures: [], dimensions: [{ name: `${name}.id`, type: 'number', sql: '`id`', isVisible: true }], sql: '`SELECT 1`', ...extra })
  const meta = { cubes: [
    cube('A', { fileName: 'a.yml', joins: [{ name: 'B', relationship: 'belongsTo', sql: '`${CUBE}.b_id = ${B}.id`' }, { name: 'Secret', relationship: 'belongsTo', sql: '``' }] }),
    cube('B', { measures: [{ name: 'B.paid', type: 'number', aggType: 'count', format: { value: '.2s', alias: 'abbr' }, filters: [{ sql: "`${CUBE}.status = 'paid'`" }] }] }), cube('Secret', { isVisible: false }),
  ] }
  const m = toModel(meta, false)
  expect(m.links).toEqual([{ id: 'join:A:B', kind: 'join', from: 'A', to: 'B', relationship: 'many_to_one', columns: [{ from: 'b_id', to: 'id' }], sql: undefined }])
  expect(JSON.stringify(m)).not.toMatch(/Secret|a\.yml|sql|SELECT|status/)
  expect(toModel(meta, true).cubes[1]).toMatchObject({ sql: 'SELECT 1', members: [{ short: 'paid', format: 'abbr', filters: ["${CUBE}.status = 'paid'"] }, {}] })
})

it('rebuilds a cube from metadata in the form Cube reads', () => {
  const text = rebuildDefinition({
    name: 'Orders', type: 'cube', title: 'Orders', sql: '`SELECT * FROM orders`',
    joins: [{ name: 'Customers', relationship: 'belongsTo', sql: '`${CUBE}.customer_id = ${Customers}.id`' }, { name: 'Secret', relationship: 'belongsTo', sql: '`1`' }],
    dimensions: [
      { name: 'Orders.order_id', shortTitle: 'Order ID', type: 'number', sql: '`id`', primaryKey: true },
      { name: 'Orders.hidden', type: 'string', sql: '`h`', isVisible: false },
      { name: 'Orders.size', shortTitle: 'Order size', type: 'string', case: { when: [{ sql: '`${CUBE}.n > 9`', label: 'big' }], else: { label: 'small' } } },
    ],
    measures: [{ name: 'Orders.buyers', shortTitle: 'Buyers', type: 'number', aggType: 'countDistinct', sql: '`customer_id`', format: { type: 'custom-numeric', value: '.2s', alias: 'abbr' }, filters: [{ sql: "`${CUBE}.status = 'paid'`" }], drillMembers: ['Orders.order_id'] }],
  }, new Set(['Orders', 'Customers']))
  expect(text).toMatch(/^# Rebuilt from Cube's API, not the original file/)
  expect(parse(text)).toEqual({ cubes: [{
    name: 'Orders', sql: 'SELECT * FROM orders',
    joins: [{ name: 'Customers', relationship: 'many_to_one', sql: '{CUBE}.customer_id = {Customers}.id' }],
    dimensions: [
      { name: 'order_id', sql: 'id', type: 'number', primary_key: true },
      { name: 'size', type: 'string', title: 'Order size', case: { when: [{ sql: '{CUBE}.n > 9', label: 'big' }], else: { label: 'small' } } },
    ],
    measures: [{ name: 'buyers', sql: 'customer_id', type: 'count_distinct', format: 'abbr', filters: [{ sql: "{CUBE}.status = 'paid'" }], drill_members: ['order_id'] }],
  }] })
})

it('rebuilds a view as the members it takes from each cube', () => {
  const dim = (name: string, aliasMember: string) => ({ name: `V.${name}`, type: 'string', aliasMember })
  const text = rebuildDefinition({ name: 'V', type: 'view', title: 'V', dimensions: [dim('title', 'Courses.title'), dim('school', 'Schools.name')] }, new Set(['V']))
  expect(parse(text)).toEqual({ views: [{ name: 'V', cubes: [{ join_path: 'Courses', includes: ['title'] }, { join_path: 'Schools', includes: [{ name: 'name', alias: 'school' }] }] }] })
})

it('rejects query fields the monitor does not support', () => {
  expect(querySchema.safeParse({ measures: ['A.count'], ungrouped: true }).success).toBe(false)
  expect(querySchema.parse({ measures: ['A.count'] }).limit).toBe(1000)
})

it('names a person in MCP tokens that other secrets cannot forge', async () => {
  const mine = createIdentity(loadConfig(env))
  const token = await mine.issue({ sub: 'u1', groups: ['g'], school_ids: ['3'] })
  expect(await mine.read(token)).toEqual({ sub: 'u1', groups: ['g'], school_ids: ['3'] })
  await expect(createIdentity(loadConfig({ ...env, SESSION_SECRET: 'y'.repeat(32) })).read(token)).rejects.toThrow()
})

it('needs the whole LiteLLM connection or none of it', () => {
  expect(loadConfig(env).litellm).toBeNull()
  expect(() => loadConfig({ ...env, LITELLM_URL: 'http://l' })).toThrow(/together/)
  expect(loadConfig({ ...env, LITELLM_URL: 'http://l/v1/', LITELLM_TOKEN: 'k', LITELLM_MODEL: 'm', LITELLM_MCP_SERVERS: 'docs' }).litellm)
    .toMatchObject({ url: 'http://l', servers: ['cube', 'docs'] })
})

it('explains a rule that found no attribute, but not a filter the person wrote', () => {
  const error = 'Values required for filter: {"member":"A.school_id","operator":"equals"}'
  expect(explain(error, { measures: ['A.count'] })).toMatch(/no value for the rule that limits rows by A\.school_id/)
  expect(explain(error, { filters: [{ member: 'A.school_id', operator: 'equals' }] })).toBe(error)
  expect(explain('Other problem', {})).toBe('Other problem')
})

describe('access', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const opa = { url: 'http://opa', token: 't', path: 'authz/permissions', overviewPath: undefined }
  const answer = (result: unknown) => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ result })))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  const user = { sub: 'u1', email: 'a@b.c', region: 'north', groups: ['from_sso'] }

  it('takes groups from OPA only, and never lets it change who the person is', async () => {
    const fetch = answer({ groups: ['staff'], attributes: { region: 'south', sub: 'someone-else', cubeCloud: {} } })
    const { context } = await createAccess({ mapping: null, opa }, null).accessOf(user)
    expect(context).toEqual({ sub: 'u1', email: 'a@b.c', region: 'south', groups: ['staff'] })
    expect(fetch.mock.calls[0]![0]).toBe('http://opa/v1/data/authz/permissions')
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string)).toEqual({ input: { user } })
  })
  it('refuses when OPA says no, has no answer or cannot be reached', async () => {
    answer({ allow: false, reason: 'left the company' })
    expect(await createAccess({ mapping: null, opa }, null).accessOf(user)).toMatchObject({ denied: 'left the company', context: { groups: [] } })
    answer(undefined)
    expect((await createAccess({ mapping: null, opa }, null).accessOf(user)).denied).toMatch(/no answer/)
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const control = createAccess({ mapping: null, opa }, null)
    await expect(control.accessOf(user)).rejects.toThrow(/did not answer/)
    // The failure is not kept.
    answer({ groups: ['staff'] })
    expect((await control.accessOf(user)).context.groups).toEqual(['staff'])
  })
  it('asks OPA again after a refusal and at each sign-in, but not on every request', async () => {
    const control = createAccess({ mapping: null, opa }, null)
    answer({ allow: false })
    expect((await control.accessOf(user)).denied).toBeDefined()
    answer({ groups: ['staff'] })
    const person = ((await control.userFrom(user)) as any).user
    expect((await control.accessOf(person)).context.groups).toEqual(['staff'])
    answer({ groups: ['admin'] })
    expect((await control.accessOf(person)).context.groups).toEqual(['staff'])
    await control.userFrom(user)
    expect((await control.accessOf(person)).context.groups).toEqual(['admin'])
    // The refusal went away without signing in.
    answer({ allow: false })
    const other = createAccess({ mapping: null, opa }, null)
    await other.accessOf(user)
    answer({ groups: ['staff'] })
    expect((await other.accessOf(user)).denied).toBeUndefined()
  })
  it('gives no groups when OPA names none', async () => {
    answer({ attributes: {} })
    expect((await createAccess({ mapping: null, opa }, null).accessOf(user)).context.groups).toEqual([])
  })
  it('keeps attributes that were not sent as null for the person, and away from Cube', async () => {
    const hooks: Hooks = { env: {}, has: n => n === 'user_attributes', call: async () => ({ value: { grade: null, region: 'x', sub: 'forged' } }) }
    const control = createAccess({ mapping: null, opa: null }, hooks)
    const found = await control.userFrom({ sub: 'u1', groups: ['g'] })
    expect(found).toEqual({ user: { grade: null, region: 'x', sub: 'u1', groups: ['g'] } })
    expect((await control.accessOf((found as any).user)).context).toEqual({ region: 'x', sub: 'u1', groups: ['g'] })
  })
  it('reads settings from the Python file, and names the ones it does not know', () => {
    expect(toEnv({ SSO: { issuer: 'https://i', token_auth: 'basic' }, OPA: { url: 'http://o' } })).toEqual({ OIDC_ISSUER: 'https://i', OIDC_TOKEN_AUTH: 'basic', OPA_URL: 'http://o' })
    expect(() => toEnv({ SSO: { scopes: 'x' }, OPA: {} })).toThrow(/no setting "scopes"/)
  })
  it('knows where to assume a user when told, unless everyone shares one Cube token', () => {
    const url = (more: object) => loadConfig({ ...env, ...more }).sso.assumeUrl
    const SSO_ASSUME_URL = 'https://id.example.com/users/{id}'
    expect(url({ SSO_ASSUME_URL })).toBe(SSO_ASSUME_URL)
    expect(url({ SSO_ASSUME_URL, CUBE_API_SECRET: '', CUBE_API_TOKEN: 't' })).toBeUndefined()
    expect(url({})).toBeUndefined()
    expect(() => url({ SSO_ASSUME_URL: 'https://id.example.com/users' })).toThrow('{id}')
  })
})

describe('security report', () => {
  it('names the attribute a rule reads, or says that it is not sent', () => {
    expect(readable({ rows: 'filtered', detail: `("a".state = '{region}')` }).detail).toBe('("a".state = {region})')
    expect(readable({ rows: 'filtered', detail: `("a".country = 'undefined')` }).detail).toContain('not sent')
    expect(readable({ rows: 'refused', detail: 'Your account has no value for the rule that limits rows by A.id, so Cube refused the query.' })).toEqual({ rows: 'filtered', detail: 'A.id = {an attribute that is not sent}' })
  })
  it('finds the row filter Cube added, not one inside a cube', () => {
    expect(rowFilter(`SELECT "a".x FROM (SELECT * FROM t WHERE y = 1) AS "a" GROUP BY 1 LIMIT 1`)).toBeNull()
    expect(rowFilter(`SELECT ' WHERE ' FROM t AS "where" WHERE ("a".region = $1) GROUP BY 1`)).toBe('("a".region = $1)')
    expect(withValues('a = $2 AND b = $1', ['x', 5])).toBe("a = 5 AND b = 'x'")
    expect(withValues('a = ? AND b = ?', ['x'])).toBe("a = 'x' AND b = ?")
  })
})

describe('trying other attributes', () => {
  const user = { sub: 'u1', name: 'Ann', groups: ['staff'], region: 'North', schools: ['1', '2'], level: 3, role: null }
  it('offers attributes but never the identity, and groups only when asked to', () => {
    expect(editableAttributes(user, null, false)).toEqual([
      { name: 'region', value: 'North' }, { name: 'schools', value: '1; 2' }, { name: 'level', value: '3' }, { name: 'role', value: '' }])
    expect(editableAttributes(user, parseMapping('area=params.area'), true).map(a => a.name)).toEqual(['region', 'schools', 'level', 'role', 'area', 'groups'])
  })
  it('keeps types, and counts an empty value as not sent', () => {
    expect(withAttributes(user, { region: ' ', schools: '3', level: '5', role: 'Teacher', groups: 'a; b' }, null))
      .toEqual({ sub: 'u1', name: 'Ann', groups: ['a', 'b'], region: null, schools: ['3'], level: 5, role: 'Teacher' })
    expect(withAttributes({ sub: 'u1' }, { ids: '7' }, parseMapping('ids[]=params.ids'))).toEqual({ sub: 'u1', ids: ['7'] })
  })
})

it('hands out Cube tokens only when it can sign them for a person', () => {
  const litellm = { LITELLM_URL: 'http://l', LITELLM_TOKEN: 'k', LITELLM_MODEL: 'm', LITELLM_CUBE_SERVER: 'Other', LITELLM_CUBE_TOKEN_HEADER: 'X-Cube-Token' }
  expect(loadConfig({ ...env, ...litellm }).litellm).toMatchObject({ cubeServer: 'Other', cubeTokenHeader: 'x-cube-token', servers: ['Other'] })
  expect(() => loadConfig({ ...env, ...litellm, CUBE_API_SECRET: '', CUBE_API_TOKEN: 't' })).toThrow(/sign the token/)
  expect(() => loadConfig({ ...env, ...litellm, LITELLM_CUBE_SERVER: '' })).toThrow(/needs LITELLM_CUBE_SERVER/)
  expect(() => loadConfig({ ...env, ...litellm, LITELLM_CUBE_TOKEN_HEADER: 'Authorization' })).toThrow(/cannot be/)
})
it('counts the rows of either query format', () => {
  expect(countRows('{"rows":[1,2]}')).toBe(2)
  expect(countRows([{ type: 'text', text: '{"data":{"cube":[1]}}' }])).toBe(1)
  expect(countRows('Something else')).toBeUndefined()
})

describe('models and prices', () => {
  const info = { mode: 'chat', input_cost_per_token: 2, output_cost_per_token: 10, cache_read_input_token_cost: 0.5, cache_creation_input_token_cost: 3, cache_creation_input_token_cost_above_1hr: 4 }
  const models = readModels([{ model_name: 'b', model_info: info }, { model_name: 'a', model_info: {} }, { model_name: 'b', model_info: {} }, { model_name: 'e', model_info: { mode: 'embedding' } }], 'b')
  it('lists chat models once, the default first, and always the default', () => {
    expect([...models.keys()]).toEqual(['b', 'a'])
    expect([...readModels([], 'x').keys()]).toEqual(['x'])
  })
  it('prices cached tokens apart, and gives no price when it has none', () => {
    expect(costOf({ input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, cache_creation: { ephemeral_1h_input_tokens: 1 } }, models.get('b'))).toBe(2 + 10 + 1 + 6 + 4)
    expect(costOf({ input_tokens: 1, output_tokens: 1 }, models.get('a'))).toBeUndefined()
  })
  it('drops thinking for another model, and keeps the rest', () => {
    const thinking = { type: 'thinking' as const, thinking: '', signature: 's' }, text = { type: 'text' as const, text: 'Hi' }
    expect(withoutThinking([{ role: 'user', content: 'Q' }, { role: 'assistant', content: [thinking, text] }]))
      .toEqual([{ role: 'user', content: 'Q' }, { role: 'assistant', content: [text] }])
  })
})

describe('playground', () => {
  const cube = { CUBE_API_URL: 'http://cube:4000', CUBE_API_SECRET: 's' }

  it('needs no sign-in settings, and ignores the real ones', () => {
    const c = loadConfig(playgroundEnv({ ...cube, SESSION_SECRET: env.SESSION_SECRET, OIDC_ISSUER: 'https://id.example.com', SSO_ASSUME_URL: 'https://id.example.com/{id}', OPA_URL: 'https://opa.example.com', OPA_PATH: 'a', ALLOWED_GROUPS: 'staff' }))
    expect(c).toMatchObject({ opa: null, adminGroups: ['admin'], sso: { allowedGroups: [], assumeUrl: undefined } })
    expect(c.sso.issuer).not.toContain('example.com')
    expect(c.session.secret).not.toBe(env.SESSION_SECRET)
  })
  it('refuses a public address', () => {
    for (const APP_URL of ['https://monitor.example.com', 'http://localhost.example.com', 'nonsense']) expect(() => playgroundEnv({ ...cube, APP_URL })).toThrow(/--playground has no real sign-in/)
  })

  const serve = async (people?: typeof PEOPLE) => {
    const app = createApp(loadConfig(playgroundEnv(cube)), undefined, null, people)
    const server = app.listen(0, '127.0.0.1')
    await new Promise(done => server.once('listening', done))
    const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    return { at, as: (id: string, origin = 'http://localhost:4100') => fetch(`${at}/auth/playground/${id}`, { method: 'POST', headers: { origin } }), close: () => server.close() }
  }
  it('signs in as a built-in person, from its own page only', async () => {
    const { at, as, close } = await serve(PEOPLE)
    try {
      const res = await as('ben')
      expect(res.status).toBe(204)
      const me = await (await fetch(`${at}/api/me`, { headers: { cookie: res.headers.getSetCookie()[0]!.split(';')[0]! } })).json()
      expect(me.securityContext).toMatchObject({ sub: 'ben', groups: ['store_manager'], store_ids: ['1', '2'] })
      expect((await as('nobody')).status).toBe(404)
      expect((await as('ada', 'https://evil.example')).status).toBe(403)
      expect((await fetch(`${at}/api/me`)).status).toBe(401)
    } finally { close() }
  })
  it('works under any local address, but not from another page', async () => {
    const { at, as, close } = await serve(PEOPLE)
    try {
      expect((await as('ada', at)).status).toBe(204)
      expect((await as('ada', 'http://127.0.0.1:1')).status).toBe(403)
    } finally { close() }
    expect(isOwnLocalPage('http://localhost:5000', 'localhost:5000')).toBe(true)
    // A site that points its own name at this computer.
    expect(isOwnLocalPage('http://evil.example:4100', 'evil.example:4100')).toBe(false)
    expect(isOwnLocalPage(undefined, 'localhost:4100')).toBe(false)
  })
  it('has no built-in people without the flag', async () => {
    const { at, as, close } = await serve()
    try {
      expect((await as('ada', at)).status).toBe(403)
      const res = await as('ada')
      expect(res.headers.getSetCookie()).toEqual([])
      expect(res.status).toBe(404)
      expect(await (await fetch(`${at}/api/sign-in`)).json()).not.toHaveProperty('people')
    } finally { close() }
  })
})
