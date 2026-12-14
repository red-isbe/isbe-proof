import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { encryptKeystoreJson, Wallet } from 'ethers'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * scripts/setup.mjs (`docker compose run --rm setup`) creates the key outside the application:
 * it must follow the same rules as src/infrastructure/setup/proof-secrets.ts and never start a
 * new identity while a key of ISBE Stamp or ISBE Evidence Gateway is in the folder.
 */
const SCRIPT = resolve(import.meta.dirname, '../../../scripts/setup.mjs')
const PASSWORD = 'stamp-password'

function runSetup(directory: string): { status: number | null; output: string } {
    const result = spawnSync(process.execPath, [SCRIPT, directory], { encoding: 'utf8', timeout: 60_000 })
    return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

async function keystoreOf(wallet: Wallet): Promise<string> {
    return encryptKeystoreJson({ address: wallet.address, privateKey: wallet.privateKey }, PASSWORD, { scrypt: { N: 1024 } })
}

function snapshot(directory: string): Record<string, string> {
    return Object.fromEntries(readdirSync(directory).sort().map((name) => [name, readFileSync(join(directory, name), 'utf8')]))
}

describe('Manual setup script (scripts/setup.mjs)', () => {
    let directory: string
    let stampKey: Wallet

    beforeEach(async () => {
        directory = mkdtempSync(join(tmpdir(), 'setup-script-'))
        stampKey = new Wallet(Wallet.createRandom().privateKey)
        writeFileSync(join(directory, 'stamp.keystore.json'), await keystoreOf(stampKey))
    })
    afterEach(() => rmSync(directory, { recursive: true, force: true }))

    it('GIVEN an empty folder WHEN running it THEN creates the key, its password and the token', { timeout: 60_000 }, () => {
        rmSync(join(directory, 'stamp.keystore.json'))

        const { status, output } = runSetup(directory)

        expect(status).toBe(0)
        expect(output).toContain('ISBE Proof key: created.')
        expect(readdirSync(directory).sort()).toEqual(['keystore.password', 'operator.token', 'proof.keystore.json'])
    })

    it('GIVEN an ISBE Stamp key without its password WHEN running it THEN refuses, asks for the password and creates nothing', () => {
        const before = snapshot(directory)

        const { status, output } = runSetup(directory)

        expect(status).toBe(1)
        expect(output).toMatch(/from ISBE Stamp, but not its password .*: restore keystore\.password/)
        expect(snapshot(directory)).toEqual(before)
    })

    it('GIVEN an ISBE Stamp key with its password WHEN running it THEN asks to rename it and creates nothing', () => {
        writeFileSync(join(directory, 'keystore.password'), PASSWORD)
        const before = snapshot(directory)

        const { status, output } = runSetup(directory)

        expect(status).toBe(1)
        expect(output).toMatch(/from ISBE Stamp: rename it to .*proof\.keystore\.json/)
        expect(snapshot(directory)).toEqual(before)
    })

    it('GIVEN the ISBE Stamp key and a different ISBE Proof key WHEN running it THEN refuses to choose', async () => {
        writeFileSync(join(directory, 'keystore.password'), PASSWORD)
        writeFileSync(join(directory, 'proof.keystore.json'), await keystoreOf(new Wallet(Wallet.createRandom().privateKey)))
        const before = snapshot(directory)

        const { status, output } = runSetup(directory)

        expect(status).toBe(1)
        expect(output).toContain('two different keys')
        expect(snapshot(directory)).toEqual(before)
    })

    it('GIVEN the ISBE Stamp key copied to the new name WHEN running it THEN shows the same key', () => {
        writeFileSync(join(directory, 'keystore.password'), PASSWORD)
        copyFileSync(join(directory, 'stamp.keystore.json'), join(directory, 'proof.keystore.json'))

        const { status, output } = runSetup(directory)

        expect(status).toBe(0)
        expect(output).toContain(`Address:    ${stampKey.address}`)
        expect(output).toContain('is a copy of')
    })
})
