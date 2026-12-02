import * as callbackLogService from '../services/callbackLogService.js';
import * as webhookService from '../services/webhookService.js';

function getUserContext(req) {
  return {
    userId: req.user?.userId ?? req.headers['x-user-id'] ?? null,
    userRole: req.user?.role ?? req.headers['x-user-role'] ?? 'user',
  };
}

// Controller riwayat log notifikasi dan statistik pengiriman.
export async function getLogs(req, res, next) {
  try {
    const { projectId, channel, status, limit = 100, page = 1 } = req.query;
    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
    const parsedPage = Math.max(parseInt(page, 10) || 1, 1);
    const { userId, userRole } = getUserContext(req);

    const data = await callbackLogService.getRecentLogs({
      projectId: projectId || null,
      channel: channel || null,
      status: status || null,
      limit: parsedLimit,
      page: parsedPage,
      userId,
      userRole,
    });

    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

export async function getStatistics(req, res, next) {
  try {
    const { projectId, range = '7d' } = req.query;
    const { userId, userRole } = getUserContext(req);
    const stats = await callbackLogService.getLogStatistics(projectId || null, range, { userId, userRole });
    return res.json({ success: true, stats });
  } catch (err) {
    next(err);
  }
}

export async function getWebhookLogs(req, res, next) {
  try {
    const { projectId, status, limit = 30, page = 1 } = req.query;
    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 30, 1), 100);
    const parsedPage = Math.max(parseInt(page, 10) || 1, 1);
    const { userId, userRole } = getUserContext(req);

    const data = await webhookService.getWebhookDeliveryLogs({
      projectId: projectId || null,
      status: status || null,
      limit: parsedLimit,
      page: parsedPage,
      userId,
      userRole,
    });

    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

export async function replayWebhook(req, res, next) {
  try {
    const { userId, userRole } = getUserContext(req);
    const data = await webhookService.replayWebhookDelivery({
      webhookLogId: req.params.id,
      userId,
      userRole,
    });
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}
