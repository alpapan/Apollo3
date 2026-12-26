/**
 * Removal of a temporary directory in the tests. It imports only Node's own
 * modules and uses only erasable types, so a `node:test` file can load it too.
 */

import fs from 'node:fs'
import { setTimeout } from 'node:timers/promises'

// A release can take more than 5 s.
const RELEASE_WAIT_MS = 30_000
const RELEASE_POLL_MS = 25
/** Longer than the removal's own wait, so its error is what a test reports. */
export const REMOVAL_HOOK_TIMEOUT_MS = RELEASE_WAIT_MS + 5000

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
 * Try the removal once: true when the directory is gone, false when a held file
 * is in the way and there is still time.
 *
 * `rmSync` can return normally and leave the tree in place when a held file is
 * released during the removal, so only an absent directory counts as removed.
 *
 * @throws when the deadline has passed (the last removal error, if there was
 * one), and any other removal error at once.
 */
function tryRemove(directory: string, deadline: number): boolean {
  let failure: Error | undefined
  try {
    fs.rmSync(directory, { recursive: true, force: true })
    if (!fs.existsSync(directory)) {
      return true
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
  return false
}

/**
 * Remove `directory` and everything under it, waiting out a briefly held file.
 * It blocks the thread, so it suits a file held by another process or by the
 * NFS client.
 *
 * The wait has one deadline for the whole removal. `maxRetries` of `rm` is not
 * used: it applies again to every entry at every level of the tree.
 */
export function removeTempDir(
  directory: string,
  waitMs: number = RELEASE_WAIT_MS,
): void {
  const deadline = Date.now() + waitMs
  const pause = new Int32Array(new SharedArrayBuffer(4))
  while (!tryRemove(directory, deadline)) {
    Atomics.wait(pause, 0, 0, RELEASE_POLL_MS)
  }
}

/**
 * `removeTempDir` for code under test that closes its own streams: the event
 * loop keeps running between attempts. A Jest hook calling it needs a timeout
 * of `REMOVAL_HOOK_TIMEOUT_MS`.
 */
export async function removeTempDirAsync(
  directory: string,
  waitMs: number = RELEASE_WAIT_MS,
): Promise<void> {
  const deadline = Date.now() + waitMs
  while (!tryRemove(directory, deadline)) {
    await setTimeout(RELEASE_POLL_MS)
  }
}
