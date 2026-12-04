-- Migration 0010: bill-based silver ledger with receipts.
--
-- A wholesale bill to a shopkeeper / line member (silver items) is a "silver bill":
--   * each line carries touch % and pure weight (pure = weight x quantity x touch / 100);
--   * the bill opens its own pure-silver balance (a 'bill' debit = sum of the lines' pure weight);
--   * later payments ('cash': amount / rate) and pure silver returns ('return': gross x touch / 100)
--     are linked to the bill (invoice_id) and each gets its own receipt number;
--   * the original bill is never edited; corrections are 'adjust_add' / 'adjust_less' entries made by
--     an administrator with a reason, kept in the history.

ALTER TABLE invoice_items
    ADD COLUMN touch       NUMERIC(5, 2),
    ADD COLUMN pure_weight NUMERIC(14, 4);
ALTER TABLE invoice_items
    ADD CONSTRAINT invoice_items_touch_chk CHECK (touch IS NULL OR (touch > 0 AND touch <= 100)),
    ADD CONSTRAINT invoice_items_pure_chk  CHECK (pure_weight IS NULL OR pure_weight >= 0);

ALTER TABLE silver_ledger
    ADD COLUMN receipt_number VARCHAR(30);
ALTER TABLE silver_ledger
    ADD CONSTRAINT silver_ledger_receipt_key UNIQUE (receipt_number);

ALTER TABLE silver_ledger DROP CONSTRAINT silver_ledger_type_chk;
ALTER TABLE silver_ledger DROP CONSTRAINT silver_ledger_cash_chk;
ALTER TABLE silver_ledger DROP CONSTRAINT silver_ledger_weight_chk;
ALTER TABLE silver_ledger
    ADD CONSTRAINT silver_ledger_type_chk   CHECK (entry_type IN ('purchase', 'issue', 'bill', 'adjust_add', 'cash', 'return', 'product_return', 'adjust_less')),
    ADD CONSTRAINT silver_ledger_cash_chk   CHECK (entry_type <> 'cash' OR (amount > 0 AND silver_rate > 0)),
    ADD CONSTRAINT silver_ledger_weight_chk CHECK (entry_type IN ('cash', 'bill', 'adjust_add', 'adjust_less') OR (gross_weight IS NOT NULL AND touch IS NOT NULL)),
    ADD CONSTRAINT silver_ledger_adjust_chk CHECK (entry_type NOT IN ('adjust_add', 'adjust_less') OR length(btrim(COALESCE(notes, ''))) > 0);

CREATE SEQUENCE silver_receipt_seq;
