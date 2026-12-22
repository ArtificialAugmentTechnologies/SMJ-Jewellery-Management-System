-- Migration 0018: remember whether the admin entered the gold rate on a rate update.
--
-- Gold is optional on an update: left blank, the previous gold rate is carried forward so billing
-- still has one, and gold_entered is false so the screens show "—" instead of the carried value.
-- Rows already saved count as entered.

ALTER TABLE gold_rates ADD COLUMN gold_entered BOOLEAN NOT NULL DEFAULT true;
