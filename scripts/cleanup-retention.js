#!/usr/bin/env node

import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, '..', '.env') });

const retentionDays = Math.max(1, parseInt(process.env.RETENTION_DAYS || '90', 10) || 90);

async function main() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment.');
    process.exit(1);
  }

  const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false } }
  );

  const { data, error } = await supabase.rpc('cleanup_expired_logs', {
    p_retention_days: retentionDays,
  });

  if (!error && Array.isArray(data) && data[0]) {
    console.log(
      `[retention] Cleaned logs older than ${retentionDays} days: webhooks=${data[0].deleted_webhooks}, notifications=${data[0].deleted_notifications}`
    );
    return;
  }

  // Fallback direct delete if Phase 8 RPC is not yet deployed
  const cutoffIso = new Date(Date.now() - retentionDays * 86400 * 1000).toISOString();
  const { error: whErr, count: whCount } = await supabase
    .from('webhooks_log')
    .delete({ count: 'exact' })
    .lt('created_at', cutoffIso);
  if (whErr) throw whErr;

  const { error: nlErr, count: nlCount } = await supabase
    .from('notification_logs')
    .delete({ count: 'exact' })
    .lt('created_at', cutoffIso);
  if (nlErr) throw nlErr;

  console.log(
    `[retention] Cleaned logs older than ${retentionDays} days (fallback): webhooks=${whCount ?? 0}, notifications=${nlCount ?? 0}`
  );
}

main().catch((err) => {
  console.error('[retention] Cleanup failed:', err.message);
  process.exit(1);
});
