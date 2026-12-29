import {
  type Change,
  isAssemblySpecificChange,
} from '@apollo-annotation/common'
import {
  type ValidationResultSet,
  validationRegistry,
} from '@apollo-annotation/shared'
import { getSession } from '@jbrowse/core/util'

import type { ApolloSessionModel } from './session'
import type { ClientDataStoreModel } from './session/ClientDataStore'
import { changeHandlers, isLocalChange } from './session/changeHandlers'
import { giveGenesBeforeSubmit } from './session/loneMrna'

export interface SubmitOpts {
  /** defaults to true */
  submitToBackend?: boolean
  /** defaults to true */
  addToRecents?: boolean
  /** defaults to undefined */
  internetAccountId?: string
  /** defaults to false */
  updateJobsManager?: boolean
  /**
   * defaults to submitToBackend: a change that is not sent to the server is one
   * it has already accepted, or one being reverted
   */
  preValidate?: boolean
}

export class ChangeManager {
  constructor(private dataStore: ClientDataStoreModel) {}

  recentChanges: Change[] = []
  undoneChanges: Change[] = []

  async submit(change: Change, opts: SubmitOpts = {}) {
    const {
      addToRecents = true,
      submitToBackend = true,
      updateJobsManager = false,
      preValidate = submitToBackend,
    } = opts
    // pre-validate
    const session = getSession(this.dataStore)
    const controller = new AbortController()

    // eslint-disable-next-line @typescript-eslint/unbound-method
    const { jobsManager, isLocked, changeInProgress, setChangeInProgress } =
      getSession(this.dataStore) as unknown as ApolloSessionModel

    if (isLocked) {
      session.notify('Cannot submit changes in locked mode')
      setChangeInProgress(false)
      return
    }

    if (changeInProgress) {
      session.notify(
        'Could not submit change, there is another change still in progress',
      )
      return
    }

    setChangeInProgress(true)

    const job = {
      name: change.typeName,
      statusMessage: 'Pre-validating',
      progressPct: 0,
      cancelCallback: () => {
        controller.abort(
          new DOMException(
            `Cancelling change "${change.typeName}"`,
            'AbortError',
          ),
        )
      },
    }

    if (updateJobsManager) {
      jobsManager.runJob(job)
    }

    if (submitToBackend) {
      giveGenesBeforeSubmit(this.dataStore, change)
    }

    if (preValidate) {
      const result = await validationRegistry.frontendPreValidate(change)
      if (!result.ok) {
        const msg = `Pre-validation failed: "${result.resultsMessages}"`
        if (updateJobsManager) {
          jobsManager.abortJob(job.name, msg)
        }
        session.notify(msg, 'error')
        setChangeInProgress(false)
        return
      }
    }

    const changeName = change.typeName
    const handler = isLocalChange(changeName)
      ? changeHandlers[changeName]
      : undefined
    if (handler) {
      try {
        // submit to client data store
        // @ts-expect-error change not narrowing
        await handler(this.dataStore, change)
      } catch (error) {
        if (updateJobsManager) {
          jobsManager.abortJob(job.name, String(error))
        }
        console.error(error)
        session.notify(
          `Error encountered in client: ${String(error)}. Data may be out of sync, please refresh the page`,
          'error',
        )
        setChangeInProgress(false)
        return
      }
    }

    // post-validate
    const results2 = await validationRegistry.frontendPostValidate(change)
    if (!results2.ok) {
      // revert locally and do not send the invalid change to the server; the
      // change-in-progress flag is released first so the inverse is accepted
      const msg = `Post-validation failed: "${results2.resultsMessages}"`
      if (updateJobsManager) {
        jobsManager.abortJob(job.name, msg)
      }
      session.notify(msg, 'error')
      setChangeInProgress(false)
      await this.undo(change, false)
      return
    }

    if (submitToBackend) {
      if (updateJobsManager) {
        jobsManager.update(job.name, 'Submitting to driver')
      }
      // submit to driver
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const { collaborationServerDriver, getBackendDriver } = this.dataStore
      const backendDriver = isAssemblySpecificChange(change)
        ? // for assembly-specific change, fall back in case it's an
          // add-assembly change, since that won't exist in the driver yet
          getBackendDriver(change.assembly) ?? collaborationServerDriver
        : collaborationServerDriver
      let backendResult: ValidationResultSet
      try {
        backendResult = await backendDriver.submitChange(change, opts)
      } catch (error) {
        if (updateJobsManager) {
          jobsManager.abortJob(job.name, String(error))
        }
        console.error(error)
        session.notify(String(error), 'error')
        setChangeInProgress(false)
        await this.undo(change, false)
        return
      }
      if (!backendResult.ok) {
        const msg = `Post-validation failed: "${backendResult.resultsMessages}"`
        if (updateJobsManager) {
          jobsManager.abortJob(job.name, msg)
        }
        session.notify(msg, 'error')
        setChangeInProgress(false)
        await this.undo(change, false)
        return
      }
      if (change.notification) {
        session.notify(change.notification, 'success')
      }
      if (addToRecents) {
        this.recentChanges.push(change)
        this.undoneChanges = []
      }
    }

    this.dataStore.incrementChangeCount()
    if (updateJobsManager) {
      jobsManager.done(job)
    }
    setChangeInProgress(false)
  }

  async undo(change: Change, submitToBackend = true) {
    const inverseChange = change.getInverse()
    // An inverse restores what the features already held, such as an imported
    // type outside the accepted terms, so it is not pre-validated
    const opts = { submitToBackend, addToRecents: false, preValidate: false }
    return this.submit(inverseChange, opts)
  }

  async redo(change: Change, submitToBackend = true) {
    const opts = { submitToBackend, addToRecents: false }
    return this.submit(change, opts)
  }

  async undoLastChange() {
    const session = getSession(this.dataStore)
    const lastChange = this.recentChanges.pop()
    if (!lastChange) {
      session.notify('No changes to undo!', 'info')
      return
    }
    this.undoneChanges.push(lastChange)
    return this.undo(lastChange)
  }

  async redoLastChange() {
    const session = getSession(this.dataStore)
    const lastChange = this.undoneChanges.pop()
    if (!lastChange) {
      session.notify('No changes to redo!', 'info')
      return
    }
    this.recentChanges.push(lastChange)
    return this.redo(lastChange)
  }
}
