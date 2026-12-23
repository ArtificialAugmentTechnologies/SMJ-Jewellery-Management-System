-- Migration 0009: wholesale bill balances carried in pure silver.
--
-- When a shopkeeper / line member pays only part of a wholesale bill, the unpaid rupees are converted
-- at the bill's silver rate (pure grams = balance / rate) and added to their silver account as a
-- 'bill' debit linked to the invoice. The invoice records that balance as a payment of method
-- 'silver_account', so it is not also counted as rupees outstanding (no double counting).

ALTER TABLE silver_ledger
    ADD COLUMN invoice_id INTEGER REFERENCES invoices (id) ON DELETE RESTRICT;
CREATE INDEX silver_ledger_invoice_idx ON silver_ledger (invoice_id);

ALTER TABLE silver_ledger DROP CONSTRAINT silver_ledger_type_chk;
ALTER TABLE silver_ledger DROP CONSTRAINT silver_ledger_cash_chk;
ALTER TABLE silver_ledger DROP CONSTRAINT silver_ledger_weight_chk;
ALTER TABLE silver_ledger
    ADD CONSTRAINT silver_ledger_type_chk   CHECK (entry_type IN ('purchase', 'issue', 'bill', 'cash', 'return', 'product_return')),
    ADD CONSTRAINT silver_ledger_cash_chk   CHECK (entry_type NOT IN ('cash', 'bill') OR (amount > 0 AND silver_rate > 0)),
    ADD CONSTRAINT silver_ledger_weight_chk CHECK (entry_type IN ('cash', 'bill') OR (gross_weight IS NOT NULL AND touch IS NOT NULL)),
    ADD CONSTRAINT silver_ledger_bill_chk   CHECK (entry_type <> 'bill' OR invoice_id IS NOT NULL);

ALTER TABLE payments DROP CONSTRAINT payments_method_chk;
ALTER TABLE payments
    ADD CONSTRAINT payments_method_chk CHECK (payment_method IN ('cash', 'card', 'upi', 'bank_transfer', 'cheque', 'other', 'silver_account'));
