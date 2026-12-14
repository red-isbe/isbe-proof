import type { Provider, Signer } from 'ethers'
import { loadKeystoreSigner } from './keystore-signer.js'

export interface ProofSignerSettings {
    keystorePath: string
    keystorePasswordFile: string
}

/**
 * The only place that decides where ISBE Proof's signing key lives. The ledger adapters
 * depend on ethers' abstract Signer, never on a Wallet, so an HSM, PKCS#11 or KMS backend
 * is a new Signer implementation chosen here, with nothing else to change.
 *
 * Today: encrypted JSON keystore with its password in a mounted secret file.
 */
export async function createProofSigner(settings: ProofSignerSettings, provider: Provider): Promise<Signer> {
    return loadKeystoreSigner(settings.keystorePath, settings.keystorePasswordFile, provider)
}
