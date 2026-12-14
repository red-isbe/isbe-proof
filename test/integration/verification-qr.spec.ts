import jsqrModule from 'jsqr'
import { describe, expect, it } from 'vitest'
import { RegisterEvidence } from '../../src/application/register-evidence.js'
import { NodeSha256Hasher } from '../../src/infrastructure/crypto/node-sha256-hasher.js'
import { verificationBaseUrl } from '../../src/infrastructure/config/isbe-networks.js'
import { ISBE_VERIFIER_URL } from '../../src/infrastructure/config/verifier-url.js'
import { IncrementalPdfStamper } from '../../src/infrastructure/pdf/incremental-pdf-stamper.js'
import { PdfSignatureInspector } from '../../src/infrastructure/pdf/pdf-signature-inspector.js'
import { PdfStampMarkerReader } from '../../src/infrastructure/pdf/stamp-marker-reader.js'
import { FakeLedger, FixedClock, InMemoryDocumentStore, InMemoryEvidenceRepository, SequentialIds } from '../support/fakes.js'
import { PDFINFO_AVAILABLE, buildPdf, renderGrayImage, runPdfinfo } from '../support/pdf-fixtures.js'

// jsqr is CommonJS typed as an ES default export: take the function however it is loaded.
type JsQr = typeof import('jsqr').default
const jsQR: JsQr = typeof jsqrModule === 'function' ? (jsqrModule as JsQr) : (jsqrModule as unknown as { default: JsQr }).default

const PRE_CHAIN_ID = 11073
const PRO_CHAIN_ID = 33073
// Enough resolution for poppler to draw every QR module several pixels wide.
const DPI = 300

function registrar(verifier: string): RegisterEvidence {
    const clock = new FixedClock(new Date('2026-12-14T10:00:00Z'))
    return new RegisterEvidence(
        {
            ledger: new FakeLedger(clock),
            repository: new InMemoryEvidenceRepository(),
            inspector: new PdfSignatureInspector(),
            markers: new PdfStampMarkerReader(),
            stamper: new IncrementalPdfStamper(),
            hasher: new NodeSha256Hasher(),
            clock,
            ids: new SequentialIds(),
            documents: new InMemoryDocumentStore(),
        },
        { verificationBaseUrl: () => verifier, inclusionTimeoutMs: 1_000, maxAttempts: 3, retryBaseDelayMs: 60_000, retryMaxDelayMs: 600_000 }
    )
}

/** Renders the last page as a reader would see it and decodes its QR code with an independent decoder. */
function decodeQr(pdf: Uint8Array): string {
    const image = renderGrayImage(pdf, runPdfinfo(pdf).pages, DPI)
    const rgba = new Uint8ClampedArray(image.width * image.height * 4)
    for (let index = 0; index < image.pixels.length; index++) {
        const value = image.pixels[index] as number
        rgba.set([value, value, value, 255], index * 4)
    }
    const code = jsQR(rgba, image.width, image.height)
    if (code === null) throw new Error('No QR code found on the rendered page')
    return code.data
}

async function stampWith(verifier: string) {
    const pdf = await buildPdf({ withContent: true })
    const { document, stampedPdf } = await registrar(verifier).execute({ fileName: 'contract.pdf', pdf })
    if (stampedPdf === null) throw new Error('No stamp')
    return { originalHash: document.original.hash, stampedPdf }
}

describe.skipIf(!PDFINFO_AVAILABLE)('Verification QR code, decoded from the rendered stamped PDF', () => {
    it.each([
        ['DEV (configured, shares the PRE chain id)', verificationBaseUrl(ISBE_VERIFIER_URL.DEV, PRE_CHAIN_ID), 'proof.dev.redisbe.com'],
        ['PRE (from the network)', verificationBaseUrl(undefined, PRE_CHAIN_ID), 'proof.pre.redisbe.com'],
        ['PRO (from the network)', verificationBaseUrl(undefined, PRO_CHAIN_ID), 'proof.redisbe.com'],
        ['a self-hosted verifier', verificationBaseUrl('https://verify.entity.example/isbe', PRE_CHAIN_ID), 'verify.entity.example'],
    ])('GIVEN the %s verifier WHEN a PDF is stamped THEN its QR opens the public verifier at the original hash', { timeout: 60_000 }, async (_case, verifier, host) => {
        const { originalHash, stampedPdf } = await stampWith(verifier)

        const scanned = new URL(decodeQr(stampedPdf))

        expect(scanned.protocol).toBe('https:')
        expect(scanned.hostname).toBe(host)
        expect(scanned.toString()).toBe(`${verifier}${originalHash}`)
        expect(scanned.pathname.split('/').at(-1)).toBe(originalHash)
        // The verifier application, never an API of ISBE Proof.
        expect(scanned.pathname).not.toMatch(/\/(operator|evidence|setup|api)\//)
    })

    it('GIVEN a plain http verifier of a development network WHEN a PDF is stamped THEN the QR opens it as configured', { timeout: 60_000 }, async () => {
        const { originalHash, stampedPdf } = await stampWith(verificationBaseUrl('http://verifier.dev.lan:3000', PRE_CHAIN_ID))

        expect(decodeQr(stampedPdf)).toBe(`http://verifier.dev.lan:3000/${originalHash}`)
    })

    it('GIVEN a verifier with query and fragment WHEN a PDF is stamped THEN the QR keeps them after the hash', { timeout: 60_000 }, async () => {
        const { originalHash, stampedPdf } = await stampWith(verificationBaseUrl('https://verify.entity.example/v/?lang=en#result', PRE_CHAIN_ID))

        expect(decodeQr(stampedPdf)).toBe(`https://verify.entity.example/v/${originalHash}?lang=en#result`)
    })

    it.each([
        ['DEV', ISBE_VERIFIER_URL.DEV],
        ['PRE', ISBE_VERIFIER_URL.PRE],
        ['localhost', 'http://localhost:3000/'],
    ])('GIVEN the %s verifier configured on ISBE PRO WHEN a PDF is stamped THEN its QR still opens the production verifier', { timeout: 60_000 }, async (_case, configured) => {
        const { originalHash, stampedPdf } = await stampWith(verificationBaseUrl(configured, PRO_CHAIN_ID))

        expect(decodeQr(stampedPdf)).toBe(`https://proof.redisbe.com/${originalHash}`)
    })

    it('GIVEN a PDF stamped by ISBE Stamp with the previous verifier WHEN read by ISBE Proof THEN it is still recognised, with its original hash', { timeout: 60_000 }, async () => {
        const { originalHash, stampedPdf } = await stampWith('https://verifier.pre.portal.redisbe.com')

        const { markers } = await new PdfStampMarkerReader().read(stampedPdf)

        expect(decodeQr(stampedPdf)).toBe(`https://verifier.pre.portal.redisbe.com/${originalHash}`)
        expect(markers).toHaveLength(1)
        expect(markers[0]).toMatchObject({ referencedHash: originalHash, verificationUrl: `https://verifier.pre.portal.redisbe.com/${originalHash}` })
    })
})
