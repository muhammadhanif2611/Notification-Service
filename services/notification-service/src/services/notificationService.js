import {
  CHANNELS,
  NOTIFICATION_STATUS,
  sendNotificationSchema,
  broadcastNotificationSchema,
  hasRequiredScope,
  isValidIdempotencyKey,
  getIdempotentResponse,
  setIdempotentResponse,
  escapeHtml,
  sanitizeEmailHtml,
  checkRateLimit,
  reserveDailyQuota,
  releaseDailyQuota,
  resolveJobPriority,
  prepareLogPayload,
  maskRecipient,
  createLogger,
} from '@notification-gateway/shared';
import { whatsappQueue, emailQueue } from '../config/queue.js';
import { config } from '../config/env.js';
import { AppError } from '../middlewares/errorHandler.js';
import { randomBytes } from 'node:crypto';
import * as templateRepository from '../repositories/templateRepository.js';
import * as projectRepository from '../repositories/projectRepository.js';
import * as notificationLogRepository from '../repositories/notificationLogRepository.js';

const logger = createLogger('notification-service');

// Layanan validasi scope, idempotency, sanitasi HTML, kuota, rate limit, dan antrean BullMQ.
function generateMessageId() {
  return `msg_${Date.now()}_${randomBytes(4).toString('hex')}`;
}

function generateBroadcastId() {
  return `bcast_${Date.now()}_${randomBytes(4).toString('hex')}`;
}

function isSandboxMode(apiKeyPrefix, environment) {
  return environment === 'sandbox' || apiKeyPrefix === 'ngw_sand_';
}

function assertScope(apiKeyScopes, requiredScope) {
  if (!hasRequiredScope(apiKeyScopes, requiredScope)) {
    throw new AppError(`API Key lacks required scope '${requiredScope}'.`, 403, 'INSUFFICIENT_SCOPE');
  }
}

function replaceTemplateVariables(body, variables, { escapeHtmlValues = false } = {}) {
  if (!variables || typeof variables !== 'object') return body;
  let result = body;
  for (const [key, value] of Object.entries(variables)) {
    const safeVal = escapeHtmlValues ? escapeHtml(value) : String(value);
    result = result.replaceAll(`{{${key}}}`, safeVal);
  }
  return result;
}

function finalizeChannelBody(channel, text) {
  if (channel === CHANNELS.EMAIL) {
    return sanitizeEmailHtml(text);
  }
  return text;
}

async function resolveMessageContent(projectId, channel, templateCode, body, variables) {
  const isEmail = channel === CHANNELS.EMAIL;
  if (!templateCode) {
    return { resolvedBody: finalizeChannelBody(channel, body), resolvedSubject: null };
  }

  const template = await templateRepository.findTemplate(templateCode, channel, projectId);
  if (!template) {
    throw new AppError(`Template '${templateCode}' not found for this project/channel.`, 404, 'TEMPLATE_NOT_FOUND');
  }

  let resolvedBody = template.body;
  if (variables && typeof variables === 'object') {
    resolvedBody = replaceTemplateVariables(resolvedBody, variables, { escapeHtmlValues: isEmail });
  }

  return { resolvedBody: finalizeChannelBody(channel, resolvedBody), resolvedSubject: template.subject ?? null };
}

async function resolveRawBody(projectId, channel, templateCode, body) {
  if (!templateCode) return { rawBody: body, resolvedSubject: null };

  const template = await templateRepository.findTemplate(templateCode, channel, projectId);
  if (!template) {
    throw new AppError(`Template '${templateCode}' not found for this project/channel.`, 404, 'TEMPLATE_NOT_FOUND');
  }

  return { rawBody: template.body, resolvedSubject: template.subject ?? null };
}

async function checkProjectThreshold(projectId, count = 1) {
  const project = await projectRepository.findByIdWithQuota(projectId);
  if (!project) throw new AppError('Associated project not found.', 404, 'PROJECT_NOT_FOUND');
  if (!project.is_active) throw new AppError('Project is inactive.', 403, 'PROJECT_INACTIVE');

  const quotaResult = await reserveDailyQuota({
    projectId,
    dailyQuota: project.daily_quota,
    count,
    getDbTodayCount: () => notificationLogRepository.countTodayByProject(projectId),
  });
  if (!quotaResult.allowed) {
    throw new AppError(
      `Daily quota of ${project.daily_quota} exceeded (remaining: ${quotaResult.remaining}).`,
      429,
      'DAILY_QUOTA_EXCEEDED'
    );
  }

  const perMinuteLimit = project.rate_limit_per_min ?? 100;
  const rateResult = await checkRateLimit({
    key: `ratelimit:project:${projectId}`,
    limit: perMinuteLimit,
    windowMs: 60000,
    count,
    redisConfig: config.redis
  });
  if (!rateResult.allowed) {
    await releaseDailyQuota({ projectId, count });
    const retryAfterSec = Math.ceil(rateResult.retryAfterMs / 1000);
    throw new AppError(
      `Rate limit ${perMinuteLimit} pesan/menit terlampaui (sisa ${rateResult.remaining}). Coba lagi dalam ${retryAfterSec} detik.`,
      429,
      'RATE_LIMIT_EXCEEDED'
    );
  }

  return { project, remainingQuota: quotaResult.remaining };
}

async function persistAndEnqueue({
  messageId,
  projectId,
  channel,
  recipient,
  payload,
  isSandbox,
  subject,
  body,
  templateCode,
  variables,
  broadcastId,
  priority = 5,
  redactBody = false,
}) {
  await notificationLogRepository.insert({
    message_id: messageId,
    project_id: projectId,
    channel,
    recipient,
    payload: prepareLogPayload({ ...payload, isSandbox }, { redactBody })
  });

  const jobPayload = {
    messageId,
    projectId,
    channel,
    recipient,
    body,
    subject: subject ?? null,
    templateCode: templateCode ?? null,
    variables: variables ?? {},
    isSandbox,
    createdAt: new Date().toISOString(),
    ...(broadcastId ? { broadcastId, isBroadcast: true } : {})
  };

  try {
    if (channel === CHANNELS.WHATSAPP) {
      await whatsappQueue.add('send-whatsapp', jobPayload, { priority });
    } else {
      await emailQueue.add('send-email', jobPayload, { priority });
    }
  } catch (queueErr) {
    logger.error({ messageId, projectId, err: queueErr.message }, 'Queue push failed after DB insert — rolling back');
    await notificationLogRepository.markFailedByMessageIds([messageId], 'Failed to enqueue notification job').catch(() => {});
    if (!isSandbox) {
      await releaseDailyQuota({ projectId, count: 1 });
    }
    throw new AppError('Notification queue is temporarily unavailable. Please retry.', 503, 'QUEUE_UNAVAILABLE');
  }
}

const SANDBOX_RATE_LIMIT_PER_MIN = 200;

async function enforceSandboxRateLimit(projectId, count = 1) {
  const rateResult = await checkRateLimit({
    key: `ratelimit:sandbox:${projectId}`,
    limit: SANDBOX_RATE_LIMIT_PER_MIN,
    windowMs: 60000,
    count,
    redisConfig: config.redis
  });
  if (!rateResult.allowed) {
    const retryAfterSec = Math.ceil(rateResult.retryAfterMs / 1000);
    throw new AppError(
      `Sandbox rate limit ${SANDBOX_RATE_LIMIT_PER_MIN} pesan/menit terlampaui. Coba lagi dalam ${retryAfterSec} detik.`,
      429,
      'SANDBOX_RATE_LIMIT_EXCEEDED'
    );
  }
}

export async function processNotification({ body: reqBody, project, environment, apiKeyPrefix, apiKeyScopes = null, idempotencyKey = null }) {
  const validation = sendNotificationSchema.safeParse(reqBody);
  if (!validation.success) {
    throw new AppError('Invalid notification payload.', 400, 'VALIDATION_ERROR', validation.error.errors);
  }

  const { channel, recipient, templateCode, variables, body, subject, priority, redactBody } = validation.data;
  const projectId = project?.id;
  const isSandbox = isSandboxMode(apiKeyPrefix, environment);
  const normalizedChannel = channel.toUpperCase();

  assertScope(apiKeyScopes, normalizedChannel === CHANNELS.WHATSAPP ? 'whatsapp:send' : 'email:send');

  if (idempotencyKey) {
    if (!isValidIdempotencyKey(idempotencyKey)) {
      throw new AppError('Invalid Idempotency-Key header format (8-128 chars: A-Za-z0-9._:-).', 400, 'INVALID_IDEMPOTENCY_KEY');
    }
    const cached = await getIdempotentResponse(projectId, idempotencyKey);
    if (cached) {
      return { ...cached, idempotentReplay: true };
    }
  }

  const suppressed = await notificationLogRepository.findSuppressedContacts([recipient], normalizedChannel);
  if (suppressed.length > 0) {
    throw new AppError(`Recipient '${recipient}' is in the suppression list (${suppressed[0].reason}).`, 422, 'RECIPIENT_SUPPRESSED');
  }

  const { resolvedBody, resolvedSubject } = await resolveMessageContent(projectId, normalizedChannel, templateCode, body, variables);

  if (isSandbox) {
    await enforceSandboxRateLimit(projectId, 1);
  } else {
    await checkProjectThreshold(projectId, 1);
  }

  const jobPriority = resolveJobPriority({ priority, isBroadcast: false, body: resolvedBody, templateCode });
  const messageId = generateMessageId();

  await persistAndEnqueue({
    messageId,
    projectId,
    channel: normalizedChannel,
    recipient,
    payload: { templateCode, variables, body: resolvedBody, subject: resolvedSubject ?? subject },
    isSandbox,
    subject: resolvedSubject ?? subject,
    body: resolvedBody,
    templateCode,
    variables,
    priority: jobPriority.value,
    redactBody: Boolean(redactBody),
  });

  const result = {
    messageId,
    status: NOTIFICATION_STATUS.QUEUED,
    channel: normalizedChannel,
    priority: jobPriority.label,
    recipient,
    isSandbox,
    acceptedAt: new Date().toISOString()
  };

  if (idempotencyKey) {
    await setIdempotentResponse(projectId, idempotencyKey, result);
  }

  return result;
}

export async function processBroadcast({ channel, recipients, templateCode, body, subject, variables, recipientVariables, priority, redactBody, project, isSandbox = false, apiKeyScopes = null, idempotencyKey = null }) {
  const validation = broadcastNotificationSchema.safeParse({
    channel,
    recipients,
    templateCode,
    body,
    subject,
    variables,
    recipientVariables,
    priority,
    redactBody,
  });
  if (!validation.success) {
    throw new AppError(validation.error.errors[0]?.message || 'Invalid broadcast payload.', 400, 'VALIDATION_ERROR', validation.error.errors);
  }

  const uniqueRecipients = [...new Set(validation.data.recipients)];
  const projectId = project?.id;
  const normalizedChannel = validation.data.channel.toUpperCase();

  assertScope(apiKeyScopes, 'broadcast');
  assertScope(apiKeyScopes, normalizedChannel === CHANNELS.WHATSAPP ? 'whatsapp:send' : 'email:send');

  if (idempotencyKey) {
    if (!isValidIdempotencyKey(idempotencyKey)) {
      throw new AppError('Invalid Idempotency-Key header format (8-128 chars: A-Za-z0-9._:-).', 400, 'INVALID_IDEMPOTENCY_KEY');
    }
    const cached = await getIdempotentResponse(projectId, idempotencyKey);
    if (cached) {
      return { ...cached, idempotentReplay: true };
    }
  }

  const broadcastId = generateBroadcastId();

  const suppressedRows = await notificationLogRepository.findSuppressedContacts(uniqueRecipients, normalizedChannel);
  const suppressedSet = new Set(suppressedRows.map((r) => r.contact));
  const activeRecipients = uniqueRecipients.filter((r) => !suppressedSet.has(r));
  if (activeRecipients.length === 0) {
    throw new AppError('All recipients are in the suppression list.', 422, 'RECIPIENT_SUPPRESSED');
  }

  const { rawBody, resolvedSubject } = await resolveRawBody(projectId, normalizedChannel, templateCode, body);
  const finalSubject = resolvedSubject ?? subject;
  const isEmail = normalizedChannel === CHANNELS.EMAIL;

  if (isSandbox) {
    await enforceSandboxRateLimit(projectId, activeRecipients.length);
  } else {
    await checkProjectThreshold(projectId, activeRecipients.length);
  }

  const jobPriority = resolveJobPriority({ priority: validation.data.priority, isBroadcast: true, body: rawBody, templateCode });

  const queuedResults = activeRecipients.map((recipient) => {
    const messageId = generateMessageId();
    const perRecipientVars = (recipientVariables && typeof recipientVariables === 'object')
      ? recipientVariables[recipient]
      : null;
    const mergedVars = { ...(variables ?? {}), ...(perRecipientVars ?? {}) };
    const substituted = replaceTemplateVariables(rawBody, mergedVars, { escapeHtmlValues: isEmail });
    const finalBody = finalizeChannelBody(normalizedChannel, substituted);

    logger.debug({ recipient: maskRecipient(recipient, normalizedChannel), messageId }, 'Broadcast message prepared');
    return { recipient, messageId, finalBody };
  });
  const createdAt = new Date().toISOString();

  const logRows = queuedResults.map(({ recipient, messageId, finalBody }) => ({
    message_id: messageId,
    project_id: projectId,
    channel: normalizedChannel,
    recipient,
    payload: prepareLogPayload(
      { templateCode, body: finalBody, subject: finalSubject, isBroadcast: true, broadcastId, isSandbox },
      { redactBody: Boolean(validation.data.redactBody) }
    )
  }));

  const jobPayloads = queuedResults.map(({ recipient, messageId, finalBody }) => ({
    name: normalizedChannel === CHANNELS.WHATSAPP ? 'send-whatsapp' : 'send-email',
    data: {
      messageId,
      projectId,
      channel: normalizedChannel,
      recipient,
      body: finalBody,
      subject: finalSubject,
      templateCode: templateCode ?? null,
      variables: variables ?? {},
      isSandbox,
      createdAt,
      broadcastId,
      isBroadcast: true
    },
    opts: { priority: jobPriority.value }
  }));

  await notificationLogRepository.insertMany(logRows);

  const targetQueue = normalizedChannel === CHANNELS.WHATSAPP ? whatsappQueue : emailQueue;
  try {
    await targetQueue.addBulk(jobPayloads);
  } catch (queueErr) {
    logger.error({ broadcastId, projectId, err: queueErr.message }, 'Broadcast addBulk failed after DB insert — rolling back');
    await notificationLogRepository.markFailedByMessageIds(
      queuedResults.map((r) => r.messageId),
      'Failed to enqueue broadcast jobs'
    ).catch(() => {});
    if (!isSandbox) {
      await releaseDailyQuota({ projectId, count: activeRecipients.length });
    }
    throw new AppError('Notification queue is temporarily unavailable. Please retry.', 503, 'QUEUE_UNAVAILABLE');
  }

  const result = {
    broadcastId,
    channel: normalizedChannel,
    priority: jobPriority.label,
    totalQueued: queuedResults.length,
    suppressedCount: suppressedSet.size,
    isSandbox,
    recipients: queuedResults,
    acceptedAt: createdAt
  };

  if (idempotencyKey) {
    await setIdempotentResponse(projectId, idempotencyKey, result);
  }

  return result;
}
