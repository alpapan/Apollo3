import crypto from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { jest } from '@jest/globals'
import { UnauthorizedException } from '@nestjs/common'
import jwt from 'jsonwebtoken'

import {
  TEST_APOLLO_JWT_SECRET,
  makeAuthenticationService,
} from './authentication.test-support.js'

describe('AuthenticationService.rootLogin', () => {
  it('logs in as root when allowed and the password matches', async () => {
    const { service } = makeAuthenticationService({
      ALLOW_ROOT_USER: true,
      ROOT_USER_PASSWORD: 'correct-password',
    })

    const result = await service.rootLogin('correct-password')

    const decoded = jwt.verify(result.token, TEST_APOLLO_JWT_SECRET) as {
      role: string
    }
    expect(decoded.role).toBe('admin')
  })

  it('refuses a correct password when ALLOW_ROOT_USER is unset', async () => {
    const { service } = makeAuthenticationService({
      ROOT_USER_PASSWORD: 'correct-password',
    })

    await expect(service.rootLogin('correct-password')).rejects.toBeInstanceOf(
      UnauthorizedException,
    )
  })

  it('refuses a correct password when ALLOW_ROOT_USER is false', async () => {
    const { service } = makeAuthenticationService({
      ALLOW_ROOT_USER: false,
      ROOT_USER_PASSWORD: 'correct-password',
    })

    await expect(service.rootLogin('correct-password')).rejects.toBeInstanceOf(
      UnauthorizedException,
    )
  })

  it('refuses a missing password when ROOT_USER_PASSWORD is unset', async () => {
    const { service } = makeAuthenticationService({ ALLOW_ROOT_USER: true })

    await expect(
      service.rootLogin(undefined as unknown as string),
    ).rejects.toBeInstanceOf(UnauthorizedException)
  })

  it('refuses an empty password when ROOT_USER_PASSWORD is empty', async () => {
    const { service } = makeAuthenticationService({
      ALLOW_ROOT_USER: true,
      ROOT_USER_PASSWORD: '',
    })

    await expect(service.rootLogin('')).rejects.toBeInstanceOf(
      UnauthorizedException,
    )
  })

  it('refuses a wrong password', async () => {
    const { service } = makeAuthenticationService({
      ALLOW_ROOT_USER: true,
      ROOT_USER_PASSWORD: 'correct-password',
    })

    await expect(service.rootLogin('wrong')).rejects.toBeInstanceOf(
      UnauthorizedException,
    )
  })
})

function serviceReading(file: string) {
  return makeAuthenticationService({
    ALLOW_ROOT_USER: true,
    ROOT_USER_PASSWORD_FILE: file,
  }).service
}

describe('AuthenticationService.rootLogin with ROOT_USER_PASSWORD_FILE', () => {
  const files: string[] = []

  afterEach(() => {
    for (const file of files.splice(0)) {
      rmSync(file, { force: true })
    }
  })

  // A file directly in tmpdir, never a directory around it: tmpdir may be on
  // NFS, where removing a just-written file leaves a hidden .nfs entry that
  // makes removing its directory fail with ENOTEMPTY.
  function passwordFile(text: string) {
    const file = path.join(
      tmpdir(),
      `apollo-root-password-${crypto.randomUUID()}`,
    )
    files.push(file)
    writeFileSync(file, text)
    return file
  }

  it('logs in as root with the trimmed content of the file', async () => {
    const service = serviceReading(passwordFile('correct-password\n'))

    const result = await service.rootLogin('correct-password')

    const decoded = jwt.verify(result.token, TEST_APOLLO_JWT_SECRET) as {
      role: string
    }
    expect(decoded.role).toBe('admin')
  })

  it.each(['', '   ', '\t\n'])(
    'refuses every blank password when the file holds %j',
    async (text) => {
      const service = serviceReading(passwordFile(text))

      for (const attempt of ['', text]) {
        await expect(service.rootLogin(attempt)).rejects.toBeInstanceOf(
          UnauthorizedException,
        )
      }
    },
  )

  it('halts at construction when the file cannot be read', () => {
    const missing = `${passwordFile('')}.missing`

    expect(() => serviceReading(missing)).toThrow('ENOENT')
  })

  it('does not read the file when the root user is not allowed', () => {
    const missing = `${passwordFile('')}.missing`

    expect(() =>
      makeAuthenticationService({ ROOT_USER_PASSWORD_FILE: missing }),
    ).not.toThrow()
  })
})

function rootService() {
  return makeAuthenticationService({
    ALLOW_ROOT_USER: true,
    ROOT_USER_PASSWORD: 'correct-password',
  }).service
}

describe('AuthenticationService.rootLogin password comparison', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it.each(['correct-passworD', 'c', 'correct-password-and-more'])(
    'compares %j in constant time, over inputs of equal length',
    async (attempt) => {
      const compare = jest.spyOn(crypto, 'timingSafeEqual')
      const service = rootService()

      await expect(service.rootLogin(attempt)).rejects.toBeInstanceOf(
        UnauthorizedException,
      )

      expect(
        compare.mock.calls.map(
          ([given, expected]) => given.byteLength === expected.byteLength,
        ),
      ).toEqual([true])
    },
  )

  it.each([undefined, 42, ['correct-password']])(
    'refuses a password that is not text: %j',
    async (attempt) => {
      await expect(
        rootService().rootLogin(attempt as unknown as string),
      ).rejects.toBeInstanceOf(UnauthorizedException)
    },
  )
})
