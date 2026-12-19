const db = require('../../config/db');
const { sendSMS } = require('../../services/smsService');
const { sendEmail } = require('../../services/emailService');
const { sendPushToUser } = require('../../services/fcmService');
const { notifyAdmins } = require('../../services/adminNotificationService');
const { logAuditEvent } = require('../../lib/auditLogger');
const logger = require('../../lib/logger');
const EventTypes = require('../eventTypes');

/**
 * Build HTML email template for appointment booking confirmation
 */
function buildBookingEmailHtml({ fullName, service, formattedDate, appointmentTime, typeLabel, doctorName, appointmentType }) {
  const isVirtual = (appointmentType || 'in_person') === 'virtual';
  const locationText = isVirtual 
    ? 'Virtual (Meeting link will be shared prior to call)' 
    : 'GE20 Dolores St, Kan Royal Filling Station, Abuakwa, Kumasi';

  return `
    <div style="font-family: 'Inter', system-ui, -apple-system, sans-serif; max-width: 600px; margin: 20px auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; background-color: #ffffff; box-shadow: 0 4px 12px rgba(15, 23, 42, 0.05);">
      <div style="background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%); padding: 36px 30px; text-align: center; color: #ffffff;">
        <h1 style="margin: 0; font-size: 24px; font-weight: 800; letter-spacing: -0.5px;">Appointment Booked!</h1>
        <p style="margin: 6px 0 0 0; font-size: 15px; color: #bfdbfe; font-weight: 500;">Thank you for scheduling with Nova Eye Care</p>
      </div>
      
      <div style="padding: 40px 30px; color: #334155; line-height: 1.6; font-size: 15px;">
        <p style="margin-top: 0;">Hello <strong style="color: #0f172a;">${fullName}</strong>,</p>
        <p>Your appointment has been successfully scheduled. Below are the details of your visit:</p>
        
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px; margin: 24px 0;">
          <h3 style="margin: 0 0 16px 0; font-size: 14px; text-transform: uppercase; letter-spacing: 0.5px; color: #64748b; font-weight: 700; border-bottom: 1px solid #e2e8f0; padding-bottom: 8px;">Visit Details</h3>
          <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
            <tr>
              <td style="padding: 8px 0; color: #64748b; width: 120px;">Service</td>
              <td style="padding: 8px 0; color: #0f172a; font-weight: 600;">${service}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #64748b;">Date</td>
              <td style="padding: 8px 0; color: #0f172a; font-weight: 600;">${formattedDate}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #64748b;">Time</td>
              <td style="padding: 8px 0; color: #0f172a; font-weight: 600;">${appointmentTime}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #64748b;">Type</td>
              <td style="padding: 8px 0; color: #0f172a; font-weight: 600; text-transform: capitalize;">${typeLabel}</td>
            </tr>
            ${doctorName ? `
            <tr>
              <td style="padding: 8px 0; color: #64748b;">Optometrist</td>
              <td style="padding: 8px 0; color: #0f172a; font-weight: 600;">${doctorName}</td>
            </tr>` : ''}
            <tr>
              <td style="padding: 8px 0; color: #64748b;">Location</td>
              <td style="padding: 8px 0; color: #0f172a; font-weight: 600;">${locationText}</td>
            </tr>
          </table>
        </div>

        <div style="background-color: #fef3c7; border-left: 4px solid #d97706; border-radius: 4px; padding: 16px; margin: 24px 0; color: #92400e; font-size: 13px; font-weight: 500;">
          <strong style="display: block; margin-bottom: 4px;">Important Instructions:</strong>
          Please arrive 10 minutes prior to your scheduled time. Remember to bring a valid ID and any optical prescriptions, previous eye drops, or eyeglasses.
        </div>

        <div style="text-align: center; margin: 32px 0 12px 0;">
          <a href="${process.env.FRONTEND_URL || 'http://localhost:5173'}/dashboard" style="display: inline-block; background-color: #0f172a; color: #ffffff; font-weight: 700; font-size: 14px; padding: 12px 28px; border-radius: 8px; text-decoration: none;">
            Manage Your Bookings
          </a>
        </div>
      </div>

      <div style="background-color: #f8fafc; border-top: 1px solid #f1f5f9; padding: 30px; text-align: center; font-size: 12px; color: #64748b; line-height: 1.5;">
        <p style="margin: 0 0 8px 0; font-weight: 600; color: #475569;">Nova Eye Care Clinic</p>
        <p style="margin: 0;">Abuakwa, Kumasi, Ghana | Phones: +233 544 172 089 / +233 246 613 184</p>
        <p style="margin: 4px 0 0 0;">If you need to reschedule or cancel, please do so at least 24 hours in advance via your portal or call us directly.</p>
        <p style="margin: 12px 0 0 0; font-size: 11px; color: #94a3b8;">&copy; 2026 Nova Eye Care. All rights reserved.</p>
      </div>
    </div>
  `;
}

/**
 * Build HTML email template for appointment status changes
 */
function buildStatusEmailHtml({ appointment, status, statusColors }) {
  return `
    <div style="font-family: 'Inter', system-ui, -apple-system, sans-serif; max-width: 600px; margin: 20px auto; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; background-color: #ffffff; box-shadow: 0 4px 12px rgba(15, 23, 42, 0.05);">
      <div style="background: ${statusColors.gradient}; padding: 36px 30px; text-align: center; color: #ffffff;">
        <h1 style="margin: 0; font-size: 24px; font-weight: 800; letter-spacing: -0.5px;">${statusColors.title}</h1>
        <p style="margin: 6px 0 0 0; font-size: 15px; opacity: 0.9; font-weight: 500;">Nova Eye Care Patient Portal</p>
      </div>
      
      <div style="padding: 40px 30px; color: #334155; line-height: 1.6; font-size: 15px;">
        <p style="margin-top: 0;">Hello <strong style="color: #0f172a;">${appointment.full_name || 'Patient'}</strong>,</p>
        <p>We want to inform you of a status update regarding your appointment:</p>
        
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px; margin: 24px 0;">
          <h3 style="margin: 0 0 16px 0; font-size: 14px; text-transform: uppercase; letter-spacing: 0.5px; color: #64748b; font-weight: 700; border-bottom: 1px solid #e2e8f0; padding-bottom: 8px;">Appointment Details</h3>
          <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
            <tr>
              <td style="padding: 8px 0; color: #64748b; width: 120px;">Service</td>
              <td style="padding: 8px 0; color: #0f172a; font-weight: 600;">${appointment.service}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #64748b;">Date</td>
              <td style="padding: 8px 0; color: #0f172a; font-weight: 600;">${appointment.appointment_date}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #64748b;">Time</td>
              <td style="padding: 8px 0; color: #0f172a; font-weight: 600;">${appointment.appointment_time}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #64748b;">Status</td>
              <td style="padding: 8px 0; font-weight: 700; color: ${status === 'confirmed' ? '#059669' : status === 'cancelled' ? '#dc2626' : '#475569'}; text-transform: uppercase; font-size: 13px;">${status}</td>
            </tr>
          </table>
        </div>

        <div style="text-align: center; margin: 32px 0 12px 0;">
          <a href="${process.env.FRONTEND_URL || 'http://localhost:5173'}/dashboard" style="display: inline-block; background-color: #0f172a; color: #ffffff; font-weight: 700; font-size: 14px; padding: 12px 28px; border-radius: 8px; text-decoration: none;">
            View Dashboard
          </a>
        </div>
      </div>

      <div style="background-color: #f8fafc; border-top: 1px solid #f1f5f9; padding: 30px; text-align: center; font-size: 12px; color: #64748b; line-height: 1.5;">
        <p style="margin: 0 0 8px 0; font-weight: 600; color: #475569;">Nova Eye Care Portal</p>
        <p style="margin: 0;">If you have any questions or need to make further adjustments, please contact our support team or call us directly.</p>
        <p style="margin: 12px 0 0 0; font-size: 11px; color: #94a3b8;">&copy; 2026 Nova Eye Care. All rights reserved.</p>
      </div>
    </div>
  `;
}

/**
 * Register Appointment Domain Event Listeners
 * @param {import('../eventBus')} bus 
 */
function registerAppointmentListeners(bus) {
  // 1. APPOINTMENT_BOOKED
  bus.subscribe(EventTypes.APPOINTMENT_BOOKED, async (payload) => {
    const { appointment, user, requestId, ip } = payload;
    const {
      id, user_id, full_name, phone, email, service,
      appointment_date, appointment_time, appointment_type, doctor_name
    } = appointment;

    const formattedDate = new Date(appointment_date).toLocaleDateString('en-GB', {
      weekday: 'short', day: 'numeric', month: 'short', year: 'numeric'
    });
    const typeLabel = (appointment_type || 'in_person') === 'virtual' ? 'Virtual (Online Consultation)' : 'In-Person (Clinic Visit)';
    const doctorLabel = doctor_name ? ` with ${doctor_name}` : '';
    const message = `NOVA EYE CARE: Hello ${full_name}, your ${typeLabel} appointment${doctorLabel} for ${service} is booked for ${formattedDate} at ${appointment_time}. We look forward to welcoming you! Location: Abuakwa, Kumasi. Tel: 0544172089.`;

    // (A) In-App Notification
    if (user_id) {
      try {
        await db.query(
          'INSERT INTO notifications (user_id, type, title, message) VALUES ($1, $2, $3, $4)',
          [user_id, 'appointment', 'Appointment Booked', message]
        );
      } catch (err) {
        logger.error('[AppointmentListener] In-app notification error:', err);
      }
    }

    // (B) Send SMS
    if (phone) {
      try {
        await sendSMS(phone, message);
      } catch (err) {
        logger.error('[AppointmentListener] SMS dispatch error:', err);
      }
    }

    // (C) Send Email
    if (email) {
      try {
        const html = buildBookingEmailHtml({
          fullName: full_name,
          service,
          formattedDate,
          appointmentTime: appointment_time,
          typeLabel,
          doctorName: doctor_name,
          appointmentType: appointment_type
        });
        await sendEmail({
          to: email,
          subject: 'Appointment Confirmation - Nova Eye Care',
          html
        });
      } catch (err) {
        logger.error('[AppointmentListener] Email dispatch error:', err);
      }
    }

    // (D) Push Notification
    if (user_id) {
      sendPushToUser(user_id, {
        title: 'Appointment Booked',
        body: `Your appointment for ${service} on ${appointment_date} at ${appointment_time} has been received.`,
        url: '/dashboard',
        data: { appointmentId: String(id), type: 'booking' }
      }).catch(err => logger.error('[AppointmentListener] Push error:', err));
    }

    // (E) Admin Notification
    notifyAdmins(
      'New Appointment Booking',
      `${full_name} has booked an appointment for ${service} on ${appointment_date} at ${appointment_time}.`,
      'booking'
    );

    // (F) Audit Logging
    await logAuditEvent({
      userId: user_id || (user ? user.id : null),
      action: 'APPOINTMENT_BOOKED',
      details: {
        appointmentId: id,
        patientName: full_name,
        service,
        date: appointment_date,
        time: appointment_time,
        type: appointment_type || 'in_person',
        phone,
        email
      },
      ip,
      requestId
    });
  });

  // 2. APPOINTMENT_STATUS_UPDATED
  bus.subscribe(EventTypes.APPOINTMENT_STATUS_UPDATED, async (payload) => {
    const { appointment, status, user, requestId, ip } = payload;
    const typeLabel = appointment.appointment_type === 'virtual' ? 'Virtual' : 'In-Person';
    let statusMessage = '';

    if (status === 'confirmed') {
      statusMessage = `Your ${typeLabel} appointment at Nova Eye Care on ${appointment.appointment_date} has been CONFIRMED.`;
    } else if (status === 'cancelled') {
      statusMessage = `Your ${typeLabel} appointment at Nova Eye Care on ${appointment.appointment_date} has been CANCELLED.`;
    } else {
      statusMessage = `Your ${typeLabel} appointment at Nova Eye Care on ${appointment.appointment_date} status has been updated to ${status}.`;
    }

    const statusColors = status === 'confirmed' 
      ? { gradient: 'linear-gradient(135deg, #10b981 0%, #059669 100%)', title: 'Appointment Confirmed!' }
      : status === 'cancelled'
        ? { gradient: 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)', title: 'Appointment Cancelled' }
        : { gradient: 'linear-gradient(135deg, #475569 0%, #334155 100%)', title: 'Appointment Update' };

    // (A) In-App Notification
    if (appointment.user_id) {
      try {
        await db.query(
          'INSERT INTO notifications (user_id, type, title, message) VALUES ($1, $2, $3, $4)',
          [appointment.user_id, 'appointment', statusColors.title, statusMessage]
        );
      } catch (err) {
        logger.error('[AppointmentListener] Status in-app notification error:', err);
      }
    }

    // (B) Send SMS
    if (appointment.phone) {
      try {
        await sendSMS(appointment.phone, statusMessage);
      } catch (err) {
        logger.error('[AppointmentListener] Status SMS error:', err);
      }
    }

    // (C) Send Email
    if (appointment.email) {
      try {
        const html = buildStatusEmailHtml({ appointment, status, statusColors });
        await sendEmail({
          to: appointment.email,
          subject: `Appointment Status Update: ${status.toUpperCase()}`,
          html
        });
      } catch (err) {
        logger.error('[AppointmentListener] Status Email error:', err);
      }
    }

    // (D) Push Notification
    if (appointment.user_id) {
      sendPushToUser(appointment.user_id, {
        title: statusColors.title || 'Appointment Update',
        body: statusMessage,
        url: '/dashboard',
        data: { appointmentId: String(appointment.id), status: String(status) }
      }).catch(err => logger.error('[AppointmentListener] Status push error:', err));
    }

    // (E) Audit Log
    await logAuditEvent({
      userId: user ? user.id : null,
      action: status === 'cancelled' ? 'APPOINTMENT_CANCELLED' : 'APPOINTMENT_STATUS_UPDATED',
      details: {
        appointmentId: appointment.id,
        patientId: appointment.user_id,
        patientName: appointment.full_name,
        newStatus: status
      },
      ip,
      requestId
    });
  });

  // 3. APPOINTMENT_DELETED
  bus.subscribe(EventTypes.APPOINTMENT_DELETED, async (payload) => {
    const { appointmentId, patientName, service, user, requestId, ip } = payload;
    await logAuditEvent({
      userId: user ? user.id : null,
      action: 'APPOINTMENT_DELETED',
      details: {
        appointmentId,
        patientName,
        service
      },
      ip,
      requestId
    });
  });
}

module.exports = { registerAppointmentListeners };
