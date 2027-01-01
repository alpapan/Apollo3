import { validationRegistry } from '@apollo-annotation/shared'
import type { ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { Test, type TestingModule } from '@nestjs/testing'

import { Role } from '../utils/role/role.enum.js'
import { AuthorizationValidation } from '../utils/validation/AuthorizationValidation.js'
import { ValidationGuard } from '../utils/validation/validation.guards.js'

import { AssembliesController } from './assemblies.controller.js'
import { AssembliesService } from './assemblies.service.js'

type AssembliesHandlerName =
  | 'checksHead'
  | 'updateChecks'
  | 'findAll'
  | 'findOne'

function makeExecutionContext(
  handlerName: AssembliesHandlerName,
  role: Role,
): ExecutionContext {
  const handler: unknown = Object.getOwnPropertyDescriptor(
    AssembliesController.prototype,
    handlerName,
  )?.value
  const request = {
    user: { role, username: 'test-user', email: 'test@example.org', id: 'u1' },
    body: {},
  }
  return {
    getHandler: () => handler,
    getClass: () => AssembliesController,
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext
}

const ROLE_CASES: readonly [AssembliesHandlerName, Role, boolean][] = [
  ['updateChecks', Role.None, false],
  ['updateChecks', Role.ReadOnly, false],
  ['updateChecks', Role.User, false],
  ['updateChecks', Role.Admin, true],
  ['checksHead', Role.None, false],
  ['checksHead', Role.ReadOnly, false],
  ['checksHead', Role.User, false],
  ['checksHead', Role.Admin, true],
  ['findAll', Role.None, false],
  ['findAll', Role.ReadOnly, true],
  ['findAll', Role.User, true],
  ['findAll', Role.Admin, true],
  ['findOne', Role.None, false],
  ['findOne', Role.ReadOnly, true],
  ['findOne', Role.User, true],
  ['findOne', Role.Admin, true],
]

describe('AssembliesController', () => {
  let controller: AssembliesController
  let moduleRef: TestingModule
  let guard: ValidationGuard
  let authValidation: AuthorizationValidation

  beforeEach(async () => {
    authValidation = new AuthorizationValidation()
    validationRegistry.registerValidation(authValidation)

    moduleRef = await Test.createTestingModule({
      controllers: [AssembliesController],
      providers: [{ provide: AssembliesService, useValue: {} }],
    }).compile()

    controller = moduleRef.get<AssembliesController>(AssembliesController)
    guard = new ValidationGuard(new Reflector())
  })

  afterEach(async () => {
    await moduleRef.close()
    validationRegistry.validations.delete(authValidation)
  })

  it('should be defined', () => {
    expect(controller).toBeDefined()
  })

  it('covers all four controller handlers across all four roles', () => {
    expect(ROLE_CASES).toHaveLength(16)
    expect(new Set(ROLE_CASES.map(([h]) => h))).toEqual(
      new Set(['updateChecks', 'checksHead', 'findAll', 'findOne']),
    )
    expect(new Set(ROLE_CASES.map(([, r]) => r))).toEqual(
      new Set([Role.None, Role.ReadOnly, Role.User, Role.Admin]),
    )
  })

  it.each(ROLE_CASES)(
    'authorises %s for role %s -> %s',
    async (handlerName, role, expected) => {
      const allowed = await guard.canActivate(
        makeExecutionContext(handlerName, role),
      )
      expect(allowed).toBe(expected)
    },
  )
})
