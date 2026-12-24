import { types } from '@jbrowse/mobx-state-tree'
import { describe, expect, it } from '@jest/globals'

import { ApolloJobModel, type JobsEntry } from './ApolloJobModel'
import { uploadJobFile } from './util'

/**
 * Real MST session holding the real jobs manager. JBrowse's drawer, snackbar and
 * jobs list widget are stood in for by what the jobs manager calls on them.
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
    aborted: [] as JobsEntry[],
    addAbortedJob(job: JobsEntry) {
      this.aborted.push(job)
    },
    updateJobStatusMessage(jobName: string, message?: string) {
      this.jobs = this.jobs.map((job) =>
        job.name === jobName ? { ...job, statusMessage: message } : job,
      )
    },
  }
  const shown: unknown[] = []
  const notified: string[] = []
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
      notify(message: string) {
        notified.push(message)
      },
    }))
  return { session: Session.create({}), jobsList, shown, notified }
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

  it('leaves the drawer alone when a job is aborted', () => {
    const { session, jobsList, shown, notified } = makeSession()
    const trackSelector = { type: 'HierarchicalTrackSelectorWidget' }
    const job = { name: 'Loading ontology "Sequence Ontology"' }

    session.jobsManager.runJob(job)
    session.showWidget(trackSelector)
    session.jobsManager.abortJob(job.name, 'Server unavailable')

    expect(shown.at(-1)).toBe(trackSelector)
    expect(jobsList.jobs).toEqual([])
    expect(jobsList.aborted).toEqual([
      { name: job.name, statusMessage: 'Server unavailable' },
    ])
    expect(notified).toEqual(['Job aborted'])
  })
})

describe('uploadJobFile', () => {
  const jobName = 'Importing features for Volvox'
  const prefix = 'Error when inserting new features (while uploading file)'

  function startUpload() {
    const fake = makeSession()
    const { session, notified } = fake
    const trackSelector = { type: 'HierarchicalTrackSelectorWidget' }
    session.jobsManager.runJob({ name: jobName })
    session.showWidget(trackSelector)
    const controller = new AbortController()
    const run = (upload: () => Promise<Response>) =>
      uploadJobFile({
        jobsManager: session.jobsManager,
        notify: (message) => {
          notified.push(message)
        },
        jobName,
        errorPrefix: prefix,
        signal: controller.signal,
        upload,
      })
    return { ...fake, trackSelector, controller, run }
  }

  it('returns the id of the stored file', async () => {
    const { run, notified } = startUpload()

    await expect(
      run(() => Promise.resolve(new Response('{"_id":"abc"}'))),
    ).resolves.toBe('abc')
    expect(notified).toEqual([])
  })

  it.each([
    [
      'the server refuses the file',
      () =>
        Promise.resolve(
          new Response('bad GFF3', { status: 400, statusText: 'Bad Request' }),
        ),
      `${prefix} - 400 Bad Request (bad GFF3)`,
    ],
    [
      'the request never completes',
      () => Promise.reject(new TypeError('Failed to fetch')),
      `${prefix} - TypeError: Failed to fetch`,
    ],
  ])(
    'shows the reason without moving the drawer when %s',
    async (_case, upload, reason) => {
      const { run, shown, trackSelector, jobsList, notified } = startUpload()

      await expect(run(upload)).resolves.toBeUndefined()

      expect(notified).toContain(reason)
      expect(shown.at(-1)).toBe(trackSelector)
      expect(jobsList.aborted).toEqual([
        { name: jobName, statusMessage: reason },
      ])
    },
  )

  it('raises no error when the user cancels while a refusal is being read', async () => {
    const { run, session, controller, jobsList, notified } = startUpload()
    const response = new Response('bad GFF3', { status: 400 })
    response.text = () => {
      controller.abort()
      session.jobsManager.abortJob(jobName)
      return Promise.reject(controller.signal.reason as Error)
    }

    await expect(run(() => Promise.resolve(response))).resolves.toBeUndefined()
    expect(notified).toEqual(['Job aborted'])
    expect(jobsList.aborted).toHaveLength(1)
  })

  it('raises no error for an upload the user cancelled', async () => {
    const { run, session, controller, notified } = startUpload()

    controller.abort()
    session.jobsManager.abortJob(jobName)

    await expect(
      run(() => Promise.reject(controller.signal.reason as Error)),
    ).resolves.toBeUndefined()
    expect(notified).toEqual(['Job aborted'])
  })
})
