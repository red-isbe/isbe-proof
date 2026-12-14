#!/usr/bin/env node
// One-time setup, run inside ISBE Proof image: `docker compose run --rm setup`.
// Creates what ISBE Proof needs in local-secrets/ and never overwrites anything:
//   - proof.keystore.json + keystore.password: ISBE Proof key, encrypted (scrypt);
//   - operator.token: the access token for the operator UI and API.
// Running it again shows the ISBE Proof key details again.
import { randomBytes } from 'node:crypto'
import { chmodSync, chownSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { getAddress, Wallet } from 'ethers'

// ISBE Proof runs as uid 1000 (user `node`) and must be able to read these files.
const PROOF_UID = 1000
const dir = resolve(process.argv[2] ?? 'local-secrets')
const keystorePath = join(dir, 'proof.keystore.json')
const passwordPath = join(dir, 'keystore.password')
const tokenPath = join(dir, 'operator.token')

// Keys of earlier products in this folder (same rules as src/infrastructure/setup/proof-secrets.ts):
// never renamed or replaced here, and no new key is created while one is there.
const legacy = [
    ['stamp.keystore.json', 'ISBE Stamp'],
    ['gateway.keystore.json', 'ISBE Evidence Gateway'],
]
    .map(([fileName, product]) => ({ path: join(dir, fileName), product }))
    .filter(({ path }) => existsSync(path))

// The address a keystore declares, readable without its password; null if it has none.
function declaredAddress(path) {
    try {
        const { address } = JSON.parse(readFileSync(path, 'utf8'))
        return typeof address === 'string' ? getAddress(address.startsWith('0x') ? address : `0x${address}`) : null
    } catch {
        return null
    }
}

function refuse(message) {
    console.error(message)
    process.exit(1)
}

function writeSecret(path, content) {
    writeFileSync(path, content, { mode: 0o600, flag: 'wx' })
    if (process.getuid?.() === 0) chownSync(path, PROOF_UID, PROOF_UID)
}

mkdirSync(dir, { recursive: true })
chmodSync(dir, 0o700)
if (process.getuid?.() === 0) chownSync(dir, PROOF_UID, PROOF_UID)

console.log('\nISBE Proof · setup\n')

let wallet
if (!existsSync(keystorePath) && legacy.length > 1) {
    refuse(`Found keys of several earlier installations: ${legacy.map(({ path, product }) => `${path} (${product})`).join(', ')}. Keep only this instance's key, the one its Service DID uses, rename it to ${keystorePath}, and keep ${passwordPath}.`)
} else if (!existsSync(keystorePath) && legacy.length === 1) {
    // Installed under an earlier product name: same key, older file name.
    const [{ path, product }] = legacy
    if (existsSync(passwordPath)) refuse(`Found ${path} from ${product}: rename it to ${keystorePath} (do not remove ${passwordPath}).`)
    refuse(`Found ${path} from ${product}, but not its password ${passwordPath}: restore keystore.password from the ${product} installation or its backup, then rename the key to ${keystorePath}. No new key is created while an earlier one is there.`)
} else if (existsSync(keystorePath) && existsSync(passwordPath)) {
    wallet = await Wallet.fromEncryptedJson(readFileSync(keystorePath, 'utf8'), readFileSync(passwordPath, 'utf8').trim())
    for (const { path, product } of legacy) {
        const declared = declaredAddress(path)
        if (declared !== wallet.address) {
            refuse(`Found two different keys: ${keystorePath} (${wallet.address}) and ${path} from ${product} (${declared ?? 'unreadable address'}). Keep the one your Service DID uses as ${keystorePath} with its keystore.password, and move the other one out of this folder.`)
        }
        console.log(`${path} is a copy of ${keystorePath} under its earlier name: remove it once the migration is checked.`)
    }
    console.log('ISBE Proof key: already created.')
} else if (existsSync(keystorePath) || existsSync(passwordPath)) {
    refuse(`Only one of ${keystorePath} and ${passwordPath} exists: restore the other one or remove both.`)
} else {
    const password = randomBytes(32).toString('hex')
    wallet = Wallet.createRandom()
    writeSecret(passwordPath, password)
    writeSecret(keystorePath, await wallet.encrypt(password))
    console.log('ISBE Proof key: created.')
}
console.log(`  Public key: ${wallet.signingKey.publicKey}`)
console.log(`  Address:    ${wallet.address}`)
console.log('  Send both to whoever manages your entity\'s DID: they register the public key as')
console.log('  ISBE Proof\'s Service DID, and the address needs balance for network fees.\n')

if (existsSync(tokenPath)) {
    console.log('Operator access token: already created (local-secrets/operator.token).\n')
} else {
    const token = randomBytes(32).toString('hex')
    writeSecret(tokenPath, token)
    console.log('Operator access token: created. Keep it safe, for example in a password manager:')
    console.log(`  ${token}`)
    console.log('  You will use it to sign in to the operator page. It is shown only now;')
    console.log('  it stays in local-secrets/operator.token.\n')
}
