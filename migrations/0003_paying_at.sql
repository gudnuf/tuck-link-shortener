-- When an order last moved to 'paying'. A wallet "unknown_order" answer may
-- return an uncertain order to 'reserved' only once a settle sent then can no
-- longer arrive (orders.UNKNOWN_GRACE_S).
ALTER TABLE orders ADD COLUMN paying_at INTEGER;
