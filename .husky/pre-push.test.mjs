/**
 * The pre-push hook (./pre-push) refuses any push that would create, update,
 * force-update or delete the branch main on any remote, and lets every other
 * push through. Each case runs a real `git push` from a scratch repository
 * that has the hook installed, into scratch bare repositories.
 *
 * Run: pixi run test-hooks
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { removeTempDir } from '../packages/apollo-collaboration-server/src/utils/removeTempDir.test-support.ts'

const HOOK = new URL('pre-push', import.meta.url)

const GIT_ENV = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
  ),
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'hook test',
  GIT_AUTHOR_EMAIL: 'hook-test@example.invalid',
  GIT_COMMITTER_NAME: 'hook test',
  GIT_COMMITTER_EMAIL: 'hook-test@example.invalid',
}

/**
 * @param {string} cwd
 * @param {string[]} args
 */
function git(cwd, args) {
  const { status, stdout, stderr } = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: GIT_ENV,
  })
  return { status, stdout, stderr }
}

/**
 * @param {string} cwd
 * @param {string[]} args
 * @returns {string} Trimmed standard output
 */
function mustGit(cwd, args) {
  const { status, stdout, stderr } = git(cwd, args)
  assert.equal(status, 0, `git ${args.join(' ')} failed: ${stderr}`)
  return stdout.trim()
}

/**
 * Every ref of a repository with the commit it names, one `ref commit` line
 * each.
 * @param {string} repository
 */
function refs(repository) {
  return mustGit(repository, [
    'for-each-ref',
    '--format=%(refname) %(objectname)',
  ])
}

/**
 * Runs `run` with a scratch work repository on branch curatorium (two
 * commits, a local branch main at the first, a local branch unrelated whose
 * history shares nothing with them) and the bare repositories origin and
 * other, all removed afterwards. The bare repositories' own HEAD is a branch
 * the cases never touch, so a remote never refuses a deletion itself.
 * @param {(scratch: { work: string, origin: string, other: string }) => void} run
 */
function withScratch(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-push-hook-'))
  try {
    const work = path.join(root, 'work')
    const origin = path.join(root, 'origin.git')
    const other = path.join(root, 'other.git')
    const hooks = path.join(root, 'hooks')
    for (const bare of [origin, other]) {
      mustGit(root, ['init', '--bare', '--initial-branch=trunk', bare])
    }
    fs.mkdirSync(hooks)
    fs.copyFileSync(HOOK, path.join(hooks, 'pre-push'))
    fs.chmodSync(path.join(hooks, 'pre-push'), 0o755)
    mustGit(root, ['init', '--initial-branch=curatorium', work])
    mustGit(work, ['config', 'core.hooksPath', hooks])
    mustGit(work, ['remote', 'add', 'origin', origin])
    mustGit(work, ['remote', 'add', 'other', other])
    mustGit(work, ['commit', '--allow-empty', '-m', 'first'])
    mustGit(work, ['branch', 'main'])
    mustGit(work, ['commit', '--allow-empty', '-m', 'second'])
    const orphan = mustGit(work, [
      'commit-tree',
      'HEAD^{tree}',
      '-m',
      'unrelated',
    ])
    mustGit(work, ['update-ref', 'refs/heads/unrelated', orphan])
    run({ work, origin, other })
  } finally {
    removeTempDir(root)
  }
}

/**
 * Pushes `rev` to `ref` on origin without running any hook, to put the remote
 * into the state a case starts from.
 * @param {string} work
 * @param {[string, string][]} seeds Pairs of [local revision, remote ref]
 */
function seed(work, seeds) {
  for (const [rev, ref] of seeds) {
    mustGit(work, ['push', '--no-verify', 'origin', `${rev}:${ref}`])
  }
}

/**
 * @typedef {object} PushCase
 * @property {string} name
 * @property {[string, string][]} seeds Pairs of [local revision, remote ref]
 *   pushed to origin before the case, without the hook
 * @property {string} remote The remote the case pushes to
 * @property {string[]} args Arguments of `git push <remote>`
 */

/** @type {PushCase[]} */
const BLOCKED = [
  {
    name: 'creates main from HEAD',
    seeds: [],
    remote: 'origin',
    args: ['HEAD:refs/heads/main'],
  },
  {
    name: 'creates main from the local branch main',
    seeds: [],
    remote: 'origin',
    args: ['main'],
  },
  {
    name: 'updates main',
    seeds: [['main', 'refs/heads/main']],
    remote: 'origin',
    args: ['HEAD:refs/heads/main'],
  },
  {
    name: 'force-updates main',
    seeds: [['HEAD', 'refs/heads/main']],
    remote: 'origin',
    args: ['--force', 'unrelated:refs/heads/main'],
  },
  {
    name: 'deletes main with an empty source',
    seeds: [['main', 'refs/heads/main']],
    remote: 'origin',
    args: [':refs/heads/main'],
  },
  {
    name: 'deletes main with --delete',
    seeds: [['main', 'refs/heads/main']],
    remote: 'origin',
    args: ['--delete', 'main'],
  },
  {
    name: 'creates main on another remote',
    seeds: [],
    remote: 'other',
    args: ['HEAD:refs/heads/main'],
  },
  {
    name: 'pushes every branch, main among them',
    seeds: [],
    remote: 'origin',
    args: ['--all'],
  },
  {
    name: 'mirrors every ref, main among them',
    seeds: [],
    remote: 'origin',
    args: ['--mirror'],
  },
  {
    name: 'pushes curatorium and main together',
    seeds: [],
    remote: 'origin',
    args: ['HEAD:refs/heads/curatorium', 'HEAD:refs/heads/main'],
  },
]

/**
 * @typedef {PushCase & { ref: string, rev: string | undefined }} AllowedCase
 *   `ref` is the remote ref the case ends with, at `rev` (a local revision),
 *   or absent when `rev` is undefined
 */

/** @type {AllowedCase[]} */
const ALLOWED = [
  {
    name: 'creates curatorium',
    seeds: [],
    remote: 'origin',
    args: ['HEAD:refs/heads/curatorium'],
    ref: 'refs/heads/curatorium',
    rev: 'HEAD',
  },
  {
    name: 'updates curatorium',
    seeds: [['main', 'refs/heads/curatorium']],
    remote: 'origin',
    args: ['HEAD:refs/heads/curatorium'],
    ref: 'refs/heads/curatorium',
    rev: 'HEAD',
  },
  {
    name: 'force-updates curatorium',
    seeds: [['HEAD', 'refs/heads/curatorium']],
    remote: 'origin',
    args: ['--force', 'unrelated:refs/heads/curatorium'],
    ref: 'refs/heads/curatorium',
    rev: 'unrelated',
  },
  {
    name: 'deletes curatorium',
    seeds: [['HEAD', 'refs/heads/curatorium']],
    remote: 'origin',
    args: [':refs/heads/curatorium'],
    ref: 'refs/heads/curatorium',
    rev: undefined,
  },
  {
    name: 'pushes the local branch main to curatorium',
    seeds: [],
    remote: 'origin',
    args: ['main:refs/heads/curatorium'],
    ref: 'refs/heads/curatorium',
    rev: 'main',
  },
  {
    name: 'creates curatorium on another remote',
    seeds: [],
    remote: 'other',
    args: ['HEAD:refs/heads/curatorium'],
    ref: 'refs/heads/curatorium',
    rev: 'HEAD',
  },
  {
    name: 'creates a branch named feature/main',
    seeds: [],
    remote: 'origin',
    args: ['HEAD:refs/heads/feature/main'],
    ref: 'refs/heads/feature/main',
    rev: 'HEAD',
  },
  {
    name: 'creates a branch named main-old',
    seeds: [],
    remote: 'origin',
    args: ['HEAD:refs/heads/main-old'],
    ref: 'refs/heads/main-old',
    rev: 'HEAD',
  },
  {
    name: 'creates a tag named main',
    seeds: [],
    remote: 'origin',
    args: ['HEAD:refs/tags/main'],
    ref: 'refs/tags/main',
    rev: 'HEAD',
  },
]

void describe('pre-push hook', () => {
  void it('covers the push kinds the block has to refuse', () => {
    const names = new Set(BLOCKED.map(({ name }) => name))
    assert.ok(BLOCKED.length >= 10, `blocked cases: ${String(BLOCKED.length)}`)
    for (const known of [
      'creates main from HEAD',
      'updates main',
      'force-updates main',
      'deletes main with an empty source',
      'creates main on another remote',
    ]) {
      assert.ok(names.has(known), `missing blocked case: ${known}`)
    }
    assert.ok(ALLOWED.length >= 9, `allowed cases: ${String(ALLOWED.length)}`)
    for (const known of ['creates curatorium', 'creates a tag named main']) {
      assert.ok(
        ALLOWED.some(({ name }) => name === known),
        `missing allowed case: ${known}`,
      )
    }
  })

  void describe('refuses a push that', () => {
    for (const { name, seeds, remote, args } of BLOCKED) {
      void it(name, () => {
        withScratch(({ work, origin, other }) => {
          seed(work, seeds)
          const target = remote === 'origin' ? origin : other
          const before = refs(target)

          const { status, stderr } = git(work, ['push', remote, ...args])

          assert.notEqual(status, 0, 'the push was not refused')
          assert.match(stderr, /pushes to main are blocked/i)
          assert.match(stderr, /curatorium branch/i)
          assert.equal(refs(target), before, 'the push changed the remote')
        })
      })
    }
  })

  void describe('lets through a push that', () => {
    for (const { name, seeds, remote, args, ref, rev } of ALLOWED) {
      void it(name, () => {
        withScratch(({ work, origin, other }) => {
          seed(work, seeds)
          const target = remote === 'origin' ? origin : other

          const { status, stderr } = git(work, ['push', remote, ...args])

          assert.equal(status, 0, `the push was refused: ${stderr}`)
          const landed = git(target, ['rev-parse', '--verify', '--quiet', ref])
          if (rev === undefined) {
            assert.notEqual(landed.status, 0, `${ref} still exists`)
          } else {
            assert.equal(
              landed.stdout.trim(),
              mustGit(work, ['rev-parse', rev]),
            )
          }
        })
      })
    }
  })
})
