'use strict'

const { LRUCache } = require('lru-cache')
const jwkToPem = require('jwk-to-pem')

const { errorCode, GetJwksError } = require('./error')

const ONE_MINUTE = 60 * 1000
const FIVE_SECONDS = 5 * 1000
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
  const timeout =
    options.timeout || options.fetchOptions?.timeout || FIVE_SECONDS
  const fetchOptions = { ...options.fetchOptions, timeout }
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

  // fetch has no timeout option, each request gets its own abort signal
  function buildFetchOptions() {
    const timeoutSignal = AbortSignal.timeout(timeout)

    if (!fetchOptions.signal) {
      return { ...fetchOptions, signal: timeoutSignal }
    }

    // Node.js 20 can garbage collect a timeout signal that is only referenced
    // by AbortSignal.any, a listener keeps it alive until it fires
    timeoutSignal.addEventListener('abort', () => {}, { once: true })

    return {
      ...fetchOptions,
      signal: AbortSignal.any([fetchOptions.signal, timeoutSignal]),
    }
  }

  async function getJwksUri(normalizedDomain) {
    const response = await fetch(
      `${normalizedDomain}.well-known/openid-configuration`,
      buildFetchOptions(),
    )
    const body = await response.json()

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
    const jwksUri = jwksPath
      ? normalizedDomain + jwksPath
      : providerDiscovery
      ? await getJwksUri(normalizedDomain)
      : `${normalizedDomain}.well-known/jwks.json`

    const response = await fetch(jwksUri, buildFetchOptions())
    const body = await response.json()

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
