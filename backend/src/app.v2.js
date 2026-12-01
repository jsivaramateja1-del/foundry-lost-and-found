const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');

const app = express();

app.set('trust proxy', 1);

/* The stylesheet alone is 83 KB unminified and gzips to about 17 KB. */
app.use(require('compression')());

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  // Nothing should be told where a visitor came from. Defence in depth: the
  // verification token is in the fragment and never leaves the browser, but a
  // full Referer would still leak the rest of the URL to any third-party asset.
  referrerPolicy: { policy: 'no-referrer' },
  // One year rather than helmet's 180-day default, and subdomains included.
  strictTransportSecurity: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: false
  },

  contentSecurityPolicy: {
    directives: {
      ...helmet.contentSecurityPolicy.getDefaultDirectives(),
      'script-src': ["'self'"],

      'frame-ancestors': ["'none'"],

      'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      'font-src': ["'self'", 'https://fonts.gstatic.com'],
      'img-src': ["'self'", 'data:', 'blob:', 'https://*.tile.openstreetmap.org', 'https://*.supabase.co'],
      'connect-src': ["'self'", 'https://*.tile.openstreetmap.org', 'https://*.supabase.co']
    }
  }
}));

const configured = String(process.env.CLIENT_ORIGIN || '')
  .split(',').map((o) => o.trim()).filter(Boolean);

const DEV_ORIGINS = [
  'http://localhost:5000', 'http://127.0.0.1:5000',
  'http://localhost:3000', 'http://127.0.0.1:3000',
  'http://localhost:5173', 'http://127.0.0.1:5173'
];

const origins = configured.length
  ? configured
  : (process.env.NODE_ENV === 'production' ? [] : DEV_ORIGINS);

app.use(cors({
  origin(origin, callback) {

    if (!origin) return callback(null, true);
    if (origins.includes(origin)) return callback(null, true);
    return callback(null, false);
  },
  credentials: true
}));

app.use((req, res, next) => {
  res.set('Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  next();
});

/* The body limit stays at 8 MB because item photographs travel inside the JSON
   body as base64 data URLs, capped at 5 MB by the item routes. A 50 KB JSON
   limit would reject every photograph upload. What is bounded instead is the
   shape of the document, which is what a hostile client actually abuses. */
/* Every request gets an id and one line on completion. Without this an error in
   the logs cannot be tied to the request that caused it. */
app.use((req, res, next) => {
  req.id = require('crypto').randomUUID();
  res.set('X-Request-Id', req.id);
  const started = Date.now();
  res.on('finish', () => {
    const line = `${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - started}ms ${req.id}`;
    if (res.statusCode >= 500) console.error('[req]', line);
    else console.log('[req]', line);
  });
  next();
});

app.use(express.json({ limit: '8mb' }));
app.use(express.urlencoded({ extended: true }));

const MAX_JSON_DEPTH = 10;
const MAX_ARRAY_ITEMS = 100;

function inspect(value, depth) {
  if (depth > MAX_JSON_DEPTH) return 'depth';
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_ITEMS) return 'array';
    for (const v of value) { const bad = inspect(v, depth + 1); if (bad) return bad; }
    return null;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length > MAX_ARRAY_ITEMS) return 'array';
    for (const k of keys) { const bad = inspect(value[k], depth + 1); if (bad) return bad; }
  }
  return null;
}

/* A deeply nested document or a very long array costs more to parse and walk
   than any legitimate request needs, and is the usual shape of a body-based
   denial of service. Rejecting it before it reaches a handler is cheaper than
   recovering afterwards. */
app.use((req, res, next) => {
  if (!req.body || typeof req.body !== 'object') return next();
  const problem = inspect(req.body, 1);
  if (problem === 'depth') {
    return res.status(400).json({ message: 'That request is nested too deeply.' });
  }
  if (problem === 'array') {
    return res.status(400).json({ message: 'That request contains too many entries.' });
  }
  next();
});

/* Liveness plus a real dependency check. The previous version only asked whether
   a pool object existed, so it reported healthy with the database down. */
app.get('/api/health', async (req, res) => {
  const started = Date.now();
  let dbOk = false;
  let dbMs = null;
  let dbReason = '';
  try {
    const { one } = require('./config/pg');
    const t0 = Date.now();
    await one('select 1 as ok');
    dbMs = Date.now() - t0;
    dbOk = true;
  } catch (err) {
    dbReason = err.code || err.message;
  }

  const mem = process.memoryUsage();
  const body = {
    status: dbOk ? 'ok' : 'degraded',
    service: 'foundry-api',
    version: process.env.npm_package_version || '1.0.0',
    time: new Date().toISOString(),
    uptime: Math.round(process.uptime()),
    db: { state: dbOk ? 'connected' : 'disconnected', ok: dbOk, latencyMs: dbMs, reason: dbReason || undefined },
    email: { configured: Boolean(process.env.BREVO_API_KEY && process.env.BREVO_SENDER) },
    whatsapp: { configured: Boolean(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_ID) },
    memory: {
      rssMb: Math.round(mem.rss / 1048576),
      heapUsedMb: Math.round(mem.heapUsed / 1048576)
    },
    tookMs: Date.now() - started
  };
  res.status(dbOk ? 200 : 503).json(body);
});

app.get('/api/health/ready', async (req, res) => {

  const { db } = require('./config/pg');
  let ok = false;
  let reason = 'not connected';
  try {
    const pool = db();
    if (pool) { await pool.query('select 1'); ok = true; reason = 'ok'; }
  } catch (err) {

    console.error('[health] readiness probe failed:', err && (err.code || err.message));
    reason = 'database unavailable';
  }
  res.status(ok ? 200 : 503).json({
    status: ok ? 'ready' : 'not-ready', service: 'foundry-api',
    time: new Date().toISOString(),
    db: { state: ok ? 'connected' : 'disconnected', ok, reason }
  });
});

app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});

/* Every mounted route is recorded so that a request to a path that exists, with
   a method that does not, can answer 405 instead of a misleading 404. */
const routeTable = [];

function mount(prefix, router) {
  (router.stack || []).forEach((layer) => {
    if (!layer.route) return;
    routeTable.push({
      pattern: new RegExp('^' + (prefix + layer.route.path)
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\\:([A-Za-z_][A-Za-z0-9_]*)/g, '[^/]+') + '/?$'),
      methods: Object.keys(layer.route.methods).map((m) => m.toUpperCase())
    });
  });
  app.use(prefix, router);
}

mount('/api/auth', require('./routes/auth.v2.routes'));
mount('/api/items', require('./routes/items.v2.routes'));
mount('/api/claims', require('./routes/claims.v2.routes'));
mount('/api/whatsapp', require('./routes/whatsapp.v2.routes'));
mount('/api/conversations', require('./routes/conversations.v2.routes'));

const misc = require('./routes/misc.v2.routes');
mount('/api/notifications', misc.notifications);
mount('/api/dashboard', misc.dashboard);
mount('/api/leaderboard', misc.leaderboard);
mount('/api/campus', misc.campus);
mount('/api/reports', misc.reports);
mount('/api/admin', misc.admin);

const frontendDir = path.join(__dirname, '..', '..', 'frontend');
app.use(express.static(frontendDir, {
  maxAge: '7d',
  etag: true,
  lastModified: true,
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html') || filePath.endsWith('manifest.json')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

/* Printed once at boot so a wrong resolution is obvious immediately rather than
   only when someone opens a missing page. */
console.log('[app] frontend directory:', frontendDir);
console.log('[app] 404 page:', require('fs').existsSync(path.join(frontendDir, '404.html')) ? 'found' : 'MISSING');
console.log('[app] 500 page:', require('fs').existsSync(path.join(frontendDir, '500.html')) ? 'found' : 'MISSING');

/* A browser asking for a page should get a page, not a JSON body. The API keeps
   answering JSON so a fetch() caller still gets something it can parse. */
function wantsHtml(req) {
  if (req.path.startsWith('/api')) return false;
  return req.accepts(['html', 'json']) === 'html';
}

app.use((req, res) => {
  /* Named routePath, not path: a local `const path` shadowed the imported path
     module, so path.join() below called .join on a string and threw, and every
     browser 404 came back as a 500. */
  const routePath = req.path.replace(/\/$/, '') || '/';
  const match = routeTable.find((r) => r.pattern.test(routePath));
  if (match) {
    res.set('Allow', match.methods.join(', '));
    return res.status(405).json({
      message: `${req.method} is not allowed on this route.`,
      allowed: match.methods
    });
  }
  if (wantsHtml(req)) {
    return res.status(404).sendFile(path.join(frontendDir, '404.html'));
  }
  res.status(404).json({ message: `Route not found: ${req.method} ${req.originalUrl}` });
});

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err && err.code === '23505') {
    return res.status(409).json({ message: 'That record already exists' });
  }

  if (err && err.code === '23514') {
    return res.status(400).json({ message: 'One of those values is not allowed' });
  }
  if (err && err.code === '22P02') {
    return res.status(400).json({ message: 'Invalid id' });
  }
  const status = err.statusCode || 500;
  if (status >= 500) console.error('[err]', req.id, req.method, req.originalUrl, err);

  if (status >= 500 && wantsHtml(req)) {
    return res.status(500).sendFile(path.join(frontendDir, '500.html'));
  }
  res.status(status).json({
    message: status >= 500 ? 'Something went wrong on our side.' : err.message
  });
});

module.exports = app;
