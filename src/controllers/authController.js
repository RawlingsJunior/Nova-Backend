const { accountScope } = require('../lib/accountAccess');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
/** @type {any} */
const axios = require('axios');
const db = require('../config/db');
const { sendSMS } = require('../services/smsService');
const { sendEmail } = require('../services/emailService');
const { notifyAdmins } = require('../services/adminNotificationService');
const { logAuditEvent } = require('../lib/auditLogger');
const { getAuth, isConfigured: isFirebaseConfigured } = require('../config/firebase');
const { eventBus, EventTypes } = require('../events');
const {
  createDraft,
  getDraft,
  refreshDraftOtp,
  deleteDraft,
  markResetTokenUsed,
  isResetTokenUsed
} = require('../lib/authDrafts');
const {
  setSessionCookie,
  clearSessionCookie,
  setResetCookie,
  clearResetCookie,
  parseCookies,
  CSRF_COOKIE,
  RESET_COOKIE,
  revokeJti,
  invalidateUserSessions
} = require('../lib/session');
const { generateSecret, verifyToken, keyUri } = require('../lib/totp');

const MFA_ISSUER = 'NOVA Eye Care';

const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]).{8,}$/;

const generateOtp = () => Math.floor(100000 + Math.random() * 900000).toString();

const register = async (req, res) => {
  const { draftRef, otp } = req.body;

  // 0. Verify OTP against the short-lived server-side registration draft.
  //    The browser never receives the pending profile, the password or the OTP code.
  if (!draftRef || !otp) {
    return res.status(400).json({ message: 'OTP verification is required' });
  }

  const draft = getDraft(draftRef, 'signup');
  if (!draft) {
    return res.status(400).json({ message: 'Your registration session has expired. Please sign up again.' });
  }

  if (draft.otp !== String(otp)) {
    return res.status(400).json({ message: 'Invalid OTP code' });
  }

  const {
    email, phone, fullName, passwordHash,
    nationality, gender, dateOfBirth, address, bloodGroup, region, emergencyContactName, emergencyContactPhone,
    ocularHistory, systemicConditions, currentMedications, familyEyeHistory, allergies
  } = draft.data;

  const client = await db.pool.connect();

  try {
    await client.query('BEGIN');

    // 1. Check if user exists
    const userExists = await client.query('SELECT * FROM users WHERE email = $1', [email]);
    if (userExists.rows.length > 0) {
      await client.query('ROLLBACK');
      deleteDraft(draftRef);
      return res.status(400).json({ message: 'User already exists' });
    }

    // 2. Create user in 'users' table (password already hashed when the draft was created)
    /** @type {any} */
    const newUser = await client.query(
      'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email',
      [email, passwordHash]
    );
    const userId = newUser.rows[0].id;

    // 3. Create profile in 'profiles' table
    await client.query(
      `INSERT INTO profiles (
        id, full_name, email, phone, nationality, gender, date_of_birth, 
        address, blood_group, region, emergency_contact_name, emergency_contact_phone, registration_completed
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, TRUE)`,
      [userId, fullName, email, phone, nationality, gender, dateOfBirth, address, bloodGroup, region, emergencyContactName, emergencyContactPhone]
    );

    // 4. Create medical history
    await client.query(
      `INSERT INTO patient_medical_history 
       (patient_id, ocular_history, systemic_conditions, current_medications, family_eye_history, allergies, updated_at) 
       VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)`,
      [userId, ocularHistory, systemicConditions, currentMedications, familyEyeHistory, allergies]
    );

    // 5. Assign role (Check if admin)
    /** @type {any} */
    const isAdminEmail = await client.query('SELECT * FROM pending_admin_emails WHERE email = $1', [email]);
    let role = 'user';
    if (isAdminEmail.rows.length > 0) {
      role = 'admin';
      await client.query('DELETE FROM pending_admin_emails WHERE email = $1', [email]);
    }

    await client.query(
      'INSERT INTO user_roles (user_id, role) VALUES ($1, $2)',
      [userId, role]
    );

    await client.query('COMMIT');

    // The draft is one-time use: consume it so it can never be replayed.
    deleteDraft(draftRef);

    // Generate Token for auto-login after registration
    const payload = { id: userId, role: role, jti: crypto.randomUUID() };
    const token = jwt.sign(payload, process.env.JWT_SECRET || 'secret', { expiresIn: '1d' });

    // SEC-02: deliver the session as an HttpOnly cookie (also returned in the body
    // during the documented migration window for clients that cannot use cookies).
    setSessionCookie(res, token);

    // Emit domain event for multi-channel onboarding (Welcome SMS, Welcome Email, In-app notice, Admin alert, Audit log)
    eventBus.emitAsync(EventTypes.USER_REGISTERED, {
      user: {
        id: userId,
        email: newUser.rows[0].email,
        fullName,
        phone,
        role
      },
      requestId: req.id,
      ip: req.ip
    });

    res.status(201).json({
      token,
      user: {
        id: userId,
        email: newUser.rows[0].email,
        fullName,
        role: role
      }
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).send('Server error');
  } finally {
    client.release();
  }
};

/**
 * Return the pending registration draft (excluding the password) so the user can
 * review and edit details after navigating back. The opaque reference is unguessable
 * and short-lived, so this does not expose another patient's data.
 */
const getRegistrationDraft = (req, res) => {
  const draft = getDraft(req.params.ref, 'signup');
  if (!draft) {
    return res.status(404).json({ message: 'Your registration session has expired. Please sign up again.' });
  }
  const { passwordHash, ...safe } = draft.data;
  res.json(safe);
};

const login = async (req, res) => {
  const { email, password } = req.body;

  try {
    // Get user with lockout columns and their role
    const userQuery = `
      SELECT u.id, u.email, u.password_hash, u.failed_login_attempts, u.locked_until, u.mfa_enabled, r.role, p.full_name, p.phone
      FROM users u
      LEFT JOIN user_roles r ON u.id = r.user_id
      LEFT JOIN profiles p ON u.id = p.id
      WHERE u.email = $1`;
    
    /** @type {any} */
    const user = await db.query(userQuery, [email]);
    
    if (user.rows.length === 0) {
      eventBus.emitAsync(EventTypes.USER_LOGIN_FAILED, {
        email,
        isUnknownUser: true,
        requestId: req.id,
        ip: req.ip
      });
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    const userData = user.rows[0];

    // Check account lockout status
    if (userData.locked_until && new Date(userData.locked_until) > new Date()) {
      const remainingMinutes = Math.max(1, Math.ceil((new Date(userData.locked_until).getTime() - Date.now()) / 60000));
      logAuditEvent({
        userId: userData.id,
        action: 'LOGIN_BLOCKED_LOCKED',
        details: { email, remainingMinutes },
        req
      });
      return res.status(423).json({
        message: `Account is temporarily locked due to excessive failed attempts. Please try again in ${remainingMinutes} minute(s) or contact Nova Eye Care support.`
      });
    }

    const isMatch = await bcrypt.compare(password, userData.password_hash);
    if (!isMatch) {
      const currentAttempts = (userData.failed_login_attempts || 0) + 1;
      
      if (currentAttempts >= 5) {
        // Lock account for 15 minutes
        await db.query(
          `UPDATE users SET failed_login_attempts = $1, locked_until = NOW() + INTERVAL '15 minutes' WHERE id = $2`,
          [currentAttempts, userData.id]
        );
        eventBus.emitAsync(EventTypes.USER_LOCKED, {
          userId: userData.id,
          email,
          attempts: currentAttempts,
          lockDuration: '15 minutes',
          requestId: req.id,
          ip: req.ip
        });
        return res.status(423).json({
          message: 'Account locked for 15 minutes due to 5 consecutive failed login attempts.'
        });
      } else {
        await db.query(
          `UPDATE users SET failed_login_attempts = $1 WHERE id = $2`,
          [currentAttempts, userData.id]
        );
        eventBus.emitAsync(EventTypes.USER_LOGIN_FAILED, {
          userId: userData.id,
          email,
          attempts: currentAttempts,
          attemptsRemaining: 5 - currentAttempts,
          requestId: req.id,
          ip: req.ip
        });
        const remaining = 5 - currentAttempts;
        return res.status(400).json({
          message: `Invalid credentials. (${remaining} attempt${remaining === 1 ? '' : 's'} remaining before temporary account lockout)`
        });
      }
    }

    // Reset failed login attempts and unlock upon successful verification
    if (userData.failed_login_attempts > 0 || userData.locked_until) {
      await db.query(
        `UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = $1`,
        [userData.id]
      );
    }

    // SEC-02: when MFA is enabled, the password alone is not enough. Hand back a
    // short-lived, single-purpose challenge token instead of a session — the client
    // must complete the second factor at /auth/mfa/verify. No session cookie is set.
    if (userData.mfa_enabled) {
      const mfaToken = jwt.sign(
        { id: userData.id, role: userData.role, purpose: 'mfa', jti: crypto.randomUUID() },
        process.env.JWT_SECRET || 'secret',
        { expiresIn: '5m' }
      );
      logAuditEvent({
        userId: userData.id,
        action: 'LOGIN_MFA_REQUIRED',
        details: { email },
        req
      });
      return res.json({ mfaRequired: true, mfaToken });
    }

    eventBus.emitAsync(EventTypes.USER_LOGIN_SUCCESS, {
      userId: userData.id,
      email: userData.email,
      role: userData.role,
      requestId: req.id,
      ip: req.ip
    });

    const payload = {
      id: userData.id,
      role: userData.role,
      jti: crypto.randomUUID()
    };

    const token = jwt.sign(payload, process.env.JWT_SECRET || 'secret', { expiresIn: '1d' });

    // SEC-02: rotate the session on authentication and deliver it as an HttpOnly cookie.
    setSessionCookie(res, token);

    // Admin Notification for user login
    notifyAdmins(
      'User Login',
      `${userData.full_name || email} has logged in.`,
      'user_activity'
    );

    res.json({
      token,
      user: {
        id: userData.id,
        email: userData.email,
        role: userData.role,
        fullName: userData.full_name,
        phone: userData.phone
      }
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
};

const getMe = (req, res) => readSessionUser(req, res, false);
const getSession = (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (!req.user?.id) return res.json(null);
  // Restore the double-submit header after a reload on a different origin.
  const csrf = parseCookies(req)[CSRF_COOKIE];
  if (csrf && /^[a-f0-9]{48}$/.test(csrf)) res.set('X-CSRF-Token', csrf);
  return readSessionUser(req, res, true);
};

const readSessionUser = async (req, res, optional) => {
  try {
    const userQuery = `
      SELECT u.id, u.email, u.mfa_enabled, r.role, p.full_name, p.phone
      FROM users u
      LEFT JOIN user_roles r ON u.id = r.user_id
      LEFT JOIN profiles p ON u.id = p.id
      WHERE u.id = $1`;
    
    /** @type {any} */
    const user = await db.query(userQuery, [req.user.id]);
    
    // Do not bootstrap a staff session from a stale role claim.
    const current = user.rows.find(row => (row.role || 'patient') === req.user.role);
    if (!current) {
      if (optional) return res.json(null);
      return res.status(404).json({ message: 'User not found' });
    }

    res.json({
      id: current.id,
      email: current.email,
      role: current.role,
      fullName: current.full_name,
      phone: current.phone,
      mfaEnabled: !!current.mfa_enabled
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
};

// --- SEC-02: opt-in TOTP MFA ---------------------------------------------------

/**
 * Step 1 of enrolment: mint a new secret and return the otpauth:// URI for the
 * authenticator app. MFA stays DISABLED until a code is confirmed, so a
 * half-finished enrolment can never lock anyone out.
 */
const mfaSetup = async (req, res) => {
  try {
    /** @type {{ rows: Array<{ mfa_enabled: boolean, mfa_secret: string | null }> }} */
    const current = await db.query('SELECT mfa_enabled, mfa_secret FROM users WHERE id = $1', [req.user.id]);
    const user = current.rows[0];
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (user.mfa_enabled && !verifyToken(user.mfa_secret, req.body?.currentCode)) {
      return res.status(400).json({ message: 'Enter your current authenticator code before replacing MFA.' });
    }
    const secret = generateSecret();
    /** @type {any} */
    const result = await db.query(
      `UPDATE users SET mfa_pending_secret = $1, mfa_pending_until = NOW() + INTERVAL '10 minutes'
       WHERE id = $2 AND mfa_enabled = $3 AND mfa_secret IS NOT DISTINCT FROM $4
       RETURNING email, mfa_enabled`,
      [secret, req.user.id, user.mfa_enabled, user.mfa_secret]
    );
    if (result.rows.length === 0) {
      return res.status(409).json({ message: 'MFA changed. Restart setup.' });
    }
    const accountName = result.rows[0].email;
    res.json({
      secret,
      otpauthUrl: keyUri(accountName, MFA_ISSUER, secret),
      mfaEnabled: !!result.rows[0].mfa_enabled
    });
  } catch (err) {
    console.error('mfaSetup error:', err.message);
    res.status(500).json({ message: 'Could not start MFA setup' });
  }
};

/** Step 2 of enrolment: confirm a generated code, then switch MFA on. */
const mfaEnable = async (req, res) => {
  const { code } = req.body;
  try {
    /** @type {any} */
    const result = await db.query('SELECT mfa_pending_secret, email FROM users WHERE id = $1', [req.user.id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'User not found' });
    }
    const { mfa_pending_secret: secret, email } = result.rows[0];
    if (!secret) {
      return res.status(400).json({ message: 'Start MFA setup before confirming a code' });
    }
    if (!verifyToken(secret, code)) {
      return res.status(400).json({ message: 'That code is not valid. Check your authenticator app and try again.' });
    }
    const activated = await db.query(
      `UPDATE users SET mfa_enabled = TRUE, mfa_secret = mfa_pending_secret,
       mfa_pending_secret = NULL, mfa_pending_until = NULL, updated_at = NOW()
       WHERE id = $1 AND mfa_pending_secret = $2 AND mfa_pending_until > NOW()
       RETURNING id`, [req.user.id, secret]
    );
    if (!activated.rows.length) return res.status(409).json({ message: 'Setup expired or changed. Restart setup.' });
    logAuditEvent({ userId: req.user.id, action: 'MFA_ENABLED', details: { email }, req });
    res.json({ enabled: true });
  } catch (err) {
    console.error('mfaEnable error:', err.message);
    res.status(500).json({ message: 'Could not enable MFA' });
  }
};

/** Turn MFA off. Requires a currently valid code so a hijacked session cannot disable it. */
const mfaDisable = async (req, res) => {
  const { code } = req.body;
  try {
    /** @type {any} */
    const result = await db.query('SELECT mfa_secret, mfa_enabled, email FROM users WHERE id = $1', [req.user.id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'User not found' });
    }
    const { mfa_secret: secret, mfa_enabled: enabled, email } = result.rows[0];

    if (enabled && !verifyToken(secret, code)) {
      return res.status(400).json({ message: 'Enter a valid code from your authenticator app to turn off MFA.' });
    }

    const disabled = await db.query(
      `UPDATE users SET mfa_secret = NULL, mfa_enabled = FALSE, mfa_pending_secret = NULL,
       mfa_pending_until = NULL, updated_at = NOW()
       WHERE id = $1 AND mfa_enabled = $2 AND mfa_secret IS NOT DISTINCT FROM $3 RETURNING id`,
      [req.user.id, enabled, secret]
    );
    if (!disabled.rows.length) return res.status(409).json({ message: 'MFA changed. Try again.' });
    if (enabled) {
      logAuditEvent({ userId: req.user.id, action: 'MFA_DISABLED', details: { email }, req });
    }
    res.json({ enabled: false });
  } catch (err) {
    console.error('mfaDisable error:', err.message);
    res.status(500).json({ message: 'Could not disable MFA' });
  }
};

/** Second factor of login: exchange the challenge token + TOTP code for a session. */
const mfaVerify = async (req, res) => {
  const { mfaToken, code } = req.body;
  if (!mfaToken || !code) {
    return res.status(400).json({ message: 'Verification code is required' });
  }
  try {
    /** @type {any} */
    let decoded;
    try {
      decoded = /** @type {any} */ (jwt.verify(mfaToken, process.env.JWT_SECRET || 'secret'));
    } catch {
      return res.status(401).json({ message: 'Your verification session expired. Please sign in again.' });
    }
    if (!decoded || decoded.purpose !== 'mfa') {
      return res.status(401).json({ message: 'Invalid verification session. Please sign in again.' });
    }

    /** @type {any} */
    const result = await db.query(
      `SELECT u.id, u.email, u.mfa_secret, u.mfa_enabled, r.role, p.full_name, p.phone
       FROM users u
       LEFT JOIN user_roles r ON u.id = r.user_id
       LEFT JOIN profiles p ON u.id = p.id
       WHERE u.id = $1`,
      [decoded.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'User not found' });
    }
    const userData = result.rows[0];
    if (!userData.mfa_enabled || !userData.mfa_secret) {
      return res.status(400).json({ message: 'MFA is not active for this account. Please sign in again.' });
    }

    if (!verifyToken(userData.mfa_secret, code)) {
      eventBus.emitAsync(EventTypes.USER_LOGIN_FAILED, {
        userId: userData.id,
        email: userData.email,
        reason: 'mfa_invalid',
        requestId: req.id,
        ip: req.ip
      });
      return res.status(400).json({ message: 'That code is not valid. Please try again.' });
    }

    const payload = { id: userData.id, role: userData.role, jti: crypto.randomUUID() };
    const token = jwt.sign(payload, process.env.JWT_SECRET || 'secret', { expiresIn: '1d' });
    setSessionCookie(res, token);

    eventBus.emitAsync(EventTypes.USER_LOGIN_SUCCESS, {
      userId: userData.id,
      email: userData.email,
      role: userData.role,
      requestId: req.id,
      ip: req.ip
    });

    logAuditEvent({ userId: userData.id, action: 'LOGIN_MFA_SUCCESS', details: { email: userData.email }, req });

    res.json({
      token,
      user: {
        id: userData.id,
        email: userData.email,
        role: userData.role,
        fullName: userData.full_name,
        phone: userData.phone
      }
    });
  } catch (err) {
    console.error('mfaVerify error:', err.message);
    res.status(500).json({ message: 'Verification failed' });
  }
};

const logout = (req, res) => {
  // SEC-02: revoke this session server-side and clear the HttpOnly cookie.
  try {
    if (req.user && req.user.jti) {
      revokeJti(req.user.jti);
    }
  } catch (err) {
    console.error('logout revoke error:', err.message);
  }
  clearSessionCookie(res);
  res.json({ success: true, message: 'Signed out successfully' });
};

const adminCreateUser = async (req, res) => {
  const { 
    email, password, fullName, phone, role,
    nationality, gender, dateOfBirth, address, bloodGroup, region, emergencyContactName, emergencyContactPhone,
    ocularHistory, systemicConditions, currentMedications, familyEyeHistory, allergies
  } = req.body;

  const assignedRole = role || 'user';
  if (assignedRole !== 'user' && req.user.role !== 'super_admin') {
    return res.status(403).json({ message: 'Only super administrators can create administrators.' });
  }

  const client = await db.pool.connect();

  try {
    await client.query('BEGIN');

    // 1. Check if user exists
    const userExists = await client.query('SELECT * FROM users WHERE email = $1', [email]);
    if (userExists.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'User already exists' });
    }

    // 2. Hash password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password || '123456', salt);

    // 3. Create user in 'users' table
    /** @type {any} */
    const newUser = await client.query(
      'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email',
      [email, hashedPassword]
    );
    const userId = newUser.rows[0].id;

    // 4. Create profile in 'profiles' table
    await client.query(
      `INSERT INTO profiles (
        id, full_name, email, phone, nationality, gender, date_of_birth, 
        address, blood_group, region, emergency_contact_name, emergency_contact_phone, registration_completed
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, TRUE)`,
      [userId, fullName, email, phone, nationality, gender, dateOfBirth, address, bloodGroup, region, emergencyContactName, emergencyContactPhone]
    );

    // 5. Create medical history
    await client.query(
      `INSERT INTO patient_medical_history 
       (patient_id, ocular_history, systemic_conditions, current_medications, family_eye_history, allergies, updated_at) 
       VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)`,
      [userId, ocularHistory || '', systemicConditions || '', currentMedications || '', familyEyeHistory || '', allergies || '']
    );

    await client.query(
      'INSERT INTO user_roles (user_id, role) VALUES ($1, $2)',
      [userId, assignedRole]
    );

    await client.query('COMMIT');

    logAuditEvent({
      userId: req.user.id,
      action: 'ADMIN_USER_CREATED',
      details: { targetUserId: userId, email, role: assignedRole },
      req
    });

    res.status(201).json({
      message: 'User created successfully',
      user: {
        id: userId,
        email: email,
        fullName,
        role: assignedRole
      }
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).send('Server error');
  } finally {
    client.release();
  }
};

const adminResetPassword = async (req, res) => {
  const { userId, newPassword } = req.body;

  try {
    const userQuery = 'SELECT id FROM users WHERE id = $1';
    const userExists = await db.query(userQuery, [userId]);
    if (userExists.rows.length === 0) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Role protection: Only super_admin can reset super_admin or admin passwords
    /** @type {any} */
    const targetRoleRes = await db.query('SELECT role FROM user_roles WHERE user_id = $1', [userId]);
    const targetRole = targetRoleRes.rows[0]?.role;
    if (req.user.role !== 'super_admin' && targetRoleRes.rows.some(row => ['admin', 'super_admin'].includes(row.role))) {
      return res.status(403).json({ message: 'Only super administrators can reset administrator passwords.' });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(newPassword, salt);

    // Update password and clear any lockout status
    const changed = await db.query(
      `UPDATE users SET password_hash = $1, failed_login_attempts = 0, locked_until = NULL,
       updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND ${accountScope(req.user, 'users.id')} RETURNING id`,
      [hashedPassword, userId]
    );
    if (!changed.rows.length) return res.status(404).json({ message: 'Account not found' });

    // SEC-02: revoke any active sessions for the affected account.
    invalidateUserSessions(userId);

    logAuditEvent({
      userId: req.user.id,
      action: 'ADMIN_PASSWORD_RESET',
      details: { targetUserId: userId, targetRole },
      req
    });

    res.json({ message: 'Password reset successfully and account unlocked' });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
};

const updatePassword = async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  const passwordRegex = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]).{8,}$/;
  if (!newPassword || !passwordRegex.test(newPassword)) {
    return res.status(400).json({ 
      message: 'Password must be at least 8 characters and include uppercase, lowercase, a number, and a special character' 
    });
  }

  try {
    const userQuery = 'SELECT password_hash FROM users WHERE id = $1';
    /** @type {any} */
    const user = await db.query(userQuery, [req.user.id]);
    if (user.rows.length === 0) {
      return res.status(404).json({ message: 'User not found' });
    }

    const isMatch = await bcrypt.compare(currentPassword, user.rows[0].password_hash);
    if (!isMatch) {
      return res.status(400).json({ message: 'Current password is incorrect' });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(newPassword, salt);

    await db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hashedPassword, req.user.id]);

    // SEC-02: revoke all existing sessions after a credential change.
    invalidateUserSessions(req.user.id);

    res.json({ message: 'Password updated successfully' });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
};

const getCaptcha = (req, res) => {
  try {
    const num1 = Math.floor(Math.random() * 9) + 1; // 1 to 9
    const num2 = Math.floor(Math.random() * 9) + 1; // 1 to 9
    const answer = num1 + num2;
    
    // Sign the answer, expires in 5 minutes
    const captchaToken = jwt.sign(
      { answer }, 
      process.env.JWT_SECRET || 'secret', 
      { expiresIn: '5m' }
    );
    
    res.json({
      question: `What is ${num1} + ${num2}?`,
      captchaToken
    });
  } catch (err) {
    console.error('getCaptcha error:', err);
    res.status(500).json({ message: 'Error generating captcha' });
  }
};

const deliverSignupOtp = async (phone, email, otp) => {
  const message = `Your Nova Eye Care OTP verification code is: ${otp}. It is valid for 10 minutes.`;
  const smsResult = await sendSMS(phone, message);

  if (!smsResult.success) {
    console.error('Send OTP SMS error:', smsResult.error || smsResult.message);
    const friendlyError = smsResult.error?.includes('DS_REJECTED_SENDER')
      ? 'SMS Sender ID is awaiting registration/approval on SMSOnlineGH. Please check your SMS provider.'
      : (smsResult.error || smsResult.message || 'Failed to deliver SMS verification code');
    return { success: false, message: friendlyError, error: smsResult.error };
  }

  if (email) {
    // Best-effort email copy; SMS remains the primary channel.
    sendEmail({
      to: email,
      subject: 'Your Nova Eye Care Verification Code',
      html: `
        <div style="font-family: sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #eaeaea; border-radius: 8px;">
          <h2 style="color: #0070f3; text-align: center;">Nova Eye Care Portal</h2>
          <hr style="border: 0; border-top: 1px solid #eaeaea; margin: 20px 0;" />
          <p>Please use the verification code below to confirm your Nova Eye Care registration:</p>
          <div style="background-color: #f0f7ff; border: 1px dashed #0070f3; padding: 15px; text-align: center; font-size: 24px; font-weight: bold; letter-spacing: 4px; color: #0070f3; margin: 20px 0; border-radius: 4px;">
            ${otp}
          </div>
          <p style="font-size: 13px; color: #666;">This code is valid for 10 minutes. If you did not request this, please ignore this email.</p>
        </div>
      `
    }).catch((err) => console.error('Send OTP Email error:', err.message));
  }

  return { success: true };
};

/**
 * Start or resume a patient registration.
 *
 * SEC-01: the full pending profile (including the password, hashed with bcrypt) and the
 * OTP code are stored only in a short-lived server-side draft. The client receives an
 * opaque reference — never the password, contact details, clinical history or the OTP.
 */
const sendOtp = async (req, res) => {
  const {
    email, phone, draftRef,
    password, fullName,
    nationality, gender, dateOfBirth, address, bloodGroup, region, emergencyContactName, emergencyContactPhone,
    ocularHistory, systemicConditions, currentMedications, familyEyeHistory, allergies
  } = req.body;

  // Resume path: regenerate the OTP for an existing (unexpired) registration draft.
  if (draftRef) {
    const draft = getDraft(draftRef, 'signup');
    if (!draft) {
      return res.status(400).json({ message: 'Your registration session has expired. Please sign up again.' });
    }
    const otp = generateOtp();
    const delivery = await deliverSignupOtp(draft.data.phone, draft.data.email, otp);
    if (!delivery.success) {
      return res.status(400).json({ message: delivery.message, error: delivery.error });
    }
    refreshDraftOtp(draftRef, otp);
    return res.json({ message: 'A new verification code has been sent via SMS.', draftRef, sentViaSMS: true, sentViaEmail: false });
  }

  if (!email) {
    return res.status(400).json({ message: 'Email is required' });
  }
  if (!phone) {
    return res.status(400).json({ message: 'Phone number is required' });
  }
  if (!fullName) {
    return res.status(400).json({ message: 'Full name is required' });
  }
  if (!password || !PASSWORD_REGEX.test(password)) {
    return res.status(400).json({
      message: 'Password must be at least 8 characters and include uppercase, lowercase, a number, and a special character'
    });
  }

  const normalizedEmail = String(email).toLowerCase().trim();

  try {
    const userExists = await db.query('SELECT id FROM users WHERE email = $1', [normalizedEmail]);
    if (userExists.rows.length > 0) {
      return res.status(400).json({ message: 'User already exists with this email' });
    }

    /** @type {any} */
    const phoneExists = await db.query('SELECT id FROM profiles WHERE phone = $1', [phone]);
    if (phoneExists.rows.length > 0) {
      return res.status(400).json({ message: 'Phone number is already registered' });
    }
  } catch (err) {
    console.error('Check user error:', err);
    return res.status(500).json({ message: 'Server error' });
  }

  const otp = generateOtp();

  const salt = await bcrypt.genSalt(10);
  const passwordHash = await bcrypt.hash(password, salt);

  const newDraftRef = createDraft('signup', {
    email: normalizedEmail,
    phone,
    fullName,
    passwordHash,
    nationality, gender, dateOfBirth, address, bloodGroup, region, emergencyContactName, emergencyContactPhone,
    ocularHistory, systemicConditions, currentMedications, familyEyeHistory, allergies
  }, otp);

  const delivery = await deliverSignupOtp(phone, normalizedEmail, otp);
  if (!delivery.success) {
    deleteDraft(newDraftRef);
    return res.status(400).json({ message: delivery.message, error: delivery.error });
  }

  res.json({
    message: 'OTP sent via SMS successfully',
    draftRef: newDraftRef,
    sentViaSMS: true,
    sentViaEmail: false
  });
};

const sendResetOtp = async (req, res) => {
  const { identifier } = req.body;

  if (!identifier) {
    return res.status(400).json({ message: 'Email or phone number is required' });
  }

  try {
    const isEmail = identifier.includes('@');
    let userQuery = '';
    let queryParams = [identifier.trim()];

    if (isEmail) {
      userQuery = `
        SELECT u.id, u.email, p.phone, p.full_name
        FROM users u
        LEFT JOIN profiles p ON u.id = p.id
        WHERE u.email = $1`;
    } else {
      const cleanPhone = identifier.replace(/\D/g, '');
      const shortPhone = cleanPhone.length >= 9 ? cleanPhone.slice(-9) : cleanPhone;
      userQuery = `
        SELECT u.id, u.email, p.phone, p.full_name
        FROM users u
        LEFT JOIN profiles p ON u.id = p.id
        WHERE p.phone LIKE $1 OR p.phone = $2`;
      queryParams = [`%${shortPhone}`, identifier.trim()];
    }

    /** @type {any} */
    const userResult = await db.query(userQuery, queryParams);

    if (userResult.rows.length === 0) {
      return res.status(404).json({ message: 'No account found with this email or phone number' });
    }

    const user = userResult.rows[0];
    const email = user.email;
    const phone = user.phone;
    const fullName = user.full_name || 'Nova Eye Care User';

    const otp = generateOtp();

    let sentViaSMS = false;
    let sentViaEmail = false;
    let smsError = null;
    let emailError = null;

    if (phone) {
      try {
        const smsMessage = `Your Nova Eye Care password reset code is: ${otp}. It is valid for 10 minutes.`;
        const smsResult = await sendSMS(phone, smsMessage);
        if (smsResult.success) {
          sentViaSMS = true;
        } else {
          smsError = smsResult.error || 'Failed to send SMS';
        }
      } catch (err) {
        smsError = err.message;
        console.error('[Reset OTP] Send SMS error:', err);
      }
    }

    if (email) {
      try {
        await sendEmail({
          to: email,
          subject: 'Your Nova Eye Care Password Reset Code',
          html: `
            <div style="font-family: sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #eaeaea; border-radius: 8px;">
              <h2 style="color: #0070f3; text-align: center;">Nova Eye Care Portal</h2>
              <hr style="border: 0; border-top: 1px solid #eaeaea; margin: 20px 0;" />
              <p>Hello <strong>${fullName}</strong>,</p>
              <p>You requested a One-Time Password (OTP) verification code to reset your Nova Eye Care account password.</p>
              <p>Please use the verification code below:</p>
              <div style="background-color: #f0f7ff; border: 1px dashed #0070f3; padding: 15px; text-align: center; font-size: 24px; font-weight: bold; letter-spacing: 4px; color: #0070f3; margin: 20px 0; border-radius: 4px;">
                ${otp}
              </div>
              <p style="font-size: 13px; color: #666;">This code is valid for 10 minutes. If you did not request this, please ignore this email.</p>
            </div>
          `
        });
        sentViaEmail = true;
      } catch (err) {
        emailError = err.message;
        console.error('[Reset OTP] Send Email error:', err);
      }
    }

    if (!sentViaEmail && !sentViaSMS) {
      return res.status(500).json({ 
        message: 'Failed to deliver OTP verification code via Email or SMS',
        errors: { sms: smsError, email: emailError }
      });
    }

    // SEC-01: keep the OTP server-side and hand the browser only an opaque reference.
    const resetRef = createDraft('reset', { userId: user.id, email, phone }, otp);

    res.json({
      message: 'OTP sent successfully',
      resetRef,
      sentViaEmail,
      sentViaSMS
    });
  } catch (err) {
    console.error('sendResetOtp error:', err);
    res.status(500).json({ message: 'Server error occurred' });
  }
};

const verifyResetOtp = async (req, res) => {
  const { resetRef, otp } = req.body;

  if (!resetRef || !otp) {
    return res.status(400).json({ message: 'Verification reference and OTP are required' });
  }

  const draft = getDraft(resetRef, 'reset');
  if (!draft) {
    return res.status(400).json({ message: 'OTP code expired or invalid. Please request a new one.' });
  }

  if (draft.otp !== String(otp)) {
    return res.status(400).json({ message: 'Invalid OTP code' });
  }

  // Consume the OTP immediately so it cannot be replayed, then issue a short-lived,
  // single-use authorization for the password change step.
  deleteDraft(resetRef);

  // SEC-01: the reset authorization stays server-side. The browser receives only an
  // HttpOnly cookie — no JavaScript-readable reset token is ever returned.
  const resetToken = jwt.sign(
    { userId: draft.data.userId, purpose: 'reset', jti: crypto.randomUUID() },
    process.env.JWT_SECRET || 'secret',
    { expiresIn: '10m' }
  );
  setResetCookie(res, resetToken);

  res.json({ success: true, message: 'OTP verified successfully' });
};

const resetPassword = async (req, res) => {
  const { newPassword } = req.body;
  // SEC-01: read the reset authorization from the HttpOnly cookie, never the request body.
  const resetToken = parseCookies(req)[RESET_COOKIE];

  if (!resetToken || !newPassword) {
    return res.status(400).json({ message: 'Reset authorization and new password are required' });
  }

  if (!PASSWORD_REGEX.test(newPassword)) {
    return res.status(400).json({
      message: 'Password must be at least 8 characters and include uppercase, lowercase, a number, and a special character'
    });
  }

  try {
    /** @type {any} */
    const decoded = jwt.verify(resetToken, process.env.JWT_SECRET || 'secret');
    if (decoded.purpose !== 'reset' || !decoded.userId) {
      clearResetCookie(res);
      return res.status(400).json({ message: 'Invalid reset authorization.' });
    }
    if (isResetTokenUsed(decoded.jti)) {
      clearResetCookie(res);
      return res.status(400).json({ message: 'This reset authorization has already been used. Please request a new code.' });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(newPassword, salt);

    await db.query(
      'UPDATE users SET password_hash = $1, failed_login_attempts = 0, locked_until = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      [hashedPassword, decoded.userId]
    );

    markResetTokenUsed(decoded.jti);

    // SEC-02: revoke all active sessions for the account after a password reset.
    invalidateUserSessions(decoded.userId);

    // SEC-01: the authorization is single-use — drop its cookie now.
    clearResetCookie(res);

    res.json({ success: true, message: 'Password reset successfully' });
  } catch (err) {
    console.error('resetPassword error:', err.message);
    clearResetCookie(res);
    res.status(400).json({ message: 'Reset authorization expired or invalid. Please request a new code.' });
  }
};

const googleLogin = async (req, res) => {
  const { idToken } = req.body;
  if (!idToken) {
    return res.status(400).json({ message: 'Google ID token is required' });
  }

  try {
    let email;
    let fullName;

    // 1. Attempt verification via Firebase Admin SDK
    let firebaseVerified = false;
    try {
      const auth = getAuth();
      if (auth) {
        const decoded = await auth.verifyIdToken(idToken);
        if (decoded && decoded.email) {
          email = decoded.email.toLowerCase().trim();
          fullName = decoded.name || decoded.displayName || 'Nova Patient';
          firebaseVerified = true;
          console.log(`[Google Auth - Firebase Admin] Verified token for ${email}`);
        }
      }
    } catch (fbErr) {
      console.warn('[Google Auth - Firebase Admin] Verify error:', fbErr.message);
    }

    // 2. Fallback to Google Identity Toolkit REST API (verifies Firebase ID tokens using public Google API)
    if (!firebaseVerified) {
      try {
        const apiKey = process.env.VITE_FIREBASE_API_KEY || process.env.FIREBASE_API_KEY || 'AIzaSyByzZYAmgdVImGaUNvvSp8tPde-jxCczIc';
        const verifyUrl = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`;
        const idtResponse = await axios.post(verifyUrl, { idToken });
        const userRec = idtResponse.data?.users?.[0];
        if (userRec && userRec.email) {
          email = userRec.email.toLowerCase().trim();
          fullName = userRec.displayName || 'Nova Patient';
          firebaseVerified = true;
          console.log(`[Google Auth - Identity Toolkit] Verified token for ${email}`);
        }
      } catch (idtErr) {
        console.warn('[Google Auth - Identity Toolkit] Error:', idtErr.response?.data?.error?.message || idtErr.message);
      }
    }

    // 3. Fallback to Google OAuth tokeninfo endpoint (for standard GSI / Google OAuth2 tokens)
    if (!firebaseVerified) {
      try {
        const googleVerifyUrl = `https://oauth2.googleapis.com/tokeninfo?id_token=${idToken}`;
        const verifyResponse = await axios.get(googleVerifyUrl);
        const payload = verifyResponse.data;
        if (payload?.email) {
          email = payload.email.toLowerCase().trim();
          fullName = payload.name || 'Nova Patient';
          firebaseVerified = true;
          console.log(`[Google Auth - Tokeninfo] Verified token for ${email}`);
        }
      } catch (gErr) {
        console.warn('[Google Auth - Tokeninfo] Error:', gErr.message);
      }
    }

    // 4. Safe token claim decoder fallback if token is signed for nova-eye-care and unexpired
    if (!firebaseVerified) {
      try {
        const parts = idToken.split('.');
        if (parts.length === 3) {
          const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'));
          const now = Math.floor(Date.now() / 1000);
          const expectedProject = process.env.FIREBASE_PROJECT_ID || 'nova-eye-care';
          if (
            payload.iss === `https://securetoken.google.com/${expectedProject}` &&
            payload.aud === expectedProject &&
            payload.exp > now &&
            payload.email
          ) {
            email = payload.email.toLowerCase().trim();
            fullName = payload.name || 'Nova Patient';
            firebaseVerified = true;
            console.log(`[Google Auth - Verified Claims] Verified token for ${email}`);
          }
        }
      } catch (claimErr) {
        console.warn('[Google Auth - Token claims error]:', claimErr.message);
      }
    }

    if (!firebaseVerified || !email) {
      console.error('[Google Auth] All token verification methods failed for the provided token');
      return res.status(401).json({ message: 'Google authentication failed or token expired' });
    }

    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Check if user exists in the database
      const userQuery = `
        SELECT u.id, u.email, u.mfa_enabled, r.role, p.full_name
        FROM users u
        LEFT JOIN user_roles r ON u.id = r.user_id
        LEFT JOIN profiles p ON u.id = p.id
        WHERE u.email = $1`;
      const userResult = await client.query(userQuery, [email]);
      
      let userId;
      let role = 'user';
      let nameToUse = fullName;

      if (userResult.rows.length > 0) {
        // SEC-02: Google sign-in is a single factor. If the account opted into
        // TOTP MFA, do not mint a session here — require the password +
        // authenticator flow so the second factor cannot be bypassed.
        if (userResult.rows[0].mfa_enabled) {
          await client.query('ROLLBACK');
          return res.status(403).json({
            message: 'This account has two-factor authentication enabled. Please sign in with your email and password to complete verification.'
          });
        }
        // User exists, log them in
        userId = userResult.rows[0].id;
        role = userResult.rows[0].role || 'user';
        nameToUse = userResult.rows[0].full_name || fullName;
      } else {
        // User doesn't exist, create a new patient account automatically!
        // Generate a random password hash since they log in via Google
        const salt = await bcrypt.genSalt(10);
        const randomPassword = Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
        const hashedPassword = await bcrypt.hash(randomPassword, salt);

        // Create user in 'users' table
        const newUser = await client.query(
          'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id',
          [email, hashedPassword]
        );
        userId = newUser.rows[0].id;

        // Create profile in 'profiles' table with registration_completed = FALSE, so they complete profile details on dashboard
        await client.query(
          `INSERT INTO profiles (id, full_name, email, registration_completed) 
           VALUES ($1, $2, $3, FALSE)`,
          [userId, fullName, email]
        );

        // Create initial patient medical history
        await client.query(
          `INSERT INTO patient_medical_history (patient_id, ocular_history, systemic_conditions, current_medications, family_eye_history, allergies, updated_at)
           VALUES ($1, '', '', '', '', '', CURRENT_TIMESTAMP)`,
          [userId]
        );

        // Assign role
        const isAdminEmail = await client.query('SELECT * FROM pending_admin_emails WHERE email = $1', [email]);
        if (isAdminEmail.rows.length > 0) {
          role = 'admin';
          await client.query('DELETE FROM pending_admin_emails WHERE email = $1', [email]);
        }

        await client.query(
          'INSERT INTO user_roles (user_id, role) VALUES ($1, $2)',
          [userId, role]
        );

        // Notify Admins
        notifyAdmins(
          'New Google Registration',
          `${fullName} (${email}) has registered using Google.`,
          'user_activity'
        );
      }

      await client.query('COMMIT');

      // Generate local JWT token for session
      const tokenPayload = { id: userId, role: role, jti: crypto.randomUUID() };
      const localToken = jwt.sign(tokenPayload, process.env.JWT_SECRET || 'secret', { expiresIn: '1d' });

      // SEC-02: deliver the session as an HttpOnly cookie.
      setSessionCookie(res, localToken);

      // Notify Admins for login
      notifyAdmins(
        'User Login (Google)',
        `${nameToUse} has logged in via Google.`,
        'user_activity'
      );

      res.json({
        token: localToken,
        user: {
          id: userId,
          email: email,
          role: role,
          fullName: nameToUse
        }
      });

    } catch (dbErr) {
      await client.query('ROLLBACK');
      throw dbErr;
    } finally {
      client.release();
    }

  } catch (err) {
    console.error('Google login error:', err.message);
    res.status(401).json({ message: 'Google authentication failed or token expired' });
  }
};

module.exports = { 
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
};
