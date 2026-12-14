import { DID_NETWORK, type DidNetwork } from '../identity/isbe-did.js'
import { ISBE_VERIFIER_URL, normalizeVerifierUrl, productionVerifierProblem } from './verifier-url.js'

/**
 * What ISBE Proof knows of each public ISBE network, recognised by the chain id its RPC serves.
 * Released with the image: an entity on PRE or PRO gives only its RPC URL, and a change of
 * any of these values comes with a new release. The variables in .env still win, for local
 * and development networks (the local Besu network reuses PRE's chain id).
 */
export interface IsbeNetwork {
    name: string
    chainId: number
    /** Proxy of the EvidenceRegistry use case. */
    evidenceRegistry: string
    /** Public verification application the stamp's QR code points to (<verifier>/<hash>). */
    verifierUrl: string
    didNetwork: DidNetwork
}

export const ISBE_NETWORKS: readonly IsbeNetwork[] = [
    {
        name: 'ISBE PRE',
        chainId: 11073,
        evidenceRegistry: '0xD44c2BcE325c2165b675E2969c8a1046444b63E4',
        verifierUrl: ISBE_VERIFIER_URL.PRE,
        didNetwork: DID_NETWORK.PREPRODUCTION,
    },
    {
        name: 'ISBE PRO',
        chainId: 33073,
        evidenceRegistry: '0xCf6eb311780F49BcD8A49c9d9AF17A1f79d9842B',
        verifierUrl: ISBE_VERIFIER_URL.PRO,
        didNetwork: DID_NETWORK.PRODUCTION,
    },
]

/** Chain id of ISBE PRO: its QR codes may only point to a public, production verifier. */
export const PRODUCTION_CHAIN_ID = 33073

/** Where the QR points when neither .env nor the network says: ISBE's production verifier. */
export const DEFAULT_VERIFIER_URL = ISBE_VERIFIER_URL.PRO

export function isbeNetwork(chainId: number | null | undefined): IsbeNetwork | null {
    if (chainId === null || chainId === undefined) return null
    return ISBE_NETWORKS.find((network) => network.chainId === chainId) ?? null
}

/**
 * Refuses a configured verifier that must not go into this network's QR codes: on ISBE PRO,
 * DEV, PRE, plain http or a private host. Checked at startup when CHAIN_ID is known, and on
 * every stamp once the setup found the network.
 */
export function verifierUrlProblem(override: string, chainId: number | null | undefined): string | null {
    return chainId === PRODUCTION_CHAIN_ID ? productionVerifierProblem(override) : null
}

/**
 * The verification application for a network, in canonical form: PROOF_VERIFIER_URL first,
 * then the known network, then production. A configured URL that cannot go into this
 * network's QR codes is never used: `onRejected` says why and production's is used instead.
 */
export function verificationBaseUrl(
    override: string | undefined,
    chainId: number | null,
    onRejected: (problem: string) => void = () => {}
): string {
    if (override !== undefined) {
        const problem = verifierUrlProblem(override, chainId)
        if (problem === null) return normalizeVerifierUrl(override)
        onRejected(problem)
        return DEFAULT_VERIFIER_URL
    }
    return isbeNetwork(chainId)?.verifierUrl ?? DEFAULT_VERIFIER_URL
}
