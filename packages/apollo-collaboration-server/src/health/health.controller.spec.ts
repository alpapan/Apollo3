import { ServiceUnavailableException } from '@nestjs/common'
import { getConnectionToken } from '@nestjs/mongoose'
import { TerminusModule } from '@nestjs/terminus'
import { Test, type TestingModule } from '@nestjs/testing'

import { HealthController } from './health.controller.js'
import { MongoHealthIndicator } from './mongo.health.js'

describe('HealthController', () => {
  let controller: HealthController
  let module: TestingModule
  let mongoAnswers: boolean

  const ping = async () => {
    if (!mongoAnswers) {
      throw new Error('no answer')
    }
    return { ok: 1 }
  }

  beforeEach(async () => {
    mongoAnswers = true
    module = await Test.createTestingModule({
      imports: [TerminusModule.forRoot({ logger: false })],
      controllers: [HealthController],
      providers: [
        MongoHealthIndicator,
        {
          provide: getConnectionToken(),
          useValue: { db: { admin: () => ({ ping }) } },
        },
      ],
    }).compile()

    controller = module.get<HealthController>(HealthController)
  })

  afterEach(async () => {
    await module.close()
  })

  it('should report the package version', () => {
    expect(controller.getVersion().version).toMatch(/^\d+\.\d+\.\d+/)
  })

  it('should be healthy while MongoDB answers', async () => {
    await expect(controller.check()).resolves.toMatchObject({
      status: 'ok',
      details: { mongo: { status: 'up' } },
    })
  })

  it('should answer 503 when MongoDB does not', async () => {
    mongoAnswers = false
    await expect(controller.check()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    )
  })
})
