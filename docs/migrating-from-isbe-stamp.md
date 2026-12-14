# Migrating from ISBE Stamp

ISBE Stamp is now called ISBE Proof. The evidence registry, the evidence format, the Service DIDs and the documents already stamped do not change: a document stamped by ISBE Stamp keeps verifying, and ISBE Proof recognises its stamp. What changes is the name of the key file, the image and the Compose project. Because the Compose project names the data volume, an installation of ISBE Stamp needs these steps once.

This guide is for ISBE Stamp 0.1.0 and ISBE Proof 0.1.0. Both keep exactly the same data: the same record (SQLite schema version 6), the same files and the same key format. The commands are for the shell of the server (Linux or macOS).

## What is kept, and where

| What | Where | In ISBE Proof |
|---|---|---|
| Record: documents, registrations, their transactions, what is published | data volume, `evidence.db` | the same file |
| Original and stamped PDFs | data volume, `documents/<hash>.pdf` | the same files |
| Setup (network, mode, DID) and remembered Service DID | data volume, `setup.json`, `service-did.json` | the same files |
| Stamp position, logo and public address saved in the operator page | data volume, `settings.json`, `stamp-logo.png` or `.jpg` | the same files |
| Key of the Service DID | secrets folder, `stamp.keystore.json` | `proof.keystore.json`: **renamed**, same content |
| Its password and the operator token | secrets folder, `keystore.password`, `operator.token` | the same files |
| Settings, environment files, logo | installation folder, `.env`, `deploy/*.env`, `branding/` | the same files, a few settings renamed (step 6) |
| Registrations and the Service DID itself | ISBE blockchain | nothing changes |

**Why the volume changes name.** Docker Compose names a volume after its project: `<project>_evidence-data`. The project was `isbe-stamp` and is now `isbe-proof` (or, with `COMPOSE_PROJECT_NAME`, for example `isbe-stamp-pre` and now `isbe-proof-pre`). ISBE Proof therefore starts with a new, empty volume: without the copy in step 5 it would start a new setup and an empty record. The ISBE Stamp volume is never changed by ISBE Proof: it stays as it was, as your way back.

**One rule throughout.** ISBE Stamp and ISBE Proof never run at the same time for the same instance: not on the same volume, and not on two copies with the same key, which would send transactions from the same account to the same network. Stop one before starting the other.

## 1. Identify each instance

An installation with PRE and PRO side by side has two instances: migrate each one on its own, with its own names (see [PRE and PRO side by side](pre-pro.md)). For each instance, write down:

- its **Compose project**: `docker compose ls --all` lists them (`isbe-stamp`, or the `COMPOSE_PROJECT_NAME` of its environment file, such as `isbe-stamp-pre`);
- its **data volume**: `<project>_evidence-data`. `docker volume ls --filter name=evidence-data` lists them, and while it runs, `docker inspect --format '{{range .Mounts}}{{.Name}} {{end}}' <container>` shows the one it uses;
- its **secrets folder**: `./local-secrets`, or the `SECRETS_DIR` of its environment file (`./local-secrets-pre`);
- its **environment file** (`.env`, `deploy/pre.env`) and the files you start it with (`-f docker-compose.yml -f docker-compose.prod.yml`, `-p`, `--env-file`).

The commands below use the single-instance names, `isbe-stamp_evidence-data` and `isbe-proof_evidence-data`. For PRE, PRO or any other project name, use yours, for example `isbe-stamp-pre_evidence-data` and `isbe-proof-pre_evidence-data`.

## 2. Stop ISBE Stamp

Preferably when the operator page shows no registration in progress (a pending one is copied with the rest, and ISBE Proof resumes it with the same key). In ISBE Stamp's folder, with the files and options you start it with:

```bash
docker compose down
```

`down` stops the instance and removes its containers; the volume stays. Do not add `-v`, which would delete the volume.

## 3. Back up

Into a private folder (it will hold the key), outside both installation folders. The volume, read-only, into an archive:

```bash
mkdir -p ~/isbe-backup && chmod 700 ~/isbe-backup
```

```bash
docker run --rm -v isbe-stamp_evidence-data:/data:ro -v ~/isbe-backup:/backup alpine tar -C /data -czf /backup/isbe-stamp_evidence-data.tar.gz .
```

The secrets folder and the settings, from ISBE Stamp's folder:

```bash
cp -a local-secrets .env deploy branding ~/isbe-backup/
```

(`cp` names the ones you do not have: that is fine.) Check that the archive can be read and holds the record:

```bash
tar -tzf ~/isbe-backup/isbe-stamp_evidence-data.tar.gz | grep -E 'evidence.db|setup.json'
```

Keep this backup, with the key and its password, until the migration has been checked and has run for some time.

## 4. Take an inventory of the record

This reads a copy of the record, never the volume itself (mounted read-only), and prints what it holds. Run it now on the ISBE Stamp volume and keep the output:

```bash
docker run --rm -i -v isbe-stamp_evidence-data:/data:ro node:24-alpine node --no-warnings - <<'EOF'
const fs = require('node:fs')
for (const name of fs.readdirSync('/data')) if (name.startsWith('evidence.db')) fs.copyFileSync(`/data/${name}`, `/tmp/${name}`)
const db = new (require('node:sqlite').DatabaseSync)('/tmp/evidence.db')
const one = (sql) => Object.values(db.prepare(sql).get())[0]
const pdfs = fs.existsSync('/data/documents') ? fs.readdirSync('/data/documents').filter((name) => name.endsWith('.pdf')) : []
console.log(JSON.stringify({
  schema: one('PRAGMA user_version'),
  integrity: one('PRAGMA integrity_check'),
  documents: one('SELECT COUNT(*) FROM evidence_documents'),
  registrations: one('SELECT COUNT(*) FROM registrations'),
  registered: one("SELECT COUNT(*) FROM registrations WHERE status = 'registered'"),
  pending: one("SELECT COUNT(*) FROM registrations WHERE status = 'pending'"),
  published: one('SELECT COUNT(*) FROM registrations WHERE published_at IS NOT NULL'),
  pdfFiles: pdfs.length,
  lastRegistration: one('SELECT MAX(registered_at) FROM registrations'),
  files: fs.readdirSync('/data').sort(),
}, null, 2))
EOF
```

`schema` must be `6` and `integrity` must be `ok`. If not, stop here: the record is not one this guide covers.

## 5. Copy the data volume

The ISBE Proof volume must be new or empty. This prints nothing if it is (Docker creates it if it does not exist yet):

```bash
docker run --rm -v isbe-proof_evidence-data:/to alpine ls -A /to
```

If it lists files, ISBE Proof has already run with that volume: do not copy over it, the two records would mix. Take its inventory (step 4) and decide what to keep before going on.

Copy, keeping owners and permissions; the ISBE Stamp volume is mounted read-only:

```bash
docker run --rm -v isbe-stamp_evidence-data:/from:ro -v isbe-proof_evidence-data:/to alpine cp -a /from/. /to/
```

Check that every file arrived unchanged. This compares the checksum of each file in both volumes and prints `identical` and the number of files:

```bash
docker run --rm -v isbe-stamp_evidence-data:/from:ro -v isbe-proof_evidence-data:/to:ro alpine sh -c '(cd /from && find . -type f -exec sha256sum {} + | sort -k 2) > /tmp/from && (cd /to && find . -type f -exec sha256sum {} + | sort -k 2) > /tmp/to && diff /tmp/from /tmp/to && echo "identical: $(wc -l < /tmp/from) files"'
```

## 6. Prepare the ISBE Proof folder

Unzip ISBE Proof (`isbe-proof-<version>.zip`) in a new folder and copy into it, from ISBE Stamp's folder, the secrets folder, `branding` and, if you have them, `.env` and `deploy/*.env`. Copy, do not move: ISBE Stamp's folder stays as it is, for the way back.

**Rename the key** in the new folder's secrets folder. Keep `keystore.password` and `operator.token` as they are:

```bash
mv local-secrets/stamp.keystore.json local-secrets/proof.keystore.json
```

The key is what signs for your Service DID: its address does not change with the file name. ISBE Proof never creates a new key while a key of ISBE Stamp is in the folder. If you forget the rename, it does not start and says which file to rename; if the password is missing, it asks you to restore `keystore.password` from ISBE Stamp's folder or your backup; if the folder holds two different keys, it refuses to choose. To see the key's address without starting ISBE Proof: `docker compose run --rm setup`.

**Rename the settings** in `.env` and `deploy/*.env`:

| ISBE Stamp | ISBE Proof |
|---|---|
| `STAMP_IMAGE` | `PROOF_IMAGE`, with `ghcr.io/red-isbe/isbe-proof:<version>` |
| `COMPOSE_PROJECT_NAME=isbe-stamp…` | `COMPOSE_PROJECT_NAME=isbe-proof…`, the project whose volume you copied into in step 5. Use the same name in `-p` |
| `VERIFICATION_BASE_URL` | `PROOF_VERIFIER_URL`. The old name still works and is passed to the container, with a warning at startup; if both are set to different addresses, ISBE Proof refuses to start |

Keep the public address as it was: the same `PUBLIC_BASE_URL` (or the one saved in the operator page, which is in the volume), the same `PUBLIC_HTTP_PORT` and the same reverse proxy. Your Service DID declares that address, and verifiers download your published documents from it: as long as it answers again, every document you had published is available again, with the same address.

## 7. Start ISBE Proof and check

Start it in the new folder, with the same options as ISBE Stamp (`-p`, `--env-file`, `-f`), as in [installation.md](installation.md) or [PRE and PRO side by side](pre-pro.md). Then:

1. The operator page opens without running the setup again, and shows the same network, the same address of the key and the same Service DID.
2. Stop ISBE Proof (`docker compose stop`), take the inventory of step 4 on the ISBE Proof volume and compare it with ISBE Stamp's: `documents`, `registrations`, `registered`, `published` and `pdfFiles` must be the same (`pending` can only have moved to `registered` or `failed`). Start it again.
3. A published document still downloads from its public address (`<public address>/evidence/<hash>/pdf`).
4. A test document registers, and its QR leads to the verifier of the network.

The QR of documents stamped from now on leads to the new verifier (`https://proof.redisbe.com/` on PRO, `https://proof.pre.redisbe.com/` on PRE). The QR of documents stamped before keeps its address. The service of ISBE Stamp declared in your Service DID (`#isbe-stamp`, type `ISBEEvidenceRegistry`) keeps working: ISBE Proof finds it by its type, and only a new declaration uses the id `#isbe-proof`.

Keep the ISBE Stamp volume and folder, and the backup, until you are satisfied. Remove them only then: `docker volume rm isbe-stamp_evidence-data` cannot be undone.

## Going back to ISBE Stamp

First stop ISBE Proof in its folder (`docker compose down`, never with `-v`). Never run both.

### If ISBE Proof registered nothing

If ISBE Proof has not registered, published or changed anything (its inventory equals ISBE Stamp's of step 4), the ISBE Stamp volume is still current: start ISBE Stamp in its own folder, as before. Its folder still has `stamp.keystore.json`, its password and its settings.

### If ISBE Proof registered new evidence

Then the ISBE Stamp volume is **stale**: it lacks the records, PDFs and publication decisions made since the migration. Those registrations are on the blockchain anyway, under the same key and Service DID, and their QR codes lead to the new verifier; but starting ISBE Stamp on its old volume would leave them out of its record and stop serving the documents published since. Bring the ISBE Proof record back instead:

1. **Back up the ISBE Proof volume**, as in step 3:

   ```bash
   docker run --rm -v isbe-proof_evidence-data:/data:ro -v ~/isbe-backup:/backup alpine tar -C /data -czf /backup/isbe-proof_evidence-data.tar.gz .
   ```

2. **Check that ISBE Stamp can read it**: its inventory (step 4, on `isbe-proof_evidence-data`) must show `schema` `6` and `integrity` `ok`. ISBE Stamp 0.1.0 refuses a newer schema; ISBE Proof 0.1.0 never writes one. A later release of ISBE Proof may: its release notes then say how to go back.

3. **Copy it into a new, empty volume**, never over the stale one, which stays as it is. Choose a new project name for ISBE Stamp, for example `isbe-stamp-restored` (`isbe-stamp-pre-restored` for PRE), check that its volume does not exist yet (step 5), and copy:

   ```bash
   docker run --rm -v isbe-proof_evidence-data:/from:ro -v isbe-stamp-restored_evidence-data:/to alpine cp -a /from/. /to/
   ```

   and compare the two volumes with the checksum command of step 5.

4. **Point ISBE Stamp at it**: in ISBE Stamp's environment file, `COMPOSE_PROJECT_NAME=isbe-stamp-restored`, and the same name in `-p` if you use it. Keep its ports and its public address as they were.

5. **Check the key**: ISBE Stamp's folder still has `stamp.keystore.json`, `keystore.password` and `operator.token`. Its address must be the one ISBE Proof used: `docker compose run --rm setup` in each folder shows it. Never put `proof.keystore.json` beside it, and never create a new key. If you changed `operator.token` in ISBE Proof, copy that file back.

6. **Start ISBE Stamp** with the new project name and check, as in step 7, that the operator page shows the same Service DID and that the counts equal those of the ISBE Proof volume.

A setting renamed for ISBE Proof (`PROOF_VERIFIER_URL`, `PROOF_IMAGE`) is unknown to ISBE Stamp: its own environment file still has its names. Documents ISBE Stamp stamps from then on lead to its own verifier again. Documents stamped by ISBE Proof keep their QR towards the new verifier, which must stay available for them.

Keep both stale and restored volumes, and the backups, until ISBE Stamp has run correctly for some time.
