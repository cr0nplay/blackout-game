-- Receipt keys protect author access; older anonymous reports remain admin-only.
ALTER TABLE feedback ADD COLUMN receipt_hash TEXT;
ALTER TABLE feedback ADD COLUMN reply TEXT NOT NULL DEFAULT '' CHECK(length(reply) <= 2000);
ALTER TABLE feedback ADD COLUMN replied_at INTEGER;
