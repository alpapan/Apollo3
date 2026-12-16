import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'

import type { DecodedJWT, JWTPayload } from '@apollo-annotation/shared'
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { JwtService } from '@nestjs/jwt'
import type { Request, Response } from 'express'

import { PluginsService } from '../plugins/plugins.service.js'
import { CreateUserDto } from '../users/dto/create-user.dto.js'
import {
  UsersService,
  isPendingUser,
  normalizeEmail,
} from '../users/users.service.js'
import {
  GUEST_USER_EMAIL,
  GUEST_USER_NAME,
  ROOT_USER_EMAIL,
  ROOT_USER_NAME,
} from '../utils/constants.js'
import { Role } from '../utils/role/role.enum.js'

import { OidcService } from './oidc/oidc.service.js'

/**
 * Result of an OAuth login. If the user was authenticated but is not allowed
 * to log in, `error` is sent back to the client in the redirect instead of a
 * token.
 */
export type OAuthLoginResult = { token: string } | { error: string }

interface ConfigValues {
  URL: string
  ALLOWED_REDIRECT_ORIGINS?: string
  ALLOW_GUEST_USER: boolean
  ALLOW_ROOT_USER: boolean
  DEFAULT_NEW_USER_ROLE: Role
  ROOT_USER_PASSWORD?: string
  ROOT_USER_PASSWORD_FILE?: string
  INITIAL_ADMIN_EMAIL?: string
  ONLY_ALLOW_APPROVED_USERS: boolean
  CURATORIUM_EXCHANGE_SECRET: string
}

const ALLOWED_EXCHANGE_ROLES: ReadonlySet<Role> = new Set([
  Role.Admin,
  Role.User,
  Role.ReadOnly,
])
const REPLAY_TTL_MS = 120_000
const REPLAY_CAPACITY = 1000
const CLOCK_TOLERANCE_SECONDS = 5
const PURGE_PURPOSE = 'purge'
// The Apollo email of a Curatorium account: its ORCID iD at this domain.
const CURATORIUM_USER_EMAIL =
  /^\d{4}-\d{4}-\d{4}-\d{3}[\dX]@apollo\.curatorium\.local$/

interface PurgeJwtPayload {
  purpose?: unknown
  email?: unknown
  jti?: unknown
  exp?: unknown
}

interface InnerJwtPayload {
  username: string
  email: string
  role: string
  id1_kid: string
  id1_boot_id: string
  jti: string
  iat: number
  exp: number
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

export interface AuthHandlerRedirect {
  url: string
}

export interface AuthHandlerUser {
  name: string
  email: string
}

export interface CustomAuthHandler {
  message: string
  needsPopup: boolean
  handler: (
    request: Request,
    redirectUri?: string,
  ) => Promise<AuthHandlerRedirect | AuthHandlerUser>
}

function sha256(value: string) {
  return crypto.createHash('sha256').update(value).digest()
}

/**
 * Compares two secrets in constant time. Their SHA-256 digests are compared, so
 * the inputs may differ in length.
 */
function isSameSecret(given: string, expected: string) {
  return crypto.timingSafeEqual(sha256(given), sha256(expected))
}

@Injectable()
export class AuthenticationService {
  private readonly logger = new Logger(AuthenticationService.name)
  private defaultNewUserRole: Role
  private readonly allowedRedirectOrigins: Set<string>
  private readonly rootPassword: string | undefined

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService<ConfigValues, true>,
    private readonly pluginsService: PluginsService,
    private readonly oidcService: OidcService,
  ) {
    this.defaultNewUserRole = configService.get('DEFAULT_NEW_USER_ROLE', {
      infer: true,
    })
    this.allowedRedirectOrigins = new Set(
      (configService.get('ALLOWED_REDIRECT_ORIGINS', { infer: true }) ?? '')
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean)
        .map((origin) => new URL(origin).origin),
    )
    this.allowedRedirectOrigins.add(
      new URL(configService.get('URL', { infer: true })).origin,
    )
    this.rootPassword = this.readRootPassword()
  }

  /**
   * The ROOT user's password: ROOT_USER_PASSWORD, or the trimmed content of
   * ROOT_USER_PASSWORD_FILE. Neither is read unless ALLOW_ROOT_USER is true.
   *
   * @throws Error when the password file cannot be read.
   */
  private readRootPassword() {
    if (!this.configService.get('ALLOW_ROOT_USER', { infer: true })) {
      return
    }
    const password = this.configService.get('ROOT_USER_PASSWORD', {
      infer: true,
    })
    if (password) {
      return password
    }
    const file = this.configService.get('ROOT_USER_PASSWORD_FILE', {
      infer: true,
    })
    return file ? readFileSync(file, 'utf8').trim() : undefined
  }

  /**
   * Make sure a login redirect URI is somewhere we trust with the user's
   * token: Apollo itself, an origin in ALLOWED_REDIRECT_ORIGINS, or this
   * computer (e.g. JBrowse Desktop or a local development server)
   */
  assertAllowedRedirectUri(redirectUri: string) {
    let url: URL
    try {
      url = new URL(redirectUri)
    } catch {
      throw new BadRequestException(`Invalid redirect_uri "${redirectUri}"`)
    }
    const isLoopback =
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      LOOPBACK_HOSTNAMES.has(url.hostname)
    if (!isLoopback && !this.allowedRedirectOrigins.has(url.origin)) {
      throw new BadRequestException(
        `redirect_uri origin "${url.origin}" is not allowed, add it to ALLOWED_REDIRECT_ORIGINS to allow it`,
      )
    }
  }

  /**
   * Run a login from an OAuth redirect, returning login denials as an error
   * so they can be passed back to the client instead of showing a raw error
   * page in the login popup
   */
  async oauthLogIn(name: string, email: string): Promise<OAuthLoginResult> {
    try {
      return await this.logIn(name, email)
    } catch (error) {
      if (error instanceof ForbiddenException) {
        return { error: error.message }
      }
      throw error
    }
  }

  /**
   * Get the URL to send the user to after logging in, with their token added
   */
  getTokenRedirectUrl(redirectUri: string, token: string) {
    return this.getLoginRedirectUrl(redirectUri, { token })
  }

  /**
   * Get the URL to send the user to after logging in, with their token or
   * login error added
   */
  getLoginRedirectUrl(redirectUri: string, result: OAuthLoginResult) {
    this.assertAllowedRedirectUri(redirectUri)
    const url = new URL(redirectUri)
    const searchParams = new URLSearchParams(
      'token' in result
        ? { access_token: result.token }
        : { error: result.error },
    )
    url.search = searchParams.toString()
    return url.toString()
  }

  getLoginTypes() {
    const defaultAuthTypes = new Map<string, CustomAuthHandler>()
    const customAuthTypes = this.pluginsService.evaluateExtensionPoint(
      'Apollo-RegisterCustomAuth',
      defaultAuthTypes,
    )
    const loginTypes: { name: string; needsPopup: boolean; message: string }[] =
      []
    for (const [name, { needsPopup, message }] of customAuthTypes) {
      if (this.oidcService.has(name)) {
        this.logger.warn(
          `Custom login type "${name}" is ignored because an OIDC provider with the same name is configured`,
        )
        continue
      }
      loginTypes.push({ name, message, needsPopup })
    }
    for (const { name, displayName } of this.oidcService.list()) {
      loginTypes.push({
        name,
        message: `Sign in with ${displayName}`,
        needsPopup: true,
      })
    }
    const allowGuestUser = this.configService.get('ALLOW_GUEST_USER', {
      infer: true,
    })
    if (allowGuestUser) {
      loginTypes.push({
        name: 'guest',
        message: 'Continue as Guest',
        needsPopup: false,
      })
    }
    return loginTypes
  }

  /**
   * Log in as a guest
   * @returns Return either token with HttpResponse status 'HttpStatus.OK' OR null with 'HttpStatus.UNAUTHORIZED'
   */
  async guestLogin() {
    const allowGuestUser = this.configService.get('ALLOW_GUEST_USER', {
      infer: true,
    })
    if (allowGuestUser) {
      return this.logIn(GUEST_USER_NAME, GUEST_USER_EMAIL)
    }
    throw new UnauthorizedException('Guest users are not allowed')
  }

  async fallbackLogin(
    id: string,
    request: Request,
    response: Response,
    redirectUri?: string,
    state?: string,
  ) {
    const defaultAuthTypes = new Map<string, CustomAuthHandler>()
    const customAuthTypes = this.pluginsService.evaluateExtensionPoint(
      'Apollo-RegisterCustomAuth',
      defaultAuthTypes,
    )
    const customAuth = customAuthTypes.get(id)
    if (!customAuth) {
      throw new UnauthorizedException('Unknown authentication type')
    }
    let result: AuthHandlerRedirect | AuthHandlerUser
    try {
      result = await customAuth.handler(request, redirectUri)
    } catch (error) {
      throw new UnauthorizedException(error)
    }
    if ('url' in result) {
      response.redirect(result.url)
      return result
    }
    if ('name' in result && 'email' in result) {
      if (customAuth.needsPopup && state) {
        const logInResult = await this.oauthLogIn(result.name, result.email)
        const { redirect_uri } = JSON.parse(state) as { redirect_uri: string }
        response.redirect(this.getLoginRedirectUrl(redirect_uri, logInResult))
        return logInResult
      }
      return this.logIn(result.name, result.email)
    }
    throw new UnauthorizedException('Malformed authentication handler response')
  }

  async rootLogin(password: string) {
    const allowRootUser = this.configService.get('ALLOW_ROOT_USER', {
      infer: true,
    })
    if (!allowRootUser) {
      throw new UnauthorizedException('Root user is not allowed')
    }
    if (!this.rootPassword) {
      this.logger.error(
        'ALLOW_ROOT_USER is true, but no ROOT_USER_PASSWORD or ROOT_USER_PASSWORD_FILE was provided',
      )
      throw new UnauthorizedException('Root user is not configured')
    }
    if (
      typeof password === 'string' &&
      isSameSecret(password, this.rootPassword)
    ) {
      return this.logIn(ROOT_USER_NAME, ROOT_USER_EMAIL)
    }
    throw new UnauthorizedException('Invalid password for ROOT user')
  }

  /**
   * Log in, creating the user if this is their first time logging in
   * @param name - User's display name
   * @param email - User's email
   * @returns Return token with HttpResponse status 'HttpStatus.OK'
   * @throws ForbiddenException if the user is not allowed to log in
   */
  async logIn(name: string, email: string) {
    const isRootUser = name === ROOT_USER_NAME && email === ROOT_USER_EMAIL
    if (!isRootUser) {
      await this.checkInitialAdminHasLoggedIn(email)
    }
    // Find user from Mongo
    let user = await this.usersService.findByEmail(email)
    if (!user) {
      const onlyAllowApprovedUsers = this.configService.get(
        'ONLY_ALLOW_APPROVED_USERS',
        { infer: true },
      )
      if (onlyAllowApprovedUsers && !isRootUser) {
        this.logger.log(`Login denied for unapproved user (${email})`)
        throw new ForbiddenException(
          `${email} has not been approved to use this Apollo server. Please contact an administrator.`,
        )
      }
      const newUser: CreateUserDto = {
        email,
        username: name,
        role: isRootUser ? Role.Admin : await this.getNewUserRole(),
      }
      this.logger.log(
        `First time login for "${newUser.username}" (${newUser.email})`,
      )
      user = await this.usersService.addNew(newUser)
    } else if (isPendingUser(user)) {
      this.logger.log(`First time login for pre-approved "${name}" (${email})`)
      user =
        (await this.usersService.completePendingUser(
          user._id.toString(),
          name,
        )) ?? user
    }
    this.logger.debug(`User found in Mongo: ${JSON.stringify(user)}`)
    return this.mintTokenForUser({
      username: user.username ?? name,
      email: user.email,
      role: user.role as Role,
      id: user.id,
    })
  }

  private mintTokenForUser(
    user: { username: string; email: string; role: Role; id: string },
    opts?: { expSeconds?: number },
  ) {
    const payload: JWTPayload = {
      username: user.username,
      email: user.email,
      role: user.role,
      id: user.id,
    }
    const signOptions =
      opts?.expSeconds == null ? {} : { expiresIn: opts.expSeconds }
    const returnToken = this.jwtService.sign(payload, signOptions)
    this.logger.debug(`User "${user.username}" has logged in`)
    return { token: returnToken }
  }

  /**
   * Issue a new token with the user's current role, so a user whose role has
   * changed (e.g. an admin gave them access) doesn't have to log in again. The
   * new token expires when the old one would have, so refreshing can't keep a
   * login alive forever.
   * @param user - The user from the request's (already verified) token
   */
  async refreshToken(user: Partial<DecodedJWT>) {
    const { exp, id } = user
    if (!id || !exp) {
      throw new UnauthorizedException('Not logged in')
    }
    const currentUser = await this.usersService.findById(id)
    if (!currentUser) {
      throw new UnauthorizedException('User no longer exists')
    }
    const payload: JWTPayload = {
      username: currentUser.username ?? user.username ?? '',
      email: currentUser.email,
      role: currentUser.role,
      id: currentUser.id,
    }
    const expiresIn = exp - Math.floor(Date.now() / 1000)
    return { token: this.jwtService.sign(payload, { expiresIn }) }
  }

  /**
   * If INITIAL_ADMIN_EMAIL is set, nobody else can log in until that user has
   * logged in for the first time
   */
  private async checkInitialAdminHasLoggedIn(email: string) {
    const initialAdminEmail = this.configService.get('INITIAL_ADMIN_EMAIL', {
      infer: true,
    })
    if (
      !initialAdminEmail ||
      normalizeEmail(email) === normalizeEmail(initialAdminEmail)
    ) {
      return
    }
    const initialAdmin = await this.usersService.findByEmail(initialAdminEmail)
    if (!initialAdmin || isPendingUser(initialAdmin)) {
      this.logger.log(
        `Login denied for ${email}, initial admin has not logged in yet`,
      )
      throw new ForbiddenException(
        'This Apollo server is waiting for its administrator to log in for the first time. Please try again later.',
      )
    }
  }

  /**
   * If INITIAL_ADMIN_EMAIL is not set and there is not a non-guest and
   * non-root admin yet, the 1st user to log in will be made an admin.
   * Otherwise new users get the default role.
   */
  private async getNewUserRole() {
    const initialAdminEmail = this.configService.get('INITIAL_ADMIN_EMAIL', {
      infer: true,
    })
    if (initialAdminEmail || (await this.usersService.hasActiveAdmin())) {
      return this.defaultNewUserRole
    }
    return Role.Admin
  }

  private readonly seenJtis = new Map<string, number>()

  /**
   * Exchange a curatorium-backend-signed HS256 JWT for an Apollo-minted
   * HS256 JWT. The inner JWT carries ORCID, role, and id1 tracking claims.
   * There is no first-user-becomes-admin fallback: the role is derived by
   * curatorium-backend from the person's Curatorium roles and is applied to
   * the stored user on every exchange, up or down.
   */
  async exchangeCuratoriumToken(innerJwt: string) {
    const secret = this.configService.get('CURATORIUM_EXCHANGE_SECRET', {
      infer: true,
    })
    let payload: InnerJwtPayload
    try {
      payload = this.jwtService.verify<InnerJwtPayload>(innerJwt, {
        secret,
        algorithms: ['HS256'],
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
      })
    } catch {
      throw new UnauthorizedException('Invalid exchange token')
    }

    // A signature proves who signed the token, not that it carries the claims
    // the exchange depends on: without exp it never expires, without jti it
    // escapes the replay record, and without email it names no user.
    const claims: Partial<Record<keyof InnerJwtPayload, unknown>> = payload
    if (
      !isNonEmptyString(claims.email) ||
      !isNonEmptyString(claims.username) ||
      !isNonEmptyString(claims.jti) ||
      typeof claims.exp !== 'number'
    ) {
      throw new UnauthorizedException('Invalid exchange token')
    }

    // Rejected before the replay record is touched: a token that can never be
    // accepted must not take a slot there, or enough of them would push
    // accepted tokens out of the record and let those be replayed.
    if (!ALLOWED_EXCHANGE_ROLES.has(payload.role as Role)) {
      throw new UnauthorizedException(`Unknown role: ${payload.role}`)
    }
    const role = payload.role as Role

    this.recordJti(payload.jti)

    let user = await this.usersService.findByEmail(payload.email)
    if (user && isPendingUser(user)) {
      // A user pre-approved in Apollo (AddUserChange or INITIAL_ADMIN_EMAIL)
      // who has not signed in yet takes Curatorium's username here; the role
      // below is Curatorium's too, so Apollo's pre-approval decides neither.
      user =
        (await this.usersService.completePendingUser(
          user.id,
          payload.username,
        )) ?? user
    }
    if (user) {
      // The role sent is applied on every exchange, up or down, so Apollo's
      // stored role follows curatorium-backend's derivation at each sign-in.
      const shouldResync =
        (user.role as Role) !== role ||
        user.lastId1Kid !== payload.id1_kid ||
        user.lastId1BootId !== payload.id1_boot_id
      if (shouldResync) {
        const updated = await this.usersService.updateRoleAndTracking(
          user.id,
          role,
          payload.id1_kid,
          payload.id1_boot_id,
        )
        if (updated) {
          user = updated
        }
      }
    } else {
      // Race: two concurrent token-exchange calls for a not-yet-created
      // user both reach this branch. Catch the duplicate-key error from
      // the loser and refetch - the winner has just created the row.
      try {
        user = await this.usersService.addNew({
          username: payload.username,
          email: payload.email,
          role,
        })
      } catch (error: unknown) {
        const code = (error as { code?: number } | null)?.code
        if (code === 11_000) {
          user = await this.usersService.findByEmail(payload.email)
          if (!user) {
            throw error
          }
        } else {
          throw error
        }
      }
      await this.usersService.updateRoleAndTracking(
        user.id,
        role,
        payload.id1_kid,
        payload.id1_boot_id,
      )
    }

    const expSeconds = Math.max(1, payload.exp - Math.floor(Date.now() / 1000))
    return this.mintTokenForUser(
      {
        username: user.username ?? payload.username,
        email: user.email,
        role: user.role as Role,
        id: user.id,
      },
      { expSeconds },
    )
  }

  /**
   * Delete the Apollo user of a purged Curatorium account. The token is an
   * HS256 JWT signed by curatorium-backend with CURATORIUM_EXCHANGE_SECRET,
   * carrying purpose 'purge', the user's Apollo email, a fresh jti and an exp.
   * Only an email of the form <orcid>\@apollo.curatorium.local is accepted, so
   * the root, guest and any non-Curatorium user can never be named. Answers
   * 'absent' for a user that is not stored, so a repeated purge succeeds.
   */
  async purgeCuratoriumUser(purgeJwt: string) {
    const secret = this.configService.get('CURATORIUM_EXCHANGE_SECRET', {
      infer: true,
    })
    let payload: PurgeJwtPayload
    try {
      payload = this.jwtService.verify<PurgeJwtPayload>(purgeJwt, {
        secret,
        algorithms: ['HS256'],
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
      })
    } catch {
      throw new UnauthorizedException('Invalid purge token')
    }

    // Rejected before the replay record is touched, as in the exchange.
    if (
      payload.purpose !== PURGE_PURPOSE ||
      typeof payload.jti !== 'string' ||
      payload.jti === '' ||
      typeof payload.exp !== 'number'
    ) {
      throw new UnauthorizedException('Invalid purge token')
    }
    if (
      typeof payload.email !== 'string' ||
      !CURATORIUM_USER_EMAIL.test(payload.email)
    ) {
      throw new UnauthorizedException('Purge refused for this email')
    }

    this.recordJti(payload.jti)

    const deleted = await this.usersService.deleteByEmail(payload.email)
    const status = deleted === null ? 'absent' : 'deleted'
    this.logger.log(`Purge of "${payload.email}": ${status}`)
    return { status }
  }

  /**
   * Replay defence shared by the exchange and the purge: TTL purge, then
   * size-cap (FIFO), then check + record. Relies on `Map` insertion-order
   * iteration (ES6 guarantee) for FIFO: oldest entry first, so we can break on
   * the first non-expired entry.
   */
  private recordJti(jti: string) {
    const now = Date.now()
    for (const [seenJti, storedAt] of this.seenJtis) {
      if (now - storedAt <= REPLAY_TTL_MS) {
        break
      }
      this.seenJtis.delete(seenJti)
    }
    if (this.seenJtis.has(jti)) {
      throw new UnauthorizedException('Token replay')
    }
    while (this.seenJtis.size >= REPLAY_CAPACITY) {
      // Narrow Map.keys().next().value (typed as `any` under tseslint's
      // strict-type-checked) to string | undefined so the delete below
      // doesn't trip `no-unsafe-argument`.
      const oldest: string | undefined = this.seenJtis.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.seenJtis.delete(oldest)
    }
    this.seenJtis.set(jti, now)
  }
}
