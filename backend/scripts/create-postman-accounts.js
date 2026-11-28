#!/usr/bin/env node
/**
 * Create the four accounts the Postman collection needs.
 *
 *   node scripts/create-postman-accounts.js
 *
 * Safe to run more than once: an account that already exists has its password
 * reset to the same value rather than being duplicated, so a re-run repairs the
 * environment instead of adding clutter.
 *
 * The password is printed at the end. Change it in the application afterwards if
 * these accounts will outlive the demonstration.
 */
'use strict';

const bcrypt = require('bcryptjs');

const PASSWORD = process.env.POSTMAN_PASSWORD || 'PostmanDemo2026!';

const ACCOUNTS = [
  { name: 'Postman Student', email: 'postman.student@scds.saiuniversity.edu.in', role: 'student' },
  { name: 'Postman Other',   email: 'postman.other@scds.saiuniversity.edu.in',   role: 'student' },
  { name: 'Postman Admin',   email: 'postman.admin@scds.saiuniversity.edu.in',   role: 'admin' },
  { name: 'Postman Trial',   email: 'postman.trial@scds.saiuniversity.edu.in',   role: 'student' },
];

(async () => {
  const { connectDB, one, closeDB } = require('../src/config/pg');
  await connectDB();

  const hash = await bcrypt.hash(PASSWORD, 10);

  for (const a of ACCOUNTS) {
    // The unique index is on lower(email), so look the account up by that rather
    // than relying on ON CONFLICT, which cannot match an expression index here.
    const existing = await one(
      'select id from users where lower(email) = lower($1)', [a.email]
    );

    let row;
    if (existing) {
      row = await one(
        `update users
            set name = $2, password = $3, role = $4,
                email_verified = true, pending_approval = false
          where id = $1
          returning id, email, role`,
        [existing.id, a.name, hash, a.role]
      );
      console.log(`${row.role.padEnd(8)} ${row.email}  (password reset)`);
    } else {
      row = await one(
        `insert into users (name, email, password, role, email_verified, pending_approval)
         values ($1, $2, $3, $4, true, false)
         returning id, email, role`,
        [a.name, a.email, hash, a.role]
      );
      console.log(`${row.role.padEnd(8)} ${row.email}  (created)`);
    }
  }

  console.log('\nAll four accounts are verified and ready. Password: ' + PASSWORD);
  console.log('\nPut these in the Postman environment:');
  console.log('  studentEmail    postman.student@scds.saiuniversity.edu.in');
  console.log('  studentPassword ' + PASSWORD);
  console.log('  otherEmail      postman.other@scds.saiuniversity.edu.in');
  console.log('  otherPassword   ' + PASSWORD);
  console.log('  adminEmail      postman.admin@scds.saiuniversity.edu.in');
  console.log('  adminPassword   ' + PASSWORD);
  console.log('  regEmail        postman.trial@scds.saiuniversity.edu.in');

  await closeDB();
})().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});
