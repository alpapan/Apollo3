import { getParent } from '@jbrowse/mobx-state-tree'

import type { ApolloInternetAccountModel } from '../ApolloInternetAccount/model'
import type { ApolloSessionModel } from '../session'
import type { ApolloRootModel } from '../types'

export async function createFetchErrorMessage(
  response: Response,
  additionalText?: string,
): Promise<string> {
  let errorMessage
  try {
    errorMessage = await response.text()
  } catch {
    errorMessage = ''
  }
  const responseMessage = `${response.status} ${response.statusText}${
    errorMessage ? ` (${errorMessage})` : ''
  }`
  return `${additionalText ? `${additionalText} - ` : ''}${responseMessage}`
}

interface UploadJobFileArgs {
  jobsManager: { abortJob(jobName: string, msg?: string): void }
  notify: (message: string, level: 'error') => void
  jobName: string
  errorPrefix: string
  signal: AbortSignal
  upload: () => Promise<Response>
}

/**
 * Uploads a file for a running job and returns the stored file's id. A failed
 * upload aborts the job, raises the reason as an error notification and returns
 * undefined. A cancelled upload returns undefined only: cancelling the job
 * aborts it.
 */
export async function uploadJobFile({
  jobsManager,
  notify,
  jobName,
  errorPrefix,
  signal,
  upload,
}: UploadJobFileArgs): Promise<string | undefined> {
  // a cancelled job is already aborted and removed from the jobs list
  function fail(message: string) {
    if (!signal.aborted) {
      jobsManager.abortJob(jobName, message)
      notify(message, 'error')
    }
  }
  try {
    const response = await upload()
    if (!response.ok) {
      fail(await createFetchErrorMessage(response, errorPrefix))
      return
    }
    const { _id } = (await response.json()) as { _id: string }
    return _id
  } catch (error) {
    if (!signal.aborted) {
      console.error(error)
    }
    fail(`${errorPrefix} - ${String(error)}`)
    return
  }
}

/** given a session, get our ApolloInternetAccount */
export function getApolloInternetAccount(session: ApolloSessionModel) {
  const { internetAccounts } = getParent<ApolloRootModel>(session)
  return internetAccounts.find((ia) => ia.type === 'ApolloInternetAccount') as
    | ApolloInternetAccountModel
    | undefined
}

export * from './annotationFeatureUtils'
export * from './glyphUtils'
export * from './mouseEventsUtils'
