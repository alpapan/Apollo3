/**
 * How the Deploy step of ../deploy.yml treats blank (unset, empty or
 * whitespace-only) settings, and how it takes the site down. Runs the step's
 * script with the local shell, `docker` being a shell function that prints its
 * arguments and the optional settings a program it starts would receive.
 *
 * Run: pixi run test-deploy
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { describe, it } from 'node:test'

/** @param {string} file Path relative to this directory */
function read(file) {
  return fs.readFileSync(new URL(file, import.meta.url), 'utf8')
}

const COMPOSE = read('compose.yml')

/** @param {RegExp} pattern Matches an interpolation, capturing the setting */
function interpolated(pattern) {
  return [
    ...new Set([...COMPOSE.matchAll(pattern)].map(([, name]) => String(name))),
  ]
}

const REQUIRED = interpolated(/\$\{(\w+):\?/g)
const OPTIONAL = interpolated(/\$\{(\w+):\+/g)

const step =
  /- name: Deploy\n +env:\n(?<env>[\s\S]*?)\n +working-directory:.*\n +run: \|\n(?<script>(?:(?: {10}.*)?\n)+)/.exec(
    read('../deploy.yml'),
  )
const { env = '', script = '' } = step?.groups ?? {}
const PASSED = new Set(
  [...env.matchAll(/^ +(\w+):/gm)].map(([, name]) => String(name)),
)
const SCRIPT = script
  .replaceAll(/^ {10}/gm, '')
  .replaceAll('${{ inputs.environment }}', 'staging')

const DOCKER = `docker() {
  echo "$*"
  local probe
  for probe in ${OPTIONAL.join(' ')}; do
    echo "$probe=<$(printenv "$probe")>"
  done
}`

const AS_WRITTEN = ' a b '

/** The settings, as far as the step passes them to its script */
const SET = Object.fromEntries(
  [...REQUIRED, ...OPTIONAL]
    .filter((name) => PASSED.has(name))
    .map((name) => [name, AS_WRITTEN]),
)

const BLANK = {
  unset: undefined,
  empty: '',
  spaces: '   ',
  'tab and newline': '\t\n',
}

/** @param {Record<string, string | undefined>} settings */
function deploy(settings) {
  const result = spawnSync('bash', ['-e', '-c', `${DOCKER}\n${SCRIPT}`], {
    env: { PATH: process.env.PATH, ...settings },
    encoding: 'utf8',
    timeout: 10_000,
  })
  assert.ifError(result.error)
  return result
}

/**
 * The value of a setting at each docker command.
 *
 * @param {string} stdout
 * @param {string} name
 */
function received(stdout, name) {
  return [...stdout.matchAll(new RegExp(`^${name}=<([^>]*)>$`, 'gm'))].map(
    ([, value]) => value,
  )
}

void describe('deploy.yml Deploy step', () => {
  void it('has cases for the settings compose.yml requires or omits', () => {
    assert.ok(REQUIRED.length >= 7)
    assert.ok(REQUIRED.includes('JWT_SECRET'))
    assert.ok(REQUIRED.includes('PORT'))
    assert.ok(OPTIONAL.length >= 2)
    assert.ok(OPTIONAL.includes('GOOGLE_CLIENT_ID'))
    assert.ok(OPTIONAL.includes('GOOGLE_CLIENT_SECRET'))
  })

  void it('takes down, pulls and starts, optional settings unmodified', () => {
    const { status, stdout, stderr } = deploy(SET)
    assert.equal(status, 0, stderr)
    assert.deepEqual(
      [...stdout.matchAll(/-site (\w+)/g)].map(([, verb]) => verb),
      ['down', 'pull', 'up'],
    )
    for (const name of OPTIONAL) {
      assert.deepEqual(
        received(stdout, name),
        [AS_WRITTEN, AS_WRITTEN, AS_WRITTEN],
        name,
      )
    }
  })

  void it('removes orphaned containers when it takes the site down', () => {
    assert.match(deploy(SET).stdout, /-site down --remove-orphans$/m)
  })

  for (const name of REQUIRED) {
    for (const [form, value] of Object.entries(BLANK)) {
      void it(`fails before any docker command when ${name} is ${form}`, () => {
        const { status, stdout, stderr } = deploy({ ...SET, [name]: value })
        assert.notEqual(status, 0)
        assert.equal(stdout, '')
        assert.match(stderr, new RegExp(`${name} is blank`))
      })
    }
  }

  for (const name of OPTIONAL) {
    for (const [form, value] of Object.entries(BLANK)) {
      void it(`hands docker an empty ${name} when it is ${form}`, () => {
        const { status, stdout, stderr } = deploy({ ...SET, [name]: value })
        assert.equal(status, 0, stderr)
        assert.deepEqual(received(stdout, name), ['', '', ''])
      })
    }
  }
})
