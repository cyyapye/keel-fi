-- Seek directly to the latest completion for one agent. Keep unsuccessful
-- and active captures out of this index and preserve the existing tie order.
CREATE INDEX provider_portfolio_runs_latest_completed_idx
  ON provider_portfolio_runs(agent_id, household_id, finished_at DESC, requested_at DESC)
  WHERE status = 'completed';
