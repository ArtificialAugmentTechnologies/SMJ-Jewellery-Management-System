-- Migration 0011: parent / child silver bills and raw silver stock.
--
-- * A child bill is an invoice linked to its parent silver bill (parent_invoice_id). It may take more
--   silver / products (section A, its own lines) and record returns (section B: pure silver, cash or
--   products, as silver_ledger credits linked to the child bill).
-- * Every silver ledger entry now also carries a rupee amount, so a bill group keeps two balances:
--   pure silver (grams) and rupees. Returned silver is valued at the day's rate (amount = pure x rate).
-- * 'Bullion' is a product category for raw silver kept in grams (silver given / returned by weight).

ALTER TABLE invoices
    ADD COLUMN parent_invoice_id INTEGER REFERENCES invoices (id) ON DELETE RESTRICT;
CREATE INDEX invoices_parent_idx ON invoices (parent_invoice_id);

ALTER TABLE products DROP CONSTRAINT products_category_chk;
ALTER TABLE products
    ADD CONSTRAINT products_category_chk CHECK (category IN ('Tumbler', 'Chain', 'Anklet', 'Ring', 'Bullion'));
ALTER TABLE invoice_items DROP CONSTRAINT invoice_items_category_chk;
ALTER TABLE invoice_items
    ADD CONSTRAINT invoice_items_category_chk CHECK (category IN ('Tumbler', 'Chain', 'Anklet', 'Ring', 'Bullion'));

-- An adjustment may correct the rupee balance only (pure weight 0).
ALTER TABLE silver_ledger DROP CONSTRAINT silver_ledger_pure_chk;
ALTER TABLE silver_ledger
    ADD CONSTRAINT silver_ledger_pure_chk CHECK (
        pure_weight > 0 OR (entry_type IN ('adjust_add', 'adjust_less') AND pure_weight = 0 AND amount > 0)
    );
