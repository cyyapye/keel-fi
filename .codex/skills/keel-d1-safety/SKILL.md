---
name: keel-d1-safety
description:
  Review Keel D1 cost evidence, migrations, maintenance, capacity and recurring
  producers. Skip unrelated application changes.
---

# Keel D1 safety

Apply all matching branches. Keep evidence local and synthetic.

- **Steady-state reads and writes.** Apply the root
  [read-path rules](../../../AGENTS.md#read-path-architecture) to affected
  queries, including views, triggers, index costs, repeated history and empty
  matches. Measure actual D1 counters independently of query count. A query
  change alone needs no populated upgrade.
- **Migration SQL, including indexes.** Follow the
  [populated migration procedure](references/migration.md). Require the exact
  OLD-schema frontier, complete pending sequence, preservation, metered cost and
  terminal baseline. Empty replay is separate.
- **Recurring producers.** Apply the
  [change requirements](../../../docs/engineering/recurring-work-budgets.md#change-requirements),
  shared executable ceilings and combined D1 envelope plus sections for the
  affected producers. Include useful work, idle, outages and recovery. Require
  atomic admission under races, current revocation checks, cancellation latency
  and virtual-clock tests on real paths. Verify server and long-running client
  activation separately when deployment is authorized.
- **Maintenance, backup or database release.** Apply the
  [backup contract](../../../docs/deployment/backup-and-recovery.md) and
  [release requirements](../../../.github/workflows/README.md). Establish target
  footprint and reviewed export bounds before operations. Synthetic tests cannot
  authorize remote maintenance.
- **Quota design or activation.** Apply the
  [capacity requirements](references/quota.md). Keep deferred enforcement
  distinct from the deployed controls. Preserve authentication and backups.

## Handoff evidence

Report the exact revision, registered frontier and workload, measured reads and
writes, integrity outcomes, native verification and activation prerequisites.
Keep local, CI, admission, deployment and production evidence distinct. Use
synthetic data only. Do not put account identifiers, financial records, private
URLs, signed export links or credentials in committed evidence.
