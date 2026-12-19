# Suno history and storage

The December 17 upgrade is installed in Suno project `cxgynadprukyeuqbchbs`. Only this checkout's new migration was applied. VEO commit `5d8415f` supplied the calendar codecs and writers, index guards, one-pass collection summary, access and editor routing changes, client polling and receipt capacity checks. Suno continues to use its own Facebook handler, assignments, direct sales and existing maintenance schedule.

## What is stored

| Data | Placement |
| --- | --- |
| Inbox, unique event key, pending lane, calendar coverage, contacts, sales and earnings | Existing Suno Core |
| Calendar messages | Two native PostgreSQL hash partitions on Page and exact packed message ID. The public compatibility view keeps all six fields. |
| Completed event bodies | Private PostgreSQL batches in two local partitions. A tenant, Page and customer hash chooses one of 1,024 slots. Slots 0–511 use A, 512–1023 use B. Echoes use the recipient. Anonymous events use their event key. |
| Optional secondary copy | The upper half can also be read from a separate, encrypted Suno history project. No secondary is configured at installation. |

All local partitions share the same capacity and failure domain. The second project is an optional read replica for packed event lookup. It does not receive live webhooks or financial records. It does not free space on Core.

The existing maintenance job packs at most 250 records and 512 KiB of payload text per call. Both occurrence and receipt must be older than seven days. Pending, leased, failed, unassigned and oversized events stay in place. The body limit is 64 KiB. Each batch groups one Page on one shard. PostgreSQL can compress the JSONB through TOAST. A stored readback, SHA-256 and exact source comparison precede the pointer change in the same transaction. A failure rolls the transaction back. The SQL view verifies tenant, Page, digest and slot before returning history. The demographics reader still requires a valid claim. The application keeps the configured Meta export source. Event-based exports use the verified history view.

The Owner's **Collection health** screen shows allocations and packed counts. Use **Look up a packed event** with the Page and exact event key. No lookup sends messages or schedules retries. Older empty payloads stay empty. An event key or calendar entry does not prove that the original text is still available.

## Production measurements

| Measurement | Before | After |
| --- | ---: | ---: |
| Database bytes | 345,470,643 | 256,292,531 |
| Inbox with indexes | 110,960,640 | 35,872,768 |
| Calendar with indexes | 51,773,440 | 37,568,512 |
| Inbox rows | 97,277 | 97,277 |
| Calendar rows | 97,050 | 97,050 |

The prior cleanup had already emptied every existing inbox body. No historical bodies could be recovered from these rows. The last recorded event was December 2. The rollout checked logical row signatures, the decoded calendar in both directions, access for 13 Pages and private grants. Anonymous REST reads of both history views returned HTTP 401. Server reads returned the expected counts. No provider dispatch, Page subscription or public deployment was part of this migration. The production site returned HTTP 402 with `DEPLOYMENT_DISABLED` on December 17.

## Verification and recovery

Use Node 22, the ignored Suno `.env.local` and a trusted Supabase root bundle configured via `NODE_EXTRA_CA_CERTS`. Keep private backups and their DPAPI keys available under the Windows user that created them.

- `node scripts/configure-suno-history.mjs --verify` reads the installed receipt, tests owner access, checks the private views under service role and reports table sizes. The preflight snapshot is expected to differ after legitimate new activity.
- `node scripts/rehearse-suno-history-restore.mjs` reopens the latest installed backup, authenticates and decompresses it, loads both COPY streams into isolated, in-memory PostgreSQL and compares every logical column through two aggregate signatures. It never writes to Core. These backups cover the affected tables, migration source, prior functions, lane expression and index definitions. Keep independent full project backups for wider recovery.
- The installer is single-use. The installation window requires an idle inbox, sufficient disk, memory and WAL headroom, a private encrypted backup, a matching `--preflight` with verified rollback, then `--apply <reviewed-token>` within one hour. Any schema or data drift blocks the installation. Never replay the baseline. A failed transaction rolls back. After commit, retain the new readers and reconcile newer events before recovery. Do not replay the COPY files as webhooks or overwrite live data with an old snapshot.

## Capacity checks and automatic overflow

On December 17, the owner requested a reset. All 617 overdue, unclaimed automatic follow-ups were cancelled after encrypted backup and rollback verification. No messages were dispatched. The separate 815 drafts awaiting manual delivery were preserved. Core measured 256,562,867 bytes after the reset. Both local calendar partitions held data. No packed event bodies were available for offload. Production has no foreign archive server or automatic transfer schedule.

### Storage monitoring while Vercel is disabled

The Windows task `Suno-Storage-Monitor` runs every minute in the signed-in user's session. It reads the existing Suno credentials in `.env.local` and writes only the measured host statistics through the storage checkpoint RPC. It skips a fresh sample less than 50 seconds old. The first successful refresh on December 17 at 12:08 PHT cleared the stale monitoring pause. Database maintenance runs separately every five minutes.

The PC must be awake, online and signed in. If both the Windows task and hosted sampler stop, workload readings expire after three minutes and optional work pauses automatically. Keep the checkout at its current path. Restore the hosted sampler for continuous coverage.

Use `Get-ScheduledTaskInfo -TaskName Suno-Storage-Monitor` to inspect the last run. Run `node --experimental-strip-types scripts/monitor-suno-storage.mjs --check` on Node 22.14 to compare live measurements with stored readings without writing. For a new Windows installation, run `.\scripts\install-suno-monitor.ps1` from the checkout. Once hosted monitoring is verified, use `Disable-ScheduledTask -TaskName Suno-Storage-Monitor` to pause the local task.

Run `node scripts/check-suno-overflow.mjs` for a read-only status report. Exit 0 means the checks passed, 2 indicates attention and 1 indicates incomplete verification. The report distinguishes a working local maintenance job from an active transfer schedule. The primary budget is 500 MB. At 350 MB the bulk import guard stops historical growth. At 400 MB optional work pauses. Stale metrics also pause optional work. None of these thresholds can provision a database.

The two-destination [overflow scripts](../database/overflow/) use PostgreSQL 17, two separately provisioned Suno archive databases, a restricted foreign data wrapper connection, Vault and pg_cron. The local rehearsal uses three databases in one disposable PostgreSQL cluster with a simulated clock job registry and host readings. It tests the actual foreign tables, encryption, readback and transfer SQL. It does not establish hosted connectivity or throughput. Set `SUNO_PG_BIN` to the PostgreSQL 17 bin directory and run `node scripts/test-suno-overflow-pg17.mjs`. The test never reads application credentials.

### Activating overflow on two dedicated Suno destinations

1. Restore the regular source of fresh disk and workload telemetry. Confirm all three projects have sufficient host space, verified independent backups and a tested restore procedure. Rehearse each installation in a rollback transaction and review the changes before committing. Keep all connection details and keys private.
2. On each separate Suno-only PostgreSQL database, provision the `suno_archive_writer` login with no administrative privileges or other memberships. Apply `database/overflow/owner.sql` as the database administrator. It restricts the writer to immutable inserts and reads. Use a distinct password per writer. On A, add a check constraint on suno_cold.objects requiring shard = 0. On B, require shard = 1. Never target VEO.
3. On Core, configure `postgres_fdw`, `pgcrypto` in `extensions`, Vault and foreign servers named `suno_history_a` and `suno_history_b` with independently verified destination identity, TLS certificate and hostname verification, a short connection timeout and a private user mapping for the function owner. Store an independent 32-byte random key encoded as 64 lowercase hex characters under `suno_overflow_key_v1` in Vault. Keep a recoverable copy outside both projects. The key fingerprint is pinned at installation.
4. Review and install `database/overflow/core.sql`, then `database/overflow/schedule.sql`. The schedule checks every minute with a 20-second statement timeout. Transfers remain disabled until an administrator sets `suno_history.overflow_policy.enabled` to true. Verify the job and fresh samples through the read-only checker. Do not run the optional manual replica publisher against this destination.
5. At 350 MB, the job stages one eligible packed batch from either local partition. A later transaction independently decrypts and verifies the committed copy, digest, Page, tenant and inbox links before replacing the packed local body with a pointer. An already staged batch can finish below the threshold. Slots 0–511 always use A and slots 512–1023 always use B. If one destination is full the scheduler can still stage work on the other. Each destination refuses new writes near 350 MB. A stopped, stale or failed job never guarantees additional capacity. Check `last_result`, destination disk, backups and growth separately. Database allocation may stay flat while freed pages become reusable.
6. Set `enabled=false` to stop new transfers. Keep both foreign servers, Vault key and verified reader available for published records. Restore lost encrypted objects under their exact locators from destination backups. A missing object or changed key causes reads to fail. The directory and key alone cannot recover a lost body. The procedure only moves completed event bodies. It leaves all live messaging, calendar rows, customers, payment records and deduplication keys on Core.

## Optional manual history replica

Only use a dedicated Suno project. Never reuse VEO credentials. Review and back up the empty destination, rehearse `database/suno-history-owner.sql` inside a rollback transaction and install it there. The private table permits service-role insert and select only. The server needs `SUNO_HISTORY_OWNER_REF`, the project's JWT `SUNO_HISTORY_OWNER_SERVICE_KEY`, and an independent random 32-byte base64url `SUNO_HISTORY_DATA_KEY`. Back up that encryption key separately. Changes of key or project require a new verified copy.

1. Inspect batch IDs with `SELECT id,row_count FROM suno_history.batches WHERE shard=1 ORDER BY id` on Core. An empty result means there is nothing to replicate.
2. Preview one batch with `node scripts/replicate-suno-history.mjs <id>`. A supervised run with `--publish=<token>` writes opaque HMAC lookups and compressed AES-256-GCM records, then decrypts and compares each one. Identical retries verify the existing object. No source record is removed.
3. Repeat with `--verify` before setting `SUNO_HISTORY_OWNER_READS=true` on the server. Missing replicas use Core. Authentication, transport and integrity errors fail closed. To revert reads, leave the flag unset. Exports and demographics continue reading Core.

Check current activation and both destination sizes with `node scripts/check-suno-overflow.mjs`. A Git push alone does not install the SQL. VEO's remote writer enrollment, separate financial projections, laptop scheduler, ad planner and salary rules are outside this release.
