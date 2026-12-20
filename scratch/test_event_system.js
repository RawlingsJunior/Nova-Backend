require('dotenv').config({ quiet: true });
if (!process.env.TEST_DATABASE_URL || process.env.TEST_DATABASE_URL === process.env.DATABASE_URL) {
  throw new Error('Set TEST_DATABASE_URL to a dedicated test database');
}
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const db = require('../src/config/db');
const { eventBus, EventTypes } = require('../src/events');
const { logAuditEvent } = require('../src/lib/auditLogger');
const { sendSMS } = require('../src/services/smsService');
const initializeDatabase = require('../src/initDb');

async function runTests() {
  console.log('--- STARTING BACKEND EVENT SYSTEM VERIFICATION TESTS ---');

  // Test 1: Run Database Schema Migrations
  console.log('\n[Test 1] Running initializeDatabase to verify migrations...');
  await initializeDatabase();
  console.log('✓ Database initialization completed.');

  // Test 2: Check audit_logs columns
  console.log('\n[Test 2] Verifying audit_logs schema has request_id...');
  const auditCols = await db.query(`
    SELECT column_name 
    FROM information_schema.columns 
    WHERE table_name = 'audit_logs' AND column_name = 'request_id'
  `);
  if (auditCols.rows.length === 0) {
    throw new Error('FAILED: request_id column missing from audit_logs table');
  }
  console.log('✓ audit_logs table contains request_id column.');

  // Test 3: Check notifications columns
  console.log('\n[Test 3] Verifying notifications schema has user_id and title...');
  const notifCols = await db.query(`
    SELECT column_name 
    FROM information_schema.columns 
    WHERE table_name = 'notifications' AND column_name IN ('user_id', 'title')
  `);
  const foundCols = notifCols.rows.map(r => r.column_name);
  if (!foundCols.includes('user_id') || !foundCols.includes('title')) {
    throw new Error(`FAILED: notifications missing columns: found ${JSON.stringify(foundCols)}`);
  }
  console.log(`✓ notifications table contains columns: ${foundCols.join(', ')}`);

  // Test 4: Verify logAuditEvent writes request_id and sanitizes PII
  console.log('\n[Test 4] Testing logAuditEvent with requestId and sensitive PII...');
  const testReqId = `test-req-${Date.now()}`;
  try {
    await logAuditEvent({
      action: 'TEST_EVENT_SYSTEM',
      details: {
        password: 'SuperSecretPassword123!',
        token: 'jwt-token-to-mask',
        testNotes: 'Verification check for event refactor'
      },
      ip: '127.0.0.1',
      requestId: testReqId
    });

    const loggedRes = await db.query(`
      SELECT * FROM audit_logs WHERE request_id = $1
    `, [testReqId]);

    if (loggedRes.rows.length === 0) {
      throw new Error('FAILED: Audit event was not inserted with request_id');
    }
    const loggedEvent = loggedRes.rows[0];
    console.log('✓ Audit event inserted successfully with request_id:', loggedEvent.request_id);

    const parsedDetails = loggedEvent.details;
    if (parsedDetails.password !== '[REDACTED]' || parsedDetails.token !== '[REDACTED]') {
      throw new Error(`FAILED: PII redaction failed in audit log details: ${JSON.stringify(parsedDetails)}`);
    }
    console.log('✓ Sensitive fields (password, token) successfully redacted to [REDACTED].');

    // Test 5: Verify SMS Service Safety (no hardcoded key fallback)
    console.log('\n[Test 5] Verifying smsService env fallback behavior...');
    const originalKey = process.env.SMSONLINEGH_API_KEY;
    try {
      delete process.env.SMSONLINEGH_API_KEY;
      const smsRes = await sendSMS('0244123456', 'Test fallback message');
      if (smsRes.success !== false) {
        throw new Error('FAILED: sendSMS should have failed gracefully without an API key');
      }
      console.log('✓ smsService properly rejected dispatch without exposing or falling back to a hardcoded key.');
    } finally {
      if (originalKey) process.env.SMSONLINEGH_API_KEY = originalKey;
    }

    // Test 6: Verify EventBus Async Event Emission & Listener Execution
    console.log('\n[Test 6] Verifying EventBus emitAsync decoupling...');
    let customListenerReceived = false;
    eventBus.subscribe('test.custom_event', async (payload) => {
      customListenerReceived = true;
      console.log('  -> Received custom event in listener asynchronously! Payload testKey:', payload.testKey);
    });

    eventBus.emitAsync('test.custom_event', { testKey: 'HelloEventBus', timestamp: Date.now() });

    // Give setImmediate a moment to execute
    await new Promise(r => setTimeout(r, 200));

    if (!customListenerReceived) {
      throw new Error('FAILED: Event listener was not triggered by emitAsync');
    }
    console.log('✓ EventBus correctly dispatched event to listener asynchronously.');
  } finally {
    await db.query(`DELETE FROM audit_logs WHERE request_id = $1`, [testReqId]);
  }

  console.log('\n======================================================');
  console.log('🎉 ALL BACKEND EVENT SYSTEM TESTS PASSED SUCCESSFULLY!');
  console.log('======================================================');
  process.exit(0);
}

runTests().catch((err) => {
  console.error('\n❌ Test execution encountered an error:', err);
  process.exit(1);
});
