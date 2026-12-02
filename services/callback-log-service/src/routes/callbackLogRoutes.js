import express from 'express';
import * as callbackLogController from '../controllers/callbackLogController.js';
import * as suppressionController from '../controllers/suppressionController.js';
import * as auditLogController from '../controllers/auditLogController.js';

const router = express.Router();

// Rute riwayat log notifikasi, statistik pengiriman, suppression list, audit logs, dan security alerts.
router.get('/logs', callbackLogController.getLogs);
router.get('/statistics', callbackLogController.getStatistics);

router.get('/suppressions', suppressionController.listSuppressions);
router.post('/suppressions', suppressionController.createSuppression);
router.delete('/suppressions/:id', suppressionController.deleteSuppression);

router.get('/audit-logs', auditLogController.getAuditLogs);
router.get('/security-alerts', auditLogController.getSecurityAlerts);

router.get('/webhooks/logs', callbackLogController.getWebhookLogs);
router.post('/webhooks/logs/:id/replay', callbackLogController.replayWebhook);

export default router;
