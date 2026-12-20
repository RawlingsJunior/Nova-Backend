const { nonAdminAccount, accountScope } = require('../lib/accountAccess');
const db = require('../config/db');
const { logAuditEvent } = require('../lib/auditLogger');

// GET own profile
const getMyProfile = async (req, res) => {
  try {
    const result = await db.query(
      `SELECT u.id, u.email, ur.role, p.full_name as "fullName", p.phone, p.nationality, p.gender, 
              p.date_of_birth as "dateOfBirth", p.address, p.blood_group as "bloodGroup", p.region, 
              p.medical_history as "medicalHistory", p.emergency_contact_name as "emergencyContactName", 
              p.emergency_contact_phone as "emergencyContactPhone", p.registration_completed as "registrationCompleted"
       FROM users u
       LEFT JOIN user_roles ur ON u.id = ur.user_id
       LEFT JOIN profiles p ON u.id = p.id
       WHERE u.id = $1`,
      [req.user.id]
    );

    if (result.rows.length === 0) return res.status(404).json({ message: 'User not found' });

    res.json(result.rows[0]);
  } catch (err) {
    console.error('getMyProfile error:', err);
    res.status(500).json({ message: 'Server error', error: err.message });
  }
};

// PUT update own profile
const updateMyProfile = async (req, res) => {
  const full_name = req.body.full_name || req.body.fullName;
  const phone = req.body.phone;
  const nationality = req.body.nationality;
  const gender = req.body.gender;
  const date_of_birth = req.body.date_of_birth || req.body.dateOfBirth;
  const address = req.body.address;
  const blood_group = req.body.blood_group || req.body.bloodGroup;
  const region = req.body.region;
  const emergency_contact_name = req.body.emergency_contact_name || req.body.emergencyContactName;
  const emergency_contact_phone = req.body.emergency_contact_phone || req.body.emergencyContactPhone;
  const registration_completed = req.body.registration_completed !== undefined ? req.body.registration_completed : req.body.registrationCompleted;
  const medical_history = req.body.medical_history || req.body.medicalHistory;
  try {
    const result = await db.query(
      `UPDATE profiles SET 
        full_name = COALESCE($1, full_name),
        phone = COALESCE($2, phone),
        nationality = COALESCE($3, nationality),
        gender = COALESCE($4, gender),
        date_of_birth = COALESCE($5, date_of_birth),
        address = COALESCE($6, address),
        blood_group = COALESCE($7, blood_group),
        region = COALESCE($8, region),
        emergency_contact_name = COALESCE($9, emergency_contact_name),
        emergency_contact_phone = COALESCE($10, emergency_contact_phone),
        registration_completed = COALESCE($11, registration_completed),
        medical_history = COALESCE($12, medical_history),
        updated_at = CURRENT_TIMESTAMP
       WHERE id = $13
       RETURNING *`,
      [full_name, phone, nationality, gender, date_of_birth, address, blood_group, region,
       emergency_contact_name, emergency_contact_phone, registration_completed, medical_history, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Profile not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('updateMyProfile error:', err);
    res.status(500).json({ message: 'Server error' });
  }
};

// Admin: GET all profiles (supports ?role=patient or ?role=admin)
const getAllProfiles = async (req, res) => {
  try {
    const { role } = req.query;
    let query = `
      SELECT p.*, ur.role, u.email as user_email
      FROM profiles p
      LEFT JOIN user_roles ur ON p.id = ur.user_id
      LEFT JOIN users u ON p.id = u.id
    `;
    const params = [];
    const staffRequested = role === 'admin' || role === 'super_admin';
    if (staffRequested && req.user.role !== 'super_admin') {
      return res.status(403).json({ message: 'Only super administrators can list administrators.' });
    }
    if (req.user.role !== 'super_admin' || role === 'patient') {
      query += ' WHERE ' + nonAdminAccount('p.id');
    } else if (staffRequested) {
      query += " WHERE ur.role IN ('admin', 'super_admin') ";
    }
    query += ` ORDER BY p.created_at DESC`;

    /** @type {any} */
    const result = await db.query(query, params);
    res.json(result.rows);
  } catch (err) {
    console.error('getAllProfiles error:', err);
    res.status(500).json({ message: 'Server error' });
  }
};

// Admin: GET specific profile
const getProfileById = async (req, res) => {
  try {
    const result = await db.query(
      `SELECT p.*, ur.role
       FROM profiles p
       LEFT JOIN user_roles ur ON p.id = ur.user_id
       WHERE p.id = $1 AND ${accountScope(req.user, 'p.id')}`,
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Profile not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('getProfileById error:', err);
    res.status(500).json({ message: 'Server error' });
  }
};

// Admin: PUT update specific profile
const updateProfileByAdmin = async (req, res) => {
  const full_name = req.body.full_name || req.body.fullName;
  const phone = req.body.phone;
  const nationality = req.body.nationality;
  const gender = req.body.gender;
  const date_of_birth = req.body.date_of_birth || req.body.dateOfBirth;
  const address = req.body.address;
  const blood_group = req.body.blood_group || req.body.bloodGroup;
  const region = req.body.region;
  const emergency_contact_name = req.body.emergency_contact_name || req.body.emergencyContactName;
  const emergency_contact_phone = req.body.emergency_contact_phone || req.body.emergencyContactPhone;
  const registration_completed = req.body.registration_completed !== undefined ? req.body.registration_completed : req.body.registrationCompleted;
  const medical_history = req.body.medical_history || req.body.medicalHistory;
  const role = req.body.role;
  if (req.user.role !== 'super_admin' && role != null && role !== 'user' && role !== 'patient') {
    return res.status(403).json({ message: 'Only super administrators can assign roles.' });
  }

  try {
    const result = await db.query(
      `UPDATE profiles SET 
        full_name = COALESCE($1, full_name),
        phone = COALESCE($2, phone),
        nationality = COALESCE($3, nationality),
        gender = COALESCE($4, gender),
        date_of_birth = COALESCE($5, date_of_birth),
        address = COALESCE($6, address),
        blood_group = COALESCE($7, blood_group),
        region = COALESCE($8, region),
        emergency_contact_name = COALESCE($9, emergency_contact_name),
        emergency_contact_phone = COALESCE($10, emergency_contact_phone),
        registration_completed = COALESCE($11, registration_completed),
        medical_history = COALESCE($12, medical_history),
        updated_at = CURRENT_TIMESTAMP
       WHERE id = $13 AND ${accountScope(req.user, 'profiles.id')}
       RETURNING *`,
      [full_name, phone, nationality, gender, date_of_birth, address, blood_group, region,
       emergency_contact_name, emergency_contact_phone, registration_completed, medical_history, req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Profile not found' });
    }

    if (role && req.user.role === 'super_admin') {
      /** @type {any} */
      const targetRoleRes = await db.query('SELECT role FROM user_roles WHERE user_id = $1', [req.params.id]);
      const currentTargetRole = targetRoleRes.rows[0]?.role;

      // Replace roles in one statement so a staff account is never temporarily unprotected.
      await db.query(
        `WITH removed AS (
           DELETE FROM user_roles WHERE user_id = $1 AND role <> $2
         )
         INSERT INTO user_roles (user_id, role) VALUES ($1, $2)
         ON CONFLICT (user_id, role) DO NOTHING`,
        [req.params.id, role]
      );

      logAuditEvent({
        userId: req.user.id,
        action: 'ROLE_CHANGED',
        details: { targetUserId: req.params.id, previousRole: currentTargetRole, newRole: role },
        req
      });
    }

    logAuditEvent({
      userId: req.user.id,
      action: 'ADMIN_PROFILE_UPDATED',
      details: { targetUserId: req.params.id },
      req
    });

    res.json(result.rows[0]);
  } catch (err) {
    console.error('updateProfileByAdmin error:', err);
    res.status(500).json({ message: 'Server error' });
  }
};

// Admin: DELETE user and profile
const deleteProfileAndUser = async (req, res) => {
  const { id } = req.params;
  try {
    if (id === req.user.id) {
      return res.status(400).json({ message: 'You cannot delete your own admin account.' });
    }

    // Role protection
    /** @type {any} */
    const targetRoleRes = await db.query('SELECT role FROM user_roles WHERE user_id = $1', [id]);
    const targetRole = targetRoleRes.rows[0]?.role;

    if (targetRole === 'super_admin') {
      return res.status(403).json({ message: 'Security restriction: Super Admin accounts cannot be deleted.' });
    }
    if (targetRole === 'admin' && req.user.role !== 'super_admin') {
      return res.status(403).json({ message: 'Access denied: Only Super Admin can delete administrator accounts.' });
    }

    await db.query('UPDATE cms_content SET updated_by = NULL WHERE updated_by = $1', [id]);
    await db.query('UPDATE eye_screenings SET screened_by = NULL WHERE screened_by = $1', [id]);

    /** @type {any} */
    const result = await db.query('DELETE FROM users WHERE id = $1 RETURNING id, email', [id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'User not found' });
    }

    logAuditEvent({
      userId: req.user.id,
      action: 'USER_DELETED',
      details: { targetUserId: id, email: result.rows[0].email, role: targetRole },
      req
    });

    res.json({ message: 'User and all related records deleted successfully' });
  } catch (err) {
    console.error('deleteProfileAndUser error:', err);
    res.status(500).json({ message: 'Server error', error: err.message });
  }
};

module.exports = { getMyProfile, getAllProfiles, getProfileById, updateMyProfile, updateProfileByAdmin, deleteProfileAndUser };
