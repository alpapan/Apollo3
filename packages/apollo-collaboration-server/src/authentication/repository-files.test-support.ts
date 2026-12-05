/** Which files of a checkout a repository-wide guard judges. */

import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import path from 'node:path'

/** The output of a git command run in the checkout at `root`. */
export function runGit(root: string, ...args: string[]): string {
  // A GIT_* variable, as a git hook sets, points git away from `root`.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
  )
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    env,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 10_000,
  })
}

/**
 * Every file of the checkout at `root` that git tracks or would offer to add, as
 * paths relative to `root`.
 */
export function repositoryFiles(root: string): string[] {
  const listed = runGit(
    root,
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
  )
  // The index also names removed files and submodules, and a conflicted file
  // once per side.
  return [...new Set(listed.split('\0'))].filter(
    (relative) =>
      relative !== '' &&
      statSync(path.join(root, relative), {
        throwIfNoEntry: false,
      })?.isFile(),
  )
}
