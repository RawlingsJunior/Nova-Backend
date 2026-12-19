const db = require('../config/db');
const { eventBus, EventTypes } = require('../events');

const getAppointments = async (req, res) => {
  try {
    let query;
    let params = [];

    if (req.user.role === 'admin' || req.user.role === 'super_admin') {
      query = `
        SELECT a.*, p.full_name as profile_name 
        FROM appointments a 
        LEFT JOIN profiles p ON a.user_id = p.id 
        ORDER BY a.appointment_date DESC, a.appointment_time DESC`;
    } else {
      query = `
        SELECT * FROM appointments 
        WHERE user_id = $1
        ORDER BY appointment_date DESC, appointment_time DESC`;
      params = [req.user.id];
    }

    /** @type {any} */
    const result = await db.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
};

const getAppointmentById = async (req, res) => {
  const { id } = req.params;
  try {
    /** @type {any} */
    const result = await db.query('SELECT * FROM appointments WHERE id = $1', [id]);
    if (result.rows.length === 0) return res.status(404).json({ message: 'Appointment not found' });
    
    // Authorization check
    if (req.user.role !== 'admin' && req.user.role !== 'super_admin' && result.rows[0].user_id !== req.user.id) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
};

const createAppointment = async (req, res) => {
  const { fullName, phone, email, service, appointmentDate, appointmentTime, notes, appointmentType, doctorName } = req.body;
  if (!req.user || !req.user.id) {
    return res.status(401).json({ error: 'UNAUTHORIZED', message: 'You must create an account and log in before booking an appointment.' });
  }
  const userId = req.user.id;

  try {
    /** @type {any} */
    const newAppointment = await db.query(
      `INSERT INTO appointments 
      (user_id, full_name, phone, email, service, appointment_date, appointment_time, notes, appointment_type, doctor_name) 
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [userId, fullName, phone, email, service, appointmentDate, appointmentTime, notes, appointmentType || 'in_person', doctorName || null]
    );

    const appointment = newAppointment.rows[0];

    // Emit domain event for decoupled multi-channel notifications (SMS, Email, Push, Admin alert, Audit log)
    eventBus.emitAsync(EventTypes.APPOINTMENT_BOOKED, {
      appointment,
      user: req.user,
      requestId: req.id,
      ip: req.ip
    });

    res.status(201).json(appointment);
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
};

const updateAppointment = async (req, res) => {
  const { id } = req.params;
  const { appointmentDate, appointmentTime, service, notes, fullName, phone, email, status, appointmentType, doctorName } = req.body;

  try {
    // Retrieve pre-update appointment details
    const oldQuery = 'SELECT * FROM appointments WHERE id = $1';
    /** @type {any} */
    const oldResult = await db.query(oldQuery, [id]);
    if (oldResult.rows.length === 0) return res.status(404).json({ message: 'Appointment not found' });
    const oldAppointment = oldResult.rows[0];

    // Security: Check ownership
    if (req.user.role !== 'admin' && req.user.role !== 'super_admin' && oldAppointment.user_id !== req.user.id) {
      return res.status(403).json({ message: 'Not authorized to update this appointment' });
    }
    
    /** @type {any} */
    const result = await db.query(
      `UPDATE appointments 
       SET appointment_date = $1, 
           appointment_time = $2, 
           service = $3, 
           notes = $4, 
           full_name = COALESCE($5, full_name),
           phone = COALESCE($6, phone),
           email = COALESCE($7, email),
           status = COALESCE($8, status),
           appointment_type = COALESCE($9, appointment_type),
           doctor_name = COALESCE($10, doctor_name),
           updated_at = CURRENT_TIMESTAMP 
       WHERE id = $11 RETURNING *`,
      [appointmentDate, appointmentTime, service, notes, fullName, phone, email, status, appointmentType, doctorName, id]
    );

    const updatedAppointment = result.rows[0];

    // Emit domain event if status, date, or time changed
    const statusChanged = oldAppointment.status !== updatedAppointment.status;
    const oldDateStr = oldAppointment.appointment_date ? new Date(oldAppointment.appointment_date).toISOString().split('T')[0] : '';
    const newDateStr = updatedAppointment.appointment_date ? new Date(updatedAppointment.appointment_date).toISOString().split('T')[0] : '';
    const dateChanged = oldDateStr !== newDateStr;
    const oldTimeStr = oldAppointment.appointment_time ? oldAppointment.appointment_time.substring(0, 5) : '';
    const newTimeStr = updatedAppointment.appointment_time ? updatedAppointment.appointment_time.substring(0, 5) : '';
    const timeChanged = oldTimeStr !== newTimeStr;

    if (statusChanged || dateChanged || timeChanged) {
      eventBus.emitAsync(EventTypes.APPOINTMENT_STATUS_UPDATED, {
        appointment: updatedAppointment,
        status: updatedAppointment.status,
        user: req.user,
        requestId: req.id,
        ip: req.ip
      });
    }

    res.json(updatedAppointment);
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
};


const updateAppointmentStatus = async (req, res) => {
  const { id } = req.params;
  const { status } = req.body; // pending, confirmed, cancelled, completed

  try {
    /** @type {any} */
    const result = await db.query(
      'UPDATE appointments SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *',
      [status, id]
    );

    if (result.rows.length === 0) return res.status(404).json({ message: 'Appointment not found' });
    
    /** @type {any} */
    const appointment = result.rows[0];

    eventBus.emitAsync(EventTypes.APPOINTMENT_STATUS_UPDATED, {
      appointment,
      status,
      user: req.user,
      requestId: req.id,
      ip: req.ip
    });

    res.json(appointment);
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
};

const deleteAppointment = async (req, res) => {
  const { id } = req.params;
  try {
    // Security: Check ownership
    const checkQuery = 'SELECT user_id, full_name, service FROM appointments WHERE id = $1';
    /** @type {any} */
    const checkResult = await db.query(checkQuery, [id]);
    
    if (checkResult.rows.length === 0) return res.status(404).json({ message: 'Appointment not found' });
    
    if (req.user.role !== 'admin' && req.user.role !== 'super_admin' && checkResult.rows[0].user_id !== req.user.id) {
      return res.status(403).json({ message: 'Not authorized to delete this appointment' });
    }

    await db.query('DELETE FROM appointments WHERE id = $1', [id]);

    eventBus.emitAsync(EventTypes.APPOINTMENT_DELETED, {
      appointmentId: id,
      patientName: checkResult.rows[0].full_name,
      service: checkResult.rows[0].service,
      user: req.user,
      requestId: req.id,
      ip: req.ip
    });

    res.json({ message: 'Appointment deleted successfully' });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
};

const getAvailableSlots = async (req, res) => {
  const { date } = req.query; // YYYY-MM-DD
  if (!date) return res.status(400).json({ message: 'Date is required' });

  try {
    // Standard working hours: 09:00 to 17:00
    const allSlots = [
      '09:00', '09:30', '10:00', '10:30', '11:00', '11:30', 
      '12:00', '12:30', '13:00', '13:30', '14:00', '14:30', 
      '15:00', '15:30', '16:00', '16:30'
    ];
    
    /** @type {any} */
    const bookedSlotsResult = await db.query(
      "SELECT appointment_time FROM appointments WHERE appointment_date = $1 AND status NOT IN ('cancelled')",
      [date]
    );

    const bookedSlots = bookedSlotsResult.rows.map((/** @type {any} */ row) => {
      // Normalize time to HH:MM
      return row.appointment_time.substring(0, 5);
    });

    const availableSlots = allSlots.filter(slot => !bookedSlots.includes(slot));

    res.json({ date, availableSlots });
  } catch (err) {
    console.error(err);
    res.status(500).send('Server error');
  }
};

module.exports = { 
  getAppointments, 
  getAppointmentById, 
  createAppointment, 
  updateAppointment, 
  updateAppointmentStatus, 
  deleteAppointment,
  getAvailableSlots
};
