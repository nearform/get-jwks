'use strict'

const { readFileSync } = require('node:fs')
const { createSecureServer } = require('node:http2')
const path = require('node:path')
const { test } = require('node:test')
const { Agent, fetch } = require('undici')

const { jwks } = require('./constants')

const buildGetJwks = require('../src/get-jwks')

test('reaches an issuer that only speaks HTTP/2 with the fetch of an undici that allows it', async t => {
  const server = createSecureServer({
    key: readFileSync(path.join(__dirname, 'localhost-key.pem')),
    cert: readFileSync(path.join(__dirname, 'localhost-cert.pem')),
  })
  server.on('stream', (stream, headers) => {
    const issuer = `https://localhost:${server.address().port}/`
    const body =
      headers[':path'] === '/.well-known/openid-configuration'
        ? { issuer, jwks_uri: `${issuer}.well-known/certs` }
        : jwks
    stream.respond({ ':status': 200, 'content-type': 'application/json' })
    stream.end(JSON.stringify(body))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))

  const dispatcher = new Agent({
    allowH2: true,
    connect: { rejectUnauthorized: false },
  })
  t.after(async () => {
    await dispatcher.close()
    await new Promise(resolve => server.close(resolve))
  })

  const getJwks = buildGetJwks({
    providerDiscovery: true,
    fetch,
    fetchOptions: { dispatcher },
  })

  const key = jwks.keys[1]
  const jwk = await getJwks.getJwk({
    domain: `https://localhost:${server.address().port}`,
    alg: key.alg,
    kid: key.kid,
  })

  t.assert.deepStrictEqual(jwk, key)
})
