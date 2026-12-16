import express from 'express';
import {
    loginUser, logoutUser, setupTwoFactor, enableTwoFactor, verifyTwoFactor, getMe,
    createInviteLink, getInvite, acceptInvite, getUsers, removeUser, resetUserTwoFactor,
} from '../controllers/auth';
import { verifyToken, requirePending, requireAdmin, optionalSession } from '../middleware/auth';
import { audit, limitByIp } from '../core/access';

const router = express.Router();
// Don't depend on the host app having a JSON body parser; skipped if it already ran.
router.use(express.json({ limit: '10kb' }));

// Sign-in: password, then authenticator (or first-time enrollment)
router.post('/login', limitByIp, loginUser);
router.get('/2fa/setup', requirePending('enroll'), setupTwoFactor);
router.post('/2fa/enable', limitByIp, requirePending('enroll'), enableTwoFactor);
router.post('/2fa/verify', limitByIp, requirePending('2fa'), verifyTwoFactor);
router.post('/logout', optionalSession, logoutUser);
router.get('/me', verifyToken, getMe);

// Invite links (public endpoints are protected by the single-use token)
router.post('/invites', verifyToken, audit('invite-user', req => ({ email: req.body?.email })), requireAdmin, createInviteLink);
router.get('/invites/:token', limitByIp, getInvite);
router.post('/invites/:token/accept', limitByIp, acceptInvite);

// User management (admins)
router.get('/users', verifyToken, requireAdmin, getUsers);
router.delete('/users/:userId', verifyToken, audit('remove-user', req => ({ userId: req.params.userId })), requireAdmin, removeUser);
router.post('/users/:userId/reset-2fa', verifyToken, audit('reset-2fa', req => ({ userId: req.params.userId })), requireAdmin, resetUserTwoFactor);

export default router;
