const db = require('./config/db');

async function run() {
  try {
    const usersRes = await db.query(`
      SELECT u.id, u.created_at, r.role
      FROM users u
      LEFT JOIN user_roles r ON u.id = r.user_id
    `);
    console.log(JSON.stringify(usersRes.rows, null, 2));
  } catch (err) {
    console.error("User listing failed", err.code);
    process.exitCode = 1;
  } finally {
    await db.pool.end();
  }
}

run();
