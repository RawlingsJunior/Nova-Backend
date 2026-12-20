const db = require('./config/db');

const initializeDatabase = async () => {
  console.log('Initializing database schema extensions...');
  try {
    // Add missing columns to clinic_settings
    await db.query(`
      DO $$ 
      BEGIN 
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='clinic_settings' AND column_name='social_instagram') THEN
          ALTER TABLE clinic_settings ADD COLUMN social_instagram TEXT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='clinic_settings' AND column_name='social_facebook') THEN
          ALTER TABLE clinic_settings ADD COLUMN social_facebook TEXT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='clinic_settings' AND column_name='social_twitter') THEN
          ALTER TABLE clinic_settings ADD COLUMN social_twitter TEXT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='clinic_settings' AND column_name='announcement_title') THEN
          ALTER TABLE clinic_settings ADD COLUMN announcement_title TEXT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='clinic_settings' AND column_name='announcement_body') THEN
          ALTER TABLE clinic_settings ADD COLUMN announcement_body TEXT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='clinic_settings' AND column_name='show_announcement') THEN
          ALTER TABLE clinic_settings ADD COLUMN show_announcement BOOLEAN DEFAULT FALSE;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='clinic_settings' AND column_name='maintenance_mode') THEN
          ALTER TABLE clinic_settings ADD COLUMN maintenance_mode BOOLEAN DEFAULT FALSE;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='clinic_settings' AND column_name='chatbot_enabled') THEN
          ALTER TABLE clinic_settings ADD COLUMN chatbot_enabled BOOLEAN DEFAULT TRUE;
        END IF;
      END $$;
    `);

    // Add missing columns to appointments
    await db.query(`
      DO $$ 
      BEGIN 
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='appointments' AND column_name='status') THEN
          ALTER TABLE appointments ADD COLUMN status TEXT DEFAULT 'pending';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='appointments' AND column_name='appointment_type') THEN
          ALTER TABLE appointments ADD COLUMN appointment_type TEXT DEFAULT 'in_person';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='appointments' AND column_name='doctor_name') THEN
          ALTER TABLE appointments ADD COLUMN doctor_name TEXT;
        END IF;
      END $$;
    `);

    // Ensure profiles table exists
    await db.query(`
      CREATE TABLE IF NOT EXISTS profiles (
        id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        full_name TEXT,
        email TEXT,
        phone TEXT,
        nationality TEXT,
        gender TEXT,
        date_of_birth DATE,
        address TEXT,
        blood_group TEXT,
        region TEXT,
        medical_history TEXT,
        emergency_contact_name TEXT,
        emergency_contact_phone TEXT,
        registration_completed BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Alter table to add region if profiles already exists
    await db.query(`
      ALTER TABLE profiles ADD COLUMN IF NOT EXISTS region TEXT;
    `);

    // Ensure sms_logs table exists
    await db.query(`
      CREATE TABLE IF NOT EXISTS sms_logs (
        id SERIAL PRIMARY KEY,
        phone TEXT NOT NULL,
        message TEXT NOT NULL,
        status TEXT DEFAULT 'sent',
        provider_response JSONB,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Security & lockout fields for brute-force attack prevention
    await db.query(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_login_attempts INT DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMP WITH TIME ZONE;
    `);

    // Audit logs table for tracking security events, role changes, lockouts, and logins
    await db.query(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id SERIAL PRIMARY KEY,
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        action TEXT NOT NULL,
        details JSONB,
        ip TEXT,
        request_id VARCHAR(64),
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
      ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS request_id VARCHAR(64);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_request_id ON audit_logs(request_id);
    `);

    // Ensure notifications table columns user_id and title exist
    await db.query(`
      DO $$ 
      BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'notifications' AND column_name = 'patient_id') THEN
          ALTER TABLE notifications RENAME COLUMN patient_id TO user_id;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'notifications' AND column_name = 'title') THEN
          ALTER TABLE notifications ADD COLUMN title TEXT;
        END IF;
      END $$;
    `);

    // Ensure user_device_tokens table exists for FCM push notifications
    await db.query(`
      CREATE TABLE IF NOT EXISTS user_device_tokens (
        id SERIAL PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token TEXT NOT NULL,
        platform VARCHAR(20) DEFAULT 'web',
        user_agent TEXT,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, token)
      );
      CREATE INDEX IF NOT EXISTS idx_user_device_tokens_user ON user_device_tokens(user_id);
    `);

    // Ensure high-performance indexes exist for 5000+ users scale
    await db.query(`
      CREATE INDEX IF NOT EXISTS idx_appointments_user_id ON appointments(user_id);
      CREATE INDEX IF NOT EXISTS idx_appointments_date_status ON appointments(appointment_date, status);
      CREATE INDEX IF NOT EXISTS idx_appointments_created_at ON appointments(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_profiles_phone ON profiles(phone);
      CREATE INDEX IF NOT EXISTS idx_profiles_reg_completed ON profiles(registration_completed);
      CREATE INDEX IF NOT EXISTS idx_notifications_user_id ON notifications(user_id);
      CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, is_read);
      CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON notifications(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_eye_screenings_patient ON eye_screenings(patient_id, screening_date DESC);
      CREATE INDEX IF NOT EXISTS idx_sms_logs_status_created ON sms_logs(status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_reviews_approved ON reviews(approved, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);
      CREATE INDEX IF NOT EXISTS idx_users_locked ON users(locked_until);
    `);

    console.log('Database initialization completed successfully');
  } catch (err) {
    console.error('Database initialization failed:', err.message);
  }
};

module.exports = initializeDatabase;
