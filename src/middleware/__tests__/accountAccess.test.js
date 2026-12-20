const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const db = require('../../config/db');
const profiles = require('../../controllers/profileController');
const users = require('../../controllers/userController');
const auth = require('../../controllers/authController');
const { authMiddleware, superAdminMiddleware } = require('../auth');

const request = () => ({ user: { id: 'actor', role: 'admin' }, body: {}, params: { id: 'target' }, query: {} });
const response = () => ({
  statusCode: 200,
  status(code) { this.statusCode = code; return this; },
  json(value) { this.body = value; }
});

for (const list of [profiles.getAllProfiles, users.getAllUsers]) {
  test(list.name + ' restricts staff listings to super admins', async t => {
    const query = t.mock.method(db, 'query', async () => ({ rows: [] }));
    const req = request();
    req.query.role = 'admin';
    const denied = response();
    await list(req, denied);
    assert.equal(denied.statusCode, 403);
    assert.equal(query.mock.callCount(), 0);
    req.query = {};
    await list(req, response());
    assert.match(query.mock.calls[0].arguments[0], /NOT EXISTS[\s\S]*privileged.user_id = p.id/);
    req.user.role = 'super_admin';
    req.query.role = 'admin';
    await list(req, response());
    assert.match(query.mock.calls[1].arguments[0], /role IN \('admin', 'super_admin'\)/);
  });
}

test('regular admins cannot create or promote staff before any write', async t => {
  const query = t.mock.method(db, 'query', async () => ({ rows: [] }));
  const connect = t.mock.method(db.pool, 'connect', async () => ({}));
  for (const action of [profiles.updateProfileByAdmin, auth.adminCreateUser]) {
    const req = request();
    req.body.role = 'super_admin';
    const res = response();
    await action(req, res);
    assert.equal(res.statusCode, 403);
  }
  assert.equal(query.mock.callCount() + connect.mock.callCount(), 0);
});

test('individual account reads and edits exclude staff even without a role field', async t => {
  const query = t.mock.method(db, 'query', async () => ({ rows: [] }));
  for (const action of [profiles.getProfileById, profiles.updateProfileByAdmin]) {
    const res = response();
    await action(request(), res);
    assert.equal(res.statusCode, 404);
    assert.match(query.mock.calls.at(-1).arguments[0], /NOT EXISTS[\s\S]*'admin', 'super_admin'/);
  }
});

test('patient edits do not rewrite roles', async t => {
  const query = t.mock.method(db, 'query', async () => ({ rows: [{ id: 'target' }] }));
  const req = request();
  req.body = { fullName: 'Patient', role: 'user' };
  const res = response();
  await profiles.updateProfileByAdmin(req, res);
  assert.equal(res.statusCode, 200);
  const sql = query.mock.calls.map(call => call.arguments[0]).join('\n');
  assert.match(sql, /UPDATE profiles/);
  assert.doesNotMatch(sql, /(INSERT INTO|DELETE FROM|UPDATE) user_roles/i);
});

test('password resets check every role on the target', async t => {
  t.mock.method(db, 'query', async () => ({ rows: [{ role: 'user' }, { role: 'admin' }] }));
  const res = response();
  await auth.adminResetPassword(request(), res);
  assert.equal(res.statusCode, 403);
});

test('monitoring and invitation routes require super admin', () => {
  for (const router of [require('../../routes/auth'), require('../../routes/system')]) {
    for (const { route } of router.stack) {
      if (/^\/(pending-admins|metrics|audit-logs|locked-users|unlock-user)/.test(route.path)) {
        assert.ok(route.stack.some(layer => layer.handle === superAdminMiddleware), route.path);
      }
    }
  }
});

test('old staff sessions lose access after demotion', async t => {
  t.mock.method(jwt, 'verify', () => ({ id: 'actor', role: 'super_admin' }));
  t.mock.method(db, 'query', async () => ({ rows: [] }));
  const res = response();
  await authMiddleware({ header: () => 'Bearer test' }, res, () => assert.fail());
  assert.equal(res.statusCode, 401);
});
