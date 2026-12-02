import express from 'express';
import { config } from './config/env.js';
import authRoutes from './routes/authRoutes.js';
import { errorHandler } from './middlewares/errorHandler.js';
import {
  createLogger,
  requireInternalAuth,
  securityHeaders,
  validateSecuritySecrets,
} from '@notification-gateway/shared';

const logger = createLogger('auth-service');
validateSecuritySecrets({ requireJwt: true, requireAes: true, requireInternal: true, logger });

const app = express();
app.disable('x-powered-by');
app.use(securityHeaders());
app.use(express.json({ limit: '1mb' }));

app.get('/health', (_req, res) =>
  res.json({ status: 'ok', service: 'auth-service', timestamp: new Date().toISOString() })
);

app.use(requireInternalAuth());

app.use((req, _res, next) => {
  if (req.headers['x-user-id']) {
    req.user = {
      userId: req.headers['x-user-id'],
      role: req.headers['x-user-role'] || 'user',
      tokenJti: req.headers['x-token-jti'] || null,
      tokenExp: req.headers['x-token-exp'] ? Number(req.headers['x-token-exp']) : null,
    };
  }
  next();
});

app.use('/auth', authRoutes);
app.use(errorHandler);

app.listen(config.port, () => {
  logger.info(`Auth Service running on http://localhost:${config.port}`);
});
