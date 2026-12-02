import { parseCookies } from '@notification-gateway/shared';
import * as authService from '../services/authService.js';

function cookieFlags(maxAgeSeconds) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

function setSessionCookies(res, { token, refreshToken }) {
  res.setHeader('Set-Cookie', [
    `ngw_access_token=${encodeURIComponent(token)}; ${cookieFlags(15 * 60)}`,
    `ngw_refresh_token=${encodeURIComponent(refreshToken)}; ${cookieFlags(7 * 24 * 60 * 60)}`,
  ]);
}

function clearSessionCookies(res) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', [
    `ngw_access_token=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure}`,
    `ngw_refresh_token=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure}`,
  ]);
}

export async function register(req, res, next) {
  try {
    const data = await authService.registerUser(req.body);
    return res.status(201).json({
      success: true,
      message: 'User registered successfully',
      data,
    });
  } catch (err) {
    next(err);
  }
}

export async function login(req, res, next) {
  try {
    const data = await authService.loginUser(req.body);
    if (!data.mfaRequired && data.token && data.refreshToken) {
      setSessionCookies(res, data);
    }
    return res.json({
      success: true,
      message: data.mfaRequired ? 'MFA verification required' : 'Login successful',
      data,
    });
  } catch (err) {
    next(err);
  }
}

export async function verifyMfaLogin(req, res, next) {
  try {
    const data = await authService.verifyMfaLogin(req.body || {});
    setSessionCookies(res, data);
    return res.json({
      success: true,
      message: 'MFA verification successful',
      data,
    });
  } catch (err) {
    next(err);
  }
}

export async function refresh(req, res, next) {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const refreshToken = req.body?.refreshToken || cookies.ngw_refresh_token;
    const data = await authService.refreshSession(refreshToken);
    setSessionCookies(res, data);
    return res.json({
      success: true,
      message: 'Session refreshed',
      data,
    });
  } catch (err) {
    next(err);
  }
}

export async function logout(req, res, next) {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const refreshToken = req.body?.refreshToken || cookies.ngw_refresh_token;
    await authService.logoutUser({
      accessJti: req.user?.tokenJti,
      accessExp: req.user?.tokenExp,
      refreshToken,
      userId: req.user?.userId,
    });
    clearSessionCookies(res);
    return res.json({ success: true, message: 'Logged out successfully' });
  } catch (err) {
    next(err);
  }
}

export async function getMfaStatus(req, res, next) {
  try {
    const data = await authService.getMfaStatus(req.user?.userId);
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

export async function setupMfa(req, res, next) {
  try {
    const data = await authService.setupMfa(req.user?.userId);
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

export async function enableMfa(req, res, next) {
  try {
    const data = await authService.enableMfa(req.user?.userId, req.body?.code);
    return res.json({ success: true, message: '2FA berhasil diaktifkan.', data });
  } catch (err) {
    next(err);
  }
}

export async function disableMfa(req, res, next) {
  try {
    const data = await authService.disableMfa(req.user?.userId, req.body || {});
    return res.json({ success: true, message: '2FA berhasil dinonaktifkan.', data });
  } catch (err) {
    next(err);
  }
}

export async function listUsers(_req, res, next) {
  try {
    const data = await authService.listUsers();
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

export async function createUser(req, res, next) {
  try {
    const data = await authService.createUserByAdmin(req.body);
    return res.status(201).json({
      success: true,
      message: 'User created successfully',
      data,
    });
  } catch (err) {
    next(err);
  }
}

export async function setUserStatus(req, res, next) {
  try {
    const data = await authService.setUserActive(req.params.id, req.body.is_active, req.user?.userId);
    return res.json({
      success: true,
      message: 'User status updated',
      data,
    });
  } catch (err) {
    next(err);
  }
}

export async function deleteUser(req, res, next) {
  try {
    await authService.deleteUser(req.params.id, req.user?.userId);
    return res.json({
      success: true,
      message: 'User deleted successfully',
    });
  } catch (err) {
    next(err);
  }
}

export async function updateUser(req, res, next) {
  try {
    const data = await authService.updateUser(req.params.id, req.body, req.user?.userId);
    return res.json({
      success: true,
      message: 'User updated successfully',
      data,
    });
  } catch (err) {
    next(err);
  }
}
