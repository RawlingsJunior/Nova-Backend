const express = require('express');
const router = express.Router();
const { 
  register, 
  getRegistrationDraft,
  login, 
  logout,
  getSession,
  getMe, 
  mfaSetup,
  mfaEnable,
  mfaDisable,
  mfaVerify,
  adminCreateUser, 
  adminResetPassword, 
  updatePassword,
  getCaptcha,
  sendOtp,
  sendResetOtp,
  verifyResetOtp,
  resetPassword,
  googleLogin
} = require('../controllers/authController');
const { getPendingAdmins, addPendingAdmin, removePendingAdmin } = require('../controllers/adminAuthController');
const { authMiddleware, optionalAuthMiddleware, adminMiddleware, superAdminMiddleware } = require('../middleware/auth');
const { validate, registerValidation, loginValidation } = require('../middleware/validation');

// Public Auth Routes
router.get('/captcha', getCaptcha);
router.post('/send-otp', sendOtp);
router.get('/registration-draft/:ref', getRegistrationDraft);
router.post('/send-reset-otp', sendResetOtp);
router.post('/verify-reset-otp', verifyResetOtp);
router.post('/reset-password', resetPassword);
router.post('/register', registerValidation, validate, register);
router.post('/login', loginValidation, validate, login);
router.post('/google', googleLogin);
router.post('/logout', optionalAuthMiddleware, logout);

// SEC-02: second factor of login — completes the challenge started by /login.
router.post('/mfa/verify', mfaVerify);

// Bootstrap the UI without treating a signed-out visitor as a failed login.
router.get('/session', optionalAuthMiddleware, getSession);

// Protected Auth Routes
router.get('/me', authMiddleware, getMe);
router.post('/update-password', authMiddleware, updatePassword);

// SEC-02: opt-in TOTP MFA enrolment (self-service, any authenticated staff account).
router.post('/mfa/setup', authMiddleware, mfaSetup);
router.post('/mfa/enable', authMiddleware, mfaEnable);
router.post('/mfa/disable', authMiddleware, mfaDisable);

// Admin-only management
router.post('/admin-create-user', authMiddleware, adminMiddleware, adminCreateUser);
router.post('/admin-reset-password', authMiddleware, adminMiddleware, adminResetPassword);
router.get('/pending-admins', authMiddleware, superAdminMiddleware, getPendingAdmins);
router.post('/pending-admins', authMiddleware, superAdminMiddleware, addPendingAdmin);
router.delete('/pending-admins/:email', authMiddleware, superAdminMiddleware, removePendingAdmin);

module.exports = router;
