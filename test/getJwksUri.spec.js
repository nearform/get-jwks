'use strict'

const { beforeEach, afterEach, test, describe } = require('node:test')
const { default: nock } = require('nock')

const { domain } = require('./constants')

const buildGetJwks = require('../src/get-jwks')
const { GetJwksError, errorCode } = require('../src/error')

beforeEach(() => {
  nock.disableNetConnect()
})

afterEach(() => {
  nock.cleanAll()
  nock.enableNetConnect()
})

test('throw error if the discovery request fails', async t => {
  nock(domain)
    .get('/.well-known/openid-configuration')
    .reply(500, { msg: 'baam' })
  const getJwks = buildGetJwks({ providerDiscovery: true })

  const expectedError = {
    name: GetJwksError.name,
    code: errorCode.OPENID_CONFIGURATION_REQUEST_FAILED,
    body: { msg: 'baam' },
  }

  await t.assert.rejects(getJwks.getJwksUri(domain), expectedError)
})

test(
  'throw error if the discovery request has no jwks_uri property',
  async t => {
    nock(domain)
      .get('/.well-known/openid-configuration')
      .reply(200, { msg: 'baam' })
    const getJwks = buildGetJwks({ providerDiscovery: true })

    const expectedError = {
      name: GetJwksError.name,
      code: errorCode.NO_JWKS_URI,
    }

    await t.assert.rejects(getJwks.getJwksUri(domain), expectedError)
  },
)

describe('timeout', () => {
  let originalFetch

  beforeEach(() => {
    originalFetch = global.fetch
    global.fetch = () =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ jwks_uri: 'http://localhost' }),
      })
  })

  afterEach(() => {
    global.fetch = originalFetch
  })

  test('timeout defaults to 5 seconds', async t => {
    const timeoutSignal = t.mock.method(AbortSignal, 'timeout')
    const getJwks = buildGetJwks()
    await getJwks.getJwksUri(domain)
    t.assert.deepStrictEqual(
      timeoutSignal.mock.calls.map(call => call.arguments),
      [[5000]],
    )
  })

  test('ensures that timeout is set to 10 seconds', async t => {
    const timeoutSignal = t.mock.method(AbortSignal, 'timeout')
    const getJwks = buildGetJwks({ fetchOptions: { timeout: 10000 } })
    await getJwks.getJwksUri(domain)
    t.assert.deepStrictEqual(
      timeoutSignal.mock.calls.map(call => call.arguments),
      [[10000]],
    )
  })

  test('rejects if the request takes longer than the timeout', async t => {
    global.fetch = slowFetch(() => ({ jwks_uri: 'http://localhost' }))
    const getJwks = buildGetJwks({ fetchOptions: { timeout: 50 } })

    await t.assert.rejects(getJwks.getJwksUri(domain), { name: 'TimeoutError' })
  })
})

// like fetch, it stops when the signal aborts
function slowFetch(bodyFor, delay = 500) {
  return (url, options) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, delay, {
        ok: true,
        json: () => Promise.resolve(bodyFor(url)),
      })
      options.signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer)
          reject(options.signal.reason)
        },
        { once: true },
      )
    })
}
