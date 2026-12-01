-- Migration 0006: shop details printed on bills (name, address, phone, email, GSTIN),
-- editable from Settings. A single row (id = 1); until it is saved the app uses its built-in defaults.

CREATE TABLE store_settings (
    id          SMALLINT      PRIMARY KEY DEFAULT 1,
    name        VARCHAR(120)  NOT NULL,
    address     VARCHAR(300),
    phone       VARCHAR(20),
    email       VARCHAR(255),
    gstin       VARCHAR(15),
    updated_by  INTEGER       REFERENCES users (id) ON DELETE SET NULL,
    updated_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
    CONSTRAINT store_settings_single_row_chk CHECK (id = 1),
    CONSTRAINT store_settings_name_not_blank_chk CHECK (length(btrim(name)) > 0)
);
