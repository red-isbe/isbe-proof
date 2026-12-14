import { describe, expect, it } from 'vitest'
import { buildVerificationUrl } from '../../../src/application/register-evidence.js'
import { toSha256Hex } from '../../../src/domain/hash.js'

const HASH = toSha256Hex(`0x${'ab'.repeat(32)}`)

describe('buildVerificationUrl', () => {
    it.each([
        ['DEV', 'https://proof.dev.redisbe.com/', `https://proof.dev.redisbe.com/${HASH}`],
        ['PRE', 'https://proof.pre.redisbe.com/', `https://proof.pre.redisbe.com/${HASH}`],
        ['PRO', 'https://proof.redisbe.com/', `https://proof.redisbe.com/${HASH}`],
        ['PRO without trailing slash', 'https://proof.redisbe.com', `https://proof.redisbe.com/${HASH}`],
        ['PRO with repeated slashes', 'https://proof.redisbe.com///', `https://proof.redisbe.com/${HASH}`],
        ['a verifier under a path', 'https://verify.entity.example/isbe/', `https://verify.entity.example/isbe/${HASH}`],
        ['a verifier with a query', 'https://verify.entity.example/v/?lang=en', `https://verify.entity.example/v/${HASH}?lang=en`],
        ['a verifier with a query and a fragment', 'https://verify.entity.example/?lang=en&src=qr#result', `https://verify.entity.example/${HASH}?lang=en&src=qr#result`],
        ['a local verifier', 'http://localhost:3000/', `http://localhost:3000/${HASH}`],
    ])('GIVEN the %s verifier WHEN building the QR URL THEN adds the hash as the last path segment', (_case, base, expected) => {
        expect(buildVerificationUrl(base, HASH)).toBe(expected)
    })

    it('GIVEN any verifier WHEN building the QR URL THEN the evidence identifier is the exact original hash, never re-encoded', () => {
        const url = new URL(buildVerificationUrl('https://proof.redisbe.com/', HASH))

        expect(url.pathname.split('/').at(-1)).toBe(HASH)
    })
})
