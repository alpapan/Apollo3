import { validationRegistry } from '@apollo-annotation/shared'
import type { ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { Test, type TestingModule } from '@nestjs/testing'

import { Role } from '../utils/role/role.enum.js'
import { AuthorizationValidation } from '../utils/validation/AuthorizationValidation.js'
import { ValidationGuard } from '../utils/validation/validation.guards.js'

import { UsersController } from './users.controller.js'
import { UsersService } from './users.service.js'

function makeFindAdminContext(role: Role): ExecutionContext {
  const handler: unknown = Object.getOwnPropertyDescriptor(
    UsersController.prototype,
    'findAdmin',
  )?.value
  const request = {
    user: { role, username: 'test-user', email: 'test@example.org', id: 'u1' },
    body: {},
  }
  return {
    getHandler: () => handler,
    getClass: () => UsersController,
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext
}

const FIND_ADMIN_ROLE_CASES: readonly [Role, boolean][] = [
  [Role.None, false],
  [Role.ReadOnly, false],
  [Role.User, false],
  [Role.Admin, true],
]

describe('UsersController', () => {
  let controller: UsersController
  let moduleRef: TestingModule
  let guard: ValidationGuard
  let authValidation: AuthorizationValidation

  beforeEach(async () => {
    authValidation = new AuthorizationValidation()
    validationRegistry.registerValidation(authValidation)

    moduleRef = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [{ provide: UsersService, useValue: {} }],
    }).compile()

    controller = moduleRef.get<UsersController>(UsersController)
    guard = new ValidationGuard(new Reflector())
  })

  afterEach(async () => {
    await moduleRef.close()
    validationRegistry.validations.delete(authValidation)
  })

  it('should be defined', () => {
    expect(controller).toBeDefined()
  })

  it('covers all four roles on findAdmin', () => {
    expect(FIND_ADMIN_ROLE_CASES).toHaveLength(4)
    expect(new Set(FIND_ADMIN_ROLE_CASES.map(([r]) => r))).toEqual(
      new Set([Role.None, Role.ReadOnly, Role.User, Role.Admin]),
    )
  })

  it.each(FIND_ADMIN_ROLE_CASES)(
    'authorises findAdmin for role %s -> %s',
    async (role, expected) => {
      const allowed = await guard.canActivate(makeFindAdminContext(role))
      expect(allowed).toBe(expected)
    },
  )
})
