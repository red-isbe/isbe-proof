import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { DID_NETWORK, InvalidDidError, parseServiceDid, type DidNetwork, type ServiceDid } from '../identity/isbe-did.js'
import { STAMP_POSITION } from '../pdf/stamp-placement.js'
import type { SettingsOverrides } from '../settings/instance-settings.js'
import { InvalidPublicBaseUrlError, normalizePublicBaseUrl } from '../settings/public-base-url.js'
import { verifierUrlProblem } from './isbe-networks.js'
import { isVerifierUrl, normalizeVerifierUrl } from './verifier-url.js'

export const LOG_LEVEL = {
    FATAL: 'fatal',
    ERROR: 'error',
    WARN: 'warn',
    INFO: 'info',
    DEBUG: 'debug',
    TRACE: 'trace',
    SILENT: 'silent',
} as const

export type LogLevel = (typeof LOG_LEVEL)[keyof typeof LOG_LEVEL]

/**
 * How ISBE Proof is authorised by the evidence registry (EvidenceRegistry):
 * - service-did: through an active Service DID of the entity, which the evidence is
 *   attributed to. No role is needed. The default.
 * - role: ISBE Proof's own account holds HASH_TIMESTAMP_ROLE in the evidence proxy and the
 *   evidence is attributed to that account, without any DID.
 */
export const REGISTRATION_MODE = {
    SERVICE_DID: 'service-did',
    ROLE: 'role',
} as const

export type RegistrationMode = (typeof REGISTRATION_MODE)[keyof typeof REGISTRATION_MODE]

function isPublicBaseUrl(value: string): boolean {
    try {
        normalizePublicBaseUrl(value)
        return true
    } catch (error) {
        if (error instanceof InvalidPublicBaseUrlError) return false
        throw error
    }
}

function isServiceDid(value: string): boolean {
    try {
        parseServiceDid(value)
        return true
    } catch (error) {
        if (error instanceof InvalidDidError) return false
        throw error
    }
}

const envSchema = z
    .object({
        HOST: z.string().min(1).default('0.0.0.0'),
        /** Operator UI and API: bind it to the client's internal network only. */
        OPERATOR_PORT: z.coerce.number().int().min(1).max(65_535).default(8080),
        /** Public evidence endpoint, declared in the DID document. */
        PUBLIC_PORT: z.coerce.number().int().min(1).max(65_535).default(8081),
        LOG_LEVEL: z.enum(LOG_LEVEL).default(LOG_LEVEL.INFO),
        /**
         * Public verification application the stamp's QR points to (<verifier>/<hash>). Optional:
         * on ISBE PRE and PRO it comes with the network (isbe-networks.ts); set it for the ISBE
         * development network (https://proof.dev.redisbe.com/), a self-hosted verifier or any
         * other network. Never an API of ISBE Proof. Trailing slashes are normalised. http or
         * https without credentials; on ISBE PRO, only a public https verifier (verifier-url.ts).
         */
        PROOF_VERIFIER_URL: z
            .string()
            .refine(isVerifierUrl, { error: 'must be an http or https URL without credentials, e.g. https://proof.redisbe.com/' })
            .optional(),
        /** Name of PROOF_VERIFIER_URL in ISBE Stamp 0.1.0: deprecated, still read so its .env keeps working. */
        VERIFICATION_BASE_URL: z
            .string()
            .refine(isVerifierUrl, { error: 'must be an http or https URL without credentials; rename it to PROOF_VERIFIER_URL' })
            .optional(),
        /** Interactive API documentation (/docs) and the OpenAPI document (/openapi.json) on the operator port. */
        API_DOCS_ENABLED: z
            .enum(['true', 'false'], { error: 'must be true or false' })
            .default('true')
            .transform((value) => value === 'true'),
        /** Block explorer transaction URL with a {tx} placeholder, shown in the operator UI. */
        EXPLORER_TX_URL: z
            .url()
            .refine((url) => url.includes('{tx}'), { error: 'must contain the {tx} placeholder' })
            .optional(),
        INCLUSION_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
        /**
         * Preferred position of the stamp on the last page. Optional: without it the settings
         * page chooses (default: the spec's footer); with it the page shows it as fixed.
         */
        STAMP_POSITION: z.enum(STAMP_POSITION).optional(),
        /** Client logo (PNG or JPEG) drawn in the stamp next to the fixed certifying text. */
        STAMP_LOGO_FILE: z.string().min(1).optional(),
        /**
         * HTTPS address where verifiers reach the public endpoint, declared in the Service DID.
         * Optional: usually entered in the settings page.
         */
        PUBLIC_BASE_URL: z
            .string()
            .refine(isPublicBaseUrl, { error: 'must be an https URL without query, e.g. https://evidence.your-entity.example' })
            .optional(),
        DATA_DIR: z.string().min(1).default('/data'),
        /**
         * Bearer token for the /operator API (upload, full record, downloads). In a
         * deployment it comes from a mounted secret through OPERATOR_TOKEN_FILE.
         */
        OPERATOR_TOKEN: z
            .string({ error: 'required: mount it as a secret and set OPERATOR_TOKEN_FILE (or set OPERATOR_TOKEN)' })
            .min(32, { error: 'must be at least 32 characters' }),
        MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(50 * 1024 * 1024),
        /** Period of the retry job, and the wait before the first resubmission. */
        RETRY_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
        /** Cap of the exponential wait between resubmissions of a pending registration. */
        RETRY_BACKOFF_MAX_MS: z.coerce.number().int().positive().default(30 * 60_000),
        MAX_SUBMISSION_ATTEMPTS: z.coerce.number().int().positive().default(5),
        /** JSON-RPC endpoint. It may carry an access key, so it is never logged. */
        RPC_URL: z.url({ error: 'must be a URL' }).optional(),
        EVIDENCE_CONTRACT_ADDRESS: z
            .string()
            .regex(/^0x[0-9a-fA-F]{40}$/, { error: 'must be a 0x-prefixed address' })
            .optional(),
        /**
         * Service DID ISBE Proof signs as; its current key must be the keystore's. Optional:
         * without it ISBE Proof uses the one it remembers or finds it by its key, on networks
         * whose Service DID Registry has the address index (serviceDidOf).
         */
        SERVICE_DID: z
            .string()
            .refine(isServiceDid, { error: 'must be did:isbe:svc:<uc|uc-pre|uc-dev>:z<base58btc>:<nonce> or a 0x-prefixed bytes32' })
            .optional(),
        /**
         * service-did or role (see REGISTRATION_MODE). Optional: without it the method is
         * chosen in the setup assistant (Service DID by default); with it the assistant shows
         * it as fixed and cannot change it.
         */
        REGISTRATION_MODE: z.enum(REGISTRATION_MODE, { error: 'must be service-did or role' }).optional(),
        /** Expected chain id: ISBE Proof refuses to start on any other network. */
        CHAIN_ID: z.coerce.number().int().positive().optional(),
        /**
         * Encrypted JSON keystore; the password comes from a file, never from the env. Both
         * are created on the first start when neither exists.
         */
        KEYSTORE_PATH: z.string().min(1).default('/secrets/proof.keystore.json'),
        KEYSTORE_PASSWORD_FILE: z.string().min(1).default('/secrets/keystore.password'),
        /**
         * Deployment segment of the entity's did:isbe. Needed only when the registry's DID
         * document carries no id, since the on-chain DID does not include the network.
         */
        DID_NETWORK: z.enum(DID_NETWORK, { error: 'must be uc, uc-pre or uc-dev' }).optional(),
    })
    .superRefine((env, context) => {
        const issue = (key: string, message: string) => context.addIssue({ code: 'custom', path: [key], message })
        if (env.OPERATOR_PORT === env.PUBLIC_PORT) issue('PUBLIC_PORT', 'must differ from OPERATOR_PORT')
        // A Service DID would be ignored in role mode: refuse instead of signing as something else.
        if (env.REGISTRATION_MODE === REGISTRATION_MODE.ROLE && env.SERVICE_DID !== undefined) issue('SERVICE_DID', 'must not be set with REGISTRATION_MODE=role')
        if (env.PROOF_VERIFIER_URL !== undefined && env.VERIFICATION_BASE_URL !== undefined && normalizeVerifierUrl(env.PROOF_VERIFIER_URL) !== normalizeVerifierUrl(env.VERIFICATION_BASE_URL)) {
            issue('VERIFICATION_BASE_URL', 'differs from PROOF_VERIFIER_URL: remove the old name')
        }
        const verifier = env.PROOF_VERIFIER_URL ?? env.VERIFICATION_BASE_URL
        if (verifier !== undefined && isVerifierUrl(verifier)) {
            // Production QR codes are permanent: refuse at startup rather than print a wrong one.
            const problem = verifierUrlProblem(verifier, env.CHAIN_ID)
            if (problem !== null) issue(env.PROOF_VERIFIER_URL === undefined ? 'VERIFICATION_BASE_URL' : 'PROOF_VERIFIER_URL', `not allowed on ISBE PRO (CHAIN_ID=${env.CHAIN_ID}): ${problem}`)
        }
    })

export type ProofConfig = z.infer<typeof envSchema>

export interface ChainSettings {
    rpcUrl: string
    contractAddress: string
    keystorePath: string
    keystorePasswordFile: string
    /** Override of the Service DID; otherwise remembered or discovered. */
    serviceDid?: ServiceDid
    chainId?: number
    didNetwork?: DidNetwork
}

/**
 * Chain settings fixed in the environment (.env). Each one is optional: the setup
 * assistant asks for the rest, and cannot change these.
 */
export interface ChainOverrides {
    rpcUrl?: string
    contractAddress?: string
    serviceDid?: ServiceDid
    chainId?: number
    didNetwork?: DidNetwork
}

export function chainOverrides(config: ProofConfig): ChainOverrides {
    const overrides: ChainOverrides = {}
    if (config.RPC_URL !== undefined) overrides.rpcUrl = config.RPC_URL
    if (config.EVIDENCE_CONTRACT_ADDRESS !== undefined) overrides.contractAddress = config.EVIDENCE_CONTRACT_ADDRESS
    if (config.SERVICE_DID !== undefined) overrides.serviceDid = parseServiceDid(config.SERVICE_DID)
    if (config.CHAIN_ID !== undefined) overrides.chainId = config.CHAIN_ID
    if (config.DID_NETWORK !== undefined) overrides.didNetwork = config.DID_NETWORK
    return overrides
}

/**
 * The registration method fixed for this deployment, or undefined when the setup assistant
 * may choose it. SERVICE_DID alone fixes it too: a Service DID is meaningless in role mode.
 */
export function fixedRegistrationMode(config: ProofConfig): RegistrationMode | undefined {
    if (config.REGISTRATION_MODE !== undefined) return config.REGISTRATION_MODE
    return config.SERVICE_DID === undefined ? undefined : REGISTRATION_MODE.SERVICE_DID
}

/** The verifier fixed in .env, under its current name or the ISBE Stamp 0.1.0 one; undefined if none. */
export function verifierUrlOverride(config: ProofConfig): string | undefined {
    const value = config.PROOF_VERIFIER_URL ?? config.VERIFICATION_BASE_URL
    return value === undefined ? undefined : normalizeVerifierUrl(value)
}

/** Name of the variable the verifier was taken from, for messages; undefined if none is set. */
export function verifierUrlSetting(config: ProofConfig): 'PROOF_VERIFIER_URL' | 'VERIFICATION_BASE_URL' | undefined {
    if (config.PROOF_VERIFIER_URL !== undefined) return 'PROOF_VERIFIER_URL'
    return config.VERIFICATION_BASE_URL === undefined ? undefined : 'VERIFICATION_BASE_URL'
}

/** Settings that still work but should change, logged as warnings at startup. */
export function configWarnings(config: ProofConfig): string[] {
    if (config.VERIFICATION_BASE_URL === undefined) return []
    return [
        config.PROOF_VERIFIER_URL === undefined
            ? 'VERIFICATION_BASE_URL is deprecated (ISBE Stamp 0.1.0): it is still used, but rename it to PROOF_VERIFIER_URL'
            : 'VERIFICATION_BASE_URL is deprecated (ISBE Stamp 0.1.0) and repeats PROOF_VERIFIER_URL: remove it',
    ]
}

export function settingsOverrides(config: ProofConfig): SettingsOverrides {
    const overrides: SettingsOverrides = {}
    if (config.STAMP_POSITION !== undefined) overrides.stampPosition = config.STAMP_POSITION
    if (config.STAMP_LOGO_FILE !== undefined) overrides.stampLogoFile = config.STAMP_LOGO_FILE
    if (config.PUBLIC_BASE_URL !== undefined) overrides.publicBaseUrl = normalizePublicBaseUrl(config.PUBLIC_BASE_URL)
    return overrides
}

/**
 * Secrets that may be read from a file named by <NAME>_FILE (a Docker secret mounted under
 * /run/secrets), so their value never sits in the environment, where `docker inspect` and
 * any process of the container can read it.
 */
const FILE_SECRETS = ['OPERATOR_TOKEN'] as const

function resolveFileSecrets(env: Record<string, string | undefined>): Record<string, string | undefined> {
    const resolved = { ...env }
    for (const name of FILE_SECRETS) {
        const fileKey = `${name}_FILE`
        const path = resolved[fileKey]
        if (path === undefined) continue
        // Two sources for one secret would silently pick one: refuse instead.
        if (resolved[name] !== undefined) {
            throw new Error(`Invalid configuration: set either ${name} or ${fileKey}, not both`)
        }
        let content: string
        try {
            content = readFileSync(path, 'utf8')
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code ?? 'unreadable'
            throw new Error(`Invalid configuration: ${fileKey}: cannot read ${path} (${code})`)
        }
        // A trailing newline from `echo` or an editor is not part of the token.
        resolved[name] = content.trim()
        delete resolved[fileKey]
    }
    return resolved
}

/** Fails fast at startup with every invalid variable listed. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ProofConfig {
    // Compose passes unset optional variables as empty strings: treat them as absent.
    const defined = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''))
    const result = envSchema.safeParse(resolveFileSecrets(defined))
    if (!result.success) {
        const issues = result.error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; ')
        throw new Error(`Invalid configuration: ${issues}`)
    }
    return result.data
}
