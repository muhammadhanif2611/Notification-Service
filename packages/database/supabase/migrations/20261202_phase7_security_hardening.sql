-- Phase 7: Security Hardening (MFA/TOTP, API Key IP Whitelist, Encryption Key Versioning)
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS mfa_secret_encrypted TEXT,
  ADD COLUMN IF NOT EXISTS mfa_backup_codes JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.api_keys
  ADD COLUMN IF NOT EXISTS allowed_ips TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.vendors
  ADD COLUMN IF NOT EXISTS key_version VARCHAR(16) NOT NULL DEFAULT 'v1';
