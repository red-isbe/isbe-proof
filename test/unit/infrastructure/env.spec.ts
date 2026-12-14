import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LOG_LEVEL, chainOverrides, configWarnings, fixedRegistrationMode, loadConfig, settingsOverrides, verifierUrlOverride, verifierUrlSetting } from '../../../src/infrastructure/config/env.js'
import { verificationBaseUrl } from '../../../src/infrastructure/config/isbe-networks.js'
import { parseServiceDid } from '../../../src/infrastructure/identity/isbe-did.js'

const TOKEN = 'operator-token-with-at-least-32-chars'

describe('loadConfig', () => {
    it('GIVEN only the operator token WHEN loading THEN applies container defaults', () => {
        expect(loadConfig({ OPERATOR_TOKEN: TOKEN })).toEqual({
            HOST: '0.0.0.0',
            OPERATOR_PORT: 8080,
            PUBLIC_PORT: 8081,
            LOG_LEVEL: LOG_LEVEL.INFO,
            INCLUSION_TIMEOUT_MS: 60_000,
            DATA_DIR: '/data',
            KEYSTORE_PATH: '/secrets/proof.keystore.json',
            KEYSTORE_PASSWORD_FILE: '/secrets/keystore.password',
            OPERATOR_TOKEN: TOKEN,
            MAX_UPLOAD_BYTES: 50 * 1024 * 1024,
            RETRY_INTERVAL_MS: 60_000,
            RETRY_BACKOFF_MAX_MS: 30 * 60_000,
            MAX_SUBMISSION_ATTEMPTS: 5,
            API_DOCS_ENABLED: true,
        })
    })

    it('GIVEN no operator token or a short one WHEN loading THEN refuses to start', () => {
        expect(() => loadConfig({})).toThrow(/OPERATOR_TOKEN/)
        expect(() => loadConfig({ OPERATOR_TOKEN: 'short' })).toThrow(/OPERATOR_TOKEN: must be at least 32 characters/)
    })

    it('GIVEN invalid variables WHEN loading THEN fails listing every invalid one', () => {
        expect(() =>
            loadConfig({ OPERATOR_TOKEN: TOKEN, OPERATOR_PORT: '70000', VERIFICATION_BASE_URL: 'not-a-url' })
        ).toThrow(/OPERATOR_PORT.*VERIFICATION_BASE_URL|VERIFICATION_BASE_URL.*OPERATOR_PORT/)
    })

    it('GIVEN API_DOCS_ENABLED WHEN loading THEN accepts true or false only', () => {
        expect(loadConfig({ OPERATOR_TOKEN: TOKEN, API_DOCS_ENABLED: 'false' }).API_DOCS_ENABLED).toBe(false)
        expect(loadConfig({ OPERATOR_TOKEN: TOKEN, API_DOCS_ENABLED: 'true' }).API_DOCS_ENABLED).toBe(true)
        expect(() => loadConfig({ OPERATOR_TOKEN: TOKEN, API_DOCS_ENABLED: 'yes' })).toThrow(/API_DOCS_ENABLED/)
    })

    it('GIVEN an unknown stamp position WHEN loading THEN refuses to start', () => {
        expect(() => loadConfig({ OPERATOR_TOKEN: TOKEN, STAMP_POSITION: 'middle' })).toThrow(/STAMP_POSITION/)
        expect(loadConfig({ OPERATOR_TOKEN: TOKEN, STAMP_POSITION: 'top-right' }).STAMP_POSITION).toBe('top-right')
    })

    it('GIVEN no REGISTRATION_MODE WHEN loading THEN the method is not fixed: the assistant chooses it (Service DID by default)', () => {
        const config = loadConfig({ OPERATOR_TOKEN: TOKEN })

        expect(config.REGISTRATION_MODE).toBeUndefined()
        expect(fixedRegistrationMode(config)).toBeUndefined()
    })

    it('GIVEN REGISTRATION_MODE or SERVICE_DID WHEN loading THEN the method is fixed for the deployment', () => {
        expect(fixedRegistrationMode(loadConfig({ OPERATOR_TOKEN: TOKEN, REGISTRATION_MODE: 'role' }))).toBe('role')
        expect(fixedRegistrationMode(loadConfig({ OPERATOR_TOKEN: TOKEN, REGISTRATION_MODE: 'service-did' }))).toBe('service-did')
        expect(fixedRegistrationMode(loadConfig({ OPERATOR_TOKEN: TOKEN, SERVICE_DID: `0x${'ab'.repeat(32)}` }))).toBe('service-did')
    })

    it('GIVEN REGISTRATION_MODE WHEN loading THEN accepts service-did and role, and refuses a Service DID in role mode', () => {
        expect(loadConfig({ OPERATOR_TOKEN: TOKEN, REGISTRATION_MODE: 'role' }).REGISTRATION_MODE).toBe('role')
        expect(() => loadConfig({ OPERATOR_TOKEN: TOKEN, REGISTRATION_MODE: 'eoa' })).toThrow(/REGISTRATION_MODE/)
        expect(() => loadConfig({ OPERATOR_TOKEN: TOKEN, REGISTRATION_MODE: 'role', SERVICE_DID: `0x${'ab'.repeat(32)}` })).toThrow(
            /SERVICE_DID: must not be set with REGISTRATION_MODE=role/
        )
    })

    it('GIVEN the same port for the operator and the public side WHEN loading THEN refuses to start', () => {
        expect(() => loadConfig({ OPERATOR_TOKEN: TOKEN, OPERATOR_PORT: '9000', PUBLIC_PORT: '9000' })).toThrow(
            /PUBLIC_PORT: must differ from OPERATOR_PORT/
        )
    })
})

describe('loadConfig operator token from a secret file', () => {
    const dirs: string[] = []
    const secretFile = (content: string) => {
        const dir = mkdtempSync(join(tmpdir(), 'operator-token-'))
        dirs.push(dir)
        const path = join(dir, 'operator_token')
        writeFileSync(path, content)
        return path
    }

    afterEach(() => {
        for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
    })

    it('GIVEN OPERATOR_TOKEN_FILE WHEN loading THEN reads the token from the file, without its trailing newline', () => {
        const config = loadConfig({ OPERATOR_TOKEN_FILE: secretFile(`${TOKEN}\n`) })

        expect(config.OPERATOR_TOKEN).toBe(TOKEN)
        expect(config).not.toHaveProperty('OPERATOR_TOKEN_FILE')
    })

    it('GIVEN both OPERATOR_TOKEN and OPERATOR_TOKEN_FILE WHEN loading THEN refuses to pick one', () => {
        expect(() => loadConfig({ OPERATOR_TOKEN: TOKEN, OPERATOR_TOKEN_FILE: secretFile(TOKEN) })).toThrow(
            /set either OPERATOR_TOKEN or OPERATOR_TOKEN_FILE, not both/
        )
    })

    it('GIVEN an OPERATOR_TOKEN_FILE that does not exist WHEN loading THEN says which file it could not read', () => {
        expect(() => loadConfig({ OPERATOR_TOKEN_FILE: '/run/secrets/missing' })).toThrow(
            /OPERATOR_TOKEN_FILE: cannot read \/run\/secrets\/missing \(ENOENT\)/
        )
    })

    it('GIVEN a short token in the file WHEN loading THEN rejects it without echoing the value', () => {
        const secret = 'short-secret-value'

        expect(() => loadConfig({ OPERATOR_TOKEN_FILE: secretFile(secret) })).toThrow(
            /OPERATOR_TOKEN: must be at least 32 characters/
        )
        expect(() => loadConfig({ OPERATOR_TOKEN_FILE: secretFile(secret) })).not.toThrow(new RegExp(secret))
    })

    it('GIVEN no token at all WHEN loading THEN explains how to provide it', () => {
        expect(() => loadConfig({})).toThrow(/OPERATOR_TOKEN: required: mount it as a secret and set OPERATOR_TOKEN_FILE/)
    })
})

describe('loadConfig chain connection', () => {
    const CHAIN = {
        OPERATOR_TOKEN: TOKEN,
        RPC_URL: 'https://rpc.example/0123456789abcdef',
        EVIDENCE_CONTRACT_ADDRESS: '0x00000000000000000000000000000000000015BE',
        SERVICE_DID: 'did:isbe:svc:uc-pre:z1WbDpAk4LStSjZk6UMkK1nbKmsE:1',
        KEYSTORE_PATH: '/run/secrets/stamp_keystore',
        KEYSTORE_PASSWORD_FILE: '/run/secrets/stamp_keystore_password',
    }

    it('GIVEN no chain settings WHEN loading THEN leaves them all to the setup assistant, with the keystore in /secrets', () => {
        const config = loadConfig({ OPERATOR_TOKEN: TOKEN })

        expect(chainOverrides(config)).toEqual({})
        expect(config.KEYSTORE_PATH).toBe('/secrets/proof.keystore.json')
        expect(config.KEYSTORE_PASSWORD_FILE).toBe('/secrets/keystore.password')
    })

    it('GIVEN every chain setting WHEN loading THEN fixes them for the setup assistant', () => {
        expect(chainOverrides(loadConfig(CHAIN))).toEqual({
            rpcUrl: CHAIN.RPC_URL,
            contractAddress: CHAIN.EVIDENCE_CONTRACT_ADDRESS,
            serviceDid: parseServiceDid(CHAIN.SERVICE_DID),
        })
    })

    it('GIVEN only some chain settings WHEN loading THEN fixes those and leaves the rest to the setup assistant', () => {
        expect(chainOverrides(loadConfig({ OPERATOR_TOKEN: TOKEN, EVIDENCE_CONTRACT_ADDRESS: CHAIN.EVIDENCE_CONTRACT_ADDRESS }))).toEqual({
            contractAddress: CHAIN.EVIDENCE_CONTRACT_ADDRESS,
        })
    })

    it('GIVEN no Service DID WHEN loading THEN has no override, to remember or discover it', () => {
        const { SERVICE_DID: _, ...withoutServiceDid } = CHAIN

        expect(chainOverrides(loadConfig(withoutServiceDid))).not.toHaveProperty('serviceDid')
    })

    it('GIVEN the Service DID as bytes32 WHEN loading THEN fixes it', () => {
        const bytes32 = parseServiceDid(CHAIN.SERVICE_DID).bytes32

        expect(chainOverrides(loadConfig({ ...CHAIN, SERVICE_DID: bytes32 }))?.serviceDid).toEqual(parseServiceDid(bytes32))
    })

    it.each([
        ['an entity DID', 'did:isbe:uc-pre:z1WbDpAk4LStSjZk6UMkK1nbKmsE'],
        ['a short hex value', '0x1234'],
    ])('GIVEN %s as Service DID WHEN loading THEN rejects it', (_, value) => {
        expect(() => loadConfig({ ...CHAIN, SERVICE_DID: value })).toThrow(/SERVICE_DID: must be did:isbe:svc/)
    })

    it('GIVEN an expected chain id WHEN loading THEN requires it', () => {
        expect(chainOverrides(loadConfig({ ...CHAIN, CHAIN_ID: '11073' }))?.chainId).toBe(11073)
        expect(() => loadConfig({ ...CHAIN, CHAIN_ID: 'dev' })).toThrow(/CHAIN_ID/)
    })

    it('GIVEN a DID network WHEN loading THEN fixes it', () => {
        expect(chainOverrides(loadConfig({ ...CHAIN, DID_NETWORK: 'uc-pre' }))?.didNetwork).toBe('uc-pre')
    })

    it('GIVEN an unknown DID network WHEN loading THEN rejects it', () => {
        expect(() => loadConfig({ ...CHAIN, DID_NETWORK: 'uc-test' })).toThrow(/DID_NETWORK: must be uc, uc-pre or uc-dev/)
    })

    it('GIVEN a malformed contract address WHEN loading THEN rejects it', () => {
        expect(() => loadConfig({ ...CHAIN, EVIDENCE_CONTRACT_ADDRESS: '0x123' })).toThrow(/EVIDENCE_CONTRACT_ADDRESS/)
    })

    it('GIVEN an invalid RPC URL WHEN loading THEN rejects it without echoing the value', () => {
        const error = (() => {
            try {
                loadConfig({ ...CHAIN, RPC_URL: 'not a url secret-key' })
            } catch (caught) {
                return caught as Error
            }
            return null
        })()

        expect(error?.message).toMatch(/RPC_URL: must be a URL/)
        expect(error?.message).not.toContain('secret-key')
    })
})

describe('loadConfig with compose-style empty variables', () => {
    it('GIVEN exactly the variables docker-compose passes, unset in .env WHEN loading THEN applies the defaults', () => {
        const fromCompose = {
            OPERATOR_TOKEN: TOKEN,
            LOG_LEVEL: 'debug',
            PROOF_VERIFIER_URL: '',
            VERIFICATION_BASE_URL: '',
            API_DOCS_ENABLED: '',
            EXPLORER_TX_URL: '',
            INCLUSION_TIMEOUT_MS: '',
            MAX_SUBMISSION_ATTEMPTS: '',
            RETRY_INTERVAL_MS: '',
            MAX_UPLOAD_BYTES: '',
            RPC_URL: '',
            EVIDENCE_CONTRACT_ADDRESS: '',
            STAMP_POSITION: '',
            PUBLIC_BASE_URL: '',
        }

        const config = loadConfig(fromCompose)

        expect(config).toMatchObject({
            LOG_LEVEL: LOG_LEVEL.DEBUG,
            INCLUSION_TIMEOUT_MS: 60_000,
            MAX_SUBMISSION_ATTEMPTS: 5,
            RETRY_INTERVAL_MS: 60_000,
            RETRY_BACKOFF_MAX_MS: 30 * 60_000,
            MAX_UPLOAD_BYTES: 50 * 1024 * 1024,
        })
        expect(config.EXPLORER_TX_URL).toBeUndefined()
        // Unset: the verifier comes with the ISBE network.
        expect(verifierUrlOverride(config)).toBeUndefined()
        expect(config.API_DOCS_ENABLED).toBe(true)
        // Unset: the settings page decides, so an installation without .env is not fixed.
        expect(config.STAMP_POSITION).toBeUndefined()
        expect(config.PUBLIC_BASE_URL).toBeUndefined()
    })
})

describe('settingsOverrides', () => {
    it('GIVEN stamp and public endpoint values in .env WHEN reading the overrides THEN fixes exactly those', () => {
        const config = loadConfig({ OPERATOR_TOKEN: TOKEN, STAMP_POSITION: 'top-right', PUBLIC_BASE_URL: 'https://evidence.example/isbe/' })

        expect(settingsOverrides(config)).toEqual({ stampPosition: 'top-right', publicBaseUrl: 'https://evidence.example/isbe' })
        expect(settingsOverrides(loadConfig({ OPERATOR_TOKEN: TOKEN }))).toEqual({})
    })

    it('GIVEN a public address over plain http or with a query WHEN loading THEN refuses to start', () => {
        expect(() => loadConfig({ OPERATOR_TOKEN: TOKEN, PUBLIC_BASE_URL: 'http://evidence.example' })).toThrow(/PUBLIC_BASE_URL/)
        expect(() => loadConfig({ OPERATOR_TOKEN: TOKEN, PUBLIC_BASE_URL: 'https://evidence.example/?k=1' })).toThrow(/PUBLIC_BASE_URL/)
    })
})

describe('loadConfig verifier URL', () => {
    it('GIVEN no verifier WHEN loading THEN leaves it to the network', () => {
        expect(verifierUrlOverride(loadConfig({ OPERATOR_TOKEN: TOKEN }))).toBeUndefined()
    })

    it.each([
        ['DEV', 'https://proof.dev.redisbe.com', 'https://proof.dev.redisbe.com/'],
        ['PRE', 'https://proof.pre.redisbe.com/', 'https://proof.pre.redisbe.com/'],
        ['PRO', 'https://proof.redisbe.com//', 'https://proof.redisbe.com/'],
        ['a self-hosted verifier', 'https://verify.entity.example/isbe?lang=en', 'https://verify.entity.example/isbe/?lang=en'],
    ])('GIVEN PROOF_VERIFIER_URL for %s WHEN loading THEN fixes it, normalised', (_case, value, expected) => {
        expect(verifierUrlOverride(loadConfig({ OPERATOR_TOKEN: TOKEN, PROOF_VERIFIER_URL: value }))).toBe(expected)
    })

    it('GIVEN only the ISBE Stamp 0.1.0 name VERIFICATION_BASE_URL WHEN loading THEN still honours it, and warns that it is deprecated', () => {
        const config = loadConfig({ OPERATOR_TOKEN: TOKEN, VERIFICATION_BASE_URL: 'https://proof.pre.redisbe.com' })

        expect(verifierUrlOverride(config)).toBe('https://proof.pre.redisbe.com/')
        expect(verifierUrlSetting(config)).toBe('VERIFICATION_BASE_URL')
        expect(configWarnings(config)).toEqual([expect.stringMatching(/VERIFICATION_BASE_URL is deprecated .*rename it to PROOF_VERIFIER_URL/)])
    })

    it('GIVEN only PROOF_VERIFIER_URL, or no verifier WHEN loading THEN nothing is deprecated', () => {
        const config = loadConfig({ OPERATOR_TOKEN: TOKEN, PROOF_VERIFIER_URL: 'https://proof.dev.redisbe.com/' })

        expect(verifierUrlSetting(config)).toBe('PROOF_VERIFIER_URL')
        expect(configWarnings(config)).toEqual([])
        expect(verifierUrlSetting(loadConfig({ OPERATOR_TOKEN: TOKEN }))).toBeUndefined()
        expect(configWarnings(loadConfig({ OPERATOR_TOKEN: TOKEN }))).toEqual([])
    })

    it('GIVEN an ISBE Stamp .env on the development network (shared chain id 11073) WHEN loading THEN the QR leads to the DEV verifier, not PRE', () => {
        const config = loadConfig({ OPERATOR_TOKEN: TOKEN, CHAIN_ID: '11073', VERIFICATION_BASE_URL: 'https://proof.dev.redisbe.com' })

        expect(verificationBaseUrl(verifierUrlOverride(config), config.CHAIN_ID ?? null)).toBe('https://proof.dev.redisbe.com/')
    })

    it.each([
        ['an http verifier on the local network', 'http://verifier.lan:3000', 'http://verifier.lan:3000/'],
        ['an http verifier on a private address', 'http://192.168.1.10:3000', 'http://192.168.1.10:3000/'],
        ['an http verifier on a public host', 'http://verify.entity.example/isbe', 'http://verify.entity.example/isbe/'],
    ])('GIVEN %s, which ISBE Stamp accepted, WHEN loading without CHAIN_ID of PRO THEN still starts', (_case, value, expected) => {
        expect(verifierUrlOverride(loadConfig({ OPERATOR_TOKEN: TOKEN, VERIFICATION_BASE_URL: value }))).toBe(expected)
        expect(verifierUrlOverride(loadConfig({ OPERATOR_TOKEN: TOKEN, PROOF_VERIFIER_URL: value }))).toBe(expected)
        expect(verifierUrlOverride(loadConfig({ OPERATOR_TOKEN: TOKEN, CHAIN_ID: '11073', PROOF_VERIFIER_URL: value }))).toBe(expected)
    })

    it('GIVEN both names with the same verifier WHEN loading THEN accepts them; with different ones, refuses to guess', () => {
        const both = loadConfig({ OPERATOR_TOKEN: TOKEN, PROOF_VERIFIER_URL: 'https://proof.redisbe.com', VERIFICATION_BASE_URL: 'https://proof.redisbe.com/' })
        expect(verifierUrlOverride(both)).toBe('https://proof.redisbe.com/')
        expect(configWarnings(both)).toEqual([expect.stringMatching(/repeats PROOF_VERIFIER_URL: remove it/)])
        expect(() => loadConfig({ OPERATOR_TOKEN: TOKEN, PROOF_VERIFIER_URL: 'https://proof.redisbe.com/', VERIFICATION_BASE_URL: 'https://proof.pre.redisbe.com/' })).toThrow(/VERIFICATION_BASE_URL: differs from PROOF_VERIFIER_URL/)
    })

    it.each([
        ['not a URL', 'not-a-url'],
        ['credentials', 'https://user:pass@proof.redisbe.com/'],
        ['credentials over http', 'http://user:pass@verifier.lan/'],
        ['a javascript URL', 'javascript:alert(1)'],
    ])('GIVEN a verifier that is %s WHEN loading THEN refuses to start, under either name', (_case, value) => {
        expect(() => loadConfig({ OPERATOR_TOKEN: TOKEN, PROOF_VERIFIER_URL: value })).toThrow(/PROOF_VERIFIER_URL: must be an http or https URL without credentials/)
        expect(() => loadConfig({ OPERATOR_TOKEN: TOKEN, VERIFICATION_BASE_URL: value })).toThrow(/VERIFICATION_BASE_URL: must be an http or https URL without credentials; rename it to PROOF_VERIFIER_URL/)
    })

    it.each([
        ['DEV', 'https://proof.dev.redisbe.com/'],
        ['PRE', 'https://proof.pre.redisbe.com/'],
        ['localhost', 'http://localhost:3000/'],
        ['plain http', 'http://verify.entity.example/'],
        ['a private address', 'http://192.168.1.10:3000/'],
    ])('GIVEN CHAIN_ID of ISBE PRO and the %s verifier WHEN loading THEN refuses to start, under either name', (_case, value) => {
        expect(() => loadConfig({ OPERATOR_TOKEN: TOKEN, CHAIN_ID: '33073', PROOF_VERIFIER_URL: value })).toThrow(/PROOF_VERIFIER_URL: not allowed on ISBE PRO/)
        expect(() => loadConfig({ OPERATOR_TOKEN: TOKEN, CHAIN_ID: '33073', VERIFICATION_BASE_URL: value })).toThrow(/VERIFICATION_BASE_URL: not allowed on ISBE PRO/)
    })

    it('GIVEN CHAIN_ID of ISBE PRO and the production verifier WHEN loading THEN starts', () => {
        expect(verifierUrlOverride(loadConfig({ OPERATOR_TOKEN: TOKEN, CHAIN_ID: '33073', PROOF_VERIFIER_URL: 'https://proof.redisbe.com' }))).toBe('https://proof.redisbe.com/')
    })
})
