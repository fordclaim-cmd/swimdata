ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS consent_text       TEXT,
  ADD COLUMN IF NOT EXISTS consent_timestamp  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS consent_source_url TEXT,
  ADD COLUMN IF NOT EXISTS consent_ip         TEXT,
  ADD COLUMN IF NOT EXISTS consent_user_agent TEXT,
  ADD COLUMN IF NOT EXISTS consent_method     TEXT;