// Loading jest-fetch-mock puts node-fetch's Response in place of the platform's,
// which reads a web ReadableStream as the text "[object ReadableStream]"
const platformResponse = Object.getOwnPropertyDescriptor(globalThis, 'Response')
const { default: jestFetchMock } = await import('jest-fetch-mock')
jestFetchMock.enableFetchMocks()
if (platformResponse) {
  Object.defineProperty(globalThis, 'Response', platformResponse)
}
