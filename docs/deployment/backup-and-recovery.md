# Backup, export, and recovery

D1 exports and R2 source documents contain Restricted data. Never commit, attach
to ordinary issues, or store them unencrypted.

## Strategy

- Schedule encrypted D1 exports with a documented retention window.
- Maintain an inventory of R2 objects and version/retention policy appropriate
  to the deployment.
- Store backups in a separate restricted account or boundary where practical.
- Protect backup credentials separately from Worker deployment credentials.
- Record migration versions, export timestamps, hashes, encryption method, and
  recovery owner without recording secret material.
- Perform quarterly restore drills for an active private alpha.

## Automatic preview release backup

The serialized post-merge job reads the applied migration names from Preview D1
with a bounded, read-only query. It compares the complete ordered result with
the reviewed, hash-checked migration files on the exact verified revision. Never
infer the deployed schema from the latest Git diff. A missing, empty, truncated,
unrecognized or incomplete history blocks deployment. Initialize a new database
separately.

Accept only canonical replay order or the exact historical Preview order.
Preview shipped 0040 before 0039 (#135 then #136) and 0071 before 0070 (#262
then #264). Both pairs lie within the immutable history before 0089. Keep the
observed order in private evidence and recheck it after migration. A partial
reversal or any other deviation blocks deployment.

- If the ledger matches, skip passphrase staging, export, backup upload and
  migration commands. Verify private R2 policy and space for the release record
  before deploying. Preserve the exact Worker checks and smokes.
- If migrations remain, the starting schema and **entire** pending sequence must
  match one reviewed populated upgrade on this revision. Refuse legacy rebuilds
  and combinations of separately tested upgrades before export. Require a fresh
  verified recovery point before applying SQL. Recheck the ledger after
  applying. Every retry inspects the remote ledger anew. If an earlier attempt
  applied all SQL before failing later, the retry creates no second backup.
  Never reuse an earlier attempt's backup to authorize outstanding SQL.

This trigger covers automatic Preview migrations. It adds no scheduled export or
independent writer. Separately authorized destructive maintenance still requires
its own recovery plan.

When migration work is pending, the post-merge workflow exports remote D1 to
owner-only ephemeral runner files and encrypts it with GPG AES-256 using the
GitHub `preview` environment passphrase. It decrypts a verification copy,
byte-compares the export, records both SHA-256 hashes in a versioned manifest,
and removes plaintext and passphrase files before uploading.

`scripts/preview-deployment-storage.ts` stores the complete ciphertext and
manifest in a separate private R2 bucket under
`backups/<git-sha>/<run-id>-<attempt>/`. Every PUT is conditional on the key
being absent. Each complete object is read back and checked for exact length and
SHA-256; only then is the local storage receipt written and migration allowed.
Failed or ambiguous writes never count as success, retry in place or delete a
recovery point. A new workflow attempt has new keys. Partial ciphertext uploads
remain protected until their normal expiry.

The workflow's existing Cloudflare API token authenticates policy reads and
creates 15-minute S3 credentials scoped to the exact files of that phase. The
parent token remains inside the protected deployment environment; derived keys
stay only in process memory and are never logged, written to disk or published.
Encryption uses a separate protected passphrase. No permanent S3 key or extra
Worker binding is required. A token without the required R2 permissions fails
before migrations; the workflow does not expand its own permissions. User-token
verification returning 401 or 403 selects the fixed account-token verification
endpoint once. Both token types must verify active; invalid tokens still fail
closed, while transport, rate-limit and server errors are not retried.

After exact Worker-version smokes pass, version 3 of the release record binds
the checked migration list and prior applied count, Worker versions, Git SHA and
workflow attempt. Only a migration release includes a verified backup receipt
and ciphertext hash. A current-schema release records its explicit decision and
never claims a backup. It is stored and read-back verified under
`releases/<git-sha>/<run-id>-<attempt>/release.json`. A release-record storage
failure fails the deployment job even when Workers have already changed; inspect
the recorded versions before retrying. GitHub artifact availability is not a
deployment dependency. Existing GitHub backup artifacts retain their original
expiry and are not deleted.

Provision the destination in the same approved Cloudflare account:

1. Create a separate R2 bucket; never reuse the original-document bucket. Keep
   `r2.dev` disabled and attach no public custom domain.
2. Configure exactly two enabled expiry rules: `backups/` at 1,209,600 seconds
   (14 days), and `releases/` at 7,776,000 seconds (90 days). Configure matching
   age-based bucket locks with those same prefixes and durations. These policies
   apply only to the new destination. Lifecycle deletion can lag its target.
3. Set protected `preview` environment secret `KEEL_PREVIEW_BACKUP_BUCKET` to
   that bucket. Its existing `CLOUDFLARE_API_TOKEN` must support R2
   configuration reads and restricted temporary-credential issuance. Keep the
   API token and `KEEL_PREVIEW_BACKUP_PASSPHRASE` outside Git and maintain the
   recovery owner's offline passphrase copy. Do not broaden token permissions
   automatically.
4. Run exact-main post-merge verification and inspect the backup read-back step
   before migration, the terminal protected smokes and durable release record.
   Retain only non-sensitive proof in routine reports.

Every publication checks the bucket is private and has the expected retention
locks and expiry rules. It inventories all retained objects, including foreign
keys and objects awaiting expiry, under a 320 MiB destination budget. At most
five 1,000-item pages are read. Missing cursor metadata uses ordered keyset
continuation followed by an empty terminal page; a short page alone is not
completion. Malformed, duplicate, truncated or over-budget inventory fails
closed. The serialized deployment lane is the sole writer; do not add an
independent writer without atomic capacity admission. Backups and manifests must
fit whole within 16 MiB. Reserve another 256 KiB for the release record before a
backup upload and check actual bytes again on publication. R2 lifecycle rules
automatically expire both object classes after their respective locks. Never
delete recovery points to obtain headroom.

The passphrase must be available to the recovery owner separately from R2
credentials. A verified ciphertext read-back is not a full restore drill:
periodically download an exact object pair in restricted staging, check the
ciphertext hash, decrypt with GPG and compare the plaintext hash, then restore
into a new non-production D1 database. Keep SQL, credentials and plaintext out
of worktrees and routine logs. Cloudflare D1 Time Travel and migration-time
backups are additional recovery layers. Production backup storage and approval
remain separate from this preview workflow.

### Protected storage preflight

Dispatch `preview-backup-storage-check.yml` on `main` to verify the actual
protected deployment credential before another export. The manual-only check
shares the serialized deployment lane and protected `preview` environment. It
checks privacy, retention and capacity, derives a 15-minute credential for one
exact key, then conditionally stores and fully reads back a constant synthetic
payload under `backups/probes/<sha>/<run-id>-<attempt>/synthetic-check.bin`. The
small canary counts toward capacity and expires under the existing 14-day backup
policy. It is not a D1 recovery point and creates no backup receipt. The check
never exports or changes D1, deploys Workers, reads the encryption passphrase,
or uploads GitHub artifacts. A passing probe does not replace the release's full
native gate, encrypted backup verification or protected smokes.

A successful small probe does not guarantee room for the full encrypted backup.
A `storage-capacity` failure means retained objects plus the proposed write
exceed the destination budget. Wait for lifecycle expiry. A `payload-limit`
failure means the proposed payload itself is too large. Keep both limits and all
protected backups intact.

Failures print only a fixed phase, HTTP status and numeric Cloudflare or
allowlisted S3 error codes. Provider messages, bodies, object contents,
credentials and exception stacks are omitted. Use the phase/code to distinguish
policy reads, parent-token verification, temporary credential issuance and
object PUT/read-back. Do not infer a missing permission solely from a generic
failure, broaden permissions automatically, or bypass a failed backup gate.

## Agreement PDFs

A successful provider sync stores each new agreement PDF in private R2 and
records its hash, filename and investment association in D1. The release backup
covers those database records. Recovery of missing PDF bytes requires the
matching original from the provider or another retained copy. See the
[private agreement storage baseline](../security/private-document-baseline.md).

Preview release steps preload the
[Node transport policy](../../scripts/require-hybrid-tls.ts) through step-level
`NODE_OPTIONS`. It also runs inside Wrangler, including the signed SQL download
before local encryption, migration and secret uploads, and the R2 client. A
failed handshake stops the step. Never log the signed URL or disable certificate
checks.

## Manual D1 export

Command shape for an authorized export:

```sh
NODE_OPTIONS="--import=$PWD/scripts/require-hybrid-tls.ts" pnpm exec wrangler d1 export keel-production \
  --remote --output /restricted/encrypted-staging/keel.sql \
  --config apps/api/wrangler.jsonc
```

The example path is illustrative. Choose a restricted, encrypted location and
remove plaintext staging files after verifying the encrypted backup.

## Recovery procedure

1. Contain the incident or failure and prevent writes.
2. Select a verified export from before the corrupting event.
3. Create a new D1 recovery database; do not overwrite the only production copy.
4. Apply repository migrations through the export's recorded version.
5. Import the export with an authorized, audited Wrangler session.
6. Apply later compatible migrations.
7. Reconcile table counts, forecast input hashes, review decisions, actual
   distributions, and R2 object inventory.
8. Attach a preview Worker and run Access negative/positive tests plus critical
   browser tests.
9. Switch bindings only after an explicit go/no-go review.
10. Retain the previous database read-only for the approved recovery window,
    then dispose of it according to policy.

Recovery is complete only when canonical records, immutable history, Access,
document reads, and a new backup all verify.
