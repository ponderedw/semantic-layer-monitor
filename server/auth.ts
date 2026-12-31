import type { NextFunction, Request, Response } from 'express'
import { Router } from 'express'
import { getIronSession, type SessionOptions } from 'iron-session'
import * as oidc from 'openid-client'
import type { Access, AccessControl } from './access.ts'
import type { Claims } from './attributes.ts'
import type { Config } from './config.ts'
import type { Person } from './playground.ts'

interface Session {
  /** Who the person is, and the attributes their sign-in brought. */
  user?: Claims
  /** Why this person could not even sign in. Only while an admin views as them. */
  refused?: string
  /** The admin who signed out to view as this person. */
  viewedBy?: Admin
  /** Absolute end of the session, so activity cannot stretch old attributes. */
  expiresAt?: number
}
interface Admin { sub: string; name: string }
interface Handshake {
  state?: string; nonce?: string; verifier?: string; returnTo?: string
  /** An admin signs in as someone they assumed at the provider. */
  viewAs?: { id: string; by: Admin }
  /** Nobody but the person with this ID may come back: an admin who quits viewing as someone else. */
  only?: string
}

declare global {
  namespace Express { interface Locals {
    user: Claims; access: Access; context: Claims
    viewedBy?: Admin
    refusedAtSignIn: boolean
  } }
}

export const nameOf = (user: Claims) => String(user.name ?? user.email ?? user.sub)

export const inGroups = (context: Claims, allowed: string[]) =>
  allowed.length === 0 || (context.groups as string[]).some(g => allowed.includes(g))

/** Unlike for the other groups, nobody is an admin until ADMIN_GROUPS says so. */
export const isAdmin = (config: Pick<Config, 'adminGroups'>, context: Claims) => config.adminGroups.length > 0 && inGroups(context, config.adminGroups)

/** Open to people without access, to see why they have none. */
const ALWAYS = ['/me', '/my-security']

/** Only paths on this site: blocks `//evil.com`, `/\evil.com` and absolute URLs. */
export const safeReturnTo = (v: unknown): string =>
  typeof v === 'string' && /^\/(?![/\\])[^\\\s]*$/.test(v) ? v : '/'

const isLoopback = (host: string) => host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost')

/** With `people`, the playground: visitors pick one of them, and no provider is involved. */
export function createAuth(config: Config, control: AccessControl, people?: Person[]) {
  const secure = config.appUrl.startsWith('https:')
  const cookie = (name: string, ttl: number): SessionOptions => ({
    cookieName: name, password: config.session.secret, ttl,
    cookieOptions: { secure, httpOnly: true, sameSite: 'lax', path: '/' },
  })
  const sessionOf = (req: Request, res: Response) =>
    getIronSession<Session>(req, res, cookie('slm_session', config.session.seconds))
  const handshakeOf = (req: Request, res: Response) =>
    getIronSession<Handshake>(req, res, cookie('slm_signin', 600))

  let discovered: Promise<oidc.Configuration> | undefined
  /** Discovery is lazy and retried, so the app starts even while the provider is down. */
  const provider = () => {
    const issuer = new URL(config.sso.issuer)
    const { clientId, clientSecret, tokenAuth } = config.sso
    discovered ??= oidc.discovery(
      issuer, clientId, undefined,
      tokenAuth === 'none' ? oidc.None() : tokenAuth === 'basic' ? oidc.ClientSecretBasic(clientSecret) : oidc.ClientSecretPost(clientSecret),
      issuer.protocol === 'http:' && isLoopback(issuer.hostname) ? { execute: [oidc.allowInsecureRequests] } : {},
    ).catch(err => { discovered = undefined; throw err })
    return discovered
  }

  const check = async (user: Claims) => {
    const access = await control.accessOf(user)
    return { ...access, denied: access.denied ?? (inGroups(access.context, config.sso.allowedGroups) ? undefined : 'Your account is not in a group that can use this monitor.') }
  }
  const isOpen = (session: Session): session is Session & { user: Claims } =>
    session.user !== undefined && session.expiresAt !== undefined && session.expiresAt > Date.now()

  const router = Router()
  type Problem = 'failed' | 'forbidden' | 'unavailable' | 'no_app' | 'too_large' | 'still_assumed' | 'wrong_person'
  const fail = (res: Response, code: Problem, only?: string) =>
    res.redirect(`/?${new URLSearchParams({ signin: code, ...(only ? { only } : {}) })}`)
  const idIn = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 200) || undefined : undefined)

  if (people) {
    router.get('/auth/login', (_req, res) => res.redirect('/'))
    router.post('/auth/playground/:id', async (req, res) => {
      const person = people.find(p => p.id === req.params.id)
      if (!person) return void res.status(404).json({ error: 'There is no such person in the playground.' })
      const found = await control.userFrom(person.claims)
      if ('denied' in found) return void res.status(403).json({ error: found.denied })
      const session = await sessionOf(req, res)
      Object.assign(session, { user: found.user, refused: undefined, viewedBy: undefined, expiresAt: Date.now() + config.session.seconds * 1000 })
      await session.save()
      res.status(204).end()
    })
  }

  /**
   * With `viewAs`, an admin who assumed that person at the provider is signed out here, and signs in as them:
   * the provider vouches for the assumed person. With `only`, the admin signs out of that and in as themselves.
   */
  router.get('/auth/login', async (req, res) => {
    const id = config.sso.assumeUrl ? idIn(req.query.viewAs) : undefined
    let op: oidc.Configuration
    try { op = await provider() } catch (err) {
      console.error('SSO discovery failed:', err)
      return fail(res, 'unavailable')
    }
    let viewAs: Handshake['viewAs']
    if (id) {
      const session = await sessionOf(req, res)
      const access = isOpen(session) && !session.viewedBy ? await check(session.user).catch(() => null) : null
      if (!access || access.denied !== undefined || !isAdmin(config, access.context)) return res.redirect('/')
      viewAs = { id, by: { sub: String(session.user!.sub), name: nameOf(session.user!) } }
      session.destroy()
    }
    const verifier = oidc.randomPKCECodeVerifier()
    const hs = await handshakeOf(req, res)
    hs.verifier = verifier
    hs.state = oidc.randomState()
    hs.nonce = oidc.randomNonce()
    hs.viewAs = viewAs
    hs.only = idIn(req.query.only)
    hs.returnTo = safeReturnTo(req.query.returnTo)
    await hs.save()
    res.redirect(oidc.buildAuthorizationUrl(op, {
      redirect_uri: `${config.appUrl}/auth/callback`,
      scope: config.sso.scopes,
      state: hs.state,
      nonce: hs.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
    }).href)
  })

  router.get('/auth/callback', async (req, res) => {
    const hs = await handshakeOf(req, res)
    const { state, nonce, verifier, returnTo, viewAs, only } = hs
    hs.destroy()
    if (!state || !nonce || !verifier) return fail(res, 'failed')

    const signIn = async (user: Claims, refused?: string, to = safeReturnTo(returnTo)) => {
      const viewedBy = viewAs && user.sub === viewAs.id ? viewAs.by : undefined
      try {
        const session = await sessionOf(req, res)
        Object.assign(session, { user, refused, viewedBy, expiresAt: Date.now() + config.session.seconds * 1000 })
        await session.save()
      } catch (err) {
        // Usually hundreds of groups: a cookie holds about 3 KB.
        console.error('Could not store the session:', err)
        return fail(res, 'too_large')
      }
      if (viewedBy) console.log(`${viewedBy.name} (${viewedBy.sub}) started viewing as ${nameOf(user)} (${user.sub})${refused === undefined ? '' : `, who is refused: ${refused}`}`)
      res.redirect(to)
    }

    let claims: Claims
    try {
      const op = await provider()
      const tokens = await oidc.authorizationCodeGrant(op, new URL(req.originalUrl, config.appUrl), {
        pkceCodeVerifier: verifier, expectedState: state, expectedNonce: nonce, idTokenExpected: true,
      })
      const idToken = tokens.claims()!
      const userInfo = op.serverMetadata().userinfo_endpoint
        ? await oidc.fetchUserInfo(op, tokens.access_token, idToken.sub).catch(err => {
            console.warn('UserInfo request failed, using the ID token only:', err.message)
            return {}
          })
        : {}
      claims = { ...userInfo, ...idToken }
    } catch (err) {
      if (err instanceof oidc.AuthorizationResponseError && err.error === 'access_denied') {
        const reason = err.error_description ?? err.error
        // The provider names nobody when it refuses, so all that is known is the ID the admin asked for.
        if (viewAs) return signIn({ sub: viewAs.id, groups: [] }, `${config.sso.label} answered: ${reason}`)
        console.warn(`The sign-in provider refused someone: ${reason}`)
        return only ? fail(res, 'still_assumed', only) : fail(res, 'no_app')
      }
      console.error('Sign-in failed:', err)
      return fail(res, 'failed')
    }
    if (only && claims.sub !== only) return fail(res, 'still_assumed', only)
    // Without assuming anyone, the provider signs the admin in as themselves again.
    const notAssumed = viewAs && claims.sub === viewAs.by.sub && viewAs.id !== viewAs.by.sub
    if (viewAs && claims.sub !== viewAs.id && !notAssumed) return fail(res, 'wrong_person', viewAs.by.sub)

    let user: Claims
    try {
      const found = await control.userFrom(claims)
      if ('denied' in found) return viewAs && !notAssumed ? signIn({ sub: viewAs.id, name: claims.name, email: claims.email, groups: [] }, found.denied) : fail(res, 'forbidden')
      user = found.user
    } catch (err) {
      console.error('Reading the attributes failed:', err)
      return fail(res, 'failed')
    }
    await signIn(user, undefined, notAssumed ? `/?${new URLSearchParams({ viewas: 'not_assumed', id: viewAs!.id })}` : undefined)
  })

  router.post('/auth/logout', async (req, res) => {
    (await sessionOf(req, res)).destroy()
    res.status(204).end()
  })

  const requireUser = async (req: Request, res: Response, next: NextFunction) => {
    const session = await sessionOf(req, res)
    if (!isOpen(session)) {
      res.status(401).json({ error: 'Sign in to continue.' })
      return
    }
    const { user, refused, viewedBy } = session
    const access: Access = refused !== undefined ? { context: user, denied: refused } : await check(user)
    if (access.denied !== undefined && !ALWAYS.includes(req.path)) {
      res.status(403).json({ error: access.denied })
      return
    }
    Object.assign(res.locals, { user, access, context: access.context, viewedBy, refusedAtSignIn: refused !== undefined })
    next()
  }

  return { router, requireUser, check }
}
