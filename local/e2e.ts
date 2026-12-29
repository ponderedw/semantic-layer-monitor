/**
 * Drives the built monitor in a real browser against the local Cube and stand-in sign-in.
 * The assistant goes through a real LiteLLM container to a fake model API.
 * Needs `docker compose up -d --build --wait` and `npm run build`. Uses installed Chrome.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { chromium, type Browser, type Page } from 'playwright'

// Its own ports, so it can run beside the compose stack.
const APP = 'http://localhost:4110'
const IDP = 'http://localhost:4410/oidc'
// A second monitor, set up by local/e2e_config.py and with access decided by OPA.
const APP2 = 'http://localhost:4111'
const IDP2 = 'http://localhost:4411/oidc'
const SHOTS = 'local/.shots'
mkdirSync(SHOTS, { recursive: true })

/** Plays the Anthropic API: first asks for a query, then repeats the rows it was given. */
const aiRequests: any[] = []
const ai = createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw)
  aiRequests.push(body)
  const last = body.messages.at(-1)
  const result = Array.isArray(last.content) && last.content.find((b: any) => b.type === 'tool_result')
  const rows = result && JSON.parse(typeof result.content === 'string' ? result.content : result.content[0].text).rows
  const block = result ? { type: 'text', text: '' } : { type: 'tool_use', id: `toolu_${aiRequests.length}`, name: body.tools.find((t: any) => t.name.endsWith('run_query')).name, input: {} }
  const delta = result
    ? { type: 'text_delta', text: `Schools: **${rows.map((r: any) => `${r['Schools.name']} ${r['Students.count']}`).join(', ')}**` }
    : { type: 'input_json_delta', partial_json: JSON.stringify({ measures: ['Students.count'], dimensions: ['Schools.name'] }) }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const e of [
    { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: result ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
  res.end()
}).listen(4500)

/** Plays OPA: narrows Dana to one school, and has no rule for staff without a school. */
const opaRequests: any[] = []
const opa = createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const send = (result: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ result })) }
  if (req.url === '/v1/data/authz/overview') return send({ roles: { Teacher: ['school_staff'], Principal: ['school_staff', 'leaders'], District: ['district_admin'] } })
  const { user } = JSON.parse(raw).input
  opaRequests.push({ url: req.url, token: req.headers.authorization, user })
  const groups = user.role === 'district_admin' ? ['school_staff', 'monitor_admin'] : ['school_staff']
  send(user.role === 'district_admin' || user.school_ids
    ? { comment: '', result: { groups, school_ids: user.school_ids?.split(';') ?? ['3'] } }
    : { comment: 'No school is set for you.' })
}).listen(4501)

const children: ChildProcess[] = []
const start = (args: string[], env: Record<string, string> = {}) =>
  children.push(spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'inherit'] }))

async function until(url: string) {
  for (let i = 0; i < 200; i++) {
    if (await fetch(url).then(r => r.ok, () => false)) return
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error(`${url} did not come up`)
}

async function signIn(browser: Browser, who: string, path = '/', app = APP, label = 'Local sign-in') {
  const context = await browser.newContext({ viewport: { width: 1360, height: 820 } })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  page.on('pageerror', e => { throw e })
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('401')) console.error(`[${who}]`, m.text()) })
  await page.goto(app + path)
  await page.getByRole('link', { name: `Sign in with ${label}` }).click()
  await page.locator(`#${who}`).click()
  await page.getByRole('banner').waitFor()
  if (app === APP) await page.getByRole('complementary').first().waitFor()
  return page
}
const post = (page: Page, path: string, data: unknown) => page.request.post(APP + path, { data, headers: { origin: APP } })
const BY_SCHOOL = { measures: ['Students.count'], dimensions: ['Schools.name'] }
const schools = async (page: Page) => (await (await post(page, '/api/query', BY_SCHOOL)).json()).rows?.map((r: any) => r['Schools.name']).sort()

const checks: Record<string, (b: Browser) => Promise<void>> = {
  async 'admin builds a query by dragging'(b) {
    const page = await signIn(b, 'dana')
    const tree = page.getByLabel('Data model')
    await tree.getByRole('button', { name: /^Attendance/ }).click()
    const drag = async (member: string, shelf: string) => {
      const from = (await tree.getByRole('button', { name: new RegExp(` ${member}( key)?$`) }).first().boundingBox())!
      const to = (await page.getByRole('group', { name: shelf, exact: true }).boundingBox())!
      await page.mouse.move(from.x + 40, from.y + 10)
      await page.mouse.down()
      await page.mouse.move(from.x + 80, from.y + 30, { steps: 4 })
      await page.mouse.move(to.x + 400, to.y + to.height / 2, { steps: 8 })
      if (member === 'day') await page.screenshot({ path: `${SHOTS}/drag.png` })
      await page.mouse.up()
      // The drag library ignores clicks for 50 ms after a drop.
      await page.waitForTimeout(100)
    }
    await drag('absences', 'Measure')
    await drag('day', 'Group by')
    await tree.getByRole('button', { name: /^Schools/ }).click()
    await tree.getByRole('button', { name: / region$/ }).click()
    await page.getByRole('button', { name: 'Run query' }).click()
    await page.getByRole('status').filter({ hasText: '8 rows' }).waitFor()
    await page.screenshot({ path: `${SHOTS}/table.png` })
    await page.getByRole('tab', { name: 'Chart' }).click()
    await page.locator('.recharts-line').nth(1).waitFor()
    await page.screenshot({ path: `${SHOTS}/chart.png` })
    await page.getByRole('tab', { name: 'SQL' }).click()
    await page.getByText('date_trunc').first().waitFor()
    await page.getByRole('tab', { name: 'Source' }).click()
    await page.getByText('cubes/schools.yml').waitFor()
    await page.screenshot({ path: `${SHOTS}/source.png` })
    // The address carries the query, so a reload runs it again.
    await page.reload()
    await page.getByRole('status').filter({ hasText: '8 rows' }).waitFor()
    assert.deepEqual(await schools(page), ['Hillcrest High', 'Lakeview Academy', 'Oak Street Middle', 'Riverside High'])
  },
  async 'the info button describes a cube and a view'(b) {
    const page = await signIn(b, 'dana')
    await page.getByRole('button', { name: 'About Enrollments' }).click()
    const about = page.getByRole('dialog')
    await about.getByText('Mean final score, 0 to 100').waitFor()
    const rules = about.getByRole('listitem')
    await rules.filter({ hasText: 'district_admin' }).getByText('All rows').waitFor()
    await rules.filter({ hasText: 'Without a group' }).getByText(/Refused|No rows/).waitFor()
    await about.getByText('${CUBE}.final_score < 60').waitFor()
    await page.waitForTimeout(200)
    await page.screenshot({ path: `${SHOTS}/about.png` })
    await about.getByLabel('Search members of Enrollments').fill('failing')
    assert.equal(await about.getByText('average_score').count(), 0)
    await about.getByRole('button', { name: 'Students', exact: true }).click()
    await about.getByRole('heading', { name: 'Students', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await about.waitFor({ state: 'detached' })
    await page.getByRole('button', { name: 'About StudentPerformance' }).click()
    await about.getByText('From Courses.title').waitFor()
    await page.mouse.click(100, 400)
    await about.waitFor({ state: 'detached' })
  },
  async 'a sort never outlives its column unseen'(b) {
    const page = await signIn(b, 'dana', `/?q=${encodeURIComponent(JSON.stringify({ measures: ['Students.count'], dimensions: ['Schools.name'] }))}`)
    await page.getByRole('status').filter({ hasText: '4 rows' }).waitFor()
    await page.getByRole('button', { name: 'Remove Schools.name' }).click()
    await page.getByRole('status').filter({ hasText: 'Changed since the last run' }).waitFor()
    assert.ok(await page.getByRole('columnheader', { name: 'Name' }).getByRole('button').isDisabled())
    // A view joins to nothing, so its sort is dropped. One from a joined cube is shown.
    const open = (by: string) => page.goto(`${APP}/?q=${encodeURIComponent(JSON.stringify({ measures: ['Students.count'], dimensions: ['Schools.name'], order: [[by, 'asc']] }))}`)
    await open('StudentPerformance.count')
    await page.getByRole('status').filter({ hasText: '4 rows' }).waitFor()
    await open('Schools.region')
    await page.getByText('sorted by Schools.region, lowest first').waitFor()
    await page.getByRole('button', { name: 'Remove sort by Schools.region' }).click()
    await page.getByRole('button', { name: 'Run query' }).click()
    await page.getByRole('status').filter({ hasText: '4 rows' }).waitFor()
  },
  async 'chart options change the chart'(b) {
    const page = await signIn(b, 'dana', `/?q=${encodeURIComponent(JSON.stringify({
      measures: ['Enrollments.count', 'Enrollments.average_score'], dimensions: ['Courses.department', 'Schools.name'],
    }))}`)
    await page.getByRole('status').filter({ hasText: 'rows' }).waitFor()
    await page.getByRole('tab', { name: 'Chart' }).click()
    const tools = page.getByRole('group', { name: 'Chart options' })
    const shot = async (name: string) => { await page.waitForTimeout(150); await page.screenshot({ path: `${SHOTS}/chart-${name}.png` }) }
    await tools.getByLabel('Groups').selectOption('stacked')
    await page.getByText('does not add up').waitFor()
    await tools.getByLabel('Type').selectOption('columns')
    await shot('stacked')
    await tools.getByLabel('Groups').selectOption('share')
    await page.getByText('100%', { exact: true }).waitFor()
    await tools.getByLabel('Type').selectOption('area')
    await page.locator('.recharts-area').first().waitFor()
    await shot('area')
    await tools.getByLabel('Average Score').uncheck()
    assert.equal(await page.locator('figure').count(), 1)
    await tools.getByLabel('Along the axis').selectOption({ index: 1 })
    await page.getByRole('tab', { name: 'Table' }).click()
    await page.getByRole('tab', { name: 'Chart' }).click()
    assert.equal(await tools.getByLabel('Type').inputValue(), 'area', 'options survive switching tabs')
    await tools.getByRole('button', { name: 'Reset' }).click()
    assert.equal(await page.locator('figure').count(), 2)

    await page.goto(`${APP}/?q=${encodeURIComponent(JSON.stringify({ measures: ['Enrollments.count', 'Enrollments.failing_count'], dimensions: ['Courses.department'] }))}`)
    await page.getByRole('status').filter({ hasText: 'rows' }).waitFor()
    await page.getByRole('tab', { name: 'Chart' }).click()
    await tools.getByLabel('Type').selectOption('pie')
    await page.locator('.recharts-pie-sector').first().waitFor()
    await shot('pie')
    await tools.getByLabel('Type').selectOption('columns')
    await tools.getByLabel('One chart').check()
    await tools.getByLabel('Values').check()
    await page.locator('.value-label').first().waitFor()
    await shot('together')
  },
  async 'the side columns can be resized'(b) {
    const page = await signIn(b, 'dana')
    const check = async (label: string, column: string, by: number, expected: number) => {
      const handle = page.getByRole('separator', { name: label })
      const width = async () => Math.round((await page.getByLabel(column, { exact: true }).boundingBox())!.width)
      const box = (await handle.boundingBox())!
      await page.mouse.move(box.x + box.width / 2, 400)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width / 2 + by, 420, { steps: 5 })
      await page.mouse.up()
      assert.ok(Math.abs(await width() - expected) <= 1, `${column} is ${await width()} wide`)
      return { handle, width }
    }
    await check('Width of the cube list', 'Data model', 150, 438)
    await page.screenshot({ path: `${SHOTS}/resized.png` })
    await page.reload()
    const { handle, width } = await check('Width of the cube list', 'Data model', 50, 488)
    await handle.press('ArrowLeft')
    assert.ok(Math.abs(await width() - 468) <= 1)
    await handle.dblclick()
    assert.equal(await width(), 288)
    await page.getByRole('link', { name: 'Key map' }).click()
    await check('Width of the key panel', 'Keys', -100, 440)
  },
  async 'key map follows a cube'(b) {
    const page = await signIn(b, 'dana', '/map')
    await page.locator('.react-flow__edge').nth(3).waitFor({ state: 'attached' })
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${SHOTS}/map.png` })
    assert.equal(await page.locator('.react-flow__edge').count(), 4)
    await page.locator('.card', { hasText: 'Students' }).first().click()
    await page.getByLabel('Keys').getByText('Enrollments.student_id = Students.id').waitFor()
    await page.getByLabel('Show views').check()
    await page.locator('.card.view').waitFor()
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${SHOTS}/map-selected.png` })
  },
  async 'staff see their school only, in queries and in chat'(b) {
    const page = await signIn(b, 'sam')
    assert.deepEqual(await schools(page), ['Lakeview Academy'])
    const meta = JSON.stringify(await (await page.request.get(`${APP}/api/model`)).json())
    assert.ok(!meta.includes('Students.full_name'), 'a member hidden by policy must not be listed')
    const denied = await post(page, '/api/query', { dimensions: ['Students.full_name'] })
    assert.ok(!denied.ok(), 'a member hidden by policy must not be queryable')
    await page.getByRole('button', { name: 'Sam Staff' }).click()
    await page.getByText('school_ids').waitFor()
    await page.screenshot({ path: `${SHOTS}/access.png` })
    await page.keyboard.press('Escape')

    await page.getByRole('link', { name: 'Ask' }).click()
    for (const n of [1, 2]) {
      await page.getByLabel('Your question').fill('How many students are in each school?')
      await page.keyboard.press('Enter')
      await page.locator('article.assistant strong', { hasText: 'Lakeview Academy 180' }).nth(n - 1).waitFor()
    }
    assert.ok(!(await page.locator('.thread').innerText()).includes('Riverside'))
    await page.screenshot({ path: `${SHOTS}/ask.png` })
    const roles = aiRequests.filter(r => JSON.stringify(r.messages).includes('in each school')).at(-1).messages.map((m: any) => m.role).join()
    assert.equal(roles, 'user,assistant,user,assistant,user,assistant,user', 'the whole conversation is replayed')
    assert.equal(aiRequests[0].thread, undefined)
    await page.getByRole('button', { name: 'Open in Explore' }).first().click()
    await page.getByRole('cell', { name: 'Lakeview Academy' }).waitFor()
  },
  async 'a list attribute covers several schools'(b) {
    const page = await signIn(b, 'lee')
    assert.deepEqual(await schools(page), ['Oak Street Middle', 'Riverside High'])
    // At the same time as Sam, through the same LiteLLM key: identities must not mix.
    await page.getByRole('link', { name: 'Ask' }).click()
    for (let n = 0; n < 4; n++) {
      await page.getByLabel('Your question').fill('Count students by school')
      await page.keyboard.press('Enter')
      const answer = page.locator('article.assistant strong').nth(n)
      await answer.waitFor()
      const said = await answer.innerText()
      assert.ok(said.includes('Riverside High 240') && said.includes('Oak Street Middle 120') && !said.includes('Lakeview'), said)
    }
  },
  async 'a missing attribute shows nothing'(b) {
    const page = await signIn(b, 'alex')
    for (const path of ['/api/query', '/api/sql']) {
      const res = await post(page, path, { measures: ['Enrollments.count', 'Schools.count'] })
      assert.equal(res.status(), 400)
      assert.match((await res.json()).error, /Your account has no value for the rule/)
    }
  },
  async 'a Python file and OPA decide access'(b) {
    const page = await signIn(b, 'dana', '/', APP2, 'Test Login')
    await page.getByRole('complementary').first().waitFor()
    const res = await page.request.post(`${APP2}/api/query`, { data: BY_SCHOOL, headers: { origin: APP2 } })
    assert.deepEqual((await res.json()).rows.map((r: any) => r['Schools.name']), ['Lakeview Academy'])
    await page.getByRole('link', { name: 'My Security' }).click()
    await page.getByRole('heading', { name: 'OPA decided' }).waitFor()
    await page.getByRole('heading', { name: 'Test Login sent' }).waitFor()
    await page.getByText('not sent').first().waitFor()
    await page.getByRole('heading', { name: 'Cube receives' }).waitFor()
    await page.screenshot({ path: `${SHOTS}/security-opa.png` })
    const asked = opaRequests.filter(r => r.user.email === 'dana@school.example')
    assert.deepEqual([asked[0].url, asked[0].token], ['/v1/data/authz/permissions', 'Bearer opa-token'])
  },
  async 'the assistant works without a Cube server in LiteLLM, as the person asking'(b) {
    const page = await signIn(b, 'lee', '/', APP2, 'Test Login')
    await page.getByRole('link', { name: 'Ask' }).click()
    await page.getByLabel('Your question').fill('Pupils per school?')
    await page.keyboard.press('Enter')
    const answer = page.locator('article.assistant strong').first()
    await answer.waitFor()
    const said = await answer.innerText()
    assert.ok(said.includes('Riverside') && said.includes('Oak Street') && !said.includes('Lakeview'), said)
    // The groups in the info panel come from OPA.
    const rules = await (await page.request.get(`${APP2}/api/cubes/Schools/security`)).json()
    assert.deepEqual(rules.groups.map((g: any) => g.group), ['district_admin', 'leaders', 'school_staff', null])
    assert.match(JSON.stringify(rules.groups[2]), /id = \{school_ids\}/)
    await page.getByRole('link', { name: 'Explore' }).click()
    await page.getByRole('button', { name: 'About Students' }).click()
    await page.getByRole('dialog').getByRole('listitem').filter({ hasText: 'school_staff' }).getByText('Hidden: full_name').waitFor()
  },
  async 'each answer shows its model, price, time and tool calls'(b) {
    const page = await signIn(b, 'sam')
    await page.getByRole('link', { name: 'Ask' }).click()
    assert.equal(await page.getByRole('button', { name: 'Try other attributes' }).count(), 0)
    const ask = async () => { await page.getByLabel('Your question').fill('Pupils?'); await page.keyboard.press('Enter') }
    await ask()
    const answer = page.locator('article.assistant')
    // Two replies, each with one token in and one out.
    await answer.first().locator('footer').getByText('$6.00').waitFor()
    await answer.first().locator('footer').getByText('assistant', { exact: true }).waitFor()
    const call = answer.first().locator('details')
    assert.equal(await call.getByText('Input').isVisible(), false, 'closed at first')
    await call.getByText('1 row').click()
    await call.getByText('"Students.count"').first().waitFor()
    await call.getByText('"Schools.name": "Lakeview Academy"').waitFor()
    await page.screenshot({ path: `${SHOTS}/tool-call.png` })
    await page.getByLabel('Model', { exact: true }).selectOption('second')
    await ask()
    await answer.nth(1).locator('footer').getByText('$14.00').waitFor()
    await answer.nth(1).locator('footer').getByText('second', { exact: true }).waitFor()
    const post2 = (data: object) => post(page, '/api/chat', { text: 'x', ...data })
    assert.equal((await post2({ model: 'nope' })).status(), 400)
    assert.equal((await post2({ attributes: { school_ids: '1' } })).status(), 403, 'only admins may try attributes')
    assert.equal((await post(page, '/api/chat/access', { attributes: { school_ids: '1' } })).status(), 403)
  },
  async 'an admin tries other attributes in the chat, and OPA decides'(b) {
    const page = await signIn(b, 'dana', '/', APP2, 'Test Login')
    await page.getByRole('link', { name: 'Ask' }).click()
    const answer = page.locator('article.assistant')
    await page.getByLabel('Your question').fill('Pupils per school?')
    await page.keyboard.press('Enter')
    await answer.first().getByText('Lakeview Academy 180').first().waitFor()

    await page.getByRole('button', { name: 'Try other attributes' }).click()
    const form = page.getByRole('form', { name: 'Try other attributes' })
    await form.getByLabel('role').selectOption('school_staff')
    await form.getByRole('button', { name: 'Use these values' }).click()
    await form.getByText('No school is set for you.').waitFor()
    await form.getByLabel('school_ids').fill('1;2')
    await page.screenshot({ path: `${SHOTS}/try.png` })
    await form.getByRole('button', { name: 'Use these values' }).click()
    await page.getByText('Cube receives groups school_staff, school_ids 1, 2').waitFor()
    await answer.first().getByRole('button', { name: 'Ask again' }).click()
    await answer.nth(1).locator('strong', { hasText: 'Riverside High' }).waitFor()
    assert.ok(!(await answer.nth(1).innerText()).includes('Lakeview'))
    await answer.nth(1).locator('footer').getByText('as groups school_staff').waitFor()
    await page.getByText('New conversation').first().waitFor()
    await page.screenshot({ path: `${SHOTS}/trying.png` })

    // Nothing else changes, and who they are cannot be changed.
    const data = await (await page.request.post(`${APP2}/api/query`, { data: BY_SCHOOL, headers: { origin: APP2 } })).json()
    assert.deepEqual(data.rows.map((r: any) => r['Schools.name']), ['Lakeview Academy'])
    for (const attributes of [{ sub: 'x' }, { groups: 'district_admin' }]) {
      assert.equal((await page.request.post(`${APP2}/api/chat`, { data: { text: 'x', attributes }, headers: { origin: APP2 } })).status(), 400)
    }
    await page.getByRole('button', { name: 'Back to my own' }).click()
    await answer.first().getByRole('button', { name: 'Ask again' }).click()
    await answer.nth(2).locator('strong', { hasText: 'Lakeview Academy' }).waitFor()
  },
  async 'only admins see what is defined in OPA'(b) {
    const [admin, staff] = await Promise.all([signIn(b, 'dana', '/', APP2, 'Test Login'), signIn(b, 'sam', '/security', APP2, 'Test Login')])
    await admin.getByRole('link', { name: 'Security', exact: true }).click()
    await admin.getByRole('cell', { name: 'school_staff, leaders' }).waitFor()
    await admin.getByText('Nothing is defined.').waitFor()
    await admin.getByLabel('Find').fill('teach')
    await admin.getByText('1 of 3').waitFor()
    assert.equal(await admin.getByRole('rowheader', { name: 'Principal' }).count(), 0)
    await staff.getByText('Only admins can see this page.').waitFor()
    assert.equal(await staff.getByRole('link', { name: 'Security', exact: true }).count(), 0)
    assert.equal((await staff.request.get(`${APP2}/api/security`)).status(), 403)
    // Without ADMIN_GROUPS nobody is an admin.
    assert.equal((await (await signIn(b, 'dana')).request.get(`${APP}/api/security`)).status(), 403)
  },
  async 'only an admin can view as someone else, and can always quit'(b) {
    const [page, staff] = await Promise.all([signIn(b, 'dana', '/', APP2, 'Test Login'), signIn(b, 'sam', '/', APP2, 'Test Login')])
    const names = async () => (await (await page.request.post(`${APP2}/api/query`, { data: BY_SCHOOL, headers: { origin: APP2 } })).json()).rows?.map((r: any) => r['Schools.name']).sort()
    // The stand-in provider remembers who signed in. Forgetting that is how this test assumes another person, or reverts.
    const become = async (who: string, click: () => Promise<void>) => {
      for (const c of await page.context().cookies(IDP2)) if (c.name.startsWith('_')) await page.context().clearCookies({ name: c.name })
      await click()
      await page.locator(`#${who}`).click()
    }
    const pressQuit = () => page.getByRole('button', { name: 'Quit view as' }).click()
    const continueAs = async (id: string) => {
      await page.getByLabel('Test Login ID').fill(id)
      assert.equal(await page.getByRole('link', { name: 'Open this person in Test Login' }).getAttribute('href'), `http://localhost:4411/users/${id}/edit`)
      await page.getByRole('link', { name: 'Continue as this person' }).click()
    }
    const open = () => page.getByRole('button', { name: 'View as…' }).click()
    const isDana = async () => {
      await page.getByRole('link', { name: 'Security', exact: true }).waitFor()
      assert.deepEqual(await names(), ['Lakeview Academy'])
      assert.equal(await page.getByRole('button', { name: 'Quit view as' }).count(), 0)
    }
    // Nobody assumed: signed in as themselves again.
    await open()
    await continueAs('lee')
    await page.getByText('signed you in as yourself').waitFor()
    await page.screenshot({ path: `${SHOTS}/view-as.png` })
    await isDana()
    // Assumed one person, asked for another: signed out.
    await become('sam', () => continueAs('lee'))
    await page.getByText('a different person than the one you entered').waitFor()
    assert.equal((await page.request.get(`${APP2}/api/me`)).status(), 401)
    await become('dana', () => page.getByRole('link', { name: 'Sign in with' }).click())
    await isDana()

    // Not assigned to the app: the permission error.
    await open()
    await become('kim', () => continueAs('kim'))
    await page.getByText('You do not have permission to use this monitor').waitFor()
    await page.getByText('End-user does not have access to this application').waitFor()
    await page.getByText('Viewing as Test Login ID kim').waitFor()
    assert.equal(await page.getByRole('link', { name: 'Explore' }).count(), 0)
    assert.equal((await page.request.get(`${APP2}/api/model`)).status(), 403)
    await page.screenshot({ path: `${SHOTS}/view-as-no-app.png` })
    await become('dana', pressQuit)
    await isDana()

    await open()
    await become('lee', () => continueAs('lee'))
    await page.getByText('Viewing as Lee Leader').waitFor()
    assert.deepEqual(await names(), ['Oak Street Middle', 'Riverside High'])
    assert.equal(await page.getByRole('link', { name: 'Security', exact: true }).count(), 0)
    assert.equal((await page.request.get(`${APP2}/api/security`)).status(), 403)
    await page.getByRole('complementary').first().waitFor()
    await page.screenshot({ path: `${SHOTS}/viewing-as.png` })
    // Quit without reverting: signed out, and not back in as Lee.
    await pressQuit()
    await page.getByText('Choose Stop being them there.').waitFor()
    assert.equal((await page.request.get(`${APP2}/api/me`)).status(), 401)
    await page.screenshot({ path: `${SHOTS}/still-assumed.png` })
    await page.getByRole('link', { name: 'Sign in with' }).click()
    await page.getByText('Choose Stop being them there.').waitFor()
    await become('dana', () => page.getByRole('link', { name: 'Sign in with' }).click())
    await isDana()

    await open()
    await become('alex', () => continueAs('alex'))
    await page.getByText('No school is set for you.').first().waitFor()
    await become('dana', pressQuit)
    await isDana()

    // Not an admin: no button, and the address behind it does nothing.
    assert.equal(await staff.getByRole('button', { name: 'View as…' }).count(), 0)
    await staff.goto(`${APP2}/auth/login?viewAs=sam`)
    assert.match(staff.url(), /4111\/$/)
    const me = await (await staff.request.get(`${APP2}/api/me`)).json()
    assert.deepEqual([me.user.sub, me.viewingAs, me.viewAsUrl], ['sam', undefined, undefined])
  },
  async 'someone OPA refuses sees why, and nothing else'(b) {
    const page = await signIn(b, 'alex', '/', APP2, 'Test Login')
    await page.getByText('No school is set for you.').first().waitFor()
    assert.equal(await page.getByRole('link', { name: 'Explore' }).count(), 0)
    await page.screenshot({ path: `${SHOTS}/security-denied.png` })
    for (const path of ['/api/model', '/api/security', '/api/query', '/api/sql']) {
      const res = path === '/api/model' || path === '/api/security' ? await page.request.get(APP2 + path) : await page.request.post(APP2 + path, { data: BY_SCHOOL, headers: { origin: APP2 } })
      assert.equal(res.status(), 403, path)
    }
  },
  async 'requests without a session or from another site are refused'(b) {
    assert.equal((await fetch(`${APP}/api/model`)).status, 401)
    const mcp = (headers: Record<string, string>) => fetch(`${APP}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_query', arguments: { measures: ['Courses.count'] } } }),
    })
    assert.equal((await mcp({ authorization: 'Bearer forged' })).status, 401)
    assert.match(await (await mcp({})).text(), /does not say who it is for/)
    assert.equal((await fetch(`${APP}/api/query`, { method: 'POST', headers: { origin: 'https://evil.example' } })).status, 403)
    assert.equal((await fetch(`${APP}/auth/callback?code=x&state=y`, { redirect: 'manual' })).headers.get('location'), '/?signin=failed')
    const context = await b.newContext({ viewport: { width: 390, height: 800 } })
    const page = await context.newPage()
    await page.goto(`${APP}/?signin=forbidden`)
    await page.getByRole('alert').waitFor()
    await page.getByRole('link', { name: 'Sign in with Local sign-in' }).waitFor()
    await page.screenshot({ path: `${SHOTS}/sign-in.png` })
  },
}

const LITELLM = 'slm-e2e-litellm'
// The sample's LiteLLM with a second model, and prices that are easy to check: $1 for each token in, $2 for each out.
const LITELLM_CONFIG = `${process.cwd()}/${SHOTS}/litellm.yaml`
writeFileSync(LITELLM_CONFIG, readFileSync('local/litellm/config.yaml', 'utf8').replace('      model: os.environ/CHAT_MODEL\n', `$&    model_info: { mode: chat, input_cost_per_token: 1, output_cost_per_token: 2 }
  - model_name: second
    litellm_params:
      model: os.environ/CHAT_MODEL
    model_info: { mode: chat, input_cost_per_token: 3, output_cost_per_token: 4 }
`))
let failed = 0
try {
  execFileSync('docker', ['run', '-d', '--rm', '--name', LITELLM, '-p', '127.0.0.1:4420:4000', '--add-host', 'host.docker.internal:host-gateway',
    '-v', `${LITELLM_CONFIG}:/app/config.yaml:ro`, '-e', 'LITELLM_MASTER_KEY=sk-e2e',
    '-e', 'CUBE_MCP_URL=http://host.docker.internal:4110/mcp', '-e', 'CHAT_MODEL=anthropic/claude-opus-5-6',
    '-e', 'ANTHROPIC_API_KEY=fake', '-e', 'ANTHROPIC_API_BASE=http://host.docker.internal:4500',
    'ghcr.io/berriai/litellm:v1.104.0', '--config', '/app/config.yaml', '--port', '4000'], { stdio: ['ignore', 'ignore', 'inherit'] })
  start(['--import', 'tsx', 'local/idp.ts'], { PORT: '4410', APP_URL: APP })
  start(['dist/server/index.js'], {
    PORT: '4110', APP_URL: APP, SESSION_SECRET: 'e2e-only-secret-e2e-only-secret-e2e', CUBE_API_URL: 'http://localhost:4000',
    CUBE_API_SECRET: 'local-only-cube-secret-do-not-reuse', CUBE_MODEL_PATH: 'local/cube/model', OIDC_ISSUER: IDP,
    OIDC_CLIENT_ID: 'semantic-layer-monitor', OIDC_CLIENT_SECRET: 'local-only-client-secret', SECURITY_CONTEXT_MAP: 'school_ids[]=params.school_ids',
    SSO_LABEL: 'Local sign-in', OIDC_SCOPES: 'openid profile email groups params',
    LITELLM_URL: 'http://localhost:4420', LITELLM_TOKEN: 'sk-e2e', LITELLM_MODEL: 'assistant',
  })
  start(['--import', 'tsx', 'local/idp.ts'], { PORT: '4411', APP_URL: APP2, TOKEN_AUTH: 'basic' })
  start(['dist/server/index.js'], {
    PORT: '4111', APP_URL: APP2, SESSION_SECRET: 'e2e-only-secret-e2e-only-secret-e2e', CUBE_API_URL: 'http://localhost:4000',
    CUBE_API_SECRET: 'local-only-cube-secret-do-not-reuse', CUBE_MODEL_PATH: 'local/cube/model',
    MONITOR_CONFIG: 'local/e2e_config.py', TEST_ISSUER: IDP2, TEST_OPA: 'http://localhost:4501', ADMIN_GROUPS: 'monitor_admin',
    // No Cube server in LiteLLM: the monitor runs the Cube tools itself.
    LITELLM_URL: 'http://localhost:4420', LITELLM_TOKEN: 'sk-e2e', LITELLM_MODEL: 'assistant', LITELLM_CUBE_SERVER: '',
  })
  await Promise.all([until(`${APP2}/healthz`), until(`${IDP2}/.well-known/openid-configuration`), until(`${APP}/healthz`), until(`${IDP}/.well-known/openid-configuration`), until('http://localhost:4000/readyz'), until('http://localhost:4420/health/liveliness')])
  const browser = await chromium.launch({ channel: 'chrome' })
  await Promise.all(Object.entries(checks).map(async ([name, check]) => {
    try { await check(browser); console.log(`ok    ${name}`) } catch (err) { failed++; console.error(`FAIL  ${name}\n${(err as Error).stack}`) }
  }))
  await browser.close()
} finally {
  children.forEach(c => c.kill())
  if (failed) console.error(execFileSync('docker', ['logs', '--tail', '40', LITELLM], { encoding: 'utf8' }))
  execFileSync('docker', ['rm', '-f', LITELLM], { stdio: 'ignore' })
  opa.close()
  opa.closeAllConnections()
  ai.close()
  ai.closeAllConnections()
}
process.exit(failed ? 1 : 0)
