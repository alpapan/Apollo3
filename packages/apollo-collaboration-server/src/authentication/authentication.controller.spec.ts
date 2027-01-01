import { jest } from '@jest/globals'
import { BadRequestException } from '@nestjs/common'
import { Test, type TestingModule } from '@nestjs/testing'
import type { Request, Response } from 'express'

import { AuthenticationController } from './authentication.controller.js'
import { AuthenticationService } from './authentication.service.js'
import { DeviceLoginService } from './device/device-login.service.js'
import { RESERVED_LOGIN_TYPES } from './oidc/oidc.config.js'
import { OidcService } from './oidc/oidc.service.js'

const INVALID_LOGIN_TYPES: readonly [string, string | undefined][] = [
  ['external-https-url', 'https://evil.example/phish'],
  ['protocol-relative-double-slash', '//evil.example'],
  ['protocol-relative-triple-slash', '///evil.example'],
  ['traversal-path', '../export?exportID=abc'],
  ['dot', '.'],
  ['dot-dot', '..'],
  ['empty-string', ''],
  ['undefined', undefined],
  ['unlisted-provider', 'unknown-provider'],
  ...Array.from(RESERVED_LOGIN_TYPES, (name): [string, string] => [
    `reserved-${name}`,
    name,
  ]),
]

describe('AuthenticationController', () => {
  let controller: AuthenticationController
  let moduleRef: TestingModule
  let configuredLoginTypes: {
    name: string
    message: string
    needsPopup: boolean
  }[]

  beforeEach(async () => {
    configuredLoginTypes = [
      { name: 'google', message: 'Sign in with Google', needsPopup: true },
      { name: 'my_oidc', message: 'Sign in with OIDC', needsPopup: true },
      { name: 'guest', message: 'Continue as Guest', needsPopup: false },
    ]
    moduleRef = await Test.createTestingModule({
      controllers: [AuthenticationController],
      providers: [
        {
          provide: AuthenticationService,
          useValue: {
            assertAllowedRedirectUri: jest.fn(),
            getLoginTypes: () => configuredLoginTypes,
            oauthLogIn: jest.fn(() => Promise.resolve({ token: 'abc' })),
            getLoginRedirectUrl: jest.fn(() => 'http://localhost:3000/#token'),
          },
        },
        {
          provide: OidcService,
          useValue: {
            has: () => true,
            finishLogin: jest.fn(() =>
              Promise.resolve({
                name: 'Some User',
                email: 'user@example.org',
                redirectUri: 'http://localhost:3000/',
              }),
            ),
          },
        },
        { provide: DeviceLoginService, useValue: {} },
      ],
    }).compile()

    controller = moduleRef.get<AuthenticationController>(
      AuthenticationController,
    )
  })

  afterEach(async () => {
    await moduleRef.close()
  })

  it('passes redirect_uri and prompt on to a configured non-reserved login type', () => {
    expect(controller.handleLogin('my_oidc')).toEqual({ url: 'my_oidc' })
    expect(
      controller.handleLogin(
        'google',
        'http://localhost:3000/',
        'select_account',
      ),
    ).toEqual({
      url: 'google?redirect_uri=http%3A%2F%2Flocalhost%3A3000%2F&prompt=select_account',
    })
  })

  it('rejects unsupported prompts', () => {
    expect(() =>
      controller.handleLogin('google', 'http://localhost:3000/', 'none'),
    ).toThrow(BadRequestException)
  })

  it('covers every reserved login type and redirect bypass vector', () => {
    const ids = INVALID_LOGIN_TYPES.map(([id]) => id)
    expect(INVALID_LOGIN_TYPES.length).toBeGreaterThanOrEqual(
      9 + RESERVED_LOGIN_TYPES.size,
    )
    expect(ids).toEqual(
      expect.arrayContaining([
        'external-https-url',
        'protocol-relative-double-slash',
        'protocol-relative-triple-slash',
        'traversal-path',
        'dot',
        'dot-dot',
        'empty-string',
        'undefined',
        'unlisted-provider',
        'reserved-login',
        'reserved-types',
        'reserved-guest',
        'reserved-root',
        'reserved-device',
      ]),
    )
  })

  it.each(INVALID_LOGIN_TYPES)(
    'rejects invalid login type %s with BadRequestException',
    (_label, badType) => {
      expect(() =>
        controller.handleLogin(badType as unknown as string),
      ).toThrow(BadRequestException)
    },
  )

  it('rejects any login type when getLoginTypes() returns empty', () => {
    configuredLoginTypes = []
    expect(() => controller.handleLogin('google')).toThrow(BadRequestException)
    expect(() => controller.handleLogin('guest')).toThrow(BadRequestException)
  })

  it("ignores the identity provider's own prompt when it redirects back", async () => {
    const req = {
      query: { code: 'xyz', prompt: 'none' },
    } as unknown as Request
    const redirect = jest.fn()
    const res = { redirect } as unknown as Response
    await controller.fallbackLogin(
      'google',
      req,
      res,
      undefined,
      undefined,
      'none',
    )
    expect(redirect).toHaveBeenCalledWith('http://localhost:3000/#token')
  })
})
