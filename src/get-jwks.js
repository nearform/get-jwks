'use strict'

const { LRUCache } = require('lru-cache')
const jwkToPem = require('jwk-to-pem')

const { errorCode, GetJwksError } = require('./error')

const ONE_MINUTE = 60 * 1000
const FIVE_SECONDS = 5 * 1000
const MAX_TIMEOUT = 2 ** 31 - 1
const CACHE_KEY_DELIMITER = ':'

function ensureTrailingSlash(domain) {
  return domain[domain.length - 1] === '/' ? domain : `${domain}/`
}

function ensureNoLeadingSlash(path) {
  return path[0] === '/' ? path.substring(1) : path
}

function buildGetJwks(options = {}) {
  const max = options.max || 100
  const ttl = options.ttl || ONE_MINUTE
  const issuersWhitelist = (options.issuersWhitelist || []).map(ensureTrailingSlash)
  const checkIssuer = options.checkIssuer
  const providerDiscovery = options.providerDiscovery || false
  const jwksPath = options.jwksPath
    ? ensureNoLeadingSlash(options.jwksPath)
    : false
  // timeout is not part of RequestInit, it is kept out of what fetch receives
  const { timeout: configuredTimeout, ...fetchOptions } =
    options.fetchOptions || {}
  // AbortSignal.timeout only takes an integer, and fires at once above MAX_TIMEOUT
  const timeout =
    configuredTimeout > 0
      ? Math.min(Math.ceil(configuredTimeout), MAX_TIMEOUT)
      : FIVE_SECONDS
  const staleCache = new LRUCache({ max: max * 2, ttl })
  const cache = new LRUCache({
    max,
    ttl,
    dispose: (value, key) => staleCache.set(key, value),
  })

  function generateCacheKey(alg, kid, normalizedDomain) {
    const encodedKeyParts = [alg, kid, normalizedDomain].map(encodeURIComponent)
    return encodedKeyParts.join(CACHE_KEY_DELIMITER)
  }

  // fetch has no timeout option. The deadline is a timeout signal shared by
  // the requests of one retrieval; a signal passed in fetchOptions aborts the
  // request as well, whichever fires first
  function buildRequestSignal(deadline) {
    const userSignal = fetchOptions.signal

    if (!userSignal) {
      return { signal: deadline, cleanup: () => {} }
    }

    const controller = new AbortController()
    const onUserAbort = () => controller.abort(userSignal.reason)
    const onDeadline = () => controller.abort(deadline.reason)

    if (userSignal.aborted) {
      onUserAbort()
    } else if (deadline.aborted) {
      onDeadline()
    } else {
      userSignal.addEventListener('abort', onUserAbort, { once: true })
      deadline.addEventListener('abort', onDeadline, { once: true })
    }

    return {
      signal: controller.signal,
      cleanup: () => {
        userSignal.removeEventListener('abort', onUserAbort)
        deadline.removeEventListener('abort', onDeadline)
      },
    }
  }

  async function getJwksUri(
    normalizedDomain,
    deadline = AbortSignal.timeout(timeout),
  ) {
    const { signal, cleanup } = buildRequestSignal(deadline)
    let response
    let body

    try {
      response = await fetch(
        `${normalizedDomain}.well-known/openid-configuration`,
        { ...fetchOptions, signal },
      )
      body = await response.json()
    } finally {
      cleanup()
    }

    if (!response.ok) {
      throw new GetJwksError(errorCode.OPENID_CONFIGURATION_REQUEST_FAILED, {
        response,
        body,
      })
    }

    if (!body.jwks_uri) {
      throw new GetJwksError(errorCode.NO_JWKS_URI)
    }

    return body.jwks_uri
  }

  async function getPublicKey(signature) {
    return jwkToPem(await this.getJwk(signature))
  }

  function getJwk(signature) {
    const { domain, alg, kid } = signature

    const normalizedDomain = ensureTrailingSlash(domain)

    if (issuersWhitelist.length && !issuersWhitelist.includes(normalizedDomain)) {
      const error = new GetJwksError(errorCode.DOMAIN_NOT_ALLOWED)
      return Promise.reject(error)
    }

    if (checkIssuer && !checkIssuer(normalizedDomain)) {
      const error = new GetJwksError(errorCode.DOMAIN_NOT_ALLOWED)
      return Promise.reject(error)
    }

    const cacheKey = generateCacheKey(alg, kid, normalizedDomain)
    const cachedJwk = cache.get(cacheKey)

    if (cachedJwk) {
      return cachedJwk
    }

    const jwkPromise = retrieveJwk(normalizedDomain, alg, kid).catch(
      err => {
        const stale = staleCache.get(cacheKey)

        cache.delete(cacheKey)

        if (stale) {
          return stale
        }

        throw err
      }
    )

    cache.set(cacheKey, jwkPromise)

    return jwkPromise
  }

  async function retrieveJwk(normalizedDomain, alg, kid) {
    // one deadline for the discovery request and the JWKS request
    const deadline = AbortSignal.timeout(timeout)
    const jwksUri = jwksPath
      ? normalizedDomain + jwksPath
      : providerDiscovery
      ? await getJwksUri(normalizedDomain, deadline)
      : `${normalizedDomain}.well-known/jwks.json`

    const { signal, cleanup } = buildRequestSignal(deadline)
    let response
    let body

    try {
      response = await fetch(jwksUri, { ...fetchOptions, signal })
      body = await response.json()
    } finally {
      cleanup()
    }

    if (!response.ok) {
      throw new GetJwksError(errorCode.JWKS_REQUEST_FAILED, {
        response,
        body,
      })
    }

    if (!body.keys?.length) {
      throw new GetJwksError(errorCode.NO_JWKS)
    }

    const jwk = body.keys.find(
      key =>
        (alg === undefined || key.alg === undefined || key.alg === alg) &&
        key.kid === kid
    )

    if (!jwk) {
      throw new GetJwksError(errorCode.JWK_NOT_FOUND)
    }

    return jwk
  }

  return {
    generateCacheKey,
    getPublicKey,
    getJwk,
    getJwksUri,
    cache,
    staleCache,
  }
}

module.exports = buildGetJwks
