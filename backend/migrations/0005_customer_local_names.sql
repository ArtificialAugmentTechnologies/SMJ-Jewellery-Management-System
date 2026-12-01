-- Migration 0005: optional Tamil and Hindi spellings of a customer's name.
-- When empty, the app converts the English name automatically for the chosen language;
-- these columns hold a corrected spelling entered by staff.

ALTER TABLE customers
    ADD COLUMN name_ta VARCHAR(120),
    ADD COLUMN name_hi VARCHAR(120);
