import { z } from 'zod';
import { CHANNELS, VENDOR_PROVIDERS } from './constants.js';
import { isValidIpOrCidr } from './ipWhitelist.js';

export const strongPasswordSchema = z.string()
  .min(8, 'Password minimal 8 karakter')
  .max(128, 'Password maksimal 128 karakter')
  .regex(/[a-z]/, 'Password harus mengandung minimal 1 huruf kecil')
  .regex(/[A-Z]/, 'Password harus mengandung minimal 1 huruf besar')
  .regex(/[0-9]/, 'Password harus mengandung minimal 1 angka')
  .regex(/[^A-Za-z0-9]/, 'Password harus mengandung minimal 1 karakter simbol');

export const loginSchema = z.object({
  email: z.string().trim().email('Format email tidak valid'),
  password: z.string().min(1, 'Password wajib diisi'),
});

// Registrasi publik: hanya menerima name, email, password (role selalu dipaksa 'user' di authService).
export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Nama minimal 2 karakter').max(100),
  email: z.string().trim().email('Format email tidak valid'),
  password: strongPasswordSchema,
});

export const adminCreateUserSchema = z.object({
  name: z.string().trim().min(2, 'Nama minimal 2 karakter').max(100),
  email: z.string().trim().email('Format email tidak valid'),
  password: strongPasswordSchema,
  role: z.enum(['admin', 'user']).default('user'),
});

export const adminUpdateUserSchema = z.object({
  name: z.string().trim().min(2, 'Nama minimal 2 karakter').max(100).optional(),
  email: z.string().trim().email('Format email tidak valid').optional(),
  role: z.enum(['admin', 'user']).optional(),
  password: strongPasswordSchema.optional(),
}).refine((data) => Object.keys(data).length > 0, {
  message: 'Minimal satu field harus diisi untuk update user',
});

export const allowedIpsSchema = z.array(
  z.string().trim().refine((val) => isValidIpOrCidr(val), {
    message: 'Format IP atau CIDR tidak valid (contoh: 203.0.113.10 atau 10.0.0.0/24)',
  })
).max(50, 'Maksimal 50 entri IP whitelist per API key');

export const API_KEY_SCOPES = ['whatsapp:send', 'email:send', 'broadcast'];
export const apiKeyScopesSchema = z.array(z.enum(API_KEY_SCOPES))
  .min(1, 'Minimal satu scope izin harus dipilih')
  .max(10);

export function hasRequiredScope(scopes, requiredScope) {
  if (!Array.isArray(scopes) || scopes.length === 0) return true;
  return scopes.includes(requiredScope);
}

export function sanitizePostgrestSearch(raw) {
  return String(raw || '')
    .trim()
    .replace(/[,()*\\_%]/g, '')
    .slice(0, 100);
}

export const NOTIFICATION_PRIORITY_MAP = {
  high: 1,
  normal: 5,
  low: 10,
};

const HIGH_PRIORITY_CONTENT_REGEX = /\b(otp|kode|verifikasi|verification|pin|2fa|passcode)\b/i;

/**
 * Menentukan prioritas antrean BullMQ (angka lebih kecil = lebih didahulukan).
 * Pesan OTP/verifikasi otomatis dinaikkan ke `high` (1), sementara broadcast diturunkan ke `low` (10).
 * @param {{ priority?: 'high'|'normal'|'low', isBroadcast?: boolean, body?: string, templateCode?: string }} params
 * @returns {{ label: 'high'|'normal'|'low', value: number }}
 */
export function resolveJobPriority({ priority, isBroadcast = false, body = '', templateCode = '' } = {}) {
  if (priority && Object.hasOwn(NOTIFICATION_PRIORITY_MAP, priority)) {
    return { label: priority, value: NOTIFICATION_PRIORITY_MAP[priority] };
  }
  if (isBroadcast) {
    return { label: 'low', value: NOTIFICATION_PRIORITY_MAP.low };
  }
  if (HIGH_PRIORITY_CONTENT_REGEX.test(`${templateCode || ''} ${body || ''}`)) {
    return { label: 'high', value: NOTIFICATION_PRIORITY_MAP.high };
  }
  return { label: 'normal', value: NOTIFICATION_PRIORITY_MAP.normal };
}

const variablesMapSchema = z.record(z.string().max(2000))
  .refine((obj) => Object.keys(obj).length <= 50, {
    message: 'Maximum 50 template variables allowed',
  });

export const sendNotificationSchema = z.object({
  channel: z.enum([CHANNELS.WHATSAPP, CHANNELS.EMAIL]),
  recipient: z.string().trim().min(1, 'Recipient phone number or email is required').max(255),
  subject: z.string().max(255).optional(),
  body: z.string().max(10000).optional(),
  templateCode: z.string().max(100).optional(),
  variables: variablesMapSchema.optional(),
  priority: z.enum(['high', 'normal', 'low']).optional(),
  redactBody: z.boolean().optional()
}).refine(data => data.body || data.templateCode, {
  message: 'Either body or templateCode must be provided',
  path: ['body']
});

export const broadcastNotificationSchema = z.object({
  channel: z.enum([CHANNELS.WHATSAPP, CHANNELS.EMAIL]),
  recipients: z.array(z.string().trim().min(1).max(255))
    .min(1, 'recipients must be a non-empty array.')
    .max(1000, 'Maximum 1000 recipients allowed per broadcast request.'),
  subject: z.string().max(255).optional(),
  body: z.string().max(10000).optional(),
  templateCode: z.string().max(100).optional(),
  variables: variablesMapSchema.optional(),
  recipientVariables: z.record(variablesMapSchema).optional(),
  priority: z.enum(['high', 'normal', 'low']).optional(),
  redactBody: z.boolean().optional()
}).refine(data => data.body || data.templateCode, {
  message: 'Either body or templateCode must be provided',
  path: ['body']
});

export const createProjectSchema = z.object({
  name: z.string().min(2, 'Project name must be at least 2 characters'),
  slug: z.string().min(2).regex(/^[a-z0-9-]+$/, 'Slug must contain only lowercase letters, numbers, and hyphens'),
  description: z.string().optional(),
  rateLimitPerMin: z.number().int().positive().default(100),
  dailyQuota: z.number().int().positive().default(5000),
  webhookUrl: z.string().url().optional().or(z.literal('')),
  webhookSecret: z.string().optional(),
  isActive: z.boolean().optional()
});

export const createApiKeySchema = z.object({
  projectId: z.string().uuid(),
  name: z.string().min(1, 'API Key name is required'),
  environment: z.enum(['production', 'sandbox']).default('production'),
  allowedIps: allowedIpsSchema.optional().default([]),
  scopes: apiKeyScopesSchema.optional().default([...API_KEY_SCOPES]),
  expiresAt: z.string().datetime({ message: 'expiresAt harus berupa ISO datetime valid' }).nullable().optional(),
});

export const createTemplateSchema = z.object({
  projectId: z.string().uuid(),
  name: z.string().min(2),
  code: z.string().min(2).regex(/^[a-z0-9_]+$/, 'Template code must contain lowercase letters, numbers, and underscores'),
  channel: z.enum([CHANNELS.WHATSAPP, CHANNELS.EMAIL]),
  subject: z.string().optional(),
  body: z.string().min(1, 'Template body is required'),
  variables: z.array(z.string()).default([])
});

// Skema kredensial vendor Nodemailer (SMTP) — satu-satunya vendor yang dikelola.
export const nodemailerCredentialsSchema = z.object({
  host: z.string().min(1, 'SMTP host is required'),
  port: z.coerce.number().int().positive().default(587),
  secure: z.coerce.boolean().default(false),
  user: z.string().min(1, 'SMTP user is required'),
  pass: z.string().min(1, 'SMTP password is required'),
  from: z.string().optional()
});

export const WEBHOOK_EVENTS = ['message.delivered', 'message.failed', 'message.queued', 'message.read'];

export const updateProjectSchema = z.object({
  name: z.string().min(2).optional(),
  slug: z.string().min(2).regex(/^[a-z0-9-]+$/, 'Slug must contain only lowercase letters, numbers, and hyphens').optional(),
  description: z.string().optional().nullable(),
  rateLimitPerMin: z.number().int().positive().optional(),
  dailyQuota: z.number().int().positive().optional(),
  webhookUrl: z.string().url().optional().or(z.literal('')).nullable(),
  webhookSecret: z.string().optional().nullable(),
  webhookEvents: z.array(z.enum(WEBHOOK_EVENTS)).optional(),
  webhook_url: z.string().url().optional().or(z.literal('')).nullable(),
  webhook_secret: z.string().optional().nullable(),
  webhook_events: z.array(z.enum(WEBHOOK_EVENTS)).optional(),
  isActive: z.boolean().optional()
});

export const updateApiKeySchema = z.object({
  name: z.string().min(2, 'API key name must be at least 2 characters').optional(),
  allowedIps: allowedIpsSchema.optional(),
  scopes: apiKeyScopesSchema.optional(),
  expiresAt: z.string().datetime({ message: 'expiresAt harus berupa ISO datetime valid' }).nullable().optional(),
}).refine((data) => (
  data.name !== undefined ||
  data.allowedIps !== undefined ||
  data.scopes !== undefined ||
  data.expiresAt !== undefined
), {
  message: 'At least one field (name, allowedIps, scopes, or expiresAt) must be provided',
});

export const updateTemplateSchema = z.object({
  name: z.string().min(2).optional(),
  subject: z.string().optional().nullable(),
  body: z.string().min(1).optional(),
  variables: z.array(z.string()).optional()
});

export const adminClientIdSchema = z.string().uuid();
export const adminClientFiltersSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(100).default(''),
  status: z.enum(['all', 'active', 'suspended']).default('all'),
  usage: z.enum(['all', 'used', 'unused']).default('all'),
});

export const createVendorSchema = z.object({
  provider: z.literal(VENDOR_PROVIDERS.NODEMAILER).default(VENDOR_PROVIDERS.NODEMAILER),
  name: z.string().min(2, 'Vendor name must be at least 2 characters'),
  channel: z.literal(CHANNELS.EMAIL).default(CHANNELS.EMAIL),
  credentials: nodemailerCredentialsSchema,
  priority: z.number().int().min(1).max(10).default(1)
});

export const updateVendorSchema = z.object({
  name: z.string().min(2, 'Vendor name must be at least 2 characters').optional(),
  credentials: nodemailerCredentialsSchema.optional(),
  priority: z.number().int().min(1).max(10).optional(),
  is_active: z.boolean().optional()
}).refine((data) => Object.keys(data).length > 0, {
  message: 'At least one field must be provided for update'
});
