# ISBE Proof

Register proof that your documents existed, on the ISBE network, without your documents ever leaving your organisation.

ISBE Proof is a self-hosted service. For each PDF you give it, it:

1. calculates the document's fingerprint (a SHA-256 hash);
2. registers that fingerprint on the ISBE network, in the name of your entity;
3. returns a copy of the PDF with a visual stamp and a QR code, so anyone can check when it was registered and that it has not changed since.

> **Only fingerprints reach the network. Your documents stay with you.**

This is a technical **evidence registration** (proof of existence): the date is that of the network block that includes the registration. It is not a qualified electronic timestamp, nor a qualified trust service, under eIDAS.

**Contents:** [How it works](#how-it-works) · [Architecture](#architecture) · [Prerequisites](#prerequisites) · [Quick start](#quick-start) · [Installation](#installation) · [Configuration](#configuration) · [Service DID](#service-did-requirements) · [Authentication](#authentication) · [API](#api) · [Swagger UI and OpenAPI](#swagger-ui-and-openapi) · [Verification](#verification) · [Troubleshooting](#troubleshooting) · [Security](#security-considerations) · [License](#license)

## How it works

```
 your systems / operator ──PDF──▶ ISBE Proof ──hash──▶ ISBE network (evidence registry)
                                     │
                                     └──▶ stamped PDF ── QR ──▶ verification portal ──▶ ISBE Proof public endpoint
```

1. **Check.** ISBE Proof computes the exact SHA-256 of the PDF and checks whether your entity, or any other, already registered it, whether it is signed or certified, and whether it already carries an ISBE stamp.
2. **Register.** It sends a transaction to the ISBE evidence registry, signed with its own key as a **Service DID** of your entity. The evidence is attributed to your entity's DID.
3. **Stamp.** Once the registration is included in a block, it adds a stamp to the last page, in an incremental update that keeps the original bytes (and any signatures) intact, and registers the stamped copy too.
4. **Verify.** Anyone scans the QR code, which opens the ISBE verification portal at `<portal>/<hash>`. The portal reads the registry and your instance's public endpoint, which gives only the registration facts.

What happens to signed or certified PDFs:

| Your PDF | What ISBE Proof does |
|---|---|
| Not signed | Registers it and stamps it |
| Signed, not certified or locked | Registers it and stamps it. Signatures stay valid, although some readers note that something was added after signing |
| Certified so that it cannot be changed at all (DocMDP 1) | Registers it only; it is not stamped |
| Certified allowing form filling and signing only (DocMDP 2) | Registers it only: an annotation would break the certification |
| Certified allowing annotations (DocMDP 3) | Registers it and stamps it as an annotation |
| Signed and locked against changes («lock document after signing» in Acrobat) | Registers it only; it is not stamped |
| Signed and locked allowing form filling and signing only | Registers it only: an annotation would break the lock |
| Signed and locked allowing annotations | Registers it and stamps it as an annotation |
| Already carrying an ISBE stamp | Asks first: register it as it is, or add another stamp |
| Your entity's own stamped copy, already registered | Reuses its record; it is not stamped again |

## Architecture

ISBE Proof is a single Node.js 24 process (TypeScript, Fastify) in one container, with two HTTP listeners:

| Port | Serves | Exposure |
|---|---|---|
| `8080` | Operator page, setup assistant, settings, operator API, setup API, API documentation | **Private**: Compose binds it to `127.0.0.1`. Never publish it on the internet |
| `8081` | Public evidence endpoint (`/evidence/{hash}`) and `/health` | Public, behind your HTTPS proxy, and declared in the Service DID document |

- **Local record:** SQLite (`node:sqlite`) in the `/data` volume, with the original and stamped PDFs, the setup state and the settings.
- **Secrets:** the ISBE Proof key (encrypted keystore), its password and the operator access token, as files in `local-secrets/`, created on the first start and never replaced.
- **Ledger:** any ISBE JSON-RPC access URL. ISBE Proof recognises ISBE PRE (chain id `11073`) and PRO (`33073`) and takes the registry address, the verification portal and the DID network from the release.
- **Code layout:** `src/domain` (rules), `src/application` (use cases), `src/infrastructure` (ledger, PDF, storage, configuration), `src/interfaces/http` (servers and API documentation). Details in [CONTRIBUTING.md](CONTRIBUTING.md).

## Prerequisites

- A server with **Docker** (Docker Engine with the Compose plugin, or Docker Desktop), `linux/amd64` or `linux/arm64`.
- A **network access URL** (JSON-RPC) created in the ISBE portal, for ISBE PRE or PRO.
- Your **entity's DID** (`did:isbe:…`) and the person who manages it, with the ISBE identity tool [did-gen](https://github.com/alastria/isbe-identity-did-gen), to authorise ISBE Proof by signing one operation with the entity's own key ([what they do](docs/authorise-proof.md)).
- For production, an **HTTPS reverse proxy** for the public endpoint.

## Quick start

```bash
git clone https://github.com/red-isbe/isbe-proof.git
```

```bash
cd isbe-proof
```

```bash
docker compose up -d
```

Then open **http://localhost:8080/setup** on the server. It asks for your access token: the content of `local-secrets/operator.token`. The setup assistant takes you through the rest. Step by step in the **[installation guide](docs/installation.md)**, about 15 minutes.

Entities usually install from the release archive instead of a clone: download `isbe-proof-<version>.zip` from the [releases page](https://github.com/red-isbe/isbe-proof/releases), unzip it and run the same `docker compose up -d` in that folder.

## Installation

### Docker Compose (recommended)

`docker compose up -d` in the repository or the release folder builds the image locally and starts ISBE Proof. To run the published image instead of building one, set in `.env`:

```
PROOF_IMAGE=ghcr.io/red-isbe/isbe-proof:0.1.0
```

and start it with the image overlay (add `docker-compose.prod.yml` before it in production, see [Go live](docs/advanced-installation.md#go-live)):

```bash
docker compose -f docker-compose.yml -f docker-compose.image.yml up -d
```

To run PRE and PRO on the same host, see **[PRE and PRO side by side](docs/pre-pro.md)**. Upgrading from ISBE Stamp: **[migration guide](docs/migrating-from-isbe-stamp.md)**.

### Docker

The published image also runs on its own. It needs a folder for its secrets, writable by the image's user (uid `1000`), and a volume for its data:

```bash
docker pull ghcr.io/red-isbe/isbe-proof:0.1.0
```

```bash
mkdir -p local-secrets && chmod 700 local-secrets
```

On Linux, also give that folder to the image's user: `sudo chown 1000:1000 local-secrets`.

```bash
docker run -d --name isbe-proof --restart unless-stopped \
  -p 127.0.0.1:8080:8080 -p 8081:8081 \
  -e OPERATOR_TOKEN_FILE=/secrets/operator.token \
  -v isbe-proof-data:/data -v "$PWD/local-secrets:/secrets" \
  ghcr.io/red-isbe/isbe-proof:0.1.0
```

Settings are passed with `-e` (see [Configuration](#configuration)). Compose is preferred: it also prepares the secrets folder and offers the production overlay.

### Supported architectures

Each release publishes one multi-arch image, `ghcr.io/red-isbe/isbe-proof`, for **`linux/amd64`** and **`linux/arm64`**, tagged only with its exact version (`0.1.0`), never moved by a later release, and with an SBOM and build provenance attached. There is no `latest` tag: pin it by version or by digest (both are in the release notes):

```bash
docker buildx imagetools inspect ghcr.io/red-isbe/isbe-proof:0.1.0
```

The image is based on `node:24-alpine` pinned by digest, runs as the unprivileged `node` user, ships no package manager and has a healthcheck on `/health`.

## Configuration

A normal installation needs no configuration file: the setup assistant asks for the access URL and the authorisation, and the settings page (`/settings`) for the stamp position, the logo and the public address. A value set in `.env` (copy it from [`.env.example`](.env.example)) is fixed, and the pages cannot change it.

| Variable | Description |
|---|---|
| `RPC_URL` | ISBE network access URL. Usually entered in the setup assistant |
| `CHAIN_ID` | `11073` (PRE) or `33073` (PRO): ISBE Proof refuses any other network |
| `SERVICE_DID` | Service DID ISBE Proof signs as. Usually found by its key and remembered |
| `REGISTRATION_MODE` | `service-did` (default) or `role` |
| `STAMP_POSITION` | `bottom-left` (default), `bottom-center`, `bottom-right`, `top-left`, `top-center`, `top-right` |
| `STAMP_LOGO_FILE` | Your logo in the stamp: `/branding/<file>` (PNG or JPEG, up to 512 KB) |
| `PUBLIC_BASE_URL` | HTTPS address of the public endpoint (your proxy in front of port `8081`) |
| `PROOF_VERIFIER_URL` | Verifier the QR leads to. Not needed on ISBE PRE or PRO ([verification URLs](#verification-urls)). `VERIFICATION_BASE_URL`, its ISBE Stamp name, still works (deprecated) |
| `API_DOCS_ENABLED` | `false` removes `/docs` and `/openapi.json`. Default `true` |
| `EXPLORER_TX_URL` | Block explorer link for transactions, with `{tx}` |
| `LOG_LEVEL` | `info` (default), `debug`, `warn`, `error`… |
| `OPERATOR_HTTP_PORT`, `PUBLIC_HTTP_PORT` | Host ports (`8080`, `8081`) |
| `SECRETS_DIR` | Folder of the key and the token (`./local-secrets`) |
| `PROOF_IMAGE` | Published image, with `docker-compose.image.yml` |

Every setting, with its details: [advanced guide](docs/advanced-installation.md#configuration-in-env).

## Service DID requirements

ISBE Proof never signs as your entity and never holds your entity's key. It signs as a **Service DID** of your entity (`did:isbe:svc:…`), whose key it creates itself:

- The Service DID is **registered by a controller of your entity's DID**. The setup assistant prepares the transaction, the controller signs it with `did-gen sign-tx` on their own computer, and ISBE Proof sends it ([authorise ISBE Proof](docs/authorise-proof.md)).
- It must be **active** (neither expired nor deactivated). It can be given a validity and extended later.
- ISBE Proof's account needs a **small balance** for network fees (ISBE portal faucet, or a transfer the assistant prepares).
- To be found by verifiers, the Service DID document declares a service of type `ISBEEvidenceRegistry` with your public HTTPS address (`/settings` › *Public address*).
- An entity may have **several Service DIDs**, one per ISBE Proof instance (for example PRE and PRO).

Without a Service DID, `REGISTRATION_MODE=role` registers evidence in ISBE Proof's own account, once the ISBE team grants it the registry's role.

## Authentication

| Surface | Authentication |
|---|---|
| Operator page, `/operator/*`, `/setup/api/*` (port `8080`) | `Authorization: Bearer <access token>`. The token is in `local-secrets/operator.token`, created on the first start |
| `/evidence/{hash}`, `/evidence/{hash}/pdf`, `/health` (port `8081`) | None: public, read-only, and only what you published |
| `/docs`, `/openapi.json` (port `8080`) | None to read the documentation; calls made from it need the token |

Requests to the operator API without a valid token answer `401`. Keep the token in a password manager; to replace it, see [Lost access token](docs/advanced-installation.md#lost-access-token).

## API

Your systems can do everything the operator page does, through the same API.

Register a PDF:

```bash
curl -X POST "http://localhost:8080/operator/evidence?fileName=contract.pdf" \
  -H "Authorization: Bearer $(cat local-secrets/operator.token)" \
  -H "Content-Type: application/pdf" --data-binary @contract.pdf
```

`201` if it is new, `200` if your entity had already registered it, `409 prior-stamp-detected` if it already carries an ISBE stamp (send it again with `stampMode=keep-existing` or `add-another`), `503 setup-incomplete` until the setup is complete.

Read its record and download the stamped copy:

```bash
curl -H "Authorization: Bearer $(cat local-secrets/operator.token)" \
  "http://localhost:8080/operator/evidence/0x<sha256>"
```

```bash
curl -H "Authorization: Bearer $(cat local-secrets/operator.token)" \
  -o stamped.pdf "http://localhost:8080/operator/evidence/0x<sha256>/pdf"
```

Check a document on the public endpoint, as a verifier does:

```bash
curl "http://localhost:8081/evidence/0x<sha256>"
```

| Method and path | Description |
|---|---|
| `POST /operator/evidence?fileName=…&stampMode=…` | Registers a PDF (raw body, `application/pdf`) |
| `POST /operator/evidence/inspect` | Checks a PDF without registering it: hash, records, signatures, previous stamps |
| `GET /operator/verify/{hash}` · `POST /operator/verify` | Every entity's record of a hash, or of the posted bytes, paged |
| `GET /operator/evidence?limit=&offset=` | Your documents, newest first |
| `GET /operator/evidence/{hash}` | A document's full record (by original or stamped hash) |
| `GET /operator/evidence/{hash}/pdf` | The original or the stamped PDF |
| `POST /operator/evidence/{hash}/retry` | Retries a failed registration |
| `PUT /operator/evidence/{hash}/publication` | `{ "published": true \| false }`: publishes or withdraws that file on the public endpoint |
| `GET /operator/publications` | The files you published |
| `/operator/settings/…` | Stamp position and logo, preview, public address |
| `/setup/api/…` | The setup assistant's API ([setup API](docs/advanced-installation.md#the-setup-api)) |
| `GET /evidence/{hash}` | Public (`8081`): the registration facts, and `documentUrl` only if you published that file |
| `GET /evidence/{hash}/pdf` | Public (`8081`): a file you published; `404` for any other |
| `GET /health` | Status, on both ports |

Errors are JSON with a stable code: `{ "error": "<code>", "message": "…" }`.

## Swagger UI and OpenAPI

Every instance documents its whole API on the operator port. The document is generated from the routes and schemas ISBE Proof registers, and tests check that every route is documented and that real responses match it.

| | |
|---|---|
| Swagger UI | **http://localhost:8080/docs** |
| OpenAPI 3.1 document | **http://localhost:8080/openapi.json** |

```bash
curl -o openapi.json http://localhost:8080/openapi.json
```

In Swagger UI, **Authorize** takes the access token (not kept after the page is closed); *Try it out* calls this instance. Its files are served by ISBE Proof itself, never from a CDN, under the operator page's content security policy. The public port never serves the documentation, and `API_DOCS_ENABLED=false` removes it.

## Verification

### Verification URLs

The QR code of each stamp leads to `<verifier>/<0x + SHA-256 of the original>`. The verifier is ISBE's verification portal of the network ISBE Proof is connected to, and comes with the release:

| Network | Chain id | Verification portal |
|---|---|---|
| ISBE PRO | `33073` | `https://proof.redisbe.com/` |
| ISBE PRE | `11073` | `https://proof.pre.redisbe.com/` |

`PROOF_VERIFIER_URL` replaces it, for example with a self-hosted verifier. It must be an `https` address; its path, query and fragment are kept and the hash is appended to the path. **On ISBE PRO only a public `https` verifier is accepted**: a pre-production, development, local or private address is refused at startup, or ignored with an error in the logs, so production documents never carry a QR to a test environment.

### QR code behaviour

- The QR is a vector image inside the stamp, next to the registration date and the transaction. Its address is fixed when the document is stamped.
- Documents stamped earlier keep the address their QR was stamped with, and ISBE Proof still recognises their stamp.
- The stamp preview in `/settings` shows the QR of the configured verifier with a sample hash.

### Evidence verification

Anyone can verify a document without access to the private side of your instance:

1. Scan the QR, or compute the SHA-256 of the file and open `<portal>/0x<hash>`.
2. The portal reads the evidence registry on the ISBE network: who registered the hash (the entity's DID and the Service DID), in which transaction and block, and when.
3. Your public endpoint answers `GET /evidence/{hash}` with the same registration facts. It never gives the file name or any other detail, and gives a download link only for files you chose to publish.

From the operator page, **Verify evidence** checks any file or hash against every entity's records, and finds the original a stamped copy derives from.

## Troubleshooting

`http://localhost:8080/setup` shows the state of every check and what is missing. If ISBE Proof does not start, the logs say why:

```bash
docker compose logs isbe-proof
```

| Symptom | What to do |
|---|---|
| `Found …/stamp.keystore.json from ISBE Stamp` | An ISBE Stamp installation: rename the key file as the message says ([migration guide](docs/migrating-from-isbe-stamp.md)) |
| `PROOF_VERIFIER_URL … not allowed on ISBE PRO` | Remove `PROOF_VERIFIER_URL`, or use a public `https` verifier |
| Uploads answer `503 setup-incomplete` | Finish the steps shown in `/setup` |
| `RPC node unreachable` | Check the access URL from the ISBE portal |
| Documents **failed** with "insufficient funds" | Add balance in `/setup`, step 4, then **Retry registration** |
| `401` from the API | Send `Authorization: Bearer` with the content of `local-secrets/operator.token` |
| A port is already in use | Set `OPERATOR_HTTP_PORT` / `PUBLIC_HTTP_PORT` in `.env` |

Every message: [advanced guide, Troubleshooting](docs/advanced-installation.md#troubleshooting). The logs never contain your keys, your token or your access URL; include them when you contact ISBE support.

## Security considerations

- **Your documents never leave your server.** Only fingerprints are registered. A document can be downloaded from outside only if you publish it, one file at a time, and you can withdraw it at any moment. Its URL is never written on-chain.
- **Limited, revocable permission.** ISBE Proof signs as a Service DID that can only register evidence. It cannot change your DID or act as your entity in anything else, and your DID administrator can deactivate it at any time.
- **Traceable.** Each registration records your entity's DID, ISBE Proof's Service DID, the key that signed it and the block.
- **Nothing is registered before the setup is complete**, and ISBE Proof never changes identity on its own.
- **Secrets are files, not environment variables.** The key, its password and the token live in `local-secrets`, are never replaced and never appear in the logs. Back the folder up and keep it private.
- **The operator port is private.** Compose binds it to `127.0.0.1`; reach it from the server, a VPN or an SSH tunnel. Publish only port `8081`, over HTTPS ([go live](docs/advanced-installation.md#go-live)).
- **Hardened container.** Unprivileged user, no package managers, base image pinned by digest; `docker-compose.prod.yml` adds a read-only filesystem, no capabilities, no new privileges and log rotation.
- **Supply chain.** Release images carry an SBOM and build provenance; CI pins every action by commit and scans the history for secrets, and every release is scanned for known vulnerabilities.

Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the development setup, the tests and the release process.

## License

[Apache License 2.0](LICENSE). Copyright Alastria; see [NOTICE](NOTICE) for third-party content.
