/**
 * A blank (empty or whitespace-only) setting is unset to the collaboration
 * server: an optional one takes its default, a required one halts, and any
 * other value is used as written.
 */

import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  removeBlankSettings,
  resolveSessionSecret,
  validationSchema,
} from '../utils/envValidation.js'

const PLACEHOLDER = '00000000-0000-0000-0000-000000000000'

const COMPLETE: Record<string, string> = {
  URL: 'http://localhost:3999',
  NAME: 'Apollo',
  MONGODB_URI: 'mongodb://localhost:27017/apollo',
  FILE_UPLOAD_FOLDER: 'uploads',
  JWT_SECRET: PLACEHOLDER,
  CURATORIUM_EXCHANGE_SECRET: PLACEHOLDER,
  SESSION_SECRET: PLACEHOLDER,
}

const BLANKS = ['', ' '.repeat(40), '\t\n']

const SETTINGS = Object.keys(
  (validationSchema.describe() as { keys: Record<string, unknown> }).keys,
)

function validate(env: Record<string, string>) {
  const { error, value } = validationSchema.validate(env)
  return error ? { error: error.message } : { value: value as unknown }
}

function without(name: string) {
  const env = { ...COMPLETE }
  Reflect.deleteProperty(env, name)
  return env
}

describe('validationSchema', () => {
  it('accepts the complete settings these cases start from', () => {
    expect(validate(COMPLETE)).toHaveProperty('value')
  })

  it.each(SETTINGS.flatMap((name) => BLANKS.map((blank) => [name, blank])))(
    'treats %s holding %j exactly as unset',
    (name, blank) => {
      expect(validate({ ...without(name), [name]: blank })).toEqual(
        validate(without(name)),
      )
    },
  )

  it('derives its settings from the schema', () => {
    expect(SETTINGS.length).toBeGreaterThanOrEqual(30)
    expect(SETTINGS).toEqual(
      expect.arrayContaining([
        'CURATORIUM_EXCHANGE_SECRET',
        'SESSION_SECRET',
        'PLUGIN_URLS',
        'PORT',
        'CORS',
      ]),
    )
    expect(BLANKS).toEqual(['', ' '.repeat(40), '\t\n'])
  })

  it('refuses a whitespace-only exchange secret of the minimum length', () => {
    expect(
      validate({ ...COMPLETE, CURATORIUM_EXCHANGE_SECRET: ' '.repeat(32) }),
    ).toEqual({ error: '"CURATORIUM_EXCHANGE_SECRET" is required' })
  })

  it('uses a non-blank value as written', () => {
    expect(validate({ ...COMPLETE, NAME: ' Apollo ' })).toHaveProperty(
      'value.NAME',
      ' Apollo ',
    )
  })

  it('refuses a root password together with a root password file', () => {
    expect(
      validate({
        ...COMPLETE,
        ROOT_USER_PASSWORD: PLACEHOLDER,
        ROOT_USER_PASSWORD_FILE: 'root-password.txt',
      }),
    ).toHaveProperty('error')
  })

  it('accepts a plugin list file without a plugin list', () => {
    expect(
      validate({ ...COMPLETE, PLUGIN_URLS_FILE: 'plugins.txt' }),
    ).toHaveProperty('value.PLUGIN_URLS_FILE', 'plugins.txt')
  })

  it('refuses a plugin list together with a plugin list file', () => {
    expect(
      validate({
        ...COMPLETE,
        PLUGIN_URLS: 'http://localhost/plugin.js',
        PLUGIN_URLS_FILE: 'plugins.txt',
      }),
    ).toHaveProperty('error')
  })
})

describe('removeBlankSettings', () => {
  it('removes the blank settings and Node variables, and nothing else', () => {
    const env = {
      NODE_ENV: ' ',
      NODE_V8_COVERAGE: ' ',
      CORS: '',
      ROOT_USER_PASSWORD: '   ',
      NAME: ' Apollo ',
      UNRELATED: ' ',
    }

    removeBlankSettings(env)

    expect(env).toEqual({ NAME: ' Apollo ', UNRELATED: ' ' })
  })
})

/**
 * On an NFS temporary directory, listing a directory before unlinking a file
 * just written leaves a .nfs silly-rename entry for a few milliseconds, and
 * removing the directory meanwhile fails with ENOTEMPTY (or EBUSY when the
 * entry is unlinked). The file is unlinked by name, and the directory is
 * removed once NFS has released any entry left.
 */
function removeDirectoryOfOneFile(dir: string, name: string) {
  rmSync(path.join(dir, name), { force: true })
  const deadline = Date.now() + 5000
  for (;;) {
    try {
      rmdirSync(dir)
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

describe('resolveSessionSecret', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      removeDirectoryOfOneFile(dir, 'secret')
    }
  })

  function secretFile(text: string) {
    const dir = mkdtempSync(path.join(tmpdir(), 'apollo-session-'))
    dirs.push(dir)
    const file = path.join(dir, 'secret')
    writeFileSync(file, text)
    return file
  }

  it('returns the setting as written', () => {
    expect(resolveSessionSecret({ SESSION_SECRET: ` ${PLACEHOLDER} ` })).toBe(
      ` ${PLACEHOLDER} `,
    )
  })

  it.each(BLANKS)('reads the file when the setting holds %j', (blank) => {
    expect(
      resolveSessionSecret({
        SESSION_SECRET: blank,
        SESSION_SECRET_FILE: secretFile(`${PLACEHOLDER}\n`),
      }),
    ).toBe(PLACEHOLDER)
  })

  it.each(BLANKS)(
    'halts when neither is set and the file holds %j',
    (blank) => {
      expect(() =>
        resolveSessionSecret({ SESSION_SECRET_FILE: blank }),
      ).toThrow('No SESSION_SECRET or SESSION_SECRET_FILE')
    },
  )

  it.each(BLANKS)('halts when the file content is %j', (blank) => {
    expect(() =>
      resolveSessionSecret({ SESSION_SECRET_FILE: secretFile(blank) }),
    ).toThrow('holds no secret')
  })
})

describe('AppModule', () => {
  const original = { ...process.env }

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in original)) {
        Reflect.deleteProperty(process.env, key)
      }
    }
    Object.assign(process.env, original)
  })

  it('loads with blank settings exported, and applies their defaults', async () => {
    for (const name of SETTINGS) {
      Reflect.deleteProperty(process.env, name)
    }
    // A blank NODE_ENV is unset too, so only a `.env` file would be read.
    Object.assign(process.env, COMPLETE, { NODE_ENV: ' ', CORS: ' ', PORT: '' })

    await import('../app.module.js')

    expect(process.env.CORS).toBe('true')
    expect(process.env.PORT).toBe('3999')
  }, 12_000)
})
