# Design quota activation

Shared quota enforcement and its release, backup and client integration remain
in draft PR #340. The CI split adds migration proof while preserving the
existing deployed paths. Apply the following requirements before activating that
deferred owner.

Capacity permission must precede the first remote D1 operation, including backup
export and frontier inspection. Cover export, migration, smoke checks and every
allowed retry in one conservative envelope. Independent maintenance owners and
runtime producers must share a durable account capacity authority that still
works when D1 is exhausted. GitHub concurrency groups and per-request limits
alone do not reserve shared daily capacity.

Bind admission to the account and database, UTC window, exact source and
migration frontier, cost evidence and attempt identity. Unknown, stale,
mismatched or sampled usage without a conservative bound must deny admission.
Lost responses and process death do not prove capacity was unused. Do not refund
uncertain work or retry an uncertain write automatically.

Protect interactive headroom with cumulative producer budgets. Preserve current
authentication and projection-only GETs. Quota exhaustion is temporary service
unavailability, not invalid credentials. Clients must honor the quota pause
without reconnect loops or automatic save replay.

Keep common-owner credentials, usage publication and bootstrap requirements
explicit. Missing configuration blocks activation. Do not create resources,
expand credentials, change billing or bypass mandatory backups to enable a gate.
