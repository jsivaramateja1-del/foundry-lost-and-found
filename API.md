# Foundry — API

Base URL: `https://foundry-lost-and-found.onrender.com`

All responses are JSON. Errors return `{ "message": "..." }` with a matching HTTP
status. Authenticated routes expect `Authorization: Bearer <token>`.

Rate limits apply per IP and, where the caller is known, per account.

---

## Health

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/health` | no | Liveness plus a real `select 1`. 200 when the database answers, 503 when it does not. Includes uptime, version, memory, database latency and whether mail and WhatsApp are configured. |
| GET | `/api/health/ready` | no | Readiness probe. 200 or 503. |

```bash
curl -s https://foundry-lost-and-found.onrender.com/api/health | jq
```

---

## Auth — `/api/auth`

| Method | Path | Auth | Body / query |
|---|---|---|---|
| POST | `/register` | no | `{ name, email, password }` |
| POST | `/login` | no | `{ email, password }` → `{ token, refreshToken, user }` |
| POST | `/refresh` | no | `{ refreshToken }` → `{ token, refreshToken, user }` |
| POST | `/logout` | yes | Revokes every refresh token and bumps `token_version` |
| GET | `/me` | yes | Current user |
| PATCH | `/me` | yes | `{ name }` — 2 to 50 characters, no markup |
| DELETE | `/me` | yes | `{ password }` — anonymises the account |
| PATCH | `/me/avatar` | yes | `{ avatarUrl }` data URL, or null to clear |
| PATCH | `/password` | yes | `{ currentPassword, newPassword, confirmPassword }` |
| POST | `/verify-email` | no | `{ token }` |
| POST | `/resend-verification` | no | `{ email }` |
| POST | `/forgot-password` | no | `{ email }` |
| POST | `/reset-password` | no | `{ token, password }` |
| GET | `/config` | no | Accepted domains, whether email is configured |
| POST | `/heartbeat` | yes | Updates `last_seen_at` |
| PATCH | `/preferences` | yes | `{ leaderboardOptOut }` — students only |

`register` always answers 201, even for an address that already exists, so the
endpoint cannot be used to discover who is registered. `forgot-password` and
`resend-verification` answer identically whether or not the address exists, for
the same reason.

```bash
curl -sX POST .../api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"you@scds.saiuniversity.edu.in","password":"..."}' | jq
```

---

## Items — `/api/items`

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/` | optional | Filters: `q`, `type`, `status`, `category`, `subcategory`, `location`, `from`, `to`, `sort`, `page`, `limit`. Returns `{ items, total, page, pages }` |
| GET | `/meta` | no | Categories, subcategories and locations for the forms |
| GET | `/stats` | no | Counts by type and status |
| GET | `/suggestions?q=` | no | Up to 5 titles. Minimum 2 characters |
| GET | `/mine` | yes | Your own listings |
| GET | `/:id` | optional | One listing. `reportedBy` is stripped unless you own it |
| GET | `/:id/similar` | optional | Listings that look like this one |
| POST | `/` | yes | `{ type, title, description, category, subcategory?, location, date, imageUrl? }` |
| PUT | `/:id` | yes | Owner only. Same fields |
| DELETE | `/:id` | yes | Owner only |
| PATCH | `/:id/status` | yes | Owner may set `open` only |
| GET | `/:id/messages` | yes | The thread, including the claim |
| POST | `/:id/messages` | yes | `{ body, recipientId?, imageUrl? }` |
| DELETE | `/:id/messages/:messageId` | yes | Your own message, or your own pending claim text |

Photographs are data URLs. PNG, JPEG and WebP, validated by magic bytes, up to
5 MB after base64 encoding.

```bash
curl -s '.../api/items?q=bottle&status=open&page=1&limit=20' | jq '.total'
```

---

## Claims — `/api/claims`

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/` | yes | `{ item, message }` — cannot claim your own or a lost item |
| GET | `/mine` | yes | Claims you made |
| GET | `/received` | yes | Claims on your listings |
| PATCH | `/:id/review` | yes | `{ decision: 'approve' \| 'reject', note? }` — poster only |
| POST | `/:id/complete` | yes | `{ code }` — poster only, six digits, expires 48 h after approval |

Approving one claim automatically rejects the others on the same listing, in the
same transaction.

---

## Everything else

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/api/conversations` | yes | Every thread you belong to |
| POST | `/api/items/:id/messages/typing` | yes | `{ typing }` — no body item id; it is in the path |
| GET | `/api/notifications` | yes | `?page=&limit=` → `{ notifications, unread, total, page, pages }` |
| PATCH | `/api/notifications/read-all` | yes | Marks all read |
| PATCH | `/api/notifications/:id/read` | yes | Mark one as read |
| GET | `/api/dashboard/me` | yes | Your stats, points, badges, leaderboard |
| GET | `/api/leaderboard?period=` | no | `week`, `month` or `all`. Students only |
| GET | `/api/campus/locations` | no | Verified campus locations |
| POST | `/api/reports` | yes | `{ item, reason }` — the field is `item`, not `itemId` |
| GET/POST/DELETE | `/api/whatsapp` | yes | Subscription management. No interface yet |

## Admin — `/api/admin` (admin or superadmin unless noted)

| Method | Path | Notes |
|---|---|---|
| GET | `/stats` | Board totals |
| GET | `/items` | All listings, paginated |
| PATCH | `/items/:id/status` | `open`, `claimed` or `hidden`. A returned listing is terminal (409) |
| DELETE | `/items/:id` | Remove a listing |
| GET | `/users` | Paginated user list |
| PATCH | `/users/:id/role` | superadmin only. Cannot grant `superadmin` |
| PATCH | `/users/:id/suspend` | `{ suspended, reason }` |
| PATCH | `/users/:id/approve` | `{ approved }` for faculty sign-ups |
| GET | `/claims`, `/reports` | Queues |
| GET | `/audit` | Durable audit trail |

## Status codes

`200` ok · `201` created · `204` deleted · `400` bad input · `401` no or expired
token · `403` wrong role or not yours · `404` not found · `405` wrong method ·
`409` conflict · `410` expired handover code · `429` rate limited · `500` server
error · `503` database unreachable
