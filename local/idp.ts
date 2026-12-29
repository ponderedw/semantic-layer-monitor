/** A stand-in for a sign-in provider, with `groups` and `params` claims. Local use only. */
import express from 'express'
import { Provider } from 'oidc-provider'

const PORT = Number(process.env.PORT ?? 4400)
const APP_URL = process.env.APP_URL ?? 'http://localhost:4100'
const ISSUER = `http://localhost:${PORT}/oidc`

const PEOPLE: Record<string, { name: string; note: string; groups: string[]; params: Record<string, string> }> = {
  dana: { name: 'Dana Admin', note: 'District admin, every school', groups: ['district_admin'], params: {} },
  sam: { name: 'Sam Staff', note: 'Lakeview Academy only', groups: ['school_staff'], params: { school_ids: '3' } },
  lee: { name: 'Lee Leader', note: 'Riverside High and Oak Street Middle', groups: ['school_staff'], params: { school_ids: '1;2' } },
  alex: { name: 'Alex New', note: 'School staff with no school set', groups: ['school_staff'], params: {} },
  kim: { name: 'Kim Outside', note: 'Not assigned to this app, so refused', groups: [], params: {} },
}

const provider = new Provider(ISSUER, {
  clients: [{
    client_id: 'semantic-layer-monitor', client_secret: 'local-only-client-secret',
    redirect_uris: [`${APP_URL}/auth/callback`],
    token_endpoint_auth_method: process.env.TOKEN_AUTH === 'basic' ? 'client_secret_basic' : 'client_secret_post',
  }],
  scopes: ['openid', 'profile', 'email', 'groups', 'params'],
  claims: { openid: ['sub'], profile: ['name'], email: ['email'], groups: ['groups'], params: ['params'] },
  conformIdTokenClaims: false,
  cookies: { keys: ['local-only'] },
  features: { devInteractions: { enabled: false } },
  interactions: { url: (_ctx, i) => `/pick/${i.uid}` },
  findAccount: (_ctx, id) => {
    const p = PEOPLE[id]
    return p && { accountId: id, claims: () => ({ sub: id, name: p.name, email: `${id}@school.example`, groups: p.groups, params: p.params }) }
  },
  // Skip the consent screen.
  loadExistingGrant: async ctx => {
    const grant = new ctx.oidc.provider.Grant({ clientId: ctx.oidc.client!.clientId, accountId: ctx.oidc.session!.accountId! })
    grant.addOIDCScope('openid profile email groups params')
    await grant.save()
    return grant
  },
})
provider.on('server_error', (_ctx, err) => console.error(err))

const app = express()
app.get('/pick/:uid', (req, res) => {
  res.send(`<!doctype html><title>Local sign-in</title><body style="font:16px system-ui;max-width:28rem;margin:4rem auto">
    <h1 style="font-size:1.25rem">Local sign-in</h1><p>Choose who to sign in as.</p>
    ${Object.entries(PEOPLE).map(([id, p]) => `<form method="post" action="/pick/${req.params.uid}/${id}"><button id="${id}" style="font:inherit;width:100%;text-align:left;padding:.75rem;margin:.25rem 0">${p.name}<br><small>${p.note}</small></button></form>`).join('')}`)
})
app.post('/pick/:uid/:id', (req, res) => provider.interactionFinished(req, res, req.params.id === 'kim' ? { error: 'access_denied', error_description: 'End-user does not have access to this application' } : { login: { accountId: req.params.id, remember: false } }))
app.use('/oidc', provider.callback())
app.listen(PORT, process.env.HOST ?? '127.0.0.1', () => console.log(`Local sign-in on ${ISSUER}`))
