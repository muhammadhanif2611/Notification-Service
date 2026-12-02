import { writeAuditLog } from '@notification-gateway/database';
import { AppError } from '../middlewares/errorHandler.js';
import * as callbackLogRepository from '../repositories/callbackLogRepository.js';

const VALID_CHANNELS = ['WHATSAPP', 'EMAIL'];
const VALID_REASONS = ['HARD_BOUNCE', 'SPAM_COMPLAINT', 'UNSUBSCRIBE', 'MANUAL'];
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Controller: Suppression List — daftar kontak terblokir per channel (admin only via gateway)

export async function listSuppressions(req, res, next) {
  try {
    const channel = req.query.channel ? String(req.query.channel).toUpperCase() : null;
    if (channel && channel !== 'ALL' && !VALID_CHANNELS.includes(channel)) {
      throw new AppError('Invalid channel filter', 400, 'VALIDATION_ERROR');
    }
    const data = await callbackLogRepository.findSuppressions(channel);
    return res.json({ success: true, data });
  } catch (err) { next(err); }
}

export async function createSuppression(req, res, next) {
  try {
    const { contact, channel, reason = 'MANUAL', notes = null, sourceLogId = null } = req.body || {};
    const cleanContact = typeof contact === 'string' ? contact.trim() : '';
    const normalizedChannel = typeof channel === 'string' ? channel.trim().toUpperCase() : '';

    if (!cleanContact || cleanContact.length < 3 || cleanContact.length > 255) {
      throw new AppError('contact must be between 3 and 255 characters', 400, 'VALIDATION_ERROR');
    }
    if (!VALID_CHANNELS.includes(normalizedChannel)) throw new AppError('Invalid channel', 400, 'VALIDATION_ERROR');
    if (!VALID_REASONS.includes(reason)) throw new AppError('Invalid reason', 400, 'VALIDATION_ERROR');
    if (notes !== null && notes !== undefined && (typeof notes !== 'string' || notes.length > 500)) {
      throw new AppError('notes must be a string up to 500 characters', 400, 'VALIDATION_ERROR');
    }

    const data = await callbackLogRepository.insertSuppression({
      contact: cleanContact,
      channel: normalizedChannel,
      reason,
      notes: notes || null,
      sourceLogId,
    });

    writeAuditLog({
      userId: req.user?.userId || null,
      action: 'CREATE_SUPPRESSION',
      targetEntity: 'suppression_list',
      detail: `Added suppression entry ${data.id} (${normalizedChannel}, ${reason})`,
    });

    return res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
}

export async function deleteSuppression(req, res, next) {
  try {
    if (!UUID_REGEX.test(req.params.id || '')) {
      throw new AppError('Invalid suppression ID format', 400, 'VALIDATION_ERROR');
    }
    const existing = await callbackLogRepository.findSuppressionById(req.params.id);
    if (!existing) throw new AppError('Suppression entry not found', 404, 'NOT_FOUND');

    await callbackLogRepository.deleteSuppression(req.params.id);

    writeAuditLog({
      userId: req.user?.userId || null,
      action: 'DELETE_SUPPRESSION',
      targetEntity: 'suppression_list',
      detail: `Removed suppression entry ${req.params.id}`,
    });

    return res.json({ success: true, data: { deleted: true } });
  } catch (err) { next(err); }
}
