import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encryptKeystoreJson, Wallet } from 'ethers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SECRET_ORIGIN, ensureProofKey, ensureOperatorToken } from '../../../src/infrastructure/setup/proof-secrets.js'

/** A keystore as an earlier release wrote it, encrypted with a cheap scrypt so the tests stay fast. */
async function keystoreOf(wallet: Wallet, password: string): Promise<string> {
    return encryptKeystoreJson({ address: wallet.address, privateKey: wallet.privateKey }, password, { scrypt: { N: 1024 } })
}

/** Every file in the folder with its content: what a refusal must leave exactly as it was. */
function snapshot(directory: string): Record<string, string> {
    return Object.fromEntries(readdirSync(directory).sort().map((name) => [name, readFileSync(join(directory, name), 'utf8')]))
}

describe('ISBE Proof secrets', () => {
    let directory: string
    let files: { keystorePath: string; passwordPath: string }

    beforeEach(() => {
        directory = mkdtempSync(join(tmpdir(), 'secrets-'))
        files = { keystorePath: join(directory, 'secrets', 'proof.keystore.json'), passwordPath: join(directory, 'secrets', 'keystore.password') }
    })
    afterEach(() => rmSync(directory, { recursive: true, force: true }))

    it('GIVEN no key WHEN starting THEN creates one readable by ISBE Proof only, and the next start keeps it', { timeout: 30_000 }, async () => {
        const created = await ensureProofKey(files)
        const keystore = readFileSync(files.keystorePath, 'utf8')

        const again = await ensureProofKey(files)

        expect(created.origin).toBe(SECRET_ORIGIN.CREATED)
        expect(created.publicKey).toMatch(/^0x04[0-9a-f]{128}$/)
        expect(statSync(files.keystorePath).mode & 0o777).toBe(0o600)
        expect(statSync(files.passwordPath).mode & 0o777).toBe(0o600)
        expect(again).toMatchObject({ origin: SECRET_ORIGIN.EXISTING, address: created.address })
        expect(readFileSync(files.keystorePath, 'utf8')).toBe(keystore)
    })

    it('GIVEN a password without keystore WHEN starting THEN refuses instead of creating another key', async () => {
        await ensureProofKey(files)
        rmSync(files.keystorePath)

        await expect(ensureProofKey(files)).rejects.toThrow('Only one of')
    })

    it('GIVEN a key still named as ISBE Evidence Gateway WHEN starting THEN asks to rename it instead of removing the password', async () => {
        await ensureProofKey(files)
        renameSync(files.keystorePath, join(directory, 'secrets', 'gateway.keystore.json'))

        await expect(ensureProofKey(files)).rejects.toThrow(/ISBE Evidence Gateway: rename it to .*proof\.keystore\.json/)
    })

    it('GIVEN a key still named as ISBE Stamp WHEN starting THEN asks to rename it instead of removing the password', async () => {
        await ensureProofKey(files)
        renameSync(files.keystorePath, join(directory, 'secrets', 'stamp.keystore.json'))

        await expect(ensureProofKey(files)).rejects.toThrow(/ISBE Stamp: rename it to .*proof\.keystore\.json \(do not remove/)
    })

    describe('GIVEN a key left by ISBE Stamp (R3: never a new identity while an earlier key is there)', () => {
        const PASSWORD = 'stamp-password'
        let secrets: string
        let stampKey: Wallet
        let stampKeystorePath: string

        beforeEach(async () => {
            secrets = join(directory, 'secrets')
            mkdirSync(secrets)
            stampKey = new Wallet(Wallet.createRandom().privateKey)
            stampKeystorePath = join(secrets, 'stamp.keystore.json')
            writeFileSync(stampKeystorePath, await keystoreOf(stampKey, PASSWORD))
        })

        it('WHEN its password is there too THEN asks to rename the key, and after the rename keeps the same identity', async () => {
            writeFileSync(files.passwordPath, PASSWORD)
            const before = snapshot(secrets)

            await expect(ensureProofKey(files)).rejects.toThrow(/stamp\.keystore\.json from ISBE Stamp: rename it to .*proof\.keystore\.json \(do not remove .*keystore\.password\)/)
            expect(snapshot(secrets)).toEqual(before)

            renameSync(stampKeystorePath, files.keystorePath)
            const key = await ensureProofKey(files)

            expect(key).toMatchObject({ origin: SECRET_ORIGIN.EXISTING, address: stampKey.address, publicKey: stampKey.signingKey.publicKey })
        })

        it('WHEN its password is missing THEN refuses, asks to restore the password and creates nothing', async () => {
            const before = snapshot(secrets)

            await expect(ensureProofKey(files)).rejects.toThrow(/stamp\.keystore\.json from ISBE Stamp, but not its password .*keystore\.password: restore keystore\.password/)
            expect(snapshot(secrets)).toEqual(before)
        })

        it('WHEN a copy of it already has the new name THEN starts with the same identity and reports the copy', async () => {
            writeFileSync(files.passwordPath, PASSWORD)
            copyFileSync(stampKeystorePath, files.keystorePath)
            const warn = vi.fn()

            const key = await ensureProofKey(files, warn)

            expect(key).toMatchObject({ origin: SECRET_ORIGIN.EXISTING, address: stampKey.address })
            expect(warn).toHaveBeenCalledWith(expect.stringMatching(/stamp\.keystore\.json is a copy of .*proof\.keystore\.json/))
        })

        it('WHEN a different key has the new name THEN refuses, names both addresses and touches neither', async () => {
            const other = new Wallet(Wallet.createRandom().privateKey)
            writeFileSync(files.passwordPath, PASSWORD)
            writeFileSync(files.keystorePath, await keystoreOf(other, PASSWORD))
            const before = snapshot(secrets)

            const refused = ensureProofKey(files)

            await expect(refused).rejects.toThrow(/two different keys/)
            await expect(ensureProofKey(files)).rejects.toThrow(new RegExp(`${other.address}.*${stampKey.address}`))
            expect(snapshot(secrets)).toEqual(before)
        })

        it('WHEN the new name exists without its password THEN refuses instead of choosing a key', async () => {
            copyFileSync(stampKeystorePath, files.keystorePath)
            const before = snapshot(secrets)

            await expect(ensureProofKey(files)).rejects.toThrow('Only one of')
            expect(snapshot(secrets)).toEqual(before)
        })

        it('WHEN an ISBE Evidence Gateway key is there as well THEN refuses to choose between them', async () => {
            writeFileSync(files.passwordPath, PASSWORD)
            copyFileSync(stampKeystorePath, join(secrets, 'gateway.keystore.json'))
            const before = snapshot(secrets)

            await expect(ensureProofKey(files)).rejects.toThrow(/several earlier installations/)
            expect(snapshot(secrets)).toEqual(before)
        })
    })

    it('GIVEN an ISBE Proof keystore without its password WHEN starting THEN refuses and keeps the keystore', async () => {
        const created = await ensureProofKey(files)
        rmSync(files.passwordPath)
        const keystore = readFileSync(files.keystorePath, 'utf8')

        await expect(ensureProofKey(files)).rejects.toThrow('Only one of')
        expect(readFileSync(files.keystorePath, 'utf8')).toBe(keystore)
        expect(created.origin).toBe(SECRET_ORIGIN.CREATED)
    }, 30_000)

    it('GIVEN an operator token WHEN starting THEN keeps it; without one, creates it', () => {
        const path = join(directory, 'operator.token')

        expect(ensureOperatorToken(path)).toBe(SECRET_ORIGIN.CREATED)
        const token = readFileSync(path, 'utf8')
        writeFileSync(path, token)
        expect(ensureOperatorToken(path)).toBe(SECRET_ORIGIN.EXISTING)
        expect(readFileSync(path, 'utf8')).toBe(token)
        expect(token).toMatch(/^[0-9a-f]{64}$/)
    })
})
