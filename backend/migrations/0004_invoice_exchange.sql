-- Migration 0004: old items taken in exchange.
-- exchange_items: list of old items, each
--   { item_name, description, weight, less_weight, net_weight, touch, rate, amount }
--   net_weight = weight - less_weight; amount = net_weight x touch% x rate / 100.
-- exchange_amount: sum of those amounts, deducted from the bill, so the rule becomes:
--   grand_total = subtotal - discount + gst_amount - exchange_amount
-- Existing invoices get no exchange (0), so their totals are unchanged.

ALTER TABLE invoices
    ADD COLUMN exchange_items  JSONB          NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN exchange_amount NUMERIC(14, 2) NOT NULL DEFAULT 0;

ALTER TABLE invoices
    ADD CONSTRAINT invoices_exchange_chk CHECK (exchange_amount >= 0 AND jsonb_typeof(exchange_items) = 'array');

ALTER TABLE invoices DROP CONSTRAINT invoices_total_chk;
ALTER TABLE invoices
    ADD CONSTRAINT invoices_total_chk CHECK (grand_total = subtotal - discount + gst_amount - exchange_amount);
