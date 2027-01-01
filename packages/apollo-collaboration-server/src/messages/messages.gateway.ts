/* eslint-disable @typescript-eslint/require-await */
import { randomUUID } from 'node:crypto'

import type { DecodedJWT } from '@apollo-annotation/shared'
import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { JwtService } from '@nestjs/jwt'
import {
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets'
import { Server, type Socket } from 'socket.io'

import { runWithCorrelationId } from '../utils/request-context.js'
import { Role, RoleInheritance } from '../utils/role/role.enum.js'

import type { CreateMessageDto } from './dto/create-message.dto.js'

interface SocketJwtConfig {
  JWT_AUDIENCE?: string
  JWT_ISSUER?: string
}

interface SocketData {
  connectionId: string
  role?: Role
  exp?: number
  expiryTimer?: ReturnType<typeof setTimeout>
}

// Node setTimeout caps delays at 2^31 - 1 ms (~24.8 days).
const MAX_TIMEOUT_MS = 2_147_483_647

/**
 * Socket.IO broadcast gateway for live annotation updates.
 *
 * AUTH CONTRACT: `ApolloIoAdapter` restricts Socket.IO polling and WebSocket
 * upgrade `Origin` headers to `URL` plus `ALLOWED_REDIRECT_ORIGINS` (or absent
 * `Origin` for non-browser mTLS callers). `afterInit` installs Socket.IO
 * handshake middleware that verifies `socket.handshake.auth.token` as an HS256
 * Apollo JWT (honouring `JWT_AUDIENCE` / `JWT_ISSUER` when configured) and
 * requires `RoleInheritance[payload.role]` to include `Role.ReadOnly`.
 * Accepted sockets are disconnected when `payload.exp` elapses. Clients cannot
 * emit broadcast events: `create` is an in-process NestJS server method only.
 */
@WebSocketGateway()
@Injectable()
export class MessagesGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(MessagesGateway.name)

  @WebSocketServer()
  server: Server

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService<SocketJwtConfig, true>,
  ) {}

  afterInit(server: Server) {
    const jwtAudience = this.configService.get('JWT_AUDIENCE', { infer: true })
    const jwtIssuer = this.configService.get('JWT_ISSUER', { infer: true })

    server.use((socket, next) => {
      const auth = socket.handshake.auth as { token?: unknown } | undefined
      const token = auth?.token
      if (typeof token !== 'string' || token.length === 0) {
        this.logger.warn(
          `Rejected socket handshake (socket id "${socket.id}"): missing token`,
        )
        next(new Error('Unauthorized'))
        return
      }
      let payload: Partial<DecodedJWT>
      try {
        payload = this.jwtService.verify<Partial<DecodedJWT>>(token, {
          algorithms: ['HS256'],
          ...(jwtAudience ? { audience: jwtAudience } : {}),
          ...(jwtIssuer ? { issuer: jwtIssuer } : {}),
        })
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        this.logger.warn(
          `Rejected socket handshake (socket id "${socket.id}"): ${reason}`,
        )
        next(new Error('Unauthorized'))
        return
      }

      if (typeof payload.exp !== 'number') {
        this.logger.warn(
          `Rejected socket handshake (socket id "${socket.id}"): missing exp`,
        )
        next(new Error('Unauthorized'))
        return
      }

      const rawRole: unknown = payload.role
      const role =
        typeof rawRole === 'string' && Object.hasOwn(RoleInheritance, rawRole)
          ? (rawRole as Role)
          : undefined
      if (!role || !RoleInheritance[role].includes(Role.ReadOnly)) {
        this.logger.warn(
          `Rejected socket handshake (socket id "${socket.id}"): insufficient role`,
        )
        next(new Error('Forbidden'))
        return
      }

      const data = socket.data as SocketData
      data.role = role
      data.exp = payload.exp
      next()
    })
  }

  handleConnection(client: Socket<never, never, never, SocketData>) {
    const connectionId = randomUUID()
    client.data.connectionId = connectionId
    runWithCorrelationId(connectionId, () => {
      this.logger.debug(`Socket connected (socket id "${client.id}")`)
    })

    if (typeof client.data.exp === 'number') {
      const remainingMs = client.data.exp * 1000 - Date.now()
      if (remainingMs <= 0) {
        client.disconnect(true)
        return
      }
      const delayMs = Math.min(remainingMs, MAX_TIMEOUT_MS)
      client.data.expiryTimer = setTimeout(() => {
        runWithCorrelationId(connectionId, () => {
          this.logger.debug(
            `Disconnecting expired socket (socket id "${client.id}")`,
          )
        })
        client.disconnect(true)
      }, delayMs)
    }
  }

  handleDisconnect(client: Socket<never, never, never, SocketData>) {
    if (client.data.expiryTimer !== undefined) {
      clearTimeout(client.data.expiryTimer)
      client.data.expiryTimer = undefined
    }
    runWithCorrelationId(client.data.connectionId, () => {
      this.logger.debug(`Socket disconnected (socket id "${client.id}")`)
    })
  }

  /**
   * Broadcasts a server-originated message to all authenticated connected
   * clients. Called in-process by NestJS services (`ChangesService`,
   * `ChecksModule`, `UsersService`).
   */
  async create(eventName: string, createMessageDto: CreateMessageDto) {
    this.logger.debug(`Broadcasting message on channel "${eventName}"`)
    this.broadcast(eventName, createMessageDto)
  }

  private broadcast(eventName: string, createMessageDto: CreateMessageDto) {
    this.server.emit(eventName, createMessageDto)
  }
}
