const db = require('../../config/db');
const { sendSMS } = require('../../services/smsService');
const { sendEmail } = require('../../services/emailService');
const { notifyAdmins } = require('../../services/adminNotificationService');
const { logAuditEvent } = require('../../lib/auditLogger');
const logger = require('../../lib/logger');
const EventTypes = require('../eventTypes');

function buildWelcomeEmailHtml({ fullName, email }) {
  return `
    <div style="font-family: 'Inter', system-ui, -apple-system, sans-serif; max-width: 600px; margin: 20px auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; background-color: #ffffff; box-shadow: 0 4px 12px rgba(15, 23, 42, 0.05);">
      <div style="background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); padding: 40px 30px; text-align: center; color: #ffffff;">
        <h1 style="margin: 0; font-size: 28px; font-weight: 800; letter-spacing: -0.5px;">Welcome to Nova Eye Care!</h1>
        <p style="margin: 8px 0 0 0; font-size: 16px; color: #94a3b8; font-weight: 500;">Your portal to healthier, brighter vision</p>
      </div>
      
      <div style="padding: 40px 30px; color: #334155; line-height: 1.6; font-size: 15px;">
        <p style="margin-top: 0; font-size: 16px;">Hello <strong style="color: #0f172a;">${fullName}</strong>,</p>
        <p>Your account has been successfully created. We are excited to partner with you in managing your eye care and vision wellness.</p>
        
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; margin: 24px 0;">
          <h3 style="margin: 0 0 10px 0; font-size: 14px; text-transform: uppercase; letter-spacing: 0.5px; color: #64748b; font-weight: 700;">Account Details</h3>
          <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
            <tr>
              <td style="padding: 6px 0; color: #64748b; width: 120px;">Email Address</td>
              <td style="padding: 6px 0; color: #0f172a; font-weight: 600;">${email}</td>
            </tr>
          </table>
        </div>

        <div style="text-align: center; margin: 32px 0 16px 0;">
          <a href="${process.env.FRONTEND_URL || 'http://localhost:5173'}/dashboard" style="display: inline-block; background-color: #2563eb; color: #ffffff; font-weight: 700; font-size: 15px; padding: 14px 32px; border-radius: 8px; text-decoration: none;">
            Access Patient Dashboard
          </a>
        </div>
      </div>

      <div style="background-color: #f8fafc; border-top: 1px solid #f1f5f9; padding: 30px; text-align: center; font-size: 12px; color: #64748b; line-height: 1.5;">
        <p style="margin: 0 0 8px 0; font-weight: 600; color: #475569;">Nova Eye Care Clinic</p>
        <p style="margin: 0;">Abuakwa, Kumasi, Ghana | Phones: +233 544 172 089 / +233 246 613 184</p>
        <p style="margin: 12px 0 0 0; font-size: 11px; color: #94a3b8;">&copy; 2026 Nova Eye Care. All rights reserved.</p>
      </div>
    </div>
  `;
}

/**
 * Register Auth & User Domain Event Listeners
 * @param {import('../eventBus')} bus 
 */
function registerAuthListeners(bus) {
  // 1. USER_REGISTERED
  bus.subscribe(EventTypes.USER_REGISTERED, async (payload) => {
    const { user, ip, requestId } = payload;
    const { id, email, fullName, phone, role } = user;

    // (A) In-App Notification
    try {
      await db.query(
        'INSERT INTO notifications (user_id, type, title, message) VALUES ($1, $2, $3, $4)',
        [id, 'account', 'Welcome to Nova Eye Care', `Hello ${fullName}, your account is active and ready.`]
      );
    } catch (err) {
      logger.error('[AuthListener] In-app welcome error:', err);
    }

    // (B) Send Welcome SMS
    if (phone) {
      try {
        const message = `Welcome to Nova Eye Care, ${fullName}! Your account has been successfully created.`;
        await sendSMS(phone, message);
      } catch (err) {
        logger.error('[AuthListener] Welcome SMS error:', err);
      }
    }

    // (C) Send Welcome Email
    if (email) {
      try {
        const html = buildWelcomeEmailHtml({ fullName, email });
        await sendEmail({
          to: email,
          subject: 'Welcome to Nova Eye Care',
          html
        });
      } catch (err) {
        logger.error('[AuthListener] Welcome Email error:', err);
      }
    }

    // (D) Notify Admins
    notifyAdmins(
      'New User Registered',
      `${fullName} (${email}) has just created an account.`,
      'user_activity'
    );

    // (E) Audit Log
    await logAuditEvent({
      userId: id,
      action: 'USER_REGISTERED',
      details: { email, fullName, role },
      ip,
      requestId
    });
  });

  // 2. USER_LOGIN_SUCCESS
  bus.subscribe(EventTypes.USER_LOGIN_SUCCESS, async (payload) => {
    const { userId, email, role, ip, requestId } = payload;
    await logAuditEvent({
      userId,
      action: 'LOGIN_SUCCESS',
      details: { email, role },
      ip,
      requestId
    });
  });

  // 3. USER_LOGIN_FAILED
  bus.subscribe(EventTypes.USER_LOGIN_FAILED, async (payload) => {
    const { userId, email, attempts, attemptsRemaining, isUnknownUser, ip, requestId } = payload;
    await logAuditEvent({
      userId: userId || null,
      action: isUnknownUser ? 'LOGIN_FAILED_UNKNOWN_USER' : 'LOGIN_FAILED',
      details: { email, attempts, attemptsRemaining },
      ip,
      requestId
    });
  });

  // 4. USER_LOCKED
  bus.subscribe(EventTypes.USER_LOCKED, async (payload) => {
    const { userId, email, attempts, lockDuration, ip, requestId } = payload;
    await logAuditEvent({
      userId,
      action: 'ACCOUNT_LOCKED',
      details: { email, attempts, lockDuration },
      ip,
      requestId
    });

    notifyAdmins(
      'Security Alert: Account Locked',
      `Account for ${email} was locked for ${lockDuration} due to repeated failed login attempts.`,
      'security'
    );
  });

  // 5. USER_PASSWORD_UPDATED
  bus.subscribe(EventTypes.USER_PASSWORD_UPDATED, async (payload) => {
    const { userId, email, ip, requestId } = payload;
    await logAuditEvent({
      userId,
      action: 'PASSWORD_UPDATED',
      details: { email },
      ip,
      requestId
    });
  });
}

module.exports = { registerAuthListeners };
