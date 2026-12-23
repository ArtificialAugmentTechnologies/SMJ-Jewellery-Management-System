-- Migration 0012: silver rates kept exactly as entered per kilogram.
-- A rate per kg (e.g. Rs 1,78,575 / kg) is Rs 178.575 per gram, so the per-gram rate stored on silver
-- ledger entries needs 5 decimals (paise per kg / 1000) to value returned silver to the exact paisa.

ALTER TABLE silver_ledger ALTER COLUMN silver_rate TYPE NUMERIC(16, 5);
