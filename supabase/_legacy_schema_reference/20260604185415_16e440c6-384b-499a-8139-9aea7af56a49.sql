-- Enable citext for case-insensitive usernames
CREATE EXTENSION IF NOT EXISTS citext;

-- Add username column to profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS username citext;

-- Format constraint: 3-30 chars, lowercase letters/numbers/underscore (citext makes it case-insensitive)
ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_username_format;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_username_format
  CHECK (username IS NULL OR username ~ '^[A-Za-z0-9_]{3,30}$');

-- Unique index (case-insensitive thanks to citext)
CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_unique
  ON public.profiles (username)
  WHERE username IS NOT NULL;
