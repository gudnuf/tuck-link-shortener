-- Phase 2 paid aliases (PLAN.md §9). A reserved alias is a links row with
-- status 'reserved': it holds the name but never redirects or lists.
ALTER TABLE links ADD COLUMN status TEXT NOT NULL DEFAULT 'active'
  CHECK (status IN ('active', 'reserved'));

CREATE TABLE orders (
  id           TEXT PRIMARY KEY,               -- ord_ + 26 base32; the wallet's idempotency key
  alias        TEXT NOT NULL,
  requester    TEXT NOT NULL,                  -- sha256 of the requester key, never the key
  state        TEXT NOT NULL CHECK (state IN
                 ('reserved', 'paying', 'uncertain', 'paid', 'active', 'expired')),
  created_at   INTEGER NOT NULL,               -- Unix seconds
  expires_at   INTEGER NOT NULL,               -- only a 'reserved' order expires
  price_sat    INTEGER NOT NULL CHECK (price_sat > 0),
  cap_hash     TEXT NOT NULL UNIQUE,           -- sha256 of the checkout capability
  failure      TEXT,                           -- last wallet failure code, shown while reserved
  received_sat INTEGER,                        -- settlement result, set once on 'paid'
  fee_sat      INTEGER,
  change_sat   INTEGER,
  settled_at   INTEGER
);

CREATE INDEX orders_ttl ON orders (state, expires_at);
CREATE INDEX orders_requester ON orders (requester, created_at);
CREATE INDEX orders_alias ON orders (alias, state);
