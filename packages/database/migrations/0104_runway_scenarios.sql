CREATE TABLE runway_scenarios (
  id TEXT PRIMARY KEY NOT NULL,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  created_at TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json))
);
CREATE INDEX runway_scenarios_owner_idx ON runway_scenarios(household_id, created_at DESC, id DESC);
CREATE TRIGGER runway_scenarios_no_update BEFORE UPDATE ON runway_scenarios
BEGIN
  SELECT RAISE(ABORT, 'Runway scenarios are immutable');
END;
CREATE TRIGGER runway_scenarios_no_delete BEFORE DELETE ON runway_scenarios
BEGIN
  SELECT RAISE(ABORT, 'Runway scenarios are immutable');
END;
