import express from 'express';
import {
  createLogger,
  requireInternalAuth,
  securityHeaders,
  validateSecuritySecrets,
} from '@notification-gateway/shared';
import { config } from './config/env.js';
import callbackLogRoutes from './routes/callbackLogRoutes.js';
import { errorHandler } from './middlewares/errorHandler.js';
import { startStatusWorker, stopStatusWorker } from './workers/statusWorker.js';
import { flushPendingWebhooks, startWebhookWorker, stopWebhookWorker } from './services/webhookService.js';
import { reconcileStuckQueuedLogs } from './repositories/callbackLogRepository.js';

const logger = createLogger('callback-log-service');
validateSecuritySecrets({ requireJwt: false, requireAes: true, requireInternal: true, logger });

const app = express();
app.disable('x-powered-by');
app.use(securityHeaders());
app.use(express.json({ limit: '1mb' }));

app.get('/health', (_req, res) =>
  res.json({ status: 'ok', service: 'callback-log-service', timestamp: new Date().toISOString() })
);

app.use(requireInternalAuth());

app.use((req, _res, next) => {
  if (req.headers['x-user-id']) {
    req.user = { userId: req.headers['x-user-id'], role: req.headers['x-user-role'] || 'user' };
  }
  next();
});

app.use('/', callbackLogRoutes);
app.use(errorHandler);

startStatusWorker(config.redis);
startWebhookWorker(config.redis);

const STUCK_THRESHOLD_MINUTES = Math.max(5, parseInt(process.env.STUCK_QUEUE_THRESHOLD_MINUTES || '15', 10) || 15);
const reconciliationTimer = setInterval(async () => {
  try {
    const count = await reconcileStuckQueuedLogs(STUCK_THRESHOLD_MINUTES);
    if (count > 0) {
      logger.warn({ count, thresholdMinutes: STUCK_THRESHOLD_MINUTES }, 'Auto-reconciled stuck QUEUED notification logs');
    }
  } catch (err) {
    logger.warn({ err: err.message }, 'Stuck QUEUED reconciliation sweep failed');
  }
}, 5 * 60 * 1000);
reconciliationTimer.unref();

const server = app.listen(config.port, () => {
  logger.info(`Callback & Log Service running on http://localhost:${config.port}`);
});

async function gracefulShutdown(signal) {
  logger.info({ signal }, 'Shutting down Callback & Log Service gracefully...');
  clearInterval(reconciliationTimer);
  server.close(async () => {
    try {
      await flushPendingWebhooks();
      await stopWebhookWorker();
      await stopStatusWorker();
      logger.info('Callback & Log Service shutdown complete');
      process.exit(0);
    } catch (err) {
      logger.error({ err: err.message }, 'Error during graceful shutdown');
      process.exit(1);
    }
  });
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
