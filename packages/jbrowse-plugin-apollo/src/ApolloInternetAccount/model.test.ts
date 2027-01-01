import { readFileSync } from 'node:fs'

import { destroy, isAlive, types } from '@jbrowse/mobx-state-tree'
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals'

type SocketEventHandler = (...args: unknown[]) => void

interface SocketIoClientOptions {
  path?: string
  autoConnect?: boolean
  auth?: (cb: (data: { token: string | null }) => void) => void
}

const socketHandlers = new Map<string, SocketEventHandler>()
const connectMock = jest.fn()
const disconnectMock = jest.fn()
const closeMock = jest.fn()
const onMock = jest.fn((event: string, handler: SocketEventHandler) => {
  socketHandlers.set(event, handler)
})

const fakeSocket = {
  connect: connectMock,
  disconnect: disconnectMock,
  close: closeMock,
  on: onMock,
}

const ioMock = jest.fn(
  (_uri: string, _opts?: SocketIoClientOptions) => fakeSocket,
)

function stubGlobal(key: string, value: unknown): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, {
    value,
    configurable: true,
    writable: true,
  })
  return () => {
    if (original) {
      Object.defineProperty(globalThis, key, original)
    } else {
      Reflect.deleteProperty(globalThis, key)
    }
  }
}

const storageMap = new Map<string, string>()
const sessionStorageStub: Storage = {
  get length() {
    return storageMap.size
  },
  clear() {
    storageMap.clear()
  },
  getItem(key: string) {
    return storageMap.get(key) ?? null
  },
  key(index: number) {
    return [...storageMap.keys()].at(index) ?? null
  },
  removeItem(key: string) {
    storageMap.delete(key)
  },
  setItem(key: string, value: string) {
    storageMap.set(key, value)
  },
}

// Stub sessionStorage before importing model.ts so its module-level
// `inWebWorker` check evaluates false. Keep `window` and `document` unset
// during module load so MUI/Emotion stay in Node mode, then stub them per test.
const restoreSessionStorage = stubGlobal('sessionStorage', sessionStorageStub)

jest.unstable_mockModule('socket.io-client', () => ({
  io: ioMock,
}))
// file-saver is CJS without a statically visible named `saveAs` export under
// Node's --experimental-vm-modules ESM linker (same shim as DownloadGFF3.test.ts).
jest.unstable_mockModule('file-saver', () => ({
  saveAs: jest.fn(),
}))
// Jest's --experimental-vm-modules loader does not expose JSON properties as
// named ESM exports; expose the real version from package.json.
const pluginPackage = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string }
jest.unstable_mockModule('../../package.json', () => ({
  version: pluginPackage.version,
}))

const { default: stateModelFactory } = await import('./model')
const { default: configSchema } = await import('./configSchema')

interface StubSession {
  notify: jest.Mock
  queueDialog: jest.Mock
  apolloDataStore: {
    applyCheckResultUpdates: jest.Mock
    changeManager: { submit: jest.Mock }
  }
  addOrUpdateCollaborator: jest.Mock
  broadcastLocations: jest.Mock
}

function makeStubSession(): StubSession {
  return {
    notify: jest.fn(),
    queueDialog: jest.fn(),
    apolloDataStore: {
      applyCheckResultUpdates: jest.fn(),
      changeManager: { submit: jest.fn() },
    },
    addOrUpdateCollaborator: jest.fn(),
    broadcastLocations: jest.fn(),
  }
}

function stubFetch(_input: unknown, init?: RequestInit): Promise<Response> {
  if (init?.signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'))
  }
  return Promise.resolve({
    ok: true,
    status: 200,
    headers: {
      get() {
        return null
      },
    },
    json() {
      return Promise.resolve({ version: '', changes: [] })
    },
    text() {
      return Promise.resolve('')
    },
    clone() {
      return this
    },
  } as unknown as Response)
}

const AccountModel = stateModelFactory(configSchema)
const TestRoot = types
  .model('TestRoot', {
    configuration: configSchema,
    account: AccountModel,
  })
  .volatile(() => ({
    session: undefined as StubSession | undefined,
  }))
  .actions((self) => ({
    setSession(session: StubSession | undefined) {
      self.session = session
    },
  }))

function toBase64Url(value: string): string {
  return btoa(value)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

function makeJwt(role: string, iat = 1000, expOffsetSec = 3600): string {
  const header = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payload = toBase64Url(
    JSON.stringify({
      username: 'curator',
      email: '0000-0001-0000-0001@apollo.curatorium.local',
      role,
      id: 'u1',
      iat,
      exp: Math.floor(Date.now() / 1000) + expOffsetSec,
    }),
  )
  return `${header}.${payload}.sig`
}

describe('ApolloInternetAccount Socket.IO lifecycle', () => {
  const activeRoots: ReturnType<typeof TestRoot.create>[] = []
  const restorePerTest: (() => void)[] = []

  beforeEach(() => {
    restorePerTest.push(
      stubGlobal('window', {
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      }),
      stubGlobal('document', {
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      }),
      stubGlobal('fetch', stubFetch),
    )
  })

  afterEach(() => {
    for (const root of activeRoots.splice(0)) {
      if (isAlive(root)) {
        destroy(root)
      }
    }
    while (restorePerTest.length > 0) {
      restorePerTest.pop()?.()
    }
    socketHandlers.clear()
    sessionStorage.clear()
    jest.clearAllMocks()
  })

  afterAll(() => {
    restoreSessionStorage()
  })

  it('constructs socket with autoConnect: false, dynamic auth callback, and disconnects on removeToken', () => {
    const internetAccountId = 'apollo-test-account'
    const root = TestRoot.create({
      configuration: {
        internetAccountId,
        name: 'Test Apollo',
        baseURL: 'https://curatorium.example/apollo/',
      },
      account: {
        type: 'ApolloInternetAccount',
        configuration: internetAccountId,
      },
    })
    activeRoots.push(root)

    // Accessing volatile socket triggers io(...)
    expect(root.account.socket).toBe(fakeSocket)
    expect(ioMock).toHaveBeenCalledTimes(1)
    const [firstCall] = ioMock.mock.calls
    expect(firstCall).toBeDefined()
    const [origin, opts] = firstCall
    expect(origin).toBe('https://curatorium.example')
    expect(opts?.path).toBe('/apollo/socket.io/')
    expect(opts?.autoConnect).toBe(false)
    expect(typeof opts?.auth).toBe('function')
    expect(connectMock).not.toHaveBeenCalled()

    const authCallback = opts?.auth
    if (!authCallback) {
      throw new Error('Expected socket.io auth callback')
    }

    const firstAuth = jest.fn()
    sessionStorage.setItem('apollo-test-account-token', 'tok-1')
    authCallback(firstAuth)
    expect(firstAuth).toHaveBeenCalledWith({ token: 'tok-1' })

    const rotatedAuth = jest.fn()
    sessionStorage.setItem('apollo-test-account-token', 'tok-2')
    authCallback(rotatedAuth)
    expect(rotatedAuth).toHaveBeenCalledWith({ token: 'tok-2' })

    // removeToken disconnects socket and clears sessionStorage
    root.account.removeToken()
    expect(disconnectMock).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem('apollo-test-account-token')).toBeNull()
  })

  it('does not connect socket on install("none") and connects in addSocketListeners() for authenticated roles', () => {
    const noneSession = makeStubSession()
    sessionStorage.setItem('apollo-none-account-token', makeJwt('none'))
    const noneAccountId = 'apollo-none-account'
    const noneRoot = TestRoot.create({
      configuration: {
        internetAccountId: noneAccountId,
        name: 'Test Apollo',
        baseURL: 'https://curatorium.example/apollo/',
      },
      account: {
        type: 'ApolloInternetAccount',
        configuration: noneAccountId,
      },
    })
    activeRoots.push(noneRoot)
    // setSession triggers afterAttach's ApolloInternetAccountInstall autorun once.
    noneRoot.setSession(noneSession)
    expect(noneRoot.account.role).toBe('none')
    expect(noneSession.queueDialog).toHaveBeenCalledTimes(1)
    expect(connectMock).not.toHaveBeenCalled()

    const userSession = makeStubSession()
    sessionStorage.setItem('apollo-user-account-token', makeJwt('user'))
    const userAccountId = 'apollo-user-account'
    const userRoot = TestRoot.create({
      configuration: {
        internetAccountId: userAccountId,
        name: 'Test Apollo',
        baseURL: 'https://curatorium.example/apollo/',
      },
      account: {
        type: 'ApolloInternetAccount',
        configuration: userAccountId,
      },
    })
    activeRoots.push(userRoot)
    // Access account to materialize the lazy MST child and run afterAttach.
    void userRoot.account
    // setSession triggers afterAttach's ApolloInternetAccountInstall autorun ->
    // install('user') -> addSocketListeners() once.
    userRoot.setSession(userSession)
    expect(connectMock).toHaveBeenCalledTimes(1)
  })

  it('computes localSessionId dynamically after token rotation for USER_LOCATION and REQUEST_INFORMATION', () => {
    const userSession = makeStubSession()
    sessionStorage.setItem('apollo-rotate-account-token', makeJwt('user', 1000))
    const rotateAccountId = 'apollo-rotate-account'
    const root = TestRoot.create({
      configuration: {
        internetAccountId: rotateAccountId,
        name: 'Test Apollo',
        baseURL: 'https://curatorium.example/apollo/',
      },
      account: {
        type: 'ApolloInternetAccount',
        configuration: rotateAccountId,
      },
    })
    activeRoots.push(root)
    // Access account to materialize the lazy MST child and run afterAttach.
    void root.account
    root.setSession(userSession)

    const userLocationHandler = socketHandlers.get('USER_LOCATION')
    const requestInfoHandler = socketHandlers.get('REQUEST_INFORMATION')
    expect(userLocationHandler).toBeDefined()
    expect(requestInfoHandler).toBeDefined()

    // Rotate token in sessionStorage so current localSessionId becomes "u1-2000"
    sessionStorage.setItem('apollo-rotate-account-token', makeJwt('user', 2000))

    userLocationHandler?.({
      channel: 'USER_LOCATION',
      locations: [],
      userName: 'curator',
      userSessionId: 'u1-2000',
    })
    expect(userSession.addOrUpdateCollaborator).not.toHaveBeenCalled()

    userLocationHandler?.({
      channel: 'USER_LOCATION',
      locations: [],
      userName: 'peer',
      userSessionId: 'u2-2000',
    })
    expect(userSession.addOrUpdateCollaborator).toHaveBeenCalledTimes(1)

    requestInfoHandler?.({
      channel: 'REQUEST_INFORMATION',
      userSessionId: 'u1-2000',
    })
    expect(userSession.broadcastLocations).not.toHaveBeenCalled()

    requestInfoHandler?.({
      channel: 'REQUEST_INFORMATION',
      userSessionId: 'u2-2000',
    })
    expect(userSession.broadcastLocations).toHaveBeenCalledTimes(1)
  })

  it('disconnects and closes socket on beforeDestroy', () => {
    const destroyAccountId = 'apollo-destroy-account'
    const root = TestRoot.create({
      configuration: {
        internetAccountId: destroyAccountId,
        name: 'Test Apollo',
        baseURL: 'https://curatorium.example/apollo/',
      },
      account: {
        type: 'ApolloInternetAccount',
        configuration: destroyAccountId,
      },
    })
    activeRoots.push(root)
    expect(root.account.socket).toBe(fakeSocket)

    destroy(root)
    expect(disconnectMock).toHaveBeenCalledTimes(1)
    expect(closeMock).toHaveBeenCalledTimes(1)
  })
})
