'use strict'

const { afterEach, beforeEach, test } = require('node:test')
const { default: nock } = require('nock')

const { domain, jwks, oidcConfig } = require('./constants')

const buildGetJwks = require('../src/get-jwks')

beforeEach(() => {
  nock.disableNetConnect()
})

afterEach(() => {
  nock.cleanAll()
  nock.enableNetConnect()
})

const respond = body => new Response(JSON.stringify(body))

test('makes the requests with the fetch it is given', async t => {
  const calls = []
  const getJwks = buildGetJwks({
    providerDiscovery: true,
    fetchOptions: { headers: { accept: 'application/json' } },
    fetch: async (url, init) => {
      calls.push({ url, headers: init.headers })
      return respond(url.endsWith('openid-configuration') ? oidcConfig : jwks)
    },
  })

  const key = jwks.keys[1]
  const jwk = await getJwks.getJwk({ domain, alg: key.alg, kid: key.kid })

  t.assert.deepStrictEqual(jwk, key)
  t.assert.deepStrictEqual(calls, [
    {
      url: `${domain}.well-known/openid-configuration`,
      headers: { accept: 'application/json' },
    },
    { url: oidcConfig.jwks_uri, headers: { accept: 'application/json' } },
  ])
})

test('makes the requests with the global fetch when it is given none', async t => {
  nock(domain).get('/.well-known/jwks.json').reply(200, jwks)
  const getJwks = buildGetJwks()

  const key = jwks.keys[1]
  const jwk = await getJwks.getJwk({ domain, alg: key.alg, kid: key.kid })

  t.assert.deepStrictEqual(jwk, key)
})
