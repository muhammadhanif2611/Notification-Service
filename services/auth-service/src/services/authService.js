import { writeAuditLog } from '@notification-gateway/database';
import {
  hashApiKey,
  verifyApiKey,
  generateAuthToken,
  generateRefreshToken,
  generateMfaChallengeToken,
  verifyRefreshToken,
  verifyMfaChallengeToken,
  blacklistToken,
  isTokenBlacklisted,
  checkAccountLockout,
  recordFailedAttempt,
  clearFailedAttempts,
  encryptCompact,
  decryptCompact,
  generateTotpSecret,
  buildOtpAuthUri,
  verifyTotpCode,
  generateBackupCodes,
  registerSchema,
  loginSchema,
  adminCreateUserSchema,
  adminUpdateUserSchema,
  createLogger,
} from '@notification-gateway/shared';
import { AppError } from '../middlewares/errorHandler.js';
import * as profileRepository from '../repositories/profileRepository.js';

const logger = createLogger('auth-service');

let dummyHashPromise = null;
function getDummyPasswordHash() {
  if (!dummyHashPromise) {
    dummyHashPromise = hashApiKey('ngw-constant-time-login-padding-secret');
  }
  return dummyHashPromise;
}

function formatUserPayload(profile) {
  return {
    id: profile.id,
    email: profile.email,
    name: profile.name,
    role: profile.role,
    mfa_enabled: Boolean(profile.mfa_enabled),
  };
}

function issueSessionTokens(profile) {
  const claims = {
    userId: profile.id,
    email: profile.email,
    name: profile.name,
    role: profile.role,
  };
  return {
    token: generateAuthToken(claims),
    refreshToken: generateRefreshToken(claims),
    user: formatUserPayload(profile),
  };
}

// Service layer untuk autentikasi JWT, Refresh Token rotation, MFA/TOTP, dan manajemen akun pengguna.
async function createProfile({ email, password, name, role = 'user' }) {
  if (!email || !password || !name) {
    throw new AppError('Email, password, and name are required.', 400, 'VALIDATION_ERROR');
  }

  const cleanEmail = email.toLowerCase().trim();
  const formattedRole = role.toLowerCase() === 'admin' ? 'admin' : 'user';

  const existingProfile = await profileRepository.findByEmail(cleanEmail);
  if (existingProfile) {
    throw new AppError('User with this email already exists.', 409, 'USER_EXISTS');
  }

  const passwordHash = await hashApiKey(password);
  return profileRepository.insert({
    email: cleanEmail,
    password_hash: passwordHash,
    name: name.trim(),
    role: formattedRole,
  });
}

/**
 * Public registration — strictly forces role = 'user' (ignores any role sent in payload)
 * and enforces strong password policy. Can be disabled via ALLOW_PUBLIC_REGISTRATION=false.
 */
export async function registerUser(payload) {
  if (process.env.ALLOW_PUBLIC_REGISTRATION === 'false') {
    throw new AppError('Public registration is disabled. Contact platform administrator.', 403, 'REGISTRATION_DISABLED');
  }

  const validation = registerSchema.safeParse(payload);
  if (!validation.success) {
    throw new AppError(validation.error.errors[0]?.message || 'Invalid registration payload.', 400, 'VALIDATION_ERROR', validation.error.errors);
  }

  const { email, password, name } = validation.data;
  // Never honor `role` from public registration input (prevents privilege escalation).
  const registeredProfile = await createProfile({ email, password, name, role: 'user' });

  writeAuditLog({
    userId: registeredProfile.id,
    action: 'REGISTER_USER',
    targetEntity: 'profiles',
    detail: `Registered ${registeredProfile.email} as ${registeredProfile.role}`,
  });

  return registeredProfile;
}

export async function loginUser(payload) {
  const validation = loginSchema.safeParse(payload);
  if (!validation.success) {
    throw new AppError(validation.error.errors[0]?.message || 'Email and password are required.', 400, 'VALIDATION_ERROR');
  }

  const cleanEmail = validation.data.email.toLowerCase().trim();
  const lockoutKey = `login:${cleanEmail}`;
  const lockState = await checkAccountLockout(lockoutKey);
  if (lockState.locked) {
    throw new AppError(
      `Akun terkunci sementara karena terlalu banyak percobaan login gagal. Coba lagi dalam ${lockState.retryAfterSec} detik.`,
      429,
      'ACCOUNT_LOCKED'
    );
  }

  const userProfile = await profileRepository.findActiveByEmail(cleanEmail);

  if (!userProfile) {
    // Constant-time padding prevents timing-based email enumeration.
    await verifyApiKey(validation.data.password, await getDummyPasswordHash());
    const lockRes = await recordFailedAttempt(lockoutKey, { maxAttempts: 5, windowSec: 900, lockDurationSec: 900 });
    if (lockRes.locked) {
      writeAuditLog({
        userId: null,
        action: 'LOGIN_LOCKED',
        targetEntity: 'profiles',
        detail: `Account login locked for ${cleanEmail} after ${lockRes.attempts} failed attempts`,
      });
    }
    throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }

  const isPasswordValid = await verifyApiKey(validation.data.password, userProfile.password_hash);
  if (!isPasswordValid) {
    const updatedLock = await recordFailedAttempt(lockoutKey, { maxAttempts: 5, windowSec: 900, lockDurationSec: 900 });
    if (updatedLock.locked) {
      writeAuditLog({
        userId: userProfile.id,
        action: 'LOGIN_LOCKED',
        targetEntity: 'profiles',
        detail: `Account ${cleanEmail} locked after ${updatedLock.attempts} failed login attempts`,
      });
      throw new AppError(
        `Akun terkunci sementara karena terlalu banyak percobaan login gagal. Coba lagi dalam ${updatedLock.retryAfterSec} detik.`,
        429,
        'ACCOUNT_LOCKED'
      );
    }
    throw new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
  }

  await clearFailedAttempts(lockoutKey);

  // If 2FA/MFA is enabled on this account, issue a short-lived MFA challenge token first.
  if (userProfile.mfa_enabled && userProfile.mfa_secret_encrypted) {
    const mfaToken = generateMfaChallengeToken({
      userId: userProfile.id,
      email: userProfile.email,
    });
    return {
      mfaRequired: true,
      mfaToken,
      user: formatUserPayload(userProfile),
    };
  }

  const session = issueSessionTokens(userProfile);

  profileRepository.updateLastLogin(userProfile.id);
  writeAuditLog({
    userId: userProfile.id,
    action: 'LOGIN',
    targetEntity: 'profiles',
    detail: `${cleanEmail} logged in`,
  });

  return session;
}

async function verifyTotpOrBackupCode(userProfile, rawCode) {
  const code = String(rawCode || '').trim();
  if (!code) return { valid: false };

  const secret = decryptCompact(userProfile.mfa_secret_encrypted);
  if (verifyTotpCode(secret, code)) {
    return { valid: true, usedBackupIndex: -1 };
  }

  const normalizedBackup = code.toUpperCase();
  const backupHashes = Array.isArray(userProfile.mfa_backup_codes) ? userProfile.mfa_backup_codes : [];
  for (let i = 0; i < backupHashes.length; i += 1) {
    if (await verifyApiKey(normalizedBackup, backupHashes[i])) {
      return { valid: true, usedBackupIndex: i };
    }
  }
  return { valid: false };
}

export async function verifyMfaLogin({ mfaToken, code }) {
  if (!mfaToken || !code) {
    throw new AppError('MFA token and verification code are required.', 400, 'VALIDATION_ERROR');
  }

  const decoded = verifyMfaChallengeToken(mfaToken);
  if (!decoded) {
    throw new AppError('MFA challenge token is invalid or expired.', 401, 'INVALID_MFA_TOKEN');
  }

  if (decoded.jti && await isTokenBlacklisted(decoded.jti)) {
    throw new AppError('MFA challenge token has already been used or invalidated.', 401, 'MFA_TOKEN_USED');
  }

  const mfaLockKey = decoded.jti ? `mfa:${decoded.jti}` : null;
  if (mfaLockKey) {
    const mfaLock = await checkAccountLockout(mfaLockKey);
    if (mfaLock.locked) {
      throw new AppError('Terlalu banyak percobaan kode 2FA gagal. Silakan login ulang.', 429, 'MFA_LOCKED');
    }
  }

  const userProfile = await profileRepository.findById(decoded.userId);
  if (!userProfile?.is_active || !userProfile.mfa_enabled || !userProfile.mfa_secret_encrypted) {
    throw new AppError('Account is inactive or MFA is not enabled.', 401, 'UNAUTHORIZED');
  }

  const check = await verifyTotpOrBackupCode(userProfile, code);
  if (!check.valid) {
    if (mfaLockKey) {
      const attemptState = await recordFailedAttempt(mfaLockKey, { maxAttempts: 5, windowSec: 300, lockDurationSec: 300 });
      if (attemptState.locked) {
        await blacklistToken(decoded.jti, decoded.exp);
        writeAuditLog({
          userId: userProfile.id,
          action: 'MFA_LOCKED',
          targetEntity: 'profiles',
          detail: `MFA challenge locked for ${userProfile.email} after repeated invalid codes`,
        });
        throw new AppError('Terlalu banyak percobaan kode 2FA gagal. Silakan login ulang.', 429, 'MFA_LOCKED');
      }
    }
    throw new AppError('Invalid MFA verification code.', 401, 'INVALID_MFA_CODE');
  }

  // Strictly single-use MFA challenge token: revoke upon successful verification.
  if (decoded.jti) {
    await blacklistToken(decoded.jti, decoded.exp);
  }
  if (mfaLockKey) {
    await clearFailedAttempts(mfaLockKey);
  }

  if (check.usedBackupIndex >= 0) {
    const remainingCodes = [...userProfile.mfa_backup_codes];
    remainingCodes.splice(check.usedBackupIndex, 1);
    await profileRepository.updateMfa(userProfile.id, { mfa_backup_codes: remainingCodes });
  }

  const session = issueSessionTokens(userProfile);
  profileRepository.updateLastLogin(userProfile.id);
  writeAuditLog({
    userId: userProfile.id,
    action: 'LOGIN_MFA',
    targetEntity: 'profiles',
    detail: `${userProfile.email} completed MFA login${check.usedBackupIndex >= 0 ? ' (backup code)' : ''}`,
  });

  return session;
}

export async function refreshSession(refreshToken) {
  if (!refreshToken) {
    throw new AppError('Refresh token is required.', 401, 'MISSING_REFRESH_TOKEN');
  }

  const decoded = verifyRefreshToken(refreshToken);
  if (!decoded) {
    throw new AppError('Refresh token is invalid or expired.', 401, 'INVALID_REFRESH_TOKEN');
  }

  if (decoded.jti && await isTokenBlacklisted(decoded.jti)) {
    throw new AppError('Refresh token has been revoked.', 401, 'TOKEN_REVOKED');
  }

  const userProfile = await profileRepository.findById(decoded.userId);
  if (!userProfile?.is_active) {
    throw new AppError('Account is inactive or no longer exists.', 401, 'ACCOUNT_INACTIVE');
  }

  // Rotate refresh token: revoke the old refresh token immediately.
  if (decoded.jti) {
    await blacklistToken(decoded.jti, decoded.exp);
  }

  return issueSessionTokens(userProfile);
}

export async function logoutUser({ accessJti, accessExp, refreshToken, userId }) {
  if (accessJti) {
    await blacklistToken(accessJti, accessExp);
  }
  if (refreshToken) {
    const decodedRefresh = verifyRefreshToken(refreshToken);
    if (decodedRefresh?.jti) {
      await blacklistToken(decodedRefresh.jti, decodedRefresh.exp);
    }
  }
  if (userId) {
    writeAuditLog({
      userId,
      action: 'LOGOUT',
      targetEntity: 'profiles',
      detail: 'User logged out and tokens revoked',
    });
  }
  return { loggedOut: true };
}

export async function getMfaStatus(userId) {
  if (!userId) throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');
  const userProfile = await profileRepository.findById(userId);
  if (!userProfile) throw new AppError('User not found.', 404, 'NOT_FOUND');

  return {
    mfaEnabled: Boolean(userProfile.mfa_enabled),
    backupCodesRemaining: Array.isArray(userProfile.mfa_backup_codes) ? userProfile.mfa_backup_codes.length : 0,
  };
}

export async function setupMfa(userId) {
  if (!userId) throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');
  const userProfile = await profileRepository.findById(userId);
  if (!userProfile?.is_active) throw new AppError('User not found or inactive.', 404, 'NOT_FOUND');

  const secret = generateTotpSecret();
  const otpauthUrl = buildOtpAuthUri({ secret, email: userProfile.email });

  await profileRepository.updateMfa(userId, {
    mfa_enabled: false,
    mfa_secret_encrypted: encryptCompact(secret),
    mfa_backup_codes: [],
  });

  return { secret, otpauthUrl };
}

export async function enableMfa(userId, code) {
  if (!userId) throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');
  if (!code) throw new AppError('6-digit authenticator code is required.', 400, 'VALIDATION_ERROR');

  const userProfile = await profileRepository.findById(userId);
  if (!userProfile?.mfa_secret_encrypted) {
    throw new AppError('Please initiate MFA setup first.', 400, 'MFA_NOT_INITIALIZED');
  }

  const secret = decryptCompact(userProfile.mfa_secret_encrypted);
  if (!verifyTotpCode(secret, code)) {
    throw new AppError('Invalid authenticator code.', 400, 'INVALID_MFA_CODE');
  }

  const backupCodes = generateBackupCodes(8);
  const hashedBackupCodes = await Promise.all(backupCodes.map((c) => hashApiKey(c)));

  await profileRepository.updateMfa(userId, {
    mfa_enabled: true,
    mfa_backup_codes: hashedBackupCodes,
  });

  writeAuditLog({
    userId,
    action: 'MFA_ENABLED',
    targetEntity: 'profiles',
    detail: `Enabled 2FA TOTP for ${userProfile.email}`,
  });

  return { enabled: true, backupCodes };
}

export async function disableMfa(userId, { password, code }) {
  if (!userId) throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');
  if (!password || !code) {
    throw new AppError('Password and current 2FA code are required to disable MFA.', 400, 'VALIDATION_ERROR');
  }

  const userProfile = await profileRepository.findById(userId);
  if (!userProfile?.mfa_enabled || !userProfile.mfa_secret_encrypted) {
    throw new AppError('MFA is not currently enabled.', 400, 'MFA_NOT_ENABLED');
  }

  const isPasswordValid = await verifyApiKey(password, userProfile.password_hash);
  if (!isPasswordValid) {
    throw new AppError('Invalid password.', 401, 'INVALID_CREDENTIALS');
  }

  const check = await verifyTotpOrBackupCode(userProfile, code);
  if (!check.valid) {
    throw new AppError('Invalid 2FA verification code.', 401, 'INVALID_MFA_CODE');
  }

  await profileRepository.updateMfa(userId, {
    mfa_enabled: false,
    mfa_secret_encrypted: null,
    mfa_backup_codes: [],
  });

  writeAuditLog({
    userId,
    action: 'MFA_DISABLED',
    targetEntity: 'profiles',
    detail: `Disabled 2FA TOTP for ${userProfile.email}`,
  });

  return { enabled: false };
}

export async function listUsers() {
  return profileRepository.findAll();
}

export async function createUserByAdmin(payload) {
  const validation = adminCreateUserSchema.safeParse(payload);
  if (!validation.success) {
    throw new AppError(validation.error.errors[0]?.message || 'Invalid user payload.', 400, 'VALIDATION_ERROR', validation.error.errors);
  }

  const newProfile = await createProfile(validation.data);

  writeAuditLog({
    userId: newProfile.id,
    action: 'ADMIN_CREATE_USER',
    targetEntity: 'profiles',
    detail: `Admin created ${newProfile.role} account for ${newProfile.email}`,
  });

  return newProfile;
}

export async function setUserActive(id, isActive, actorUserId = null) {
  if (actorUserId && id === actorUserId && !isActive) {
    throw new AppError('Admin cannot suspend their own account.', 400, 'CANNOT_MODIFY_SELF');
  }

  const updated = await profileRepository.setActive(id, isActive);

  writeAuditLog({
    userId: actorUserId || id,
    action: isActive ? 'ADMIN_ACTIVATE_USER' : 'ADMIN_SUSPEND_USER',
    targetEntity: 'profiles',
    detail: `User ${updated.email} ${isActive ? 'activated' : 'suspended'}`,
  });

  return updated;
}

export async function deleteUser(id, actorUserId = null) {
  if (actorUserId && id === actorUserId) {
    throw new AppError('Admin cannot delete their own account.', 400, 'CANNOT_MODIFY_SELF');
  }

  await profileRepository.remove(id);

  writeAuditLog({
    userId: actorUserId || id,
    action: 'ADMIN_DELETE_USER',
    targetEntity: 'profiles',
    detail: `User ${id} deleted`,
  });

  return true;
}

export async function updateUser(id, payload, actorUserId = null) {
  const validation = adminUpdateUserSchema.safeParse(payload);
  if (!validation.success) {
    throw new AppError(validation.error.errors[0]?.message || 'Invalid user update payload.', 400, 'VALIDATION_ERROR', validation.error.errors);
  }

  const { name, email, role, password } = validation.data;
  if (actorUserId && id === actorUserId && role && role.toLowerCase() !== 'admin') {
    throw new AppError('Admin cannot demote their own role.', 400, 'CANNOT_MODIFY_SELF');
  }

  const updateData = {};
  if (name) updateData.name = name;
  if (email) updateData.email = email.toLowerCase().trim();
  if (role) updateData.role = role.toLowerCase() === 'admin' ? 'admin' : 'user';
  if (password) updateData.password_hash = await hashApiKey(password);

  const updated = await profileRepository.update(id, updateData);

  writeAuditLog({
    userId: actorUserId || id,
    action: 'ADMIN_UPDATE_USER',
    targetEntity: 'profiles',
    detail: `User ${updated.email} updated`,
  });

  logger.info({ userId: id }, 'User profile updated by admin');
  return updated;
}
