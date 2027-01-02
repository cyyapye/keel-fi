# D1 migration and capacity safety

`make d1-migration-check` is required by local checks and the native source
quality flow. It rejects changed applied SQL, unregistered migration sequences
and unimplemented migration registrations. The native unit flow also runs
populated migration cases. Empty migration replay remains necessary and
separate.

## Populated upgrade evidence

`scripts/populated-migration-d1-cost.test.ts` verifies old-schema upgrade
regressions and the current applied schema. Migration cases populate the OLD
schema before measuring actual local D1 metadata from the first pending
statement. Measurement includes preparation, cleanup and index-maintenance
writes. Fixtures have 120 main holdings, 120 unrelated holdings, 12/24 captures,
accepted reviews, baseline items and a manual submission. Checks cover old table
hashes, schema objects, foreign keys, immutable guards and positive/empty
inbound-FK plans. Physical `integrity_check` is unsupported in local D1 and
reported as unavailable.

Every populated upgrade run exercises an indexed and unindexed parent rebuild on
synthetic D1 at 12 and 24 captures. It checks positive and empty child-key
plans, preservation, foreign keys, scan amplification and index write cost. The
compact comparison covers the failure mechanism. Only the full historical pair
measures the original 0089 SQL. Both sizes remain required for full CI,
migration changes and any upgrade input outside the
[reviewed scope](../../.github/workflows/README.md#expensive-checks). A scoped
omission preserves all registered upgrade cases and cannot produce standalone
migration proof.

The applied-schema baseline uses 24 captures, which retains the complete record
families and conservative per-table envelope of the former two-baseline proof.

The 0106 upgrade adds an append-only Runway default selection with household and
scenario guards. From populated 0105, six statements measure five reads and
seven writes at both sizes. The upgrade preserves 169 tables and 847 schema
objects, including 240 saved scenarios across two households. The result has 170
tables and 853 objects with no foreign-key violations. At 120 positions,
initial, refreshed, historical and paged reads measure 1,208, 1,214, 1,212 and
1,215 rows in one eight-statement batch with no writes. Selecting a default
measures three reads and three writes. Stale and cross-household selections
write nothing. Require the verified encrypted pre-migration backup. Leave the
table in place on rollback, keep new snapshots intact and roll forward with a
compatible reader before reopening Runway.

The 0105 upgrade adds one standalone table for
[bounded Preview receipts](preview-job-evidence.md). No existing trigger, index,
foreign key or application row changes. From populated 0104, the one statement
measures one read and two writes at both 12 and 24 captures, under limits of 24
each. It preserves 168 tables and 846 schema objects. The applied 0105 baseline
has 169 tables and 847 objects. Both paths pass foreign-key and immutable-record
checks. The table can remain in place with collection off.

The 0103 upgrade adds a nullable supplement to history reservations and replaces
the admission and capture guards. Existing reservations retain their original
charge with a null supplement. No parent table is rebuilt. The Watch index
bounds the UTC-day count for both manual and scheduled jobs. The populated 0102
fixtures include both households, 240 then 480 admissions, settled and open
claims, legacy fractional limits and 480 then 960 Watch checks. The six
statements cost 4,329 reads and 484 writes, then 5,297 reads and 964 writes,
under limits of 6,000 reads and 1,050 writes. The runner compares every original
column, validates the nullable extension, and checks the complete terminal
schema of 167 tables and 842 objects. Roll forward with a compatible writer
after applying 0103. Earlier positional inserts omit the extra column.

The 0102 upgrade builds a partial index on completed provider runs. The
populated 0101 fixture has 120 then 240 runs per main agent and 120 per
unrelated agent. It includes tied finish times, a later request that finished
earlier, failed runs and an agent with no completed runs. Index creation costs
850 reads and 358 writes at 480 runs, then 1,213 reads and 478 writes at 720
runs. The limits are 1,500 reads and 550 writes for these synthetic profiles.
After preservation checks the real overview reads six rows with a match and five
without one, including identity and agent lookups. A successful Sydecar
completion writes one additional index entry. Unsuccessful captures have no
entry in this index.

The immutable 0089 regression demonstrates the failure class. At 12 captures,
its snapshot DROP reads 5,864,077 rows. Installing missing inbound child-key
indexes before the rebuild reduces that DROP to 11,207 reads. These are local
synthetic counters, not production measurements.

The indexed correction remains test-only. Permanent indexes increased existing
capture and participation write costs beyond their unchanged limits. Installing
them after already-applied 0089 would not protect that earlier rebuild. Applied
SQL remains byte-identical, and populated frontiers before 0089 with 0089
pending are refused.

The distribution-review upgrade starts at applied 0089 and runs
`0090_distribution_reviews.sql`. Its six trigger DDL statements change no table
data. Both 12- and 24-capture profiles measure 1,891 D1 rows read and four rows
written, within the 2,000-read and 100-write envelope. The proof preserves all
137 tables and 691 prior schema objects, including unknown manual distribution
totals. The terminal baseline has 693 schema objects, no foreign-key violations
and passing immutable-record probes. Destructive-table foreign-key plans do not
apply to this trigger-only upgrade. The earlier 0089 regression remains a
separate historical test.

`.tugling/d1-migrations.json` binds ordered SQL hashes, the current baseline and
reviewed upgrade cases. Receipts bind Git SHA, fixture/tool sources, history
profiles, complete table counts and preservation. Baseline evidence explicitly
has no pending SQL and no migration measurement. It records existing indexed and
scan plans without claiming that unindexed foreign keys were repaired. Upgrade
evidence separately requires actual complete-sequence counters and applicable
pre-destructive FK plans. A baseline cannot authorize pending SQL.

A registry entry alone does not implement a new frontier. The canonical runner
must support its OLD-schema workload and terminal baseline before emitting a
receipt. Unknown, stale, future, mismatched or incomplete evidence fails
admission. Future migrations own their necessary preparation and cleanup in the
certified ordered SQL. They must preserve data, required constraints and the
accepted steady-state read/write budgets. A separate writer barrier or recovery
protocol needs a concrete design rather than implicit receipt authorization.

The complete native gate regenerates the proof on its exact checked-out
revision. Receipt validation requires that same Git SHA even when the source
digest is unchanged. The digest covers SQL, registry, upgrade workers, seed,
toolchain inputs and the database, domain, connector and test-support trees.
Only the exact files in [`upgradeIndependent`](../../scripts/ci-owners.json) are
excluded from those trees. The
[dependency audit](../../scripts/ci-owners.test.ts) checks that neither the
fixtures nor the workers import them. Both the list and the audit are part of
the digest. New files remain covered by default.

Optional artifact downloads are not required. The synthetic receipt cannot bound
an unknown target database or authorize remote maintenance by itself.

## Deferred quota activation

Shared account admission, the R2 ledger, release and backup integration, and
quota-aware runtime clients remain in
[draft PR #340](https://github.com/cyyapye/keel-fi/pull/340). This CI change
preserves the existing deployment, backup and sync paths. It proves migration
costs and preservation without claiming account-wide runtime capacity
enforcement or live target admission.

The deferred owner needs verified common-object access, conservative current-day
usage, measured target footprint and operation bounds, and durable queue
handling before activation. Missing configuration must not be filled with
invented zero usage or a guessed allowance. An uncertain operation must not be
automatically retried or refunded. These remain requirements for that future
activation, rather than additional secrets required by the existing release.
