-- ============================================================
-- Foundry — Supabase (PostgreSQL) schema
--
-- Replaces the eight Mongoose models. Run this in the Supabase
-- SQL editor, or via `psql "$DATABASE_URL" -f db/schema.sql`.
--
-- Design notes
--  * UUID primary keys replace ObjectId. gen_random_uuid() is
--    built into Postgres 13+ (pgcrypto not required on Supabase).
--  * Enumerations are CHECK constraints rather than ENUM types:
--    adding a value later is a one-line ALTER, and the error
--    message names the offending value, which ENUM does not.
--  * The old User.creditedEvents array existed to make point
--    awards idempotent. A UNIQUE(user_id, event_key) constraint
--    on point_events does the same job in the database, with no
--    unbounded growth. That whole class of bug disappears.
--  * Every foreign key declares its delete behaviour explicitly.
--    Nothing cascades into users: deleting an account is a
--    deliberate act, not a side effect.
-- ============================================================

-- ---------- users ----------
CREATE TABLE IF NOT EXISTS users (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                      TEXT        NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 80),
  email                     TEXT        NOT NULL,
  password                  TEXT        NOT NULL,
  role                      TEXT        NOT NULL DEFAULT 'student'
                            CHECK (role IN ('student','faculty','moderator','admin','superadmin')),
  points                    INTEGER     NOT NULL DEFAULT 0 CHECK (points >= 0),
  returns                   INTEGER     NOT NULL DEFAULT 0 CHECK (returns >= 0),
  leaderboard_opt_out       BOOLEAN     NOT NULL DEFAULT false,
  email_verified            BOOLEAN     NOT NULL DEFAULT false,
  pending_approval          BOOLEAN     NOT NULL DEFAULT false,
  approval_note             TEXT        NOT NULL DEFAULT '',
  suspended                 BOOLEAN     NOT NULL DEFAULT false,
  suspended_reason          TEXT        NOT NULL DEFAULT '',
  suspended_at              TIMESTAMPTZ,
  suspended_until           TIMESTAMPTZ,
  verification_token_hash   TEXT,
  verification_token_expires TIMESTAMPTZ,
  reset_token_hash          TEXT,
  reset_token_expires       TIMESTAMPTZ,
  token_version             INTEGER     NOT NULL DEFAULT 0,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Case-insensitive uniqueness: the app lowercases on write, and this
-- guarantees it even if some future path forgets.
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uniq ON users (lower(email));
CREATE INDEX IF NOT EXISTS users_role_idx ON users (role);
CREATE INDEX IF NOT EXISTS users_leaderboard_idx
  ON users (points DESC, returns DESC) WHERE role = 'student' AND leaderboard_opt_out = false;

-- ---------- items ----------
CREATE TABLE IF NOT EXISTS items (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title            TEXT        NOT NULL CHECK (length(trim(title)) BETWEEN 2 AND 120),
  description      TEXT        NOT NULL DEFAULT '',
  category         TEXT        NOT NULL
                   CHECK (category IN ('Electronics','IDs & Cards','Bags','Books & Notes',
                                       'Bottles','Keys & Accessories','Clothing','Other')),
  subcategory      TEXT        NOT NULL DEFAULT '',
  custom_category  TEXT        NOT NULL DEFAULT '',
  location         TEXT        NOT NULL
                   CHECK (location IN ('AB1','AB2','Sai Baba Temple','Girls Hostel','Lords','Animal Planet','Guruvayur','Mamatha','Harihar','Football Ground','Cricket Nets','Volleyball Courts','Tennis Court','Basketball Court','Outside Campus')),
  custom_location  TEXT        NOT NULL DEFAULT '',
  date             DATE        NOT NULL,
  type             TEXT        NOT NULL CHECK (type IN ('lost','found')),
  status           TEXT        NOT NULL DEFAULT 'open'
                   CHECK (status IN ('open','claimed','returned','hidden')),
  image_url        TEXT        NOT NULL DEFAULT '',
  verified_at      TIMESTAMPTZ,
  verified_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  reported_by      UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS items_board_idx    ON items (status, type, created_at DESC);
CREATE INDEX IF NOT EXISTS items_category_idx ON items (category, type);
CREATE INDEX IF NOT EXISTS items_location_idx ON items (location);
CREATE INDEX IF NOT EXISTS items_reporter_idx ON items (reported_by);
CREATE INDEX IF NOT EXISTS items_date_idx     ON items (date DESC);
-- Replaces the Mongo text index on title+description.
CREATE INDEX IF NOT EXISTS items_search_idx
  ON items USING GIN (to_tsvector('simple', title || ' ' || description));

-- ---------- claims ----------
CREATE TABLE IF NOT EXISTS claims (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item                    UUID        NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  claimant                UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message                 TEXT        NOT NULL DEFAULT '',
  status                  TEXT        NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending','approved','rejected','completed')),
  reviewed_by             UUID REFERENCES users(id) ON DELETE SET NULL,
  review_note             TEXT        NOT NULL DEFAULT '',
  reviewed_at             TIMESTAMPTZ,
  handover_confirmed_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  handover_confirmed_at   TIMESTAMPTZ,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One claim per (item, claimant) — the Mongo unique index, now enforced.
CREATE UNIQUE INDEX IF NOT EXISTS claims_item_claimant_uniq ON claims (item, claimant);
CREATE INDEX IF NOT EXISTS claims_item_status_idx ON claims (item, status);
CREATE INDEX IF NOT EXISTS claims_claimant_idx    ON claims (claimant);

-- ---------- notifications ----------
CREATE TABLE IF NOT EXISTS notifications (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type          TEXT        NOT NULL DEFAULT 'info',
  message       TEXT        NOT NULL,
  link          TEXT        NOT NULL DEFAULT '',
  related_type  TEXT        NOT NULL DEFAULT '',
  related_id    TEXT        NOT NULL DEFAULT '',
  read          BOOLEAN     NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC);

-- ---------- point_events (the ledger) ----------
CREATE TABLE IF NOT EXISTS point_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT        NOT NULL CHECK (type IN ('return','found_item')),
  points      INTEGER     NOT NULL CHECK (points > 0),
  event_key   TEXT        NOT NULL,
  status      TEXT        NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending','claimed','completed')),
  claimed_at  TIMESTAMPTZ,
  item        UUID REFERENCES items(id) ON DELETE SET NULL,
  claim       UUID REFERENCES claims(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- THE idempotency guarantee. A second insert for the same event_key is a
-- no-op, so an award can never be credited twice — no marker array needed.
CREATE UNIQUE INDEX IF NOT EXISTS point_events_idem_uniq ON point_events (user_id, event_key);
CREATE INDEX IF NOT EXISTS point_events_user_idx   ON point_events (user_id, status);
CREATE INDEX IF NOT EXISTS point_events_status_idx ON point_events (status, created_at);

-- ---------- reports ----------
CREATE TABLE IF NOT EXISTS reports (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item             UUID        NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  reported_by      UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason           TEXT        NOT NULL CHECK (reason IN ('spam','inappropriate','suspicious','incorrect','fake','other')),
  details          TEXT        NOT NULL DEFAULT '',
  status           TEXT        NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','reviewed','dismissed','actioned')),
  reviewed_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at      TIMESTAMPTZ,
  resolution_note  TEXT        NOT NULL DEFAULT '',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reports_status_idx ON reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS reports_item_idx   ON reports (item);

-- ---------- audit_logs ----------
CREATE TABLE IF NOT EXISTS audit_logs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor        UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_email  TEXT        NOT NULL DEFAULT '',
  action       TEXT        NOT NULL,
  target_type  TEXT        NOT NULL DEFAULT '',
  target_id    TEXT        NOT NULL DEFAULT '',
  note         TEXT        NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS audit_logs_actor_idx   ON audit_logs (actor);

-- ---------- campus_locations ----------
CREATE TABLE IF NOT EXISTS campus_locations (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name         TEXT        NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  kind         TEXT        NOT NULL DEFAULT 'building'
               CHECK (kind IN ('building','gate','facility','landmark')),
  description  TEXT        NOT NULL DEFAULT '',
  lat          DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng          DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  source       TEXT        NOT NULL DEFAULT '',
  source_url   TEXT        NOT NULL DEFAULT '',
  created_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS campus_locations_name_uniq ON campus_locations (lower(name));

-- ---------- updated_at trigger ----------
CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','items','claims'] LOOP
    EXECUTE format(
      'DROP TRIGGER IF EXISTS %I_touch ON %I; CREATE TRIGGER %I_touch
       BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_updated_at();',
      t, t, t, t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Badges
--
-- Earned once and never revoked. The primary key makes the award idempotent,
-- so re-evaluating after every event is safe and cheap.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_badges (
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge_id   TEXT        NOT NULL,
  earned_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, badge_id)
);

CREATE INDEX IF NOT EXISTS user_badges_user_idx ON user_badges (user_id);


-- ---------------------------------------------------------------------------
-- WhatsApp notification opt-in.
--
-- A separate table rather than columns on users: consent is its own fact with
-- its own lifecycle, and it keeps the users table free of messaging concerns.
-- Deleting a user removes their consent with them.
--
-- Absence of a row means "not subscribed". There is no default-on: messaging
-- someone who did not ask for it would be wrong, and Meta requires consent.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_subscriptions (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  phone      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS whatsapp_subscriptions_phone_idx ON whatsapp_subscriptions (phone);

-- ---------------------------------------------------------------------------
-- Messages between the reporter of an item and the people who claimed it.
--
-- A thread belongs to an ITEM, not to two people: authorisation is then "are
-- you the reporter, or a claimant of this item", which is one rule to enforce
-- and one rule to test. A person-to-person thread would also reveal that two
-- students had dealt with each other before.
--
-- sender_id and recipient_id are both stored so a thread can be listed without
-- a join on claims, and so a message survives its claim being withdrawn.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS messages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id      uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  sender_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  read_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT messages_no_self_send CHECK (sender_id <> recipient_id)
);

CREATE INDEX IF NOT EXISTS messages_item_idx ON messages (item_id, created_at);
CREATE INDEX IF NOT EXISTS messages_inbox_idx ON messages (recipient_id, read_at);

-- ---------------------------------------------------------------------------
-- Typing indicator.
--
-- Polling, not websockets: this stack has no socket layer. A row is written
-- when someone types and refreshed at most once every two seconds; the other
-- party sees "typing…" while that row is younger than five seconds.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS typing (
  item_id   uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, user_id)
);
CREATE INDEX IF NOT EXISTS typing_item_idx ON typing (item_id, updated_at);

-- Profile photo. Stored the same way item photos are (a data URL), so it needs
-- no extra service. Nullable: most accounts will never set one.
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url text;

-- A photo can be attached to a chat message, stored the same way item photos
-- are: a data URL. Nullable, because most messages are text only.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS image_url text;

-- A message may now be a photo with no text, so the body check has to allow an
-- empty body when an image is present. Dropped and re-added each boot so the
-- rule is always the current one.
ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_body_check;
ALTER TABLE messages ADD CONSTRAINT messages_body_check
  CHECK ((char_length(btrim(body)) BETWEEN 1 AND 1000) OR (image_url IS NOT NULL));

-- Presence: updated whenever someone opens or polls a conversation, so the other
-- person can be shown as Online, or as "last seen" a while ago.
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;

-- 'Other' is allowed as a location so a student can file something lost
-- somewhere the fifteen campus places do not cover, with the actual place typed
-- into custom_location. The fifteen real places are unchanged, so the campus
-- plan and the filter list are unaffected.
ALTER TABLE items DROP CONSTRAINT IF EXISTS items_location_check;
ALTER TABLE items ADD CONSTRAINT items_location_check
  CHECK (location IN ('AB1','AB2','Sai Baba Temple','Girls Hostel','Lords',
    'Animal Planet','Guruvayur','Mamatha','Harihar','Football Ground',
    'Cricket Nets','Volleyball Courts','Tennis Court','Basketball Court',
    'Outside Campus','Other'));

-- Refresh tokens. Only the SHA-256 hash is stored, so a dump of this table
-- cannot be replayed. Rotated on every use: the presented token is revoked and a
-- fresh one issued, which makes a stolen token single-use and detectable.
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at  TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS refresh_tokens_hash_uniq ON refresh_tokens (token_hash);
CREATE INDEX IF NOT EXISTS refresh_tokens_user_idx ON refresh_tokens (user_id);

-- Indexes for the hot sorts and lookups that had none. The board sorts by
-- created_at with no status filter in the admin view, and the claim queues sort
-- the same way; without these both scan.
CREATE INDEX IF NOT EXISTS items_created_idx     ON items (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS claims_created_idx    ON claims (created_at DESC);
CREATE INDEX IF NOT EXISTS claims_status_idx     ON claims (status);
CREATE INDEX IF NOT EXISTS refresh_tokens_expiry_idx ON refresh_tokens (expires_at);
CREATE INDEX IF NOT EXISTS messages_thread_idx   ON messages (item_id, sender_id, recipient_id);
