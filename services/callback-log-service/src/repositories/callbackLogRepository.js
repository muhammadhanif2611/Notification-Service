import { supabase } from '@notification-gateway/database';

// Repository akses database untuk log notifikasi, statistik, webhook log, dan suppression list.
export async function updateLogStatus(messageId, statusData) {
  const { error } = await supabase
    .from('notification_logs')
    .update(statusData)
    .eq('message_id', messageId);
  if (error) throw error;
}

export async function findProjectWebhook(projectId) {
  const { data, error } = await supabase
    .from('projects')
    .select('webhook_url, webhook_secret, webhook_events')
    .eq('id', projectId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function findOwnedProjectIds(ownerId) {
  if (!ownerId) return [];
  const { data, error } = await supabase
    .from('projects')
    .select('id')
    .eq('owner_id', ownerId);
  if (error) throw error;
  return (data || []).map((p) => p.id);
}

export async function findRecentLogs({ projectId = null, projectIds = null, channel = null, statuses = null, limit = 100, page = 1 } = {}) {
  if (Array.isArray(projectIds) && projectIds.length === 0) return [];

  let query = supabase
    .from('notification_logs')
    .select('*, projects(name, slug)')
    .order('created_at', { ascending: false });

  if (projectId) query = query.eq('project_id', projectId);
  else if (Array.isArray(projectIds)) query = query.in('project_id', projectIds);
  if (channel) query = query.eq('channel', channel);
  if (statuses?.length) query = query.in('status', statuses);

  const offset = (page - 1) * limit;
  query = query.range(offset, offset + limit - 1);

  const { data, error } = await query;
  if (error) throw error;
  return data;
}

export async function findLogStats(projectId = null) {
  const { data, error } = await supabase.rpc('get_notification_log_stats', {
    p_project_id: projectId || null
  });
  if (error) throw error;
  return data;
}

export async function findLogIdByMessageId(messageId) {
  const { data, error } = await supabase
    .from('notification_logs')
    .select('id')
    .eq('message_id', messageId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function insertWebhookLog({ notificationId = null, messageId = null, webhookUrl, payloadSent, signature, httpStatus = null, deliveredAt = null }) {
  const { error } = await supabase
    .from('webhooks_log')
    .insert({
      notification_id: notificationId,
      message_id: messageId,
      webhook_url: webhookUrl,
      payload_sent: payloadSent,
      signature,
      http_status: httpStatus,
      delivered_at: deliveredAt
    });
  if (error) throw error;
}

const SENT_STATUSES = ['SENT', 'DELIVERED', 'READ'];
const QUEUED_STATUSES = ['PENDING', 'QUEUED', 'PROCESSING'];

export async function findDailyTrend(projectId = null, days = 7) {
  const { data, error } = await supabase.rpc('get_notification_daily_trend', {
    p_project_id: projectId || null,
    p_days: days
  });
  if (error) throw error;

  const hasActivity = data?.some(
    (r) => Number(r.delivered) > 0 || Number(r.queued) > 0 || Number(r.failed) > 0
  );
  if (hasActivity) return data;

  let latestQuery = supabase
    .from('notification_logs')
    .select('created_at')
    .order('created_at', { ascending: false })
    .limit(1);
  if (projectId) latestQuery = latestQuery.eq('project_id', projectId);

  const { data: latestRows } = await latestQuery;
  if (!latestRows?.length) return data || [];

  const endDayStr = new Date(latestRows[0].created_at).toISOString().slice(0, 10);
  const endDate = new Date(`${endDayStr}T23:59:59.999Z`);
  const startDate = new Date(endDate.getTime() - (days - 1) * 86400000);
  const startIso = `${startDate.toISOString().slice(0, 10)}T00:00:00.000Z`;

  let logsQuery = supabase
    .from('notification_logs')
    .select('created_at, status')
    .gte('created_at', startIso)
    .lte('created_at', endDate.toISOString());
  if (projectId) logsQuery = logsQuery.eq('project_id', projectId);

  const { data: logs } = await logsQuery;
  const buckets = new Map();
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(endDate.getTime() - i * 86400000).toISOString().slice(0, 10);
    buckets.set(d, { day: d, delivered: 0, queued: 0, failed: 0 });
  }

  for (const row of logs || []) {
    const dayKey = new Date(row.created_at).toISOString().slice(0, 10);
    const bucket = buckets.get(dayKey);
    if (!bucket) continue;
    if (SENT_STATUSES.includes(row.status)) bucket.delivered += 1;
    else if (QUEUED_STATUSES.includes(row.status)) bucket.queued += 1;
    else if (row.status === 'FAILED') bucket.failed += 1;
  }

  return Array.from(buckets.values());
}

export async function findChannelBreakdown(projectId = null) {
  const { data, error } = await supabase.rpc('get_notification_channel_breakdown', {
    p_project_id: projectId || null
  });
  if (error) throw error;
  return data;
}

function computeAvgLatencyMs(rows) {
  if (!rows?.length) return 0;
  let validCount = 0;
  const totalMs = rows.reduce((sum, row) => {
    const diff = new Date(row.sent_at) - new Date(row.created_at);
    if (diff >= 0) {
      validCount += 1;
      return sum + diff;
    }
    return sum;
  }, 0);
  return validCount > 0 ? Math.round(totalMs / validCount) : 0;
}

export async function findAvgLatency(projectId = null, days = 7) {
  const since = new Date(Date.now() - days * 86400000).toISOString();
  let query = supabase
    .from('notification_logs')
    .select('created_at, sent_at')
    .not('sent_at', 'is', null)
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(200);

  if (projectId) query = query.eq('project_id', projectId);

  const { data, error } = await query;
  if (!error && data?.length) {
    return computeAvgLatencyMs(data);
  }

  let fallbackQuery = supabase
    .from('notification_logs')
    .select('created_at, sent_at')
    .not('sent_at', 'is', null)
    .order('created_at', { ascending: false })
    .limit(200);
  if (projectId) fallbackQuery = fallbackQuery.eq('project_id', projectId);

  const { data: fallbackData, error: fallbackError } = await fallbackQuery;
  if (fallbackError || !fallbackData?.length) return 0;
  return computeAvgLatencyMs(fallbackData);
}

export async function findSuppressions(channel = null) {
  let query = supabase.from('suppression_list').select('*').order('created_at', { ascending: false });
  if (channel && channel !== 'ALL') query = query.eq('channel', channel);
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

export async function findSuppressionById(id) {
  const { data, error } = await supabase
    .from('suppression_list').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
}

export async function insertSuppression({ contact, channel, reason, sourceLogId = null, notes = null }) {
  const { data, error } = await supabase
    .from('suppression_list')
    .upsert({ contact, channel, reason, source_log_id: sourceLogId, notes }, { onConflict: 'contact,channel' })
    .select().single();
  if (error) throw error;
  return data;
}

export async function deleteSuppression(id) {
  const { error } = await supabase.from('suppression_list').delete().eq('id', id);
  if (error) throw error;
}

const SECURITY_ALERT_ACTIONS = [
  'LOGIN_LOCKED',
  'MFA_LOCKED',
  'MFA_DISABLED',
  'ADMIN_SUSPEND_USER',
  'ADMIN_DELETE_USER',
  'CREATE_VENDOR',
  'UPDATE_VENDOR',
  'DELETE_VENDOR',
  'ADMIN_DISCONNECT_WA_SESSION',
];

export async function findAuditLogs({ action = null, limit = 50, page = 1 } = {}) {
  let query = supabase
    .from('audit_logs')
    .select('id, user_id, action, target_entity, detail, created_at, profiles(name, email, role)')
    .order('created_at', { ascending: false });

  if (action && action !== 'ALL') {
    query = query.eq('action', action);
  }

  const offset = (page - 1) * limit;
  query = query.range(offset, offset + limit - 1);

  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

export async function findSecurityAlerts(hours = 24) {
  const since = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  const { data, error } = await supabase
    .from('audit_logs')
    .select('id, user_id, action, target_entity, detail, created_at, profiles(name, email)')
    .in('action', SECURITY_ALERT_ACTIONS)
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) throw error;
  const rows = data || [];
  const counts = {
    lockouts: rows.filter((r) => r.action === 'LOGIN_LOCKED' || r.action === 'MFA_LOCKED').length,
    vendorChanges: rows.filter((r) => ['CREATE_VENDOR', 'UPDATE_VENDOR', 'DELETE_VENDOR'].includes(r.action)).length,
    adminActions: rows.filter((r) => ['MFA_DISABLED', 'ADMIN_SUSPEND_USER', 'ADMIN_DELETE_USER', 'ADMIN_DISCONNECT_WA_SESSION'].includes(r.action)).length,
    totalAlerts: rows.length,
  };
  return { counts, recent: rows };
}

export async function findWebhookLogs({ projectId = null, projectIds = null, status = null, limit = 30, page = 1 } = {}) {
  if (Array.isArray(projectIds) && projectIds.length === 0) return [];

  let query = supabase
    .from('webhooks_log')
    .select('id, notification_id, message_id, webhook_url, payload_sent, http_status, delivered_at, created_at, notification_logs!inner(project_id)')
    .order('created_at', { ascending: false });

  if (projectId) query = query.eq('notification_logs.project_id', projectId);
  else if (Array.isArray(projectIds)) query = query.in('notification_logs.project_id', projectIds);

  if (status === 'failed') {
    query = query.or('http_status.is.null,http_status.lt.200,http_status.gte.300');
  } else if (status === 'delivered') {
    query = query.gte('http_status', 200).lt('http_status', 300);
  }

  const offset = (page - 1) * limit;
  query = query.range(offset, offset + limit - 1);

  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

export async function findWebhookLogById(id) {
  const { data, error } = await supabase
    .from('webhooks_log')
    .select('id, notification_id, message_id, webhook_url, payload_sent, http_status, delivered_at, created_at, notification_logs(project_id)')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Menandai pesan yang terjebak terlalu lama di status QUEUED menjadi FAILED (reconciliation)
 * akibat dual-write failure atau worker restart mendadak.
 * @param {number} [thresholdMinutes=15]
 * @returns {Promise<number>} Jumlah baris yang direkonsiliasi
 */
export async function reconcileStuckQueuedLogs(thresholdMinutes = 15) {
  const safeMinutes = Math.max(1, Number(thresholdMinutes) || 15);
  const cutoffIso = new Date(Date.now() - safeMinutes * 60_000).toISOString();
  const { data, error } = await supabase
    .from('notification_logs')
    .update({
      status: 'FAILED',
      error_message: 'Notification timed out in queue (auto-reconciled)'
    })
    .eq('status', 'QUEUED')
    .lt('created_at', cutoffIso)
    .select('id');

  if (error) throw error;
  return (data || []).length;
}
