import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig, verifierUrlOverride } from '../../src/infrastructure/config/env.js'
import { verificationBaseUrl } from '../../src/infrastructure/config/isbe-networks.js'
import { ISBE_VERIFIER_URL } from '../../src/infrastructure/config/verifier-url.js'

/**
 * What Docker Compose actually hands to the container, rendered with `docker compose config`
 * from the repository's own Compose files: the configuration examples and an ISBE Stamp
 * installation's environment files must reach ISBE Proof as they reached ISBE Stamp.
 * Needs the Docker CLI with Compose v2 (no daemon, nothing is started); skipped without it.
 */
const REPOSITORY = resolve(import.meta.dirname, '../..')
const SERVICE = 'isbe-proof'
const DEV_CHAIN_ID = 11073
const TOKEN = 'a'.repeat(64)

const COMPOSE_AVAILABLE = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0

interface Rendered {
    name: string
    services: Record<string, { container_name?: string; environment?: Record<string, string>; ports?: Array<{ published: string; host_ip?: string }> }>
    volumes: Record<string, { name: string }>
}

let work: string
let counter = 0

/** Renders the Compose files with only this environment file: no shell variable, no .env of the checkout. */
function render(files: string[], envFile: string, project?: string): Rendered {
    const path = join(work, `env-${counter++}`)
    writeFileSync(path, envFile)
    const args = ['compose', '--project-directory', REPOSITORY, ...files.flatMap((file) => ['-f', join(REPOSITORY, file)]), '--env-file', path]
    if (project !== undefined) args.push('-p', project)
    const result = spawnSync('docker', [...args, 'config', '--format', 'json'], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? work },
    })
    if (result.status !== 0) throw new Error(`docker compose config failed: ${result.stderr}`)
    return JSON.parse(result.stdout) as Rendered
}

function environmentOf(rendered: Rendered): Record<string, string> {
    return rendered.services[SERVICE]?.environment ?? {}
}

/**
 * The container's environment as ISBE Proof reads it (Compose passes unset ones as empty). The
 * token file exists only inside the container: the token is given as a value instead.
 */
function configFrom(rendered: Rendered) {
    const { OPERATOR_TOKEN_FILE: _file, ...environment } = environmentOf(rendered)
    return loadConfig({ ...environment, OPERATOR_TOKEN: TOKEN })
}

const BASE = ['docker-compose.yml']
const DEV = ['docker-compose.yml', 'docker-compose.dev.yml']
const PROD = ['docker-compose.yml', 'docker-compose.prod.yml']
const IMAGE = ['docker-compose.yml', 'docker-compose.image.yml']

/** deploy/pre.env.example and deploy/pro.env.example as ISBE Stamp 0.1.0 shipped them. */
const STAMP_PRE_ENV = 'COMPOSE_PROJECT_NAME=isbe-stamp-pre\nOPERATOR_HTTP_PORT=8180\nPUBLIC_HTTP_PORT=8181\nSECRETS_DIR=./local-secrets-pre\nCHAIN_ID=11073\n'
const STAMP_PRO_ENV = 'COMPOSE_PROJECT_NAME=isbe-stamp-pro\nOPERATOR_HTTP_PORT=8080\nPUBLIC_HTTP_PORT=8081\nSECRETS_DIR=./local-secrets-pro\nCHAIN_ID=33073\n'

/** The DEV example of docs/development.md, with its two placeholders filled in. */
function devExample(): string {
    const doc = readFileSync(join(REPOSITORY, 'docs/development.md'), 'utf8')
    const section = doc.slice(doc.indexOf('## ISBE development network (DEV)'))
    const block = /```dotenv\n([\s\S]*?)```/.exec(section)?.[1]
    if (block === undefined) throw new Error('docs/development.md has no DEV example')
    return block.replace('<DEV access URL>', 'https://rpc.dev.example/access-key').replace('<EvidenceRegistry proxy on DEV>', `0x${'1'.repeat(40)}`)
}

describe.skipIf(!COMPOSE_AVAILABLE)('Docker Compose configuration, as rendered', () => {
    beforeAll(() => {
        work = mkdtempSync(join(tmpdir(), 'compose-config-'))
    })
    afterAll(() => rmSync(work, { recursive: true, force: true }))

    describe('R1: the verifier variables reach ISBE Proof in every mode', () => {
        const OLD = 'https://proof.dev.redisbe.com'
        const NEW = 'https://proof.dev.redisbe.com/'

        describe.each([
            ['base', BASE],
            ['development override', DEV],
            ['production hardening', PROD],
        ])('with the %s', (_mode, files) => {
            it('GIVEN only the ISBE Stamp name VERIFICATION_BASE_URL WHEN rendering THEN it reaches the container and is honoured', () => {
                const rendered = render(files, `VERIFICATION_BASE_URL=${OLD}\n`)

                expect(environmentOf(rendered)).toMatchObject({ VERIFICATION_BASE_URL: OLD, PROOF_VERIFIER_URL: '' })
                expect(verifierUrlOverride(configFrom(rendered))).toBe(NEW)
            })

            it('GIVEN only PROOF_VERIFIER_URL WHEN rendering THEN it reaches the container and is honoured', () => {
                const rendered = render(files, `PROOF_VERIFIER_URL=${NEW}\n`)

                expect(environmentOf(rendered)).toMatchObject({ PROOF_VERIFIER_URL: NEW, VERIFICATION_BASE_URL: '' })
                expect(verifierUrlOverride(configFrom(rendered))).toBe(NEW)
            })

            it('GIVEN both names with the same verifier WHEN rendering THEN both reach the container and it starts', () => {
                const rendered = render(files, `PROOF_VERIFIER_URL=${NEW}\nVERIFICATION_BASE_URL=${OLD}\n`)

                expect(environmentOf(rendered)).toMatchObject({ PROOF_VERIFIER_URL: NEW, VERIFICATION_BASE_URL: OLD })
                expect(verifierUrlOverride(configFrom(rendered))).toBe(NEW)
            })

            it('GIVEN both names with different verifiers WHEN rendering THEN both reach the container and it refuses to start', () => {
                const rendered = render(files, `PROOF_VERIFIER_URL=${NEW}\nVERIFICATION_BASE_URL=${ISBE_VERIFIER_URL.PRE}\n`)

                expect(environmentOf(rendered)).toMatchObject({ PROOF_VERIFIER_URL: NEW, VERIFICATION_BASE_URL: ISBE_VERIFIER_URL.PRE })
                expect(() => configFrom(rendered)).toThrow(/VERIFICATION_BASE_URL: differs from PROOF_VERIFIER_URL/)
            })

            it('GIVEN neither name WHEN rendering THEN both reach the container empty and the verifier comes with the network', () => {
                const rendered = render(files, '')

                expect(environmentOf(rendered)).toMatchObject({ PROOF_VERIFIER_URL: '', VERIFICATION_BASE_URL: '' })
                expect(verifierUrlOverride(configFrom(rendered))).toBeUndefined()
            })
        })

        it('GIVEN the published image WHEN rendering THEN the verifier variables reach it too', () => {
            const rendered = render(IMAGE, `PROOF_IMAGE=ghcr.io/red-isbe/isbe-proof:0.1.0\nVERIFICATION_BASE_URL=${OLD}\n`)

            expect(environmentOf(rendered)).toMatchObject({ VERIFICATION_BASE_URL: OLD })
        })

        it('GIVEN the DEV example of docs/development.md WHEN rendering it with the development override THEN the QR leads to the DEV verifier, not PRE', () => {
            const rendered = render(DEV, devExample())
            const config = configFrom(rendered)

            expect(environmentOf(rendered)).toMatchObject({ PROOF_VERIFIER_URL: ISBE_VERIFIER_URL.DEV, DID_NETWORK: 'uc-dev', EVIDENCE_CONTRACT_ADDRESS: `0x${'1'.repeat(40)}` })
            expect(verificationBaseUrl(verifierUrlOverride(config), DEV_CHAIN_ID)).toBe(ISBE_VERIFIER_URL.DEV)
            expect(config.DID_NETWORK).toBe('uc-dev')
        })

        it('GIVEN an ISBE Stamp DEV .env (VERIFICATION_BASE_URL) WHEN rendering it with the development override THEN the QR still leads to the DEV verifier', () => {
            const rendered = render(DEV, devExample().replace('PROOF_VERIFIER_URL=', 'VERIFICATION_BASE_URL='))

            expect(verificationBaseUrl(verifierUrlOverride(configFrom(rendered)), DEV_CHAIN_ID)).toBe(ISBE_VERIFIER_URL.DEV)
        })
    })

    describe('R2: container names come from the Compose project, as in ISBE Stamp', () => {
        it.each([
            ['base', BASE],
            ['development override', DEV],
            ['production hardening', PROD],
        ])('GIVEN the %s WHEN rendering THEN no service has a fixed container name', (_mode, files) => {
            const rendered = render(files, '')

            for (const [service, definition] of Object.entries(rendered.services)) expect(definition.container_name, service).toBeUndefined()
        })

        it('GIVEN no project name WHEN rendering THEN the project is isbe-proof and its volume isbe-proof_evidence-data', () => {
            const rendered = render(BASE, '')

            expect(rendered.name).toBe('isbe-proof')
            expect(rendered.volumes['evidence-data']?.name).toBe('isbe-proof_evidence-data')
        })

        it('GIVEN the PRE and PRO environment files of ISBE Stamp WHEN rendering both THEN each keeps its own project, volume and ports, with no shared container name', () => {
            const pre = render(BASE, STAMP_PRE_ENV, 'isbe-stamp-pre')
            const pro = render(PROD, STAMP_PRO_ENV, 'isbe-stamp-pro')

            expect([pre.name, pro.name]).toEqual(['isbe-stamp-pre', 'isbe-stamp-pro'])
            expect([pre.volumes['evidence-data']?.name, pro.volumes['evidence-data']?.name]).toEqual(['isbe-stamp-pre_evidence-data', 'isbe-stamp-pro_evidence-data'])
            expect(pre.services[SERVICE]?.container_name).toBeUndefined()
            expect(pro.services[SERVICE]?.container_name).toBeUndefined()
            const ports = (rendered: Rendered) => (rendered.services[SERVICE]?.ports ?? []).map((port) => port.published).sort()
            expect(ports(pre)).toEqual(['8180', '8181'])
            expect(ports(pro)).toEqual(['8080', '8081'])
        })

        it('GIVEN the PRE and PRO examples of this release WHEN rendering both THEN each is its own project with its own volume', () => {
            const read = (file: string) => readFileSync(join(REPOSITORY, file), 'utf8')
            const pre = render(BASE, read('deploy/pre.env.example'), 'isbe-proof-pre')
            const pro = render(PROD, read('deploy/pro.env.example'), 'isbe-proof-pro')

            expect([pre.volumes['evidence-data']?.name, pro.volumes['evidence-data']?.name]).toEqual(['isbe-proof-pre_evidence-data', 'isbe-proof-pro_evidence-data'])
            expect(environmentOf(pre).CHAIN_ID).toBe('11073')
            expect(environmentOf(pro).CHAIN_ID).toBe('33073')
            expect(pre.services[SERVICE]?.container_name).toBeUndefined()
            expect(pro.services[SERVICE]?.container_name).toBeUndefined()
        })
    })
})
