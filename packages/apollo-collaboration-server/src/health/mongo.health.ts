import { Injectable } from '@nestjs/common'
import { InjectConnection } from '@nestjs/mongoose'
import { HealthIndicatorService } from '@nestjs/terminus'
import type { Connection } from 'mongoose'

// Shorter than the health probe's own limit, so an unreachable database is
// answered as 503 and not as a probe that timed out.
const PING_TIMEOUT_MS = 2000

/** Whether MongoDB answers now, not whether a connection was once opened. */
@Injectable()
export class MongoHealthIndicator {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly indicators: HealthIndicatorService,
  ) {}

  async check() {
    const indicator = this.indicators.check('mongo')
    let timer: NodeJS.Timeout | undefined
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error('MongoDB ping timed out'))
        }, PING_TIMEOUT_MS)
      })
      await Promise.race([this.ping(), timeout])
      return indicator.up()
    } catch {
      // /health is public, and a driver error can carry the connection string.
      return indicator.down('MongoDB did not answer')
    } finally {
      clearTimeout(timer)
    }
  }

  private async ping() {
    const { db } = this.connection
    if (!db) {
      throw new Error('MongoDB is not connected')
    }
    await db.admin().ping()
  }
}
