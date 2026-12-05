import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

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
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function passwordFile(text: string) {
    const dir = mkdtempSync(path.join(tmpdir(), 'apollo-root-password-'))
    dirs.push(dir)
    const file = path.join(dir, 'password')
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
    const missing = path.join(path.dirname(passwordFile('')), 'missing')

    expect(() => serviceReading(missing)).toThrow('ENOENT')
  })

  it('does not read the file when the root user is not allowed', () => {
    const missing = path.join(path.dirname(passwordFile('')), 'missing')

    expect(() =>
      makeAuthenticationService({ ROOT_USER_PASSWORD_FILE: missing }),
    ).not.toThrow()
  })
})
