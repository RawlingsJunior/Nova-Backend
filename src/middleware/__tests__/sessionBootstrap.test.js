const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../../config/db');
const jwt = require('jsonwebtoken');
const router = require('../../routes/auth');

async function request(path, cookie = '') {
  const req = { headers: { cookie }, header: () => undefined };
  const res = {
    statusCode: 200,
    set(key, value) { this[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(data) { this.body = data; }
  };
  const route = router.stack.find(layer => layer.route?.path === path).route;
  for (const layer of route.stack) {
    let proceed = false;
    await layer.handle(req, res, () => { proceed = true; });
    if (!proceed) break;
  }
  return res;
}

test('guest bootstrap returns uncached null and /me stays protected', async () => {
  for (const cookie of ['', 'nova_session=invalid']) {
    const res = await request('/session', cookie);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, null);
    assert.match(res['Cache-Control'], /no-store/);
    assert.equal((await request('/me', cookie)).statusCode, 401);
  }
});

test('session matches the current role and rejects stale permissions', async t => {
  t.mock.method(jwt, 'verify', () => ({ id: 'one', role: 'admin' }));
  const rows = [{ id: 'one', role: 'user' }, { id: 'one', role: 'admin' }];
  t.mock.method(db, 'query', async () => ({ rows }));
  const csrf = 'a'.repeat(48);
  const signedIn = await request('/session', 'nova_session=test; nova_csrf=' + csrf);
  assert.equal(signedIn['X-CSRF-Token'], csrf);
  assert.equal(signedIn.body.role, 'admin');
  rows.pop();
  assert.equal((await request('/session', 'nova_session=test')).body, null);
});
