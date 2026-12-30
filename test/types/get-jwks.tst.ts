import { expect } from 'tstyche'
import Cache from '../../src/cache'
import buildGetJwks, { GetJwksOptions, GetPublicKeyOptions, JWK, JWKSignature } from '../../src/get-jwks'
import * as undici from "undici-types";
import { Agent, fetch as undiciFetch } from "undici";

const { getPublicKey, getJwk, getJwksUri, cache, staleCache } = buildGetJwks()

expect(getJwk).type.toBe<(signature: JWKSignature) => Promise<JWK>>()
expect(getJwksUri).type.toBe<(normalizedDomain: string) => Promise<string>>()
expect(getPublicKey).type.toBe<(options?: GetPublicKeyOptions) => Promise<string>>()
expect(cache).type.toBe<Cache<string, JWK>>()
expect(staleCache).type.toBe<Cache<string, JWK>>()
expect({ dispatcher: undici.getGlobalDispatcher() }).type.toBeAssignableTo<GetJwksOptions['fetchOptions']>()
expect(fetch).type.toBeAssignableTo<GetJwksOptions['fetch']>()
expect(undiciFetch).type.toBeAssignableTo<GetJwksOptions['fetch']>()
expect({
  providerDiscovery: true,
  fetch: undiciFetch,
  fetchOptions: { dispatcher: new Agent({ allowH2: true }) },
}).type.toBeAssignableTo<GetJwksOptions>()
expect({ dispatcher: {} }).type.not.toBeAssignableTo<GetJwksOptions['fetchOptions']>()
