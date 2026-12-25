-- Leave prior admissions and their incoming capture references intact.
-- Only reservations above the original 4,000-write tranche need a supplement.
ALTER TABLE investment_history_admissions ADD COLUMN extra_reserved_writes INTEGER;

DROP TRIGGER investment_history_admission_limit;
CREATE TRIGGER investment_history_admission_limit BEFORE INSERT ON investment_history_admissions BEGIN
  SELECT RAISE(ABORT,'invalid investment history reservation')
  WHERE typeof(NEW.reserved_writes) <> 'integer' OR typeof(NEW.transaction_limit) <> 'integer'
    OR (NEW.extra_reserved_writes IS NOT NULL AND (
      NEW.reserved_writes <> 4000 OR typeof(NEW.extra_reserved_writes) <> 'integer'
      OR NEW.extra_reserved_writes NOT BETWEEN 1 AND 2000));
  SELECT RAISE(ABORT,'investment history daily capacity exhausted')
  WHERE (SELECT COUNT(*) FROM investment_history_admissions WHERE utc_day=NEW.utc_day)>=3;
  SELECT RAISE(ABORT,'investment history write capacity exhausted')
  WHERE NEW.reserved_writes + COALESCE(NEW.extra_reserved_writes,0) + COALESCE((
    SELECT SUM(COALESCE(c.write_cost_bound,a.reserved_writes+COALESCE(a.extra_reserved_writes,0)))
    FROM investment_history_admissions a LEFT JOIN investment_history_captures c ON c.admission_run_id=a.run_id
    WHERE a.utc_day=NEW.utc_day),0)>12000;
  SELECT RAISE(ABORT,'investment history admission scope mismatch') WHERE NOT EXISTS(
    SELECT 1 FROM investment_connections c WHERE c.id=NEW.connection_id AND c.household_id=NEW.household_id);
END;

DROP TRIGGER investment_history_capture_scope;
CREATE TRIGGER investment_history_capture_scope BEFORE INSERT ON investment_history_captures BEGIN
  SELECT RAISE(ABORT,'investment history reservation mismatch') WHERE NEW.admission_run_id IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM investment_history_admissions a WHERE a.run_id=NEW.admission_run_id
      AND a.connection_id=NEW.connection_id AND a.household_id=NEW.household_id
      AND a.reserved_writes+COALESCE(a.extra_reserved_writes,0)>=NEW.write_cost_bound);
  SELECT RAISE(ABORT,'investment history evidence scope mismatch') WHERE NOT EXISTS(
    SELECT 1 FROM holding_import_connections c WHERE c.import_id=NEW.import_id
      AND c.connection_id=NEW.connection_id AND c.household_id=NEW.household_id);
END;

CREATE INDEX portfolio_watch_checks_day_idx ON portfolio_watch_checks(requested_at);
