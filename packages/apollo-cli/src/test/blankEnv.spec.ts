/**
 * A blank (empty or whitespace-only) environment variable is unset to the
 * command line client. Runs against a temporary configuration file and no
 * server.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ApolloConf, ConfigError } from '../ApolloConf.js'

const PACKAGE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
)
// An address nothing listens on: no command here reaches a server.
const ADDRESS = 'http://127.0.0.1:1'
const BLANKS = ['', '   ']
const TIMEOUT = { timeout: 15_000 }

let dir = ''
let configFile = ''

function setEnv(name: string, value: string | undefined) {
  if (value === undefined) {
    Reflect.deleteProperty(process.env, name)
  } else {
    process.env[name] = value
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apollo-cli-env-'))
  configFile = path.join(dir, 'config.yml')
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

void describe('APOLLO_DISABLE_CONFIG_CREATE', () => {
  const original = process.env.APOLLO_DISABLE_CONFIG_CREATE

  afterEach(() => {
    setEnv('APOLLO_DISABLE_CONFIG_CREATE', original)
  })

  for (const blank of BLANKS) {
    void test(`allows a missing configuration file when it holds ${JSON.stringify(blank)}`, () => {
      setEnv('APOLLO_DISABLE_CONFIG_CREATE', blank)

      assert.doesNotThrow(() => new ApolloConf(configFile))
    })
  }

  void test('refuses a missing configuration file when it is set', () => {
    setEnv('APOLLO_DISABLE_CONFIG_CREATE', '1')

    assert.throws(() => new ApolloConf(configFile), ConfigError)
  })
})

function apollo(profile: string, ...args: string[]) {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'bin/dev.js', ...args, '--config-file', configFile],
    {
      cwd: PACKAGE_DIR,
      env: { ...process.env, APOLLO_PROFILE: profile },
      encoding: 'utf8',
      timeout: 14_000,
    },
  )
  return `${result.stdout}${result.stderr}`
}

const COMMANDS: { name: string; args: string[]; says: RegExp }[] = [
  { name: 'status', args: ['status'], says: /default: Logged in/ },
  {
    name: 'config',
    args: ['config', 'address'],
    says: /http:\/\/127\.0\.0\.1:1/,
  },
  { name: 'login', args: ['login', '--force'], says: /Undefined access type/ },
  { name: 'logout', args: ['logout'], says: /^$/ },
]

void describe('a blank APOLLO_PROFILE', () => {
  beforeEach(() => {
    fs.writeFileSync(
      configFile,
      `default:\n  address: ${ADDRESS}\n  accessToken: token\nother:\n  address: ${ADDRESS}\n`,
    )
  })

  for (const { name, args, says } of COMMANDS) {
    for (const blank of BLANKS) {
      void test(
        `leaves ${name} on the default profile when it holds ${JSON.stringify(blank)}`,
        TIMEOUT,
        () => {
          assert.match(apollo(blank, ...args), says)
          assert.equal(
            fs.readFileSync(configFile, 'utf8').includes('accessToken: token'),
            name !== 'logout',
          )
        },
      )
    }
  }

  for (const blank of BLANKS) {
    void test(
      `leaves the --profile choice in force when it holds ${JSON.stringify(blank)}`,
      TIMEOUT,
      () => {
        assert.match(
          apollo(blank, 'status', '--profile', 'other'),
          /other: Logged out/,
        )
      },
    )
  }

  void test('covers every command and blank spelling', () => {
    assert.deepEqual(
      COMMANDS.map((command) => command.name),
      ['status', 'config', 'login', 'logout'],
    )
    assert.deepEqual(BLANKS, ['', '   '])
  })
})
