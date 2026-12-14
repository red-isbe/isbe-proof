# Publishing ISBE Proof: release, packages and launch

For the organisation's administrators and the maintainers, not for entities installing ISBE Proof. Publishing goes through four levels of readiness. Each one has its own checks and is reached only when all of them pass and the levels before it are reached:

| Level | Means | Who |
|---|---|---|
| 1. Software release | The tagged commit, its zip and its image exist, were checked, and are what the release notes say | maintainer |
| 2. Public package installation | Anyone, without GitHub credentials, can download the release, pull the image and install it | organisation admin, maintainer |
| 3. Operational verifier readiness | The QR codes stamped by ISBE Proof, and those stamped by ISBE Stamp before it, open a verifier that answers | ISBE infrastructure, maintainer |
| 4. Official launch | ISBE Proof is announced to entities for PRE and PRO | product owner |

A release can be at level 1 or 2 while level 3 waits on infrastructure. Never announce it (level 4) before level 3 is reached on the network you announce. Nothing in CI changes a repository's or a package's visibility, deploys a verifier or announces a release.

## Tag policy

- **Versioned tags only.** A release publishes `ghcr.io/red-isbe/isbe-proof:<x.y.z>` and git tag `v<x.y.z>`, nothing else: there is no `latest`. Entities pin a version or, to be sure of exactly what runs, the digest in the release notes. The documentation always names a version or a digest.
- **Immutable.** A published version is never moved, rebuilt or reused: a fix is a new version. The tag ruleset lets nobody update or delete `v*` tags; GHCR package versions are never overwritten.
- If the package ever shows a `latest` tag (or any tag that is not a version), remove that tag, and only it, from *Organisation › Packages › isbe-proof › Manage versions*, once nothing depends on it. Never delete another package or another version: in particular `ghcr.io/red-isbe/isbe-stamp`, which ISBE Stamp installations still pull.

## 1. Software release (maintainer)

The version is in `package.json`; the tag must match it (see *Releasing* in [CONTRIBUTING.md](../CONTRIBUTING.md)).

- [ ] `main` is green: *Typecheck and tests* and *Gitleaks*.
- [ ] `NOTICE` (copyright holder Alastria) and `LICENSE` are in the zip and in the image.
- [ ] The *Release* workflow of the tag is green: tests, the zip and image scans (`scripts/check-release-artifacts.sh`), the vulnerability gate on both platforms (`scripts/scan-vulnerabilities.sh`), the SBOM and provenance check before and after pushing (`scripts/check-provenance.sh`).
- [ ] The release has `isbe-proof-<x.y.z>.zip`, and its notes give the zip's SHA-256, the image with its version and its digest.
- [ ] The package has exactly the tag `<x.y.z>` for this release (no `latest`), and the digest of that tag is the one in the notes:

  ```bash
  docker buildx imagetools inspect ghcr.io/red-isbe/isbe-proof:<x.y.z>
  ```

- [ ] The image index has `linux/amd64` and `linux/arm64`, each with an SBOM and a provenance that names the repository and the tagged commit:

  ```bash
  docker buildx imagetools inspect ghcr.io/red-isbe/isbe-proof:<x.y.z> --format '{{json .Provenance}}'
  ```

  ```bash
  docker buildx imagetools inspect ghcr.io/red-isbe/isbe-proof:<x.y.z> --format '{{json .SBOM}}'
  ```

- [ ] The downloaded zip and the pulled image pass the same scan as in CI:

  ```bash
  scripts/check-release-artifacts.sh isbe-proof-<x.y.z>.zip ghcr.io/red-isbe/isbe-proof:<x.y.z>
  ```

## 2. Public package installation (organisation admin, then maintainer)

The admin:

- [ ] Repository `red-isbe/isbe-proof` is **public**; *Code security*: private vulnerability reporting (`SECURITY.md` sends reports there), Dependabot alerts and security updates, secret scanning and push protection.
- [ ] Rulesets: `main` requires a pull request and the *Typecheck and tests* and *Gitleaks* checks, and blocks force pushes and deletion; tags `v*` can only be created by administrators, and nobody updates or deletes them.
- [ ] The organisation allows public container packages (*Organisation settings › Packages*).
- [ ] Package `isbe-proof` is linked to the repository and its visibility is **Public**: *Organisation › Packages › isbe-proof › Package settings › Change visibility*.

Then the maintainer, on a machine with Docker and **no GitHub credentials** (or after `docker logout ghcr.io`, in a private browser window):

- [ ] The README, `docs/installation.md`, `docs/advanced-installation.md` and `docs/migrating-from-isbe-stamp.md` show on GitHub, signed out.
- [ ] `git clone https://github.com/red-isbe/isbe-proof.git` works.
- [ ] The zip downloads from the release page and its SHA-256 (`sha256sum`, or `Get-FileHash` on Windows) is the one in the notes.
- [ ] `docker pull ghcr.io/red-isbe/isbe-proof:<x.y.z>` works signed out, and `docker buildx imagetools inspect` shows the digest of the notes and both platforms.
- [ ] The pulled image starts and becomes healthy on each platform you can run (`docker inspect --format '{{.State.Health.Status}}'`), and the API documentation answers on the operator port: `http://localhost:8080/docs` (Swagger UI) and `http://localhost:8080/openapi.json`.
- [ ] **Clean installation** from the release zip, following `docs/installation.md` word for word, up to the setup assistant.
- [ ] **Clean installation with the published image** (`docs/advanced-installation.md`, *Using the published image*).
- [ ] **Update with persistence:** with a test record in the data volume, follow *Updates* and check that the record, the documents, the setup and the key are still there.
- [ ] **Migration from ISBE Stamp**, with a copy of an ISBE Stamp test installation, following `docs/migrating-from-isbe-stamp.md`: the inventory before and after is the same, the key's address is the same, and the way back works.

## 3. Operational verifier readiness (ISBE infrastructure, then maintainer)

Every stamped PDF carries a QR code to `<verifier>/<hash>`, and it cannot be changed once printed. The verifiers are set per network in `src/infrastructure/config/verifier-url.ts`:

| Network | Verifier of ISBE Proof | Verifier of ISBE Stamp's QR codes (must keep working) |
|---|---|---|
| PRO | `https://proof.redisbe.com/` | `https://verifier.portal.redisbe.com/` |
| PRE | `https://proof.pre.redisbe.com/` | `https://verifier.pre.portal.redisbe.com/` |
| DEV | `https://proof.dev.redisbe.com/` (set in `.env`, see `docs/development.md`) | — |

The addresses are decided: do not go back to the old ones in ISBE Proof. For each network, before level 4:

- [ ] **DNS**: the host resolves publicly, also from outside the organisation's network:

  ```bash
  dig +short proof.pre.redisbe.com proof.redisbe.com
  ```

- [ ] **HTTPS**: it answers over https with a valid, trusted certificate for that host (no `-k`), and http redirects to https:

  ```bash
  curl -sSI https://proof.pre.redisbe.com/
  ```

- [ ] **Verifier application**: `https://<host>/<hash>` of a hash registered on that network shows its registration, and a hash never registered says so.
- [ ] **End to end**: register a test document with ISBE Proof (PRE, with a test entity), open the stamped PDF, scan its QR with a phone, and the verifier of that network shows the registration of the original document.
- [ ] **QR codes of ISBE Stamp**: a document stamped by ISBE Stamp still verifies by its QR: the old host keeps answering `/<hash>`, or redirects it to the new host keeping the hash.

**Blocked until the hosts are operational.** Until DNS, the certificate and the verifier application of a network pass these checks, live QR verification on that network is not available, and level 3 is not reached there: registrations still work (the record and the blockchain do not depend on the verifier), and their QR codes will open as soon as the verifier is online. Record the date and the result of each check in the release task.

## 4. Official launch (product owner)

- [ ] Levels 1, 2 and 3 reached for every network announced.
- [ ] Entities on ISBE Stamp have the migration guide, and know their old QR codes keep working.
- [ ] Announcement sent; the release task in Jira has the links to the release, the image and its digest, and the documentation, and is closed.
