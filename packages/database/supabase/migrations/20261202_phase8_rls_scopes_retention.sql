-- Phase 8: Row Level Security (RLS), API Key Scopes & Expiry, and Data Retention RPC

-- 1. Enable Row Level Security (default-deny for anon; service_role bypasses RLS automatically)
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhooks_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppression_list ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON public.profiles, public.audit_logs, public.projects, public.api_keys,
      public.templates, public.vendors, public.notification_logs, public.webhooks_log,
      public.suppression_list FROM anon;
  END IF;
END $$;

-- 2. API Key Scopes & Expiration
ALTER TABLE public.api_keys
  ADD COLUMN IF NOT EXISTS scopes TEXT[] NOT NULL DEFAULT ARRAY['whatsapp:send', 'email:send', 'broadcast'],
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_api_keys_expires_at ON public.api_keys(expires_at);

-- 3. Data Retention Cleanup RPC (default 90 days)
CREATE OR REPLACE FUNCTION public.cleanup_expired_logs(p_retention_days INT DEFAULT 90)
RETURNS TABLE(deleted_webhooks BIGINT, deleted_notifications BIGINT)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_cutoff TIMESTAMPTZ := NOW() - make_interval(days => GREATEST(1, p_retention_days));
  v_wh BIGINT := 0;
  v_nl BIGINT := 0;
BEGIN
  DELETE FROM public.webhooks_log WHERE created_at < v_cutoff;
  GET DIAGNOSTICS v_wh = ROW_COUNT;

  DELETE FROM public.notification_logs WHERE created_at < v_cutoff;
  GET DIAGNOSTICS v_nl = ROW_COUNT;

  RETURN QUERY SELECT v_wh, v_nl;
END;
$$;
