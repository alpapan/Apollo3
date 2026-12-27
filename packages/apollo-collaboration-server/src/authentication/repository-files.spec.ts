import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { removeTempDir } from '../utils/removeTempDir.test-support.js'

import { repositoryFiles, runGit } from './repository-files.test-support.js'

function write(root: string, relative: string, text = '') {
  const absolute = path.join(root, relative)
  mkdirSync(path.dirname(absolute), { recursive: true })
  writeFileSync(absolute, text)
}

describe('repositoryFiles', () => {
  it('lists the tracked and the new files, not the ignored or removed ones', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'repository-files-'))
    try {
      runGit(root, 'init', '--quiet')
      write(root, '.gitignore', 'ignored.env\n')
      write(root, '.github/workflows/deploy/compose.yml')
      write(root, 'removed.ts')
      runGit(root, 'add', '.')
      rmSync(path.join(root, 'removed.ts'))
      write(root, '.github/workflows/deploy/deploy.test.mjs')
      write(root, 'ignored.env')

      expect(repositoryFiles(root).sort()).toEqual([
        '.github/workflows/deploy/compose.yml',
        '.github/workflows/deploy/deploy.test.mjs',
        '.gitignore',
      ])
    } finally {
      removeTempDir(root)
    }
  })
})
