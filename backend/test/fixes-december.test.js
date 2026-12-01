/**
 * Coverage for the three fixes made on 1 December: editing a listing that has a
 * subcategory, deleting your own claim message from the thread, and changing your
 * display name.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'integration_secret_only_for_tests';

const request = require('supertest');
const URL = process.env.TEST_DATABASE_URL;

if (!URL) {
  console.log('  skip  fixes-december (no TEST_DATABASE_URL)');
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
  await request(app).post('/api/auth/register').send({ name: 'Test ' + tag, email, password: 'Passw0rd!23' });
  await many('update users set email_verified = true where lower(email) = lower($1)', [email]);
  const login = await request(app).post('/api/auth/login').send({ email, password: 'Passw0rd!23' });
  const row = await one('select id from users where lower(email) = lower($1)', [email]);
  return { email, id: row.id, token: login.body.token };
}

(async () => {
  await connectDB();

  /* ------------------------------------------ 1. editing with a subcategory */
  const a = await makeUser('subedit');
  const meta = await request(app).get('/api/items/meta');
  const cats = meta.body.categories || [];
  const subs = meta.body.subcategories || {};
  const cat = cats.find((c) => (subs[c] || []).length);
  const sub = cat ? subs[cat][0] : null;

  if (cat && sub) {
    let r = await request(app).post('/api/items').set('Authorization', 'Bearer ' + a.token)
      .send({ type: 'found', title: 'With subcategory', description: 'd', category: cat, subcategory: sub, location: 'AB1', date: '2026-11-01' });
    ck('an item can be created with a subcategory', r.status === 201, 'status ' + r.status);
    const id = r.body.item ? r.body.item.id : r.body.id;

    r = await request(app).put('/api/items/' + id).set('Authorization', 'Bearer ' + a.token)
      .send({ type: 'found', title: 'Renamed', description: 'd', category: cat, subcategory: sub, location: 'AB1', date: '2026-11-01' });
    ck('editing the title while keeping the subcategory succeeds', r.status === 200, 'status ' + r.status);

    const row = await one('select title, subcategory from items where id = $1', [id]);
    ck('the new title is stored', row.title === 'Renamed');
    ck('the subcategory is preserved', row.subcategory === sub);
  } else {
    ck('a category with subcategories exists in the meta response', false);
  }

  /* -------------------------------------------- 2. deleting a claim message */
  const owner = await makeUser('claimowner');
  const claimant = await makeUser('claimuser');

  let r = await request(app).post('/api/items').set('Authorization', 'Bearer ' + owner.token)
    .send({ type: 'found', title: 'Wallet', description: 'brown', category: 'Bags', location: 'AB1', date: '2026-11-01' });
  const itemId = r.body.item ? r.body.item.id : r.body.id;

  r = await request(app).post('/api/claims').set('Authorization', 'Bearer ' + claimant.token)
    .send({ item: itemId, message: 'It has my initials inside.' });
  ck('a claim can be submitted', r.status === 201, 'status ' + r.status);
  const claimId = r.body.claim ? r.body.claim.id : r.body.id;

  r = await request(app).get('/api/items/' + itemId + '/messages').set('Authorization', 'Bearer ' + claimant.token);
  ck('the claim appears in the thread under its own id',
     (r.body.messages || []).some((m) => m.id === claimId));

  r = await request(app).delete('/api/items/' + itemId + '/messages/' + claimId)
    .set('Authorization', 'Bearer ' + claimant.token);
  ck('the claimant can delete their own claim message', r.status === 204, 'status ' + r.status);

  const cleared = await one('select message, status from claims where id = $1', [claimId]);
  ck('the claim text is cleared', cleared.message === '');
  ck('the claim itself survives so the handover record is intact', cleared.status === 'pending');

  const stranger = await makeUser('claimstranger');
  r = await request(app).delete('/api/items/' + itemId + '/messages/' + claimId)
    .set('Authorization', 'Bearer ' + stranger.token);
  ck('a stranger cannot delete another user\'s claim message', r.status === 404, 'status ' + r.status);

  await many("update claims set status='approved', message='proof' where id = $1", [claimId]);
  r = await request(app).delete('/api/items/' + itemId + '/messages/' + claimId)
    .set('Authorization', 'Bearer ' + claimant.token);
  ck('an approved claim keeps its text', r.status === 404, 'status ' + r.status);

  /* --------------------------------------------- 3. changing the display name */
  const n = await makeUser('name');
  const P = (body) => request(app).patch('/api/auth/me').set('Authorization', 'Bearer ' + n.token).send(body);

  r = await P({ name: 'New Name' });
  ck('a valid name is accepted', r.status === 200, 'status ' + r.status);
  const named = await one('select name from users where id = $1', [n.id]);
  ck('the new name is stored', named.name === 'New Name');
  ck('the response carries the updated user', r.body.user && r.body.user.name === 'New Name');
  ck('the response leaks no password hash', r.body.user && r.body.user.password === undefined);

  r = await P({ name: '' });
  ck('an empty name is rejected', r.status === 400, 'status ' + r.status);
  r = await P({ name: 'A' });
  ck('a one-character name is rejected', r.status === 400, 'status ' + r.status);
  r = await P({ name: 'x'.repeat(51) });
  ck('a 51-character name is rejected', r.status === 400, 'status ' + r.status);
  r = await P({ name: 'x'.repeat(50) });
  ck('a 50-character name is accepted', r.status === 200, 'status ' + r.status);
  r = await P({ name: '<b>bold</b>' });
  ck('a name containing HTML is rejected', r.status === 400, 'status ' + r.status);
  r = await request(app).patch('/api/auth/me').send({ name: 'No Token' });
  ck('changing a name without a token is a 401', r.status === 401, 'status ' + r.status);

  console.log(results.join('\n'));
  console.log('\n  ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.log('  FAIL  suite crashed — ' + e.message);
  process.exit(1);
});
