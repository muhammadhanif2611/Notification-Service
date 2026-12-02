import * as callbackLogRepository from '../repositories/callbackLogRepository.js';
import { AppError } from '../middlewares/errorHandler.js';

// Kelompok status yang dipakai filter Riwayat Pesan.
const STATUS_GROUPS = {
  SENT: ['SENT', 'DELIVERED', 'READ'],
  DELIVERED: ['SENT', 'DELIVERED', 'READ'],
  QUEUED: ['PENDING', 'QUEUED', 'PROCESSING'],
  FAILED: ['FAILED']
};
const VALID_CHANNELS = ['WHATSAPP', 'EMAIL'];
const RANGE_DAYS = { '7d': 7, '14d': 14, '30d': 30 };

export async function resolveScopedProjectIds({ projectId = null, userId = null, userRole = 'user' }) {
  if (userRole === 'admin') {
    return { projectId, projectIds: null };
  }
  if (!userId) {
    throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');
  }
  const ownedIds = await callbackLogRepository.findOwnedProjectIds(userId);
  if (projectId) {
    if (!ownedIds.includes(projectId)) {
      throw new AppError('Access forbidden: You do not own this project.', 403, 'FORBIDDEN');
    }
    return { projectId, projectIds: [projectId] };
  }
  return { projectId: null, projectIds: ownedIds };
}

// Layanan riwayat log (dengan filter project, channel, status) dan statistik pengiriman.
export async function getRecentLogs({ projectId = null, channel = null, status = null, limit = 100, page = 1, userId = null, userRole = 'user' } = {}) {
  const scope = await resolveScopedProjectIds({ projectId, userId, userRole });
  const normalizedChannel = channel?.toUpperCase();
  return await callbackLogRepository.findRecentLogs({
    projectId: scope.projectId,
    projectIds: scope.projectIds,
    channel: VALID_CHANNELS.includes(normalizedChannel) ? normalizedChannel : null,
    statuses: STATUS_GROUPS[status?.toUpperCase()] || null,
    limit,
    page
  });
}

function emptyStats() {
  return {
    total: 0, sent: 0, failed: 0, pending: 0, whatsapp: 0, email: 0,
    total_sent: 0, delivered: 0, success_rate: 0, avg_latency_ms: 0,
    status_breakdown: {}, channel_breakdown: {}, daily_trend: []
  };
}

export async function getLogStatistics(projectId = null, range = '7d', { userId = null, userRole = 'user' } = {}) {
  const scope = await resolveScopedProjectIds({ projectId, userId, userRole });

  let targetProjectId = scope.projectId;
  if (userRole !== 'admin' && !targetProjectId) {
    if (!scope.projectIds || scope.projectIds.length === 0) {
      return emptyStats();
    }
    targetProjectId = scope.projectIds[0];
  }

  const days = RANGE_DAYS[range] || RANGE_DAYS['7d'];
  const [rows, trendRows, channelRows, avgLatencyMs] = await Promise.all([
    callbackLogRepository.findLogStats(targetProjectId),
    callbackLogRepository.findDailyTrend(targetProjectId, days),
    callbackLogRepository.findChannelBreakdown(targetProjectId),
    callbackLogRepository.findAvgLatency(targetProjectId, days)
  ]);

  const stats = {
    total: 0, sent: 0, failed: 0, pending: 0, whatsapp: 0, email: 0,
    total_sent: 0, delivered: 0, success_rate: 0, avg_latency_ms: avgLatencyMs,
    status_breakdown: {}, channel_breakdown: {}, daily_trend: []
  };

  for (const row of rows) {
    const count = Number(row.count) || 0;
    stats.total += count;
    if (STATUS_GROUPS.SENT.includes(row.status)) stats.sent += count;
    if (row.status === 'FAILED') stats.failed += count;
    if (STATUS_GROUPS.QUEUED.includes(row.status)) stats.pending += count;
    if (row.channel === 'WHATSAPP') stats.whatsapp += count;
    if (row.channel === 'EMAIL') stats.email += count;
    stats.status_breakdown[row.status] = (stats.status_breakdown[row.status] || 0) + count;
  }

  for (const row of channelRows) {
    stats.channel_breakdown[row.channel] = Number(row.count) || 0;
  }

  stats.total_sent = stats.sent;
  stats.delivered = stats.sent;
  stats.success_rate = stats.total > 0 ? Number(((stats.sent / stats.total) * 100).toFixed(1)) : 0;
  stats.daily_trend = trendRows.map((row) => ({
    date: row.day,
    delivered: Number(row.delivered) || 0,
    queued: Number(row.queued) || 0,
    failed: Number(row.failed) || 0
  }));

  return stats;
}
