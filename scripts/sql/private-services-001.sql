-- Private services (15.12.2026, Yair): a service only chosen customers may see and book.
-- JSON array of customer ids; NULL = a normal service. Private services are saved with is_visible=false.
ALTER TABLE services ADD COLUMN IF NOT EXISTS private_customer_ids TEXT;
