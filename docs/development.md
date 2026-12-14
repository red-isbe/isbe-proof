# Development settings

For ISBE Proof's developers, not for entities installing it: the client documentation never mentions these settings. A client on ISBE PRE or PRO only gives the RPC URL; ISBE Proof recognises the network by its chain id and takes everything else from the release (`src/infrastructure/config/isbe-networks.ts`).

To run ISBE Proof against any other network (a local node, the ISBE development network), set these in `.env` and start it with the development override, which is the only one that passes them to the container:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build
```


| Setting | What it does |
|---|---|
| `EVIDENCE_CONTRACT_ADDRESS` | Evidence registry (EvidenceRegistry proxy). Required on a network that is not ISBE PRE or PRO: without it the setup assistant refuses the RPC URL. It also wins over the network's registry on PRE and PRO |
| `PROOF_VERIFIER_URL` | Verifier the stamp's QR points to (`<verifier>/<hash>`), `http` or `https`, never with credentials. Without it: the network's on PRE and PRO, production's (`https://proof.redisbe.com/`) on any other. On the ISBE development network set `PROOF_VERIFIER_URL=https://proof.dev.redisbe.com/` (example below): DEV serves the same chain id as PRE (11073), so without it the QR leads to PRE's verifier. `docker-compose.yml` passes it in every mode, and so it passes `VERIFICATION_BASE_URL`, the name ISBE Stamp used: still read, with a deprecation warning at startup, and ISBE Proof refuses to start if both are set to different addresses. On PRO only a public `https` verifier is accepted |
| `DID_NETWORK` | Network of the entity's DID: `uc`, `uc-pre` or `uc-dev`. Without it: the network's on PRE and PRO. On the ISBE development network, where entity DID documents can lack `id`, set `DID_NETWORK=uc-dev` |
| `CHAIN_ID` | Expected chain id, as for clients |

An RPC on the same machine as Docker is `http://host.docker.internal:<port>` from the container (the override maps it on Linux too). The override also has the `sign-key-proof` service (pending key binding proof, see CONTRIBUTING).

A local node may serve PRE's chain id, 11073: without these variables ISBE Proof takes it for PRE. Notes on a specific local network (addresses, test accounts) belong in `local-notes/`, which git ignores, never in the repository.

## ISBE development network (DEV)

DEV serves chain id 11073, the same as PRE, so ISBE Proof cannot tell them apart by the chain: everything that differs from PRE comes from `.env`. Copy this into `.env`, replace the two values in angle brackets (from `local-notes/` or whoever runs DEV), and start with the development override:

```dotenv
# ISBE development network (DEV): chain id 11073, like PRE.
RPC_URL=<DEV access URL>
EVIDENCE_CONTRACT_ADDRESS=<EvidenceRegistry proxy on DEV>
DID_NETWORK=uc-dev
PROOF_VERIFIER_URL=https://proof.dev.redisbe.com/
```

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build
```

Without `PROOF_VERIFIER_URL` the QR codes of DEV would lead to PRE's verifier (`https://proof.pre.redisbe.com/`), and they cannot be corrected once printed. A DEV `.env` from ISBE Stamp with `VERIFICATION_BASE_URL` keeps working the same way; rename it when convenient. `test/integration/compose-config.spec.ts` renders this example with both Compose files and checks what reaches the container and which verifier the QR gets.

## Changing a network's values

The registry address, the verification portal (`src/infrastructure/config/verifier-url.ts`) and the DID network of PRE and PRO live in `src/infrastructure/config/isbe-networks.ts`. A change there (for example a new registry proxy) needs a new release: installations keep their saved access, and the network's registry wins over it on their next check.
