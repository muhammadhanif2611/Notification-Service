import * as callbackLogRepository from '../repositories/callbackLogRepository.js';

export async function getAuditLogs(req, res, next) {
  try {
    const action = req.query.action ? String(req.query.action).trim() : null;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);

    const data = await callbackLogRepository.findAuditLogs({ action, limit, page });
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

export async function getSecurityAlerts(req, res, next) {
  try {
    const hours = Math.min(Math.max(parseInt(req.query.hours, 10) || 24, 1), 168);
    const data = await callbackLogRepository.findSecurityAlerts(hours);
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}
