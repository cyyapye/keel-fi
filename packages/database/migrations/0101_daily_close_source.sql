-- Existing observations came from the original personal Alpha Vantage feed.
ALTER TABLE exposure_market_observations ADD COLUMN source_url TEXT;
