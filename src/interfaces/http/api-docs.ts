import { readFileSync } from 'node:fs'
import type { FastifyInstance, FastifySchema, RouteOptions } from 'fastify'
import { z } from 'zod'
import { MARKER_BACKING, REGISTRATION_PLAN } from '../../application/inspect-document.js'
import { OWNER_KIND } from '../../application/ports/evidence-registry-reader.js'
import { REGISTER_EVIDENCE_WARNING, STAMP_MODE } from '../../application/register-evidence.js'
import { REGISTRATION_KIND, REGISTRATION_STATUS, STAMP_SKIP_REASON, STAMP_STATUS } from '../../domain/evidence.js'
import { PDF_SIGNATURE_STATE, STAMP_POLICY } from '../../domain/stamp-policy.js'
import { STAMP_POSITION } from '../../infrastructure/pdf/stamp-placement.js'

/**
 * OpenAPI documentation of the HTTP API, attached to the routes server.ts already declares
 * (an onRoute hook adds each route's schema) and collected by @fastify/swagger. Schemas
 * document only: request validation stays in the handlers (zod), so documenting a route
 * never changes how it answers. Enumerations come from the domain constants and query
 * parameters from the handlers' own zod schemas; test/unit/interfaces/api-docs.spec.ts
 * checks every documented response against what the routes actually return.
 */

export const API_TITLE = 'ISBE Proof API'
export const API_DOCS_PATH = '/docs'
export const OPENAPI_PATH = '/openapi.json'
export const OPERATOR_SECURITY_SCHEME = 'operatorToken'

/** The application version, from package.json, as the image and the release carry it. */
export function applicationVersion(): string {
    const manifest = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }
    return manifest.version
}

export const TAG = {
    HEALTH: 'Health',
    EVIDENCE: 'Evidence',
    VERIFICATION: 'Verification',
    PUBLICATION: 'Publication',
    STATUS: 'Status',
    SETTINGS: 'Settings',
    SETUP: 'Setup assistant',
    PUBLIC: 'Public evidence endpoint',
} as const

const TAGS = [
    { name: TAG.HEALTH, description: 'Liveness probe, on both ports, without authentication. Used by the container health check.' },
    {
        name: TAG.EVIDENCE,
        description:
            'Evidence generation workflow. Upload a PDF as the raw request body: ISBE Proof hashes the exact bytes (SHA-256), registers the hash in the ISBE evidence registry, appends a visual stamp with a QR code that opens the public verifier at `<verifier>/<hash>`, and registers the stamped copy chained to the original. Only hashes leave the instance; the PDFs stay in its `/data` volume.',
    },
    {
        name: TAG.VERIFICATION,
        description: 'Verification workflow: every entity\'s on-chain record of a hash, read from the evidence registry. Works before the setup is complete if the node is reachable.',
    },
    { name: TAG.PUBLICATION, description: 'Publishing a registered file on the public evidence endpoint, so verifiers can download it. Files are private until published.' },
    { name: TAG.STATUS, description: 'Read-only state of this instance for the operator page.' },
    { name: TAG.SETTINGS, description: 'Stamp position and logo, and the public address of the evidence endpoint. Values fixed in `.env` cannot be changed here (400 `settings-invalid`).' },
    {
        name: TAG.SETUP,
        description:
            'The setup assistant (`/setup`): network access, the ISBE Proof key, the Service DID registration and funding. Transactions are prepared here, signed outside ISBE Proof by the organisation (`did-gen sign-tx`), and submitted back as raw signed transactions. Every operation answers the full assistant status.',
    },
    {
        name: TAG.PUBLIC,
        description:
            'Served on the **public port (8081)**, not on this one: the endpoint the Service DID declares, reached by verifiers through the entity\'s TLS proxy. No authentication. Calls from this page reach it only if it is served from the same origin; otherwise use curl against the public address.',
    },
]

const SECURED = [{ [OPERATOR_SECURITY_SCHEME]: [] }]

// --- Shared schemas -------------------------------------------------------------------------

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] })
const enumOf = (values: Record<string, string>, description?: string) => ({ type: 'string', enum: Object.values(values), ...(description === undefined ? {} : { description }) })

const HASH = { type: 'string', pattern: '^0x[0-9a-f]{64}$', description: 'SHA-256 of the exact file bytes, 0x-prefixed lowercase hex', examples: [`0x${'3f'.repeat(32)}`] }
const TX_HASH = { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$', examples: [`0x${'9a'.repeat(32)}`] }
const ADDRESS = { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', examples: ['0x1111111111111111111111111111111111111111'] }
const DATE_TIME = { type: 'string', format: 'date-time' }
const BLOCK = { type: 'string', pattern: '^[0-9]+$', description: 'Block number as a decimal string (full precision)' }
const BINARY = { type: 'string', format: 'binary' }

const HASH_PARAMS = {
    type: 'object',
    required: ['hash'],
    properties: { hash: { ...HASH, description: 'SHA-256 of the file, 0x-prefixed; uppercase is accepted. Anything else answers 400 `invalid-hash`.' } },
}

const ERROR = {
    type: 'object',
    required: ['error'],
    properties: {
        error: { type: 'string', description: 'Stable machine-readable code (ERROR_CODE in server.ts), or Fastify\'s own code for a client error' },
        message: { type: 'string', description: 'Why, in the operator\'s language; never a stack trace' },
    },
    additionalProperties: true,
}

const errorResponse = (description: string, extra: Record<string, unknown> = {}) => ({
    description,
    content: { 'application/json': { schema: { ...ERROR, properties: { ...ERROR.properties, ...extra } } } },
})

const UNAUTHORIZED = errorResponse('Missing or wrong operator token (`unauthorized`)')
const INVALID_HASH = errorResponse('Malformed hash (`invalid-hash`)')
const NOT_FOUND = errorResponse('Unknown hash (`not-found`)')
const SETUP_INCOMPLETE = errorResponse('The setup assistant has not validated everything yet (`setup-incomplete`)')
const INTERNAL = errorResponse('Unexpected error (`internal-error`); details only in the logs')

const REGISTRATION = {
    type: 'object',
    required: ['kind', 'hash', 'parentHash', 'status', 'transactionHash', 'blockNumber', 'registeredAt', 'signer', 'alreadyRegistered', 'attempts', 'lastError', 'publishedUrl', 'publishedAt'],
    properties: {
        kind: enumOf(REGISTRATION_KIND),
        hash: HASH,
        parentHash: nullable({ ...HASH, description: 'Original hash a stamped copy is chained to' }),
        status: enumOf(REGISTRATION_STATUS),
        transactionHash: nullable(TX_HASH),
        blockNumber: nullable(BLOCK),
        registeredAt: nullable(DATE_TIME),
        signer: nullable(ADDRESS),
        alreadyRegistered: { type: 'boolean', description: 'The hash was already on-chain for this entity: its record was reused' },
        attempts: { type: 'integer', minimum: 0 },
        lastError: nullable({ type: 'string' }),
        publishedUrl: nullable({ type: 'string' }),
        publishedAt: nullable({ ...DATE_TIME, description: 'When the file was published on the public endpoint; null = private' }),
    },
    additionalProperties: false,
}

const EVIDENCE = {
    type: 'object',
    required: ['id', 'fileName', 'issuerDid', 'issuerAccount', 'signatureState', 'stampPolicy', 'stampStatus', 'stampSkipReason', 'createdAt', 'original', 'stamped'],
    properties: {
        id: { type: 'string' },
        fileName: { type: 'string' },
        issuerDid: nullable({ type: 'string', description: 'Entity DID (did:isbe:…) the evidence is attributed to' }),
        issuerAccount: nullable({ ...ADDRESS, description: 'Account the evidence is attributed to in role mode; null with a DID' }),
        signatureState: enumOf(PDF_SIGNATURE_STATE),
        stampPolicy: enumOf(STAMP_POLICY),
        stampStatus: enumOf(STAMP_STATUS),
        stampSkipReason: nullable(enumOf(STAMP_SKIP_REASON)),
        createdAt: DATE_TIME,
        original: REGISTRATION,
        stamped: nullable(REGISTRATION),
    },
    additionalProperties: false,
}

const ON_CHAIN_RECORD = {
    type: 'object',
    required: ['ownerKind', 'did', 'didBytes32', 'account', 'signer', 'blockNumber', 'registeredAt', 'parentHash', 'transactionHash', 'serviceDid'],
    properties: {
        ownerKind: enumOf(OWNER_KIND, 'did: an entity DID through a Service DID; account: HASH_TIMESTAMP_ROLE, no DID'),
        did: nullable({ type: 'string' }),
        didBytes32: nullable({ type: 'string' }),
        account: nullable(ADDRESS),
        signer: ADDRESS,
        blockNumber: BLOCK,
        registeredAt: DATE_TIME,
        parentHash: nullable(HASH),
        transactionHash: nullable(TX_HASH),
        serviceDid: nullable({ type: 'string' }),
    },
    additionalProperties: false,
}

const VERIFICATION_REPORT = {
    type: 'object',
    required: ['hash', 'total', 'pageIndex', 'pageLength', 'records', 'local'],
    properties: {
        hash: HASH,
        total: { type: 'integer', minimum: 0, description: 'Records of this hash across all entities' },
        pageIndex: { type: 'integer', minimum: 0 },
        pageLength: { type: 'integer', minimum: 1 },
        records: {
            type: 'array',
            items: {
                ...ON_CHAIN_RECORD,
                required: [...ON_CHAIN_RECORD.required, 'own', 'parent'],
                properties: {
                    ...ON_CHAIN_RECORD.properties,
                    own: { type: 'boolean', description: 'Registered by the identity this instance acts for' },
                    parent: nullable({
                        type: 'object',
                        required: ['hash', 'record'],
                        properties: { hash: HASH, record: nullable(ON_CHAIN_RECORD) },
                        additionalProperties: false,
                    }),
                },
            },
        },
        local: nullable({
            type: 'object',
            description: 'This instance\'s own copy of the hash, if it has one',
            required: ['documentId', 'fileName', 'kind', 'status', 'availableLocally', 'published', 'related'],
            properties: {
                documentId: { type: 'string' },
                fileName: { type: 'string' },
                kind: enumOf(REGISTRATION_KIND),
                status: enumOf(REGISTRATION_STATUS),
                availableLocally: { type: 'boolean' },
                published: { type: 'boolean' },
                related: nullable({
                    type: 'object',
                    required: ['kind', 'hash', 'status'],
                    properties: { kind: enumOf(REGISTRATION_KIND), hash: HASH, status: enumOf(REGISTRATION_STATUS) },
                    additionalProperties: false,
                }),
            },
            additionalProperties: false,
        }),
    },
    additionalProperties: false,
}

const STAMP_MARKER = {
    type: 'object',
    required: ['page', 'transactionHash', 'verificationUrl', 'referencedHash'],
    properties: {
        page: { type: 'integer', minimum: 1 },
        transactionHash: nullable(TX_HASH),
        verificationUrl: nullable({ type: 'string' }),
        referencedHash: nullable(HASH),
        backing: enumOf(MARKER_BACKING),
    },
    additionalProperties: false,
}

const INSPECTION = {
    type: 'object',
    required: ['hash', 'sizeBytes', 'signatureState', 'stampPolicy', 'plan', 'local', 'own', 'ownChecked', 'entities', 'priorStamp'],
    properties: {
        hash: HASH,
        sizeBytes: { type: 'integer', minimum: 0 },
        signatureState: enumOf(PDF_SIGNATURE_STATE),
        stampPolicy: enumOf(STAMP_POLICY),
        plan: enumOf(REGISTRATION_PLAN, 'What registering this file now would do'),
        local: nullable({
            type: 'object',
            required: ['documentId', 'fileName', 'kind', 'createdAt'],
            properties: { documentId: { type: 'string' }, fileName: { type: 'string' }, kind: enumOf(REGISTRATION_KIND), createdAt: DATE_TIME },
            additionalProperties: false,
        }),
        ownChecked: { type: 'boolean', description: 'False when this entity\'s record could not be checked (setup incomplete, node down)' },
        own: nullable({
            type: 'object',
            required: ['transactionHash', 'blockNumber', 'registeredAt', 'signer', 'parentHash'],
            properties: { transactionHash: TX_HASH, blockNumber: BLOCK, registeredAt: DATE_TIME, signer: nullable(ADDRESS), parentHash: nullable(HASH) },
            additionalProperties: false,
        }),
        entities: nullable({ type: 'integer', minimum: 0, description: 'Records of the hash from every entity; null when the registry could not be read' }),
        priorStamp: {
            type: 'object',
            required: ['markers', 'registeredRevisions', 'modifiedAfterStamp'],
            properties: {
                markers: { type: 'array', items: { ...STAMP_MARKER, required: [...STAMP_MARKER.required, 'backing'] } },
                registeredRevisions: {
                    type: 'array',
                    items: {
                        type: 'object',
                        required: ['hash', 'entities', 'stampedCopy'],
                        properties: { hash: HASH, entities: { type: 'integer', minimum: 0 }, stampedCopy: { type: 'boolean' } },
                        additionalProperties: false,
                    },
                },
                modifiedAfterStamp: { type: 'boolean' },
            },
            additionalProperties: false,
        },
    },
    additionalProperties: false,
}

const PUBLIC_EVIDENCE = {
    type: 'object',
    required: ['hash', 'kind', 'parentHash', 'transactionHash', 'blockNumber', 'registeredAt', 'issuerDid', 'issuerAccount', 'signer', 'documentUrl'],
    properties: {
        hash: HASH,
        kind: enumOf(REGISTRATION_KIND),
        parentHash: nullable(HASH),
        transactionHash: TX_HASH,
        blockNumber: BLOCK,
        registeredAt: DATE_TIME,
        issuerDid: nullable({ type: 'string' }),
        issuerAccount: nullable(ADDRESS),
        signer: nullable(ADDRESS),
        documentUrl: nullable({ type: 'string', description: 'Download link only when the entity published this exact file' }),
    },
    additionalProperties: false,
}

/** Responses of the settings and setup operations: their main members, as the pages read them. */
const looseObject = (description: string, properties: Record<string, unknown> = {}) => ({ type: 'object', description, properties, additionalProperties: true })

const STAMP_SETTINGS = looseObject('Stamp settings as the settings page shows them', {
    position: enumOf(STAMP_POSITION),
    positionSource: { type: 'string' },
    logo: nullable(looseObject('Logo in use', { format: { type: 'string', enum: ['png', 'jpeg'] }, width: { type: 'integer' }, height: { type: 'integer' }, source: { type: 'string' } })),
    locked: looseObject('Values fixed in .env', { position: { type: 'boolean' }, logo: { type: 'boolean' } }),
})

const SETUP_STATUS = looseObject('Full status of the setup assistant', {
    mode: { type: 'string', enum: ['service-did', 'role'] },
    ready: { type: 'boolean' },
    completedAt: nullable(DATE_TIME),
    checks: { type: 'array', items: looseObject('One check of the assistant') },
    access: looseObject('Network access; the RPC URL is reduced to its origin, since its path may carry an access key'),
    key: looseObject('ISBE Proof key: address, public key and balance. Never the private key or its password'),
    serviceDid: nullable(looseObject('Service DID ISBE Proof signs as')),
    costPerDocument: nullable({ type: 'string' }),
    connectError: nullable({ type: 'string' }),
})

const SETUP_ERRORS = {
    400: errorResponse('The input was refused (`setup-invalid`); `message` says why'),
    401: UNAUTHORIZED,
    502: errorResponse('ISBE could not be reached (`setup-failed`); `message` says why, with the RPC URL masked'),
}

const SIGNED_TRANSACTION_BODY = {
    content: {
        'application/json': {
            schema: {
                type: 'object',
                required: ['signedTransaction'],
                properties: { signedTransaction: { type: 'string', pattern: '^0x[0-9a-fA-F]+$', description: 'Raw signed transaction (0x…), exactly the one the assistant prepared' } },
            },
        },
    },
}

const json = (schema: Record<string, unknown>, description = 'OK', example?: unknown) => ({
    description,
    content: { 'application/json': { schema, ...(example === undefined ? {} : { example }) } },
})

const pdfResponse = (description: string) => ({ description, content: { 'application/pdf': { schema: BINARY } } })

/** Query parameters taken from the zod schemas the handlers validate them with. */
function queryFrom(schema: z.ZodType): Record<string, unknown> {
    const { $schema: _ignored, ...jsonSchema } = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>
    return jsonSchema
}

export interface QuerySchemas {
    list: z.ZodType
    verifyPage: z.ZodType
    upload: z.ZodType
    stampPreview: z.ZodType
}

// --- Synthetic examples ---------------------------------------------------------------------

const EXAMPLE_HASH = `0x${'3f'.repeat(32)}`
const EXAMPLE_STAMPED_HASH = `0x${'7c'.repeat(32)}`
const EXAMPLE_REGISTRATION = {
    kind: 'original',
    hash: EXAMPLE_HASH,
    parentHash: null,
    status: 'registered',
    transactionHash: `0x${'9a'.repeat(32)}`,
    blockNumber: '1234567',
    registeredAt: '2026-12-14T10:00:00.000Z',
    signer: '0x1111111111111111111111111111111111111111',
    alreadyRegistered: false,
    attempts: 1,
    lastError: null,
    publishedUrl: null,
    publishedAt: null,
}
const EXAMPLE_EVIDENCE = {
    id: '6f1c2a1e-0000-4000-8000-000000000001',
    fileName: 'contract.pdf',
    issuerDid: 'did:isbe:uc-pre:z2V7exampleEntity',
    issuerAccount: null,
    signatureState: 'unsigned',
    stampPolicy: 'visual-stamp',
    stampStatus: 'stamped',
    stampSkipReason: null,
    createdAt: '2026-12-14T10:00:00.000Z',
    original: EXAMPLE_REGISTRATION,
    stamped: { ...EXAMPLE_REGISTRATION, kind: 'stamped', hash: EXAMPLE_STAMPED_HASH, parentHash: EXAMPLE_HASH, transactionHash: `0x${'9b'.repeat(32)}`, blockNumber: '1234568' },
}

// --- Routes ---------------------------------------------------------------------------------

/** The documentation of every API route, by `METHOD /path` as Fastify registers it. */
export function routeDocs(query: QuerySchemas): Record<string, FastifySchema & Record<string, unknown>> {
    const health = {
        tags: [TAG.HEALTH],
        summary: 'Liveness probe',
        response: { 200: json({ type: 'object', required: ['status'], properties: { status: { type: 'string', const: 'ok' } }, additionalProperties: false }, 'The process answers', { status: 'ok' }) },
    }
    return {
        'GET /health': health,

        'GET /operator/config': {
            tags: [TAG.STATUS],
            summary: 'Settings the operator page needs',
            description: '`verificationBaseUrl` is the public verifier the QR codes point to (`<verificationBaseUrl><hash>`), not this API.',
            security: SECURED,
            response: {
                200: json(
                    {
                        type: 'object',
                        required: ['verificationBaseUrl', 'explorerTxUrl', 'ready', 'publicBaseUrl'],
                        properties: {
                            verificationBaseUrl: { type: 'string', format: 'uri' },
                            explorerTxUrl: nullable({ type: 'string', description: 'Explorer URL with a {tx} placeholder' }),
                            ready: { type: 'boolean' },
                            publicBaseUrl: nullable({ type: 'string', format: 'uri' }),
                        },
                        additionalProperties: false,
                    },
                    'OK',
                    { verificationBaseUrl: 'https://proof.pre.redisbe.com/', explorerTxUrl: null, ready: true, publicBaseUrl: 'https://evidence.entity.example' }
                ),
                401: UNAUTHORIZED,
            },
        },
        'GET /operator/evidence': {
            tags: [TAG.EVIDENCE],
            summary: 'List the evidence of this instance, newest first',
            security: SECURED,
            querystring: queryFrom(query.list),
            response: {
                200: json(
                    {
                        type: 'object',
                        required: ['items', 'total', 'limit', 'offset'],
                        properties: { items: { type: 'array', items: EVIDENCE }, total: { type: 'integer', minimum: 0 }, limit: { type: 'integer' }, offset: { type: 'integer' } },
                        additionalProperties: false,
                    },
                    'OK',
                    { items: [EXAMPLE_EVIDENCE], total: 1, limit: 50, offset: 0 }
                ),
                400: errorResponse('Invalid limit or offset (`invalid-page`)'),
                401: UNAUTHORIZED,
            },
        },
        'POST /operator/evidence': {
            tags: [TAG.EVIDENCE],
            summary: 'Register a PDF and stamp it',
            description:
                'Send the PDF as the raw request body (`Content-Type: application/pdf`), not as multipart. The hash of the exact bytes is registered on-chain; then, unless the PDF forbids changes (DocMDP or a signature lock) or already carries an ISBE stamp, a visual stamp with a QR code to the public verifier is appended as an incremental update (the original bytes stay a prefix, so signatures keep verifying) and the stamped copy is registered too, chained to the original. Answers once the original is confirmed; download the stamped PDF from `stampedPdfPath`. Uploading the same file again answers 200 with the stored record and the `already-processed` warning. Maximum size: `MAX_UPLOAD_BYTES` (50 MiB by default; 413 above it).',
            security: SECURED,
            querystring: queryFrom(query.upload),
            body: { content: { 'application/pdf': { schema: BINARY } } },
            response: {
                200: json({ $ref: 'registerEvidenceResult#' }, 'Already processed by this instance: the stored record'),
                201: json({ $ref: 'registerEvidenceResult#' }, 'Registered', { evidence: EXAMPLE_EVIDENCE, warnings: [], stampedPdfPath: `/operator/evidence/${EXAMPLE_STAMPED_HASH}/pdf` }),
                400: errorResponse('Invalid `fileName` (`invalid-file-name`) or `stampMode` (`invalid-stamp-mode`)'),
                401: UNAUTHORIZED,
                409: errorResponse('The PDF already carries an ISBE stamp (`prior-stamp-detected`): nothing was stored or sent. Upload again with `stampMode`', { markers: { type: 'array', items: STAMP_MARKER } }),
                413: errorResponse('Larger than MAX_UPLOAD_BYTES'),
                415: errorResponse('Not a PDF (`not-a-pdf`): no `%PDF-` header in the first 1024 bytes'),
                422: errorResponse('A PDF that cannot be processed (`unsupported-document`)', { reason: { type: 'string' } }),
                500: INTERNAL,
                503: SETUP_INCOMPLETE,
            },
        },
        'POST /operator/evidence/inspect': {
            tags: [TAG.EVIDENCE],
            summary: 'Pre-check a PDF before registering it',
            description: 'Read-only: hash, this entity\'s and other entities\' records, signatures, prior ISBE stamps and what registering it would do. Nothing is stored or sent. Answers while the setup is incomplete.',
            security: SECURED,
            body: { content: { 'application/pdf': { schema: BINARY } } },
            response: { 200: json(INSPECTION), 401: UNAUTHORIZED, 413: errorResponse('Larger than MAX_UPLOAD_BYTES'), 415: errorResponse('Not a PDF (`not-a-pdf`)'), 422: errorResponse('A PDF that cannot be processed (`unsupported-document`)') },
        },
        'GET /operator/evidence/:hash': {
            tags: [TAG.EVIDENCE],
            summary: 'One evidence of this instance, by the hash of its original or stamped copy',
            security: SECURED,
            params: HASH_PARAMS,
            response: { 200: json(EVIDENCE, 'OK', EXAMPLE_EVIDENCE), 400: INVALID_HASH, 401: UNAUTHORIZED, 404: NOT_FOUND },
        },
        'GET /operator/evidence/:hash/pdf': {
            tags: [TAG.EVIDENCE],
            summary: 'Download the original or the stamped PDF',
            description: 'The stamped copy is only served once its own hash is confirmed on-chain.',
            security: SECURED,
            params: HASH_PARAMS,
            response: {
                200: pdfResponse('The PDF, as an attachment named `<hash>.pdf`'),
                400: INVALID_HASH,
                401: UNAUTHORIZED,
                404: NOT_FOUND,
                409: errorResponse('The stamped PDF is not confirmed on-chain yet (`stamped-not-registered`)'),
            },
        },
        'POST /operator/evidence/:hash/retry': {
            tags: [TAG.EVIDENCE],
            summary: 'Retry a failed registration',
            security: SECURED,
            params: HASH_PARAMS,
            response: {
                200: json(EVIDENCE),
                400: INVALID_HASH,
                401: UNAUTHORIZED,
                404: NOT_FOUND,
                409: errorResponse('The registration has not failed (`not-failed`)'),
                503: SETUP_INCOMPLETE,
            },
        },
        'PUT /operator/evidence/:hash/publication': {
            tags: [TAG.PUBLICATION],
            summary: 'Publish or withdraw one file on the public evidence endpoint',
            description: 'Only a file whose own hash is confirmed on-chain can be published. Publishing one file (original or stamped) never exposes the other.',
            security: SECURED,
            params: HASH_PARAMS,
            body: { content: { 'application/json': { schema: { type: 'object', required: ['published'], properties: { published: { type: 'boolean' } }, additionalProperties: false }, example: { published: true } } } },
            response: {
                200: json(EVIDENCE),
                400: errorResponse('Malformed hash (`invalid-hash`) or body (`invalid-publication`)'),
                401: UNAUTHORIZED,
                404: NOT_FOUND,
                409: errorResponse('Not confirmed on-chain (`not-registered`) or no longer in the store (`document-missing`)'),
            },
        },
        'GET /operator/publications': {
            tags: [TAG.PUBLICATION],
            summary: 'Published files and where third parties download them',
            security: SECURED,
            response: {
                200: json({
                    type: 'object',
                    required: ['items', 'publicBaseUrl'],
                    properties: {
                        items: {
                            type: 'array',
                            items: {
                                ...EVIDENCE,
                                required: [...EVIDENCE.required, 'publicLinks'],
                                properties: {
                                    ...EVIDENCE.properties,
                                    publicLinks: {
                                        type: 'array',
                                        items: { type: 'object', required: ['hash', 'url'], properties: { hash: HASH, url: { type: 'string' } }, additionalProperties: false },
                                    },
                                },
                            },
                        },
                        publicBaseUrl: nullable({ type: 'string', format: 'uri' }),
                    },
                    additionalProperties: false,
                }),
                401: UNAUTHORIZED,
            },
        },
        'POST /operator/verify': {
            tags: [TAG.VERIFICATION],
            summary: 'Verify a file: every entity\'s on-chain record of its exact bytes',
            description: 'Any file type: the SHA-256 of the exact bytes received is looked up, never a re-saved copy.',
            security: SECURED,
            querystring: queryFrom(query.verifyPage),
            body: { content: { 'application/pdf': { schema: BINARY }, 'application/octet-stream': { schema: BINARY } } },
            response: {
                200: json(VERIFICATION_REPORT),
                400: errorResponse('Invalid page (`invalid-page`)'),
                401: UNAUTHORIZED,
                413: errorResponse('Larger than MAX_UPLOAD_BYTES'),
                415: errorResponse('Empty body (`not-a-pdf`)'),
                503: errorResponse('The node could not be reached or no access is configured (`not-connected`)', { hash: HASH }),
            },
        },
        'GET /operator/verify/:hash': {
            tags: [TAG.VERIFICATION],
            summary: 'Verify a hash: every entity\'s on-chain record of it',
            security: SECURED,
            params: HASH_PARAMS,
            querystring: queryFrom(query.verifyPage),
            response: {
                200: json(VERIFICATION_REPORT),
                400: errorResponse('Malformed hash (`invalid-hash`) or page (`invalid-page`)'),
                401: UNAUTHORIZED,
                503: errorResponse('The node could not be reached or no access is configured (`not-connected`)', { hash: HASH }),
            },
        },
        'GET /operator/connection': {
            tags: [TAG.STATUS],
            summary: 'Last connection status computed by the setup checks',
            description: 'Does not query the chain.',
            security: SECURED,
            response: {
                200: json({ type: 'object', required: ['ready', 'connection'], properties: { ready: { type: 'boolean' }, connection: nullable(looseObject('Mode, identity, chain id, balance and the setup checks')) } }),
                401: UNAUTHORIZED,
            },
        },
        'GET /operator/publication-reach': {
            tags: [TAG.STATUS],
            summary: 'Whether verifiers can find the published files through the Service DID',
            security: SECURED,
            response: {
                200: json(
                    looseObject('Reach of the public endpoint', {
                        state: { type: 'string' },
                        mode: nullable({ type: 'string', enum: ['service-did', 'role'] }),
                        publicUrl: nullable({ type: 'string' }),
                        declaredUrl: nullable({ type: 'string' }),
                        detail: nullable({ type: 'string' }),
                        checkedAt: DATE_TIME,
                    })
                ),
                401: UNAUTHORIZED,
            },
        },

        'GET /operator/settings/stamp': {
            tags: [TAG.SETTINGS],
            summary: 'Stamp settings, the fixed certifying text and the verifier its QR leads to',
            security: SECURED,
            response: {
                200: json({ ...STAMP_SETTINGS, properties: { ...STAMP_SETTINGS.properties, certifyingText: { type: 'string' }, verificationBaseUrl: { type: 'string', format: 'uri' } } }),
                401: UNAUTHORIZED,
            },
        },
        'PUT /operator/settings/stamp': {
            tags: [TAG.SETTINGS],
            summary: 'Choose where the stamp goes on the last page',
            security: SECURED,
            body: { content: { 'application/json': { schema: { type: 'object', required: ['position'], properties: { position: enumOf(STAMP_POSITION) } }, example: { position: 'bottom-right' } } } },
            response: { 200: json(STAMP_SETTINGS), 400: errorResponse('Unknown position, or fixed in .env (`settings-invalid`)'), 401: UNAUTHORIZED },
        },
        'GET /operator/settings/stamp/logo': {
            tags: [TAG.SETTINGS],
            summary: 'The logo drawn in the stamp',
            security: SECURED,
            response: {
                200: { description: 'The image', content: { 'image/png': { schema: BINARY }, 'image/jpeg': { schema: BINARY } } },
                401: UNAUTHORIZED,
                404: errorResponse('No logo (`not-found`)'),
            },
        },
        'PUT /operator/settings/stamp/logo': {
            tags: [TAG.SETTINGS],
            summary: 'Upload the logo drawn in the stamp',
            description: 'PNG or JPEG as the raw request body, at most 512 KB.',
            security: SECURED,
            body: { content: { 'image/png': { schema: BINARY }, 'image/jpeg': { schema: BINARY } } },
            response: { 200: json(STAMP_SETTINGS), 400: errorResponse('Invalid image, or fixed in .env (`settings-invalid`)'), 401: UNAUTHORIZED, 415: errorResponse('Not sent as image/png or image/jpeg') },
        },
        'DELETE /operator/settings/stamp/logo': {
            tags: [TAG.SETTINGS],
            summary: 'Remove the logo from the stamp',
            security: SECURED,
            response: { 200: json(STAMP_SETTINGS), 400: errorResponse('Fixed in .env (`settings-invalid`)'), 401: UNAUTHORIZED },
        },
        'GET /operator/settings/stamp/preview': {
            tags: [TAG.SETTINGS],
            summary: 'A sample PDF stamped with the current settings',
            description: 'Fictitious hash, transaction and date: nothing is registered. The QR uses the configured verifier.',
            security: SECURED,
            querystring: queryFrom(query.stampPreview),
            response: { 200: pdfResponse('The sample PDF, inline'), 400: errorResponse('Unknown position (`settings-invalid`)'), 401: UNAUTHORIZED },
        },
        'GET /operator/settings/public-endpoint': {
            tags: [TAG.SETTINGS],
            summary: 'The public address of the evidence endpoint',
            security: SECURED,
            response: { 200: json(looseObject('Public endpoint settings', { url: nullable({ type: 'string', format: 'uri' }) })), 401: UNAUTHORIZED },
        },
        'PUT /operator/settings/public-endpoint': {
            tags: [TAG.SETTINGS],
            summary: 'Set the HTTPS address where verifiers reach the public endpoint',
            description: 'The TLS proxy in front of port 8081, never the operator port. https only, without query or fragment.',
            security: SECURED,
            body: { content: { 'application/json': { schema: { type: 'object', required: ['url'], properties: { url: { type: 'string', format: 'uri' } } }, example: { url: 'https://evidence.entity.example' } } } },
            response: { 200: json(looseObject('Public endpoint settings')), 400: errorResponse('Invalid address, or fixed in .env (`settings-invalid`)'), 401: UNAUTHORIZED },
        },
        'POST /operator/settings/public-endpoint/check': {
            tags: [TAG.SETTINGS],
            summary: 'Check from inside the instance that the public address answers as this ISBE Proof',
            security: SECURED,
            response: { 200: json(looseObject('Result of the check')), 400: errorResponse('No public address set (`settings-invalid`)'), 401: UNAUTHORIZED },
        },

        'GET /setup/api/status': { tags: [TAG.SETUP], summary: 'Status of the setup assistant', security: SECURED, response: { 200: json(SETUP_STATUS), ...SETUP_ERRORS } },
        'PUT /setup/api/access': {
            tags: [TAG.SETUP],
            summary: 'Save and check the network access',
            security: SECURED,
            body: { content: { 'application/json': { schema: looseObject('Network access', { rpcUrl: { type: 'string', format: 'uri', description: 'May carry an access key: it is never logged or answered back' } }), example: { rpcUrl: 'https://rpc.isbe.example/<access-key>' } } } },
            response: { 200: json(SETUP_STATUS), ...SETUP_ERRORS },
        },
        'POST /setup/api/registration': {
            tags: [TAG.SETUP],
            summary: 'Prepare the transaction that registers the ISBE Proof key as a Service DID',
            description: 'Built from the controller\'s account and simulated (`eth_estimateGas`); the controller signs it outside ISBE Proof.',
            security: SECURED,
            body: {
                content: {
                    'application/json': {
                        schema: looseObject('Organisation', { entityDid: { type: 'string' }, controllerAddress: ADDRESS, label: { type: 'string', minLength: 1, maxLength: 64 } }),
                        example: { entityDid: 'did:isbe:uc-pre:z2V7exampleEntity', controllerAddress: '0x2222222222222222222222222222222222222222', label: 'isbe-proof' },
                    },
                },
            },
            response: { 200: json(SETUP_STATUS), ...SETUP_ERRORS },
        },
        'POST /setup/api/registration/signed': { tags: [TAG.SETUP], summary: 'Submit the signed Service DID registration', security: SECURED, body: SIGNED_TRANSACTION_BODY, response: { 200: json(SETUP_STATUS), ...SETUP_ERRORS } },
        'DELETE /setup/api/registration': { tags: [TAG.SETUP], summary: 'Cancel the prepared Service DID registration', security: SECURED, response: { 200: json(SETUP_STATUS), ...SETUP_ERRORS } },
        'PUT /setup/api/service-did': {
            tags: [TAG.SETUP],
            summary: 'Choose the Service DID to sign as, when the key has several',
            security: SECURED,
            body: { content: { 'application/json': { schema: { type: 'object', required: ['serviceDid'], properties: { serviceDid: { type: 'string', description: 'did:isbe:svc:… or its 0x bytes32 form' } } } } } },
            response: { 200: json(SETUP_STATUS), ...SETUP_ERRORS },
        },
        'PUT /setup/api/mode': {
            tags: [TAG.SETUP],
            summary: 'Choose how ISBE Proof is authorised: Service DID or role',
            security: SECURED,
            body: { content: { 'application/json': { schema: { type: 'object', required: ['mode'], properties: { mode: { type: 'string', enum: ['service-did', 'role'] } } } } } },
            response: { 200: json(SETUP_STATUS), ...SETUP_ERRORS },
        },
        'POST /setup/api/funding': {
            tags: [TAG.SETUP],
            summary: 'Prepare a transfer that funds the ISBE Proof key',
            security: SECURED,
            body: { content: { 'application/json': { schema: looseObject('Transfer', { from: ADDRESS, amount: { type: 'string' } }) } } },
            response: { 200: json(SETUP_STATUS), ...SETUP_ERRORS },
        },
        'POST /setup/api/funding/signed': { tags: [TAG.SETUP], summary: 'Submit the signed funding transfer', security: SECURED, body: SIGNED_TRANSACTION_BODY, response: { 200: json(SETUP_STATUS), ...SETUP_ERRORS } },
        'DELETE /setup/api/funding': { tags: [TAG.SETUP], summary: 'Cancel the prepared funding transfer', security: SECURED, response: { 200: json(SETUP_STATUS), ...SETUP_ERRORS } },
        'GET /setup/api/service-document': {
            tags: [TAG.SETUP],
            summary: 'The Service DID document and the evidence endpoint it declares on-chain',
            security: SECURED,
            response: { 200: json(looseObject('Service identity', { serviceDid: nullable(looseObject('Service DID')), controllerAddress: nullable(ADDRESS), publicUrl: nullable({ type: 'string' }), onChainDocument: nullable({ type: 'string' }), onChainEndpoint: nullable({ type: 'string' }) })), ...SETUP_ERRORS },
        },
        'POST /setup/api/service-document': {
            tags: [TAG.SETUP],
            summary: 'Prepare the update that declares the public endpoint in the Service DID document',
            security: SECURED,
            body: { content: { 'application/json': { schema: looseObject('Controller', { controllerAddress: ADDRESS }) } } },
            response: { 200: json(looseObject('Service identity')), ...SETUP_ERRORS },
        },
        'POST /setup/api/service-document/signed': { tags: [TAG.SETUP], summary: 'Submit the signed Service DID document update', security: SECURED, body: SIGNED_TRANSACTION_BODY, response: { 200: json(looseObject('Service identity')), ...SETUP_ERRORS } },
        'DELETE /setup/api/service-document': { tags: [TAG.SETUP], summary: 'Cancel the prepared Service DID document update', security: SECURED, response: { 200: json(looseObject('Service identity')), ...SETUP_ERRORS } },
    }
}

/** Routes of the public server (port 8081), documented in the operator's OpenAPI document. */
export function publicRouteDocs(): Record<string, FastifySchema & Record<string, unknown>> {
    return {
        'GET /evidence/:hash': {
            tags: [TAG.PUBLIC],
            summary: 'On-chain facts of a hash this entity registered',
            description: 'What anyone may learn: never local metadata such as the file name. Unknown and not yet confirmed hashes answer 404 alike.',
            params: HASH_PARAMS,
            response: {
                200: json(PUBLIC_EVIDENCE, 'OK', {
                    hash: EXAMPLE_HASH,
                    kind: 'original',
                    parentHash: null,
                    transactionHash: `0x${'9a'.repeat(32)}`,
                    blockNumber: '1234567',
                    registeredAt: '2026-12-14T10:00:00.000Z',
                    issuerDid: 'did:isbe:uc-pre:z2V7exampleEntity',
                    issuerAccount: null,
                    signer: '0x1111111111111111111111111111111111111111',
                    documentUrl: null,
                }),
                400: INVALID_HASH,
                404: NOT_FOUND,
            },
        },
        'GET /evidence/:hash/pdf': {
            tags: [TAG.PUBLIC],
            summary: 'Download a file the entity published',
            description: 'A private file answers exactly as an unknown one. Sent with `Cache-Control: no-store`, so a withdrawn file does not live on in a cache.',
            params: HASH_PARAMS,
            response: { 200: pdfResponse('The published PDF, as an attachment named `<hash>.pdf`'), 400: INVALID_HASH, 404: NOT_FOUND },
        },
    }
}

const SHARED_SCHEMAS = {
    registerEvidenceResult: {
        $id: 'registerEvidenceResult',
        title: 'registerEvidenceResult',
        type: 'object',
        required: ['evidence', 'warnings', 'stampedPdfPath'],
        properties: {
            evidence: EVIDENCE,
            warnings: { type: 'array', items: enumOf(REGISTER_EVIDENCE_WARNING) },
            stampedPdfPath: nullable({ type: 'string', description: 'Where to download the stamped PDF, relative to this API; null when no stamp was produced' }),
        },
        additionalProperties: false,
    },
}

/**
 * Attaches the documentation to each route as it is declared; a route without documentation
 * (the operator page's own files) is left out of the OpenAPI document. Call before the routes.
 */
export function documentRoutes(app: FastifyInstance, docs: Record<string, FastifySchema & Record<string, unknown>>): void {
    // Schemas document only: validation stays in the handlers and responses are sent as they are.
    app.setValidatorCompiler(() => (data) => ({ value: data }))
    app.setSerializerCompiler(() => (data) => JSON.stringify(data))
    for (const schema of Object.values(SHARED_SCHEMAS)) app.addSchema(schema)
    const registered: string[] = []
    REGISTERED_ROUTES.set(app, registered)
    app.addHook('onRoute', (route: RouteOptions) => {
        const methods = Array.isArray(route.method) ? route.method : [route.method]
        for (const method of methods) registered.push(`${method} ${route.url}`)
        const schema = methods.length === 1 ? docs[`${methods[0]} ${route.url}`] : undefined
        route.schema = schema ?? { hide: true }
    })
}

const REGISTERED_ROUTES = new WeakMap<FastifyInstance, string[]>()

/** Every route declared on a server built with documentRoutes, as `METHOD /path`: for the coverage check. */
export function registeredRoutes(app: FastifyInstance): readonly string[] {
    return REGISTERED_ROUTES.get(app) ?? []
}

export interface OpenApiOptions {
    /** Base of the public evidence endpoint, for the "try it out" server of its paths. */
    publicBaseUrl: () => string | null
}

/** The OpenAPI 3.1 document's frame; @fastify/swagger fills the paths from the routes. */
export function openApiDefinition(version: string) {
    return {
        openapi: '3.1.0' as const,
        info: {
            title: API_TITLE,
            version,
            description:
                'API of an ISBE Proof instance: registers proof of existence of PDF documents in the ISBE evidence registry and stamps them with a QR code to the public verification application.\n\n' +
                '**Two ports.** The operator API (this page, port 8080) is for the entity\'s internal network only and requires the operator token. The public evidence endpoint (port 8081) is what the Service DID declares to verifiers; it is listed under *' +
                TAG.PUBLIC +
                '*.\n\n' +
                '**Authentication.** `Authorization: Bearer <operator token>`. The token is created on the first start in `local-secrets/operator.token`. Use **Authorize** to send it from this page.\n\n' +
                '**Verification URL vs. API.** The QR codes point to the public verifier configured for the network (for example `https://proof.redisbe.com/<hash>`), which is a separate web application, not this API.',
            license: { name: 'Apache-2.0', identifier: 'Apache-2.0' },
        },
        servers: [{ url: '/', description: 'This ISBE Proof instance (operator port)' }],
        tags: TAGS,
        components: {
            securitySchemes: {
                [OPERATOR_SECURITY_SCHEME]: {
                    type: 'http' as const,
                    scheme: 'bearer',
                    description: 'Operator access token (local-secrets/operator.token, or OPERATOR_TOKEN_FILE)',
                },
            },
        },
    }
}

/** Server entry for the public endpoint's paths: the declared public address, editable in the UI. */
export function publicEndpointServer(publicBaseUrl: string | null) {
    return {
        url: '{publicEndpoint}',
        description: 'Public evidence endpoint of this instance (port 8081, behind the entity\'s TLS proxy)',
        variables: { publicEndpoint: { default: publicBaseUrl ?? 'http://localhost:8081' } },
    }
}
