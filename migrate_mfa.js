const db = require('./src/config/db');

/**
 * SEC-02 — opt-in TOTP MFA migration.
 *
 * Adds the two nullable/defaulted columns the MFA flow needs. Safe to run more
 * than once (uses IF NOT EXISTS) and does not touch any existing rows, so every
 * existing staff/admin account stays exactly as it is (MFA off by default).
 *
 *   node migrate_mfa.js
 */
async function migrate() {
  try {
    console.log('Starting migration to add opt-in MFA columns to users...');
    await db.query(`
      ALTER TABLE users
      ADD COLUMN IF NOT EXISTS mfa_secret TEXT,
      ADD COLUMN IF NOT EXISTS mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE
    `);
    console.log('Migration successful: users table now supports opt-in TOTP MFA.');
    process.exit(0);
  } catch (err) {
    console.error('Migration failed:', err);
    process.exit(1);
  }
}

migrate();
