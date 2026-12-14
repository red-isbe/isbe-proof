import { describe, expect, it, vi } from 'vitest'
import {
    DEFAULT_VERIFIER_URL,
    PRODUCTION_CHAIN_ID,
    isbeNetwork,
    verificationBaseUrl,
    verifierUrlProblem,
} from '../../../src/infrastructure/config/isbe-networks.js'

const PRE = 11073
const PRO = 33073

describe('ISBE networks', () => {
    it('GIVEN the chain ids of PRE and PRO WHEN looking them up THEN returns their registry, verifier and DID network', () => {
        expect(isbeNetwork(PRE)).toMatchObject({ name: 'ISBE PRE', evidenceRegistry: '0xD44c2BcE325c2165b675E2969c8a1046444b63E4', verifierUrl: 'https://proof.pre.redisbe.com/', didNetwork: 'uc-pre' })
        expect(isbeNetwork(PRO)).toMatchObject({ name: 'ISBE PRO', evidenceRegistry: '0xCf6eb311780F49BcD8A49c9d9AF17A1f79d9842B', verifierUrl: 'https://proof.redisbe.com/', didNetwork: 'uc' })
        expect(PRODUCTION_CHAIN_ID).toBe(PRO)
        expect(isbeNetwork(1337)).toBeNull()
        expect(isbeNetwork(null)).toBeNull()
    })

    it('GIVEN no configured verifier WHEN resolving it THEN takes the network\'s, or production\'s for any other', () => {
        expect(verificationBaseUrl(undefined, PRE)).toBe('https://proof.pre.redisbe.com/')
        expect(verificationBaseUrl(undefined, PRO)).toBe('https://proof.redisbe.com/')
        expect(verificationBaseUrl(undefined, 1337)).toBe(DEFAULT_VERIFIER_URL)
        expect(verificationBaseUrl(undefined, null)).toBe(DEFAULT_VERIFIER_URL)
        expect(DEFAULT_VERIFIER_URL).toBe('https://proof.redisbe.com/')
    })

    it('GIVEN the DEV verifier configured WHEN resolving it on the shared DEV/PRE chain id THEN it wins over the network', () => {
        // DEV and PRE share chain id 11073: DEV is told apart only by its configuration.
        expect(verificationBaseUrl('https://proof.dev.redisbe.com', PRE)).toBe('https://proof.dev.redisbe.com/')
    })

    it('GIVEN a self-hosted verifier WHEN resolving it THEN it wins over the network, normalised', () => {
        expect(verificationBaseUrl('https://verify.entity.example/isbe//', PRE)).toBe('https://verify.entity.example/isbe/')
        expect(verificationBaseUrl('https://verify.entity.example/isbe', PRO)).toBe('https://verify.entity.example/isbe/')
        expect(verificationBaseUrl('http://localhost:3000', 1337)).toBe('http://localhost:3000/')
        // Plain http outside PRO, as ISBE Stamp allowed: a development or self-hosted verifier.
        expect(verificationBaseUrl('http://verifier.dev.lan:3000', PRE)).toBe('http://verifier.dev.lan:3000/')
        expect(verificationBaseUrl('http://192.168.1.10:3000', null)).toBe('http://192.168.1.10:3000/')
    })

    it.each([
        ['the DEV verifier', 'https://proof.dev.redisbe.com/'],
        ['the PRE verifier', 'https://proof.pre.redisbe.com/'],
        ['the previous PRE portal', 'https://verifier.pre.portal.redisbe.com'],
        ['localhost', 'http://localhost:3000'],
        ['plain http', 'http://verify.entity.example'],
        ['a private host', 'https://verifier.corp.internal'],
    ])('GIVEN %s configured on ISBE PRO WHEN resolving it THEN the QR points to production and the reason is reported', (_case, configured) => {
        const rejected = vi.fn()

        expect(verificationBaseUrl(configured, PRO, rejected)).toBe('https://proof.redisbe.com/')
        expect(rejected).toHaveBeenCalledOnce()
        expect(verifierUrlProblem(configured, PRO)).not.toBeNull()
    })

    it('GIVEN a non-production verifier WHEN the network is not PRO THEN it is allowed', () => {
        expect(verifierUrlProblem('https://proof.pre.redisbe.com/', PRE)).toBeNull()
        expect(verifierUrlProblem('http://localhost:3000', null)).toBeNull()
    })
})
