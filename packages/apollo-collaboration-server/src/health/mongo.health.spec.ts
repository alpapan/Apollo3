import { jest } from '@jest/globals'
import { HealthIndicatorService } from '@nestjs/terminus'
import type { Connection } from 'mongoose'

import { MongoHealthIndicator } from './mongo.health.js'

const DOWN = { mongo: { status: 'down', message: 'MongoDB did not answer' } }

/** A driver connection whose ping is `ping`; with no ping it has no database. */
function indicatorFor(ping?: () => Promise<unknown>) {
  const connection = ping ? { db: { admin: () => ({ ping }) } } : {}
  return new MongoHealthIndicator(
    connection as unknown as Connection,
    new HealthIndicatorService(),
  )
}

describe('MongoHealthIndicator', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  it('is up when MongoDB answers the ping', async () => {
    await expect(
      indicatorFor(async () => ({ ok: 1 })).check(),
    ).resolves.toEqual({ mongo: { status: 'up' } })
  })

  it('is down when the ping fails, and does not repeat the error', async () => {
    const indicator = indicatorFor(async () => {
      throw new Error('mongodb://root:password@mongo:27017 refused')
    })
    await expect(indicator.check()).resolves.toEqual(DOWN)
  })

  it('is down before the connection has a database', async () => {
    await expect(indicatorFor().check()).resolves.toEqual(DOWN)
  })

  it('is down when MongoDB does not answer within two seconds', async () => {
    jest.useFakeTimers()
    const result = indicatorFor(
      async () => new Promise(() => undefined),
    ).check()
    await jest.advanceTimersByTimeAsync(2000)
    await expect(result).resolves.toEqual(DOWN)
  })
})
