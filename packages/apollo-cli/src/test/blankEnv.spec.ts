/**
 * A blank (empty or whitespace-only) environment variable is unset to the
 * command line client. Runs against a temporary configuration file and no
 * server.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  type TestContext,
  after,
  afterEach,
  before,
  beforeEach,
  describe,
  test,
} from 'node:test'
import { fileURLToPath } from 'node:url'

import { Config } from '@oclif/core'

import { ApolloConf, ConfigError } from '../ApolloConf.js'
import ConfigCommand from '../commands/config.js'
import Login from '../commands/login.js'
import Logout from '../commands/logout.js'
import Status from '../commands/status.js'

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

// On an NFS temporary directory, listing a directory before unlinking a file
// just written leaves a .nfs silly-rename entry for a few milliseconds, and
// removing the directory meanwhile fails with ENOTEMPTY (or EBUSY when the
// entry is unlinked). The configuration file is unlinked by name, and the
// directory is removed once NFS has released any entry left.
function removeConfigDirectory() {
  fs.rmSync(configFile, { force: true })
  const deadline = Date.now() + 5000
  for (;;) {
    try {
      fs.rmdirSync(dir)
      return
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'ENOTEMPTY' ||
        Date.now() > deadline
      ) {
        throw error
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
    }
  }
}

afterEach(removeConfigDirectory)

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

const COMMANDS = [
  { name: 'status', command: Status, args: [], says: /default: Logged in/ },
  {
    name: 'config',
    command: ConfigCommand,
    args: ['address'],
    says: /http:\/\/127\.0\.0\.1:1/,
  },
  {
    name: 'login',
    command: Login,
    args: ['--force'],
    says: /Undefined access type/,
  },
  { name: 'logout', command: Logout, args: [], says: /^$/ },
]

void describe('a blank APOLLO_PROFILE', () => {
  const original = process.env.APOLLO_PROFILE
  let oclif: Config

  before(async () => {
    oclif = await Config.load(PACKAGE_DIR)
  })

  after(() => {
    setEnv('APOLLO_PROFILE', original)
  })

  // Runs the command in this process: starting the client afresh for each case
  // takes most of the per-test time limit. Output is taken from the console, as
  // the test runner reports over process.stdout.
  async function apollo(
    t: TestContext,
    profile: string,
    command: (typeof COMMANDS)[number]['command'],
    args: string[],
  ) {
    setEnv('APOLLO_PROFILE', profile)
    const said: string[] = []
    for (const stream of ['log', 'error'] as const) {
      t.mock.method(console, stream, (...parts: unknown[]) => {
        said.push(parts.join(' '))
      })
    }
    // A failing command sets the exit code of the process running it
    const { exitCode } = process
    try {
      await command.run([...args, '--config-file', configFile], oclif)
    } catch (error) {
      said.push((error as Error).message)
    } finally {
      process.exitCode = exitCode
    }
    return said.join('\n')
  }

  beforeEach(() => {
    fs.writeFileSync(
      configFile,
      `default:\n  address: ${ADDRESS}\n  accessToken: token\nother:\n  address: ${ADDRESS}\n`,
    )
  })

  for (const { name, command, args, says } of COMMANDS) {
    for (const blank of BLANKS) {
      void test(
        `leaves ${name} on the default profile when it holds ${JSON.stringify(blank)}`,
        TIMEOUT,
        async (t: TestContext) => {
          assert.match(await apollo(t, blank, command, args), says)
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
      async (t: TestContext) => {
        assert.match(
          await apollo(t, blank, Status, ['--profile', 'other']),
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
