-- Migration 0003: GST type and GST numbers on invoices.
-- gst_type: 'none' | 'cgst_sgst' (Tamil Nadu customer, split half/half) | 'igst' (other state, single tax).
-- seller_gstin / customer_gstin: optional 15-character GSTINs printed on the bill.
-- Existing GST bills were CGST + SGST; bills without GST become 'none'.

ALTER TABLE invoices
    ADD COLUMN gst_type       VARCHAR(10) NOT NULL DEFAULT 'none',
    ADD COLUMN seller_gstin   VARCHAR(15),
    ADD COLUMN customer_gstin VARCHAR(15);

UPDATE invoices SET gst_type = 'cgst_sgst' WHERE gst_rate > 0;

ALTER TABLE invoices
    ADD CONSTRAINT invoices_gst_type_chk CHECK (
        gst_type IN ('none', 'cgst_sgst', 'igst')
        AND ((gst_type = 'none') = (gst_rate = 0))
    );
