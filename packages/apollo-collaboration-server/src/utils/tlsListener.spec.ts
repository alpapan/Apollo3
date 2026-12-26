import { once } from 'node:events'
import fs from 'node:fs'
import https, {
  type RequestOptions,
  type Server as HttpsServer,
} from 'node:https'
import type { AddressInfo, Server as NetServer } from 'node:net'

import { Server as SocketServer } from 'socket.io'

import {
  type Environment,
  LOOPBACK,
  listenOnPodAddress,
  readTlsListenerSettings,
} from './tlsListener.js'
import {
  type CertificateFiles,
  TestCertificates,
} from './tlsListener.test-support.js'

const SERVER_NAME = 'apollo.unit.svc.cluster.local'
const POD_ADDRESS = '127.0.0.2'

const FILE_SETTINGS = ['SSL_CERTFILE', 'SSL_KEYFILE', 'SSL_CA_CERTS']
const SETTINGS = [...FILE_SETTINGS, 'TLS_CLIENT_AUTH', 'POD_IP']

const OTHER_CLIENT_AUTH = ['none', 'optional', 'Required', 'required ']

const NOT_ONE_ADDRESS = [
  '0.0.0.0',
  '::',
  '0:0:0:0:0:0:0:0',
  '::ffff:0.0.0.0',
  'fe80::1%eth0',
  'apollo',
  '10.0.0.1,10.0.0.2',
]

let certificates: TestCertificates
let trusted: CertificateFiles
let apollo: CertificateFiles
let stranger: CertificateFiles
let env: Environment

beforeAll(() => {
  certificates = new TestCertificates()
  trusted = certificates.authority('trusted')
  apollo = certificates.leaf('apollo', trusted, SERVER_NAME)
  stranger = certificates.leaf(
    'stranger',
    certificates.authority('other'),
    SERVER_NAME,
  )
  env = {
    SSL_CERTFILE: apollo.cert,
    SSL_KEYFILE: apollo.key,
    SSL_CA_CERTS: trusted.cert,
    TLS_CLIENT_AUTH: 'required',
    POD_IP: POD_ADDRESS,
  }
})

afterAll(() => {
  certificates.remove()
})

describe('readTlsListenerSettings', () => {
  it.each(SETTINGS)('halts when %s is absent or blank', (name) => {
    for (const value of [undefined, '', '   ']) {
      expect(() => readTlsListenerSettings({ ...env, [name]: value })).toThrow(
        `${name} is not set`,
      )
    }
  })

  it.each(FILE_SETTINGS)('halts when the file of %s is unusable', (name) => {
    const absent = `${apollo.cert}.absent`
    expect(() => readTlsListenerSettings({ ...env, [name]: absent })).toThrow(
      `${name} cannot be read: ${absent}`,
    )
    const empty = certificates.file('empty.pem', '')
    expect(() => readTlsListenerSettings({ ...env, [name]: empty })).toThrow(
      `${name} is empty: ${empty}`,
    )
  })

  it.each(OTHER_CLIENT_AUTH)('halts when TLS_CLIENT_AUTH is "%s"', (value) => {
    expect(() =>
      readTlsListenerSettings({ ...env, TLS_CLIENT_AUTH: value }),
    ).toThrow('TLS_CLIENT_AUTH must be "required"')
  })

  it.each(NOT_ONE_ADDRESS)('halts when POD_IP is "%s"', (value) => {
    expect(() => readTlsListenerSettings({ ...env, POD_IP: value })).toThrow(
      'POD_IP is not a single address',
    )
  })
})

describe('a listener made from the settings', () => {
  let server: HttpsServer
  let sockets: SocketServer
  let podListener: NetServer
  let port: number
  let requests = 0

  beforeAll(async () => {
    const { httpsOptions, podIp } = readTlsListenerSettings(env)
    server = https.createServer(httpsOptions, (_request, response) => {
      requests += 1
      response.end('answered')
    })
    sockets = new SocketServer(server)
    await new Promise<void>((resolve) => {
      server.listen(0, LOOPBACK, resolve)
    })
    ;({ port } = server.address() as AddressInfo)
    podListener = await listenOnPodAddress(server, podIp, port)
  })

  afterAll(async () => {
    const podListenerClosed = once(podListener, 'close')
    await new Promise<void>((resolve) => {
      sockets.close(() => {
        resolve()
      })
    })
    await podListenerClosed
  })

  async function get(
    host: string,
    requestPath: string,
    identity?: CertificateFiles,
  ) {
    const options: RequestOptions = {
      host,
      port,
      path: requestPath,
      servername: SERVER_NAME,
      ca: fs.readFileSync(trusted.cert),
      agent: false,
    }
    if (identity) {
      options.cert = fs.readFileSync(identity.cert)
      options.key = fs.readFileSync(identity.key)
    }
    return new Promise<{ body: string; status?: number }>((resolve, reject) => {
      const request = https.get(options, (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk: string) => {
          body += chunk
        })
        response.on('error', reject)
        response.on('end', () => {
          resolve({ body, status: response.statusCode })
        })
      })
      request.on('error', reject)
    })
  }

  it('listens on 127.0.0.1 and the pod address only', () => {
    expect(server.address()).toMatchObject({ address: LOOPBACK, port })
    expect(podListener.address()).toMatchObject({ address: POD_ADDRESS, port })
  })

  describe.each([LOOPBACK, POD_ADDRESS])('on %s', (host) => {
    it('answers a caller whose certificate the authority signed', async () => {
      await expect(get(host, '/health', apollo)).resolves.toEqual({
        body: 'answered',
        status: 200,
      })
    })

    it('completes a Socket.IO handshake', async () => {
      const answer = await get(
        host,
        '/socket.io/?EIO=4&transport=polling',
        apollo,
      )
      expect(answer.status).toBe(200)
      expect(answer.body).toMatch(/^0\{"sid":/)
    })

    it('refuses no certificate and one from another authority', async () => {
      const before = requests
      await expect(get(host, '/health')).rejects.toThrow()
      await expect(get(host, '/health', stranger)).rejects.toThrow()
      expect(requests).toBe(before)
    })
  })

  it('rejects when the pod address is already in use', async () => {
    await expect(listenOnPodAddress(server, POD_ADDRESS, port)).rejects.toThrow(
      'EADDRINUSE',
    )
  })
})
