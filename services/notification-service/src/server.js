import express from 'express';
import { config } from './config/env.js';
import notificationRoutes from './routes/notificationRoutes.js';
import { errorHandler } from './middlewares/errorHandler.js';
import {
  createLogger,
  requireInternalAuth,
  securityHeaders,
  validateSecuritySecrets,
} from '@notification-gateway/shared';

const logger = createLogger('notification-service');
validateSecuritySecrets({ requireJwt: false, requireAes: false, requireInternal: true, logger });

const app = express();
app.disable('x-powered-by');
app.use(securityHeaders());
app.use(express.json({ limit: '1mb' }));

app.get('/health', (_req, res) =>
  res.json({ status: 'ok', service: 'notification-service', timestamp: new Date().toISOString() })
);

app.use(requireInternalAuth());

app.use('/notifications', notificationRoutes);
app.use(errorHandler);

app.listen(config.port, () => {
  logger.info(`Notification Service running on http://localhost:${config.port}`);
});
