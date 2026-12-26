/**
 * Removal of a temporary directory in the tests.
 */

import fs from 'node:fs'

// A release can take more than 5 s.
const RELEASE_WAIT_MS = 30_000
const RELEASE_POLL_MS = 25

/**
 * On NFS a file removed while still held stays as `.nfs<id>` until it is
 * released, and the directory removal fails with ENOTEMPTY or "resource busy"
 * until then. Node gives the latter no code.
 */
function isHeldOpen(error: unknown): boolean {
  const { code, message } = error as { code?: string; message?: string }
  return code === 'ENOTEMPTY' || /resource busy/i.test(message ?? '')
}

/**
 * Remove `directory` and everything under it, waiting out a briefly held file.
 * `rmSync` can return normally and leave the tree in place, so only an absent
 * directory counts as removed.
 *
 * @throws when the directory is still there after the wait, and any other
 * removal error at once.
 */
export function removeTempDir(directory: string): void {
  const deadline = Date.now() + RELEASE_WAIT_MS
  const pause = new Int32Array(new SharedArrayBuffer(4))
  for (;;) {
    let failure: Error | undefined
    try {
      fs.rmSync(directory, { recursive: true, force: true })
      if (!fs.existsSync(directory)) {
        return
      }
    } catch (error) {
      if (!isHeldOpen(error)) {
        throw error
      }
      failure = error as Error
    }
    if (Date.now() >= deadline) {
      throw (
        failure ??
        new Error(`the directory is still there after removal: ${directory}`)
      )
    }
    Atomics.wait(pause, 0, 0, RELEASE_POLL_MS)
  }
}
