/**
 * The removal of temporary directories. The filesystem is stood in for: what an
 * NFS client answers while a file is held cannot be produced on request.
 */

import fs from 'node:fs'

import { jest } from '@jest/globals'

import { removeTempDir, removeTempDirAsync } from './removeTempDir.test-support.js'

const DIRECTORY = '/stand-in/apollo-removal'
const WAIT_MS = 100

function failure(code: string, message: string) {
  return Object.assign(new Error(message), { code })
}

/** What one `rmSync` call does: the error it throws, if any, and what it leaves. */
interface Attempt {
  error?: Error
  left: boolean
}

const GONE: Attempt = { left: false }
const NOT_EMPTY = failure('ENOTEMPTY', 'directory not empty')
// Node gives this one an empty code.
const BUSY = failure('', 'Unknown error: Device or resource busy')

const WAITED_OUT: [string, Attempt][] = [
  ['ENOTEMPTY', { error: NOT_EMPTY, left: true }],
  ['resource busy', { error: BUSY, left: true }],
  ['a normal return that leaves the directory', { left: true }],
]

/** Answer the removal with `attempts` in turn, the last one for good. */
function standIn(...attempts: Attempt[]) {
  let calls = 0
  let left = true
  jest.spyOn(fs, 'rmSync').mockImplementation(() => {
    const attempt = attempts[Math.min(calls, attempts.length - 1)] ?? GONE
    calls += 1
    const { error, left: remaining } = attempt
    left = remaining
    if (error) {
      throw error
    }
  })
  jest.spyOn(fs, 'existsSync').mockImplementation(() => left)
  return () => calls
}

const REMOVERS = [
  {
    name: 'removeTempDir',
    remove: (directory: string, waitMs: number) =>
      Promise.resolve().then(() => {
        removeTempDir(directory, waitMs)
      }),
  },
  { name: 'removeTempDirAsync', remove: removeTempDirAsync },
]

afterEach(() => {
  jest.restoreAllMocks()
})

it('covers both forms and every failure that is waited out', () => {
  expect(REMOVERS.map(({ name }) => name)).toEqual([
    'removeTempDir',
    'removeTempDirAsync',
  ])
  expect(WAITED_OUT.map(([name]) => name)).toEqual([
    'ENOTEMPTY',
    'resource busy',
    'a normal return that leaves the directory',
  ])
})

describe.each(REMOVERS)('$name', ({ remove }) => {
  const run = (waitMs: number) => remove(DIRECTORY, waitMs)

  it.each(WAITED_OUT)('tries again after %s', async (_name, attempt) => {
    const calls = standIn(attempt, GONE)
    await expect(run(WAIT_MS)).resolves.toBeUndefined()
    expect(calls()).toBe(2)
  })

  it('throws any other error at once', async () => {
    const denied = failure('EACCES', 'permission denied')
    const calls = standIn({ error: denied, left: true }, GONE)
    await expect(run(WAIT_MS)).rejects.toBe(denied)
    expect(calls()).toBe(1)
  })

  it('throws the last removal error once the wait is over', async () => {
    const calls = standIn({ error: NOT_EMPTY, left: true })
    await expect(run(WAIT_MS)).rejects.toBe(NOT_EMPTY)
    expect(calls()).toBeGreaterThan(1)
  })

  it('names a directory that is still there once the wait is over', async () => {
    standIn({ left: true })
    await expect(run(WAIT_MS)).rejects.toThrow(
      `the directory is still there after removal: ${DIRECTORY}`,
    )
  })
})
