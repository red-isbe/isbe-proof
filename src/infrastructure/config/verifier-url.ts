/**
 * The public verification application the stamp's QR code points to: `<verifier>/<hash>`.
 * It is the verification frontend, never an API of ISBE Proof, and it is printed into every
 * stamped PDF for good, so a wrong value cannot be fixed after the fact.
 */

/** Confirmed verification applications of the ISBE environments. */
export const ISBE_VERIFIER_URL = {
    DEV: 'https://proof.dev.redisbe.com/',
    PRE: 'https://proof.pre.redisbe.com/',
    PRO: 'https://proof.redisbe.com/',
} as const

/**
 * Verification hosts that must never reach a production QR: the other ISBE environments,
 * including the portal used before the ISBE Proof URLs were confirmed.
 */
const NON_PRODUCTION_ISBE_HOSTS = [
    new URL(ISBE_VERIFIER_URL.DEV).hostname,
    new URL(ISBE_VERIFIER_URL.PRE).hostname,
    'verifier.pre.portal.redisbe.com',
]

export class InvalidVerifierUrlError extends Error {
    constructor(value: string, reason: string) {
        super(`Invalid verifier URL ${JSON.stringify(value)}: ${reason}`)
        this.name = 'InvalidVerifierUrlError'
    }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

function isLoopback(hostname: string): boolean {
    return LOOPBACK_HOSTS.has(hostname) || hostname.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(hostname)
}

/** Hosts a member of the public cannot open: loopback, private ranges, local names. */
function isNotPublic(hostname: string): boolean {
    if (isLoopback(hostname)) return true
    if (/^(10|192\.168|169\.254)\./.test(hostname) || /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)) return true
    if (hostname.startsWith('[')) return true // literal IPv6: never a public verifier
    return !hostname.includes('.') || /\.(local|internal|lan|home\.arpa)$/.test(hostname)
}

/**
 * Checks a verifier URL and returns it in canonical form: http or https, no credentials, the
 * path ending in exactly one slash. Query and fragment are kept as they are: the hash is added
 * to the path, before them. Plain http stays possible for development, local and self-hosted
 * networks, as in ISBE Stamp; only ISBE PRO requires a public https verifier
 * (productionVerifierProblem).
 */
export function normalizeVerifierUrl(value: string): string {
    let url: URL
    try {
        url = new URL(value.trim())
    } catch {
        throw new InvalidVerifierUrlError(value, 'not a URL')
    }
    // A QR only ever opens a web page: no javascript:, data:, file: or other schemes.
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        throw new InvalidVerifierUrlError(value, 'must use http or https')
    }
    if (url.username !== '' || url.password !== '') throw new InvalidVerifierUrlError(value, 'must not carry credentials')
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/`
    return url.toString()
}

export function isVerifierUrl(value: string): boolean {
    try {
        normalizeVerifierUrl(value)
        return true
    } catch (error) {
        if (error instanceof InvalidVerifierUrlError) return false
        throw error
    }
}

/**
 * Why a verifier URL cannot go into a production (ISBE PRO) QR, or null when it can: one of
 * the other ISBE environments, plain http, or a host the public cannot reach.
 */
export function productionVerifierProblem(value: string): string | null {
    const url = new URL(normalizeVerifierUrl(value))
    if (url.protocol !== 'https:') return 'production QR codes must use https'
    if (NON_PRODUCTION_ISBE_HOSTS.includes(url.hostname)) return `${url.hostname} is not the production verifier`
    if (isNotPublic(url.hostname)) return `${url.hostname} cannot be reached by the public`
    return null
}
