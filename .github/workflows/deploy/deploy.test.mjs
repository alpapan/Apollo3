/**
 * How the Deploy step of ../deploy.yml treats blank (unset, empty or
 * whitespace-only) settings, and when and how it takes the site down. Runs the
 * step's script with the local shell, `docker` being a shell function that
 * prints its arguments and the optional settings a program it starts would
 * receive, and that fails the compose command named by FAILING.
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

const WORKFLOW = read('../deploy.yml')
const job =
  /\n {2}deploy_collab:\n(?:(?!\n {4}steps:)[\s\S])*?\n {4}env:\n(?<env>(?: {6}.*\n)+)/.exec(
    WORKFLOW,
  )
const step =
  /- name: Deploy\n +env:\n(?<env>[\s\S]*?)\n +working-directory:.*\n +run: \|\n(?<script>(?:(?: {10}.*)?\n)+)/.exec(
    WORKFLOW,
  )
const { env = '', script = '' } = step?.groups ?? {}
/** The settings the job and its Deploy step pass to the step's script */
const PASSED = new Set(
  [...`${job?.groups?.env ?? ''}${env}`.matchAll(/^ +(\w+):/gm)].map(
    ([, name]) => String(name),
  ),
)
const SCRIPT = script.replaceAll(/^ {10}/gm, '')

const DOCKER = `docker() {
  echo "$*"
  local probe
  for probe in ${OPTIONAL.join(' ')}; do
    echo "$probe=<$(printenv "$probe")>"
  done
  [[ -z \${FAILING-} || $* != *"-site $FAILING"* ]]
}`

/** The compose commands that obtain images */
const IMAGE_COMMANDS = ['pull', 'build']
const SEQUENCE = [...IMAGE_COMMANDS, 'down', 'up']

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

  void it('obtains the images, takes down and starts, settings unmodified', () => {
    const { status, stdout, stderr } = deploy(SET)
    assert.equal(status, 0, stderr)
    assert.deepEqual(
      [...stdout.matchAll(/-site (\w+)/g)].map(([, verb]) => verb),
      SEQUENCE,
    )
    for (const name of OPTIONAL) {
      assert.deepEqual(
        received(stdout, name),
        SEQUENCE.map(() => AS_WRITTEN),
        name,
      )
    }
  })

  void it('removes orphaned containers when it takes the site down', () => {
    assert.match(deploy(SET).stdout, /-site down --remove-orphans$/m)
  })

  void it('builds no image once the site is down', () => {
    assert.match(deploy(SET).stdout, /-site up --no-build /m)
  })

  for (const command of IMAGE_COMMANDS) {
    void it(`leaves the site running when ${command} fails`, () => {
      const { status, stdout } = deploy({ ...SET, FAILING: command })
      assert.notEqual(status, 0)
      assert.match(stdout, new RegExp(`-site ${command}\\b`))
      assert.doesNotMatch(stdout, /-site (down|up)\b/)
    })
  }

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
        assert.deepEqual(
          received(stdout, name),
          SEQUENCE.map(() => ''),
        )
      })
    }
  }
})
