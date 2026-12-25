// Reconnect side effects and the state transition must match the same lease
// inside one batch. A connected session alone cannot identify the winner.
const openedReconnectSql = `id = ? AND household_id = ? AND provider = ?
  AND status = 'opened' AND lease_token_sha256 = ? AND expires_at > ?`;

export async function completeProviderReconnect(
  db: D1Database,
  householdId: string,
  provider: string,
  sessionId: string,
  digest: string,
  now: Date,
): Promise<void> {
  const timestamp = now.toISOString();
  const lease = [sessionId, householdId, provider, digest, timestamp] as const;
  // Apply side effects only while this lease is still open, immediately
  // before consuming it in the same transaction.
  await db.batch([
    ...(provider === "angellist"
      ? [
          db
            .prepare(
              `UPDATE angellist_mac_agents
               SET last_error_code = NULL, updated_at = ?
               WHERE household_id = ? AND last_error_code = 'angellist_sign_in_required'
                 AND EXISTS (SELECT 1 FROM provider_browser_sessions WHERE ${openedReconnectSql})`,
            )
            .bind(timestamp, householdId, ...lease),
        ]
      : []),
    ...recordProviderSessionVerification(db, householdId, provider, now, lease),
    db
      .prepare(
        `UPDATE provider_browser_sessions
           SET status = 'connected', lease_token_sha256 = NULL,
             live_url = NULL, connected_at = ?, finished_at = ?, updated_at = ?
           WHERE ${openedReconnectSql}`,
      )
      .bind(timestamp, timestamp, timestamp, ...lease),
  ]);
}

export function expireActiveReconnect(
  db: D1Database,
  householdId: string,
  provider: string,
  timestamp: string,
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE provider_browser_sessions
       SET status = 'expired', lease_token_sha256 = NULL, live_url = NULL,
         error_code = NULL, started_at = NULL, ready_at = NULL,
         opened_at = NULL, connected_at = NULL, finished_at = ?,
         updated_at = ?
       WHERE household_id = ? AND provider = ?
         AND status IN ('requested', 'starting', 'ready', 'opened')
         AND expires_at <= ?`,
    )
    .bind(timestamp, timestamp, householdId, provider, timestamp);
}

// A healthy capture proves access, not fresh refresh-token lifetime, so keep an
// earlier renewal. Recovery after an attempted renewal must restart the window
// with its retry counter; clearing retries alone would admit hourly failures.
export function recordProviderSessionVerification(
  db: D1Database,
  householdId: string,
  provider: string,
  now: Date,
  reconnect?: readonly [
    sessionId: string,
    householdId: string,
    provider: string,
    leaseDigest: string,
    timestamp: string,
  ],
): D1PreparedStatement[] {
  if (provider !== "sydecar") return [];
  const freshReconnect = reconnect !== undefined;
  return [
    prepareSessionVerification(db, freshReconnect).bind(
      now.toISOString(),
      new Date(now.getTime() + 6 * 60 * 60_000).toISOString(),
      householdId,
      ...(reconnect ?? []),
      freshReconnect ? 1 : 0,
      freshReconnect ? 1 : 0,
    ),
  ];
}

function prepareSessionVerification(db: D1Database, freshReconnect: boolean) {
  const guard = freshReconnect
    ? `AND EXISTS (SELECT 1 FROM provider_browser_sessions WHERE ${openedReconnectSql})`
    : "";
  return db.prepare(
    `INSERT INTO provider_session_renewals
    (agent_id, last_verified_at, next_check_at)
    SELECT id, ?, ? FROM provider_portfolio_agents
    WHERE household_id = ? AND provider = 'sydecar' ${guard}
    ON CONFLICT(agent_id) DO UPDATE SET
      last_verified_at = excluded.last_verified_at,
      next_check_at = CASE WHEN ? OR provider_session_renewals.attempts > 0
        THEN excluded.next_check_at
        ELSE MIN(provider_session_renewals.next_check_at, excluded.next_check_at) END,
      attempts = 0, lease_token_sha256 = NULL, lease_expires_at = NULL,
      last_outcome_token_sha256 = NULL, last_error_code = NULL,
      last_failure_reason = NULL,
      refresh_expires_at = CASE WHEN ? THEN NULL ELSE provider_session_renewals.refresh_expires_at END`,
  );
}
