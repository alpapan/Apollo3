import http from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it } from '@jest/globals'
import type { INestApplicationContext } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import type { Server } from 'socket.io'

import {
  ApolloIoAdapter,
  buildAllowedOrigins,
  isSocketOriginAllowed,
} from './apollo-io.adapter.js'

const ORIGIN_CASES: readonly [string, string | undefined, boolean][] = [
  ['primary-url-origin', 'https://curatorium.example', true],
  ['configured-allowed-origin', 'https://extra.example', true],
  ['absent-origin-non-browser-mtls', undefined, true],
  ['null-origin', 'null', false],
  ['empty-origin', '', false],
  ['unlisted-origin', 'https://evil.example', false],
  ['wrong-scheme', 'http://curatorium.example', false],
  ['wrong-port', 'https://curatorium.example:8443', false],
]

describe('ApolloIoAdapter origin policy', () => {
  const servers: { httpServer: http.Server; ioServer?: Server }[] = []

  afterEach(async () => {
    for (const { ioServer, httpServer } of servers.splice(0)) {
      try {
        if (ioServer) {
          await new Promise<void>((resolve) => {
            ioServer.close(() => {
              resolve()
            })
          })
        }
      } finally {
        if (httpServer.listening) {
          await new Promise<void>((resolve) => {
            httpServer.close(() => {
              resolve()
            })
          })
        }
      }
    }
  })

  it('builds allowed origin set from URL and ALLOWED_REDIRECT_ORIGINS', () => {
    const origins = buildAllowedOrigins(
      'https://curatorium.example/apollo',
      'https://extra.example/app, https://other.example:8443/path',
    )
    expect(origins).toEqual(
      new Set([
        'https://curatorium.example',
        'https://extra.example',
        'https://other.example:8443',
      ]),
    )
  })

  it('covers all origin allow and reject cases', () => {
    expect(ORIGIN_CASES).toHaveLength(8)
    expect(ORIGIN_CASES.map(([id]) => id)).toEqual([
      'primary-url-origin',
      'configured-allowed-origin',
      'absent-origin-non-browser-mtls',
      'null-origin',
      'empty-origin',
      'unlisted-origin',
      'wrong-scheme',
      'wrong-port',
    ])
  })

  it.each(ORIGIN_CASES)(
    'isSocketOriginAllowed(%s) -> %s',
    (_label, origin, expected) => {
      const allowed = buildAllowedOrigins(
        'https://curatorium.example/apollo',
        'https://extra.example',
      )
      expect(isSocketOriginAllowed(origin, allowed)).toBe(expected)
    },
  )

  it('enforces Origin on real Engine.IO HTTP polling and WebSocket upgrade', async () => {
    const httpServer = http.createServer()
    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', resolve)
    })
    const entry: { httpServer: http.Server; ioServer?: Server } = {
      httpServer,
    }
    servers.push(entry)
    const { port } = httpServer.address() as AddressInfo

    const configService = new ConfigService({
      URL: 'https://curatorium.example/apollo',
      ALLOWED_REDIRECT_ORIGINS: 'https://extra.example',
    })
    const appStub = {
      get: () => configService,
      getHttpServer: () => httpServer,
    } as unknown as INestApplicationContext

    // AbstractWsAdapter only calls getUnderlyingHttpServer() on NestApplication
    // instances; attach the ephemeral http.Server directly so IoAdapter passes
    // it to Socket.IO instead of passing appStub as opts.
    const adapter = new ApolloIoAdapter(appStub)
    const adapterInternals = adapter as unknown as { httpServer: http.Server }
    adapterInternals.httpServer = httpServer
    const ioServer = adapter.createIOServer(0)
    entry.ioServer = ioServer

    const baseUrl = `http://127.0.0.1:${port}/socket.io/?EIO=4&transport=polling`

    // Allowed origin succeeds and gets matching CORS header
    const okRes = await fetch(baseUrl, {
      headers: { Origin: 'https://curatorium.example' },
    })
    expect(okRes.status).toBe(200)
    expect(okRes.headers.get('access-control-allow-origin')).toBe(
      'https://curatorium.example',
    )

    // Absent origin (non-browser mTLS caller) succeeds without wildcard CORS
    const noOriginRes = await fetch(baseUrl)
    expect(noOriginRes.status).toBe(200)
    expect(noOriginRes.headers.get('access-control-allow-origin')).toBeNull()

    // Rejected origins fail Engine.IO allowRequest on HTTP polling with HTTP 403 and no CORS reflection
    for (const badOrigin of ['https://evil.example', 'null', '']) {
      const badRes = await fetch(baseUrl, {
        headers: { Origin: badOrigin },
      })
      expect(badRes.status).toBe(403)
      expect(badRes.headers.get('access-control-allow-origin')).toBeNull()
    }

    // Raw WebSocket upgrade with unlisted Origin is rejected before upgrade completes
    const upgradeStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: '/socket.io/?EIO=4&transport=websocket',
        method: 'GET',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
          Origin: 'https://evil.example',
        },
      })
      req.on('response', (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.on('upgrade', (_res, socket) => {
        socket.destroy()
        resolve(101)
      })
      req.on('error', reject)
      req.end()
    })
    expect(upgradeStatus).toBe(400)
  })
})
