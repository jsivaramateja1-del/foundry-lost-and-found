# Foundry — Campus Lost & Found

A shared lost-and-found board for Sai University. A student who loses something
posts it; a student who finds something posts that; the two find each other, a
claim is reviewed, and a six-digit handover code confirms the return. Built
because lost items currently vanish into class WhatsApp groups within a day.

Live: https://foundry-lost-and-found.onrender.com

## Tech stack

| Layer | Choice |
|---|---|
| Frontend | HTML5, CSS3, plain JavaScript — no framework, no build step |
| Backend | Node.js 20, Express 4 |
| Database | PostgreSQL 17 on Supabase |
| Auth | JSON Web Tokens, bcrypt hashing |
| Email | Brevo transactional API |
| Tests | Node test runner, Supertest, Playwright |
| Hosting | Render (web), Supabase (database) |

## Features

- Register with a university address and verify it by email
- Report a lost or found item with a photograph, category, location and date
- Search, filter by type, category, location and date range, and sort
- Claim a found item with a detail only the owner would know
- Message the poster from any listing; real-time typing and presence
- Approve a claim; a six-digit handover code confirms the return
- Returned items move to their own page
- Points, badges and a student leaderboard
- Dashboard with your listings, claims and handover codes
- Admin panel: users, listings, claims, reports, audit log
- Dark mode, keyboard navigation, print styles
- Account deletion and password change from the profile page

## Running locally

```bash
git clone https://github.com/jsivaramateja1-del/foundry-lost-and-found.git
cd foundry-lost-and-found/backend
npm install
cp .env.example .env          # then fill it in
npm run dev                   # http://localhost:5000
```

The schema is applied automatically at startup with `CREATE TABLE IF NOT EXISTS`,
so there is no migration step. The frontend is served from the same process.

## Environment variables

| Name | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `JWT_SECRET` | yes | Signs access tokens. At least 32 characters, no fallback |
| `JWT_EXPIRES_IN` | no | Access-token lifetime, default `7d` |
| `HANDOVER_SECRET` | no | Separate key for handover codes; falls back to `JWT_SECRET` with a warning |
| `APP_URL` | yes | Public base URL used in emails |
| `CLIENT_ORIGIN` | no | Comma-separated CORS allow-list |
| `PORT` | no | Default 5000 |
| `NODE_ENV` | no | `production` enables strict behaviour |
| `BREVO_API_KEY` | for email | Brevo API key |
| `BREVO_SENDER` | for email | Verified sender address |
| `BREVO_SENDER_NAME` | no | Display name on outgoing mail |
| `PG_SSL_NO_VERIFY` | no | Set true for a database with a self-signed certificate |
| `PG_CA_CERT_PATH` | no | Path to a CA certificate for verified TLS |
| `PG_POOL_MAX` | no | Connection pool size, default 10 |
| `WHATSAPP_TOKEN` | no | Meta WhatsApp API token |
| `WHATSAPP_PHONE_ID` | no | Sending phone number id |
| `WHATSAPP_GROUP_ID` | no | Target group |
| `WHATSAPP_TEMPLATE` | no | Template name |
| `WHATSAPP_TEMPLATE_LANG` | no | Template language |
| `WHATSAPP_API_VERSION` | no | Graph API version |

## Tests

```bash
cd backend
npm test                          # needs TEST_DATABASE_URL
TEST_DATABASE_URL=postgres://... npm test
```

323 assertions across 14 files with a database; the database-backed files skip
themselves cleanly without one. The Postman collection in `backend/postman/`
adds 82 assertions across 52 requests against a deployed instance.

## Deployment

Render builds the repository and runs `node server.v2.js`. Supabase hosts the
database; the connection string is supplied as an environment variable and is
never committed. Static assets are cached for seven days and carry a `?v=`
cache-buster; HTML is served `no-cache` so a deploy is visible immediately.

## Known limitations

- Photographs, avatars and message attachments are stored as data URLs in text
  columns. Adequate at campus scale; object storage is the right answer at
  larger scale.
- Handover codes expire 48 hours after approval but are not attempt-capped per
  claim, only rate limited per account.
- The campus plan is a schematic, not a map to scale — no block sits at a real
  coordinate.
- WhatsApp notifications are implemented in the API but have no interface.
- Administrator can move a listing between open, claimed and hidden, but a
  returned listing is terminal and cannot be reopened.

## License

Academic coursework. Not licensed for redistribution.
