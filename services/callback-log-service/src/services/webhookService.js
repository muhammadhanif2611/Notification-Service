import { Queue, Worker, UnrecoverableError } from 'bullmq';
import {
  signWebhookPayload,
  generateWebhookMessageId,
  validateWebhookUrl,
  decryptCompact,
  createLogger,
  CircuitBreaker,
  DebouncedBatcher,
  getBullMQWorkerTuning
} from '@notification-gateway/shared';
import * as callbackLogRepository from '../repositories/callbackLogRepository.js';
import { resolveScopedProjectIds } from './callbackLogService.js';
import { AppError } from '../middlewares/errorHandler.js';

const logger = createLogger('callback-log-service:webhook');

const WEBHOOK_TIMEOUT_MS = 5000;
const WEBHOOK_MAX_ATTEMPTS = 5;
const WEBHOOK_JOB_OPTIONS = {
  attempts: WEBHOOK_MAX_ATTEMPTS,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { count: 200, age: 3600 },
  removeOnFail: { count: 1000, age: 604800 },
};

// Registry Circuit Breaker per target hostname untuk mencegah pemanggilan terus-menerus ke endpoint rusak
const circuitBreakers = new Map();
let webhookQueueInstance = null;
let webhookWorkerInstance = null;
let activeRedisConfig = null;

function getCircuitBreaker(webhookUrl) {
  try {
    const { hostname } = new URL(webhookUrl);
    if (!circuitBreakers.has(hostname)) {
      circuitBreakers.set(hostname, new CircuitBreaker({
        name: hostname,
        failureThreshold: 4,
        cooldownMs: 30000
      }));
    }
    return circuitBreakers.get(hostname);
  } catch {
    return new CircuitBreaker({ name: 'invalid-url', failureThreshold: 1, cooldownMs: 60000 });
  }
}

function getWebhookQueue(redisConfig) {
  const conn = redisConfig || activeRedisConfig;
  if (!conn) return null;
  if (!webhookQueueInstance) {
    webhookQueueInstance = new Queue('webhook-queue', {
      connection: conn,
      defaultJobOptions: WEBHOOK_JOB_OPTIONS,
    });
  }
  return webhookQueueInstance;
}

async function persistWebhookLogs({ webhookUrl, events, webhookId, webhookTimestamp, signature, httpStatus, deliveredAt }) {
  for (const item of events) {
    try {
      const logRecord = await callbackLogRepository.findLogIdByMessageId(item.messageId);
      await callbackLogRepository.insertWebhookLog({
        notificationId: logRecord?.id || null,
        messageId: item.messageId,
        webhookUrl,
        payloadSent: item.payload,
        signature: `${webhookId}@${webhookTimestamp} ${signature}`,
        httpStatus,
        deliveredAt
      });
    } catch (dbErr) {
      logger.error({ messageId: item.messageId, err: dbErr.message }, 'Failed to insert webhook log');
    }
  }
}

/**
 * Mengirim satu batch atau single event webhook ke URL klien dengan SSRF protection & Circuit Breaker.
 * Melempar error saat gagal atau circuit breaker OPEN agar BullMQ melakukan retry persisten.
 */
export async function deliverWebhookBatch({ webhookUrl, webhookSecret, events, attempt = 1, maxAttempts = WEBHOOK_MAX_ATTEMPTS }) {
  if (!events || events.length === 0) return { ok: true, skipped: true };

  const webhookId = generateWebhookMessageId();
  const webhookTimestamp = Math.floor(Date.now() / 1000).toString();
  const payload = events.length === 1
    ? events[0].payload
    : {
        type: 'notification.batch_update',
        created_at: new Date().toISOString(),
        data: events.map((e) => e.payload.data)
      };
  const body = JSON.stringify(payload);
  const signature = signWebhookPayload({ id: webhookId, timestamp: webhookTimestamp, body, secret: webhookSecret });

  try {
    await validateWebhookUrl(webhookUrl);
  } catch (ssrfErr) {
    logger.error({ url: webhookUrl, err: ssrfErr.message }, 'Webhook delivery blocked by SSRF policy');
    await persistWebhookLogs({ webhookUrl, events, webhookId, webhookTimestamp, signature, httpStatus: null, deliveredAt: null });
    throw new UnrecoverableError(`Webhook delivery blocked by SSRF policy: ${ssrfErr.message}`);
  }

  const breaker = getCircuitBreaker(webhookUrl);
  if (!breaker.canExecute()) {
    logger.warn({ url: webhookUrl, attempt }, 'Webhook circuit breaker OPEN — deferring job for retry');
    if (attempt >= maxAttempts) {
      await persistWebhookLogs({ webhookUrl, events, webhookId, webhookTimestamp, signature, httpStatus: null, deliveredAt: null });
    }
    throw new Error('Webhook circuit breaker OPEN — deferred for retry');
  }

  let httpStatus = null;
  let deliveredAt = null;
  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'webhook-id': webhookId,
        'webhook-timestamp': webhookTimestamp,
        'webhook-signature': signature
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS)
    });

    httpStatus = response.status;
    deliveredAt = new Date().toISOString();

    if (!response.ok) {
      throw new Error(`Webhook endpoint returned HTTP ${response.status}`);
    }

    breaker.recordSuccess();
    logger.info({ url: webhookUrl, eventCount: events.length, attempt, httpStatus }, 'Webhook delivered successfully');
    await persistWebhookLogs({ webhookUrl, events, webhookId, webhookTimestamp, signature, httpStatus, deliveredAt });
    return { ok: true, httpStatus, eventCount: events.length };
  } catch (err) {
    breaker.recordFailure();
    logger.warn({ url: webhookUrl, attempt, maxAttempts, err: err.message }, 'Webhook delivery attempt failed');

    if (attempt >= maxAttempts) {
      logger.error({ url: webhookUrl, eventCount: events.length, err: err.message }, 'Webhook moved to Dead Letter Queue (failed)');
      await persistWebhookLogs({ webhookUrl, events, webhookId, webhookTimestamp, signature, httpStatus, deliveredAt: null });
    }
    throw err;
  }
}

const webhookBatcher = new DebouncedBatcher({
  windowMs: 1000,
  maxBatchSize: 25,
  handler: async (key, items) => {
    const [, webhookUrl, webhookSecret] = JSON.parse(key);
    const queue = getWebhookQueue();
    if (queue) {
      await queue.add('deliver-webhook', { webhookUrl, webhookSecret, events: items }, WEBHOOK_JOB_OPTIONS);
      return;
    }
    await deliverWebhookBatch({ webhookUrl, webhookSecret, events: items, attempt: 1, maxAttempts: 1 }).catch(() => {});
  }
});

export function queueDebouncedWebhook({ projectId, messageId, status, error, webhookUrl, webhookSecret }) {
  if (!webhookUrl) return;

  const key = JSON.stringify([projectId, webhookUrl, webhookSecret || 'default_secret']);
  const payload = {
    type: 'notification.status_update',
    created_at: new Date().toISOString(),
    data: {
      messageId,
      status,
      error: error || null
    }
  };

  webhookBatcher.add(key, { messageId, payload });
}

export function startWebhookWorker(redisConfig) {
  if (webhookWorkerInstance) return webhookWorkerInstance;
  activeRedisConfig = redisConfig;
  getWebhookQueue(redisConfig);

  webhookWorkerInstance = new Worker('webhook-queue', async (job) => {
    const { webhookUrl, webhookSecret, events } = job.data;
    const attempt = (job.attemptsMade || 0) + 1;
    const maxAttempts = job.opts?.attempts ?? WEBHOOK_MAX_ATTEMPTS;
    return deliverWebhookBatch({ webhookUrl, webhookSecret, events, attempt, maxAttempts });
  }, {
    connection: redisConfig,
    concurrency: 5,
    ...getBullMQWorkerTuning(redisConfig),
    maxStalledCount: 2,
  });

  webhookWorkerInstance.on('failed', (job, err) => {
    const exhausted = err?.name === 'UnrecoverableError' || (job?.attemptsMade ?? 0) >= (job?.opts?.attempts ?? WEBHOOK_MAX_ATTEMPTS);
    logger[exhausted ? 'error' : 'warn'](
      { jobId: job?.id, url: job?.data?.webhookUrl, err: err.message },
      exhausted ? 'Webhook job exhausted retries (DLQ)' : 'Webhook job retry scheduled'
    );
  });

  webhookWorkerInstance.on('error', (err) => {
    logger.error({ err: err.message }, 'Webhook worker internal error');
  });

  return webhookWorkerInstance;
}

export async function stopWebhookWorker() {
  if (webhookWorkerInstance) {
    await webhookWorkerInstance.close();
    webhookWorkerInstance = null;
  }
  if (webhookQueueInstance) {
    await webhookQueueInstance.close();
    webhookQueueInstance = null;
  }
}

export async function flushPendingWebhooks() {
  await webhookBatcher.flushAll();
}

export async function getWebhookDeliveryLogs({ projectId = null, status = null, limit = 30, page = 1, userId = null, userRole = 'user' } = {}) {
  const scope = await resolveScopedProjectIds({ projectId, userId, userRole });
  return callbackLogRepository.findWebhookLogs({
    projectId: scope.projectId,
    projectIds: scope.projectIds,
    status,
    limit,
    page,
  });
}

export async function replayWebhookDelivery({ webhookLogId, userId = null, userRole = 'user' } = {}) {
  if (!webhookLogId) {
    throw new AppError('Webhook log ID is required.', 400, 'VALIDATION_ERROR');
  }
  const logRow = await callbackLogRepository.findWebhookLogById(webhookLogId);
  if (!logRow) {
    throw new AppError('Webhook log entry not found.', 404, 'WEBHOOK_LOG_NOT_FOUND');
  }

  const projectId = logRow.notification_logs?.project_id;
  if (!projectId) {
    throw new AppError('Associated project not found for webhook log.', 404, 'PROJECT_NOT_FOUND');
  }

  await resolveScopedProjectIds({ projectId, userId, userRole });

  const projectRecord = await callbackLogRepository.findProjectWebhook(projectId);
  const targetUrl = projectRecord?.webhook_url || logRow.webhook_url;
  if (!targetUrl) {
    throw new AppError('Project has no configured webhook URL.', 400, 'WEBHOOK_NOT_CONFIGURED');
  }

  try {
    await validateWebhookUrl(targetUrl);
  } catch (ssrfErr) {
    throw new AppError(`Webhook URL blocked: ${ssrfErr.message}`, 400, 'INVALID_WEBHOOK_URL');
  }

  const decryptedSecret = projectRecord?.webhook_secret
    ? decryptCompact(projectRecord.webhook_secret)
    : 'default_secret';

  const events = [{
    messageId: logRow.message_id,
    payload: logRow.payload_sent
  }];

  const queue = getWebhookQueue();
  if (queue) {
    await queue.add('deliver-webhook', {
      webhookUrl: targetUrl,
      webhookSecret: decryptedSecret,
      events
    }, WEBHOOK_JOB_OPTIONS);
  } else {
    await deliverWebhookBatch({
      webhookUrl: targetUrl,
      webhookSecret: decryptedSecret,
      events,
      attempt: 1,
      maxAttempts: 1
    });
  }

  return {
    replayed: true,
    webhookLogId,
    messageId: logRow.message_id,
    webhookUrl: targetUrl
  };
}
