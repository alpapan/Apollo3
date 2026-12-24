/**
 * How the collaboration server listens: TLS only, a client certificate required
 * from every caller, on exactly 127.0.0.1 and the pod's own address.
 *
 * Only Node's own modules are imported, so the health probe can use this file
 * without loading the application.
 */

import fs from 'node:fs'
import type { Server as HttpsServer } from 'node:https'
import { type Server, createServer, isIP } from 'node:net'

export const LOOPBACK = '127.0.0.1'

export type Environment = Readonly<Record<string, string | undefined>>

/** The certificate and key this server presents, and the authority it trusts. */
export interface TlsMaterial {
  cert: Buffer
  key: Buffer
  ca: Buffer
}

export interface TlsListenerSettings {
  podIp: string
  httpsOptions: TlsMaterial & {
    requestCert: true
    rejectUnauthorized: true
  }
}

/**
 * The value of a setting that has no default.
 *
 * @throws Error when it is absent or blank.
 */
export function requiredSetting(env: Environment, name: string): string {
  const value = env[name]
  if (!value?.trim()) {
    throw new Error(`${name} is not set`)
  }
  return value
}

function readSettingFile(env: Environment, name: string): Buffer {
  const filePath = requiredSetting(env, name)
  let content: Buffer
  try {
    content = fs.readFileSync(filePath)
  } catch (error) {
    throw new Error(`${name} cannot be read: ${filePath}`, { cause: error })
  }
  if (content.length === 0) {
    throw new Error(`${name} is empty: ${filePath}`)
  }
  return content
}

/**
 * Read the files that SSL_CERTFILE, SSL_KEYFILE and SSL_CA_CERTS name.
 *
 * @throws Error when a setting is absent or its file is unreadable or empty.
 */
export function readTlsMaterial(env: Environment): TlsMaterial {
  return {
    cert: readSettingFile(env, 'SSL_CERTFILE'),
    key: readSettingFile(env, 'SSL_KEYFILE'),
    ca: readSettingFile(env, 'SSL_CA_CERTS'),
  }
}

function isEveryInterface(address: string): boolean {
  if (isIP(address) === 4) {
    return address === '0.0.0.0'
  }
  // The URL parser writes an IPv6 address in one canonical form, so every
  // spelling of the IPv6 wildcard becomes [::] and every spelling of the
  // IPv4-mapped wildcard becomes [::ffff:0:0].
  const canonical = new URL(`http://[${address}]/`).hostname
  return canonical === '[::]' || canonical === '[::ffff:0:0]'
}

function readPodAddress(env: Environment): string {
  const podIp = requiredSetting(env, 'POD_IP')
  if (isIP(podIp) === 0 || podIp.includes('%') || isEveryInterface(podIp)) {
    throw new Error(`POD_IP is not a single address: ${JSON.stringify(podIp)}`)
  }
  return podIp
}

/**
 * Read everything the listener needs. Nothing has a default: a missing or
 * unusable value throws, so the server halts before it listens.
 */
export function readTlsListenerSettings(env: Environment): TlsListenerSettings {
  const material = readTlsMaterial(env)
  if (requiredSetting(env, 'TLS_CLIENT_AUTH') !== 'required') {
    throw new Error('TLS_CLIENT_AUTH must be "required"')
  }
  return {
    podIp: readPodAddress(env),
    httpsOptions: { ...material, requestCert: true, rejectUnauthorized: true },
  }
}

/**
 * Listen on `host`:`port` and hand every connection accepted there to `server`,
 * which does the TLS handshake and the client certificate check exactly as it
 * does for its own listener. The returned listener closes when `server` closes.
 * The promise rejects when the address cannot be bound.
 */
export function listenOnPodAddress(
  server: HttpsServer,
  host: string,
  port: number,
): Promise<Server> {
  const listener = createServer((socket) => {
    server.emit('connection', socket)
  })
  return new Promise((resolve, reject) => {
    listener.once('error', reject)
    listener.listen({ host, port, exclusive: true }, () => {
      listener.off('error', reject)
      server.once('close', () => {
        listener.close()
      })
      resolve(listener)
    })
  })
}
