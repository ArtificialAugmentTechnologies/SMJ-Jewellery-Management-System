-- Migration 0014: optional GST on purchase bills (same rules as sales bills).
--   gst_amount = 3% of the value of the silver bought (pure 1 x rate).
--   It is added to balance_amount only; the pure silver balance is unchanged.

ALTER TABLE purchases
    ADD COLUMN gst_type       VARCHAR(10)    NOT NULL DEFAULT 'none',
    ADD COLUMN gst_rate       NUMERIC(5, 2)  NOT NULL DEFAULT 0,
    ADD COLUMN gst_amount     NUMERIC(14, 2) NOT NULL DEFAULT 0,
    ADD COLUMN seller_gstin   VARCHAR(15),
    ADD COLUMN supplier_gstin VARCHAR(15),
    ADD CONSTRAINT purchases_gst_type_chk CHECK (gst_type IN ('none', 'cgst_sgst', 'igst')),
    ADD CONSTRAINT purchases_gst_chk CHECK (gst_rate >= 0 AND gst_amount >= 0);
