-- Migration 025: an offer link can point at one delivery option (and sub-service) of its service.
ALTER TABLE offer_links ADD COLUMN IF NOT EXISTS option_slug VARCHAR(255);
ALTER TABLE offer_links ADD COLUMN IF NOT EXISTS sub_slug    VARCHAR(255);
