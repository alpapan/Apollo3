import { randomUUID } from 'node:crypto'

import { jest } from '@jest/globals'
import { BadRequestException, UnauthorizedException } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { JwtService } from '@nestjs/jwt'
import { Test, type TestingModule } from '@nestjs/testing'
import jwt from 'jsonwebtoken'

import { PluginsService } from '../plugins/plugins.service.js'
import { UsersService } from '../users/users.service.js'
import { Role } from '../utils/role/role.enum.js'

import { AuthenticationService } from './authentication.service.js'
import {
  TEST_APOLLO_JWT_SECRET,
  buildInnerClaims,
  makeAuthenticationService,
  signInnerJwt,
} from './authentication.test-support.js'
import type { OidcProviderConfig } from './oidc/oidc.config.js'
import { OidcService } from './oidc/oidc.service.js'

const EMAIL = '0000-0001-0000-0001@curatorium.app'
const USERNAME = 'apollo-0000-0001-0000-0001'

function decode(token: string) {
  return jwt.verify(token, TEST_APOLLO_JWT_SECRET) as {
    username: string
    email: string
    role: string
    id: string
    iss?: string
  }
}

describe('AuthenticationService', () => {
  let { service, userModel } = makeAuthenticationService()

  beforeEach(() => {
    ;({ service, userModel } = makeAuthenticationService())
  })

  it('should be defined', () => {
    expect(service).toBeDefined()
  })

  it('exchangeCuratoriumToken_acceptsValidTokenAndReturnsApolloJwt', async () => {
    const claims = buildInnerClaims()

    const result = await service.exchangeCuratoriumToken(signInnerJwt(claims))

    expect(result).toHaveProperty('token')
    const decoded = decode(result.token)
    expect(decoded.email).toBe(claims.email)
    expect(decoded.role).toBe('user')
    expect(decoded.id).toBe(userModel.docs[0]?.id)
    // No iss=curatorium-backend - Apollo mints, not curatorium
    expect(decoded.iss).not.toBe('curatorium-backend')
  })

  it('exchangeCuratoriumToken_rejectsMalformedToken', async () => {
    await expect(
      service.exchangeCuratoriumToken('not-a-jwt-at-all'),
    ).rejects.toBeInstanceOf(UnauthorizedException)
  })

  it('exchangeCuratoriumToken_rejectsWrongSecret', async () => {
    const claims = buildInnerClaims()
    const innerJwt = signInnerJwt(claims, 'c'.repeat(64)) // wrong secret
    await expect(
      service.exchangeCuratoriumToken(innerJwt),
    ).rejects.toBeInstanceOf(UnauthorizedException)
  })

  it('exchangeCuratoriumToken_rejectsExpired', async () => {
    const claims = buildInnerClaims({ expSeconds: -120 }) // expired 2 min ago
    const innerJwt = signInnerJwt(claims)
    await expect(
      service.exchangeCuratoriumToken(innerJwt),
    ).rejects.toBeInstanceOf(UnauthorizedException)
  })

  it('exchangeCuratoriumToken_rejectsTamperedPayload', async () => {
    // Mint a valid HS256 token with role: 'user'
    const claims = buildInnerClaims({ role: 'user' })
    const validToken = signInnerJwt(claims)

    // Split, tamper the payload's role claim to 'admin', keep original signature
    const [headerB64, payloadB64, sigB64] = validToken.split('.')
    if (!headerB64 || !payloadB64 || !sigB64) {
      throw new Error('signInnerJwt did not return a three-part token')
    }
    const payload = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8'),
    )
    payload.role = 'admin'
    const tamperedPayloadB64 = Buffer.from(JSON.stringify(payload))
      .toString('base64url')
      .replace(/=+$/, '')
    const tamperedToken = `${headerB64}.${tamperedPayloadB64}.${sigB64}`

    // Apollo MUST reject - HMAC over the tampered payload won't match the
    // original signature.
    await expect(
      service.exchangeCuratoriumToken(tamperedToken),
    ).rejects.toBeInstanceOf(UnauthorizedException)
  })

  it('exchangeCuratoriumToken_rejectsReplayWithinWindow', async () => {
    const innerJwt = signInnerJwt(buildInnerClaims({ jti: randomUUID() }))

    await service.exchangeCuratoriumToken(innerJwt)
    await expect(
      service.exchangeCuratoriumToken(innerJwt),
    ).rejects.toBeInstanceOf(UnauthorizedException)
  })

  it('exchangeCuratoriumToken_createsUserOnFirstLogin', async () => {
    const claims = buildInnerClaims({
      role: 'user',
      id1_kid: 'kid-A',
      id1_boot_id: 'boot-X',
    })
    await service.exchangeCuratoriumToken(signInnerJwt(claims))

    expect(userModel.docs).toHaveLength(1)
    expect(userModel.docs[0]).toMatchObject({
      username: claims.username,
      email: claims.email,
      role: 'user',
      lastId1Kid: 'kid-A',
      lastId1BootId: 'boot-X',
    })
  })

  it.each([
    ['user', 'admin'],
    ['readOnly', 'admin'],
    ['readOnly', 'user'],
    ['admin', 'user'],
    ['admin', 'readOnly'],
    ['user', 'readOnly'],
  ])(
    'exchangeCuratoriumToken_appliesSentRole stored %s becomes %s with kid and boot id unchanged',
    async (stored, sent) => {
      await userModel.create({ username: USERNAME, email: EMAIL, role: stored })
      Object.assign(userModel.docs[0] ?? {}, {
        lastId1Kid: 'kid-1',
        lastId1BootId: 'boot-1',
      })

      const result = await service.exchangeCuratoriumToken(
        signInnerJwt(
          buildInnerClaims({
            role: sent,
            id1_kid: 'kid-1',
            id1_boot_id: 'boot-1',
          }),
        ),
      )

      expect(userModel.docs).toHaveLength(1)
      expect(userModel.docs[0]).toMatchObject({
        role: sent,
        lastId1Kid: 'kid-1',
        lastId1BootId: 'boot-1',
      })
      expect(decode(result.token).role).toBe(sent)
    },
  )

  it.each(['admin', 'user', 'readOnly'])(
    'exchangeCuratoriumToken_keepsRole %s when the sent role is the same',
    async (role) => {
      await userModel.create({ username: USERNAME, email: EMAIL, role })
      Object.assign(userModel.docs[0] ?? {}, {
        lastId1Kid: 'kid-1',
        lastId1BootId: 'boot-1',
      })

      const result = await service.exchangeCuratoriumToken(
        signInnerJwt(
          buildInnerClaims({
            role,
            id1_kid: 'kid-1',
            id1_boot_id: 'boot-1',
          }),
        ),
      )

      expect(userModel.docs).toHaveLength(1)
      expect(userModel.docs[0]?.role).toBe(role)
      expect(decode(result.token).role).toBe(role)
    },
  )

  it.each([
    ['kid changes', 'admin', 'kid-NEW', 'boot-1'],
    ['boot id changes', 'readOnly', 'kid-1', 'boot-NEW'],
  ])(
    'exchangeCuratoriumToken_resyncsRoleWhen %s',
    async (_name, role, kid, bootId) => {
      await userModel.create({ username: USERNAME, email: EMAIL, role: 'user' })
      Object.assign(userModel.docs[0] ?? {}, {
        lastId1Kid: 'kid-1',
        lastId1BootId: 'boot-1',
      })

      const result = await service.exchangeCuratoriumToken(
        signInnerJwt(
          buildInnerClaims({ role, id1_kid: kid, id1_boot_id: bootId }),
        ),
      )

      expect(userModel.docs).toHaveLength(1)
      expect(userModel.docs[0]).toMatchObject({
        role,
        lastId1Kid: kid,
        lastId1BootId: bootId,
      })
      expect(decode(result.token).role).toBe(role)
    },
  )

  describe.each([['superuser'], ['none']])('rejects role=%s', (badRole) => {
    it(`rejects role=${badRole} with UnauthorizedException`, async () => {
      const claims = buildInnerClaims({ role: badRole })
      const innerJwt = signInnerJwt(claims)
      await expect(
        service.exchangeCuratoriumToken(innerJwt),
      ).rejects.toBeInstanceOf(UnauthorizedException)
      expect(userModel.docs).toHaveLength(0)
    })
  })

  it.each([
    ['email', undefined],
    ['email', ''],
    ['username', undefined],
    ['username', ''],
    ['jti', undefined],
    ['jti', ''],
    ['exp', undefined],
  ])(
    'exchangeCuratoriumToken_rejectsSignedTokenWith %s=%p',
    async (claim, value) => {
      const claims: Record<string, unknown> = {
        ...buildInnerClaims(),
        [claim]: value,
      }
      const innerJwt = signInnerJwt(
        Object.fromEntries(
          Object.entries(claims).filter(([, v]) => v !== undefined),
        ),
      )
      await expect(service.exchangeCuratoriumToken(innerJwt)).rejects.toThrow(
        'Invalid exchange token',
      )
      expect(userModel.docs).toHaveLength(0)
    },
  )

  it('exchangeCuratoriumToken_ignoresInitialAdminAndApprovedUsersGates', async () => {
    ;({ service, userModel } = makeAuthenticationService({
      INITIAL_ADMIN_EMAIL: 'first-admin@example.org',
      ONLY_ALLOW_APPROVED_USERS: true,
    }))
    const claims = buildInnerClaims({ role: 'user' })

    const result = await service.exchangeCuratoriumToken(signInnerJwt(claims))

    expect(userModel.docs).toHaveLength(1)
    expect(decode(result.token)).toMatchObject({
      email: claims.email,
      role: 'user',
    })
  })

  it('exchangeCuratoriumToken_handlesRoleDemotion', async () => {
    await userModel.create({ username: USERNAME, email: EMAIL, role: 'admin' })
    Object.assign(userModel.docs[0] ?? {}, {
      lastId1Kid: 'k1',
      lastId1BootId: 'b1',
    })

    const result = await service.exchangeCuratoriumToken(
      signInnerJwt(
        buildInnerClaims({ role: 'user', id1_kid: 'k2', id1_boot_id: 'b1' }),
      ),
    )

    expect(userModel.docs[0]).toMatchObject({
      role: 'user',
      lastId1Kid: 'k2',
      lastId1BootId: 'b1',
    })
    expect(decode(result.token).role).toBe('user')
  })

  it('exchangeCuratoriumToken_doesNotApplyFirstUserAdminFallback', async () => {
    // Empty users collection - what would normally trigger logIn's
    // first-user-becomes-admin fallback
    expect(userModel.docs).toHaveLength(0)

    const result = await service.exchangeCuratoriumToken(
      signInnerJwt(buildInnerClaims({ role: 'user' })),
    )

    expect(userModel.docs[0]?.role).toBe('user')
    expect(userModel.docs[0]?.role).not.toBe(Role.Admin)
    expect(decode(result.token).role).toBe('user')
  })

  it('exchangeCuratoriumToken_completesAPreApprovedUserWithCuratoriumUsernameAndRole', async () => {
    // Pre-approved in Apollo as admin; the person has not signed in, so the
    // stored user has no username yet.
    await userModel.create({ email: EMAIL, role: 'admin' })

    const claims = buildInnerClaims({ role: 'readOnly' })
    const result = await service.exchangeCuratoriumToken(signInnerJwt(claims))

    expect(userModel.docs).toHaveLength(1)
    expect(userModel.docs[0]).toMatchObject({
      username: claims.username,
      role: 'readOnly',
    })
    const decoded = decode(result.token)
    expect(decoded.username).toBe(claims.username)
    expect(decoded.role).toBe('readOnly')
    expect(decoded.id).toBe(userModel.docs[0]?.id)
  })
})

describe('AuthenticationService', () => {
  let service: AuthenticationService
  const usersService = { findById: jest.fn<(id: string) => Promise<unknown>>() }
  const jwtService = {
    sign: jest.fn<(payload: object, options: object) => string>(
      () => 'new-token',
    ),
  }
  const oidcProviders: Partial<OidcProviderConfig>[] = [
    { name: 'google', displayName: 'Google' },
    { name: 'keycloak', displayName: 'University SSO' },
  ]
  const customAuthTypes = new Map([
    ['orcid', { message: 'Sign in with ORCID', needsPopup: true }],
    ['keycloak', { message: 'Custom keycloak', needsPopup: true }],
  ])

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthenticationService,
        { provide: UsersService, useValue: usersService },
        { provide: JwtService, useValue: jwtService },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn(
              (key: string) =>
                ({
                  URL: 'https://example.org/apollo/',
                  ALLOWED_REDIRECT_ORIGINS:
                    'https://jbrowse.example.org, https://other.example.org/path',
                  ALLOW_GUEST_USER: true,
                })[key],
            ),
          },
        },
        {
          provide: PluginsService,
          useValue: { evaluateExtensionPoint: () => customAuthTypes },
        },
        {
          provide: OidcService,
          useValue: {
            list: () => oidcProviders,
            has: (name: string) =>
              oidcProviders.some((provider) => provider.name === name),
          },
        },
      ],
    }).compile()

    service = module.get<AuthenticationService>(AuthenticationService)
  })

  it('lists custom, OIDC, and guest login types', () => {
    expect(service.getLoginTypes()).toEqual([
      { name: 'orcid', message: 'Sign in with ORCID', needsPopup: true },
      { name: 'google', message: 'Sign in with Google', needsPopup: true },
      {
        name: 'keycloak',
        message: 'Sign in with University SSO',
        needsPopup: true,
      },
      { name: 'guest', message: 'Continue as Guest', needsPopup: false },
    ])
  })

  it('adds the token to the redirect URL', () => {
    expect(
      service.getTokenRedirectUrl('http://localhost:3000/?config=a', 'abc'),
    ).toBe('http://localhost:3000/?access_token=abc')
  })

  it('allows redirects to Apollo, configured origins, and loopback', () => {
    for (const uri of [
      'https://example.org/auth/device/complete',
      'https://jbrowse.example.org/?config=a',
      'https://other.example.org/',
      'http://localhost/auth',
      'http://127.0.0.1:8999/',
    ]) {
      expect(() => {
        service.assertAllowedRedirectUri(uri)
      }).not.toThrow()
    }
  })

  it('rejects redirects to other origins', () => {
    for (const uri of [
      'https://evil.example.com/',
      'http://example.org/',
      'https://jbrowse.example.org:8443/',
      'javascript:alert(1)',
      'not a url',
    ]) {
      expect(() => {
        service.assertAllowedRedirectUri(uri)
      }).toThrow(BadRequestException)
    }
    expect(() =>
      service.getTokenRedirectUrl('https://evil.example.com/', 'abc'),
    ).toThrow(BadRequestException)
  })

  describe('refreshToken', () => {
    const exp = Math.floor(Date.now() / 1000) + 3600

    it("issues a token with the user's current role and the same expiry", async () => {
      usersService.findById.mockResolvedValueOnce({
        id: 'user1',
        username: 'Some User',
        email: 'user@example.org',
        role: 'user',
      })
      const result = await service.refreshToken({ id: 'user1', exp })
      expect(result).toEqual({ token: 'new-token' })
      const [payload, options] = jwtService.sign.mock.lastCall ?? []
      expect(payload).toEqual({
        id: 'user1',
        username: 'Some User',
        email: 'user@example.org',
        role: 'user',
      })
      const { expiresIn } = options as { expiresIn: number }
      expect(expiresIn).toBeGreaterThan(3590)
      expect(expiresIn).toBeLessThanOrEqual(3600)
    })

    it('rejects requests without a valid token', async () => {
      await expect(service.refreshToken({ role: undefined })).rejects.toThrow(
        UnauthorizedException,
      )
    })

    it('rejects users that no longer exist', async () => {
      usersService.findById.mockResolvedValueOnce(null)
      await expect(service.refreshToken({ id: 'gone', exp })).rejects.toThrow(
        UnauthorizedException,
      )
    })
  })
})
