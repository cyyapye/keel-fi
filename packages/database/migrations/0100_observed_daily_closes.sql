-- Market observations are independent of the verified share basis used for valuations.
CREATE TABLE exposure_market_observations (
  exposure_id TEXT NOT NULL REFERENCES exposure_market_listings(exposure_id),
  session_date TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  price_micros INTEGER NOT NULL CHECK(price_micros BETWEEN 1 AND 1000000000000),
  PRIMARY KEY(exposure_id, session_date, observed_at)
) WITHOUT ROWID;
CREATE TRIGGER exposure_market_observations_no_update BEFORE UPDATE ON exposure_market_observations
BEGIN SELECT RAISE(ABORT,'Immutable market observation'); END;
CREATE TRIGGER exposure_market_observations_no_delete BEFORE DELETE ON exposure_market_observations
BEGIN SELECT RAISE(ABORT,'Immutable market observation'); END;
