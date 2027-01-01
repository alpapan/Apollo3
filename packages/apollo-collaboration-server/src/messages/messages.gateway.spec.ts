import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals'
import { ConfigService } from '@nestjs/config'
import { JwtService } from '@nestjs/jwt'
import { Test, type TestingModule } from '@nestjs/testing'
import { MESSAGE_MAPPING_METADATA } from '@nestjs/websockets/constants.js'
import jwt from 'jsonwebtoken'
import type { Server, Socket } from 'socket.io'

import { Role } from '../utils/role/role.enum.js'

import { MessagesGateway } from './messages.gateway.js'
import { MessagesService } from './messages.service.js'

const TEST_SECRET = 's'.repeat(64)

type HandshakeMiddleware = (socket: Socket, next: (err?: Error) => void) => void

function makeFakeSocket(auth: Record<string, unknown> = {}) {
  return {
    id: 'sock-1',
    handshake: { auth },
    data: {} as Record<string, unknown>,
    disconnect: jest.fn(),
  } as unknown as Socket & { disconnect: jest.Mock }
}

function signToken(
  payload: Record<string, unknown>,
  options: jwt.SignOptions = {},
  secret = TEST_SECRET,
) {
  return jwt.sign(payload, secret, { algorithm: 'HS256', ...options })
}

const REJECTED_HANDSHAKES: readonly [string, () => Record<string, unknown>][] =
  [
    ['missing-token', () => ({})],
    ['empty-token', () => ({ token: '' })],
    ['malformed-token', () => ({ token: 'not-a-jwt' })],
    [
      'wrong-secret',
      () => ({
        token: signToken(
          { id: 'u1', username: 'u', email: 'u@x', role: Role.ReadOnly },
          { expiresIn: 300 },
          'w'.repeat(64),
        ),
      }),
    ],
    [
      'expired-token',
      () => ({
        token: signToken(
          { id: 'u1', username: 'u', email: 'u@x', role: Role.ReadOnly },
          { expiresIn: -10 },
        ),
      }),
    ],
    [
      'missing-exp',
      () => ({
        token: signToken({
          id: 'u1',
          username: 'u',
          email: 'u@x',
          role: Role.ReadOnly,
        }),
      }),
    ],
    [
      'role-none',
      () => ({
        token: signToken(
          { id: 'u1', username: 'u', email: 'u@x', role: Role.None },
          { expiresIn: 300 },
        ),
      }),
    ],
    [
      'unknown-role',
      () => ({
        token: signToken(
          { id: 'u1', username: 'u', email: 'u@x', role: 'superuser' },
          { expiresIn: 300 },
        ),
      }),
    ],
  ]

const ACCEPTED_ROLES: readonly Role[] = [Role.ReadOnly, Role.User, Role.Admin]

describe('MessagesGateway', () => {
  let gateway: MessagesGateway
  let moduleRef: TestingModule
  let installedMiddleware: HandshakeMiddleware | undefined
  let emitMock: jest.Mock
  let connectedSockets: Socket[]

  beforeEach(async () => {
    connectedSockets = []
    installedMiddleware = undefined
    emitMock = jest.fn()

    moduleRef = await Test.createTestingModule({
      providers: [
        MessagesGateway,
        MessagesService,
        {
          provide: JwtService,
          useValue: new JwtService({
            secret: TEST_SECRET,
            signOptions: { algorithm: 'HS256' },
          }),
        },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            JWT_SECRET: TEST_SECRET,
          }),
        },
      ],
    }).compile()

    gateway = moduleRef.get<MessagesGateway>(MessagesGateway)
    const serverStub = {
      use: (fn: HandshakeMiddleware) => {
        installedMiddleware = fn
      },
      emit: emitMock,
    } as unknown as Server
    gateway.server = serverStub
    gateway.afterInit(serverStub)
  })

  afterEach(async () => {
    for (const sock of connectedSockets.splice(0)) {
      gateway.handleDisconnect(sock as never)
    }
    jest.useRealTimers()
    await moduleRef.close()
  })

  it('should be defined and install Socket.IO handshake middleware', () => {
    expect(gateway).toBeDefined()
    expect(installedMiddleware).toBeDefined()
  })

  it('does not subscribe to client createMessage socket events', () => {
    const createMethod: unknown = Object.getOwnPropertyDescriptor(
      MessagesGateway.prototype,
      'create',
    )?.value
    expect(typeof createMethod).toBe('function')
    const metadata: unknown = Reflect.getMetadata(
      MESSAGE_MAPPING_METADATA,
      createMethod as object,
    )
    expect(metadata).toBeUndefined()
  })

  it('covers all rejected handshake cases and all accepted roles', () => {
    expect(REJECTED_HANDSHAKES).toHaveLength(8)
    expect(REJECTED_HANDSHAKES.map(([id]) => id)).toEqual([
      'missing-token',
      'empty-token',
      'malformed-token',
      'wrong-secret',
      'expired-token',
      'missing-exp',
      'role-none',
      'unknown-role',
    ])
    expect(ACCEPTED_ROLES).toEqual([Role.ReadOnly, Role.User, Role.Admin])
  })

  it.each(REJECTED_HANDSHAKES)(
    'rejects handshake for %s',
    (_label, makeAuth) => {
      const socket = makeFakeSocket(makeAuth())
      const next = jest.fn()
      installedMiddleware?.(socket, next)
      expect(next).toHaveBeenCalledTimes(1)
      expect(next.mock.calls[0]?.[0]).toBeInstanceOf(Error)
    },
  )

  it.each(ACCEPTED_ROLES)(
    'accepts handshake for valid JWT with role %s',
    (role) => {
      const token = signToken(
        { id: 'u1', username: 'u', email: 'u@x', role },
        { expiresIn: 300 },
      )
      const socket = makeFakeSocket({ token })
      const next = jest.fn()
      installedMiddleware?.(socket, next)
      expect(next).toHaveBeenCalledWith()
      expect((socket.data as { role?: Role }).role).toBe(role)
    },
  )

  it('enforces JWT_AUDIENCE and JWT_ISSUER when configured', async () => {
    const strictModule = await Test.createTestingModule({
      providers: [
        MessagesGateway,
        MessagesService,
        {
          provide: JwtService,
          useValue: new JwtService({
            secret: TEST_SECRET,
            signOptions: { algorithm: 'HS256' },
          }),
        },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            JWT_SECRET: TEST_SECRET,
            JWT_AUDIENCE: 'apollo-aud',
            JWT_ISSUER: 'apollo-iss',
          }),
        },
      ],
    }).compile()

    try {
      const strictGateway = strictModule.get<MessagesGateway>(MessagesGateway)
      let strictMw: HandshakeMiddleware | undefined
      const srv = {
        use: (fn: HandshakeMiddleware) => {
          strictMw = fn
        },
        emit: jest.fn(),
      } as unknown as Server
      strictGateway.afterInit(srv)

      const wrongAud = signToken(
        { id: 'u1', username: 'u', email: 'u@x', role: Role.ReadOnly },
        { expiresIn: 300, audience: 'wrong', issuer: 'apollo-iss' },
      )
      const nextBad = jest.fn()
      strictMw?.(makeFakeSocket({ token: wrongAud }), nextBad)
      expect(nextBad.mock.calls[0]?.[0]).toBeInstanceOf(Error)

      const matching = signToken(
        { id: 'u1', username: 'u', email: 'u@x', role: Role.ReadOnly },
        { expiresIn: 300, audience: 'apollo-aud', issuer: 'apollo-iss' },
      )
      const nextGood = jest.fn()
      strictMw?.(makeFakeSocket({ token: matching }), nextGood)
      expect(nextGood).toHaveBeenCalledWith()
    } finally {
      await strictModule.close()
    }
  })

  it('disconnects an accepted socket once its JWT exp elapses and clears timer on early disconnect', () => {
    jest.useFakeTimers()
    const nowSec = Math.floor(Date.now() / 1000)
    const token = signToken(
      {
        id: 'u1',
        username: 'u',
        email: 'u@x',
        role: Role.ReadOnly,
        exp: nowSec + 5,
      },
      {},
    )
    const socket = makeFakeSocket({ token })
    const next = jest.fn()
    installedMiddleware?.(socket, next)
    expect(next).toHaveBeenCalledWith()

    gateway.handleConnection(socket as never)
    connectedSockets.push(socket)
    expect(socket.disconnect).not.toHaveBeenCalled()

    jest.advanceTimersByTime(5500)
    expect(socket.disconnect).toHaveBeenCalledWith(true)

    // Early disconnect clears timer without disconnecting again
    const socket2 = makeFakeSocket({ token })
    installedMiddleware?.(socket2, jest.fn())
    gateway.handleConnection(socket2 as never)
    gateway.handleDisconnect(socket2 as never)
    jest.advanceTimersByTime(10_000)
    expect(socket2.disconnect).not.toHaveBeenCalled()
  })

  it('broadcasts server-originated messages on the requested channel', async () => {
    const dto = { channel: 'COMMON', changeSequence: 1 } as never
    await gateway.create('COMMON', dto)
    expect(emitMock).toHaveBeenCalledWith('COMMON', dto)
  })
})
