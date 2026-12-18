# Schema changes

Treat a populated schema upgrade as a workload. An empty migration replay or a
query test seeded after migration does not establish its cost.

## Before changing SQL

1. Apply the
   [populated upgrade contract](../../../../docs/deployment/d1-safety.md#populated-upgrade-evidence).
   Inspect the affected schema, foreign keys, views, triggers and applicable
   [workload ceilings](../../../../docs/engineering/recurring-work-budgets.md#executable-ceilings).
   For release work also read `.github/workflows/README.md` and
   `docs/deployment/backup-and-recovery.md`.
2. Establish the exact old schema frontier and ordered pending migrations.
   Preserve already applied migration bytes. A later index migration cannot
   protect an earlier table rebuild. Refuse an uncertified upgrade frontier.
3. Inspect inbound foreign keys for every rebuilt or deleted parent. Check
   usable leading child-key indexes and query plans. Deferred constraints do not
   disable foreign-key work during SQLite's implicit DELETE for DROP.

## Prove the populated upgrade

Use `make d1-migration-check` and the registered real-D1 cost cases in
`.tugling/d1-migrations.json`. Register new SQL with a representative fixture,
old frontier, complete ordered pending set, explicit limits and preservation
assertions. Missing evidence must fail the command rather than count as a skip.
Start with `scripts/test-support/populated-migration.ts` and
`scripts/populated-migration-d1-cost.test.ts`. Implement support for the new
frontier in the fixture and canonical runner. Adding a registry entry or running
a separate one-off probe cannot substitute for that support.

Baseline evidence covers the unchanged applied schema with no pending SQL. It
has no migration measurement and cannot authorize a new migration. Future SQL
needs its implemented OLD-schema workload and terminal baseline. Keep necessary
index preparation and cleanup in the certified migration sequence. Repeat the
affected steady-state write budgets before making indexes permanent.

Attach actual D1 `rows_read` and `rows_written` measurement before the first
pending statement, including preparatory index creation and index maintenance.
Populate the OLD schema first. Include at least 120 items where supported,
repeated historical observations per item, positive and empty child matches, and
unrelated households. Grow history independently of returned items.

Check all prior table data or explicitly specified transformations, schema
objects, foreign keys and append-only guards after the upgrade. Preserve
nonempty review, baseline and evidence chains. Report unsupported integrity
checks as unavailable. Never substitute SQLite timing, returned row counts or
mock metadata for actual D1 billing counters.

The synthetic regression is not a bound on an unknown target database. Fresh
target footprint evidence and a reviewed export bound belong to operational
admission. The standalone CI proof does not provide that authority.

Run the focused registered cases and then required repository verification.
Include new native case identities without removing existing cases, changing
exclusions or relaxing the verification deadline to obtain a pass.
