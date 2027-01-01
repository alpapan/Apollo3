/**
 * The kubelet's readiness and liveness probe, run inside the container because
 * a kubelet HTTP probe cannot present the client certificate the server needs.
 */

import https from 'node:https'

import {
  type Environment,
  LOOPBACK,
  readTlsMaterial,
  requiredSetting,
} from './tlsListener.js'

// Longer than the database check behind /health, shorter than the probe's
// timeoutSeconds in the pod template.
const PROBE_TIMEOUT_MS = 4000

function requestHealth(
  env: Environment,
  timeoutMs: number,
): Promise<number | undefined> {
  const options = {
    ...readTlsMaterial(env),
    host: LOOPBACK,
    port: requiredSetting(env, 'PORT'),
    path: '/health',
    servername: requiredSetting(env, 'CURATORIUM_APOLLO_SERVER_NAME'),
    agent: false,
    signal: AbortSignal.timeout(timeoutMs),
  }
  return new Promise((resolve, reject) => {
    const request = https.get(options, (response) => {
      response.on('error', reject)
      response.on('end', () => {
        resolve(response.statusCode)
      })
      response.resume()
    })
    request.on('error', reject)
  })
}

/**
 * Ask this pod's own server for /health and return the process exit code.
 *
 * `ready` succeeds only on 200. `live` succeeds on any complete answer, so an
 * unreachable database does not restart the container.
 */
export async function runProbe(
  probeType: string | undefined,
  env: Environment,
  report: (message: string) => void,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<number> {
  if (probeType !== 'ready' && probeType !== 'live') {
    report('The probe must be "ready" or "live"')
    return 1
  }
  try {
    const status = await requestHealth(env, timeoutMs)
    if (probeType === 'live' || status === 200) {
      return 0
    }
    report(`${probeType} probe failed: /health answered ${status ?? 'no status'}`)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    report(`${probeType} probe failed: ${reason}`)
  }
  return 1
}
