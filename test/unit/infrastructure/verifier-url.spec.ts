import { describe, expect, it } from 'vitest'
import {
    ISBE_VERIFIER_URL,
    InvalidVerifierUrlError,
    isVerifierUrl,
    normalizeVerifierUrl,
    productionVerifierProblem,
} from '../../../src/infrastructure/config/verifier-url.js'

describe('Verifier URL', () => {
    it('GIVEN the confirmed ISBE verifiers WHEN reading them THEN they are the DEV, PRE and PRO ISBE Proof hosts', () => {
        expect(ISBE_VERIFIER_URL).toEqual({
            DEV: 'https://proof.dev.redisbe.com/',
            PRE: 'https://proof.pre.redisbe.com/',
            PRO: 'https://proof.redisbe.com/',
        })
    })

    it.each([
        ['https://proof.redisbe.com', 'https://proof.redisbe.com/'],
        ['https://proof.redisbe.com/', 'https://proof.redisbe.com/'],
        ['https://proof.redisbe.com///', 'https://proof.redisbe.com/'],
        ['  https://proof.pre.redisbe.com  ', 'https://proof.pre.redisbe.com/'],
        ['https://verify.example.org/isbe', 'https://verify.example.org/isbe/'],
        ['https://verify.example.org/isbe//', 'https://verify.example.org/isbe/'],
        ['https://verify.example.org/v/?lang=es#top', 'https://verify.example.org/v/?lang=es#top'],
        ['HTTPS://Proof.RedISBE.com', 'https://proof.redisbe.com/'],
        ['http://localhost:3000', 'http://localhost:3000/'],
        // Plain http stays valid outside ISBE PRO, as in ISBE Stamp: development, local and self-hosted verifiers.
        ['http://verifier.dev.lan:3000', 'http://verifier.dev.lan:3000/'],
        ['http://192.168.1.10:3000/verify', 'http://192.168.1.10:3000/verify/'],
        ['http://verify.example.org', 'http://verify.example.org/'],
    ])('GIVEN %s WHEN normalising THEN gives %s', (input, expected) => {
        expect(normalizeVerifierUrl(input)).toBe(expected)
    })

    it.each([
        ['not a URL', 'not-a-url'],
        ['empty', ''],
        ['another scheme', 'ftp://proof.redisbe.com/'],
        ['a javascript URL', 'javascript:alert(1)'],
        ['a data URL', 'data:text/html,verify'],
        ['a file URL', 'file:///etc/hosts'],
        ['credentials', 'https://user:secret@proof.redisbe.com/'],
        ['credentials over http', 'http://user:secret@verifier.dev.lan/'],
        ['a user name only', 'https://user@proof.redisbe.com/'],
    ])('GIVEN %s WHEN normalising THEN refuses it', (_case, input) => {
        expect(() => normalizeVerifierUrl(input)).toThrow(InvalidVerifierUrlError)
        expect(isVerifierUrl(input)).toBe(false)
    })

    it('GIVEN the production verifier or a public self-hosted one WHEN checking it for production THEN accepts it', () => {
        expect(productionVerifierProblem(ISBE_VERIFIER_URL.PRO)).toBeNull()
        expect(productionVerifierProblem('https://proof.redisbe.com')).toBeNull()
        expect(productionVerifierProblem('https://verify.entity.example/isbe/')).toBeNull()
    })

    it.each([
        ['DEV', ISBE_VERIFIER_URL.DEV],
        ['PRE', ISBE_VERIFIER_URL.PRE],
        ['the previous PRE portal', 'https://verifier.pre.portal.redisbe.com/'],
        ['plain http on a public host', 'http://proof.redisbe.com/'],
        ['plain http on a self-hosted public verifier', 'http://verify.entity.example/'],
        ['localhost', 'http://localhost:3000/'],
        ['localhost over https', 'https://localhost/'],
        ['a loopback address', 'https://127.0.0.1/'],
        ['a private address', 'https://192.168.1.20/'],
        ['a private 10/8 address', 'https://10.0.0.5/'],
        ['a private 172.16/12 address', 'https://172.20.0.2/'],
        ['an IPv6 literal', 'https://[::1]/'],
        ['a single-label host', 'https://verifier/'],
        ['a .local host', 'https://verifier.local/'],
        ['a .internal host', 'https://proof.cluster.internal/'],
    ])('GIVEN %s WHEN checking it for production THEN refuses it', (_case, input) => {
        expect(productionVerifierProblem(input)).not.toBeNull()
    })
})
