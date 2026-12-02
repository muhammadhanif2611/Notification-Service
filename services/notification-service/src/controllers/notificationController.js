import * as notificationService from '../services/notificationService.js';

function parseScopesHeader(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// Controller pemrosesan pengiriman pesan tunggal dan broadcast berdasarkan konteks header dari Gateway.
export async function process(req, res, next) {
  try {
    const context = {
      body: req.body,
      project: { id: req.headers['x-project-id'] },
      environment: req.headers['x-environment'] ?? 'production',
      apiKeyPrefix: req.headers['x-api-key-prefix'] ?? 'ngw_prod_',
      apiKeyScopes: parseScopesHeader(req.headers['x-api-key-scopes']),
      idempotencyKey: req.headers['idempotency-key'] ?? null,
    };
    const data = await notificationService.processNotification(context);
    return res.status(202).json({ success: true, data });
  } catch (err) { next(err); }
}

export async function broadcast(req, res, next) {
  try {
    const { channel, recipients, templateCode, body, subject, variables, recipientVariables, priority, redactBody } = req.body;
    const isSandbox = req.headers['x-environment'] === 'sandbox' || req.headers['x-api-key-prefix'] === 'ngw_sand_';
    const data = await notificationService.processBroadcast({
      channel,
      recipients,
      templateCode,
      body,
      subject,
      variables,
      recipientVariables,
      priority,
      redactBody,
      project: { id: req.headers['x-project-id'] },
      isSandbox,
      apiKeyScopes: parseScopesHeader(req.headers['x-api-key-scopes']),
      idempotencyKey: req.headers['idempotency-key'] ?? null,
    });
    return res.status(202).json({ success: true, data });
  } catch (err) { next(err); }
}
