import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import SwaggerParser from '@apidevtools/swagger-parser'
import { Ajv2020 } from 'ajv/dist/2020.js'
import addFormatsModule from 'ajv-formats'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { InspectDocument } from '../../../src/application/inspect-document.js'
import { RegisterEvidence } from '../../../src/application/register-evidence.js'
import { RetryFailedRegistration } from '../../../src/application/retry-failed-registration.js'
import { SetPublication } from '../../../src/application/set-publication.js'
import { VerifyEvidence } from '../../../src/application/verify-evidence.js'
import { PDF_SIGNATURE_STATE } from '../../../src/domain/stamp-policy.js'
import { LOG_LEVEL } from '../../../src/infrastructure/config/env.js'
import { NodeSha256Hasher } from '../../../src/infrastructure/crypto/node-sha256-hasher.js'
import { API_TITLE, OPERATOR_SECURITY_SCHEME, publicRouteDocs, registeredRoutes } from '../../../src/interfaces/http/api-docs.js'
import { buildOperatorServer, buildPublicServer } from '../../../src/interfaces/http/server.js'
import {
    FAKE_ISSUER_DID,
    FakeLedger,
    FakePdfInspector,
    FakePdfStamper,
    FakeRegistryReader,
    FakeStampMarkerReader,
    FixedClock,
    InMemoryDocumentStore,
    InMemoryEvidenceRepository,
    SequentialIds,
} from '../../support/fakes.js'

// ajv-formats is CommonJS typed as an ES default export: take the function however it is loaded.
type AddFormats = typeof import('ajv-formats').default
const addFormats: AddFormats = typeof addFormatsModule === 'function' ? (addFormatsModule as AddFormats) : (addFormatsModule as unknown as { default: AddFormats }).default

const TOKEN = 'operator-token-with-at-least-32-chars-for-docs'
const AUTH = { authorization: `Bearer ${TOKEN}` }
const RPC_SECRET = 'https://rpc.isbe.example/secret-access-key-0123456789'
const PDF = Buffer.from('%PDF-1.7\n...original content...\n%%EOF\n')
const hasher = new NodeSha256Hasher()
const ORIGINAL_HASH = hasher.sha256(PDF)
const UI_DIRECTORY = fileURLToPath(new URL('../../../public', import.meta.url))
const PACKAGE_VERSION = (JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string }).version

/** Pages of the operator UI and of Swagger UI itself: deliberately not part of the API. */
const NOT_API = /^(HEAD |GET \/$|GET \/(setup|settings)$|GET \/ui\/|GET \/docs|GET \/openapi\.json$)/

type OpenApi = {
    openapi: string
    info: { title: string; version: string }
    paths: Record<string, Record<string, Operation>>
    components: { securitySchemes: Record<string, { type: string; scheme: string }> }
}
type Operation = {
    tags?: string[]
    security?: Array<Record<string, string[]>>
    requestBody?: { content: Record<string, { schema: Record<string, unknown> }> }
    responses: Record<string, { content?: Record<string, { schema: Record<string, unknown> }> }>
    servers?: Array<{ url: string }>
}

function build(apiDocsEnabled = true) {
    const clock = new FixedClock(new Date('2026-12-14T10:00:00Z'))
    const ledger = new FakeLedger(clock)
    const inspector = new FakePdfInspector(PDF_SIGNATURE_STATE.UNSIGNED)
    const repository = new InMemoryEvidenceRepository()
    const documents = new InMemoryDocumentStore()
    const markers = new FakeStampMarkerReader()
    const registry = new FakeRegistryReader()
    const reader = async () => registry
    const settings = { verificationBaseUrl: () => 'https://proof.pre.redisbe.com/', inclusionTimeoutMs: 1_000, maxAttempts: 3, retryBaseDelayMs: 60_000, retryMaxDelayMs: 600_000 }
    const register = new RegisterEvidence({ ledger, repository, documents, inspector, markers, stamper: new FakePdfStamper(), hasher, clock, ids: new SequentialIds() }, settings)
    const retryFailed = new RetryFailedRegistration({ ledger, repository, documents, stamper: new FakePdfStamper(), hasher, clock }, settings)
    const inspect = new InspectDocument({ hasher, inspector, markers, repository, ledger, reader })
    const verify = new VerifyEvidence({ reader, repository, documents, issuerDid: () => ledger.issuerDid })
    const publication = new SetPublication({ repository, documents, clock })
    const setupStatus = async () => ({ mode: 'service-did', ready: true, completedAt: null, checks: [], access: { rpcUrl: 'https://rpc.isbe.example' }, key: {}, serviceDid: null, costPerDocument: null, connectError: null })
    const publicApp = buildPublicServer({
        logLevel: LOG_LEVEL.SILENT,
        findEvidence: (hash) => repository.findByHash(hash),
        loadDocument: (hash) => documents.load(hash),
        publicBaseUrl: () => 'https://evidence.entity.example',
    })
    const app = buildOperatorServer({
        logLevel: LOG_LEVEL.SILENT,
        operatorToken: TOKEN,
        maxUploadBytes: 1024,
        uiDirectory: UI_DIRECTORY,
        ui: { verificationBaseUrl: () => 'https://proof.pre.redisbe.com/', explorerTxUrl: null },
        apiDocs: { enabled: apiDocsEnabled, publicDocument: () => publicApp.swagger() as unknown as Record<string, unknown> },
        services: {
            registerEvidence: (input) => register.execute(input),
            retryFailed: (hash) => retryFailed.execute(hash),
            findEvidence: (hash) => repository.findByHash(hash),
            listEvidence: (page) => repository.list(page),
            loadDocument: (hash) => documents.load(hash),
            setPublication: (hash, published) => publication.execute(hash, published),
            listPublished: () => repository.findPublished(),
            isReady: () => true,
            hash: (pdf) => hasher.sha256(pdf),
            inspectDocument: (pdf) => inspect.execute(pdf),
            verify: (hash, pageIndex, pageLength) => verify.execute(hash, pageIndex, pageLength),
            connection: () => null,
            publicationReach: async () => ({ state: 'no-service-did', mode: null, publicUrl: null, declaredUrl: null, detail: null, checkedAt: '2026-12-14T10:00:00.000Z' }),
        },
        settings: {
            stamp: () => ({ position: 'bottom-left', positionSource: 'default', logo: null, locked: { position: false, logo: false }, certifyingText: 'Registro de evidencia', verificationBaseUrl: 'https://proof.pre.redisbe.com/' }),
            setStampPosition: async () => ({ position: 'bottom-right', positionSource: 'settings', logo: null, locked: { position: false, logo: false } }),
            setStampLogo: async () => ({}),
            removeStampLogo: async () => ({}),
            stampLogo: () => null,
            stampPreview: async () => new TextEncoder().encode('%PDF-1.7 preview'),
            publicEndpoint: () => ({ url: 'https://evidence.entity.example' }),
            setPublicBaseUrl: async (url) => ({ url }),
            checkPublicEndpoint: async () => ({ state: 'ok' }),
        },
        setup: {
            status: setupStatus,
            saveAccess: setupStatus,
            prepareRegistration: setupStatus,
            submitRegistration: setupStatus,
            cancelRegistration: setupStatus,
            chooseServiceDid: setupStatus,
            setRegistrationMode: setupStatus,
            prepareFunding: setupStatus,
            submitFunding: setupStatus,
            cancelFunding: setupStatus,
            serviceIdentity: async () => ({ serviceDid: null, controllerAddress: null, publicUrl: null, onChainDocument: null, onChainEndpoint: null }),
            prepareServiceDocument: async () => ({}),
            submitServiceDocument: async () => ({}),
            cancelServiceDocument: async () => ({}),
        },
        redact: (line) => line.replaceAll(RPC_SECRET, '[redacted]'),
    })
    return { app, publicApp, registry, ledger }
}

/** A sample value for each path parameter, so every documented operation can be called. */
function concrete(path: string): string {
    return path.replaceAll('{hash}', ORIGINAL_HASH)
}

describe('API documentation', () => {
    let app: FastifyInstance
    let publicApp: FastifyInstance
    let registry: FakeRegistryReader
    let spec: OpenApi

    beforeEach(async () => {
        ;({ app, publicApp, registry } = build())
        await Promise.all([app.ready(), publicApp.ready()])
        spec = (await app.inject({ method: 'GET', url: '/openapi.json' })).json() as OpenApi
    })

    afterEach(async () => {
        await Promise.all([app.close(), publicApp.close()])
    })

    describe('availability', () => {
        it('GIVEN a running instance WHEN fetching /openapi.json THEN answers an OpenAPI 3.1 document of the ISBE Proof API, at the application version', async () => {
            const response = await app.inject({ method: 'GET', url: '/openapi.json' })

            expect(response.statusCode).toBe(200)
            expect(response.headers['content-type']).toMatch(/^application\/json/)
            expect(spec.openapi).toBe('3.1.0')
            expect(spec.info).toMatchObject({ title: API_TITLE, version: PACKAGE_VERSION })
            expect(API_TITLE).toBe('ISBE Proof API')
        })

        it('GIVEN the document WHEN validated against the OpenAPI specification THEN it is valid', async () => {
            await expect(SwaggerParser.validate(structuredClone(spec) as never)).resolves.toBeDefined()
        })

        it('GIVEN a running instance WHEN opening /docs THEN Swagger UI is served from the instance itself, under its security headers', async () => {
            const page = await app.inject({ method: 'GET', url: '/docs/' })
            const initializer = await app.inject({ method: 'GET', url: '/docs/static/swagger-initializer.js' })
            const bundle = await app.inject({ method: 'GET', url: '/docs/static/swagger-ui-bundle.js' })

            expect(page.statusCode).toBe(200)
            expect(page.body).toContain('swagger-ui')
            expect(page.headers['content-security-policy']).toContain("script-src 'self'")
            expect(page.headers['x-frame-options']).toBe('DENY')
            // No CDN: every script and stylesheet is relative to the instance.
            expect(page.body).not.toMatch(/(src|href)="https?:/)
            expect(initializer.statusCode).toBe(200)
            // Comments aside, it loads nothing from outside the instance.
            const code = initializer.body.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n')
            expect(code).not.toMatch(/https?:\/\//)
            expect(bundle.statusCode).toBe(200)
        })

        it('GIVEN API_DOCS_ENABLED=false WHEN opening the documentation THEN neither /docs nor /openapi.json exists, and the API still answers', async () => {
            const disabled = build(false)
            try {
                expect((await disabled.app.inject({ method: 'GET', url: '/docs/' })).statusCode).toBe(404)
                expect((await disabled.app.inject({ method: 'GET', url: '/openapi.json' })).statusCode).toBe(404)
                expect((await disabled.app.inject({ method: 'GET', url: '/operator/config', headers: AUTH })).statusCode).toBe(200)
            } finally {
                await Promise.all([disabled.app.close(), disabled.publicApp.close()])
            }
        })

        it('GIVEN the public server WHEN asked for documentation THEN it serves none: only the operator port does', async () => {
            expect((await publicApp.inject({ method: 'GET', url: '/docs/' })).statusCode).toBe(404)
            expect((await publicApp.inject({ method: 'GET', url: '/openapi.json' })).statusCode).toBe(404)
        })
    })

    describe('coverage', () => {
        const documented = () =>
            Object.entries(spec.paths).flatMap(([path, item]) =>
                Object.keys(item)
                    .filter((key) => key !== 'servers')
                    .map((method) => `${method.toUpperCase()} ${path.replaceAll(/\{(\w+)\}/g, ':$1')}`)
            )

        it('GIVEN every route the operator server declares WHEN compared with the document THEN each API route is documented, and nothing else', () => {
            const api = registeredRoutes(app).filter((route) => !NOT_API.test(route))
            const operatorDocumented = documented().filter((route) => !Object.keys(publicRouteDocs()).includes(route))

            expect(api.length).toBeGreaterThan(30)
            expect([...operatorDocumented].sort()).toEqual([...new Set(api)].sort())
        })

        it('GIVEN every route the public server declares WHEN compared with the document THEN each one is documented with the public server', () => {
            const api = registeredRoutes(publicApp).filter((route) => !route.startsWith('HEAD ') && route !== 'GET /health')

            expect(api.sort()).toEqual(Object.keys(publicRouteDocs()).sort())
            for (const route of api) {
                const [method, path] = route.split(' ') as [string, string]
                const item = spec.paths[path.replaceAll(/:(\w+)/g, '{$1}')] as unknown as { servers: Array<{ url: string; variables: Record<string, { default: string }> }> }
                expect(item[method.toLowerCase() as never]).toBeDefined()
                expect(item.servers[0]?.variables.publicEndpoint?.default).toBe('https://evidence.entity.example')
            }
        })

        it('GIVEN the operator page itself WHEN reading the document THEN its HTML, scripts and the documentation routes are left out', () => {
            const paths = Object.keys(spec.paths)

            expect(paths.some((path) => path.startsWith('/ui/') || path.startsWith('/docs') || path === '/' || path === '/setup' || path === '/settings' || path === '/openapi.json')).toBe(false)
        })

        it('GIVEN every operation WHEN reading it THEN it has a tag, a summary and its responses', () => {
            for (const [path, item] of Object.entries(spec.paths)) {
                for (const [method, operation] of Object.entries(item)) {
                    if (method === 'servers') continue
                    expect(operation.tags?.length, `${method} ${path}`).toBeGreaterThan(0)
                    expect((operation as { summary?: string }).summary, `${method} ${path}`).toBeTruthy()
                    expect(Object.keys(operation.responses).length, `${method} ${path}`).toBeGreaterThan(0)
                }
            }
        })
    })

    describe('authentication', () => {
        const operations = () =>
            Object.entries(spec.paths).flatMap(([path, item]) =>
                Object.entries(item)
                    .filter(([method]) => method !== 'servers')
                    .map(([method, operation]) => ({ path, method: method.toUpperCase(), operation }))
            )

        it('GIVEN the document WHEN reading its security scheme THEN it is HTTP bearer, for the operator token', () => {
            expect(spec.components.securitySchemes[OPERATOR_SECURITY_SCHEME]).toMatchObject({ type: 'http', scheme: 'bearer' })
        })

        it('GIVEN every operator and setup operation WHEN reading it THEN it requires the operator token, and answers 401 without it', async () => {
            const secured = operations().filter(({ path }) => path.startsWith('/operator/') || path.startsWith('/setup/api/'))
            expect(secured.length).toBeGreaterThan(30)
            for (const { path, method, operation } of secured) {
                expect(operation.security, `${method} ${path}`).toEqual([{ [OPERATOR_SECURITY_SCHEME]: [] }])
                expect(Object.keys(operation.responses), `${method} ${path}`).toContain('401')
                const response = await app.inject({ method: method as 'GET', url: concrete(path) })
                expect(response.statusCode, `${method} ${path}`).toBe(401)
            }
        })

        it('GIVEN the operations that need no token WHEN listing them THEN they are only the health check and the public endpoint', () => {
            const open = operations()
                .filter(({ operation }) => operation.security === undefined)
                .map(({ method, path }) => `${method} ${path}`)
                .sort()

            expect(open).toEqual(['GET /evidence/{hash}', 'GET /evidence/{hash}/pdf', 'GET /health'])
        })
    })

    describe('uploads and binary responses', () => {
        it('GIVEN the upload WHEN reading it THEN the PDF is the raw request body, not multipart', () => {
            const operation = spec.paths['/operator/evidence']?.post as Operation

            expect(Object.keys(operation.requestBody?.content ?? {})).toEqual(['application/pdf'])
            expect(operation.requestBody?.content['application/pdf']?.schema).toMatchObject({ type: 'string', format: 'binary' })
            expect(Object.keys(operation.responses).sort()).toEqual(['200', '201', '400', '401', '409', '413', '415', '422', '500', '503'])
        })

        it.each([
            ['/operator/evidence/{hash}/pdf', 'get'],
            ['/operator/settings/stamp/preview', 'get'],
            ['/evidence/{hash}/pdf', 'get'],
        ])('GIVEN %s WHEN reading it THEN it answers a binary PDF', (path, method) => {
            const operation = spec.paths[path]?.[method] as Operation

            expect(operation.responses['200']?.content).toEqual({ 'application/pdf': { schema: { type: 'string', format: 'binary' } } })
        })

        it('GIVEN file verification WHEN reading it THEN it takes any file as raw bytes', () => {
            const operation = spec.paths['/operator/verify']?.post as Operation

            expect(Object.keys(operation.requestBody?.content ?? {}).sort()).toEqual(['application/octet-stream', 'application/pdf'])
        })

        it('GIVEN the logo upload WHEN reading it THEN it takes PNG or JPEG as raw bytes', () => {
            const operation = spec.paths['/operator/settings/stamp/logo']?.put as Operation

            expect(Object.keys(operation.requestBody?.content ?? {}).sort()).toEqual(['image/jpeg', 'image/png'])
        })
    })

    describe('no sensitive information', () => {
        it('GIVEN the document and the UI configuration WHEN reading them THEN they carry no token, key, RPC URL or internal setting', async () => {
            const initializer = (await app.inject({ method: 'GET', url: '/docs/static/swagger-initializer.js' })).body
            const everything = JSON.stringify(spec) + initializer

            expect(everything).not.toContain(TOKEN)
            expect(everything).not.toContain(RPC_SECRET)
            expect(everything).not.toContain('secret-access-key')
            expect(everything).not.toMatch(/-----BEGIN|"ciphertext"|"privateKey"|mnemonic/i)
            expect(everything).not.toMatch(/\b(DATA_DIR|KEYSTORE_PATH|KEYSTORE_PASSWORD_FILE|OPERATOR_TOKEN)\b/)
        })
    })

    describe('contract: real responses match the documented schemas', () => {
        let dereferenced: OpenApi
        const ajv = new Ajv2020({ strict: false, allErrors: true })
        addFormats(ajv)

        beforeEach(async () => {
            dereferenced = (await SwaggerParser.dereference(structuredClone(spec) as never)) as unknown as OpenApi
        })

        function expectDocumented(path: string, method: string, response: LightMyRequestResponse) {
            const documentedResponse = dereferenced.paths[path]?.[method]?.responses[String(response.statusCode)]
            expect(documentedResponse, `${method} ${path} ${response.statusCode} is documented`).toBeDefined()
            const type = String(response.headers['content-type'] ?? '').split(';')[0] as string
            const media = documentedResponse?.content?.[type]
            expect(media, `${method} ${path} ${response.statusCode} documents ${type}`).toBeDefined()
            if (type !== 'application/json') return
            const validate = ajv.compile(media?.schema as object)
            const valid = validate(response.json())
            expect(valid, `${method} ${path} ${response.statusCode}: ${ajv.errorsText(validate.errors)}`).toBe(true)
        }

        const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, options: { query?: string; payload?: unknown; contentType?: string; auth?: boolean; server?: FastifyInstance } = {}) => {
            const response = await (options.server ?? app).inject({
                method,
                url: `${concrete(path)}${options.query ?? ''}`,
                headers: { ...(options.auth === false ? {} : AUTH), ...(options.contentType === undefined ? {} : { 'content-type': options.contentType }) },
                ...(options.payload === undefined ? {} : { payload: options.payload as string }),
            })
            expectDocumented(path, method.toLowerCase(), response)
            return response
        }

        it('GIVEN the evidence generation workflow WHEN run end to end THEN every response is the documented one', async () => {
            expect((await call('POST', '/operator/evidence/inspect', { payload: PDF, contentType: 'application/pdf' })).statusCode).toBe(200)
            expect((await call('POST', '/operator/evidence', { query: '?fileName=contract.pdf', payload: PDF, contentType: 'application/pdf' })).statusCode).toBe(201)
            expect((await call('POST', '/operator/evidence', { query: '?fileName=contract.pdf', payload: PDF, contentType: 'application/pdf' })).statusCode).toBe(200)
            expect((await call('POST', '/operator/evidence', { payload: Buffer.from('not a pdf'), contentType: 'application/pdf' })).statusCode).toBe(415)
            expect((await call('POST', '/operator/evidence', { query: '?stampMode=sideways', payload: PDF, contentType: 'application/pdf' })).statusCode).toBe(400)
            expect((await call('GET', '/operator/evidence', { query: '?limit=10' })).statusCode).toBe(200)
            expect((await call('GET', '/operator/evidence', { query: '?limit=0' })).statusCode).toBe(400)
            expect((await call('GET', '/operator/evidence/{hash}')).statusCode).toBe(200)
            expect((await call('GET', '/operator/evidence/{hash}/pdf')).statusCode).toBe(200)
            expect((await call('POST', '/operator/evidence/{hash}/retry')).statusCode).toBe(409)
            expect((await call('GET', '/operator/config')).statusCode).toBe(200)
            expect((await call('GET', '/operator/connection')).statusCode).toBe(200)
            expect((await call('GET', '/operator/publication-reach')).statusCode).toBe(200)
        })

        it('GIVEN publication and the public endpoint WHEN used THEN every response is the documented one', async () => {
            await call('POST', '/operator/evidence', { payload: PDF, contentType: 'application/pdf' })

            expect((await call('PUT', '/operator/evidence/{hash}/publication', { payload: { published: true }, contentType: 'application/json' })).statusCode).toBe(200)
            expect((await call('PUT', '/operator/evidence/{hash}/publication', { payload: { published: 'yes' }, contentType: 'application/json' })).statusCode).toBe(400)
            expect((await call('GET', '/operator/publications')).statusCode).toBe(200)
            expect((await call('GET', '/evidence/{hash}', { auth: false, server: publicApp })).statusCode).toBe(200)
            expect((await call('GET', '/evidence/{hash}/pdf', { auth: false, server: publicApp })).statusCode).toBe(200)
        })

        it('GIVEN the verification workflow WHEN used THEN every response is the documented one', async () => {
            await call('POST', '/operator/evidence', { payload: PDF, contentType: 'application/pdf' })
            registry.add(ORIGINAL_HASH, { didBytes32: `0x${'12'.repeat(32)}`, did: FAKE_ISSUER_DID })

            expect((await call('GET', '/operator/verify/{hash}')).statusCode).toBe(200)
            expect((await call('POST', '/operator/verify', { payload: PDF, contentType: 'application/octet-stream' })).statusCode).toBe(200)
            expect((await call('GET', '/operator/verify/{hash}', { query: '?pageLength=500' })).statusCode).toBe(400)
            registry.failure = new Error(`node down at ${RPC_SECRET}`)
            const unreachable = await call('GET', '/operator/verify/{hash}')
            expect(unreachable.statusCode).toBe(503)
            expect(unreachable.body).not.toContain('secret-access-key')
        })

        it('GIVEN malformed or unknown hashes WHEN asked THEN the error responses are the documented ones', async () => {
            expect((await call('GET', '/operator/evidence/{hash}')).statusCode).toBe(404)
            expect((await call('GET', '/evidence/{hash}', { auth: false, server: publicApp })).statusCode).toBe(404)
            const malformed = await app.inject({ method: 'GET', url: '/operator/evidence/0x123', headers: AUTH })
            expectDocumented('/operator/evidence/{hash}', 'get', malformed)
            expect(malformed.statusCode).toBe(400)
        })

        it('GIVEN the settings and the setup assistant WHEN read THEN their responses are the documented ones', async () => {
            expect((await call('GET', '/operator/settings/stamp')).statusCode).toBe(200)
            expect((await call('PUT', '/operator/settings/stamp', { payload: { position: 'bottom-right' }, contentType: 'application/json' })).statusCode).toBe(200)
            expect((await call('GET', '/operator/settings/stamp/logo')).statusCode).toBe(404)
            expect((await call('GET', '/operator/settings/stamp/preview')).statusCode).toBe(200)
            expect((await call('GET', '/operator/settings/public-endpoint')).statusCode).toBe(200)
            expect((await call('GET', '/setup/api/status')).statusCode).toBe(200)
            expect((await call('GET', '/setup/api/service-document')).statusCode).toBe(200)
            expect((await call('GET', '/health', { auth: false })).statusCode).toBe(200)
        })
    })
})
