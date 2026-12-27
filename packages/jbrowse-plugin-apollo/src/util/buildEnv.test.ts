/**
 * The build configuration reads a blank (empty or whitespace-only) setting as
 * unset.
 */

import { spawnSync } from 'node:child_process'

import { beforeAll, describe, expect, it } from '@jest/globals'

const SETTINGS = ['NODE_ENV', 'JB_UMD', 'JB_CJS', 'JB_ESM_BUNDLE', 'JB_NPM']
const BLANKS = ['', '   ']

// Every file the configuration would write, one name per line.
const LIST_OUTPUTS = `
const { default: configs } = await import('./rolldown/rolldown.config.mjs')
for (const config of configs) {
  for (const output of [config.output].flat()) {
    process.stdout.write(output.file.split('/').pop() + '\\n')
  }
}
`

// The per-test ceiling. One load takes about 1 s on an idle host and over 10 s
// on a saturated one. A Jest timeout cannot interrupt `spawnSync`, so this is
// the only limit on a child that hangs.
const CHILD_TIMEOUT_MS = 15_000

function outputs(overrides: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const name of SETTINGS) {
    Reflect.deleteProperty(env, name)
  }
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', LIST_OUTPUTS],
    {
      cwd: process.cwd(),
      env: { ...env, ...overrides },
      encoding: 'utf8',
      timeout: CHILD_TIMEOUT_MS,
    },
  )
  // At the time limit the child's pipes close before it is killed, so it can
  // exit 1 with an empty stderr: only `error` names the timeout.
  expect(result.error).toBeUndefined()
  expect({
    status: result.status,
    signal: result.signal,
    stderr: result.status === 0 ? '' : result.stderr,
  }).toEqual({ status: 0, signal: null, stderr: '' })
  return result.stdout.trim().split('\n')
}

describe('rolldown configuration', () => {
  let unset: string[] = []

  beforeAll(() => {
    unset = outputs({})
  })

  it.each(SETTINGS.flatMap((name) => BLANKS.map((blank) => [name, blank])))(
    'builds the same files with %s holding %j as with it unset',
    (name, blank) => {
      expect(unset).toContain('jbrowse-plugin-apollo.umd.production.min.js')
      expect(outputs({ [name]: blank })).toEqual(unset)
    },
  )

  it('covers every setting and blank spelling', () => {
    expect(SETTINGS).toEqual([
      'NODE_ENV',
      'JB_UMD',
      'JB_CJS',
      'JB_ESM_BUNDLE',
      'JB_NPM',
    ])
    expect(BLANKS).toEqual(['', '   '])
  })
})
