import express from 'express';
import cors from 'cors';
import { createLogger, securityHeaders, validateSecuritySecrets } from '@notification-gateway/shared';
import { config } from './config/env.js';
import { createCorsOptions } from './config/cors.js';
import { apiKeyAuth, jwtAuth, roleCheck } from './middlewares/auth.js';
import { authRateLimit } from './middlewares/authRateLimit.js';
import { createCsrfGuard } from './middlewares/csrfGuard.js';
import { errorHandler } from './middlewares/errorHandler.js';
import { forwardProxyRequest } from './services/proxyService.js';
import { getClusterHealth, getQueueMetrics } from './services/infraMonitorService.js';

const logger = createLogger('gateway-service');
validateSecuritySecrets({ requireAes: false, requireJwt: true, requireInternal: true, logger });

function parseTrustProxy(raw) {
  if (raw === undefined || raw === null || raw === '') return 1;
  const val = String(raw).trim().toLowerCase();
  if (val === 'false' || val === '0') return false;
  if (val === 'true') return true;
  const num = Number(val);
  return Number.isInteger(num) && num >= 0 ? num : val;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));

const SERVICES = {
  AUTH: process.env.AUTH_SERVICE_URL || 'http://localhost:3002',
  CLIENT: process.env.CLIENT_SERVICE_URL || 'http://localhost:3003',
  NOTIFICATION: process.env.NOTIFICATION_SERVICE_URL || 'http://localhost:3004',
  CALLBACK_LOG: process.env.CALLBACK_LOG_SERVICE_URL || 'http://localhost:3005',
  DISPATCH: process.env.DISPATCH_SERVICE_URL || 'http://localhost:3006'
};

const corsOptions = createCorsOptions(config);

app.use(securityHeaders());
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(createCsrfGuard(config));
app.use(express.json({ limit: '1mb' }));

app.get('/health', (_req, res) =>
  res.json({ status: 'ok', service: 'gateway-service', timestamp: new Date().toISOString() })
);

const PUBLIC_AUTH_PATHS = new Set([
  '/v1/auth/login',
  '/v1/auth/register',
  '/v1/auth/refresh',
  '/v1/auth/mfa/verify-login',
]);

// Tabel routing terpusat untuk meneruskan request ke microservice terkait.
const ROUTE_TABLE = [
  ['post', '/v1/auth/login', [], 'AUTH', '/auth/login'],
  ['post', '/v1/auth/register', [], 'AUTH', '/auth/register'],
  ['post', '/v1/auth/refresh', [], 'AUTH', '/auth/refresh'],
  ['post', '/v1/auth/mfa/verify-login', [], 'AUTH', '/auth/mfa/verify-login'],
  ['post', '/v1/auth/logout', [], 'AUTH', '/auth/logout'],
  ['get', '/v1/auth/mfa/status', [], 'AUTH', '/auth/mfa/status'],
  ['post', '/v1/auth/mfa/setup', [], 'AUTH', '/auth/mfa/setup'],
  ['post', '/v1/auth/mfa/enable', [], 'AUTH', '/auth/mfa/enable'],
  ['post', '/v1/auth/mfa/disable', [], 'AUTH', '/auth/mfa/disable'],

  ['get', '/v1/auth/users', ['admin'], 'AUTH', '/auth/users'],
  ['post', '/v1/auth/users', ['admin'], 'AUTH', '/auth/users'],
  ['put', '/v1/auth/users/:id/status', ['admin'], 'AUTH', (req) => `/auth/users/${req.params.id}/status`],
  ['put', '/v1/auth/users/:id', ['admin'], 'AUTH', (req) => `/auth/users/${req.params.id}`],
  ['delete', '/v1/auth/users/:id', ['admin'], 'AUTH', (req) => `/auth/users/${req.params.id}`],

  ['get', '/v1/clients/projects', [], 'CLIENT', '/clients/projects'],
  ['get', '/v1/clients/projects/:id', [], 'CLIENT', (req) => `/clients/projects/${req.params.id}`],
  ['post', '/v1/clients/projects', [], 'CLIENT', '/clients/projects'],
  ['post', '/v1/clients/projects/:id/approve', ['admin'], 'CLIENT', (req) => `/clients/projects/${req.params.id}/approve`],
  ['put', '/v1/clients/projects/:id', [], 'CLIENT', (req) => `/clients/projects/${req.params.id}`],
  ['delete', '/v1/clients/projects/:id', [], 'CLIENT', (req) => `/clients/projects/${req.params.id}`],
  ['get', '/v1/clients/projects/:projectId/webhook-health', [], 'CLIENT', (req) => `/clients/projects/${req.params.projectId}/webhook-health`],

  ['get', '/v1/clients/api-keys', [], 'CLIENT', '/clients/api-keys'],
  ['post', '/v1/clients/api-keys', [], 'CLIENT', '/clients/api-keys'],
  ['post', '/v1/clients/api-keys/:id/regenerate', [], 'CLIENT', (req) => `/clients/api-keys/${req.params.id}/regenerate`],
  ['put', '/v1/clients/api-keys/:id/deactivate', [], 'CLIENT', (req) => `/clients/api-keys/${req.params.id}/deactivate`],
  ['put', '/v1/clients/api-keys/:id', [], 'CLIENT', (req) => `/clients/api-keys/${req.params.id}`],
  ['delete', '/v1/clients/api-keys/:id', [], 'CLIENT', (req) => `/clients/api-keys/${req.params.id}`],

  ['get', '/v1/clients/templates', [], 'CLIENT', '/clients/templates'],
  ['post', '/v1/clients/templates', [], 'CLIENT', '/clients/templates'],
  ['put', '/v1/clients/templates/:id', [], 'CLIENT', (req) => `/clients/templates/${req.params.id}`],
  ['delete', '/v1/clients/templates/:id', [], 'CLIENT', (req) => `/clients/templates/${req.params.id}`],

  ['get', '/v1/admin/clients', ['admin'], 'CLIENT', '/clients/admin/clients'],
  ['get', '/v1/admin/clients/:id', ['admin'], 'CLIENT', (req) => `/clients/admin/clients/${req.params.id}`],

  ['get', '/v1/clients/vendors', ['admin'], 'CLIENT', '/clients/vendors'],
  ['post', '/v1/clients/vendors', ['admin'], 'CLIENT', '/clients/vendors'],
  ['put', '/v1/clients/vendors/:id', ['admin'], 'CLIENT', (req) => `/clients/vendors/${req.params.id}`],
  ['delete', '/v1/clients/vendors/:id', ['admin'], 'CLIENT', (req) => `/clients/vendors/${req.params.id}`],

  ['get', '/v1/clients/wa-session', [], 'DISPATCH', '/wa-session'],
  ['post', '/v1/clients/wa-session/connect', [], 'DISPATCH', '/wa-session/connect'],
  ['post', '/v1/clients/wa-session/reset', [], 'DISPATCH', '/wa-session/reset'],

  ['get', '/v1/admin/wa-sessions', ['admin'], 'DISPATCH', '/wa-sessions'],
  ['post', '/v1/admin/wa-sessions/:projectId/disconnect', ['admin'], 'DISPATCH', (req) => `/wa-sessions/${req.params.projectId}/disconnect`],

  ['get', '/v1/logs', [], 'CALLBACK_LOG', '/logs'],
  ['get', '/v1/statistics', [], 'CALLBACK_LOG', '/statistics'],

  ['get', '/v1/suppressions', ['admin'], 'CALLBACK_LOG', '/suppressions'],
  ['post', '/v1/suppressions', ['admin'], 'CALLBACK_LOG', '/suppressions'],
  ['delete', '/v1/suppressions/:id', ['admin'], 'CALLBACK_LOG', (req) => `/suppressions/${req.params.id}`],

  ['get', '/v1/admin/audit-logs', ['admin'], 'CALLBACK_LOG', '/audit-logs'],
  ['get', '/v1/admin/security-alerts', ['admin'], 'CALLBACK_LOG', '/security-alerts'],

  ['get', '/v1/webhooks/logs', [], 'CALLBACK_LOG', '/webhooks/logs'],
  ['post', '/v1/webhooks/logs/:id/replay', [], 'CALLBACK_LOG', (req) => `/webhooks/logs/${req.params.id}/replay`],
];

for (const [method, path, roles, serviceKey, target] of ROUTE_TABLE) {
  const middlewares = PUBLIC_AUTH_PATHS.has(path)
    ? [authRateLimit]
    : [jwtAuth, ...(roles.length ? [roleCheck(roles)] : [])];
  app[method](path, ...middlewares, (req, res) => {
    const targetPath = typeof target === 'function' ? target(req) : target;
    return forwardProxyRequest(`${SERVICES[serviceKey]}${targetPath}`, req, res);
  });
}

// Endpoint pengiriman notifikasi dan verifikasi koneksi API Key.
app.post('/v1/notifications/send', apiKeyAuth, (req, res) =>
  forwardProxyRequest(`${SERVICES.NOTIFICATION}/notifications/process`, req, res)
);
app.post('/v1/notifications/broadcast', apiKeyAuth, (req, res) =>
  forwardProxyRequest(`${SERVICES.NOTIFICATION}/notifications/broadcast`, req, res)
);

app.get('/v1/notifications/ping', apiKeyAuth, (req, res) => {
  return res.json({
    success: true,
    data: {
      status: 'connected',
      message: 'Koneksi ke Notification Gateway berhasil diverifikasi.',
      project: {
        id: req.project.id,
        name: req.project.name,
        slug: req.project.slug,
      },
      environment: req.environment,
      rateLimitPerMin: req.project.rate_limit_per_min,
      dailyQuota: req.project.daily_quota,
      keyPrefix: req.apiKeyRecord.key_prefix,
      keyPreview: req.apiKeyRecord.key_preview,
      timestamp: new Date().toISOString()
    }
  });
});

app.get('/v1/admin/cluster-health', jwtAuth, roleCheck(['admin']), async (_req, res) => {
  const data = await getClusterHealth(SERVICES, config);
  return res.json({ success: true, data });
});

app.get('/v1/admin/queue-metrics', jwtAuth, roleCheck(['admin']), async (_req, res) => {
  const data = await getQueueMetrics(config);
  return res.json({ success: true, data });
});

app.use(errorHandler);

app.listen(config.port, () => {
  logger.info(`Gateway Service running on http://localhost:${config.port}`);
});
