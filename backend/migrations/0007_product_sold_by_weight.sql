-- Migration 0007: products sold by weight.
-- stock_unit 'piece' (default): stock is counted in pieces (quantity); weight = weight of one piece.
-- stock_unit 'gram': stock is a weight in grams (stock_weight), e.g. 750 g of chain sold by the gram;
--                    a bill of 1 g takes 1 g off. purchase_price is then the price per gram.

ALTER TABLE products
    ADD COLUMN stock_unit   VARCHAR(10)    NOT NULL DEFAULT 'piece',
    ADD COLUMN stock_weight NUMERIC(12, 3) NOT NULL DEFAULT 0;

ALTER TABLE products
    ADD CONSTRAINT products_stock_unit_chk   CHECK (stock_unit IN ('piece', 'gram')),
    ADD CONSTRAINT products_stock_weight_chk CHECK (stock_weight >= 0);
