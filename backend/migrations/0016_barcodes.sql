-- Migration 0016: a barcode for every product, and stock taken out by scanning it.
--
-- * products.barcode is given by the database (SMJ00000001, SMJ00000002, ...), so a product gets one however
--   it is added. Products that already exist are numbered by this ALTER. One barcode per design.
-- * stock_movements.barcode holds the code that was scanned (reference_type 'scan').

CREATE SEQUENCE product_barcode_seq;

ALTER TABLE products
    ADD COLUMN barcode VARCHAR(20) NOT NULL DEFAULT ('SMJ' || lpad(nextval('product_barcode_seq')::text, 8, '0')),
    ADD CONSTRAINT products_barcode_key UNIQUE (barcode);

ALTER TABLE stock_movements
    ADD COLUMN barcode VARCHAR(20);
ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_ref_type_chk;
ALTER TABLE stock_movements
    ADD CONSTRAINT stock_movements_ref_type_chk CHECK (
        reference_type IS NULL OR reference_type IN ('stock_inward', 'distribution', 'invoice', 'adjustment', 'scan')
    );
