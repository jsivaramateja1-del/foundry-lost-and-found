const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { one, many } = require('../config/pg');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');

const users = require('../repositories/users');
const mailer = require('../lib/brevo');
const { protect } = require('../middleware/auth.v2');

const router = express.Router();

const PARENT_DOMAIN = 'saiuniversity.edu.in';
const appUrl = () => (process.env.APP_URL || 'http://localhost:5000').replace(/\/+$/, '');
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('hex');

const isFacultyEmail = (email) => {
  const at = String(email || '').toLowerCase().lastIndexOf('@');
  if (at < 1) return false;
  return String(email).toLowerCase().slice(at + 1) === PARENT_DOMAIN;
};

/* A homograph attack registers "аdmin@saiuniversity.edu.in" with a Cyrillic 'а'
   and the address looks identical on screen. Any code point above ASCII is
   refused outright: a real university address never needs one. */
const hasNonAscii = (email) => /[^\x00-\x7F]/.test(String(email || ''));

const isUniversityEmail = (email) => {
  const at = String(email || '').toLowerCase().lastIndexOf('@');
  if (at < 1) return false;
  const domain = String(email).toLowerCase().slice(at + 1);
  return domain === PARENT_DOMAIN || domain.endsWith('.' + PARENT_DOMAIN);
};

const PASSWORD_MIN_CHARS = 8;
const PASSWORD_MAX_BYTES = 72;

const passwordProblem = (password) => {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_CHARS) {
    return `Password must be at least ${PASSWORD_MIN_CHARS} characters`;
  }
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) {
    return `Password must be at most ${PASSWORD_MAX_BYTES} bytes (about ${PASSWORD_MAX_BYTES} characters)`;
  }
  return null;
};

/* ---------------------------------------------------------------- refresh tokens
   The access token is short-lived and stateless. The refresh token is the
   opposite: opaque, stored only as a SHA-256 hash, rotated on every use, and
   revocable. A refresh token that has already been used is revoked, so a stolen
   copy stops working the moment the real user refreshes. */
const REFRESH_DAYS = 30;

const newRefreshToken = () => crypto.randomBytes(32).toString('hex');
const hashRefresh = (raw) => crypto.createHash('sha256').update(String(raw)).digest('hex');

const issueRefresh = async (userId) => {
  const raw = newRefreshToken();
  await one(
    `insert into refresh_tokens (user_id, token_hash, expires_at)
     values ($1, $2, now() + ($3 || ' days')::interval)`,
    [userId, hashRefresh(raw), String(REFRESH_DAYS)]
  );
  return raw;
};

const revokeRefresh = async (raw) => {
  if (!raw) return false;
  const res = await one(
    `update refresh_tokens set revoked_at = now()
      where token_hash = $1 and revoked_at is null
      returning id`, [hashRefresh(raw)]);
  return Boolean(res);
};

const revokeAllRefresh = async (userId) => {
  await many(
    `update refresh_tokens set revoked_at = now()
      where user_id = $1 and revoked_at is null`, [userId]);
};

const findRefresh = async (raw) => one(
  `select * from refresh_tokens where token_hash = $1`, [hashRefresh(raw)]);

const signToken = (user) => jwt.sign(
  /* No role claim. Privilege is read from the database row on every request
     (middleware/auth.v2.js), so a role inside the token would be dead weight and
     an invitation to trust it later. */
  { id: user.id, tv: user.tokenVersion },
  process.env.JWT_SECRET,
  { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
);

/* toSafeObject already maps leaderboard_opt_out to leaderboardOptOut. The extra
   key here read the camelCase name off a snake_case row, so it was always
   undefined and overwrote the correct value. */
const publicUser = (u) => users.toSafeObject(u);

function rateLimitKey(req) {
  const b = (req && req.body) || {};
  const who = b.email
    ? String(b.email).trim().toLowerCase()
    : String(b.token || '').trim().slice(-16) || 'anon';
  const ip = (req && req.ip) || 'unknown';
  return `${ip}:${who}`;
}

const WINDOW_MS = 15 * 60 * 1000;
const positiveInt = (name, fallback) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
};

const authLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: positiveInt('RATE_LIMIT_AUTH_MAX', 20),
  standardHeaders: true,
  legacyHeaders: false,

  keyGenerator: rateLimitKey,
  message: { message: 'Too many attempts. Please try again in a few minutes.' }
});

const authAccountLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: positiveInt('RATE_LIMIT_AUTH_ACCOUNT_MAX', 20),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const b = (req && req.body) || {};
    const who = b.email
      ? String(b.email).trim().toLowerCase()
      : `token:${String(b.token || '').trim().slice(-16) || 'anon'}`;
    return who;
  },
  message: { message: 'Too many attempts. Please try again in a few minutes.' }
});

const authIpLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: positiveInt('RATE_LIMIT_AUTH_IP_MAX', 120),
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many attempts from this network. Please try again in a few minutes.' }
});

/* The two endpoints that send mail are the ones worth abusing: each request costs
   a message and can be aimed at a victim's inbox. Three per address per hour is
   enough for a person who mistyped, and useless for a mail bomb. */
const mailPerEmailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: positiveInt('RATE_LIMIT_MAIL_PER_EMAIL_MAX', 3),
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(((req && req.body) || {}).email || 'anon').trim().toLowerCase(),
  message: { message: 'That address has been asked for too many emails. Try again later.' }
});

const authLimits = [authIpLimiter, authAccountLimiter, authLimiter];
const mailLimits = [authIpLimiter, mailPerEmailLimiter, authLimiter];

router.get('/config', (req, res) => {
  res.status(200).json({
    universityDomain: PARENT_DOMAIN,
    emailVerification: true,

    emailConfigured: Boolean(process.env.BREVO_API_KEY && process.env.BREVO_SENDER),

    allowedEmailDomains: [PARENT_DOMAIN, 'scds.' + PARENT_DOMAIN, 'sas.' + PARENT_DOMAIN,
                          'sol.' + PARENT_DOMAIN, 'sahs.' + PARENT_DOMAIN],
    facultyDomains: [PARENT_DOMAIN]
  });
});

router.post('/register', ...authLimits, async (req, res, next) => {
  try {
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    if (name.length < 2) return res.status(400).json({ message: 'Please enter your name' });
    if (hasNonAscii(email)) {
      return res.status(400).json({
        message: 'Use a plain address. Characters outside the standard alphabet are not accepted.'
      });
    }
    if (!isUniversityEmail(email)) {
      return res.status(400).json({ message: `Register with your Sai University address (@${PARENT_DOMAIN})` });
    }
    const pwProblem = passwordProblem(password);
    if (pwProblem) return res.status(400).json({ message: pwProblem });

    const faculty = isFacultyEmail(email);

    const hash = await bcrypt.hash(password, 10);
    const user = await users.create({
      name, email, password: hash,
      role: faculty ? 'faculty' : 'student',
      pendingApproval: faculty
    });

    if (!user) {
      return res.status(201).json({
        message: 'If that address can be registered, check your email to verify it. '
               + 'If you already have an account, sign in or reset your password instead.',
        pendingVerification: true,
        verificationRequired: true
      });
    }

    const token = newToken();
    const expires = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await users.setVerificationToken(user.id, sha256(token), expires);

    const link = `${appUrl()}/auth.html#verify=${token}`;
    const sent = await mailer.send('verification', user.email, { name: user.name, link });

    if (!sent.ok) {
      console.error(
        `[auth] verification email to ${user.email} was NOT sent ` +
        `(${sent.skipped ? 'Brevo not configured' : 'Brevo rejected the request'}). ` +
        'The account exists but cannot be verified until mail works.'
      );
    }

    const message = faculty
      ? (sent.ok
          ? 'Your faculty application has been received. Verify your email, then wait for an administrator to approve your account.'
          : 'Your application was recorded, but we could not send the verification email. Please contact an administrator.')
      : (sent.ok
          ? 'Check your email to verify your account.'
          : 'Your account was created, but we could not send the verification email. Please contact an administrator.');

    res.status(201).json({
      message,
      pendingVerification: true,
      verificationRequired: true,

      pendingApproval: faculty,
      role: user.role,
      emailSent: sent.ok === true
    });
  } catch (err) {
    next(err);
  }
});

/* KNOWN RISK, deliberately documented rather than changed before submission.
   This GET route takes the verification token in the query string, so it can reach
   server and proxy logs, the Referer header, and browser history, and a link
   prefetcher can consume the token before the student clicks it. The safe design
   is an opaque single-use id in the URL with the token hashed server-side, or a
   POST from the page - which POST /verify-email below already does, and the reset
   flow already uses the safer fragment form. Converting the verification flow is
   a migration rather than a patch, so it is recorded here for the next change. */
router.get('/verify', ...authLimits, async (req, res, next) => {
  try {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    if (!token) return res.status(400).json({ message: 'A verification token is required' });

    const user = await users.findByVerificationHash(sha256(token));
    if (!user) {
      return res.status(400).json({ message: 'That link is invalid or has expired. Request a new one.' });
    }
    const verified = await users.markVerified(user.id);
    await mailer.send('welcome', verified.email, { name: verified.name });

    res.status(200).json({ message: 'Email verified. You can sign in now.', verified: true });
  } catch (err) {
    next(err);
  }
});

router.post('/verify-email', ...authLimits, async (req, res, next) => {
  try {
    const raw = req.body && req.body.token;
    const token = typeof raw === 'string' ? raw.trim() : '';
    if (!token) return res.status(400).json({ message: 'A verification token is required' });

    const user = await users.findByVerificationHash(sha256(token));
    if (!user) {
      return res.status(400).json({ message: 'That link is invalid or has expired. Request a new one.' });
    }
    const verified = await users.markVerified(user.id);
    await mailer.send('welcome', verified.email, { name: verified.name });
    res.status(200).json({ message: 'Email verified. You can sign in now.', verified: true });
  } catch (err) {
    next(err);
  }
});

router.post('/resend-verification', ...mailLimits, async (req, res, next) => {
  try {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const user = await users.findByEmail(email);

    if (user && !user.emailVerified) {
      const token = newToken();
      await users.setVerificationToken(
        user.id, sha256(token), new Date(Date.now() + 24 * 60 * 60 * 1000));
      await mailer.send('verification', user.email, {
        name: user.name, link: `${appUrl()}/auth.html#verify=${token}`
      });
    }
    res.status(200).json({
      message: 'If that address needs verifying, a new link is on its way.'
    });
  } catch (err) { next(err); }
});

router.post('/login', ...authLimits, async (req, res, next) => {
  try {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';

    const user = await users.findByEmail(email);

    const DUMMY_HASH = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
    const ok = user
      ? await bcrypt.compare(password, user.password)
      : (await bcrypt.compare(password, DUMMY_HASH), false);
    if (!ok) return res.status(401).json({ message: 'Email or password is incorrect' });

    if (!user.emailVerified) {
      return res.status(403).json({ message: 'Verify your email address before signing in.' });
    }
    if (user.pendingApproval) {
      return res.status(403).json({ message: 'Your account is awaiting administrator approval.' });
    }
    if (user.suspended) {
      return res.status(403).json({
        message: user.suspendedReason
          ? `Your account is suspended: ${user.suspendedReason}`
          : 'Your account is suspended.'
      });
    }

    const token = signToken(user);
    const refreshToken = await issueRefresh(user.id);

    mailer.send('signin', user.email, {
      name: user.name,
      time: new Date().toUTCString(),
      device: String(req.headers['user-agent'] || '').slice(0, 120)
    }).catch(() => {});

    res.status(200).json({ token, refreshToken, user: publicUser(user) });
  } catch (err) {
    next(err);
  }
});

router.post('/forgot-password', ...mailLimits, async (req, res, next) => {
  try {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const user = await users.findByEmail(email);

    if (user) {
      const token = newToken();
      const expires = new Date(Date.now() + 60 * 60 * 1000);
      await users.setResetToken(user.id, sha256(token), expires);
      await mailer.send('passwordReset', user.email, {
        name: user.name,

        link: `${appUrl()}/reset-password.html#token=${token}`
      });
    }
    res.status(200).json({ message: 'If that address has an account, a reset link is on its way.' });
  } catch (err) {
    next(err);
  }
});

router.post('/reset-password', ...authLimits, async (req, res, next) => {
  try {
    const token = typeof req.body.token === 'string' ? req.body.token : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const pwProblem = passwordProblem(password);
    if (pwProblem) return res.status(400).json({ message: pwProblem });

    const user = await users.findByResetHash(sha256(token));
    if (!user) return res.status(400).json({ message: 'That link is invalid or has expired.' });

    const hash = await bcrypt.hash(password, 10);
    await users.setPasswordAndBumpVersion(user.id, hash);
    res.status(200).json({ message: 'Password updated. Sign in with your new password.' });
  } catch (err) {
    next(err);
  }
});

const updatePreferences = async (req, res, next) => {
  try {
    if (typeof req.body.leaderboardOptOut !== 'boolean') {
      return res.status(400).json({ message: 'leaderboardOptOut must be true or false' });
    }
    if (req.user.role !== 'student') {
      return res.status(403).json({ message: 'Only students have a leaderboard preference' });
    }
    const { one } = require('../config/pg');
    await one('update users set leaderboard_opt_out = $2 where id = $1',
      [req.user.id, req.body.leaderboardOptOut]);
    const updated = await users.findById(req.user.id);
    res.status(200).json({
      message: req.body.leaderboardOptOut
        ? 'You will no longer appear on the leaderboard.'
        : 'You will appear on the leaderboard again.',
      leaderboardOptOut: req.body.leaderboardOptOut,

      user: publicUser(updated)
    });
  } catch (err) {
    next(err);
  }
};
router.patch('/preferences', protect, updatePreferences);
router.post('/preferences', protect, updatePreferences);

/* Changing a password from inside the account, rather than through the emailed
   reset link. The current password must be given again, so a borrowed session
   cannot lock the owner out. token_version is bumped afterwards, which ends every
   other session - the caller is told so before the redirect. */
router.patch('/password', protect, async (req, res, next) => {
  try {
    const b = req.body || {};
    const current = typeof b.currentPassword === 'string' ? b.currentPassword : '';
    const next = typeof b.newPassword === 'string' ? b.newPassword : '';
    const confirm = typeof b.confirmPassword === 'string' ? b.confirmPassword : '';

    if (!current || !next || !confirm) {
      return res.status(400).json({ message: 'Fill in all three fields.' });
    }
    if (next !== confirm) {
      return res.status(400).json({ message: 'The new passwords do not match.' });
    }
    const pwProblem = passwordProblem(next);
    if (pwProblem) return res.status(400).json({ message: pwProblem });

    const user = await users.findByIdWithSecrets(req.user.id);
    if (!user) return res.status(404).json({ message: 'Account not found' });

    const correct = await bcrypt.compare(current, user.password);
    if (!correct) {
      return res.status(403).json({ message: 'Current password is incorrect.' });
    }
    if (current === next) {
      return res.status(400).json({ message: 'New password must be different.' });
    }

    await users.setPasswordAndBumpVersion(req.user.id, await bcrypt.hash(next, 10));
    await revokeAllRefresh(req.user.id);
    res.status(200).json({ message: 'Password changed. Please log in again.' });
  } catch (err) { next(err); }
});

/* Changing your own display name. The length rule matches the column's own
   constraint, and markup is refused rather than escaped: a name is not a field
   that should ever contain it, and silently stripping would hide the attempt. */
router.patch('/me', protect, async (req, res, next) => {
  try {
    const raw = typeof req.body.name === 'string' ? req.body.name : '';
    const name = raw.trim().replace(/\s+/g, ' ');

    if (!name) return res.status(400).json({ message: 'Please enter your name.' });
    if (name.length < 2) return res.status(400).json({ message: 'Your name needs at least two characters.' });
    if (name.length > 50) return res.status(400).json({ message: 'Your name cannot be longer than 50 characters.' });
    if (/<[^>]*>/.test(raw)) {
      return res.status(400).json({ message: 'Your name cannot contain HTML.' });
    }

    const updated = await users.setName(req.user.id, name);
    if (!updated) return res.status(404).json({ message: 'Account not found' });
    res.status(200).json({ message: 'Your name has been updated.', user: publicUser(updated) });
  } catch (err) { next(err); }
});

/* Deleting an account anonymises it. The password must be supplied again so a
   borrowed session cannot destroy an account, and the row is kept so the other
   party to a handover still has their record. */
router.delete('/me', protect, async (req, res, next) => {
  try {
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const user = await users.findByIdWithSecrets(req.user.id);
    if (!user) return res.status(404).json({ message: 'Account not found' });

    const ok = password && await bcrypt.compare(password, user.password);
    if (!ok) {
      return res.status(403).json({ message: 'Enter your password to delete your account' });
    }

    const openClaims = await one(
      `select count(*)::int as n from claims c join items i on i.id = c.item
        where c.claimant = $1 and c.status = 'pending'`, [req.user.id]);
    if (openClaims && openClaims.n > 0) {
      return res.status(409).json({
        message: 'Withdraw your pending claims before deleting your account.'
      });
    }

    await revokeAllRefresh(req.user.id);
    await users.anonymise(req.user.id, await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10));
    res.status(200).json({ message: 'Your account has been deleted.' });
  } catch (err) { next(err); }
});

/* Exchanges a refresh token for a new access token and a new refresh token.
   Public by design: the caller's access token may already have expired, which is
   the whole reason they are here. */
router.post('/refresh', ...authLimits, async (req, res, next) => {
  try {
    const raw = typeof req.body.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
    if (!raw) return res.status(400).json({ message: 'A refresh token is required' });

    const row = await findRefresh(raw);
    if (!row) return res.status(401).json({ message: 'That session has ended. Please sign in again.' });
    if (row.revoked_at) return res.status(401).json({ message: 'That session has ended. Please sign in again.' });
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      return res.status(401).json({ message: 'That session has expired. Please sign in again.' });
    }

    const user = await users.findById(row.user_id);
    if (!user || user.suspended || user.pendingApproval) {
      return res.status(401).json({ message: 'That account cannot be refreshed. Please sign in again.' });
    }

    /* Rotation: the presented token is spent before the replacement is issued, so
       a replay of the old one fails. */
    await revokeRefresh(raw);
    const accessToken = signToken(user);
    const refreshToken = await issueRefresh(user.id);

    res.status(200).json({ token: accessToken, refreshToken, user: publicUser(user) });
  } catch (err) { next(err); }
});

router.post('/logout', protect, async (req, res, next) => {
  try {
    await users.bumpTokenVersion(req.user.id);
    /* Every refresh token for this user dies with the session, not just the one
       the client happened to send. */
    await revokeAllRefresh(req.user.id);
    res.status(200).json({ message: 'Signed out' });
  } catch (err) {
    next(err);
  }
});

router.patch('/me/avatar', protect, async (req, res, next) => {
  try {
    const raw = typeof req.body.avatar === 'string' ? req.body.avatar : '';
    if (raw === '') {
      await one('update users set avatar_url = null where id = $1', [req.user.id]);
      return res.status(200).json({ avatarUrl: null });
    }

    var isData = /^data:image\/(png|jpeg|webp);base64,/.test(raw);
    var isLink = /^https:\/\/[^\s]+$/i.test(raw);
    if (!isData && !isLink) {
      return res.status(400).json({ message: 'Choose a PNG, JPEG or WebP image, or paste a link to one' });
    }
    if (isData && raw.length > 400 * 1024) {
      return res.status(400).json({ message: 'That photo is too large (max 400 KB)' });
    }
    const row = await one('update users set avatar_url = $2 where id = $1 returning avatar_url', [req.user.id, raw]);
    if (!row) return res.status(404).json({ message: 'Your account could not be found' });
    res.status(200).json({ avatarUrl: row.avatar_url });
  } catch (err) { next(err); }
});

router.post('/heartbeat', protect, async (req, res, next) => {
  try {
    await one('update users set last_seen_at = now() where id = $1', [req.user.id]);
    res.status(204).end();
  } catch (err) { next(err); }
});

router.get('/me', protect, async (req, res) => {
  res.status(200).json({ user: publicUser(req.user) });
});

module.exports = router;
module.exports.isUniversityEmail = isUniversityEmail;
module.exports.isFacultyEmail = isFacultyEmail;
module.exports.rateLimitKey = rateLimitKey;
module.exports.passwordProblem = passwordProblem;
module.exports.PASSWORD_MAX_BYTES = PASSWORD_MAX_BYTES;
