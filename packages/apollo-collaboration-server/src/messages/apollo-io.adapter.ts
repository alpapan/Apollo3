import type { IncomingMessage } from 'node:http'

import type { INestApplicationContext } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { IoAdapter } from '@nestjs/platform-socket.io'
import type { Server, ServerOptions } from 'socket.io'

interface SocketOriginConfig {
  URL: string
  ALLOWED_REDIRECT_ORIGINS?: string
}

/**
 * Build the exact allowed browser origin set from `URL` and optional
 * comma-separated `ALLOWED_REDIRECT_ORIGINS`.
 */
export function buildAllowedOrigins(
  url: string,
  allowedRedirectOrigins?: string,
): Set<string> {
  const origins = new Set<string>()
  for (const raw of (allowedRedirectOrigins ?? '').split(',')) {
    const trimmed = raw.trim()
    if (trimmed) {
      origins.add(new URL(trimmed).origin)
    }
  }
  origins.add(new URL(url).origin)
  return origins
}

/**
 * Allow requests whose `Origin` header matches the allowed origin set or is
 * absent (non-browser mTLS callers). Reject `"null"`, empty, and unlisted
 * origins.
 */
export function isSocketOriginAllowed(
  origin: string | undefined,
  allowedOrigins: ReadonlySet<string>,
): boolean {
  if (origin === undefined) {
    return true
  }
  if (origin === '' || origin === 'null') {
    return false
  }
  return allowedOrigins.has(origin)
}

/**
 * Socket.IO adapter that enforces `URL` and `ALLOWED_REDIRECT_ORIGINS` on
 * both HTTP long-polling (`cors`) and Engine.IO polling/WebSocket upgrades
 * (`allowRequest`).
 */
export class ApolloIoAdapter extends IoAdapter {
  private readonly allowedOrigins: Set<string>

  constructor(app: INestApplicationContext) {
    super(app)
    const configService =
      app.get<ConfigService<SocketOriginConfig, true>>(ConfigService)
    this.allowedOrigins = buildAllowedOrigins(
      configService.get('URL', { infer: true }),
      configService.get('ALLOWED_REDIRECT_ORIGINS', { infer: true }),
    )
  }

  override createIOServer(
    port: number,
    options?: Partial<ServerOptions>,
  ): Server {
    const { allowedOrigins } = this
    const adapterOptions: Partial<ServerOptions> = {
      ...options,
      cors: {
        origin: (
          requestOrigin: string | undefined,
          callback: (err: Error | null, allow?: boolean) => void,
        ) => {
          const allow =
            requestOrigin !== undefined && allowedOrigins.has(requestOrigin)
          callback(null, allow)
        },
      },
      allowRequest: (
        req: IncomingMessage,
        fn: (err: string | null | undefined, success: boolean) => void,
      ) => {
        if (isSocketOriginAllowed(req.headers.origin, allowedOrigins)) {
          fn(null, true)
          return
        }
        fn('Origin not allowed', false)
      },
    }
    return super.createIOServer(port, adapterOptions) as Server
  }
}
