import express from 'express';
import * as authController from '../controllers/authController.js';

/**
 * Routes untuk authentication, refresh token, MFA/2FA, dan user management.
 * Base path: /auth
 */
const router = express.Router();

// Authentication & session lifecycle
router.post('/register', authController.register);
router.post('/login', authController.login);
router.post('/mfa/verify-login', authController.verifyMfaLogin);
router.post('/refresh', authController.refresh);
router.post('/logout', authController.logout);

// MFA / 2FA management (authenticated user)
router.get('/mfa/status', authController.getMfaStatus);
router.post('/mfa/setup', authController.setupMfa);
router.post('/mfa/enable', authController.enableMfa);
router.post('/mfa/disable', authController.disableMfa);

// User management routes (admin only — enforced by Gateway roleCheck)
router.get('/users', authController.listUsers);
router.post('/users', authController.createUser);
router.put('/users/:id/status', authController.setUserStatus);
router.put('/users/:id', authController.updateUser);
router.delete('/users/:id', authController.deleteUser);

export default router;
