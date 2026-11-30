/**
 * Coverage for the routes added on 30 November: refresh tokens, account
 * deletion, password change, item suggestions and the 405 method guard.
 *
 * Every case runs against a real PostgreSQL database, so the token rotation and
 * revocation behaviour is the production code path, not a stub.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration_secret_only_for_tests';

const request = require('supertest');
const URL = process.env.TEST_DATABASE_URL;

if (!URL) {
  console.log('  skip  features-today (no TEST_DATABASE_URL)');
  process.exit(0);
}

process.env.DATABASE_URL = URL;
process.env.PG_NO_SSL = 'true';

const { connectDB, many, one } = require('../src/config/pg');
const app = require('../src/app.v2');

let pass = 0, fail = 0;
const results = [];
const ck = (n, c, d = '') => {
  if (c) { pass++; results.push('  PASS  ' + n); }
  else { fail++; results.push('  FAIL  ' + n + (d ? ' — ' + d : '')); }
};

const stamp = () => Date.now() + Math.floor(Math.random() * 1000);

async function makeUser(tag) {
  const email = tag + stamp() + '@scds.saiuniversity.edu.in';
  await request(app).post('/api/auth/register')
    .send({ name: 'Test ' + tag, email, password: 'Passw0rd!23' });
  await many('update users set email_verified = true where lower(email) = lower($1)', [email]);
  const login = await request(app).post('/api/auth/login').send({ email, password: 'Passw0rd!23' });
  const row = await one('select id from users where lower(email) = lower($1)', [email]);
  return { email, id: row.id, token: login.body.token, refresh: login.body.refreshToken };
}

(async () => {
  await connectDB();

  /* ---------------------------------------------------------- refresh tokens */
  const a = await makeUser('refresh');
  ck('login returns an access token and a refresh token', Boolean(a.token && a.refresh));

  let r = await request(app).post('/api/auth/refresh').send({ refreshToken: a.refresh });
  ck('a valid refresh token returns new tokens', r.status === 200 && Boolean(r.body.token && r.body.refreshToken), 'status ' + r.status);
  ck('the refresh token is rotated', r.body.refreshToken !== a.refresh);

  r = await request(app).post('/api/auth/refresh').send({ refreshToken: a.refresh });
  ck('a spent refresh token is refused', r.status === 401, 'status ' + r.status);

  r = await request(app).post('/api/auth/refresh').send({ refreshToken: 'not-a-real-token' });
  ck('an unknown refresh token is refused', r.status === 401, 'status ' + r.status);

  r = await request(app).post('/api/auth/refresh').send({});
  ck('a missing refresh token is a 400', r.status === 400, 'status ' + r.status);

  const b = await makeUser('logout');
  await request(app).post('/api/auth/logout').set('Authorization', 'Bearer ' + b.token);
  r = await request(app).post('/api/auth/refresh').send({ refreshToken: b.refresh });
  ck('refresh after logout is refused', r.status === 401, 'status ' + r.status);

  const c = await makeUser('pwchange');
  await request(app).patch('/api/auth/password').set('Authorization', 'Bearer ' + c.token)
    .send({ currentPassword: 'Passw0rd!23', newPassword: 'NewPassw0rd!', confirmPassword: 'NewPassw0rd!' });
  r = await request(app).post('/api/auth/refresh').send({ refreshToken: c.refresh });
  ck('refresh after a password change is refused', r.status === 401, 'status ' + r.status);

  const stored = await one('select token_hash from refresh_tokens where user_id = $1 limit 1', [a.id]);
  ck('only a hash is stored, never the token itself',
     Boolean(stored) && stored.token_hash.length === 64 && stored.token_hash !== a.refresh);

  /* ------------------------------------------------------- account deletion */
  const d = await makeUser('delete');
  r = await request(app).delete('/api/auth/me').send({ password: 'Passw0rd!23' });
  ck('deleting without a token is a 401', r.status === 401, 'status ' + r.status);

  r = await request(app).delete('/api/auth/me').set('Authorization', 'Bearer ' + d.token).send({ password: 'wrong' });
  ck('deleting with the wrong password is a 403', r.status === 403, 'status ' + r.status);

  r = await request(app).delete('/api/auth/me').set('Authorization', 'Bearer ' + d.token).send({ password: 'Passw0rd!23' });
  ck('deleting with the correct password succeeds', r.status === 200, 'status ' + r.status);

  const after = await one('select name, email, suspended from users where id = $1', [d.id]);
  ck('the account is anonymised', after.name === 'Deleted User' && after.email.includes('deleted.invalid'));
  ck('the account is suspended', after.suspended === true);

  r = await request(app).get('/api/auth/me').set('Authorization', 'Bearer ' + d.token);
  ck('the old token stops working after deletion', r.status === 401 || r.status === 403, 'status ' + r.status);

  r = await request(app).post('/api/auth/login').send({ email: d.email, password: 'Passw0rd!23' });
  ck('login with the deleted account is refused', r.status === 401 || r.status === 403, 'status ' + r.status);

  r = await request(app).post('/api/auth/refresh').send({ refreshToken: d.refresh });
  ck('refresh after deletion is refused', r.status === 401, 'status ' + r.status);

  /* -------------------------------------------------------- password change */
  const e = await makeUser('passwd');
  r = await request(app).patch('/api/auth/password').send({ currentPassword: 'Passw0rd!23', newPassword: 'NewPassw0rd!', confirmPassword: 'NewPassw0rd!' });
  ck('changing a password without a token is a 401', r.status === 401, 'status ' + r.status);

  r = await request(app).patch('/api/auth/password').set('Authorization', 'Bearer ' + e.token)
    .send({ currentPassword: 'wrong', newPassword: 'NewPassw0rd!', confirmPassword: 'NewPassw0rd!' });
  ck('a wrong current password is a 403', r.status === 403, 'status ' + r.status);

  r = await request(app).patch('/api/auth/password').set('Authorization', 'Bearer ' + e.token)
    .send({ currentPassword: 'Passw0rd!23', newPassword: 'NewPassw0rd!', confirmPassword: 'Different!' });
  ck('mismatched new passwords are a 400', r.status === 400, 'status ' + r.status);

  r = await request(app).patch('/api/auth/password').set('Authorization', 'Bearer ' + e.token)
    .send({ currentPassword: 'Passw0rd!23', newPassword: 'Passw0rd!23', confirmPassword: 'Passw0rd!23' });
  ck('reusing the current password is a 400', r.status === 400, 'status ' + r.status);

  r = await request(app).patch('/api/auth/password').set('Authorization', 'Bearer ' + e.token)
    .send({ currentPassword: 'Passw0rd!23', newPassword: 'short', confirmPassword: 'short' });
  ck('a too-short new password is a 400', r.status === 400, 'status ' + r.status);

  r = await request(app).patch('/api/auth/password').set('Authorization', 'Bearer ' + e.token)
    .send({ currentPassword: 'Passw0rd!23', newPassword: 'NewPassw0rd!', confirmPassword: 'NewPassw0rd!' });
  ck('a valid change succeeds', r.status === 200, 'status ' + r.status);

  r = await request(app).get('/api/auth/me').set('Authorization', 'Bearer ' + e.token);
  ck('the old token stops working after a password change', r.status === 401 || r.status === 403, 'status ' + r.status);

  r = await request(app).post('/api/auth/login').send({ email: e.email, password: 'NewPassw0rd!' });
  ck('the new password works', r.status === 200, 'status ' + r.status);

  r = await request(app).post('/api/auth/login').send({ email: e.email, password: 'Passw0rd!23' });
  ck('the old password is refused', r.status === 401, 'status ' + r.status);

  /* ------------------------------------------------------------- suggestions */
  const f = await makeUser('suggest');
  for (const title of ['Zebra Bottle', 'Zebra Notebook', 'Zebra Hoodie']) {
    await many("insert into items (title,description,category,location,date,type,status,reported_by,image_url) values ($1,'d','Bottles','AB1','2026-11-01','found','open',$2,'')", [title, f.id]);
  }

  r = await request(app).get('/api/items/suggestions');
  ck('suggestions without a query is a 400', r.status === 400, 'status ' + r.status);

  r = await request(app).get('/api/items/suggestions?q=z');
  ck('a one-character query is a 400', r.status === 400, 'status ' + r.status);

  r = await request(app).get('/api/items/suggestions?q=zeb');
  ck('a two-character query returns an array', r.status === 200 && Array.isArray(r.body.suggestions), 'status ' + r.status);
  ck('suggestions are capped at five', (r.body.suggestions || []).length <= 5);
  ck('suggestions are plain strings', (r.body.suggestions || []).every((s) => typeof s === 'string'));
  ck('the suggestions endpoint needs no token', r.status === 200);

  r = await request(app).get('/api/items/suggestions?q=zzzzzznomatch');
  ck('a query with no matches returns an empty array', r.status === 200 && r.body.suggestions.length === 0);

  /* ------------------------------------------------------------------ 405 */
  r = await request(app).get('/api/auth/login');
  ck('GET on a POST-only route is a 405', r.status === 405, 'status ' + r.status);
  ck('the 405 carries an Allow header', String(r.headers.allow || '').includes('POST'));

  r = await request(app).delete('/api/auth/register');
  ck('DELETE on the register route is a 405', r.status === 405, 'status ' + r.status);

  r = await request(app).put('/api/auth/me');
  ck('PUT on the profile route is a 405', r.status === 405, 'status ' + r.status);

  /* --------------------------------------------------------- styled 404 page */
  r = await request(app).get('/nonsense').set('Accept', 'text/html');
  ck('a browser request for a missing page gets HTML', r.status === 404 && r.type === 'text/html', 'status ' + r.status);
  ck('the 404 page carries the app copy', String(r.text).includes('Nothing here'));

  r = await request(app).get('/nonsense').set('Accept', 'application/json');
  ck('a JSON request for a missing page gets JSON', r.status === 404 && r.type === 'application/json');

  r = await request(app).get('/api/nonexistent');
  ck('a missing API path always gets JSON', r.status === 404 && r.type === 'application/json');

  /* ----------------------------------------------------------------- report */
  console.log(results.join('\n'));
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.log('  FAIL  suite crashed — ' + e.message);
  process.exit(1);
});
