import https, { type Server as HttpsServer } from 'node:https'
import type { AddressInfo } from 'node:net'

import { runProbe } from './healthProbe.js'
import {
  type Environment,
  LOOPBACK,
  readTlsListenerSettings,
} from './tlsListener.js'
import { TestCertificates } from './tlsListener.test-support.js'

const SERVER_NAME = 'apollo.unit.svc.cluster.local'

const ANSWERS = [
  { probeType: 'ready', status: 200, exitCode: 0 },
  { probeType: 'ready', status: 503, exitCode: 1 },
  { probeType: 'live', status: 200, exitCode: 0 },
  { probeType: 'live', status: 503, exitCode: 0 },
]

const PROBE_SETTINGS = [
  'PORT',
  'CURATORIUM_APOLLO_SERVER_NAME',
  'SSL_CERTFILE',
  'SSL_KEYFILE',
  'SSL_CA_CERTS',
]

describe('runProbe', () => {
  let certificates: TestCertificates
  let server: HttpsServer
  let env: Environment
  let status: number | undefined
  let messages: string[]

  const report = (message: string) => {
    messages.push(message)
  }

  beforeAll(async () => {
    certificates = new TestCertificates()
    const authority = certificates.authority('trusted')
    const apollo = certificates.leaf('apollo', authority, SERVER_NAME)
    const settings = {
      SSL_CERTFILE: apollo.cert,
      SSL_KEYFILE: apollo.key,
      SSL_CA_CERTS: authority.cert,
      TLS_CLIENT_AUTH: 'required',
      POD_IP: LOOPBACK,
    }
    const { httpsOptions } = readTlsListenerSettings(settings)
    server = https.createServer(httpsOptions, (request, response) => {
      // With no status set the server accepts the request and never answers.
      if (status) {
        response.statusCode = request.url === '/health' ? status : 404
        response.end('{}')
      }
    })
    await new Promise<void>((resolve) => {
      server.listen(0, LOOPBACK, resolve)
    })
    const { port } = server.address() as AddressInfo
    env = {
      ...settings,
      PORT: String(port),
      CURATORIUM_APOLLO_SERVER_NAME: SERVER_NAME,
    }
  })

  beforeEach(() => {
    status = 200
    messages = []
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve()
      })
      server.closeAllConnections()
    })
    certificates.remove()
  })

  it.each(ANSWERS)(
    '$probeType exits $exitCode when /health answers $status',
    async ({ probeType, status: answered, exitCode }) => {
      status = answered
      await expect(runProbe(probeType, env, report)).resolves.toBe(exitCode)
      expect(messages).toHaveLength(exitCode)
    },
  )

  it.each(['ready', 'live'])(
    '%s exits 1 when nothing answers',
    async (probeType) => {
      status = undefined
      await expect(runProbe(probeType, env, report, 200)).resolves.toBe(1)
      expect(messages).toHaveLength(1)
    },
  )

  it('exits 1 when the certificate does not carry the expected name', async () => {
    const other = { ...env, CURATORIUM_APOLLO_SERVER_NAME: 'apollo-g7.invalid' }
    await expect(runProbe('live', other, report)).resolves.toBe(1)
    expect(messages[0]).toContain('altnames')
  })

  it.each(PROBE_SETTINGS)('exits 1 when %s is not set', async (name) => {
    const other = { ...env, [name]: ' ' }
    await expect(runProbe('live', other, report)).resolves.toBe(1)
    expect(messages).toEqual([`live probe failed: ${name} is not set`])
  })

  it.each([undefined, '', 'startup'])(
    'exits 1 for the unknown probe %p',
    async (probeType) => {
      await expect(runProbe(probeType, env, report)).resolves.toBe(1)
      expect(messages).toEqual(['The probe must be "ready" or "live"'])
    },
  )
})
