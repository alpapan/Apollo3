import { types } from '@jbrowse/mobx-state-tree'
import { describe, expect, it } from '@jest/globals'

import { ApolloJobModel, type JobsEntry } from './ApolloJobModel'

/**
 * Real MST session holding the real jobs manager. JBrowse's drawer and jobs list
 * widget are stood in for by the two things the jobs manager calls on them.
 */
function makeSession() {
  const jobsList = {
    jobs: [] as JobsEntry[],
    finished: [] as JobsEntry[],
    addJob(job: JobsEntry) {
      this.jobs.push(job)
    },
    removeJob(jobName: string) {
      this.jobs = this.jobs.filter((job) => job.name !== jobName)
    },
    addFinishedJob(job: JobsEntry) {
      this.finished.push(job)
    },
  }
  const shown: unknown[] = []
  const Session = types
    .model('Session', { jobsManager: types.optional(ApolloJobModel, {}) })
    .volatile(() => ({
      rpcManager: {},
      configuration: {},
      widgets: new Map<string, unknown>([['JobsList', jobsList]]),
    }))
    .actions(() => ({
      showWidget(widget: unknown) {
        shown.push(widget)
      },
    }))
  return { session: Session.create({}), jobsList, shown }
}

describe('ApolloJobModel', () => {
  it('leaves the drawer on the widget opened since the job started', () => {
    const { session, jobsList, shown } = makeSession()
    const trackSelector = { type: 'HierarchicalTrackSelectorWidget' }
    const job = { name: 'Loading ontology "Sequence Ontology"' }

    session.jobsManager.runJob(job)
    session.showWidget(trackSelector)
    session.jobsManager.done(job)

    expect(shown.at(-1)).toBe(trackSelector)
    expect(jobsList.jobs).toEqual([])
    expect(jobsList.finished.map((finished) => finished.name)).toEqual([
      job.name,
    ])
  })
})
