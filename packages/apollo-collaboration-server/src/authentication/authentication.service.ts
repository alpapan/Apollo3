/* eslint-disable @typescript-eslint/no-unnecessary-condition */
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import fs from 'node:fs/promises'

import type { JWTPayload } from '@apollo-annotation/shared'
import {
  BadRequestException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { JwtService } from '@nestjs/jwt'
import type { Request, Response } from 'express'
import type { Profile as GoogleProfile } from 'passport-google-oauth20'

import { PluginsService } from '../plugins/plugins.service.js'
import { CreateUserDto } from '../users/dto/create-user.dto.js'
import { UsersService } from '../users/users.service.js'
import {
  GUEST_USER_EMAIL,
  GUEST_USER_NAME,
  ROOT_USER_EMAIL,
} from '../utils/constants.js'
import { Role } from '../utils/role/role.enum.js'
import type { Profile as MicrosoftProfile } from '../utils/strategies/microsoft.strategy.js'

export interface RequestWithUserToken extends Request {
  user: { token: string }
}

interface ConfigValues {
  MICROSOFT_CLIENT_ID?: string
  MICROSOFT_CLIENT_ID_FILE?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_ID_FILE?: string
  ALLOW_GUEST_USER: boolean
  DEFAULT_NEW_USER_ROLE: Role
  ALLOW_ROOT_USER: boolean
  ROOT_USER_PASSWORD?: string
  ROOT_USER_PASSWORD_FILE?: string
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

const ROOT_USER_NAME = 'root'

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
  private readonly rootPassword: string | undefined

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService<ConfigValues, true>,
    private readonly pluginsService: PluginsService,
  ) {
    this.defaultNewUserRole = configService.get('DEFAULT_NEW_USER_ROLE', {
      infer: true,
    })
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

  handleRedirect(req: RequestWithUserToken) {
    if (!req.user) {
      throw new BadRequestException()
    }

    const { redirect_uri } = (
      req.authInfo as { state: { redirect_uri: string } }
    ).state
    const url = new URL(redirect_uri)
    const searchParams = new URLSearchParams({ access_token: req.user.token })
    url.search = searchParams.toString()
    return { url: url.toString() }
  }

  async getLoginTypes() {
    const defaultAuthTypes = new Map<string, CustomAuthHandler>()
    const customAuthTypes = this.pluginsService.evaluateExtensionPoint(
      'Apollo-RegisterCustomAuth',
      defaultAuthTypes,
    )
    const loginTypes: { name: string; needsPopup: boolean; message: string }[] =
      []
    for (const [name, { needsPopup, message }] of customAuthTypes) {
      loginTypes.push({ name, message, needsPopup })
    }
    let microsoftClientID = this.configService.get('MICROSOFT_CLIENT_ID', {
      infer: true,
    })
    if (!microsoftClientID) {
      const clientIDFile = this.configService.get('MICROSOFT_CLIENT_ID_FILE', {
        infer: true,
      })
      microsoftClientID =
        clientIDFile && (await fs.readFile(clientIDFile, 'utf8'))
      microsoftClientID = microsoftClientID?.trim()
    }
    let googleClientID = this.configService.get('GOOGLE_CLIENT_ID', {
      infer: true,
    })
    if (!googleClientID) {
      const clientIDFile = this.configService.get('GOOGLE_CLIENT_ID_FILE', {
        infer: true,
      })
      googleClientID = clientIDFile && (await fs.readFile(clientIDFile, 'utf8'))
      googleClientID = googleClientID?.trim()
    }
    const allowGuestUser = this.configService.get('ALLOW_GUEST_USER', {
      infer: true,
    })
    if (microsoftClientID) {
      loginTypes.push({
        name: 'microsoft',
        message: 'Sign in with Microsoft',
        needsPopup: true,
      })
    }
    if (googleClientID) {
      loginTypes.push({
        name: 'google',
        message: 'Sign in with Google',
        needsPopup: true,
      })
    }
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
   * Log in with google
   * @param profile - profile
   * @returns Return either token with HttpResponse status 'HttpStatus.OK' OR null with 'HttpStatus.UNAUTHORIZED'
   */
  async googleLogin(profile: GoogleProfile) {
    if (!profile._json.email) {
      throw new UnauthorizedException('No email provided')
    }
    const { email, name } = profile._json
    return this.logIn(name ?? 'N/A', email)
  }

  /**
   * Log in with microsoft
   * @param profile - profile
   * @returns Return either token with HttpResponse status 'HttpStatus.OK' OR null with 'HttpStatus.UNAUTHORIZED'
   */
  async microsoftLogin(profile: MicrosoftProfile) {
    const [email] = profile.emails
    if (!email) {
      throw new UnauthorizedException('No email provided')
    }
    const { displayName } = profile
    return this.logIn(displayName, email.value)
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
      const logInResult = await this.logIn(result.name, result.email)
      if (customAuth.needsPopup && state) {
        const { redirect_uri } = JSON.parse(state) as { redirect_uri: string }
        const url = new URL(redirect_uri)
        const searchParams = new URLSearchParams({
          access_token: logInResult.token,
        })
        url.search = searchParams.toString()
        response.redirect(url.toString())
      }
      return logInResult
    }
    throw new UnauthorizedException('Malformed authentication handler response')
  }

  async rootLogin(password: string) {
    const allowRootUser = this.configService.get('ALLOW_ROOT_USER', {
      infer: true,
    })
    if (
      allowRootUser &&
      this.rootPassword &&
      typeof password === 'string' &&
      isSameSecret(password, this.rootPassword)
    ) {
      return this.logIn(ROOT_USER_NAME, ROOT_USER_EMAIL)
    }
    throw new UnauthorizedException('Invalid password for ROOT user')
  }

  /**
   * Log in
   * @param name - User's display name
   * @param email - User's email
   * @returns Return token with HttpResponse status 'HttpStatus.OK'
   */
  async logIn(name: string, email: string) {
    // Find user from Mongo
    let user = await this.usersService.findByEmail(email)
    if (!user) {
      let newUserRole
      const isRootUser = name === ROOT_USER_NAME && email === ROOT_USER_EMAIL
      if (isRootUser) {
        newUserRole = Role.Admin
      } else {
        const users = await this.usersService.findAll()
        const hasAdmin = users.some(
          (user) =>
            // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-comparison
            user.role === Role.Admin &&
            user.email !== 'root_user' &&
            user.email !== 'guest_user',
        )
        // If there is not a non-guest and non-root user yet, the 1st user to
        // log in will be made an admin
        newUserRole = hasAdmin ? this.defaultNewUserRole : Role.Admin
      }
      const newUser: CreateUserDto = {
        email,
        username: name,
        role: newUserRole,
      }
      this.logger.log(
        `First time login for "${newUser.username}" (${newUser.email})`,
      )
      user = await this.usersService.addNew(newUser)
    }
    this.logger.debug(`User found in Mongo: ${JSON.stringify(user)}`)
    return this.mintTokenForUser({
      username: user.username,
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

    // Rejected before the replay record is touched: a token that can never be
    // accepted must not take a slot there, or enough of them would push
    // accepted tokens out of the record and let those be replayed.
    if (!ALLOWED_EXCHANGE_ROLES.has(payload.role as Role)) {
      throw new UnauthorizedException(`Unknown role: ${payload.role}`)
    }
    const role = payload.role as Role

    this.recordJti(payload.jti)

    let user = await this.usersService.findByEmail(payload.email)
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

    if (!user) {
      throw new UnauthorizedException('Failed to resolve user for exchange')
    }

    const expSeconds = Math.max(1, payload.exp - Math.floor(Date.now() / 1000))
    return this.mintTokenForUser(
      {
        username: user.username,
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
