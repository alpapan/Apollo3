/**
 * How compose.yml treats unset and blank (empty or whitespace-only) settings.
 * Renders the file with `docker compose config` and runs the commands of the
 * one-shot services the collaboration server waits for with the local shell;
 * no container is started.
 *
 * Run: pixi run test-deploy
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

/**
 * @typedef {object} Service A service as `docker compose config` renders it
 * @property {string[]} entrypoint
 * @property {Record<string, string>} environment
 * @property {Record<string, { condition: string }>} depends_on
 */

const COMPOSE_FILE = fileURLToPath(new URL('compose.yml', import.meta.url))

const REQUIRED = [
  'DOCKER_TAG',
  'ENVIRONMENT',
  'JWT_SECRET',
  'PORT',
  'ROOT_USER_PASSWORD',
  'SESSION_SECRET',
  'URL',
]
const OPTIONAL = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']

const UNSET_OR_EMPTY = { unset: undefined, empty: '' }
const BLANK = { ...UNSET_OR_EMPTY, spaces: '   ', 'tab and newline': '\t\n' }

const AS_WRITTEN = ' a=b $X ${Y} "q" # z '
/** @type {Record<string, string>} */
const SET = {
  DOCKER_TAG: 'v1',
  ENVIRONMENT: 'staging',
  JWT_SECRET: AS_WRITTEN,
  PORT: '8080',
  ROOT_USER_PASSWORD: AS_WRITTEN,
  SESSION_SECRET: AS_WRITTEN,
  URL: AS_WRITTEN,
  GOOGLE_CLIENT_ID: AS_WRITTEN,
  GOOGLE_CLIENT_SECRET: AS_WRITTEN,
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env
 */
function run(command, args, env) {
  const result = spawnSync(command, args, {
    env,
    encoding: 'utf8',
    timeout: 10_000,
  })
  assert.ifError(result.error)
  return result
}

/**
 * `docker compose config` writes every literal `$` as `$$`.
 *
 * @param {string} _key
 * @param {unknown} value
 */
function unescapeDollars(_key, value) {
  return typeof value === 'string' ? value.replaceAll('$$', '$') : value
}

/**
 * Whether the deployment halts, and the collaboration server's environment.
 *
 * @param {Record<string, string | undefined>} settings
 */
function deploy(settings) {
  const { DOCKER_CONFIG, HOME, PATH } = process.env
  const config = run(
    'docker',
    [
      'compose',
      '--env-file',
      '/dev/null',
      '--file',
      COMPOSE_FILE,
      'config',
      '--format',
      'json',
    ],
    { DOCKER_CONFIG, HOME, PATH, ...settings },
  )
  if (config.status !== 0) {
    return { halted: true, environment: {} }
  }
  /** @type {{ services: Record<string, Service> }} */
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- JSON.parse of Compose's own rendering
  const { services } = JSON.parse(config.stdout, unescapeDollars)
  const server = services['apollo-collaboration-server']
  assert.ok(server)
  const halted = Object.entries(server.depends_on)
    .filter(
      ([, { condition }]) => condition === 'service_completed_successfully',
    )
    .some(([name]) => {
      const service = services[name]
      assert.ok(service)
      const [command, ...args] = service.entrypoint
      assert.ok(command)
      return run(command, args, { PATH, ...service.environment }).status !== 0
    })
  return { halted, environment: server.environment }
}

void describe('deploy/compose.yml settings', () => {
  void it('has a case for every setting it requires or omits', () => {
    const source = fs.readFileSync(COMPOSE_FILE, 'utf8')
    for (const [pattern, cases] of /** @type {const} */ ([
      [/\$\{(\w+):\?/g, REQUIRED],
      [/\$\{(\w+):\+/g, OPTIONAL],
    ])) {
      const names = [...source.matchAll(pattern)].map(([, name]) => name)
      assert.deepEqual([...new Set(names)].sort(), cases)
    }
  })

  void it('passes non-blank values on unmodified', () => {
    const { halted, environment } = deploy(SET)
    assert.equal(halted, false)
    for (const name of [
      'JWT_SECRET',
      'ROOT_USER_PASSWORD',
      'SESSION_SECRET',
      'URL',
      ...OPTIONAL,
    ]) {
      assert.equal(environment[name], SET[name], name)
    }
    assert.ok(!('ROOT_USER_PASSWORD_FILE' in environment))
  })

  for (const name of REQUIRED) {
    for (const [form, value] of Object.entries(BLANK)) {
      void it(`halts when ${name} is ${form}`, () => {
        assert.equal(deploy({ ...SET, [name]: value }).halted, true)
      })
    }
  }

  for (const name of OPTIONAL) {
    for (const [form, value] of Object.entries(UNSET_OR_EMPTY)) {
      void it(`leaves ${name} unset in the server when it is ${form}`, () => {
        const { halted, environment } = deploy({ ...SET, [name]: value })
        assert.equal(halted, false)
        assert.ok(!(name in environment))
      })
    }
  }
})
