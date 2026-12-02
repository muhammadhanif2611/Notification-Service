import express from 'express';
import { config } from './config/env.js';
import clientRoutes from './routes/clientRoutes.js';
import { errorHandler } from './middlewares/errorHandler.js';
import {
  createLogger,
  requireInternalAuth,
  securityHeaders,
  validateSecuritySecrets,
} from '@notification-gateway/shared';

const logger = createLogger('client-service');
validateSecuritySecrets({ requireJwt: false, requireAes: true, requireInternal: true, logger });

const app = express();
app.disable('x-powered-by');
app.use(securityHeaders());
app.use(express.json({ limit: '1mb' }));

app.get('/health', (_req, res) =>
  res.json({ status: 'ok', service: 'client-service', timestamp: new Date().toISOString() })
);

app.use(requireInternalAuth());

// Middleware: populasi req.user dari header yang di-forward gateway (x-user-id & x-user-role).
app.use((req, _res, next) => {
  if (req.headers['x-user-id']) {
    req.user = { userId: req.headers['x-user-id'], role: req.headers['x-user-role'] || 'user' };
  }
  next();
});

app.use('/clients', clientRoutes);
app.use(errorHandler);

app.listen(config.port, () => {
  logger.info(`Client Service running on http://localhost:${config.port}`);
});
