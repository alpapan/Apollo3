// The program the pod's probes run: `node dist/healthcheck.js ready` or
// `node dist/healthcheck.js live`.
import { runProbe } from './utils/healthProbe.js'

process.exitCode = await runProbe(process.argv[2], process.env, (message) => {
  process.stderr.write(`${message}\n`)
})
