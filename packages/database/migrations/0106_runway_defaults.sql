-- Each choice pins an immutable scenario. A null choice clears the default.
CREATE TABLE runway_defaults (
  sequence INTEGER PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE RESTRICT,
  scenario_id TEXT REFERENCES runway_scenarios(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX runway_defaults_owner_idx ON runway_defaults(household_id, sequence DESC);
CREATE INDEX runway_defaults_scenario_idx ON runway_defaults(scenario_id);
CREATE TRIGGER runway_defaults_owner BEFORE INSERT ON runway_defaults
WHEN NEW.scenario_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM runway_scenarios WHERE id=NEW.scenario_id AND household_id=NEW.household_id
)
BEGIN
  SELECT RAISE(ABORT, 'Runway scenario unavailable');
END;
CREATE TRIGGER runway_defaults_no_update BEFORE UPDATE ON runway_defaults
BEGIN
  SELECT RAISE(ABORT, 'Runway choices are immutable');
END;
CREATE TRIGGER runway_defaults_no_delete BEFORE DELETE ON runway_defaults
BEGIN
  SELECT RAISE(ABORT, 'Runway choices are immutable');
END;
