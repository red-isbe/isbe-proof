import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getAddress, Wallet } from 'ethers'

export const SECRET_ORIGIN = {
    /** Made now, at this start. */
    CREATED: 'created',
    /** Already there: never replaced. */
    EXISTING: 'existing',
} as const

export type SecretOrigin = (typeof SECRET_ORIGIN)[keyof typeof SECRET_ORIGIN]

export interface ProofKeyFiles {
    keystorePath: string
    passwordPath: string
}

export interface ProofKey {
    address: string
    /** Uncompressed secp256k1 public key, 0x04…, as the Service DID API takes it. */
    publicKey: string
    origin: SecretOrigin
    /** When the keystore file was written. */
    createdAt: string
}

/**
 * Writes a secret only if the file does not exist yet ('wx'): two starts racing, or a
 * key restored by hand meanwhile, never lose a key.
 */
function writeNew(path: string, content: string): void {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(path, content, { mode: 0o600, flag: 'wx' })
}

/**
 * Keystore file names of earlier releases, with the product that wrote them. Kept so an
 * upgraded instance is told how to keep its key instead of failing with a missing file.
 */
const LEGACY_KEYSTORES = [
    { fileName: 'stamp.keystore.json', product: 'ISBE Stamp' },
    { fileName: 'gateway.keystore.json', product: 'ISBE Evidence Gateway' },
] as const

interface LegacyKeystore {
    path: string
    product: string
}

/** Earlier products' keystores in the same folder as this one's. */
function legacyKeystoresBeside(keystorePath: string): LegacyKeystore[] {
    return LEGACY_KEYSTORES.map(({ fileName, product }) => ({ path: join(dirname(keystorePath), fileName), product })).filter(({ path }) => existsSync(path))
}

/**
 * The address a keystore declares, readable without its password; null if it has none. It
 * only tells two keystores apart: the key itself is always the decrypted one.
 */
function declaredAddress(path: string): string | null {
    try {
        const { address } = JSON.parse(readFileSync(path, 'utf8')) as { address?: unknown }
        return typeof address === 'string' ? getAddress(address.startsWith('0x') ? address : `0x${address}`) : null
    } catch {
        return null
    }
}

/**
 * An earlier product's key next to this one's is the same identity under its old name: it is
 * never renamed, replaced or used behind the operator's back, and no new key is ever created
 * while one is there. Only an exact copy of this instance's key (same address) is let be.
 */
function refuseLegacyKeystores(legacy: LegacyKeystore[], files: ProofKeyFiles, hasKeystore: boolean, hasPassword: boolean): void {
    const { keystorePath, passwordPath } = files
    if (legacy.length === 0 || hasKeystore) return
    if (legacy.length > 1) {
        const found = legacy.map(({ path, product }) => `${path} (${product})`).join(', ')
        throw new Error(`Found keys of several earlier installations: ${found}. Keep only this instance's key, the one its Service DID uses, rename it to ${keystorePath}, and keep ${passwordPath}`)
    }
    const [{ path, product }] = legacy as [LegacyKeystore]
    if (hasPassword) throw new Error(`Found ${path} from ${product}: rename it to ${keystorePath} (do not remove ${passwordPath})`)
    throw new Error(
        `Found ${path} from ${product}, but not its password ${passwordPath}: restore keystore.password from the ${product} installation or its backup, then rename the key to ${keystorePath}. No new key is created while an earlier one is there`
    )
}

/** Both names in the folder: fine only if they hold the same key, which then keeps its identity. */
function checkLegacyCopies(legacy: LegacyKeystore[], keystorePath: string, address: string): string[] {
    for (const { path, product } of legacy) {
        const declared = declaredAddress(path)
        if (declared !== address) {
            throw new Error(
                `Found two different keys: ${keystorePath} (${address}) and ${path} from ${product} (${declared ?? 'unreadable address'}). ` +
                    `Keep the one your Service DID uses as ${keystorePath} with its keystore.password, and move the other one out of this folder`
            )
        }
    }
    return legacy.map(({ path }) => path)
}

/**
 * ISBE Proof key: the existing encrypted keystore, or a new one with a random password
 * when there is none. It never replaces a key, and refuses when only one of the two files
 * exists, since creating the other would leave a key nobody can decrypt. A key left by an
 * earlier product (ISBE Stamp, ISBE Evidence Gateway) stops it with what to do, so the
 * installation keeps its identity instead of starting a new one.
 */
export async function ensureProofKey(files: ProofKeyFiles, warn: (message: string) => void = () => {}): Promise<ProofKey> {
    const { keystorePath, passwordPath } = files
    const hasKeystore = existsSync(keystorePath)
    const hasPassword = existsSync(passwordPath)
    const legacy = legacyKeystoresBeside(keystorePath)
    refuseLegacyKeystores(legacy, files, hasKeystore, hasPassword)
    if (hasKeystore !== hasPassword) {
        throw new Error(`Only one of ${keystorePath} and ${passwordPath} exists: restore the other one or remove both`)
    }
    let wallet: Wallet
    let origin: SecretOrigin
    if (hasKeystore) {
        const decrypted = await Wallet.fromEncryptedJson(readFileSync(keystorePath, 'utf8'), readFileSync(passwordPath, 'utf8').trim())
        wallet = new Wallet(decrypted.privateKey)
        origin = SECRET_ORIGIN.EXISTING
        for (const copy of checkLegacyCopies(legacy, keystorePath, wallet.address)) {
            warn(`${copy} is a copy of ${keystorePath} under its earlier name: remove it once the migration is checked`)
        }
    } else {
        const password = randomBytes(32).toString('hex')
        wallet = new Wallet(Wallet.createRandom().privateKey)
        // Password first: a crash in between leaves a password without key, which the next
        // start reports instead of silently creating a second key.
        writeNew(passwordPath, password)
        writeNew(keystorePath, await wallet.encrypt(password))
        origin = SECRET_ORIGIN.CREATED
    }
    return {
        address: wallet.address,
        publicKey: wallet.signingKey.publicKey,
        origin,
        createdAt: statSync(keystorePath).mtime.toISOString(),
    }
}

/** The operator access token, created once when its file does not exist. */
export function ensureOperatorToken(path: string): SecretOrigin {
    if (existsSync(path)) return SECRET_ORIGIN.EXISTING
    writeNew(path, randomBytes(32).toString('hex'))
    return SECRET_ORIGIN.CREATED
}
