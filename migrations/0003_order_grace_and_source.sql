-- paying_at: when an order last moved to 'paying'. A wallet "unknown_order"
-- answer may return an uncertain order to 'reserved' only once a settle sent
-- then can no longer arrive (orders.UNKNOWN_GRACE_S).
ALTER TABLE orders ADD COLUMN paying_at INTEGER;

-- source: sha256 of the network source (client IP on the web, the pubkey for
-- the bot). The rate limit counts by source, so a cleared cookie, which makes
-- a new requester, does not reset it.
ALTER TABLE orders ADD COLUMN source TEXT NOT NULL DEFAULT '';
CREATE INDEX orders_source ON orders (source, created_at);
