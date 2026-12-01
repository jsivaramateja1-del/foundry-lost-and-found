# Foundry — Security

## Authentication

Passwords are hashed with bcrypt (cost 10) and never stored or logged in any other
form. A session is a JSON Web Token in the `Authorization` header, signed with
`JWT_SECRET`, which must be at least 32 characters and has no fallback — the
server refuses to boot without it.

The token carries only the user id and a `token_version`. **It does not carry a
role.** Privilege is read from the database row on every request, so a change of
role takes effect on the next request and a token cannot be edited to claim one.

Every `jwt.verify` pins `algorithms: ['HS256']`, so `alg:none` and key-confusion
attacks fail. `token_version` is compared against the stored value, which lets a
logout or password change invalidate every issued token at once.

Refresh tokens are opaque, 32 random bytes, stored only as a SHA-256 hash. They
are rotated on every use — the presented token is revoked before the replacement
is issued, so a stolen copy stops working the moment the real user refreshes.
They are revoked on logout, on a password change and on account deletion.

## Authorization

Every protected route carries `protect`, and every privileged route adds
`requireRole` against the database row. Ownership is checked server-side on every
mutation: an item can only be edited or deleted by its reporter, a claim only
reviewed by the item's poster, a handover only completed by the poster.

The interface hides controls a user cannot use, but that is presentation only —
the server decides, and every hidden action returns 403 if attempted directly.

Faculty accounts are created with `pending_approval` and cannot sign in until an
administrator approves them.

## Rate limiting

| Endpoint group | Limit |
|---|---|
| All auth routes | 120/IP and 20/account per 15 minutes, plus a burst limiter |
| forgot-password, resend-verification | 3 per email address per hour |
| Item creation | 60/IP and 20/account per hour |
| Claim submission | 60/IP and 20/account per hour |
| Handover completion | 60/IP and 20/account per hour |
| Message sending | 120/IP and 30/account per hour |
| Search suggestions | 60/IP per hour |

## Input handling

Every query uses numbered placeholders. There is no string-concatenated SQL;
sort order comes from a whitelist. Every user-controlled string reaching the DOM
passes through an escaping helper, so a script tag in a claim or message is
stored as text and rendered as text.

Request bodies are limited to 8 MB because photographs travel as base64 inside
the JSON body, capped at 5 MB by the item routes. Documents nested deeper than 10
levels, or containing an array longer than 100 entries, are refused with 400.

Registration rejects addresses containing non-ASCII characters, which blocks a
Cyrillic look-alike registered against a domain it only appears to match.

## Enumeration

Duplicate registration returns the same 201 as a new one. Forgot-password and
resend-verification return identical wording whether or not the address exists.
Login performs a dummy bcrypt comparison for an unknown address, so only a
correct password reveals that an account is real.

## Headers

Set on every response:

| Header | Value |
|---|---|
| `Content-Security-Policy` | `script-src 'self'`, `frame-ancestors 'none'` |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Referrer-Policy` | `no-referrer` |
| `Permissions-Policy` | camera, microphone, geolocation, payment, usb all disabled |
| `Cache-Control` on `/api` | `no-store, no-cache, must-revalidate, private` |

The email verification token travels in the URL fragment rather than the query
string, so it is never sent to the server, never appears in an access log, and is
stripped from the Referer.

## Secrets

No secret is committed. `.env` is ignored; `.env.example` lists variable names
with placeholder values and is the only environment file in the repository.
`git log --all --full-history -- .env` is empty.

## Known limitations

- A moderator can restore another user's hidden listing to `open`, but cannot
  restore their own, and cannot change a visible listing.
- Handover codes expire after 48 hours but are not attempt-capped per claim; the
  protection is the per-account rate limit against a six-digit space.
- Administrator accounts can move a listing between open, claimed and hidden. A
  returned listing is terminal.
- The verification flow uses a fragment rather than an opaque single-use id. Both
  keep the token out of logs; the fragment form was chosen because it does not
  make the id itself the credential.

## Reporting a vulnerability

This is academic coursework. Report issues to the project author through the
university email address on the project report. Please do not open a public issue
describing an unpatched vulnerability.
