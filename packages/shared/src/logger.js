import pino from 'pino';

const IS_DEVELOPMENT_ENVIRONMENT = process.env.NODE_ENV !== 'production';

const REDACT_PATHS = [
  'password',
  'pass',
  'token',
  'refreshToken',
  'mfaToken',
  'apiKey',
  'rawApiKey',
  'secret',
  'webhookSecret',
  'authorization',
  'credentials',
  'body',
  '*.password',
  '*.pass',
  '*.token',
  '*.refreshToken',
  '*.apiKey',
  '*.secret',
  '*.webhookSecret',
  '*.authorization',
  '*.credentials',
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'req.headers["x-internal-secret"]',
  'req.headers.cookie',
];

// Inisialisasi logger pino terstruktur per service dengan redaksi data sensitif.
export function createLogger(serviceName) {
  return pino({
    name: serviceName,
    level: process.env.LOG_LEVEL || 'info',
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    ...(IS_DEVELOPMENT_ENVIRONMENT && {
      transport: {
        target: 'pino-pretty',
        options: { colorize: true, translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' },
      },
    }),
  });
}
