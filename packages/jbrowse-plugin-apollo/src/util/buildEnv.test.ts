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
      timeout: 6000,
    },
  )
  expect(result.status).toBe(0)
  return result.stdout.trim().split('\n')
}

describe('rolldown configuration', () => {
  let unset: string[] = []

  beforeAll(() => {
    unset = outputs({})
  }, 14_000)

  it.each(SETTINGS.flatMap((name) => BLANKS.map((blank) => [name, blank])))(
    'builds the same files with %s holding %j as with it unset',
    (name, blank) => {
      expect(unset).toContain('jbrowse-plugin-apollo.umd.production.min.js')
      expect(outputs({ [name]: blank })).toEqual(unset)
    },
    14_000,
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
