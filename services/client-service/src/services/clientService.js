import { writeAuditLog } from '@notification-gateway/database';
import {
  generateRawApiKey,
  hashApiKey,
  extractKeyPreview,
  encryptAES,
  encryptCompact,
  decryptCompact,
  validateWebhookUrl,
  createProjectSchema,
  updateProjectSchema,
  createApiKeySchema,
  updateApiKeySchema,
  createVendorSchema,
  updateVendorSchema,
  signWebhookPayload,
  generateWebhookMessageId,
  createLogger
} from '@notification-gateway/shared';
import { AppError } from '../middlewares/errorHandler.js';
import * as projectRepository from '../repositories/projectRepository.js';
import * as apiKeyRepository from '../repositories/apiKeyRepository.js';
import * as vendorRepository from '../repositories/vendorRepository.js';

const logger = createLogger('client-service');
const WEBHOOK_CHECK_TIMEOUT_MS = 8000;

function decryptProjectSecrets(project) {
  if (!project) return project;
  if (!project.webhook_secret) return project;
  try {
    return {
      ...project,
      webhook_secret: decryptCompact(project.webhook_secret)
    };
  } catch (err) {
    logger.warn({ projectId: project.id, err: err.message }, 'Could not decrypt project webhook_secret');
    return project;
  }
}

async function assertProjectOwnership(projectId, userId, userRole) {
  if (!userId) {
    throw new AppError('Authentication required', 401, 'UNAUTHORIZED');
  }
  const project = await projectRepository.findByIdWithApiKeys(projectId);
  if (!project) {
    throw new AppError('Project not found', 404, 'NOT_FOUND');
  }
  if (userRole !== 'admin' && project.owner_id !== userId) {
    throw new AppError('Access forbidden: You do not own this project', 403, 'FORBIDDEN');
  }
  return project;
}

async function assertKeyOwnership(keyId, userId, userRole) {
  if (!userId) {
    throw new AppError('Authentication required', 401, 'UNAUTHORIZED');
  }
  const existingKey = await apiKeyRepository.findByIdWithProject(keyId);
  if (!existingKey) {
    throw new AppError('API Key not found', 404, 'NOT_FOUND');
  }
  if (userRole !== 'admin' && existingKey.projects?.owner_id !== userId) {
    throw new AppError('Access forbidden: You do not own this API key', 403, 'FORBIDDEN');
  }
  return existingKey;
}

// Layanan bisnis untuk pengelolaan proyek, persetujuan admin, API key, vendor SMTP, dan pengecekan webhook.
export async function listProjects(user = null) {
  const rows = user?.role === 'admin'
    ? await projectRepository.findAll()
    : await projectRepository.findByOwnerId(user?.userId);
  return (rows || []).map(decryptProjectSecrets);
}

export async function getProjectById(projectId, userId = null, userRole = 'user') {
  const project = await assertProjectOwnership(projectId, userId, userRole);
  return decryptProjectSecrets(project);
}

export async function createProject(payload, userId = null, userRole = 'user') {
  const validation = createProjectSchema.safeParse(payload);
  if (!validation.success) {
    throw new AppError('Invalid project creation payload', 400, 'VALIDATION_ERROR', validation.error.errors);
  }

  const { name, slug, description, rateLimitPerMin, dailyQuota, webhookUrl, webhookSecret, isActive } = validation.data;
  const isAdmin = userRole === 'admin';

  if (webhookUrl) {
    await validateWebhookUrl(webhookUrl);
  }

  // Non-admin users cannot bypass approval or self-assign custom quotas upon creation.
  const activeStatus = isAdmin ? (isActive ?? true) : false;
  const effectiveRateLimit = isAdmin ? rateLimitPerMin : 100;
  const effectiveDailyQuota = isAdmin ? dailyQuota : 5000;

  try {
    const createdProject = await projectRepository.insert({
      name,
      slug: slug.toLowerCase().trim(),
      description,
      rate_limit_per_min: effectiveRateLimit,
      daily_quota: effectiveDailyQuota,
      webhook_url: webhookUrl || null,
      webhook_secret: webhookSecret ? encryptCompact(webhookSecret) : null,
      owner_id: userId,
      is_active: activeStatus
    });

    logger.info({ projectId: createdProject.id, slug: createdProject.slug, ownerId: userId, isActive: activeStatus }, 'Project created/requested');
    writeAuditLog({
      userId,
      action: activeStatus ? 'CREATE_PROJECT' : 'REQUEST_PROJECT',
      targetEntity: 'projects',
      detail: activeStatus ? `Created project '${name}'` : `Requested project access for '${name}' (pending approval)`
    });
    return decryptProjectSecrets(createdProject);
  } catch (error) {
    if (error.code === '23505') {
      throw new AppError('Project slug already exists', 409, 'SLUG_EXISTS');
    }
    throw new AppError(`Database error: ${error.message}`, 500, 'DATABASE_ERROR');
  }
}

export async function updateProject(projectId, updateData, userId = null, userRole = 'user') {
  await assertProjectOwnership(projectId, userId, userRole);

  const validation = updateProjectSchema.safeParse(updateData);
  if (!validation.success) {
    throw new AppError('Invalid project payload', 400, 'VALIDATION_ERROR', validation.error.errors);
  }

  const isAdmin = userRole === 'admin';
  const hasPrivilegedField =
    validation.data.isActive !== undefined ||
    validation.data.dailyQuota !== undefined ||
    validation.data.rateLimitPerMin !== undefined;

  // Mass-assignment protection: only Admin can activate projects or alter quotas/rate limits.
  if (!isAdmin && hasPrivilegedField) {
    throw new AppError(
      'Forbidden: Only admin can modify project activation status, daily quota, or rate limit.',
      403,
      'FORBIDDEN'
    );
  }

  const dbData = {};
  if (validation.data.name !== undefined) dbData.name = validation.data.name;
  if (validation.data.slug !== undefined) dbData.slug = validation.data.slug.toLowerCase().trim();
  if (validation.data.description !== undefined) dbData.description = validation.data.description;
  if (isAdmin && validation.data.rateLimitPerMin !== undefined) dbData.rate_limit_per_min = validation.data.rateLimitPerMin;
  if (isAdmin && validation.data.dailyQuota !== undefined) dbData.daily_quota = validation.data.dailyQuota;
  if (isAdmin && validation.data.isActive !== undefined) dbData.is_active = validation.data.isActive;

  const webhookUrl = validation.data.webhookUrl !== undefined ? validation.data.webhookUrl : validation.data.webhook_url;
  const webhookSecret = validation.data.webhookSecret !== undefined ? validation.data.webhookSecret : validation.data.webhook_secret;
  const webhookEvents = validation.data.webhookEvents !== undefined ? validation.data.webhookEvents : validation.data.webhook_events;

  if (webhookUrl !== undefined) {
    if (webhookUrl) await validateWebhookUrl(webhookUrl);
    dbData.webhook_url = webhookUrl || null;
  }
  if (webhookSecret !== undefined) {
    dbData.webhook_secret = webhookSecret ? encryptCompact(webhookSecret) : null;
  }
  if (webhookEvents !== undefined) dbData.webhook_events = webhookEvents;

  const updatedProject = await projectRepository.updateById(projectId, dbData);
  if (!updatedProject) {
    throw new AppError('Project not found or update failed', 404, 'NOT_FOUND');
  }

  logger.info({ projectId }, 'Project updated');
  writeAuditLog({ userId, action: 'UPDATE_PROJECT', targetEntity: 'projects', detail: `Updated project ID ${projectId}` });
  return decryptProjectSecrets(updatedProject);
}

export async function approveProject(projectId, payload = {}, adminUserId = null) {
  const existingProject = await projectRepository.findByIdWithApiKeys(projectId);
  if (!existingProject) {
    throw new AppError('Project not found', 404, 'NOT_FOUND');
  }

  const dailyQuota = payload.dailyQuota ? Number(payload.dailyQuota) : (existingProject.daily_quota || 5000);
  const rateLimitPerMin = payload.rateLimitPerMin ? Number(payload.rateLimitPerMin) : (existingProject.rate_limit_per_min || 100);

  const updatedProject = await projectRepository.updateById(projectId, {
    is_active: true,
    daily_quota: dailyQuota,
    rate_limit_per_min: rateLimitPerMin
  });

  logger.info({ projectId, adminUserId }, 'Project approved and activated');
  writeAuditLog({
    userId: adminUserId,
    action: 'APPROVE_PROJECT',
    targetEntity: 'projects',
    detail: `Admin approved project '${updatedProject.name}' with quota ${dailyQuota}/day`
  });

  return { project: decryptProjectSecrets(updatedProject) };
}

export async function checkWebhookHealth(projectId, userId = null, userRole = 'user') {
  const project = await assertProjectOwnership(projectId, userId, userRole);
  if (!project.webhook_url) {
    throw new AppError('Project has no webhook URL configured', 400, 'NO_WEBHOOK');
  }

  // Re-validate against SSRF right before outbound HTTP fetch (prevents DNS rebinding / legacy URLs).
  await validateWebhookUrl(project.webhook_url);

  const decryptedSecret = project.webhook_secret ? decryptCompact(project.webhook_secret) : null;
  const startedAt = Date.now();
  let httpStatus = 0;
  let reachable = false;
  let responseBody = '';

  const payload = {
    type: 'notification.status_update',
    created_at: new Date().toISOString(),
    data: {
      messageId: `msg_test_${Date.now()}`,
      status: 'SENT',
      error: null,
      _test: true
    }
  };
  const body = JSON.stringify(payload);
  const headers = { 'Content-Type': 'application/json' };

  if (decryptedSecret) {
    const webhookId = generateWebhookMessageId();
    const webhookTimestamp = Math.floor(Date.now() / 1000).toString();
    headers['webhook-id'] = webhookId;
    headers['webhook-timestamp'] = webhookTimestamp;
    headers['webhook-signature'] = signWebhookPayload({
      id: webhookId,
      timestamp: webhookTimestamp,
      body,
      secret: decryptedSecret
    });
  }

  try {
    const response = await fetch(project.webhook_url, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(WEBHOOK_CHECK_TIMEOUT_MS)
    });
    httpStatus = response.status;
    reachable = response.ok;
    responseBody = (await response.text()).slice(0, 200);
  } catch (fetchErr) {
    reachable = false;
    responseBody = fetchErr.message;
  }

  return {
    reachable,
    http_status: httpStatus,
    latency_ms: Date.now() - startedAt,
    body: responseBody,
    checked_at: new Date().toISOString()
  };
}

export async function listApiKeys(projectId = null, userId = null, userRole = 'user') {
  if (!userId) {
    throw new AppError('Authentication required', 401, 'UNAUTHORIZED');
  }
  if (projectId) {
    await assertProjectOwnership(projectId, userId, userRole);
  }
  return await apiKeyRepository.findAll({
    ownerId: userRole === 'admin' ? null : userId,
    projectId
  });
}

export async function generateApiKey(payload, userId = null, userRole = 'user') {
  const validation = createApiKeySchema.safeParse(payload);
  if (!validation.success) {
    throw new AppError(validation.error.errors[0]?.message || 'Invalid API key payload', 400, 'VALIDATION_ERROR', validation.error.errors);
  }

  const { projectId, name, environment, allowedIps, scopes, expiresAt } = validation.data;
  const project = await assertProjectOwnership(projectId, userId, userRole);
  if (!project.is_active) {
    throw new AppError('Project is pending admin approval. Cannot generate API key yet.', 403, 'PROJECT_NOT_APPROVED');
  }
  if (expiresAt && new Date(expiresAt).getTime() <= Date.now()) {
    throw new AppError('expiresAt must be a future timestamp.', 400, 'VALIDATION_ERROR');
  }

  const isProduction = environment === 'production';
  const environmentPrefix = isProduction ? 'prod' : 'sand';
  const keyPrefix = isProduction ? 'ngw_prod_' : 'ngw_sand_';
  const rawApiKey = generateRawApiKey(environmentPrefix, project.slug);
  const keyHash = await hashApiKey(rawApiKey);
  const keyPreview = extractKeyPreview(rawApiKey);

  const apiKeyRecord = await apiKeyRepository.insert({
    project_id: projectId,
    name,
    key_prefix: keyPrefix,
    key_hash: keyHash,
    key_preview: keyPreview,
    environment,
    allowed_ips: allowedIps || [],
    scopes,
    expires_at: expiresAt ?? null
  });

  logger.info({ keyId: apiKeyRecord.id, projectId }, 'API Key generated');
  writeAuditLog({ userId, action: 'GENERATE_API_KEY', targetEntity: 'api_keys', detail: `Generated key '${name}' for project '${project.name}'` });
  return { rawApiKey, apiKeyInfo: apiKeyRecord };
}

export async function regenerateApiKey(keyId, userId = null, userRole = 'user') {
  const existingKey = await assertKeyOwnership(keyId, userId, userRole);

  const environmentPrefix = existingKey.environment === 'production' ? 'prod' : 'sand';
  const rawApiKey = generateRawApiKey(environmentPrefix, existingKey.projects.slug);
  const keyHash = await hashApiKey(rawApiKey);
  const keyPreview = extractKeyPreview(rawApiKey);

  const updatedKey = await apiKeyRepository.updateById(keyId, {
    key_hash: keyHash,
    key_preview: keyPreview,
    last_used_at: null,
    is_active: true
  });

  logger.info({ keyId }, 'API Key regenerated');
  writeAuditLog({ userId, action: 'REGENERATE_API_KEY', targetEntity: 'api_keys', detail: `Regenerated key '${existingKey.name}'` });
  return { rawApiKey, apiKeyInfo: updatedKey };
}

export async function deactivateApiKey(keyId, userId = null, userRole = 'user') {
  await assertKeyOwnership(keyId, userId, userRole);

  const deactivatedKey = await apiKeyRepository.updateById(keyId, { is_active: false, revoked_at: new Date().toISOString() });
  if (!deactivatedKey) {
    throw new AppError('API Key not found', 404, 'NOT_FOUND');
  }

  logger.info({ keyId }, 'API Key deactivated');
  writeAuditLog({ userId, action: 'DEACTIVATE_API_KEY', targetEntity: 'api_keys', detail: `Deactivated key ID ${keyId}` });
  return deactivatedKey;
}

export async function updateApiKey(keyId, payload, userId = null, userRole = 'user') {
  await assertKeyOwnership(keyId, userId, userRole);

  const validation = updateApiKeySchema.safeParse(payload);
  if (!validation.success) {
    throw new AppError(validation.error.errors[0]?.message || 'Invalid API key payload', 400, 'VALIDATION_ERROR', validation.error.errors);
  }

  const updateFields = {};
  if (validation.data.name !== undefined) updateFields.name = validation.data.name;
  if (validation.data.allowedIps !== undefined) updateFields.allowed_ips = validation.data.allowedIps;
  if (validation.data.scopes !== undefined) updateFields.scopes = validation.data.scopes;
  if (validation.data.expiresAt !== undefined) {
    if (validation.data.expiresAt && new Date(validation.data.expiresAt).getTime() <= Date.now()) {
      throw new AppError('expiresAt must be a future timestamp.', 400, 'VALIDATION_ERROR');
    }
    updateFields.expires_at = validation.data.expiresAt;
  }

  const updatedKey = await apiKeyRepository.updateById(keyId, updateFields);
  if (!updatedKey) {
    throw new AppError('API Key not found', 404, 'NOT_FOUND');
  }

  logger.info({ keyId }, 'API Key updated');
  writeAuditLog({ userId, action: 'UPDATE_API_KEY', targetEntity: 'api_keys', detail: `Updated key ID ${keyId}` });
  return updatedKey;
}

export async function deleteApiKey(keyId, userId = null, userRole = 'user') {
  const existing = await assertKeyOwnership(keyId, userId, userRole);

  await apiKeyRepository.deleteById(keyId);
  logger.info({ keyId }, 'API Key deleted');
  writeAuditLog({ userId, action: 'DELETE_API_KEY', targetEntity: 'api_keys', detail: `Deleted key '${existing.name}' (ID ${keyId})` });
  return { deleted: true };
}

export async function deleteProject(projectId, userId = null, userRole = 'user') {
  const existing = await assertProjectOwnership(projectId, userId, userRole);

  await projectRepository.deleteById(projectId);
  logger.info({ projectId }, 'Project deleted');
  writeAuditLog({ userId, action: 'DELETE_PROJECT', targetEntity: 'projects', detail: `Deleted project '${existing.name}' (ID ${projectId})` });
  return { deleted: true };
}

export { listTemplates, createTemplate, updateTemplate, deleteTemplate } from './templateService.js';

export async function listVendors() {
  const vendors = await vendorRepository.findAllOrderedByPriority();
  return vendors.map(({ credential_encrypted, credential_iv, credential_auth_tag, ...meta }) => meta);
}

export async function createVendor(payload, userId = null) {
  const validation = createVendorSchema.safeParse(payload);
  if (!validation.success) {
    throw new AppError('Invalid vendor payload', 400, 'VALIDATION_ERROR', validation.error.errors);
  }

  const { provider, name, channel, credentials, priority } = validation.data;
  const { encryptedData, iv, authTag, keyVersion } = encryptAES(JSON.stringify(credentials));

  const registeredVendor = await vendorRepository.insert({
    name,
    provider,
    channel: channel.toUpperCase(),
    credential_encrypted: encryptedData,
    credential_iv: iv,
    credential_auth_tag: authTag,
    key_version: keyVersion,
    priority
  });

  logger.info({ vendorId: registeredVendor.id, channel: registeredVendor.channel }, 'Vendor registered');
  writeAuditLog({ userId, action: 'CREATE_VENDOR', targetEntity: 'vendors', detail: `Registered vendor '${name}' for channel ${channel}` });
  return registeredVendor;
}

export async function updateVendor(vendorId, payload, userId = null) {
  const validation = updateVendorSchema.safeParse(payload);
  if (!validation.success) {
    throw new AppError('Invalid vendor payload', 400, 'VALIDATION_ERROR', validation.error.errors);
  }

  const { name, credentials, priority, is_active } = validation.data;
  const updateData = {};

  if (name !== undefined) updateData.name = name;
  if (priority !== undefined) updateData.priority = priority;
  if (is_active !== undefined) updateData.is_active = is_active;

  if (credentials !== undefined) {
    const { encryptedData, iv, authTag, keyVersion } = encryptAES(JSON.stringify(credentials));
    updateData.credential_encrypted = encryptedData;
    updateData.credential_iv = iv;
    updateData.credential_auth_tag = authTag;
    updateData.key_version = keyVersion;
  }

  const updatedVendor = await vendorRepository.updateById(vendorId, updateData);
  if (!updatedVendor) {
    throw new AppError('Vendor not found', 404, 'NOT_FOUND');
  }

  logger.info({ vendorId }, 'Vendor updated');
  writeAuditLog({ userId, action: 'UPDATE_VENDOR', targetEntity: 'vendors', detail: `Updated vendor ID ${vendorId}${credentials !== undefined ? ' (credentials rotated)' : ''}` });
  return updatedVendor;
}

export async function deleteVendor(vendorId, userId = null) {
  const deletedVendor = await vendorRepository.deleteById(vendorId);
  if (!deletedVendor) {
    throw new AppError('Vendor not found', 404, 'NOT_FOUND');
  }

  logger.info({ vendorId }, 'Vendor deleted');
  writeAuditLog({ userId, action: 'DELETE_VENDOR', targetEntity: 'vendors', detail: `Deleted vendor ID ${vendorId}` });
  return deletedVendor;
}
